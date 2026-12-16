import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  archiveLocalWorkspace,
  authenticateLocalUser,
  bulkImportLocalProducts,
  clearLocalAuditEntries,
  clearLocalWorkspaceMonth,
  ConflictLocalError,
  createAtomicSqliteSnapshot,
  createLocalProduct,
  createLocalUserByAdmin,
  deleteLocalArchive,
  deleteLocalProduct,
  deleteLocalUserByAdmin,
  exportLocalTransferPackage,
  getLocalBootstrap,
  getLocalPublicAppearance,
  getLocalSlice,
  getLocalUserCount,
  getLocalVersions,
  importLocalTransferPackage,
  listLocalProducts,
  mergeLocalProducts,
  recordLocalAudit,
  registerLocalGuestUser,
  resetAllLocalWorkspaceData,
  saveLocalConfig,
  saveLocalDismissedLegacyKeys,
  saveLocalLogo,
  saveLocalPosTemplates,
  saveLocalRaci,
  saveLocalRbac,
  saveLocalReportPrefs,
  saveLocalSettlements,
  setupFirstLocalSuperAdmin,
  syncLocalReceipts,
  syncLocalStatements,
  syncLocalVending,
  updateLocalProduct,
  updateLocalUserByAdmin,
} from './src/db/sqliteRepo.ts';
import {
  clearLocalSessionCookie,
  hasLocalPermission,
  issueLocalSessionCookie,
  requireAuth,
  requireLocalAnyPerm,
  requireLocalAuth,
  requireLocalPerm,
  resolveLocalUserFromRequest,
  signLocalToken,
  type AuthRequest,
} from './src/middleware/auth.ts';
import { ROLE_LABELS } from './src/services/rbacDefaults.ts';
import type { VersionDomain } from './src/types/app.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GEMINI_DEFAULT_MODEL = 'gemini-4-hydrogen';
const ALLOWED_GEMINI_MODELS = new Set<string>([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
]);

