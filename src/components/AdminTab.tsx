import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Calendar, Check, Copy, KeyRound, Laptop, Loader2, ShieldCheck, Trash2, UserPlus, X } from 'lucide-react';
import type {
  AccentTheme,
  AdminSubTab,
  AppConfig,
  AuditCategory,
  AuditEntry,
  AuditStatus,
  BankStatementResult,
  PermissionId,
  RaciCode,
  RaciMatrix,
  RaciModuleId,
  RbacMatrix,
  ReceiptRecord,
  RoleId,
  SessionState,
  TabId,
  ThemeMode,
  UserAccount,
  VendingSaleRow,
} from '../types/app';
import type { AppMode, ConnectionGuideInfo } from '../services/api';
import {
  DEFAULT_CONFIG,
  DEFAULT_RACI,
  DEFAULT_RBAC,
  PERMISSIONS,
  RACI_MODULES,
  ROLE_LABELS,
  ROLES,
  applyRaciToRbac,
  exportAuditFile,
} from '../services/auth';
import { loadImage, readAsDataURL } from '../services/receiptLogic';
import { ADMIN_NAV_ITEMS, NAV_TABS } from './SidebarNav';
import { BackupTab, type BackupDbStats } from './BackupTab';
import { KnowledgeBaseTab } from './KnowledgeBaseTab';
import { SetupTab } from './SetupTab';
import {
  SortTh,
  cmpDate,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface AdminTabProps {
  appMode?: AppMode;
  session: SessionState;
  config: AppConfig;
  logoSrc: string;
  users: UserAccount[];
  rbac: RbacMatrix;
  raci: RaciMatrix;
  audit: AuditEntry[];
  receipts: ReceiptRecord[];
  statements: BankStatementResult[];
  vendingSales: VendingSaleRow[];
  dbStats?: BackupDbStats;
  connectionGuide: ConnectionGuideInfo | null;
  adminSub?: AdminSubTab;
  onChangeAdminSub?: (sub: AdminSubTab) => void;
  can: (perm: PermissionId) => boolean;
  onUpdateConfig: (next: AppConfig, detail: string) => void;
  onUpdateLogo: (dataUrl: string) => void;
  onUpdateUserRole: (uid: string, email: string, nextRole: RoleId) => void;
  onToggleUserActive: (uid: string, email: string, nextActive: boolean) => void;
  onDeleteUser: (uid: string, email: string) => void;
  onCreateLocalUser?: (params: {
    username: string;
    name: string;
    password: string;
    role: RoleId;
  }) => Promise<void>;
  onResetLocalPassword?: (
    uid: string,
    username: string,
    newPassword: string,
  ) => Promise<void>;
  onUpdateRbac: (next: RbacMatrix, detail: string) => void;
  onUpdateRaci: (nextRaci: RaciMatrix, nextRbac: RbacMatrix | undefined, detail: string) => void;
  onClearAudit: () => void;
  onLog: (cat: AuditCategory, action: string, detail: string, status?: AuditStatus) => void;
  onAiStatusChanged: () => void;
  onSettingsRestored: () => void;
  onWorkspaceImported?: () => Promise<void> | void;
  onResetAllData: (opts: { includeArchives: boolean; clearLocalRules: boolean }) => Promise<void>;
  onClearMonthData: (opts: {
    month: string;
    clearReceipts: boolean;
    clearStatements: boolean;
    clearSales: boolean;
  }) => Promise<void>;
  onNotify: (msg: string, tone?: 'ok' | 'bad') => void;
}

type AdminSub = AdminSubTab;

export const AdminTab: React.FC<AdminTabProps> = ({
  appMode = 'online',
  session,
  config,
  logoSrc,
  users,
  rbac,
  raci,
  audit,
  receipts,
  statements,
  vendingSales,
  dbStats,
  connectionGuide,
  adminSub,
  onChangeAdminSub,
  can,
  onUpdateConfig,
  onUpdateLogo,
  onUpdateUserRole,
  onToggleUserActive,
  onDeleteUser,
  onCreateLocalUser,
  onResetLocalPassword,
  onUpdateRbac,
  onUpdateRaci,
  onClearAudit,
  onLog,
  onAiStatusChanged,
  onSettingsRestored,
  onWorkspaceImported,
  onResetAllData,
  onClearMonthData,
  onNotify,
}) => {
  const pendingGuests = useMemo(
    () => users.filter((u) => u.role === 'guest' && u.active),
    [users],
  );

  const availableSubs: { id: AdminSub; label: string; visible: boolean; badge?: number }[] = [
    { id: 'cfg', label: 'Settings & Config', visible: can('act.manageConfig') },
    {
      id: 'users',
      label: 'Users & Access',
      visible: can('act.manageUsers'),
      badge: pendingGuests.length,
    },
    { id: 'rbac', label: 'Roles & RACI', visible: can('act.manageRbac') },
    { id: 'setup', label: 'AI Setup', visible: can('tab.setup') },
    { id: 'backup', label: 'Backup & Restore', visible: can('tab.backup') },
    { id: 'audit', label: 'Audit Log', visible: can('act.viewAudit') },
    {
      id: 'kb',
      label: 'Knowledge Base',
      visible: session.role === 'superadmin' && can('tab.kb'),
    },
  ];

  const firstVisible = availableSubs.find((s) => s.visible)?.id || 'audit';
  const [localSub, setLocalSub] = useState<AdminSub>(adminSub || firstVisible);
  const currentSub = adminSub ?? localSub;
  const activeSub = availableSubs.some((s) => s.id === currentSub && s.visible)
    ? currentSub
    : firstVisible;
  const selectSub = (nextSub: AdminSub) => {
    setLocalSub(nextSub);
    onChangeAdminSub?.(nextSub);
  };

  // Draft Config state
  const [draftCfg, setDraftCfg] = useState<AppConfig>(config);
  const [cfgMsg, setCfgMsg] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const logoFileRef = useRef<HTMLInputElement>(null);

  // Local user creation & password reset state
  const [newLocUser, setNewLocUser] = useState('');
  const [newLocName, setNewLocName] = useState('');
  const [newLocRole, setNewLocRole] = useState<RoleId>('staff');
  const [newLocPw, setNewLocPw] = useState('');
  const [creatingLocUser, setCreatingLocUser] = useState(false);

  const [resetPwTarget, setResetPwTarget] = useState<{ id: string; username: string } | null>(
    null,
  );
  const [resetPwValue, setResetPwValue] = useState('');
  const [resettingPw, setResettingPw] = useState(false);

  // Reset All Data modal state
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetIncludeArchives, setResetIncludeArchives] = useState(true);
  const [resetClearRules, setResetClearRules] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  // Clear Specific Month modal state
  const availableDataMonths = useMemo(() => {
    const months = new Set<string>();
    receipts.forEach((r) => {
      const m = String(r.d?.date || '').trim().slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(m)) months.add(m);
    });
    statements.forEach((st) => {
      (st.txns || []).forEach((t) => {
        const dt = new Date(t.date);
        if (!Number.isNaN(dt.getTime())) months.add(dt.toISOString().slice(0, 7));
      });
    });
    vendingSales.forEach((s) => {
      const m = String(s.dateIso || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(m)) months.add(m);
    });
    return [...months].sort().reverse();
  }, [receipts, statements, vendingSales]);

  const [clearMonthModalOpen, setClearMonthModalOpen] = useState(false);
  const [clearMonthTarget, setClearMonthTarget] = useState('');
  const [clearMonthReceipts, setClearMonthReceipts] = useState(true);
  const [clearMonthStatements, setClearMonthStatements] = useState(true);
  const [clearMonthSales, setClearMonthSales] = useState(true);
  const [clearingMonth, setClearingMonth] = useState(false);
  const [clearMonthError, setClearMonthError] = useState('');

  const selectedMonthCounts = useMemo(() => {
    const m = clearMonthTarget.trim();
    if (!/^\d{4}-\d{2}$/.test(m)) {
      return { receipts: 0, statementTxns: 0, statements: 0, sales: 0 };
    }
    const rCount = receipts.filter(
      (r) => String(r.d?.date || '').trim().slice(0, 7) === m,
    ).length;
    let stCount = 0;
    let stTxnCount = 0;
    statements.forEach((st) => {
      const hits = (st.txns || []).filter((t) => {
        const dt = new Date(t.date);
        return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 7) === m;
      }).length;
      if (hits > 0) {
        stCount += 1;
        stTxnCount += hits;
      }
    });
    const sCount = vendingSales.filter((s) => String(s.dateIso || '').startsWith(m)).length;
    return { receipts: rCount, statementTxns: stTxnCount, statements: stCount, sales: sCount };
  }, [clearMonthTarget, receipts, statements, vendingSales]);

  useEffect(() => {
    setDraftCfg(config);
  }, [config]);

  const copySnippet = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
    } catch {
      onNotify('Copy failed — please select and copy the text manually.', 'bad');
    }
  };

  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const img = await loadImage(await readAsDataURL(f));
      const k = Math.min(1, 300 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/png');
      onUpdateLogo(data);
      setCfgMsg('Workspace logo updated across all report headers.');
      onNotify('Workspace logo updated.', 'ok');
    } catch {
      onNotify('Logo file could not be read. Try a PNG or JPG.', 'bad');
    }
  };

  // Audit & table sort states
  const [auQ, setAuQ] = useState('');
  const [auCat, setAuCat] = useState('');
  const [auStatus, setAuStatus] = useState('');
  const [clearArmed, setClearArmed] = useState(false);
  const [userSort, setUserSort] = useState<
    SortState<'username' | 'name' | 'role' | 'status' | 'lastLogin'> | null
  >(null);
  const [auditSort, setAuditSort] = useState<
    SortState<'ts' | 'user' | 'role' | 'category' | 'action' | 'status' | 'detail'> | null
  >(null);

  const sortedUsers = useMemo(
    () =>
      sortByState(users, userSort, {
        username: (a, b) => cmpText(a.username, b.username),
        name: (a, b) => cmpText(a.name, b.name),
        role: (a, b) => cmpText(a.role, b.role),
        status: (a, b) => {
          const sa = !a.active ? 'Disabled' : a.role === 'guest' ? 'Pending' : 'Approved';
          const sb = !b.active ? 'Disabled' : b.role === 'guest' ? 'Pending' : 'Approved';
          return cmpText(sa, sb);
        },
        lastLogin: (a, b) => cmpDate(a.lastLogin, b.lastLogin),
      }),
    [users, userSort],
  );

  const filteredAudit = useMemo(() => {
    const q = auQ.trim().toLowerCase();
    const list = audit.filter((e) => {
      if (auCat && e.category !== auCat) return false;
      if (auStatus && e.status !== auStatus) return false;
      if (
        q &&
        !`${e.user} ${e.role} ${e.action} ${e.detail}`.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    return sortByState(list, auditSort, {
      ts: (a, b) => cmpDate(a.ts, b.ts),
      user: (a, b) => cmpText(a.user, b.user),
      role: (a, b) => cmpText(a.role, b.role),
      category: (a, b) => cmpText(a.category, b.category),
      action: (a, b) => cmpText(a.action, b.action),
      status: (a, b) => cmpText(a.status, b.status),
      detail: (a, b) => cmpText(a.detail, b.detail),
    });
  }, [audit, auQ, auCat, auStatus, auditSort]);

  const auditStats = useMemo(() => {
    const denied = audit.filter((e) => e.status === 'DENIED').length;
    const warns = audit.filter((e) => e.status === 'WARNING').length;
    const exportsCount = audit.filter((e) => e.category === 'EXPORT').length;
    return { total: audit.length, denied, warns, exportsCount };
  }, [audit]);

  const handleSaveCfg = () => {
    const cleanAppName =
      (draftCfg.appName || '').trim().slice(0, 80) || DEFAULT_CONFIG.appName;
    const savedCfg: AppConfig = {
      ...draftCfg,
      appName: cleanAppName,
      currency: draftCfg.currency.trim() || 'RM',
      timeoutMins: Math.max(0, Math.min(480, Number(draftCfg.timeoutMins) || 0)),
      auditCap: Math.max(100, Math.min(5000, Number(draftCfg.auditCap) || 1000)),
    };
    setDraftCfg(savedCfg);
    onUpdateConfig(
      savedCfg,
      `Updated system config (app="${cleanAppName}", theme=${savedCfg.theme}, timeout=${savedCfg.timeoutMins}m)`,
    );
    setCfgMsg('Configuration saved.');
    onNotify('Configuration saved.', 'ok');
  };

  const handleResetCfg = () => {
    setDraftCfg(DEFAULT_CONFIG);
    onUpdateConfig(DEFAULT_CONFIG, 'Reset system configuration to defaults');
    setCfgMsg('Reset to default settings.');
    onNotify('Configuration reset to defaults.', 'ok');
  };

  const handleTogglePerm = (role: RoleId, perm: PermissionId) => {
    if (role === 'superadmin') {
      onNotify('Super Admin retains all system and RACI governance permissions.', 'bad');
      return;
    }
    const next: RbacMatrix = {
      ...rbac,
      [role]: {
        ...rbac[role],
        [perm]: !rbac[role][perm],
      },
    };
    onUpdateRbac(
      next,
      `${ROLE_LABELS[role]}: ${perm} set to ${next[role][perm] ? 'allowed' : 'denied'}`,
    );
  };

  const handleChangeRaci = (modId: RaciModuleId, role: RoleId, code: RaciCode) => {
    if (role === 'superadmin') {
      onNotify('Super Admin remains Accountable (A) across all modules.', 'bad');
      return;
    }
    const nextRaci: RaciMatrix = {
      ...raci,
      [modId]: {
        ...raci[modId],
        [role]: code,
      },
    };
    const modDef = RACI_MODULES.find((m) => m.id === modId);
    onUpdateRaci(
      nextRaci,
      undefined,
      `RACI ${modDef?.label || modId}: ${ROLE_LABELS[role]} set to ${code === '-' ? 'None (—)' : code}`,
    );
  };

  const handleSyncMenuFromRaci = () => {
    const synced = applyRaciToRbac(raci, rbac);
    onUpdateRaci(
      raci,
      synced,
      'Applied RACI responsibility matrix to role menus & permissions',
    );
    onNotify('Menus and permissions updated from RACI matrix.', 'ok');
  };

  const proxyCommand = connectionGuide
    ? `cloud-sql-proxy ${connectionGuide.instanceConnectionName} --port 5432`
    : '';

  const envTemplate = connectionGuide
    ? [
        `SQL_HOST=127.0.0.1`,
        `SQL_PORT=5432`,
        `SQL_DB_NAME=${connectionGuide.databaseName}`,
        `SQL_USER=${connectionGuide.appUser}`,
        `SQL_PASSWORD=YOUR_SQL_PASSWORD`,
        `GEMINI_API_KEY=YOUR_GEMINI_API_KEY`,
      ].join('\n')
    : '';

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1100px] mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-5 items-center">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">
              Admin, Settings &amp; Audit
            </h1>
            <p className="text-sm text-white/90 mt-1">
              Manage theme, workspace configuration, team roles, external PC setup, and review the audit trail.
            </p>
          </div>
          <dl className="grid grid-cols-2 md:grid-cols-1 gap-2 min-w-[200px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Active user</dt>
              <dd className="text-sm font-semibold tabular-nums truncate max-w-[240px]">
                {session.username} · {ROLE_LABELS[session.role]}
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Audit events</dt>
              <dd className="text-sm font-semibold tabular-nums">{audit.length}</dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto px-4 py-6 pb-16">
        <div className="flex flex-wrap gap-2 pb-3 mb-5 border-b border-[var(--line)]">
          {availableSubs
            .filter((s) => s.visible)
            .map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => selectSub(s.id)}
                className={`px-4 py-1.5 rounded-lg text-sm font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  activeSub === s.id
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-[var(--accent)] font-semibold'
                    : 'bg-[var(--panel)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]'
                }`}
              >
                <span>{s.label}</span>
                {!!s.badge && s.badge > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-[var(--warnbg)] text-[var(--warn)] text-[11px] font-semibold tabular-nums leading-none">
                    {s.badge}
                  </span>
                )}
              </button>
            ))}
        </div>

        {/* SUBTAB 1: SETTINGS & CONFIG */}
        {activeSub === 'cfg' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="oh-panel rounded-xl p-5">
                <h2 className="font-display text-base font-semibold">
                  Appearance &amp; Workspace
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5 mb-4">
                  Personalize app name, theme mode, logo branding, landing view and workspace label.
                </p>

                <div className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="cfg-app-name"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      App / workspace name (sidebar, login &amp; tab title)
                    </label>
                    <input
                      id="cfg-app-name"
                      maxLength={80}
                      value={draftCfg.appName || ''}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, appName: e.target.value })
                      }
                      placeholder="e.g. Co-op Mart Back-Office"
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-[var(--muted)] mb-1.5">
                      Company / workspace logo (Admin only)
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="w-16 h-16 rounded-xl border border-[var(--line)] bg-[var(--field)] flex items-center justify-center overflow-hidden shrink-0">
                        {logoSrc ? (
                          <img
                            src={logoSrc}
                            alt="Workspace logo"
                            referrerPolicy="no-referrer"
                            className="max-w-full max-h-full object-contain"
                          />
                        ) : (
                          <span className="text-[11px] text-[var(--muted)] text-center px-1">
                            No logo
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => logoFileRef.current?.click()}
                          className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                        >
                          {logoSrc ? 'Change logo' : 'Upload logo'}
                        </button>
                        {logoSrc && (
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateLogo('');
                              setCfgMsg('Workspace logo removed.');
                              onNotify('Workspace logo removed.', 'ok');
                            }}
                            className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <input
                        ref={logoFileRef}
                        type="file"
                        accept="image/*"
                        onChange={handleLogoFile}
                        hidden
                      />
                    </div>
                  </div>

                  <label className="flex items-center gap-2.5 text-sm cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={draftCfg.themeEnabled}
                      onChange={(e) => {
                        const updated = { ...draftCfg, themeEnabled: e.target.checked };
                        setDraftCfg(updated);
                        onUpdateConfig(
                          updated,
                          `CSS theme switcher ${e.target.checked ? 'enabled' : 'disabled'} for users`,
                        );
                      }}
                      className="accent-[var(--accent)] w-4 h-4"
                    />
                    <span>Enable CSS theme switcher in header &amp; profile</span>
                  </label>

                  <div>
                    <div className="text-xs font-semibold text-[var(--muted)] mb-1">
                      Theme mode
                    </div>
                    <div className="inline-flex border border-[var(--line)] rounded-lg overflow-hidden bg-[var(--field)]">
                      {(['light', 'dark', 'system'] as ThemeMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            const updated = { ...draftCfg, theme: m };
                            setDraftCfg(updated);
                            onUpdateConfig(updated, `Theme changed to ${m}`);
                          }}
                          className={`px-3 py-1.5 text-xs font-medium capitalize cursor-pointer ${
                            draftCfg.theme === m
                              ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                              : 'text-[var(--muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="cfg-accent"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      CSS accent palette
                    </label>
                    <select
                      id="cfg-accent"
                      value={draftCfg.accentTheme}
                      onChange={(e) => {
                        const accentTheme = e.target.value as AccentTheme;
                        const updated = { ...draftCfg, accentTheme };
                        setDraftCfg(updated);
                        onUpdateConfig(updated, `CSS accent theme set to ${accentTheme}`);
                      }}
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    >
                      <option value="teal">Emerald Green / Teal (Default)</option>
                      <option value="komas">Komas Putra (Royal Blue · Green · Gold)</option>
                      <option value="blue">Ocean Blue</option>
                      <option value="indigo">Cobalt Indigo</option>
                      <option value="amber">Warm Amber</option>
                      <option value="slate">Graphite Slate</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="cfg-default-tab"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      Default landing tab after sign in
                    </label>
                    <select
                      id="cfg-default-tab"
                      value={draftCfg.defaultTab}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, defaultTab: e.target.value as TabId })
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    >
                      <option value="receipts">Supplier receipts</option>
                      <option value="products">Master Product Catalog</option>
                      <option value="statements">Bank statements</option>
                      <option value="vending">POS Sales Import</option>
                      <option value="stock">Shelf Stock</option>
                      <option value="match">Bank &amp; Cash Recon</option>
                      <option value="reports">Retail Reports &amp; History</option>
                      <option value="admin">Admin &amp; Settings</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="cfg-env"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      Workspace label (shown on login screen)
                    </label>
                    <input
                      id="cfg-env"
                      value={draftCfg.envLabel}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, envLabel: e.target.value })
                      }
                      placeholder="e.g. Branch HQ, Production"
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="cfg-cur"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      Display currency prefix
                    </label>
                    <input
                      id="cfg-cur"
                      value={draftCfg.currency}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, currency: e.target.value })
                      }
                      placeholder="RM"
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>
                </div>
              </div>

              <div className="oh-panel rounded-xl p-5">
                <h2 className="font-display text-base font-semibold">
                  Security &amp; Session Config
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5 mb-4">
                  Manage idle session timeouts and Google identity access rules.
                </p>
                <div className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="cfg-timeout"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      Idle session auto-logout (minutes, 0 = disabled)
                    </label>
                    <input
                      id="cfg-timeout"
                      type="number"
                      min={0}
                      max={480}
                      value={draftCfg.timeoutMins}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, timeoutMins: +e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm tabular-nums"
                    />
                  </div>

                  <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3 text-xs text-[var(--muted)] leading-relaxed">
                    <div className="font-semibold text-[var(--ink)] mb-1 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>
                        {appMode === 'local'
                          ? 'Local SQLite Auth & Session Protection'
                          : 'Google Sign-In Enforcement'}
                      </span>
                    </div>
                    {appMode === 'local'
                      ? 'Accounts are stored in ./data/workspace.db with salted scrypt password hashes and signed HttpOnly session cookies.'
                      : 'Every API request is verified on the server using signed Firebase ID tokens. Password management and MFA are handled directly by Google Workspace / Google Accounts.'}
                  </div>
                </div>
              </div>

              <div className="oh-panel rounded-xl p-5">
                <h2 className="font-display text-base font-semibold">
                  Audit &amp; Safety Config
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5 mb-4">
                  Control audit log retention and event logging rules.
                </p>
                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="cfg-cap"
                      className="block text-xs font-semibold text-[var(--muted)] mb-1"
                    >
                      Maximum audit entries returned
                    </label>
                    <input
                      id="cfg-cap"
                      type="number"
                      min={100}
                      max={5000}
                      step={100}
                      value={draftCfg.auditCap}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, auditCap: +e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm tabular-nums"
                    />
                  </div>
                  <label className="flex items-center gap-2.5 text-sm cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={draftCfg.logExports}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, logExports: e.target.checked })
                      }
                      className="accent-[var(--accent)] w-4 h-4"
                    />
                    <span>Record Excel / CSV exports in audit log</span>
                  </label>
                  <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftCfg.logDenied}
                      onChange={(e) =>
                        setDraftCfg({ ...draftCfg, logDenied: e.target.checked })
                      }
                      className="accent-[var(--accent)] w-4 h-4"
                    />
                    <span>Record permission-denied attempts in audit log</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleSaveCfg}
                className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer"
              >
                Save configuration
              </button>
              <button
                type="button"
                onClick={handleResetCfg}
                className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
              >
                Reset config defaults
              </button>
              {cfgMsg && <span className="text-xs text-[var(--muted)]">{cfgMsg}</span>}
            </div>

            {/* DANGER ZONE: CLEAR SPECIFIC MONTH OR RESET ALL DATA */}
            <div className="oh-panel rounded-xl p-5 md:p-6 border border-[var(--bad)]/40 bg-[var(--bad)]/[0.03] space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1 max-w-2xl">
                  <h2 className="font-display text-base font-semibold text-[var(--bad)] flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>Danger Zone · Clear Month or Reset All Data</span>
                  </h2>
                  <p className="text-xs text-[var(--muted)] leading-relaxed">
                    Clear records for a single month (keeping all other months, stock adjustments, and settings), or wipe all supplier receipts, bank statements, POS sales, daily Z-Read settlements, stock adjustments, and saved archives from the {appMode === 'local' ? 'Local SQLite' : 'Cloud'} workspace to start completely fresh. Team accounts, role permissions, app configuration, company logo, and audit history remain intact.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!can('act.resetWorkspace')}
                    onClick={() => {
                      const defMonth =
                        availableDataMonths[0] || new Date().toISOString().slice(0, 7);
                      setClearMonthTarget(defMonth);
                      setClearMonthReceipts(true);
                      setClearMonthStatements(true);
                      setClearMonthSales(true);
                      setClearMonthError('');
                      setClearMonthModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg oh-btn-danger text-sm cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Calendar className="w-4 h-4" />
                    <span>Clear specific month</span>
                  </button>
                  <button
                    type="button"
                    disabled={!can('act.resetWorkspace')}
                    onClick={() => {
                      setResetIncludeArchives(true);
                      setResetClearRules(false);
                      setResetConfirmText('');
                      setResetError('');
                      setResetModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--bad)] text-white text-sm font-medium hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Reset all data</span>
                  </button>
                </div>
              </div>
              {!can('act.resetWorkspace') && (
                <p className="text-xs text-[var(--bad)]">
                  Super Admin / workspace reset permission (<code className="font-mono-num">act.resetWorkspace</code>) is required to clear monthly data or reset the database.
                </p>
              )}
            </div>

            {/* EXTERNAL PC CONNECTION GUIDE */}
            {connectionGuide && (
              <div className="oh-panel rounded-xl p-5 md:p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold flex items-center gap-2">
                      <Laptop className="w-4 h-4 text-[var(--accent)]" />
                      <span>Connect from Another PC (Shared Cloud SQL)</span>
                    </h2>
                    <p className="text-xs text-[var(--muted)] mt-1 max-w-3xl">
                      If you download this application to run on another Windows, Mac, or Linux computer, follow these steps to connect that PC to the exact same Cloud SQL PostgreSQL database.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3">
                    <div className="text-[11px] font-semibold text-[var(--muted)]">
                      Google Cloud Project ID
                    </div>
                    <div className="font-mono-num text-xs font-medium mt-1 break-all">
                      {connectionGuide.projectId}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3">
                    <div className="text-[11px] font-semibold text-[var(--muted)]">
                      Cloud SQL Region
                    </div>
                    <div className="font-mono-num text-xs font-medium mt-1">
                      {connectionGuide.region}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3">
                    <div className="text-[11px] font-semibold text-[var(--muted)]">
                      Database Name
                    </div>
                    <div className="font-mono-num text-xs font-medium mt-1 break-all">
                      {connectionGuide.databaseName}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3">
                    <div className="text-[11px] font-semibold text-[var(--muted)] flex items-center justify-between gap-2">
                      <span>Instance Connection Name</span>
                      <button
                        type="button"
                        onClick={() =>
                          copySnippet('conn', connectionGuide.instanceConnectionName)
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        {copiedKey === 'conn' ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="font-mono-num text-xs font-medium mt-1 break-all">
                      {connectionGuide.instanceConnectionName}
                    </div>
                  </div>
                </div>

                <ol className="space-y-3 text-xs leading-relaxed text-[var(--ink)] list-decimal pl-5">
                  <li>
                    <strong>Download the app &amp; install Node.js 20+:</strong> Copy the exported project folder onto the second computer, open a terminal inside the folder, and run{' '}
                    <code className="px-1.5 py-0.5 rounded bg-[var(--field)] border border-[var(--line)] font-mono-num">
                      npm install
                    </code>
                    . Keep <code className="font-mono-num">firebase-applet-config.json</code> in the project root so Google Sign-In works identically.
                  </li>
                  <li>
                    <strong>Authenticate &amp; start Cloud SQL Auth Proxy on that PC:</strong> Install the{' '}
                    <code className="font-mono-num">gcloud</code> CLI and Google Cloud SQL Auth Proxy, sign in to your Google Cloud project with{' '}
                    <code className="px-1.5 py-0.5 rounded bg-[var(--field)] border border-[var(--line)] font-mono-num">
                      gcloud auth application-default login
                    </code>
                    {' '}(or set <code className="font-mono-num">GOOGLE_APPLICATION_CREDENTIALS</code> to a Cloud SQL Client service account JSON key), then keep this proxy tunnel running:
                    <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--field)] px-3 py-2">
                      <code className="font-mono-num text-xs break-all">
                        {proxyCommand}
                      </code>
                      <button
                        type="button"
                        onClick={() => copySnippet('proxy', proxyCommand)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded oh-btn-alt text-[11px] shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'proxy' ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  </li>
                  <li>
                    <strong>Create a <code className="font-mono-num">.env</code> file in the downloaded folder:</strong> Point the local Node.js server to the local Auth Proxy port (<code className="font-mono-num">127.0.0.1:5432</code>) and supply your Cloud SQL database user password and Gemini API key (replace the placeholders below with your secrets from Google Cloud Console / AI Studio):
                    <div className="mt-1.5 relative rounded-lg border border-[var(--line)] bg-[var(--field)] p-3">
                      <button
                        type="button"
                        onClick={() => copySnippet('env', envTemplate)}
                        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-1 rounded oh-btn-alt text-[11px] cursor-pointer"
                      >
                        {copiedKey === 'env' ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy .env</span>
                          </>
                        )}
                      </button>
                      <pre className="font-mono-num text-xs whitespace-pre-wrap pr-20">{envTemplate}</pre>
                    </div>
                  </li>
                  <li>
                    <strong>Firebase Authorized Domains:</strong>{' '}
                    <code className="font-mono-num">http://localhost:3000</code> works automatically. If you access the app over a custom hostname or LAN IP, add that hostname under{' '}
                    <strong>Firebase Console → Authentication → Settings → Authorized domains</strong> for project{' '}
                    <code className="font-mono-num">{connectionGuide.projectId}</code>.
                  </li>
                  <li>
                    <strong>Launch the app:</strong> Run{' '}
                    <code className="px-1.5 py-0.5 rounded bg-[var(--field)] border border-[var(--line)] font-mono-num">
                      npm run build &amp;&amp; npm start
                    </code>{' '}
                    (or <code className="font-mono-num">npm run dev</code>) and open{' '}
                    <code className="font-mono-num">http://localhost:3000</code>. Your team accounts, RBAC rules, company logo, receipts, bank statements, and audit trail will sync live with this workspace. (Full-resolution original uploaded image files remain cached in the browser where they were uploaded, while thumbnails and structured records sync via Cloud SQL.)
                  </li>
                </ol>
              </div>
            )}
          </div>
        )}

        {/* SUBTAB: AI SETUP */}
        {activeSub === 'setup' && (
          <SetupTab
            embedded
            onAiStatusChanged={onAiStatusChanged}
            onLog={(a, d) => onLog('CONFIG', a, d, 'SUCCESS')}
          />
        )}

        {/* SUBTAB: BACKUP */}
        {activeSub === 'backup' && (
          <BackupTab
            embedded
            appMode={appMode}
            dbStats={dbStats}
            onSettingsRestored={onSettingsRestored}
            onWorkspaceImported={onWorkspaceImported}
            onNotify={onNotify}
            onLog={(cat, a, d) => onLog(cat, a, d, 'SUCCESS')}
          />
        )}

        {/* SUBTAB: SUPER ADMIN KNOWLEDGE BASE */}
        {activeSub === 'kb' && session.role === 'superadmin' && (
          <KnowledgeBaseTab
            appMode={appMode}
            onNavigateAdminSub={selectSub}
            onNotify={onNotify}
          />
        )}

        {/* SUBTAB: USERS */}
        {activeSub === 'users' && (
          <div className="space-y-5">
            <div className="oh-panel rounded-xl p-5 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[var(--accent)] shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-base font-semibold">
                  {appMode === 'local'
                    ? 'Local PC Team Access & Password Management'
                    : 'Team Access & Admin Approval Directory'}
                </h2>
                <p className="text-xs text-[var(--muted)] mt-1 leading-relaxed">
                  {appMode === 'local'
                    ? 'Team accounts are stored locally in ./data/workspace.db and kept private to this PC. Create accounts directly below or approve self-registered local staff.'
                    : 'Team members sign in with Google and appear here automatically. The first account becomes Super Admin; all subsequent new users start in Guest (Pending) view-only mode until an Admin approves them as Staff, Manager, Auditor, or Admin.'}
                </p>
              </div>
            </div>

            {appMode === 'local' && onCreateLocalUser && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const u = newLocUser.trim();
                  const n = newLocName.trim() || u;
                  if (u.length < 2) {
                    onNotify('Username must be at least 2 characters.', 'bad');
                    return;
                  }
                  if (newLocPw.length < 8) {
                    onNotify('Password must be at least 8 characters.', 'bad');
                    return;
                  }
                  setCreatingLocUser(true);
                  try {
                    await onCreateLocalUser({
                      username: u,
                      name: n,
                      password: newLocPw,
                      role: newLocRole,
                    });
                    setNewLocUser('');
                    setNewLocName('');
                    setNewLocPw('');
                    setNewLocRole('staff');
                  } catch (err: unknown) {
                    onNotify(
                      err instanceof Error ? err.message : 'Failed to create local user.',
                      'bad',
                    );
                  } finally {
                    setCreatingLocUser(false);
                  }
                }}
                className="oh-panel rounded-xl p-5 space-y-3"
              >
                <div className="text-sm font-semibold flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-[var(--accent)]" />
                  <span>Add Local User Account</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label htmlFor="add-loc-user" className="block text-[11px] font-semibold text-[var(--muted)] mb-1">
                      Username
                    </label>
                    <input
                      id="add-loc-user"
                      value={newLocUser}
                      onChange={(e) => setNewLocUser(e.target.value)}
                      placeholder="e.g. cashier1"
                      className="w-full px-3 py-1.5 rounded-lg oh-field text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="add-loc-name" className="block text-[11px] font-semibold text-[var(--muted)] mb-1">
                      Display Name
                    </label>
                    <input
                      id="add-loc-name"
                      value={newLocName}
                      onChange={(e) => setNewLocName(e.target.value)}
                      placeholder="e.g. Cashier Aisyah"
                      className="w-full px-3 py-1.5 rounded-lg oh-field text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="add-loc-role" className="block text-[11px] font-semibold text-[var(--muted)] mb-1">
                      Role
                    </label>
                    <select
                      id="add-loc-role"
                      value={newLocRole}
                      onChange={(e) => setNewLocRole(e.target.value as RoleId)}
                      className="w-full px-3 py-1.5 rounded-lg oh-field text-xs"
                    >
                      {ROLES.filter(
                        (r) => r.id !== 'superadmin' || session.role === 'superadmin',
                      ).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="add-loc-pw" className="block text-[11px] font-semibold text-[var(--muted)] mb-1">
                      Initial Password (min 8)
                    </label>
                    <input
                      id="add-loc-pw"
                      type="password"
                      autoComplete="new-password"
                      value={newLocPw}
                      onChange={(e) => setNewLocPw(e.target.value)}
                      placeholder="••••••••"
                      className="w-full px-3 py-1.5 rounded-lg oh-field text-xs"
                    />
                  </div>
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={creatingLocUser}
                    className="px-4 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {creatingLocUser ? 'Creating…' : 'Create Local Account'}
                  </button>
                </div>
              </form>
            )}

            {pendingGuests.length > 0 && (
              <div className="rounded-xl border border-[var(--warn)] bg-[var(--warnbg)] p-4 text-xs text-[var(--warn)]">
                <strong>
                  {pendingGuests.length} user{pendingGuests.length === 1 ? '' : 's'} awaiting Admin approval:
                </strong>{' '}
                Click <strong>Approve (Staff)</strong> or pick a role in the table below to grant full access. Until approved, they can only view existing records as a Guest.
              </div>
            )}

            <div className="oh-panel rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-[var(--accent2)] text-white text-left text-xs">
                      <SortTh label="Email / Account" colKey="username" sort={userSort} onSort={(k, d) => setUserSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Name" colKey="name" sort={userSort} onSort={(k, d) => setUserSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Role" colKey="role" sort={userSort} onSort={(k, d) => setUserSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Status" colKey="status" sort={userSort} onSort={(k, d) => setUserSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Last sign-in" colKey="lastLogin" sort={userSort} onSort={(k, d) => setUserSort((c) => toggleSortState(c, k, d))} defaultDir="desc" className="py-2.5 px-3" />
                      <th className="py-2.5 px-3 font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedUsers.map((u) => {
                      const isSelf = u.id === session.userId;
                      const protectedSuper = u.role === 'superadmin' && session.role !== 'superadmin';
                      const lockedRow = isSelf || protectedSuper;
                      const isPending = u.role === 'guest' && u.active;
                      return (
                        <tr
                          key={u.id}
                          className={`border-b border-[var(--line)] hover:bg-[var(--field)]/60 ${
                            isPending ? 'bg-[var(--warnbg)]/35' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3 font-mono-num text-xs font-medium">
                            {u.username}
                            {isSelf && (
                              <span className="text-[var(--muted)] font-sans ml-1">
                                (you)
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">{u.name}</td>
                          <td className="py-2.5 px-3">
                            <select
                              value={u.role}
                              disabled={lockedRow}
                              aria-label={`Role for ${u.username}`}
                              onChange={(e) => {
                                const r = e.target.value as RoleId;
                                onUpdateUserRole(u.id, u.username, r);
                              }}
                              className="px-2 py-1 rounded-md oh-field text-xs disabled:opacity-60"
                            >
                              {ROLES.map((r) => (
                                <option
                                  key={r.id}
                                  value={r.id}
                                  disabled={
                                    r.id === 'superadmin' && session.role !== 'superadmin'
                                  }
                                >
                                  {r.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2.5 px-3 text-xs">
                            {!u.active ? (
                              <span className="text-[var(--bad)] font-medium">
                                Disabled
                              </span>
                            ) : isPending ? (
                              <span className="text-[var(--warn)] font-semibold">
                                Pending Approval
                              </span>
                            ) : (
                              <span className="text-[var(--ok)] font-medium">Approved</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-[var(--muted)] tabular-nums">
                            {u.lastLogin
                              ? new Date(u.lastLogin).toLocaleString('en-GB')
                              : 'Never'}
                          </td>
                          <td className="py-2.5 px-3">
                            {!lockedRow ? (
                              <div className="flex flex-wrap gap-1.5">
                                {isPending && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateUserRole(u.id, u.username, 'staff')
                                    }
                                    className="px-2.5 py-1 rounded-md oh-btn-primary text-xs cursor-pointer"
                                  >
                                    Approve (Staff)
                                  </button>
                                )}
                                {appMode === 'local' && onResetLocalPassword && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResetPwTarget({ id: u.id, username: u.username });
                                      setResetPwValue('');
                                    }}
                                    className="px-2.5 py-1 rounded-md oh-btn-alt text-xs inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <KeyRound className="w-3 h-3" />
                                    <span>Reset PW</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    onToggleUserActive(u.id, u.username, !u.active)
                                  }
                                  className="px-2.5 py-1 rounded-md oh-btn-alt text-xs cursor-pointer"
                                >
                                  {u.active ? 'Disable' : 'Enable'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteUser(u.id, u.username)}
                                  className="px-2.5 py-1 rounded-md oh-btn-danger text-xs cursor-pointer"
                                >
                                  Remove
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-[var(--muted)]">
                                {protectedSuper ? 'Super Admin locked' : '—'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* SUBTAB 3: ROLES, RACI & MENU MATRIX */}
        {activeSub === 'rbac' && (
          <div className="space-y-6">
            {/* Live Menu Differentiation Preview */}
            <div className="oh-panel rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold">
                    Sidebar Menu Preview by Role
                  </h2>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Shows which sidebar items each user role sees right now. Super Admin, Admin, Manager, Staff, and Auditor automatically see differentiated menus.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSyncMenuFromRaci}
                  className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer shrink-0"
                >
                  Sync Menu &amp; Permissions from RACI
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {ROLES.map((r) => {
                  const rolePerms = rbac[r.id] || DEFAULT_RBAC[r.id];
                  const mainMenus = NAV_TABS.filter((t) => rolePerms[t.perm]).map((t) => t.label);
                  const adminMenus = rolePerms['tab.admin']
                    ? ADMIN_NAV_ITEMS.filter((a) => rolePerms[a.perm]).map((a) => a.label)
                    : [];
                  return (
                    <div
                      key={r.id}
                      className="rounded-xl border border-[var(--line)] bg-[var(--field)]/60 p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--ink)]">{r.label}</span>
                        <span className="text-[11px] font-medium text-[var(--accent)] tabular-nums">
                          {mainMenus.length + adminMenus.length} menu item(s)
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--muted)] leading-snug">{r.desc}</p>
                      <div className="text-[11px] pt-1 space-y-1">
                        <div>
                          <span className="font-semibold text-[var(--ink)]">Workspace: </span>
                          <span className="text-[var(--muted)]">
                            {mainMenus.length ? mainMenus.join(', ') : 'None'}
                          </span>
                        </div>
                        <div>
                          <span className="font-semibold text-[var(--ink)]">Administration: </span>
                          <span className={adminMenus.length ? 'text-[var(--accent)] font-medium' : 'text-[var(--muted)]'}>
                            {adminMenus.length ? adminMenus.join(', ') : 'Hidden (Normal user)'}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* RACI Functional Responsibility Matrix */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold">
                    RACI Responsibility Matrix
                  </h2>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Assign <strong>A</strong> (Accountable · full control), <strong>R</strong> (Responsible · execute/edit), <strong>C</strong> (Consulted · review/export), <strong>I</strong> (Informed · read-only), or <strong>—</strong> (Hidden/No access), then click <strong>Sync Menu &amp; Permissions from RACI</strong>.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="px-2 py-0.5 rounded border border-[var(--accent)]/40 bg-[var(--accent)]/12 text-[var(--accent)] font-semibold">A · Accountable</span>
                  <span className="px-2 py-0.5 rounded border border-[var(--ok)]/40 bg-[var(--okbg)] text-[var(--ok)] font-semibold">R · Responsible</span>
                  <span className="px-2 py-0.5 rounded border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] font-semibold">C · Consulted</span>
                  <span className="px-2 py-0.5 rounded border border-[var(--line)] bg-[var(--panel)] text-[var(--muted)] font-semibold">I · Informed</span>
                  <span className="px-2 py-0.5 rounded border border-[var(--line)] text-[var(--muted)]">— · Hidden</span>
                </div>
              </div>

              <div className="oh-panel rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-[var(--accent2)] text-white text-left">
                        <th className="py-2.5 px-4 font-semibold min-w-[230px]">Function / Module</th>
                        {ROLES.map((r) => (
                          <th key={r.id} className="py-2.5 px-2.5 font-semibold text-center w-28">
                            {r.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(['Operations', 'Reconciliation', 'Administration'] as const).map((grp) => (
                        <React.Fragment key={grp}>
                          <tr className="bg-[var(--field)]">
                            <td
                              colSpan={ROLES.length + 1}
                              className="py-1.5 px-4 text-[11px] font-semibold text-[var(--accent)]"
                            >
                              {grp}
                            </td>
                          </tr>
                          {RACI_MODULES.filter((m) => m.group === grp).map((m) => (
                            <tr
                              key={m.id}
                              className="border-b border-[var(--line)] hover:bg-[var(--field)]/40"
                            >
                              <td className="py-2 px-4">
                                <div className="font-medium text-[var(--ink)]">{m.label}</div>
                                <div className="text-[11px] text-[var(--muted)]">{m.desc}</div>
                              </td>
                              {ROLES.map((r) => {
                                const code = raci[m.id]?.[r.id] || '-';
                                const locked = r.id === 'superadmin';
                                const toneClass =
                                  code === 'A'
                                    ? 'border-[var(--accent)]/50 bg-[var(--accent)]/12 text-[var(--accent)] font-bold'
                                    : code === 'R'
                                      ? 'border-[var(--ok)]/40 bg-[var(--okbg)] text-[var(--ok)] font-semibold'
                                      : code === 'C'
                                        ? 'border-[var(--line)] bg-[var(--field)] text-[var(--ink)] font-semibold'
                                        : 'border-[var(--line)] bg-[var(--panel)] text-[var(--muted)]';
                                return (
                                  <td key={r.id} className="py-2 px-2 text-center">
                                    <select
                                      value={code}
                                      disabled={locked}
                                      aria-label={`RACI ${m.label} for ${r.label}`}
                                      onChange={(e) =>
                                        handleChangeRaci(
                                          m.id,
                                          r.id,
                                          e.target.value as RaciCode,
                                        )
                                      }
                                      className={`w-16 px-2 py-1 rounded-md border text-xs text-center cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed ${toneClass}`}
                                    >
                                      <option value="A">A</option>
                                      <option value="R">R</option>
                                      <option value="C">C</option>
                                      <option value="I">I</option>
                                      <option value="-">—</option>
                                    </select>
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Granular Menu & Action Permissions (RBAC) */}
            <div className="space-y-3">
              <div>
                <h2 className="font-display text-base font-semibold">
                  Menu &amp; Action Permissions (Fine-Grain RBAC)
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Fine-tune individual sidebar menus and actions per role. Changes save immediately across the Cloud workspace.
                </p>
              </div>
              <div className="oh-panel rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="bg-[var(--accent2)] text-white text-left text-xs">
                        <th className="py-2.5 px-4 font-semibold">Permission / Menu</th>
                        {ROLES.map((r) => (
                          <th key={r.id} className="py-2.5 px-3 font-semibold text-center w-24">
                            {r.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(['Workspace Tabs', 'Actions & Admin'] as const).map((grp) => (
                        <React.Fragment key={grp}>
                          <tr className="bg-[var(--field)]">
                            <td
                              colSpan={ROLES.length + 1}
                              className="py-2 px-4 text-xs font-semibold text-[var(--accent)]"
                            >
                              {grp}
                            </td>
                          </tr>
                          {PERMISSIONS.filter((p) => p.group === grp).map((p) => (
                            <tr
                              key={p.id}
                              className="border-b border-[var(--line)] hover:bg-[var(--field)]/40"
                            >
                              <td className="py-2.5 px-4 text-xs">{p.label}</td>
                              {ROLES.map((r) => (
                                <td key={r.id} className="py-2.5 px-3 text-center">
                                  <input
                                    type="checkbox"
                                    checked={!!rbac[r.id]?.[p.id]}
                                    disabled={r.id === 'superadmin'}
                                    onChange={() => handleTogglePerm(r.id, p.id)}
                                    aria-label={`${r.label}: ${p.label}`}
                                    className="w-4 h-4 accent-[var(--accent)] cursor-pointer disabled:opacity-65 disabled:cursor-not-allowed"
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onUpdateRaci(
                      structuredClone(DEFAULT_RACI),
                      structuredClone(DEFAULT_RBAC),
                      'Reset RACI and RBAC permissions to defaults',
                    );
                    onNotify('RACI and RBAC permissions reset to defaults.', 'ok');
                  }}
                  className="px-3.5 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                >
                  Reset RACI &amp; roles to defaults
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SUBTAB 4: AUDIT LOG */}
        {activeSub === 'audit' && (
          <div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Total recorded events</div>
                <div className="text-xl font-bold tabular-nums mt-0.5">
                  {auditStats.total}
                </div>
              </div>
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Exports tracked</div>
                <div className="text-xl font-bold tabular-nums mt-0.5">
                  {auditStats.exportsCount}
                </div>
              </div>
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Warnings</div>
                <div className="text-xl font-bold tabular-nums text-[var(--warn)] mt-0.5">
                  {auditStats.warns}
                </div>
              </div>
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Permission denied</div>
                <div className="text-xl font-bold tabular-nums text-[var(--bad)] mt-0.5">
                  {auditStats.denied}
                </div>
              </div>
            </div>

            <div className="oh-panel rounded-xl p-3 mb-4 flex flex-wrap gap-2.5 items-center">
              <input
                value={auQ}
                onChange={(e) => setAuQ(e.target.value)}
                placeholder="Search user, action, detail…"
                aria-label="Search audit log"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg oh-field text-sm"
              />
              <select
                value={auCat}
                onChange={(e) => setAuCat(e.target.value)}
                aria-label="Filter by category"
                className="px-3 py-1.5 rounded-lg oh-field text-sm"
              >
                <option value="">All categories</option>
                <option value="AUTH">AUTH</option>
                <option value="RBAC">RBAC</option>
                <option value="CONFIG">CONFIG</option>
                <option value="DATA">DATA</option>
                <option value="EXPORT">EXPORT</option>
                <option value="SECURITY">SECURITY</option>
              </select>
              <select
                value={auStatus}
                onChange={(e) => setAuStatus(e.target.value)}
                aria-label="Filter by status"
                className="px-3 py-1.5 rounded-lg oh-field text-sm"
              >
                <option value="">All statuses</option>
                <option value="SUCCESS">SUCCESS</option>
                <option value="DENIED">DENIED</option>
                <option value="WARNING">WARNING</option>
              </select>

              {can('act.exportAudit') && (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      await exportAuditFile(filteredAudit, 'xlsx');
                      onLog('EXPORT', 'Exported Audit Log (XLSX)', `${filteredAudit.length} events`);
                    }}
                    className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Download Excel
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await exportAuditFile(filteredAudit, 'csv');
                      onLog('EXPORT', 'Exported Audit Log (CSV)', `${filteredAudit.length} events`);
                    }}
                    className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    CSV
                  </button>
                </>
              )}

              {can('act.clearAudit') && (
                <button
                  type="button"
                  onClick={() => {
                    if (!clearArmed) {
                      setClearArmed(true);
                      setTimeout(() => setClearArmed(false), 4000);
                      return;
                    }
                    setClearArmed(false);
                    onClearAudit();
                  }}
                  className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {clearArmed ? 'Click again to clear' : 'Clear log'}
                </button>
              )}
            </div>

            <div className="oh-panel rounded-xl overflow-hidden">
              <div className="overflow-auto max-h-[500px]">
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 z-10 bg-[var(--accent2)] text-white text-left">
                    <tr>
                      <SortTh label="Timestamp" colKey="ts" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} defaultDir="desc" className="py-2.5 px-3" />
                      <SortTh label="User" colKey="user" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Role" colKey="role" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Category" colKey="category" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Action" colKey="action" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Status" colKey="status" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                      <SortTh label="Detail" colKey="detail" sort={auditSort} onSort={(k, d) => setAuditSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAudit.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="py-8 text-center text-[var(--muted)]"
                        >
                          No audit events match the current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredAudit.slice(0, 400).map((e) => (
                        <tr
                          key={e.id}
                          className="border-b border-[var(--line)] hover:bg-[var(--field)]/50"
                        >
                          <td className="py-2 px-3 font-mono-num whitespace-nowrap text-[var(--muted)]">
                            {new Date(e.ts).toLocaleString('en-GB')}
                          </td>
                          <td className="py-2 px-3 font-medium whitespace-nowrap">
                            {e.user}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap text-[var(--muted)]">
                            {e.role}
                          </td>
                          <td className="py-2 px-3 font-mono-num whitespace-nowrap">
                            {e.category}
                          </td>
                          <td className="py-2 px-3 font-medium whitespace-nowrap">
                            {e.action}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap font-semibold">
                            <span
                              className={
                                e.status === 'SUCCESS'
                                  ? 'text-[var(--ok)]'
                                  : e.status === 'DENIED'
                                    ? 'text-[var(--bad)]'
                                    : 'text-[var(--warn)]'
                              }
                            >
                              {e.status}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-[var(--muted)]">{e.detail}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-xs text-[var(--muted)] mt-2">
              Showing {Math.min(filteredAudit.length, 400)} of {filteredAudit.length} matching events.
            </p>
          </div>
        )}
      </div>

      {resetModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-all-modal-title"
          onClick={() => {
            if (!resetting) setResetModalOpen(false);
          }}
        >
          <div
            className="oh-panel rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-2xl border border-[var(--bad)]/40"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[var(--bad)]">
                <div className="w-9 h-9 rounded-xl bg-[var(--bad)]/12 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="reset-all-modal-title" className="font-display text-base font-semibold text-[var(--ink)]">
                    Reset all workspace data?
                  </h3>
                  <p className="text-xs text-[var(--muted)]">
                    This action cannot be undone.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={resetting}
                onClick={() => setResetModalOpen(false)}
                aria-label="Close reset dialog"
                className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-3.5 text-xs space-y-2">
              <div className="font-semibold text-[var(--ink)]">
                The following Cloud workspace &amp; cached data will be permanently deleted:
              </div>
              <ul className="list-disc pl-5 space-y-1 text-[var(--muted)]">
                <li>All Supplier Receipts and extracted line items / breakdowns</li>
                <li>All Bank Statements and parsed transactions</li>
                <li>All POS sales imports, saved batch history, daily Z-Read settlements, product mappings, and shelf stock adjustments</li>
              </ul>
              <div className="pt-1 text-[11px] text-[var(--ok)]">
                Team user accounts, RBAC roles, app configuration, company logo, and audit history will be kept intact.
              </div>
            </div>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={resetIncludeArchives}
                  disabled={resetting}
                  onChange={(e) => setResetIncludeArchives(e.target.checked)}
                  className="mt-0.5 accent-[var(--bad)] w-4 h-4"
                />
                <span>
                  <strong className="text-[var(--ink)]">Also delete all saved monthly archives</strong>
                  <span className="block text-[var(--muted)]">
                    Uncheck if you want to keep past archived snapshots in Reports while clearing only active entries.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={resetClearRules}
                  disabled={resetting}
                  onChange={(e) => setResetClearRules(e.target.checked)}
                  className="mt-0.5 accent-[var(--bad)] w-4 h-4"
                />
                <span>
                  <strong className="text-[var(--ink)]">Also clear local learned receipt memory &amp; custom rules</strong>
                  <span className="block text-[var(--muted)]">
                    Resets remembered supplier item names, custom brands, and bank category rules saved in this browser.
                  </span>
                </span>
              </label>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="reset-confirm-input" className="block text-xs font-medium text-[var(--ink)]">
                Type <code className="px-1.5 py-0.5 rounded bg-[var(--field)] border border-[var(--line)] font-mono-num text-[var(--bad)]">RESET</code> to confirm:
              </label>
              <input
                id="reset-confirm-input"
                type="text"
                value={resetConfirmText}
                disabled={resetting}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="Type RESET"
                autoComplete="off"
                className="w-full px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--field)] text-sm font-mono-num focus:outline-none focus:border-[var(--bad)]"
              />
            </div>

            {resetError && (
              <div className="rounded-lg border border-[var(--bad)] bg-[var(--bad)]/10 px-3 py-2 text-xs text-[var(--bad)]">
                {resetError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={resetting}
                onClick={() => setResetModalOpen(false)}
                className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetting || resetConfirmText.trim().toUpperCase() !== 'RESET'}
                onClick={async () => {
                  setResetError('');
                  setResetting(true);
                  try {
                    await onResetAllData({
                      includeArchives: resetIncludeArchives,
                      clearLocalRules: resetClearRules,
                    });
                    setResetModalOpen(false);
                  } catch (err: unknown) {
                    setResetError(
                      err instanceof Error ? err.message : 'Failed to reset workspace data.',
                    );
                  } finally {
                    setResetting(false);
                  }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--bad)] text-white text-sm font-medium hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {resetting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Resetting…</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Confirm &amp; reset all data</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {clearMonthModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-month-modal-title"
          onClick={() => {
            if (!clearingMonth) setClearMonthModalOpen(false);
          }}
        >
          <div
            className="oh-panel rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-2xl border border-[var(--bad)]/40"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[var(--bad)]">
                <div className="w-9 h-9 rounded-xl bg-[var(--bad)]/12 flex items-center justify-center shrink-0">
                  <Calendar className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="clear-month-modal-title" className="font-display text-base font-semibold text-[var(--ink)]">
                    Clear data for a specific month
                  </h3>
                  <p className="text-xs text-[var(--muted)]">
                    Only records in the selected month will be removed from the Cloud workspace.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={clearingMonth}
                onClick={() => setClearMonthModalOpen(false)}
                aria-label="Close clear month dialog"
                className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <label htmlFor="clear-month-input" className="block text-xs font-medium text-[var(--ink)]">
                Select month (YYYY-MM)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="clear-month-input"
                  type="month"
                  value={clearMonthTarget}
                  disabled={clearingMonth}
                  onChange={(e) => setClearMonthTarget(e.target.value)}
                  className="px-3 py-2 rounded-lg oh-field text-sm font-mono-num"
                />
                {availableDataMonths.slice(0, 6).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={clearingMonth}
                    onClick={() => setClearMonthTarget(m)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-mono-num border cursor-pointer ${
                      clearMonthTarget === m
                        ? 'border-[var(--bad)] bg-[var(--bad)]/10 text-[var(--bad)] font-semibold'
                        : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-3.5 space-y-2.5 text-xs">
              <div className="font-semibold text-[var(--ink)]">
                Choose what to clear for {clearMonthTarget || 'selected month'}:
              </div>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={clearMonthReceipts}
                    disabled={clearingMonth}
                    onChange={(e) => setClearMonthReceipts(e.target.checked)}
                    className="accent-[var(--bad)] w-4 h-4"
                  />
                  <span>Supplier Receipts</span>
                </span>
                <span className="font-mono-num text-[var(--muted)]">
                  {selectedMonthCounts.receipts} receipt(s)
                </span>
              </label>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={clearMonthSales}
                    disabled={clearingMonth}
                    onChange={(e) => setClearMonthSales(e.target.checked)}
                    className="accent-[var(--bad)] w-4 h-4"
                  />
                  <span>POS Sales Imports</span>
                </span>
                <span className="font-mono-num text-[var(--muted)]">
                  {selectedMonthCounts.sales} sale row(s)
                </span>
              </label>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={clearMonthStatements}
                    disabled={clearingMonth}
                    onChange={(e) => setClearMonthStatements(e.target.checked)}
                    className="accent-[var(--bad)] w-4 h-4"
                  />
                  <span>Bank Statement Transactions</span>
                </span>
                <span className="font-mono-num text-[var(--muted)]">
                  {selectedMonthCounts.statementTxns} txn(s)
                </span>
              </label>
              <div className="pt-1 text-[11px] text-[var(--ok)]">
                All other months, stock adjustments, product mappings, saved archives, and settings stay untouched.
              </div>
            </div>

            {clearMonthError && (
              <div className="rounded-lg border border-[var(--bad)] bg-[var(--bad)]/10 px-3 py-2 text-xs text-[var(--bad)]">
                {clearMonthError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={clearingMonth}
                onClick={() => setClearMonthModalOpen(false)}
                className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  clearingMonth ||
                  !/^\d{4}-\d{2}$/.test(clearMonthTarget) ||
                  (!clearMonthReceipts && !clearMonthStatements && !clearMonthSales) ||
                  ((clearMonthReceipts ? selectedMonthCounts.receipts : 0) +
                    (clearMonthSales ? selectedMonthCounts.sales : 0) +
                    (clearMonthStatements ? selectedMonthCounts.statementTxns : 0) ===
                    0)
                }
                onClick={async () => {
                  setClearMonthError('');
                  setClearingMonth(true);
                  try {
                    await onClearMonthData({
                      month: clearMonthTarget,
                      clearReceipts: clearMonthReceipts,
                      clearStatements: clearMonthStatements,
                      clearSales: clearMonthSales,
                    });
                    setClearMonthModalOpen(false);
                  } catch (err: unknown) {
                    setClearMonthError(
                      err instanceof Error ? err.message : 'Failed to clear month data.',
                    );
                  } finally {
                    setClearingMonth(false);
                  }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--bad)] text-white text-sm font-medium hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {clearingMonth ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Clearing…</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Clear {clearMonthTarget || 'month'} data</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {resetPwTarget && onResetLocalPassword && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (resetPwValue.length < 8) {
                onNotify('New password must be at least 8 characters.', 'bad');
                return;
              }
              setResettingPw(true);
              try {
                await onResetLocalPassword(
                  resetPwTarget.id,
                  resetPwTarget.username,
                  resetPwValue,
                );
                setResetPwTarget(null);
                setResetPwValue('');
              } catch (err: unknown) {
                onNotify(
                  err instanceof Error ? err.message : 'Failed to reset password.',
                  'bad',
                );
              } finally {
                setResettingPw(false);
              }
            }}
            className="oh-panel rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold">
                  Reset Local Password
                </h3>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Set a new password for <strong className="font-mono-num">{resetPwTarget.username}</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetPwTarget(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label htmlFor="reset-loc-pw" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                New Password (min 8 characters)
              </label>
              <input
                id="reset-loc-pw"
                type="password"
                autoComplete="new-password"
                value={resetPwValue}
                onChange={(e) => setResetPwValue(e.target.value)}
                className="w-full px-3 py-2 rounded-lg oh-field text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetPwTarget(null)}
                className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resettingPw}
                className="px-4 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {resettingPw ? 'Saving…' : 'Save New Password'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
