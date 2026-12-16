import type {
  AccentTheme,
  AppConfig,
  AuditCategory,
  AuditEntry,
  AuditStatus,
  PermissionId,
  RbacMatrix,
  RoleId,
  SessionState,
  ThemeMode,
  UserAccount,
} from '../types/app';
import { buildCsv, buildXlsx, lsDel, lsGet, lsJson, lsSet, triggerDownload } from './storage';
import {
  DEFAULT_CONFIG,
  DEFAULT_RACI,
  DEFAULT_RBAC,
  RACI_MODULES,
  ROLE_LABELS,
  applyRaciToRbac,
} from './rbacDefaults';
export {
  DEFAULT_CONFIG,
  DEFAULT_RACI,
  DEFAULT_RBAC,
  RACI_MODULES,
  ROLE_LABELS,
  applyRaciToRbac,
};

const KEY_USERS = 'oh_users_v1';
const KEY_RBAC = 'oh_rbac_v1';
const KEY_AUDIT = 'oh_audit_v1';
const KEY_CFG = 'oh_cfg_v1';
const KEY_SESSION = 'oh_session_v1';
const KEY_LOGO = 'oh_logo_v1';

export const ROLES: { id: RoleId; label: string; desc: string }[] = [
  { id: 'superadmin', label: 'Super Admin', desc: 'Full system ownership, RACI/RBAC governance, AI setup & reset' },
  { id: 'admin', label: 'Admin', desc: 'Store config, users, backups & full retail back-office operations' },
  { id: 'manager', label: 'Manager', desc: 'Operations, catalog, exports & audit view' },
  { id: 'staff', label: 'Staff', desc: 'Daily operations: receipts, bank statements, POS sales & stock' },
  { id: 'viewer', label: 'Auditor', desc: 'Read-only operations & audit log review' },
  { id: 'guest', label: 'Guest (Pending)', desc: 'View-only access until approved by Admin' },
];

export interface PermissionDef {
  id: PermissionId;
  group: 'Workspace Tabs' | 'Actions & Admin';
  label: string;
}

export const PERMISSIONS: PermissionDef[] = [
  { id: 'tab.pos', group: 'Workspace Tabs', label: 'View Live POS Counter & Cash Register' },
  { id: 'tab.posSales', group: 'Workspace Tabs', label: 'View POS Sales Ledger (CRUD & Exports)' },
  { id: 'tab.receipts', group: 'Workspace Tabs', label: 'View Supplier receipts' },
  { id: 'tab.products', group: 'Workspace Tabs', label: 'View Master Products catalog' },
  { id: 'tab.statements', group: 'Workspace Tabs', label: 'View Bank statements' },
  { id: 'tab.vending', group: 'Workspace Tabs', label: 'View POS Sales Import' },
  { id: 'tab.stock', group: 'Workspace Tabs', label: 'View Retail Shelf Stock' },
  { id: 'tab.match', group: 'Workspace Tabs', label: 'View Bank & Cash Reconciliation' },
  { id: 'tab.reports', group: 'Workspace Tabs', label: 'View Retail Reports & P&L' },
  { id: 'tab.admin', group: 'Workspace Tabs', label: 'View Administration menu group' },
  { id: 'tab.backup', group: 'Actions & Admin', label: 'Access Backup & Restore menu' },
  { id: 'tab.setup', group: 'Actions & Admin', label: 'Access AI Setup menu' },
  { id: 'act.edit', group: 'Actions & Admin', label: 'Upload, edit records & run AI reading' },
  { id: 'act.manageProducts', group: 'Actions & Admin', label: 'Create, edit, import & merge Master Products' },
  { id: 'act.export', group: 'Actions & Admin', label: 'Download Excel / CSV / PDF exports' },
  { id: 'act.delete', group: 'Actions & Admin', label: 'Remove or clear individual records' },
  { id: 'act.manageConfig', group: 'Actions & Admin', label: 'Access Settings & Configuration (Store Name, Theme, Logo)' },
  { id: 'act.manageUsers', group: 'Actions & Admin', label: 'Access Users & Access menu (approve/edit users)' },
  { id: 'act.manageRbac', group: 'Actions & Admin', label: 'Access Roles & RACI Governance menu' },
  { id: 'act.viewAudit', group: 'Actions & Admin', label: 'Access Audit Log menu' },
  { id: 'act.exportAudit', group: 'Actions & Admin', label: 'Export Audit Log' },
  { id: 'act.clearAudit', group: 'Actions & Admin', label: 'Clear Audit Log' },
  { id: 'act.resetWorkspace', group: 'Actions & Admin', label: 'Clear month / Reset all Cloud data' },
  { id: 'tab.kb', group: 'Actions & Admin', label: 'Access Super Admin Knowledge Base (KB)' },
];

export async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic digest if subtle unavailable
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function randomSalt(): string {
  const arr = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  return sha256Hex(`${salt}:${password}`);
}

export async function ensureSeedUsers(): Promise<UserAccount[]> {
  const existing = lsJson<UserAccount[] | null>(KEY_USERS, null);
  if (existing && Array.isArray(existing) && existing.length > 0) {
    return existing;
  }
  const seeds: { username: string; name: string; role: RoleId; pw: string }[] = [
    { username: 'admin', name: 'Workspace Admin', role: 'admin', pw: 'Admin@123' },
    { username: 'manager', name: 'Operations Manager', role: 'manager', pw: 'Manager@123' },
    { username: 'staff', name: 'Back-Office Staff', role: 'staff', pw: 'Staff@123' },
    { username: 'auditor', name: 'Compliance Auditor', role: 'viewer', pw: 'Viewer@123' },
  ];
  const now = new Date().toISOString();
  const created: UserAccount[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    const salt = randomSalt();
    const hash = await hashPassword(s.pw, salt);
    created.push({
      id: `usr_${i + 1}`,
      username: s.username,
      name: s.name,
      role: s.role,
      active: true,
      salt,
      hash,
      lastLogin: null,
      failedCount: 0,
      lockedUntil: null,
      createdAt: now,
    });
  }
  lsSet(KEY_USERS, JSON.stringify(created));
  return created;
}

