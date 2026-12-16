import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getLocalRbac, getLocalUserById, type LocalUserRow } from '../db/sqliteRepo.ts';
import type { PermissionId } from '../types/app.ts';

export const LOCAL_COOKIE_NAME = 'coop_local_sess';
const LOCAL_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const fromEnv = (process.env.LOCAL_SESSION_SECRET || '').trim();
  return fromEnv || EPHEMERAL_SECRET;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  localUser?: LocalUserRow;
  localAuthSource?: 'bearer' | 'cookie';
}

interface LocalTokenPayload {
  uid: string;
  exp: number;
}

export function signLocalToken(user: { id: string }): string {
  const payload: LocalTokenPayload = {
    uid: user.id,
    exp: Date.now() + LOCAL_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyLocalToken(token: string): LocalTokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expected = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  try {
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<LocalTokenPayload>;
    if (!decoded?.uid || typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
      return null;
    }
    return { uid: String(decoded.uid), exp: decoded.exp };
  } catch {
    return null;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return xfProto === 'https';
}

export function issueLocalSessionCookie(req: Request, res: Response, user: { id: string }): string {
  const token = signLocalToken(user);
  const https = isHttpsRequest(req);
  const parts = [
    `${LOCAL_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(LOCAL_TOKEN_TTL_MS / 1000)}`,
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
  return token;
}

export function clearLocalSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${LOCAL_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifyMutationCsrf(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const xrw = String(req.headers['x-requested-with'] || '');
  if (xrw !== 'CoopMart') return false;
  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (reqHost && originHost !== reqHost) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function resolveLocalUserFromRequest(req: AuthRequest): LocalUserRow | null {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer local.')) {
    const token = authHeader.slice('Bearer local.'.length).trim();
    const payload = verifyLocalToken(token);
    if (!payload) return null;
    const user = getLocalUserById(payload.uid);
    if (!user || !user.active) return null;
    req.localAuthSource = 'bearer';
    return user;
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[LOCAL_COOKIE_NAME];
  if (!cookieToken) return null;
  const payload = verifyLocalToken(cookieToken);
  if (!payload) return null;
  const user = getLocalUserById(payload.uid);
  if (!user || !user.active) return null;
  req.localAuthSource = 'cookie';
  return user;
}

export function requireLocalAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const user = resolveLocalUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: 'Unauthorized: Local session required.' });
    return;
  }
  if (req.localAuthSource === 'cookie' && !verifyMutationCsrf(req)) {
    res.status(403).json({ error: 'CSRF validation failed.' });
    return;
  }
  req.localUser = user;
  next();
}

export function hasLocalPermission(user: LocalUserRow, perm: PermissionId): boolean {
  const rbac = getLocalRbac();
  return Boolean(rbac[user.role]?.[perm]);
}

export function requireLocalPerm(perm: PermissionId) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.localUser;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized: Local session required.' });
      return;
    }
    if (!hasLocalPermission(user, perm)) {
      res.status(403).json({ error: `Permission denied (${perm}).` });
      return;
    }
    next();
  };
}

export function requireLocalAnyPerm(perms: PermissionId[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    const user = req.localUser;
    if (!user) {
      res.status(401).json({ error: 'Unauthorized: Local session required.' });
      return;
    }
    const rbac = getLocalRbac();
    const rolePerms = rbac[user.role];
    if (!perms.some((p) => Boolean(rolePerms?.[p]))) {
      res.status(403).json({ error: 'Permission denied for this workspace section.' });
      return;
    }
    next();
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = String(req.headers.authorization || '');

  // 1) Local mode Bearer token (`Bearer local.<token>`) or HttpOnly session cookie
  if (authHeader.startsWith('Bearer local.') || !authHeader) {
    const localUser = resolveLocalUserFromRequest(req);
    if (localUser) {
      if (req.localAuthSource === 'cookie' && !verifyMutationCsrf(req)) {
        res.status(403).json({ error: 'CSRF validation failed.' });
        return;
      }
      req.localUser = localUser;
      next();
      return;
    }
  }

  // 2) Firebase ID Token (`Bearer <jwt>`)
  if (!authHeader || !authHeader.startsWith('Bearer ') || authHeader.startsWith('Bearer local.')) {
    res.status(401).json({ error: 'Unauthorized: Missing or invalid session' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (decoded.email_verified === false) {
      res.status(403).json({ error: 'Verified email account is required.' });
      return;
    }
    req.user = decoded;
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }
};
