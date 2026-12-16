import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  ClipboardList,
  Cpu,
  FileText,
  HardDrive,
  Landmark,
  Laptop,
  LogOut,
  Menu,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  ScanBarcode,
  Settings,
  ShieldCheck,
  Store,
  Sun,
  Tags,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type {
  AccentTheme,
  AdminSubTab,
  PermissionId,
  SessionState,
  TabId,
  ThemeMode,
} from '../types/app';
import { ROLE_LABELS } from '../services/auth';

export interface NavTabDef {
  id: TabId;
  label: string;
  perm: PermissionId;
  group: 'Operations' | 'Reconciliation';
  icon: LucideIcon;
}

export const NAV_TABS: NavTabDef[] = [
  { id: 'pos', label: 'POS Counter', perm: 'tab.pos', group: 'Operations', icon: ScanBarcode },
  { id: 'posSales', label: 'POS Sales Ledger', perm: 'tab.posSales', group: 'Operations', icon: FileText },
  { id: 'receipts', label: 'Supplier receipts', perm: 'tab.receipts', group: 'Operations', icon: Receipt },
  { id: 'products', label: 'Products', perm: 'tab.products', group: 'Operations', icon: Tags },
  { id: 'statements', label: 'Bank statements', perm: 'tab.statements', group: 'Operations', icon: Landmark },
  { id: 'vending', label: 'POS Sales Import', perm: 'tab.vending', group: 'Operations', icon: Store },
  { id: 'stock', label: 'Shelf Stock', perm: 'tab.stock', group: 'Operations', icon: Package },
  { id: 'match', label: 'Bank & Cash Recon', perm: 'tab.match', group: 'Reconciliation', icon: ArrowLeftRight },
  { id: 'reports', label: 'Retail Reports', perm: 'tab.reports', group: 'Reconciliation', icon: BarChart3 },
];

export interface AdminNavItemDef {
  sub: AdminSubTab;
  label: string;
  perm: PermissionId;
  icon: LucideIcon;
  badgeKey?: 'pending';
}

export const ADMIN_NAV_ITEMS: AdminNavItemDef[] = [
  { sub: 'cfg', label: 'Settings & Config', perm: 'act.manageConfig', icon: Settings },
  { sub: 'users', label: 'Users & Access', perm: 'act.manageUsers', icon: Users, badgeKey: 'pending' },
  { sub: 'rbac', label: 'Roles & RACI', perm: 'act.manageRbac', icon: ShieldCheck },
  { sub: 'setup', label: 'AI Setup', perm: 'tab.setup', icon: Cpu },
  { sub: 'backup', label: 'Backup & Restore', perm: 'tab.backup', icon: HardDrive },
  { sub: 'audit', label: 'Audit Log', perm: 'act.viewAudit', icon: ClipboardList },
  { sub: 'kb', label: 'Knowledge Base', perm: 'tab.kb', icon: BookOpen },
];

const MAIN_NAV_GROUPS: Array<NavTabDef['group']> = [
  'Operations',
  'Reconciliation',
];