export function loadUsers(): UserAccount[] {
  return lsJson<UserAccount[]>(KEY_USERS, []);
}

export function saveUsers(users: UserAccount[]): void {
  lsSet(KEY_USERS, JSON.stringify(users));
}

export function loadRbac(): RbacMatrix {
  const raw = lsJson<Partial<RbacMatrix> | null>(KEY_RBAC, null);
  if (!raw) return structuredClone(DEFAULT_RBAC);
  const merged = structuredClone(DEFAULT_RBAC);
  (Object.keys(DEFAULT_RBAC) as RoleId[]).forEach((role) => {
    if (raw[role]) {
      merged[role] = { ...DEFAULT_RBAC[role], ...raw[role] };
    }
  });
  return merged;
}

export function saveRbac(matrix: RbacMatrix): void {
  lsSet(KEY_RBAC, JSON.stringify(matrix));
}

export function loadConfig(): AppConfig {
  const raw = lsJson<Partial<AppConfig> | null>(KEY_CFG, null);
  return { ...DEFAULT_CONFIG, ...(raw || {}) };
}

export function saveConfig(cfg: AppConfig): void {
  lsSet(KEY_CFG, JSON.stringify(cfg));
}

export function applyThemeToDom(
  mode: ThemeMode,
  accent: AccentTheme = 'teal',
): void {
  const root = document.documentElement;
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const effectiveDark = mode === 'dark' || (mode === 'system' && prefersDark);
  root.classList.toggle('dark', effectiveDark);
  root.setAttribute('data-theme', effectiveDark ? 'dark' : 'light');
  root.setAttribute('data-theme-mode', mode);
  root.setAttribute('data-accent', accent || 'teal');
}

export function loadWorkspaceLogo(): string {
  return (
    lsGet(KEY_LOGO) ||
    lsGet('rc_logo') ||
    lsGet('bs_logo') ||
    ''
  );
}

export function saveWorkspaceLogo(dataUrl: string): void {
  const clean = dataUrl.trim();
  if (clean) {
    lsSet(KEY_LOGO, clean);
    lsSet('rc_logo', clean);
    lsSet('bs_logo', clean);
  } else {
    lsDel(KEY_LOGO);
    lsDel('rc_logo');
    lsDel('bs_logo');
  }
}

export function loadSession(): SessionState | null {
  try {
    const raw = lsGet(KEY_SESSION) || sessionStorage.getItem(KEY_SESSION);
    if (!raw) return null;
    return JSON.parse(raw) as SessionState;
  } catch {
    return null;
  }
}

export function saveSession(sess: SessionState | null): void {
  if (!sess) {
    lsDel(KEY_SESSION);
    try {
      sessionStorage.removeItem(KEY_SESSION);
    } catch {
      // ignore
    }
    return;
  }
  const str = JSON.stringify(sess);
  if (sess.remember) {
    lsSet(KEY_SESSION, str);
    try {
      sessionStorage.removeItem(KEY_SESSION);
    } catch {
      // ignore
    }
  } else {
    lsDel(KEY_SESSION);
    try {
      sessionStorage.setItem(KEY_SESSION, str);
    } catch {
      // ignore
    }
  }
}

export function loadAudit(): AuditEntry[] {
  return lsJson<AuditEntry[]>(KEY_AUDIT, []);
}

export function saveAudit(entries: AuditEntry[]): void {
  lsSet(KEY_AUDIT, JSON.stringify(entries));
}

export function appendAudit(
  category: AuditCategory,
  action: string,
  detail: string,
  status: AuditStatus = 'SUCCESS',
  actor?: { username: string; role: string },
): AuditEntry[] {
  const cfg = loadConfig();
  const sess = loadSession();
  const entry: AuditEntry = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ts: new Date().toISOString(),
    user: actor?.username || sess?.username || 'system',
    role: actor?.role || (sess ? ROLE_LABELS[sess.role] : 'System'),
    category,
    action,
    status,
    detail,
  };
  const next = [entry, ...loadAudit()].slice(0, Math.max(50, cfg.auditCap || 1000));
  saveAudit(next);
  return next;
}

export async function exportAuditFile(
  entries: AuditEntry[],
  kind: 'xlsx' | 'csv',
): Promise<void> {
  const head = ['Timestamp', 'User', 'Role', 'Category', 'Action', 'Status', 'Detail'];
  const rows = entries.map((e) => [
    new Date(e.ts).toLocaleString('en-GB'),
    e.user,
    e.role,
    e.category,
    e.action,
    e.status,
    e.detail,
  ]);
  const stamp = new Date().toISOString().slice(0, 10);
  if (kind === 'csv') {
    triggerDownload(`Audit-Log_${stamp}.csv`, buildCsv([head, ...rows]));
  } else {
    const blob = await buildXlsx([
      {
        name: 'Audit Log',
        rows: [head, ...rows],
        widths: [22, 16, 14, 12, 28, 12, 48],
        freeze: 1,
        filter: rows.length + 1,
      },
    ]);
    triggerDownload(`Audit-Log_${stamp}.xlsx`, blob);
  }
}