async function getGeminiClient(timeoutMs = 60_000) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  const { GoogleGenAI, ThinkingLevel } = await import('@google/genai');
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return { ai, ThinkingLevel };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s`);
      (err as Error & { name: string }).name = 'TimeoutError';
      reject(err);
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function resolveModel(requested: unknown): string {
  if (typeof requested === 'string' && ALLOWED_GEMINI_MODELS.has(requested.trim())) {
    return requested.trim();
  }
  return GEMINI_DEFAULT_MODEL;
}

function mapGeminiError(err: unknown): {
  httpStatus: number;
  code: string;
  message: string;
} {
  const anyErr = err as { name?: string; status?: number; code?: number | string; message?: string };
  const status = typeof anyErr?.status === 'number' ? anyErr.status : 0;
  const message = String(anyErr?.message || 'Gemini API request failed');

  if (
    anyErr?.name === 'TimeoutError' ||
    anyErr?.name === 'AbortError' ||
    /timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(message)
  ) {
    return { httpStatus: 504, code: 'timeout', message };
  }
  if (
    status === 401 ||
    status === 403 ||
    /API key not valid|API_KEY_INVALID|PERMISSION_DENIED/i.test(message)
  ) {
    return { httpStatus: 401, code: 'bad_key', message };
  }
  if (/insufficient_quota|credit balance|billing/i.test(message)) {
    return { httpStatus: 402, code: 'no_credit', message };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(message)) {
    return { httpStatus: 429, code: 'rate_limited', message };
  }
  if (status === 404 || (status === 400 && /model/i.test(message))) {
    return { httpStatus: 400, code: 'bad_model', message };
  }
  if (status === 400 && /image|mime|inline/i.test(message)) {
    return { httpStatus: 400, code: 'image_rejected', message };
  }
  return { httpStatus: 502, code: 'upstream_error', message };
}

interface IncomingImage {
  mimeType: string;
  data: string;
}

function parseImagesInput(raw: unknown): IncomingImage[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw { httpStatus: 400, code: 'image_rejected', message: 'images must be an array' };
  }
  if (raw.length > 10) {
    throw { httpStatus: 400, code: 'too_many_parts', message: 'Maximum 10 images per request' };
  }
  return raw.map((item) => {
    const img = item as Partial<IncomingImage>;
    const mimeType = typeof img?.mimeType === 'string' ? img.mimeType.trim() : 'image/jpeg';
    const data = typeof img?.data === 'string' ? img.data.trim() : '';
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mimeType) || !data) {
      throw {
        httpStatus: 400,
        code: 'image_rejected',
        message: 'Invalid image payload or mime type',
      };
    }
    return {
      mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
      data,
    };
  });
}

function sendLocalError(res: Response, err: unknown, fallbackStatus = 400) {
  if (err instanceof ConflictLocalError) {
    res.status(409).json({
      error: err.message,
      code: 'CONFLICT',
      domain: err.domain,
      currentVersion: err.currentVersion,
      updatedBy: err.updatedBy,
      serverData: err.serverData,
    });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err || 'Local request failed');
  const status = /not found/i.test(msg)
    ? 404
    : /locked|invalid username|disabled/i.test(msg)
      ? 401
      : /only a super admin|permission denied|cannot/i.test(msg)
        ? 403
        : fallbackStatus;
  res.status(status).json({ error: msg });
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, localModeReady: true, localUsers: getLocalUserCount() });
  });

  // ===== Local SQLite Mode Public & Auth Endpoints =====
  app.get('/api/local/public', (_req: Request, res: Response) => {
    try {
      res.json(getLocalPublicAppearance());
    } catch (err) {
      sendLocalError(res, err, 500);
    }
  });

  app.get('/api/local/auth/status', (_req: Request, res: Response) => {
    try {
      res.json({ hasUsers: getLocalUserCount() > 0 });
    } catch (err) {
      sendLocalError(res, err, 500);
    }
  });

  app.post('/api/local/auth/setup', (req: Request, res: Response) => {
    try {
      const user = setupFirstLocalSuperAdmin({
        username: String(req.body?.username || ''),
        name: String(req.body?.name || ''),
        password: String(req.body?.password || ''),
      });
      const token = issueLocalSessionCookie(req, res, user);
      res.status(201).json({
        user: {
          id: user.id,
          username: user.username,
          name: user.name,
          role: user.role,
          active: user.active,
          lastLogin: user.lastLogin,
          createdAt: user.createdAt,
        },
        token,
      });
    } catch (err) {
      sendLocalError(res, err, 400);
    }
  });

  app.post('/api/local/auth/login', (req: Request, res: Response) => {
    try {
      const user = authenticateLocalUser(
        String(req.body?.username || ''),
        String(req.body?.password || ''),
      );
      const token = issueLocalSessionCookie(req, res, user);
      res.json({
        user: {
          id: user.id,
          username: user.username,
          name: user.name,
          role: user.role,
          active: user.active,
          lastLogin: user.lastLogin,
          createdAt: user.createdAt,
        },
        token,
      });
    } catch (err) {
      sendLocalError(res, err, 401);
    }
  });

  app.post('/api/local/auth/register', (req: Request, res: Response) => {
    try {
      const user = registerLocalGuestUser({
        username: String(req.body?.username || ''),
        name: String(req.body?.name || ''),
        password: String(req.body?.password || ''),
      });
      const token = issueLocalSessionCookie(req, res, user);
      res.status(201).json({
        user: {
          id: user.id,
          username: user.username,
          name: user.name,
          role: user.role,
          active: user.active,
          lastLogin: user.lastLogin,
          createdAt: user.createdAt,
        },
        token,
      });
    } catch (err) {
      sendLocalError(res, err, 400);
    }
  });

  app.post('/api/local/auth/logout', (req: AuthRequest, res: Response) => {
    const user = resolveLocalUserFromRequest(req);
    if (user) {
      try {
        recordLocalAudit({
          user: user.username,
          role: ROLE_LABELS[user.role] || user.role,
          category: 'AUTH',
          action: 'User signed out (local)',
          status: 'SUCCESS',
          detail: 'Signed out locally',
        });
      } catch {
        // ignore audit failure during logout
      }
    }
    clearLocalSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/local/auth/me', (req: AuthRequest, res: Response) => {
    try {
      const user = resolveLocalUserFromRequest(req);
      if (!user) {
        res.json({ user: null });
        return;
      }
      const token = signLocalToken(user);
      res.json({
        user: {
          id: user.id,
          username: user.username,
          name: user.name,
          role: user.role,
          active: user.active,
          lastLogin: user.lastLogin,
          createdAt: user.createdAt,
        },
        token,
      });
    } catch (err) {
      sendLocalError(res, err, 500);
    }
  });

  // ===== Local SQLite Mode Protected Workspace Routes =====
  app.get('/api/local/bootstrap', requireLocalAuth, (req: AuthRequest, res: Response) => {
    try {
      res.json(getLocalBootstrap(req.localUser!));
    } catch (err) {
      sendLocalError(res, err, 500);
    }
  });

  app.get('/api/local/versions', requireLocalAuth, (_req: AuthRequest, res: Response) => {
    try {
      res.json(getLocalVersions());
    } catch (err) {
      sendLocalError(res, err, 500);
    }
  });

  app.get('/api/local/slice/:domain', requireLocalAuth, (req: AuthRequest, res: Response) => {
    const domain = String(req.params.domain || '') as Exclude<VersionDomain, 'products'>;
    const allowedDomains = new Set<Exclude<VersionDomain, 'products'>>([
      'receipts',
      'statements',
      'vending',
      'settlements',
      'posTemplates',
      'reportPrefs',
      'config',
    ]);
    if (!allowedDomains.has(domain)) {
      res.status(400).json({ error: 'Unknown workspace domain.' });
      return;
    }
    try {
      res.json(getLocalSlice(domain));
    } catch (err) {
      sendLocalError(res, err, 500);
    }
  });

  app.put(
    '/api/local/config',
    requireLocalAuth,
    requireLocalPerm('act.manageConfig'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          saveLocalConfig(
            req.body?.config,
            String(req.body?.detail || ''),
            req.body?.expectedVersion,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/report-prefs',
    requireLocalAuth,
    requireLocalAnyPerm(['act.edit', 'act.manageConfig']),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          saveLocalReportPrefs(
            req.body?.reportPrefs,
            String(req.body?.detail || ''),
            req.body?.expectedVersion,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/logo',
    requireLocalAuth,
    requireLocalPerm('act.manageConfig'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(saveLocalLogo(String(req.body?.dataUrl || ''), req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/rbac',
    requireLocalAuth,
    requireLocalPerm('act.manageRbac'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(saveLocalRbac(req.body?.rbac, String(req.body?.detail || ''), req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/raci',
    requireLocalAuth,
    requireLocalPerm('act.manageRbac'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          saveLocalRaci(
            req.body?.raci,
            req.body?.rbac,
            typeof req.body?.detail === 'string' ? req.body.detail : undefined,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post(
    '/api/local/users',
    requireLocalAuth,
    requireLocalPerm('act.manageUsers'),
    (req: AuthRequest, res: Response) => {
      try {
        res.status(201).json(
          createLocalUserByAdmin({
            username: String(req.body?.username || ''),
            name: String(req.body?.name || ''),
            password: String(req.body?.password || ''),
            role: req.body?.role || 'staff',
            actor: req.localUser!,
          }),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.patch(
    '/api/local/users/:uid',
    requireLocalAuth,
    requireLocalPerm('act.manageUsers'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          updateLocalUserByAdmin({
            uid: String(req.params.uid || ''),
            role: req.body?.role,
            active: typeof req.body?.active === 'boolean' ? req.body.active : undefined,
            newPassword: typeof req.body?.newPassword === 'string' ? req.body.newPassword : undefined,
            action: typeof req.body?.action === 'string' ? req.body.action : undefined,
            detail: typeof req.body?.detail === 'string' ? req.body.detail : undefined,
            status: req.body?.status,
            actor: req.localUser!,
          }),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.delete(
    '/api/local/users/:uid',
    requireLocalAuth,
    requireLocalPerm('act.manageUsers'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          deleteLocalUserByAdmin({
            uid: String(req.params.uid || ''),
            actor: req.localUser!,
          }),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post('/api/local/audit', requireLocalAuth, (req: AuthRequest, res: Response) => {
    try {
      const u = req.localUser!;
      const auditEntry = recordLocalAudit({
        user: u.username,
        role: ROLE_LABELS[u.role] || u.role,
        category: req.body?.category || 'DATA',
        action: String(req.body?.action || 'Event'),
        status: req.body?.status || 'SUCCESS',
        detail: String(req.body?.detail || ''),
      });
      res.json({ auditEntry });
    } catch (err) {
      sendLocalError(res, err, 400);
    }
  });

  app.delete(
    '/api/local/audit',
    requireLocalAuth,
    requireLocalPerm('act.clearAudit'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(clearLocalAuditEntries(req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/receipts',
    requireLocalAuth,
    requireLocalPerm('act.edit'),
    (req: AuthRequest, res: Response) => {
      try {
        const list = Array.isArray(req.body?.receipts) ? req.body.receipts : [];
        res.json(syncLocalReceipts(list, req.body?.expectedVersion, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/statements',
    requireLocalAuth,
    requireLocalPerm('act.edit'),
    (req: AuthRequest, res: Response) => {
      try {
        const list = Array.isArray(req.body?.statements) ? req.body.statements : [];
        res.json(syncLocalStatements(list, req.body?.expectedVersion, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/vending',
    requireLocalAuth,
    requireLocalPerm('act.edit'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(syncLocalVending(req.body?.vending || {}, req.body?.expectedVersion, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/pos-templates',
    requireLocalAuth,
    requireLocalPerm('act.edit'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          saveLocalPosTemplates(
            Array.isArray(req.body?.posTemplates) ? req.body.posTemplates : [],
            typeof req.body?.detail === 'string' ? req.body.detail : undefined,
            req.body?.expectedVersion,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/settlements',
    requireLocalAuth,
    requireLocalPerm('act.edit'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          saveLocalSettlements(
            Array.isArray(req.body?.dailySettlements) ? req.body.dailySettlements : [],
            typeof req.body?.detail === 'string' ? req.body.detail : undefined,
            req.body?.expectedVersion,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post(
    '/api/local/archive',
    requireLocalAuth,
    requireLocalPerm('act.edit'),
    (req: AuthRequest, res: Response) => {
      try {
        const resetActive = Boolean(req.body?.resetActive);
        if (resetActive && !hasLocalPermission(req.localUser!, 'act.delete')) {
          res.status(403).json({ error: 'Permission denied (act.delete required to reset workspace).' });
          return;
        }
        res.json(
          archiveLocalWorkspace(
            String(req.body?.label || ''),
            resetActive,
            req.body?.carryForwardStock !== false,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.delete(
    '/api/local/archives/:id',
    requireLocalAuth,
    requireLocalPerm('act.delete'),
    (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
          res.status(400).json({ error: 'Invalid archive ID.' });
          return;
        }
        res.json(deleteLocalArchive(id, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post(
    '/api/local/reset',
    requireLocalAuth,
    requireLocalPerm('act.resetWorkspace'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(resetAllLocalWorkspaceData(Boolean(req.body?.includeArchives), req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post(
    '/api/local/clear-month',
    requireLocalAuth,
    requireLocalPerm('act.resetWorkspace'),
    (req: AuthRequest, res: Response) => {
      try {
        res.json(
          clearLocalWorkspaceMonth(
            {
              month: String(req.body?.month || ''),
              clearReceipts: Boolean(req.body?.clearReceipts),
              clearStatements: Boolean(req.body?.clearStatements),
              clearSales: Boolean(req.body?.clearSales),
            },
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.get(
    '/api/local/products',
    requireLocalAuth,
    requireLocalAnyPerm(['tab.products', 'tab.receipts', 'tab.vending', 'tab.stock', 'tab.reports']),
    (_req: AuthRequest, res: Response) => {
      try {
        res.json({ products: listLocalProducts() });
      } catch (err) {
        sendLocalError(res, err, 500);
      }
    },
  );

  app.post(
    '/api/local/products',
    requireLocalAuth,
    requireLocalPerm('act.manageProducts'),
    (req: AuthRequest, res: Response) => {
      try {
        res.status(201).json(createLocalProduct(req.body?.input || {}, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post(
    '/api/local/products/bulk-import',
    requireLocalAuth,
    requireLocalAnyPerm(['act.manageProducts', 'act.edit']),
    (req: AuthRequest, res: Response) => {
      try {
        const items = Array.isArray(req.body?.items) ? req.body.items : [];
        res.json(bulkImportLocalProducts(items, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.post(
    '/api/local/products/merge',
    requireLocalAuth,
    requireLocalPerm('act.manageProducts'),
    (req: AuthRequest, res: Response) => {
      try {
        const targetId = Number(req.body?.targetId);
        const sourceIds = Array.isArray(req.body?.sourceIds) ? req.body.sourceIds.map(Number) : [];
        res.json(mergeLocalProducts(targetId, sourceIds, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/products/legacy-dismissed',
    requireLocalAuth,
    requireLocalAnyPerm(['act.manageProducts', 'act.edit']),
    (req: AuthRequest, res: Response) => {
      try {
        const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
        res.json(
          saveLocalDismissedLegacyKeys(
            keys,
            typeof req.body?.detail === 'string' ? req.body.detail : undefined,
            req.localUser!,
          ),
        );
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.put(
    '/api/local/products/:id',
    requireLocalAuth,
    requireLocalPerm('act.manageProducts'),
    (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
          res.status(400).json({ error: 'Invalid product ID.' });
          return;
        }
        res.json(updateLocalProduct(id, req.body?.input || {}, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.delete(
    '/api/local/products/:id',
    requireLocalAuth,
    requireLocalAnyPerm(['act.manageProducts', 'act.delete']),
    (req: AuthRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id)) {
          res.status(400).json({ error: 'Invalid product ID.' });
          return;
        }
        res.json(deleteLocalProduct(id, String(req.body?.label || ''), req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  // ===== Portable PC-to-PC Transfer & Atomic Snapshot =====
  app.get(
    '/api/local/transfer/export',
    requireLocalAuth,
    requireLocalAnyPerm(['tab.backup', 'act.manageConfig']),
    (req: AuthRequest, res: Response) => {
      try {
        const pkg = exportLocalTransferPackage(req.localUser!);
        const dateSlug = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="coop-mart-transfer-${dateSlug}.json"`);
        res.send(JSON.stringify(pkg, null, 2));
      } catch (err) {
        sendLocalError(res, err, 500);
      }
    },
  );

  app.post(
    '/api/local/transfer/import',
    requireLocalAuth,
    requireLocalAnyPerm(['tab.backup', 'act.manageConfig']),
    (req: AuthRequest, res: Response) => {
      try {
        const mode = req.body?.mode === 'replace' ? 'replace' : 'merge';
        if (
          mode === 'replace' &&
          !hasLocalPermission(req.localUser!, 'act.manageConfig') &&
          !hasLocalPermission(req.localUser!, 'act.resetWorkspace')
        ) {
          res.status(403).json({ error: 'Administrator permission is required to replace local workspace data.' });
          return;
        }
        res.json(importLocalTransferPackage(req.body?.package, mode, req.localUser!));
      } catch (err) {
        sendLocalError(res, err, 400);
      }
    },
  );

  app.get(
    '/api/local/transfer/snapshot.db',
    requireLocalAuth,
    requireLocalAnyPerm(['tab.backup', 'act.manageConfig']),
    (req: AuthRequest, res: Response) => {
      let snapshotPath = '';
      const cleanup = () => {
        if (snapshotPath && fs.existsSync(snapshotPath)) {
          fs.promises.unlink(snapshotPath).catch(() => {});
        }
      };
      try {
        snapshotPath = createAtomicSqliteSnapshot();
        const dateSlug = new Date().toISOString().slice(0, 10);
        recordLocalAudit({
          user: req.localUser!.username,
          role: ROLE_LABELS[req.localUser!.role] || req.localUser!.role,
          category: 'EXPORT',
          action: 'Downloaded SQLite database snapshot',
          status: 'SUCCESS',
          detail: `Exported atomic snapshot coop-mart-sqlite-${dateSlug}.db`,
        });
        res.on('close', cleanup);
        res.download(snapshotPath, `coop-mart-sqlite-${dateSlug}.db`, (err) => {
          cleanup();
          if (err && !res.headersSent) {
            sendLocalError(res, err, 500);
          }
        });
      } catch (err) {
        cleanup();
        sendLocalError(res, err, 500);
      }
    },
  );

  // ===== Gemini AI Endpoints (Authenticated via Firebase ID Token OR Local Session) =====
  app.get('/api/gemini/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const configured = Boolean((process.env.GEMINI_API_KEY || '').trim());
    res.json({
      configured,
      fastModel: GEMINI_DEFAULT_MODEL,
      deepModel: GEMINI_DEFAULT_MODEL,
      models: Array.from(ALLOWED_GEMINI_MODELS),
    });
  });

  app.get('/api/gemini/models', requireAuth, (_req: AuthRequest, res: Response) => {
    res.json({
      models: Array.from(ALLOWED_GEMINI_MODELS),
    });
  });

  app.post('/api/gemini/test', requireAuth, async (req: AuthRequest, res: Response) => {
    const localAuthorized =
      Boolean(req.localUser) &&
      req.localUser!.role !== 'guest' &&
      hasLocalPermission(req.localUser!, 'act.edit');
    if (!req.user && !localAuthorized) {
      res.status(403).json({
        code: 'forbidden',
        message: 'Permission denied: an active non-guest account with edit access is required to test AI.',
      });
      return;
    }

    const client = await getGeminiClient(25_000);
    if (!client) {
      res.status(503).json({
        code: 'no_key',
        message: 'GEMINI_API_KEY is not configured in .env or Settings > Secrets.',
      });
      return;
    }

    const model = resolveModel(req.body?.model);
    try {
      const response = await withTimeout(
        client.ai.models.generateContent({
          model,
          contents: 'Reply with the single word OK.',
          config: {
            thinkingConfig: { thinkingLevel: client.ThinkingLevel.LOW },
          },
        }),
        25_000,
        'Gemini connection test',
      );
      res.json({ reply: (response.text || 'OK').trim(), model });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.httpStatus).json({ code: mapped.code, message: mapped.message });
    }
  });

  app.post('/api/gemini/json', requireAuth, async (req: AuthRequest, res: Response) => {
    const localAuthorized =
      Boolean(req.localUser) &&
      req.localUser!.role !== 'guest' &&
      hasLocalPermission(req.localUser!, 'act.edit');
    if (!req.user && !localAuthorized) {
      res.status(403).json({
        code: 'forbidden',
        message: 'Permission denied: an active non-guest account with edit access is required to use AI.',
      });
      return;
    }

    const client = await getGeminiClient(90_000);
    if (!client) {
      res.status(503).json({
        code: 'no_key',
        message: 'GEMINI_API_KEY is not configured in .env or Settings > Secrets.',
      });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt || prompt.length > 120_000) {
      res.status(400).json({
        code: 'bad_request',
        message: 'Prompt is required and must be under 120,000 characters.',
      });
      return;
    }

    let images: IncomingImage[] = [];
    try {
      images = parseImagesInput(req.body?.images);
    } catch (err) {
      const e = err as { httpStatus?: number; code?: string; message?: string };
      res.status(e.httpStatus || 400).json({
        code: e.code || 'image_rejected',
        message: e.message || 'Invalid images',
      });
      return;
    }

    const modelTier = req.body?.modelTier === 'complex' ? 'complex' : 'default';
    const model = resolveModel(req.body?.model);

    const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = [
      ...images.map((img) => ({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      })),
      {
        text: `${prompt}\n\nReply with one JSON object only, no other text.`,
      },
    ];

    try {
      const callGenerate = () =>
        client.ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: {
              thinkingLevel:
                modelTier === 'complex' ? client.ThinkingLevel.HIGH : client.ThinkingLevel.LOW,
            },
          },
        });

      let response;
      const started = Date.now();
      try {
        response = await withTimeout(callGenerate(), 85_000, 'Gemini document extraction');
      } catch (firstErr) {
        const anyFirst = firstErr as { status?: number; message?: string };
        const isTransient =
          anyFirst?.status === 503 ||
          /UNAVAILABLE|high demand|temporarily unavailable/i.test(String(anyFirst?.message || ''));
        if (!isTransient || Date.now() - started > 45_000) {
          throw firstErr;
        }
        await new Promise((r) => setTimeout(r, 1500));
        response = await withTimeout(callGenerate(), 60_000, 'Gemini document extraction retry');
      }

      const txt = String(response.text || '');
      const stripped = txt.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
      const firstBrace = stripped.indexOf('{');
      const lastBrace = stripped.lastIndexOf('}');
      const candidate =
        firstBrace >= 0 && lastBrace > firstBrace
          ? stripped.slice(firstBrace, lastBrace + 1)
          : stripped;

      let parsed: unknown;
      try {
        parsed = JSON.parse(candidate);
      } catch {
        res.status(502).json({
          code: 'invalid_json',
          message: 'Model output was not valid JSON.',
        });
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        res.status(502).json({
          code: 'invalid_json',
          message: 'Model output was not a JSON object.',
        });
        return;
      }

      res.json({ data: parsed });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.httpStatus).json({ code: mapped.code, message: mapped.message });
    }
  });

  const httpServer = http.createServer(app);
  const port = resolveServerPort();

  let vitePromise: Promise<import('vite').ViteDevServer> | null = null;
  const ensureVite = () => {
    if (!vitePromise) {
      const hmrDisabled = process.env.DISABLE_HMR === 'true';
      vitePromise = import('vite').then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            hmr: hmrDisabled ? false : { server: httpServer },
            ws: hmrDisabled ? false : { server: httpServer },
          },
          appType: 'spa',
        }),
      );
      vitePromise.catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
      });
    }
    return vitePromise;
  };

  if (process.env.NODE_ENV !== 'production') {
    app.use(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const vite = await ensureVite();
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
    process.exit(1);
  });
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Co-op Mart Back-Office server listening on http://0.0.0.0:${port}`);
    if (process.env.NODE_ENV !== 'production') {
      setImmediate(() => {
        void ensureVite();
      });
    }
  });
}

function resolveServerPort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isInteger(n) && n > 0 && n < 65536) return n;
    } else if (arg.startsWith('--port=')) {
      const n = Number(arg.slice('--port='.length));
      if (Number.isInteger(n) && n > 0 && n < 65536) return n;
    }
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (
    Number.isInteger(envPort) &&
    envPort > 0 &&
    envPort < 65536 &&
    envPort !== nginxPort
  ) {
    return envPort;
  }
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT);
  if (Number.isInteger(defaultAppPort) && defaultAppPort > 0 && defaultAppPort < 65536) {
    return defaultAppPort;
  }
  return 3000;
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