interface SidebarNavProps {
  appName?: string;
  activeTab: TabId;
  adminSub: AdminSubTab;
  session: SessionState;
  theme: ThemeMode;
  accentTheme: AccentTheme;
  themeEnabled: boolean;
  logoSrc?: string;
  pendingCount?: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  can: (perm: PermissionId) => boolean;
  onSelectTab: (tab: TabId) => void;
  onSelectAdminSub: (sub: AdminSubTab) => void;
  onCycleTheme: () => void;
  onToggleAccentTheme: () => void;
  onOpenProfile: () => void;
  onLogout: () => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({
  appName,
  activeTab,
  adminSub,
  session,
  theme,
  accentTheme,
  themeEnabled,
  logoSrc,
  pendingCount = 0,
  collapsed,
  onToggleCollapse,
  can,
  onSelectTab,
  onSelectAdminSub,
  onCycleTheme,
  onToggleAccentTheme,
  onOpenProfile,
  onLogout,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);

  const displayAppName = (appName || '').trim() || 'Co-op Mart Back-Office';
  const brandInitials =
    displayAppName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || 'CM';

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Laptop;
  const themeLabel =
    theme === 'dark' ? 'Dark' : theme === 'light' ? 'Light' : 'System';
  const isKomas = accentTheme === 'komas';
  const accentLabel = isKomas ? 'Komas Gold' : 'Emerald';

  const initials = (session.name || session.username || 'U')
    .trim()
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const visibleTabs = NAV_TABS.filter((t) => can(t.perm));
  const visibleAdminItems = can('tab.admin')
    ? ADMIN_NAV_ITEMS.filter(
        (item) => can(item.perm) && (item.sub !== 'kb' || session.role === 'superadmin'),
      )
    : [];
  const activeTabDef = NAV_TABS.find((t) => t.id === activeTab);
  const activeAdminDef = ADMIN_NAV_ITEMS.find((a) => a.sub === adminSub);
  const mobileHeaderTitle =
    activeTab === 'admin'
      ? activeAdminDef?.label || 'Admin & Settings'
      : activeTabDef?.label || 'Workspace';

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const handleSelect = (tab: TabId) => {
    onSelectTab(tab);
    setMobileOpen(false);
  };

  const handleSelectAdmin = (sub: AdminSubTab) => {
    onSelectAdminSub(sub);
    onSelectTab('admin');
    setMobileOpen(false);
  };

  const renderNavGroups = (isCompact: boolean) => (
    <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
      {MAIN_NAV_GROUPS.map((group) => {
        const items = visibleTabs.filter((t) => t.group === group);
        if (!items.length) return null;
        return (
          <div key={group}>
            {!isCompact && (
              <div className="px-2.5 mb-1.5 text-[11px] font-medium text-[var(--muted)]">
                {group}
              </div>
            )}
            <div role="tablist" aria-orientation="vertical" className="space-y-1">
              {items.map((t) => {
                const Icon = t.icon;
                const selected = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    role="tab"
                    type="button"
                    aria-selected={selected}
                    title={isCompact ? t.label : undefined}
                    onClick={() => handleSelect(t.id)}
                    className={`min-h-[40px] w-full flex items-center rounded-lg text-sm transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                      isCompact ? 'justify-center px-0' : 'justify-between gap-2.5 px-2.5'
                    } ${
                      selected
                        ? 'bg-[var(--accent)]/12 text-[var(--accent)] font-semibold ring-1 ring-[var(--accent)]/25'
                        : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] font-medium'
                    }`}
                  >
                    <span className={`flex items-center min-w-0 ${isCompact ? '' : 'gap-2.5'}`}>
                      <Icon className="w-4 h-4 shrink-0" />
                      {!isCompact && <span className="truncate">{t.label}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {visibleAdminItems.length > 0 && (
        <div>
          {!isCompact && (
            <div className="px-2.5 mb-1.5 flex items-center justify-between gap-1.5 text-[11px] font-medium text-[var(--muted)]">
              <span>Administration</span>
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--accent)]">
                {ROLE_LABELS[session.role]}
              </span>
            </div>
          )}
          <div role="tablist" aria-orientation="vertical" className="space-y-1">
            {visibleAdminItems.map((item) => {
              const Icon = item.icon;
              const selected = activeTab === 'admin' && adminSub === item.sub;
              const showPending = item.badgeKey === 'pending' && pendingCount > 0;
              return (
                <button
                  key={item.sub}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  title={isCompact ? item.label : undefined}
                  onClick={() => handleSelectAdmin(item.sub)}
                  className={`min-h-[40px] w-full flex items-center rounded-lg text-sm transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                    isCompact ? 'justify-center px-0' : 'justify-between gap-2.5 px-2.5'
                  } ${
                    selected
                      ? 'bg-[var(--accent)]/12 text-[var(--accent)] font-semibold ring-1 ring-[var(--accent)]/25'
                      : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] font-medium'
                  }`}
                >
                  <span className={`flex items-center min-w-0 ${isCompact ? '' : 'gap-2.5'}`}>
                    <Icon className="w-4 h-4 shrink-0" />
                    {!isCompact && <span className="truncate">{item.label}</span>}
                  </span>
                  {showPending && !isCompact && (
                    <span
                      title={`${pendingCount} pending approval`}
                      className="px-1.5 py-0.5 rounded bg-[var(--warnbg)] text-[var(--warn)] text-[11px] font-semibold tabular-nums leading-none shrink-0"
                    >
                      {pendingCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  const renderFooter = (isCompact: boolean) => (
    <div className="p-3 border-t border-[var(--line)] space-y-2 shrink-0">
      <button
        type="button"
        onClick={() => {
          setMobileOpen(false);
          onOpenProfile();
        }}
        title={`${session.username} · ${ROLE_LABELS[session.role]}`}
        className={`w-full min-h-[42px] flex items-center rounded-lg border border-[var(--line)] bg-[var(--field)] hover:border-[var(--accent)] transition-colors duration-150 cursor-pointer ${
          isCompact ? 'justify-center p-1.5' : 'gap-2.5 px-2.5 py-1.5 text-left'
        }`}
      >
        <span className="w-7 h-7 rounded-md oh-header-grad text-[11px] font-bold flex items-center justify-center shrink-0">
          {initials}
        </span>
        {!isCompact && (
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-[var(--ink)] truncate">
              {session.name || session.username}
            </span>
            <span className="block text-[11px] text-[var(--muted)] truncate">
              {ROLE_LABELS[session.role]}
            </span>
          </span>
        )}
      </button>

      {themeEnabled && (
        <button
          type="button"
          onClick={onToggleAccentTheme}
          title={
            isKomas
              ? 'Color theme: Komas (Royal Blue · Green · Gold) — click to switch to Emerald'
              : 'Color theme: Emerald Green — click to switch to Komas (Royal Blue · Green · Gold)'
          }
          className={`w-full min-h-[36px] flex items-center rounded-lg border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs font-medium hover:border-[var(--accent)] transition-colors duration-150 cursor-pointer whitespace-nowrap ${
            isCompact ? 'justify-center px-0' : 'justify-between px-2.5 gap-2'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className={`w-3.5 h-3.5 rounded-sm shrink-0 border border-black/15 ${
                isKomas ? 'oh-swatch-komas' : 'oh-swatch-emerald'
              }`}
            />
            {!isCompact && <span className="truncate">{accentLabel}</span>}
          </span>
          {!isCompact && (
            <span className="text-[11px] text-[var(--muted)] shrink-0">
              Switch
            </span>
          )}
        </button>
      )}

      <div className={`flex gap-1.5 ${isCompact ? 'flex-col' : 'items-center'}`}>
        {themeEnabled && (
          <button
            type="button"
            onClick={onCycleTheme}
            title={`Theme: ${themeLabel} (click to switch)`}
            className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs font-medium hover:border-[var(--accent)] transition-colors duration-150 cursor-pointer whitespace-nowrap ${
              isCompact ? 'w-full px-0' : 'flex-1 px-2.5'
            }`}
          >
            <ThemeIcon className="w-3.5 h-3.5 shrink-0" />
            {!isCompact && <span>{themeLabel}</span>}
          </button>
        )}
        <button
          type="button"
          onClick={onLogout}
          title="Sign out"
          className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg oh-btn-alt text-xs transition-colors duration-150 cursor-pointer whitespace-nowrap ${
            isCompact ? 'w-full px-0' : themeEnabled ? 'flex-1 px-2.5' : 'w-full px-2.5'
          }`}
        >
          <LogOut className="w-3.5 h-3.5 shrink-0" />
          {!isCompact && <span>Sign out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Mobile / tablet compact top bar */}
      <header className="lg:hidden sticky top-0 z-30 h-14 bg-[var(--panel)] border-b border-[var(--line)] px-3 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileOpen}
            className="w-11 h-11 -ml-1.5 inline-flex items-center justify-center rounded-lg text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-display font-semibold text-sm text-[var(--ink)] truncate">
            {mobileHeaderTitle}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {themeEnabled && (
            <button
              type="button"
              onClick={onCycleTheme}
              aria-label={`Switch theme (${themeLabel})`}
              className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] cursor-pointer"
            >
              <ThemeIcon className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Account preferences"
            className="h-10 px-2 inline-flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs cursor-pointer"
          >
            <span className="w-6 h-6 rounded-md oh-header-grad text-[11px] font-bold flex items-center justify-center">
              {initials}
            </span>
          </button>
        </div>
      </header>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex" role="dialog" aria-modal="true" aria-label="Workspace navigation">
          <div
            className="fixed inset-0 bg-black/45"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[85vw] h-full bg-[var(--panel)] border-r border-[var(--line)] flex flex-col shadow-2xl">
            <div className="h-14 px-4 border-b border-[var(--line)] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                {logoSrc ? (
                  <img
                    src={logoSrc}
                    alt="Workspace logo"
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-lg object-contain border border-[var(--line)] bg-[var(--field)] shrink-0"
                  />
                ) : (
                  <span className="w-8 h-8 rounded-lg oh-header-grad font-display font-bold text-xs flex items-center justify-center shrink-0">
                    {brandInitials}
                  </span>
                )}
                <span className="font-display font-semibold text-sm text-[var(--ink)] truncate">
                  {displayAppName}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {renderNavGroups(false)}
            {renderFooter(false)}
          </aside>
        </div>
      )}

      {/* Desktop persistent left sidebar */}
      <aside
        aria-label="Workspace navigation"
        className={`hidden lg:flex lg:flex-col lg:sticky lg:top-0 lg:h-screen lg:shrink-0 bg-[var(--panel)] border-r border-[var(--line)] ${
          collapsed ? 'lg:w-[76px]' : 'lg:w-64'
        }`}
      >
        <div
          className={`h-16 border-b border-[var(--line)] flex items-center shrink-0 ${
            collapsed ? 'justify-center px-2' : 'justify-between gap-2 px-4'
          }`}
        >
          {!collapsed && (
            <div className="flex items-center gap-2.5 min-w-0">
              {logoSrc ? (
                <img
                  src={logoSrc}
                  alt="Workspace logo"
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-lg object-contain border border-[var(--line)] bg-[var(--field)] shrink-0"
                />
              ) : (
                <span className="w-8 h-8 rounded-lg oh-header-grad font-display font-bold text-xs flex items-center justify-center shrink-0">
                  {brandInitials}
                </span>
              )}
              <span className="font-display font-semibold text-sm text-[var(--ink)] truncate" title={displayAppName}>
                {displayAppName}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleCollapse}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer shrink-0"
          >
            {collapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        {renderNavGroups(collapsed)}
        {renderFooter(collapsed)}
      </aside>
    </>
  );
};
