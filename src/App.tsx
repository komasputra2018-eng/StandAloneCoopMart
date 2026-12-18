import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { AlertCircle, CheckCircle2, Cloud, Loader2, X } from 'lucide-react';
import type {
  AccentTheme,
  AdminSubTab,
  AppConfig,
  AuditCategory,
  AuditEntry,
  AuditStatus,
  BankStatementResult,
  CatalogProduct,
  CatalogProductInput,
  DailyZReadSettlement,
  PermissionId,
  PosImportBatch,
  PosTemplate,
  RaciMatrix,
  RbacMatrix,
  ReceiptRecord,
  ReportVendingPrefs,
  RoleId,
  SessionState,
  TabId,
  ThemeMode,
  UserAccount,
  VendingWorkspaceData,
  VersionDomain,
  WorkspaceArchiveRecord,
  WorkspaceVersions,
} from './types/app';

const EMPTY_REPORT_PREFS: ReportVendingPrefs = {
  productOverrides: {},
  keywordRules: [],
  monthlyExpenses: {},
};

const DEFAULT_WORKSPACE_VERSIONS: WorkspaceVersions = {
  receipts: 'v0',
  statements: 'v0',
  vending: 'v0',
  settlements: 'v0',
  posTemplates: 'v0',
  reportPrefs: 'v0',
  config: 'v0',
  products: 'v0',
  updatedBy: {},
};

interface WorkspaceConflict {
  domain: VersionDomain;
  currentVersion: string;
  updatedBy: string;
  serverData: unknown;
}

const DOMAIN_LABELS: Record<VersionDomain, string> = {
  receipts: 'Supplier Receipts',
  statements: 'Bank Statements',
  vending: 'POS Sales & Stock',
  settlements: 'Daily Z-Read Settlements',
  posTemplates: 'POS Import Templates',
  reportPrefs: 'Report Category & Expense Settings',
  config: 'Workspace Settings',
  products: 'Master Product Catalog',
};

import {
  DEFAULT_CONFIG,
  DEFAULT_RACI,
  DEFAULT_RBAC,
  ROLE_LABELS,
  applyThemeToDom,
} from './services/auth';
import {
  archiveWorkspaceInCloud,
  bulkImportCatalogProducts,
  clearCloudAudit,
  clearWorkspaceMonthInCloud,
  CloudConflictError,
  createCatalogProduct,
  createLocalUserAccount,
  deleteCatalogProduct,
  deleteCloudArchive,
  deleteCloudUser,
  fetchLocalSessionMe,
  fetchPublicAppearance,
  fetchWorkspaceBootstrap,
  fetchWorkspaceSlice,
  fetchWorkspaceVersions,
  getAppMode,
  loginLocalAccount,
  logoutLocalAccount,
  mergeCatalogProducts,
  recordCloudAudit,
  registerLocalAccount,
  resetAllWorkspaceDataInCloud,
  saveCloudConfig,
  saveCloudLogo,
  saveCloudPosTemplates,
  saveCloudRaci,
  saveCloudRbac,
  saveCloudReportPrefs,
  saveCloudSettlements,
  saveDismissedLegacyKeys,
  setAppMode,
  setupLocalSuperAdmin,
  subscribeAppMode,
  syncReceiptsToCloud,
  syncStatementsToCloud,
  syncVendingToCloud,
  updateCatalogProduct,
  updateCloudUser,
  type AppMode,
  type ConnectionGuideInfo,
  type WorkspaceBootstrap,
} from './services/api';
import { auth, googleAuthProvider } from './lib/firebase';
import { aiSample } from './services/ai';
import { loadSavedReceipts, persistReceipts } from './services/receiptLogic';
import { loadSavedStatements, persistStatements } from './services/bankLogic';
import {
  dedupPurchases,
  mergeDailySettlements,
  saveStoredPurchaseFiles,
  saveVendingMappings,
  saveVendingStockEdits,
} from './services/vendingLogic';
import { lsDel, lsGet, lsSet } from './services/storage';
import { normCatalogText } from './services/stockCore';
import { LoginGate } from './components/LoginGate';
import { SidebarNav, ADMIN_NAV_ITEMS, NAV_TABS } from './components/SidebarNav';
import { PosTab } from './components/PosTab';
import { PosSalesTab } from './components/PosSalesTab';
import { ReceiptsTab } from './components/ReceiptsTab';
import { ProductsTab } from './components/ProductsTab';
import { StatementsTab } from './components/StatementsTab';
import { VendingTab } from './components/VendingTab';
import { StockTab } from './components/StockTab';
import { MatchTab } from './components/MatchTab';
import { ReportsTab } from './components/ReportsTab';
import { AdminTab } from './components/AdminTab';
import { ProfileModal } from './components/Modals';

export default function App() {
  const [appMode, setAppModeState] = useState<AppMode>(() => getAppMode());
  const [ready, setReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [rbac, setRbac] = useState<RbacMatrix>(() => structuredClone(DEFAULT_RBAC));
  const [raci, setRaci] = useState<RaciMatrix>(() => structuredClone(DEFAULT_RACI));
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [session, setSession] = useState<SessionState | null>(null);
  const [connectionGuide, setConnectionGuide] = useState<ConnectionGuideInfo | null>(
    null,
  );

  const [activeTab, setActiveTab] = useState<TabId>('receipts');
  const [adminSub, setAdminSub] = useState<AdminSubTab>('cfg');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [aiReady, setAiReady] = useState(() => aiSample.hasKey());
  const [logoSrc, setLogoSrc] = useState('');
  const [settingsEpoch, setSettingsEpoch] = useState(0);

  // Workspace data
  const [receipts, setReceipts] = useState<ReceiptRecord[]>([]);
  const [restoredCount, setRestoredCount] = useState(0);
  const cloudHydratedRef = useRef(false);
  const skipNextReceiptsSyncRef = useRef(false);

  const [statements, setStatements] = useState<BankStatementResult[]>([]);
  const skipNextStatementsSyncRef = useRef(false);

  const [vendingData, setVendingData] = useState<VendingWorkspaceData>({
    sales: [],
    filePurchases: [],
    mappings: {},
    stockEdits: {},
  });
  const skipNextVendingSyncRef = useRef(false);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const productsRef = useRef<CatalogProduct[]>([]);
  useEffect(() => {
    productsRef.current = products;
  }, [products]);
  const [archives, setArchives] = useState<WorkspaceArchiveRecord[]>([]);
  const [reportPrefs, setReportPrefs] = useState<ReportVendingPrefs>(EMPTY_REPORT_PREFS);
  const [posTemplates, setPosTemplates] = useState<PosTemplate[]>([]);
  const [dailySettlements, setDailySettlements] = useState<DailyZReadSettlement[]>([]);
  const [dismissedLegacyKeys, setDismissedLegacyKeys] = useState<string[]>([]);

  // Optimistic version control & multi-user conflict state
  const versionsRef = useRef<WorkspaceVersions>({ ...DEFAULT_WORKSPACE_VERSIONS });
  const dirtyDomainsRef = useRef<Set<VersionDomain>>(new Set());
  const [conflict, setConflict] = useState<WorkspaceConflict | null>(null);
  const conflictDomainRef = useRef<VersionDomain | null>(null);
  useEffect(() => {
    conflictDomainRef.current = conflict?.domain || null;
  }, [conflict]);

  const receiptsRef = useRef<ReceiptRecord[]>([]);
  useEffect(() => {
    receiptsRef.current = receipts;
  }, [receipts]);
  const statementsRef = useRef<BankStatementResult[]>([]);
  useEffect(() => {
    statementsRef.current = statements;
  }, [statements]);
  const vendingDataRef = useRef<VendingWorkspaceData>(vendingData);
  useEffect(() => {
    vendingDataRef.current = vendingData;
  }, [vendingData]);
  const posTemplatesRef = useRef<PosTemplate[]>([]);
  useEffect(() => {
    posTemplatesRef.current = posTemplates;
  }, [posTemplates]);
  const dailySettlementsRef = useRef<DailyZReadSettlement[]>([]);
  useEffect(() => {
    dailySettlementsRef.current = dailySettlements;
  }, [dailySettlements]);
  const reportPrefsRef = useRef<ReportVendingPrefs>(reportPrefs);
  useEffect(() => {
    reportPrefsRef.current = reportPrefs;
  }, [reportPrefs]);
  const configRef = useRef<AppConfig>(config);
  useEffect(() => {
    configRef.current = config;
  }, [config]);

  // Persistent Cloud receipt sync indicator
  const [receiptSync, setReceiptSync] = useState<{
    status: 'idle' | 'pending' | 'syncing' | 'synced' | 'error';
    count: number;
    detail: string;
    updatedAt?: string;
    visible: boolean;
  }>({
    status: 'idle',
    count: 0,
    detail: '',
    visible: false,
  });
  const syncHideTimerRef = useRef<number | null>(null);

  // Modals & toast
  const [showProfile, setShowProfile] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'bad' } | null>(
    null,
  );
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string, tone: 'ok' | 'bad' = 'ok') => {
    setToast({ msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const appendAuditLocal = useCallback(
    (entry: AuditEntry) => {
      setAudit((prev) => [entry, ...prev].slice(0, Math.max(50, config.auditCap || 1000)));
    },
    [config.auditCap],
  );

  // Refresh server-side Gemini status
  const syncAiStatus = useCallback(async (): Promise<boolean> => {
    await aiSample.refreshServerStatus();
    const ok = aiSample.hasKey();
    setAiReady(ok);
    return ok;
  }, []);

  useEffect(() => {
    return subscribeAppMode((next) => {
      setAppModeState(next);
    });
  }, []);

  useEffect(() => {
    void syncAiStatus();
  }, [syncAiStatus, appMode, activeTab]);

  useEffect(() => {
    if (session?.userId) {
      void syncAiStatus();
    }
  }, [session?.userId, syncAiStatus]);

  useEffect(() => {
    const handleOnline = () => {
      void syncAiStatus();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [syncAiStatus]);

  const hydrateReceiptsWithBlobs = useCallback(
    (
      serverReceipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
      localSources: ReceiptRecord[],
    ): ReceiptRecord[] => {
      const localBySig = new Map<string, ReceiptRecord>();
      localSources.forEach((lr) => {
        if (lr.sig) localBySig.set(lr.sig, lr);
      });
      return serverReceipts.map((cr) => {
        const localMatch =
          (cr.sig ? localBySig.get(cr.sig) : undefined) ||
          localSources.find((lr) => lr.id === cr.id);
        const wasInterrupted = cr.status === 'reading' || cr.status === 'queued';
        return {
          ...cr,
          status: wasInterrupted ? 'error' : cr.status,
          error: wasInterrupted ? 'Reading was interrupted. Press Read to try again.' : cr.error,
          full: localMatch?.full || cr.thumb || '',
          blobs: localMatch?.blobs || [],
        };
      });
    },
    [],
  );

  const resetClientWorkspaceState = useCallback(async (isActive: () => boolean) => {
    cloudHydratedRef.current = false;
    versionsRef.current = { ...DEFAULT_WORKSPACE_VERSIONS };
    dirtyDomainsRef.current.clear();
    setConflict(null);
    setSession(null);
    setUsers([]);
    setAudit([]);
    setRaci(structuredClone(DEFAULT_RACI));
    setAdminSub('cfg');
    setReceipts([]);
    setStatements([]);
    setVendingData({ sales: [], filePurchases: [], mappings: {}, stockEdits: {} });
    setProducts([]);
    setArchives([]);
    setReportPrefs(EMPTY_REPORT_PREFS);
    setPosTemplates([]);
    setDailySettlements([]);
    setDismissedLegacyKeys([]);
    setReceiptSync({ status: 'idle', count: 0, detail: '', visible: false });
    setRestoredCount(0);
    setConnectionGuide(null);
    const pub = await fetchPublicAppearance();
    if (!isActive()) return;
    if (pub) {
      const localAccent = lsGet('oh_user_accent_v1') as AccentTheme | null;
      setConfig((prev) => ({
        ...prev,
        appName: pub.appName || DEFAULT_CONFIG.appName,
        theme: pub.theme,
        themeEnabled: pub.themeEnabled,
        accentTheme: localAccent || pub.accentTheme,
        envLabel: pub.envLabel,
      }));
      setLogoSrc(pub.logoSrc || '');
    }
    setReady(true);
  }, []);

  const hydrateWorkspaceFromBoot = useCallback(
    async (
      boot: WorkspaceBootstrap,
      isActive: () => boolean,
      targetLabel: string,
      options?: { preserveNav?: boolean },
    ) => {
      setAuthError(null);
      const localAccent = lsGet('oh_user_accent_v1') as AccentTheme | null;
      setConfig(
        localAccent ? { ...boot.config, accentTheme: localAccent } : boot.config,
      );
      setRbac(boot.rbac);
      setRaci(boot.raci || structuredClone(DEFAULT_RACI));
      setLogoSrc(boot.logoSrc || '');
      setReportPrefs(boot.reportPrefs || EMPTY_REPORT_PREFS);
      setDismissedLegacyKeys(boot.dismissedLegacyKeys || []);
      setUsers(boot.users || []);
      setAudit(boot.audit || []);
      setConnectionGuide(boot.connectionGuide);

      const nextSession: SessionState = {
        userId: boot.me.id,
        username: boot.me.username,
        name: boot.me.name,
        role: boot.me.role,
        loginAt: Date.now(),
        lastActivity: Date.now(),
        remember: true,
      };
      setSession(nextSession);

      let localReceipts: ReceiptRecord[] = [];
      try {
        localReceipts = await loadSavedReceipts();
      } catch {
        localReceipts = [];
      }
      if (!isActive()) return;

      const mergedReceipts = hydrateReceiptsWithBlobs(boot.receipts || [], localReceipts);

      versionsRef.current = boot.versions || { ...DEFAULT_WORKSPACE_VERSIONS };
      dirtyDomainsRef.current.clear();
      setConflict(null);

      skipNextReceiptsSyncRef.current = true;
      setReceipts(mergedReceipts);
      setRestoredCount(mergedReceipts.length);

      skipNextStatementsSyncRef.current = true;
      setStatements(boot.statements || []);

      skipNextVendingSyncRef.current = true;
      setVendingData(
        boot.vending || {
          sales: [],
          filePurchases: [],
          mappings: {},
          stockEdits: {},
        },
      );
      setProducts(boot.products || []);
      setArchives(boot.archives || []);
      setPosTemplates(boot.posTemplates || []);
      setDailySettlements(boot.dailySettlements || []);
      setReceiptSync({
        status: 'synced',
        count: mergedReceipts.length,
        detail: `${mergedReceipts.length} receipt(s) in ${targetLabel}`,
        updatedAt: new Date().toLocaleTimeString(),
        visible: false,
      });

      if (!options?.preserveNav) {
        const defPerm = NAV_TABS.find((t) => t.id === boot.config.defaultTab)?.perm;
        if (defPerm && boot.rbac[boot.me.role]?.[defPerm]) {
          setActiveTab(boot.config.defaultTab);
        } else {
          const first = NAV_TABS.find((t) => boot.rbac[boot.me.role]?.[t.perm]);
          if (first) setActiveTab(first.id);
        }
        const firstAdminSub =
          ADMIN_NAV_ITEMS.find((item) => boot.rbac[boot.me.role]?.[item.perm])?.sub || 'cfg';
        setAdminSub(firstAdminSub);
      }

      cloudHydratedRef.current = true;
      setReady(true);
    },
    [hydrateReceiptsWithBlobs],
  );

  const hydrateLocalWorkspace = useCallback(async (options?: { preserveNav?: boolean }) => {
    try {
      const meRes = await fetchLocalSessionMe();
      if (!meRes.user) {
        await resetClientWorkspaceState(() => true);
        return;
      }
      const boot = await fetchWorkspaceBootstrap();
      await hydrateWorkspaceFromBoot(boot, () => true, 'Local SQLite', options);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to open local workspace.';
      setAuthError(message);
      await resetClientWorkspaceState(() => true);
    }
  }, [hydrateWorkspaceFromBoot, resetClientWorkspaceState]);

  // Subscribe to active Auth mode (Online Cloud Firestore OR Offline Local PC SQLite)
  useEffect(() => {
    let active = true;
    const isActive = () => active;

    if (appMode === 'local') {
      void (async () => {
        try {
          const meRes = await fetchLocalSessionMe();
          if (!active) return;
          if (!meRes.user) {
            await resetClientWorkspaceState(isActive);
            return;
          }
          const boot = await fetchWorkspaceBootstrap();
          if (!active) return;
          await hydrateWorkspaceFromBoot(boot, isActive, 'Local SQLite');
        } catch (err: unknown) {
          if (!active) return;
          const message =
            err instanceof Error ? err.message : 'Unable to open local workspace.';
          setAuthError(message);
          await resetClientWorkspaceState(isActive);
        }
      })();
      return () => {
        active = false;
      };
    }

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!active) return;

      if (!fbUser) {
        await resetClientWorkspaceState(isActive);
        return;
      }

      try {
        const boot = await fetchWorkspaceBootstrap();
        if (!active || auth.currentUser?.uid !== fbUser.uid) return;
        await hydrateWorkspaceFromBoot(boot, isActive, 'Cloud');
      } catch (err: unknown) {
        if (!active) return;
        const message =
          err instanceof Error ? err.message : 'Unable to sign in to workspace.';
        setAuthError(message);
        cloudHydratedRef.current = false;
        setSession(null);
        await signOut(auth).catch(() => {});
        setReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [appMode, hydrateWorkspaceFromBoot, resetClientWorkspaceState]);

  // Theme application & system listener
  useEffect(() => {
    applyThemeToDom(config.theme, config.accentTheme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (config.theme === 'system') {
        applyThemeToDom('system', config.accentTheme);
      }
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [config.theme, config.accentTheme]);

  // Sync browser tab title with customizable app name
  useEffect(() => {
    document.title = (config.appName || '').trim() || DEFAULT_CONFIG.appName;
  }, [config.appName]);

  const runReceiptCloudSync = useCallback(
    async (list: ReceiptRecord[], forcedExpectedVersion?: string) => {
      if (syncHideTimerRef.current) {
        window.clearTimeout(syncHideTimerRef.current);
        syncHideTimerRef.current = null;
      }
      const storageTarget = getAppMode() === 'local' ? 'Local SQLite' : 'Cloud';
      setReceiptSync({
        status: 'syncing',
        count: list.length,
        detail: `Syncing ${list.length} receipt(s) to ${storageTarget}…`,
        visible: true,
      });
      try {
        await persistReceipts(list).catch(() => {});
        const expected = forcedExpectedVersion ?? versionsRef.current.receipts;
        const res = await syncReceiptsToCloud(list, expected);
        versionsRef.current = { ...versionsRef.current, receipts: res.version };
        dirtyDomainsRef.current.delete('receipts');
        setConflict((cur) => (cur?.domain === 'receipts' ? null : cur));
        const nowTime = new Date().toLocaleTimeString();
        setReceiptSync({
          status: 'synced',
          count: res.count,
          detail: `${res.count} receipt(s) saved to ${storageTarget}`,
          updatedAt: nowTime,
          visible: true,
        });
        syncHideTimerRef.current = window.setTimeout(() => {
          setReceiptSync((cur) =>
            cur.status === 'synced' ? { ...cur, visible: false } : cur,
          );
        }, 4500);
      } catch (err: unknown) {
        if (err instanceof CloudConflictError) {
          setConflict({
            domain: 'receipts',
            currentVersion: err.currentVersion,
            updatedBy: err.updatedBy,
            serverData: err.serverData,
          });
          setReceiptSync({
            status: 'error',
            count: list.length,
            detail: 'Concurrent edit detected — review banner above to merge.',
            visible: true,
          });
          return;
        }
        const message =
          err instanceof Error ? err.message : `Failed to sync receipts to ${storageTarget}.`;
        setReceiptSync({
          status: 'error',
          count: list.length,
          detail: message,
          visible: true,
        });
      }
    },
    [],
  );

  // Debounced persist receipts (Cloud Firestore + local blob cache)
  useEffect(() => {
    if (!cloudHydratedRef.current) return;
    if (skipNextReceiptsSyncRef.current) {
      skipNextReceiptsSyncRef.current = false;
      return;
    }
    if (!session || !rbac[session.role]?.['act.edit']) return;
    if (appMode !== 'local' && !auth.currentUser) return;
    dirtyDomainsRef.current.add('receipts');
    if (conflictDomainRef.current === 'receipts') return;
    if (syncHideTimerRef.current) {
      window.clearTimeout(syncHideTimerRef.current);
      syncHideTimerRef.current = null;
    }
    setReceiptSync({
      status: 'pending',
      count: receipts.length,
      detail: `Syncing ${receipts.length} receipt(s) to Cloud…`,
      visible: true,
    });
    const t = window.setTimeout(() => {
      if (getAppMode() !== 'local' && !auth.currentUser) return;
      runReceiptCloudSync(receipts);
    }, 700);
    return () => window.clearTimeout(t);
  }, [receipts, session, appMode, rbac, runReceiptCloudSync]);

  // Debounced persist statements (Cloud Firestore + local cache)
  useEffect(() => {
    if (!cloudHydratedRef.current) return;
    if (skipNextStatementsSyncRef.current) {
      skipNextStatementsSyncRef.current = false;
      return;
    }
    if (!session || !rbac[session.role]?.['act.edit']) return;
    if (appMode !== 'local' && !auth.currentUser) return;
    dirtyDomainsRef.current.add('statements');
    if (conflictDomainRef.current === 'statements') return;
    const t = window.setTimeout(() => {
      if (getAppMode() !== 'local' && !auth.currentUser) return;
      persistStatements(statements).catch(() => {});
      syncStatementsToCloud(statements, versionsRef.current.statements)
        .then((res) => {
          versionsRef.current = { ...versionsRef.current, statements: res.version };
          dirtyDomainsRef.current.delete('statements');
          setConflict((cur) => (cur?.domain === 'statements' ? null : cur));
        })
        .catch((err: unknown) => {
          if (err instanceof CloudConflictError) {
            setConflict({
              domain: 'statements',
              currentVersion: err.currentVersion,
              updatedBy: err.updatedBy,
              serverData: err.serverData,
            });
            notify('Bank statements changed in Cloud — review conflict banner to merge.', 'bad');
            return;
          }
          notify(
            err instanceof Error ? err.message : 'Failed to sync bank statements to Cloud.',
            'bad',
          );
        });
    }, 600);
    return () => window.clearTimeout(t);
  }, [statements, session, appMode, rbac, notify]);

  // Debounced persist vending workspace (Cloud Firestore)
  useEffect(() => {
    if (!cloudHydratedRef.current) return;
    if (skipNextVendingSyncRef.current) {
      skipNextVendingSyncRef.current = false;
      return;
    }
    if (!session || !rbac[session.role]?.['act.edit']) return;
    if (appMode !== 'local' && !auth.currentUser) return;
    dirtyDomainsRef.current.add('vending');
    if (conflictDomainRef.current === 'vending') return;
    const t = window.setTimeout(() => {
      if (getAppMode() !== 'local' && !auth.currentUser) return;
      syncVendingToCloud(vendingData, versionsRef.current.vending)
        .then((res) => {
          versionsRef.current = { ...versionsRef.current, vending: res.version };
          dirtyDomainsRef.current.delete('vending');
          setConflict((cur) => (cur?.domain === 'vending' ? null : cur));
        })
        .catch((err: unknown) => {
          if (err instanceof CloudConflictError) {
            setConflict({
              domain: 'vending',
              currentVersion: err.currentVersion,
              updatedBy: err.updatedBy,
              serverData: err.serverData,
            });
            notify('POS sales & stock changed in Cloud — review conflict banner to merge.', 'bad');
            return;
          }
          notify(
            err instanceof Error ? err.message : 'Failed to sync POS sales to Cloud.',
            'bad',
          );
        });
    }, 600);
    return () => window.clearTimeout(t);
  }, [vendingData, session, appMode, rbac, notify]);

  // Background version polling so multi-user edits sync seamlessly or surface safe merge banners
  useEffect(() => {
    if (!session?.userId || !ready) return;
    let cancelled = false;
    let checking = false;

    const checkRemoteVersions = async () => {
      if (cancelled || checking || !cloudHydratedRef.current) return;
      if (appMode !== 'local' && !auth.currentUser) return;
      checking = true;
      try {
        const remote = await fetchWorkspaceVersions();
        if (cancelled) return;
        const domains: Array<Exclude<VersionDomain, 'products'>> = [
          'receipts',
          'statements',
          'vending',
          'settlements',
          'posTemplates',
          'reportPrefs',
          'config',
        ];
        for (const domain of domains) {
          if (cancelled) break;
          const remoteVer = remote[domain];
          if (!remoteVer || remoteVer === versionsRef.current[domain]) continue;
          if (conflictDomainRef.current === domain) continue;

          try {
            const slice = await fetchWorkspaceSlice<unknown>(domain);
            if (cancelled) break;
            if (dirtyDomainsRef.current.has(domain)) {
              setConflict({
                domain,
                currentVersion: slice.version,
                updatedBy: remote.updatedBy?.[domain] || '',
                serverData: slice.data,
              });
              continue;
            }

            versionsRef.current = {
              ...versionsRef.current,
              [domain]: slice.version,
              updatedBy: {
                ...versionsRef.current.updatedBy,
                [domain]: remote.updatedBy?.[domain],
              },
            };

            if (domain === 'receipts') {
              const serverList = Array.isArray(slice.data)
                ? (slice.data as Array<Omit<ReceiptRecord, 'blobs' | 'full'>>)
                : [];
              const merged = hydrateReceiptsWithBlobs(serverList, receiptsRef.current);
              skipNextReceiptsSyncRef.current = true;
              setReceipts(merged);
              setRestoredCount(merged.length);
              persistReceipts(merged).catch(() => {});
            } else if (domain === 'statements') {
              const serverList = Array.isArray(slice.data)
                ? (slice.data as BankStatementResult[])
                : [];
              skipNextStatementsSyncRef.current = true;
              setStatements(serverList);
              persistStatements(serverList).catch(() => {});
            } else if (domain === 'vending') {
              const serverVend = (slice.data || {
                sales: [],
                filePurchases: [],
                mappings: {},
                stockEdits: {},
              }) as VendingWorkspaceData;
              skipNextVendingSyncRef.current = true;
              setVendingData(serverVend);
            } else if (domain === 'settlements') {
              if (Array.isArray(slice.data)) {
                setDailySettlements(slice.data as DailyZReadSettlement[]);
              }
            } else if (domain === 'posTemplates') {
              if (Array.isArray(slice.data)) {
                setPosTemplates(slice.data as PosTemplate[]);
              }
            } else if (domain === 'reportPrefs') {
              if (slice.data && typeof slice.data === 'object') {
                setReportPrefs(slice.data as ReportVendingPrefs);
              }
            } else if (domain === 'config') {
              if (slice.data && typeof slice.data === 'object') {
                const localAccent = lsGet('oh_user_accent_v1') as AccentTheme | null;
                const nextCfg = slice.data as AppConfig;
                setConfig(localAccent ? { ...nextCfg, accentTheme: localAccent } : nextCfg);
              }
            }
          } catch {
            // Skip slice if user role does not read this domain or network hiccups
          }
        }
      } catch {
        // Ignore transient background poll errors
      } finally {
        checking = false;
      }
    };

    const timer = window.setInterval(checkRemoteVersions, 20_000);
    const onFocus = () => {
      checkRemoteVersions();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [appMode, session?.userId, ready, hydrateReceiptsWithBlobs]);

  const logEvent = useCallback(
    (
      category: AuditCategory,
      action: string,
      detail: string,
      status: AuditStatus = 'SUCCESS',
    ) => {
      if (!session) return;
      recordCloudAudit(category, action, detail, status)
        .then(({ auditEntry }) => {
          appendAuditLocal(auditEntry);
        })
        .catch(() => {});
    },
    [session, appendAuditLocal],
  );

  const can = useCallback(
    (perm: PermissionId): boolean => {
      if (!session) return false;
      return !!rbac[session.role]?.[perm];
    },
    [session, rbac],
  );

  // Ensure activeTab & adminSub remain permitted if RBAC changes live
  useEffect(() => {
    if (!session) return;
    if (activeTab === 'admin') {
      if (!can('tab.admin')) {
        const fallback = NAV_TABS.find((t) => can(t.perm));
        if (fallback) setActiveTab(fallback.id);
      } else {
        const curAdminPerm = ADMIN_NAV_ITEMS.find((item) => item.sub === adminSub)?.perm;
        if (curAdminPerm && !can(curAdminPerm)) {
          const firstAllowed = ADMIN_NAV_ITEMS.find((item) => can(item.perm));
          if (firstAllowed) {
            setAdminSub(firstAllowed.sub);
          } else {
            const fallback = NAV_TABS.find((t) => can(t.perm));
            if (fallback) setActiveTab(fallback.id);
          }
        }
      }
      return;
    }
    const curPerm = NAV_TABS.find((t) => t.id === activeTab)?.perm;
    if (curPerm && !can(curPerm)) {
      const fallback = NAV_TABS.find((t) => can(t.perm));
      if (fallback) setActiveTab(fallback.id);
    }
  }, [session, rbac, activeTab, adminSub, can]);

  // Idle timeout auto-logout
  useEffect(() => {
    if (!session || !config.timeoutMins || config.timeoutMins <= 0) return;
    const ms = config.timeoutMins * 60 * 1000;
    let lastPing = Date.now();

    const bump = () => {
      lastPing = Date.now();
    };
    const timer = window.setInterval(() => {
      if (Date.now() - lastPing > ms) {
        logEvent(
          'AUTH',
          'Session timed out',
          `Auto-logged out after ${config.timeoutMins} min idle`,
          'WARNING',
        );
        if (appMode === 'local') {
          cloudHydratedRef.current = false;
          void logoutLocalAccount()
            .catch(() => {})
            .finally(() => {
              void resetClientWorkspaceState(() => true);
            });
        } else {
          cloudHydratedRef.current = false;
          signOut(auth).catch(() => {});
        }
        notify('Session timed out due to inactivity.', 'bad');
      }
    }, 15000);

    ['mousedown', 'keydown', 'touchstart'].forEach((ev) =>
      window.addEventListener(ev, bump, { passive: true }),
    );
    return () => {
      window.clearInterval(timer);
      ['mousedown', 'keydown', 'touchstart'].forEach((ev) =>
        window.removeEventListener(ev, bump),
      );
    };
  }, [session, appMode, config.timeoutMins, logEvent, notify, resetClientWorkspaceState]);

  const setThemeMode = (mode: ThemeMode) => {
    const next = { ...config, theme: mode };
    setConfig(next);
    if (session && can('act.manageConfig')) {
      saveCloudConfig(next, `Theme set to ${mode}`, versionsRef.current.config)
        .then(({ auditEntry, version }) => {
          versionsRef.current = { ...versionsRef.current, config: version };
          appendAuditLocal(auditEntry);
        })
        .catch(() => {});
    } else if (session) {
      logEvent('CONFIG', 'Theme switched', `Theme set to ${mode}`);
    }
  };

  const cycleTheme = () => {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(config.theme) + 1) % order.length];
    setThemeMode(next);
  };

  const setAccentTheme = (accent: AccentTheme) => {
    const next = { ...config, accentTheme: accent };
    setConfig(next);
    if (session && can('act.manageConfig')) {
      lsDel('oh_user_accent_v1');
      saveCloudConfig(next, `Color theme switched to ${accent}`, versionsRef.current.config)
        .then(({ auditEntry, version }) => {
          versionsRef.current = { ...versionsRef.current, config: version };
          appendAuditLocal(auditEntry);
        })
        .catch(() => {});
    } else {
      lsSet('oh_user_accent_v1', accent);
      if (session) {
        logEvent('CONFIG', 'Color theme switched', `Color theme set to ${accent}`);
      }
    }
  };

  const toggleAccentTheme = () => {
    const next: AccentTheme = config.accentTheme === 'komas' ? 'teal' : 'komas';
    setAccentTheme(next);
  };

  const handleGoogleLogin = async (): Promise<string | null> => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
      return null;
    } catch (err: unknown) {
      const e = err as { code?: string; message?: string };
      if (
        e?.code === 'auth/popup-closed-by-user' ||
        e?.code === 'auth/cancelled-popup-request'
      ) {
        return null;
      }
      if (e?.code === 'auth/popup-blocked') {
        return 'Pop-up was blocked by your browser. Allow pop-ups and try again.';
      }
      return e?.message || 'Google sign-in failed.';
    }
  };

  const handleSelectAppMode = (nextMode: AppMode) => {
    setAuthError(null);
    cloudHydratedRef.current = false;
    setSession(null);
    setAppMode(nextMode);
  };

  const handleLocalSetup = async (params: {
    username: string;
    name: string;
    password: string;
  }): Promise<string | null> => {
    setAuthError(null);
    try {
      await setupLocalSuperAdmin(params);
      await hydrateLocalWorkspace();
      return null;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : 'Local setup failed.';
    }
  };

  const handleLocalLogin = async (username: string, password: string): Promise<string | null> => {
    setAuthError(null);
    try {
      await loginLocalAccount(username, password);
      await hydrateLocalWorkspace();
      return null;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : 'Sign-in failed.';
    }
  };

  const handleLocalRegister = async (params: {
    username: string;
    name: string;
    password: string;
  }): Promise<string | null> => {
    setAuthError(null);
    try {
      await registerLocalAccount(params);
      await hydrateLocalWorkspace();
      return null;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : 'Registration failed.';
    }
  };

  const handleLogout = async () => {
    if (session) {
      await recordCloudAudit(
        'AUTH',
        'User signed out',
        `${session.username} signed out`,
        'SUCCESS',
      ).catch(() => {});
    }
    setShowProfile(false);
    cloudHydratedRef.current = false;
    if (appMode === 'local') {
      await logoutLocalAccount().catch(() => {});
      await resetClientWorkspaceState(() => true);
    } else {
      await signOut(auth).catch(() => {});
      await resetClientWorkspaceState(() => true);
    }
  };

  const guardExport = () => {
    if (can('act.export')) return true;
    if (config.logDenied) {
      logEvent(
        'RBAC',
        'Export denied',
        `${session?.username} attempted to export without permission`,
        'DENIED',
      );
    }
    notify('Your role does not have permission to download exports.', 'bad');
    return false;
  };

  const guardDelete = (detail: string) => {
    if (can('act.delete')) return true;
    if (config.logDenied) {
      logEvent(
        'RBAC',
        'Delete denied',
        `${session?.username} attempted to ${detail}`,
        'DENIED',
      );
    }
    notify('Your role does not have permission to delete records.', 'bad');
    return false;
  };

  const logExport = (action: string, detail: string) => {
    if (config.logExports) {
      logEvent('EXPORT', action, detail, 'SUCCESS');
    }
  };

  const sortCatalogList = (list: CatalogProduct[]): CatalogProduct[] =>
    list
      .slice()
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.sizeLabel.localeCompare(b.sizeLabel) ||
          a.id - b.id,
      );

  const handleCreateProduct = async (input: CatalogProductInput): Promise<CatalogProduct> => {
    const res = await createCatalogProduct(input);
    setProducts((prev) => sortCatalogList([...prev.filter((p) => p.id !== res.product.id), res.product]));
    appendAuditLocal(res.auditEntry);
    notify(`Registered "${res.product.name} (${res.product.sizeLabel})" in catalog.`, 'ok');
    return res.product;
  };

  const handleUpdateProduct = async (
    id: number,
    input: CatalogProductInput,
  ): Promise<CatalogProduct> => {
    const res = await updateCatalogProduct(id, input);
    setProducts((prev) => sortCatalogList(prev.map((p) => (p.id === id ? res.product : p))));
    appendAuditLocal(res.auditEntry);
    notify(`Updated "${res.product.name}".`, 'ok');
    return res.product;
  };

  const handleDeleteProduct = async (id: number, label: string): Promise<void> => {
    const res = await deleteCatalogProduct(id, label);
    setProducts((prev) => prev.filter((p) => p.id !== id));
    setReceipts((prev) =>
      prev.map((r) => ({
        ...r,
        items: r.items.map((it) => ({
          ...it,
          catalogProductId: it.catalogProductId === id ? undefined : it.catalogProductId,
          breakdown: it.breakdown?.map((b) =>
            b.catalogProductId === id ? { ...b, catalogProductId: undefined } : b,
          ),
        })),
      })),
    );
    appendAuditLocal(res.auditEntry);
    notify(`Deleted "${label}" from catalog.`, 'ok');
  };

  const handleBulkImportProducts = async (
    items: CatalogProductInput[],
  ): Promise<{ createdCount: number; updatedCount: number }> => {
    const res = await bulkImportCatalogProducts(items);
    setProducts(sortCatalogList(res.products || []));
    appendAuditLocal(res.auditEntry);
    notify(
      `Imported ${res.createdCount} new product(s)${
        res.updatedCount > 0 ? ` and updated ${res.updatedCount}` : ''
      }.`,
      'ok',
    );
    return { createdCount: res.createdCount, updatedCount: res.updatedCount };
  };

  const handleMergeProducts = async (
    targetId: number,
    sourceIds: number[],
  ): Promise<{ updatedReceiptsCount: number }> => {
    const res = await mergeCatalogProducts(targetId, sourceIds);
    setProducts(sortCatalogList(res.products || []));
    appendAuditLocal(res.auditEntry);
    const removedSet = new Set(res.removedIds || sourceIds);
    setReceipts((prev) =>
      prev.map((r) => ({
        ...r,
        items: r.items.map((it) => ({
          ...it,
          catalogProductId:
            it.catalogProductId != null && removedSet.has(it.catalogProductId)
              ? res.target.id
              : it.catalogProductId,
          breakdown: it.breakdown?.map((b) =>
            b.catalogProductId != null && removedSet.has(b.catalogProductId)
              ? { ...b, catalogProductId: res.target.id }
              : b,
          ),
        })),
      })),
    );
    setVendingData((prev) => {
      const nextMaps = { ...(prev.mappings || {}) };
      let changed = false;
      Object.entries(nextMaps).forEach(([k, v]) => {
        if (typeof v === 'string' && v.startsWith('__cat__:')) {
          const cid = Number(v.slice('__cat__:'.length));
          if (removedSet.has(cid)) {
            nextMaps[k] = `__cat__:${res.target.id}`;
            changed = true;
          }
        } else if (typeof v === 'string' && v.startsWith('cat:')) {
          const cid = Number(v.slice('cat:'.length));
          if (removedSet.has(cid)) {
            nextMaps[k] = `cat:${res.target.id}`;
            changed = true;
          }
        }
      });
      return changed ? { ...prev, mappings: nextMaps } : prev;
    });
    notify(
      `Merged ${sourceIds.length} duplicate(s) into "${res.target.name}" (${res.updatedReceiptsCount} receipt(s) relinked).`,
      'ok',
    );
    return { updatedReceiptsCount: res.updatedReceiptsCount };
  };

  const handleUpdateDismissedLegacyKeys = useCallback(
    async (nextKeys: string[], detail?: string): Promise<void> => {
      const prev = dismissedLegacyKeys;
      setDismissedLegacyKeys(nextKeys);
      try {
        const res = await saveDismissedLegacyKeys(nextKeys, detail);
        setDismissedLegacyKeys(res.dismissedLegacyKeys || nextKeys);
        appendAuditLocal(res.auditEntry);
      } catch (err: unknown) {
        setDismissedLegacyKeys(prev);
        throw err;
      }
    },
    [dismissedLegacyKeys, appendAuditLocal],
  );

  const handleLearnCatalogAliases = useCallback(
    async (
      updates: Array<{
        catalogProductId: number;
        supplierAliases?: string[];
        vendingAliases?: string[];
      }>,
    ) => {
      if (!can('act.manageProducts') || updates.length === 0) return;
      const grouped = new Map<
        number,
        { supplier: Set<string>; vending: Set<string> }
      >();
      for (const u of updates) {
        if (!u.catalogProductId) continue;
        let entry = grouped.get(u.catalogProductId);
        if (!entry) {
          entry = { supplier: new Set(), vending: new Set() };
          grouped.set(u.catalogProductId, entry);
        }
        (u.supplierAliases || []).forEach((a) => {
          const t = a.trim();
          if (t) entry!.supplier.add(t);
        });
        (u.vendingAliases || []).forEach((a) => {
          const t = a.trim();
          if (t) entry!.vending.add(t);
        });
      }

      let learnedCount = 0;
      for (const [id, entry] of grouped.entries()) {
        const existing = productsRef.current.find((p) => p.id === id);
        if (!existing) continue;

        const existingSupNorm = new Set(
          (existing.supplierAliases || []).map((a) => normCatalogText(a)),
        );
        const existingVendNorm = new Set(
          (existing.vendingAliases || []).map((a) => normCatalogText(a)),
        );

        const newSup = [...entry.supplier].filter((a) => {
          const k = normCatalogText(a);
          if (!k || existingSupNorm.has(k)) return false;
          existingSupNorm.add(k);
          return true;
        });
        const newVend = [...entry.vending].filter((a) => {
          const k = normCatalogText(a);
          if (!k || existingVendNorm.has(k)) return false;
          existingVendNorm.add(k);
          return true;
        });

        if (newSup.length === 0 && newVend.length === 0) continue;

        try {
          const res = await updateCatalogProduct(id, {
            name: existing.name,
            sizeLabel: existing.sizeLabel,
            brand: existing.brand,
            categoryGroup: existing.categoryGroup,
            subCategory: existing.subCategory,
            defaultPack: existing.defaultPack,
            barcode: existing.barcode,
            skuCode: existing.skuCode,
            uom: existing.uom,
            sellingPrice: existing.sellingPrice,
            costPrice: existing.costPrice,
            minStock: existing.minStock,
            supplierAliases: [...(existing.supplierAliases || []), ...newSup],
            vendingAliases: [...(existing.vendingAliases || []), ...newVend],
            active: existing.active,
            notes: existing.notes,
          });
          productsRef.current = sortCatalogList(
            productsRef.current.map((p) => (p.id === id ? res.product : p)),
          );
          setProducts((prev) =>
            sortCatalogList(prev.map((p) => (p.id === id ? res.product : p))),
          );
          appendAuditLocal(res.auditEntry);
          learnedCount += newSup.length + newVend.length;
        } catch {
          // Keep workspace link intact if catalog alias sync fails transiently
        }
      }

      if (learnedCount > 0) {
        notify(
          `Saved ${learnedCount} product alias${learnedCount === 1 ? '' : 'es'} to Master Catalog.`,
          'ok',
        );
      }
    },
    [can, appendAuditLocal, notify],
  );

  const handleSavePosTemplates = useCallback(
    async (next: PosTemplate[], detail?: string): Promise<void> => {
      const prev = posTemplates;
      setPosTemplates(next);
      try {
        const res = await saveCloudPosTemplates(next, detail, versionsRef.current.posTemplates);
        versionsRef.current = { ...versionsRef.current, posTemplates: res.version };
        setPosTemplates(res.posTemplates || next);
        appendAuditLocal(res.auditEntry);
        notify('POS import template saved.', 'ok');
      } catch (err: unknown) {
        if (err instanceof CloudConflictError) {
          setConflict({
            domain: 'posTemplates',
            currentVersion: err.currentVersion,
            updatedBy: err.updatedBy,
            serverData: err.serverData,
          });
          notify('Another team member updated POS templates — review banner above.', 'bad');
          throw err;
        }
        setPosTemplates(prev);
        const msg =
          err instanceof Error ? err.message : 'Failed to save POS import templates.';
        notify(msg, 'bad');
        throw err;
      }
    },
    [posTemplates, appendAuditLocal, notify],
  );

  const handleSaveSettlements = useCallback(
    async (next: DailyZReadSettlement[], detail?: string): Promise<void> => {
      const prev = dailySettlements;
      setDailySettlements(next);
      try {
        const res = await saveCloudSettlements(next, detail, versionsRef.current.settlements);
        versionsRef.current = { ...versionsRef.current, settlements: res.version };
        setDailySettlements(res.dailySettlements || next);
        appendAuditLocal(res.auditEntry);
        notify('Daily POS settlement saved.', 'ok');
      } catch (err: unknown) {
        if (err instanceof CloudConflictError) {
          setConflict({
            domain: 'settlements',
            currentVersion: err.currentVersion,
            updatedBy: err.updatedBy,
            serverData: err.serverData,
          });
          notify('Another team member updated daily settlements — review banner above.', 'bad');
          throw err;
        }
        setDailySettlements(prev);
        const msg =
          err instanceof Error ? err.message : 'Failed to save daily POS settlements.';
        notify(msg, 'bad');
        throw err;
      }
    },
    [dailySettlements, appendAuditLocal, notify],
  );

  const handleUpdateConfig = useCallback(
    (next: AppConfig, detail: string) => {
      setConfig(next);
      saveCloudConfig(next, detail, versionsRef.current.config)
        .then(({ auditEntry, version }) => {
          versionsRef.current = { ...versionsRef.current, config: version };
          appendAuditLocal(auditEntry);
        })
        .catch((err: unknown) => {
          if (err instanceof CloudConflictError) {
            setConflict({
              domain: 'config',
              currentVersion: err.currentVersion,
              updatedBy: err.updatedBy,
              serverData: err.serverData,
            });
            notify('Workspace configuration changed in Cloud — review conflict banner.', 'bad');
            return;
          }
          notify(
            err instanceof Error ? err.message : 'Failed to save configuration.',
            'bad',
          );
        });
    },
    [appendAuditLocal, notify],
  );

  const resolveWorkspaceConflict = useCallback(
    async (mode: 'merge' | 'server' | 'overwrite') => {
      if (!conflict) return;
      const { domain, currentVersion, serverData } = conflict;
      try {
        if (domain === 'receipts') {
          const serverRaw = Array.isArray(serverData)
            ? (serverData as Array<Omit<ReceiptRecord, 'blobs' | 'full'>>)
            : [];
          const serverHydrated = hydrateReceiptsWithBlobs(serverRaw, receiptsRef.current);
          if (mode === 'server') {
            skipNextReceiptsSyncRef.current = true;
            setReceipts(serverHydrated);
            setRestoredCount(serverHydrated.length);
            persistReceipts(serverHydrated).catch(() => {});
            versionsRef.current = { ...versionsRef.current, receipts: currentVersion };
            dirtyDomainsRef.current.delete('receipts');
            setConflict(null);
            notify('Loaded latest receipts from Cloud.', 'ok');
            return;
          }
          let targetList = receiptsRef.current;
          if (mode === 'merge') {
            const byKey = new Map<string, ReceiptRecord>();
            const recKey = (r: ReceiptRecord) => (r.sig ? `sig:${r.sig}` : `id:${r.id}`);
            serverHydrated.forEach((r) => byKey.set(recKey(r), r));
            receiptsRef.current.forEach((localRec) => {
              const k = recKey(localRec);
              const existing = byKey.get(k);
              if (!existing) {
                byKey.set(k, localRec);
              } else {
                const useLocal =
                  (localRec.items?.length || 0) > (existing.items?.length || 0) ||
                  (localRec.status === 'done' && existing.status !== 'done');
                byKey.set(k, useLocal ? localRec : existing);
              }
            });
            targetList = Array.from(byKey.values()).sort((a, b) => a.id - b.id);
            skipNextReceiptsSyncRef.current = true;
            setReceipts(targetList);
            setRestoredCount(targetList.length);
          }
          versionsRef.current = { ...versionsRef.current, receipts: currentVersion };
          await runReceiptCloudSync(targetList, currentVersion);
          notify(
            mode === 'merge'
              ? 'Merged receipts cleanly and saved to Cloud.'
              : 'Saved your receipt version to Cloud.',
            'ok',
          );
          return;
        }

        if (domain === 'statements') {
          const serverList = Array.isArray(serverData)
            ? (serverData as BankStatementResult[])
            : [];
          if (mode === 'server') {
            skipNextStatementsSyncRef.current = true;
            setStatements(serverList);
            persistStatements(serverList).catch(() => {});
            versionsRef.current = { ...versionsRef.current, statements: currentVersion };
            dirtyDomainsRef.current.delete('statements');
            setConflict(null);
            notify('Loaded latest bank statements from Cloud.', 'ok');
            return;
          }
          let targetList = statementsRef.current;
          if (mode === 'merge') {
            const bySig = new Map<string, BankStatementResult>();
            serverList.forEach((s) => bySig.set(s.sig || s.name, s));
            statementsRef.current.forEach((s) => {
              const k = s.sig || s.name;
              if (!bySig.has(k)) bySig.set(k, s);
            });
            targetList = Array.from(bySig.values());
            skipNextStatementsSyncRef.current = true;
            setStatements(targetList);
            persistStatements(targetList).catch(() => {});
          }
          const res = await syncStatementsToCloud(targetList, currentVersion);
          versionsRef.current = { ...versionsRef.current, statements: res.version };
          dirtyDomainsRef.current.delete('statements');
          setConflict(null);
          notify('Bank statements synced to Cloud.', 'ok');
          return;
        }

        if (domain === 'vending') {
          const serverVend = (serverData || {
            sales: [],
            filePurchases: [],
            mappings: {},
            stockEdits: {},
            posImportBatches: [],
          }) as VendingWorkspaceData;
          if (mode === 'server') {
            skipNextVendingSyncRef.current = true;
            setVendingData(serverVend);
            versionsRef.current = { ...versionsRef.current, vending: currentVersion };
            dirtyDomainsRef.current.delete('vending');
            setConflict(null);
            notify('Loaded latest POS sales & stock from Cloud.', 'ok');
            return;
          }
          let targetVend = vendingDataRef.current;
          if (mode === 'merge') {
            const localVend = vendingDataRef.current;
            const saleKey = (r: VendingWorkspaceData['sales'][number]) =>
              r.rowHash ||
              `${r.dateIso}|${r.machine}|${r.productRaw}|${r.qty}|${r.sales}|${r.payment}|${r.status}`;
            const salesMap = new Map<string, VendingWorkspaceData['sales'][number]>();
            (serverVend.sales || []).forEach((s) => salesMap.set(saleKey(s), s));
            (localVend.sales || []).forEach((s) => {
              const k = saleKey(s);
              if (!salesMap.has(k)) salesMap.set(k, s);
            });
            const batchMap = new Map<string, PosImportBatch>();
            (serverVend.posImportBatches || []).forEach((b) => batchMap.set(b.id, b));
            (localVend.posImportBatches || []).forEach((b) => {
              if (!batchMap.has(b.id)) batchMap.set(b.id, b);
            });
            targetVend = {
              sales: Array.from(salesMap.values()),
              filePurchases: dedupPurchases([
                ...(serverVend.filePurchases || []),
                ...(localVend.filePurchases || []),
              ]),
              mappings: { ...(serverVend.mappings || {}), ...(localVend.mappings || {}) },
              stockEdits: { ...(serverVend.stockEdits || {}), ...(localVend.stockEdits || {}) },
              posImportBatches: Array.from(batchMap.values()),
            };
            skipNextVendingSyncRef.current = true;
            setVendingData(targetVend);
          }
          const res = await syncVendingToCloud(targetVend, currentVersion);
          versionsRef.current = { ...versionsRef.current, vending: res.version };
          dirtyDomainsRef.current.delete('vending');
          setConflict(null);
          notify('POS sales & stock synced to Cloud.', 'ok');
          return;
        }

        if (domain === 'settlements') {
          const serverList = Array.isArray(serverData)
            ? (serverData as DailyZReadSettlement[])
            : [];
          if (mode === 'server') {
            setDailySettlements(serverList);
            versionsRef.current = { ...versionsRef.current, settlements: currentVersion };
            setConflict(null);
            notify('Loaded latest daily settlements from Cloud.', 'ok');
            return;
          }
          const next =
            mode === 'merge'
              ? mergeDailySettlements(serverList, dailySettlementsRef.current, true)
              : dailySettlementsRef.current;
          setDailySettlements(next);
          const res = await saveCloudSettlements(
            next,
            mode === 'merge' ? 'Merged daily POS Z-Read settlements' : 'Saved daily POS Z-Read settlements',
            currentVersion,
          );
          versionsRef.current = { ...versionsRef.current, settlements: res.version };
          setDailySettlements(res.dailySettlements || next);
          appendAuditLocal(res.auditEntry);
          setConflict(null);
          notify('Daily settlements synced to Cloud.', 'ok');
          return;
        }

        if (domain === 'posTemplates') {
          const serverList = Array.isArray(serverData) ? (serverData as PosTemplate[]) : [];
          if (mode === 'server') {
            setPosTemplates(serverList);
            versionsRef.current = { ...versionsRef.current, posTemplates: currentVersion };
            setConflict(null);
            notify('Loaded latest POS templates from Cloud.', 'ok');
            return;
          }
          let next = posTemplatesRef.current;
          if (mode === 'merge') {
            const byId = new Map<string, PosTemplate>();
            serverList.forEach((t) => byId.set(t.id || t.name.toLowerCase(), t));
            posTemplatesRef.current.forEach((t) => byId.set(t.id || t.name.toLowerCase(), t));
            next = Array.from(byId.values());
          }
          setPosTemplates(next);
          const res = await saveCloudPosTemplates(next, 'Merged POS import templates', currentVersion);
          versionsRef.current = { ...versionsRef.current, posTemplates: res.version };
          setPosTemplates(res.posTemplates || next);
          appendAuditLocal(res.auditEntry);
          setConflict(null);
          notify('POS templates synced to Cloud.', 'ok');
          return;
        }

        if (domain === 'reportPrefs') {
          const serverPrefs = (serverData || EMPTY_REPORT_PREFS) as ReportVendingPrefs;
          if (mode === 'server') {
            setReportPrefs(serverPrefs);
            versionsRef.current = { ...versionsRef.current, reportPrefs: currentVersion };
            setConflict(null);
            notify('Loaded latest report preferences from Cloud.', 'ok');
            return;
          }
          let next = reportPrefsRef.current;
          if (mode === 'merge') {
            const ruleMap = new Map(serverPrefs.keywordRules.map((r) => [r.id || r.keyword, r]));
            reportPrefsRef.current.keywordRules.forEach((r) =>
              ruleMap.set(r.id || r.keyword, r),
            );
            next = {
              productOverrides: {
                ...serverPrefs.productOverrides,
                ...reportPrefsRef.current.productOverrides,
              },
              keywordRules: Array.from(ruleMap.values()),
              monthlyExpenses: {
                ...serverPrefs.monthlyExpenses,
                ...reportPrefsRef.current.monthlyExpenses,
              },
            };
          }
          setReportPrefs(next);
          const res = await saveCloudReportPrefs(next, 'Merged report preferences', currentVersion);
          versionsRef.current = { ...versionsRef.current, reportPrefs: res.version };
          setReportPrefs(res.reportPrefs);
          appendAuditLocal(res.auditEntry);
          setConflict(null);
          notify('Report preferences synced to Cloud.', 'ok');
          return;
        }

        if (domain === 'config') {
          const serverCfg = (serverData || DEFAULT_CONFIG) as AppConfig;
          if (mode === 'server') {
            const localAccent = lsGet('oh_user_accent_v1') as AccentTheme | null;
            setConfig(localAccent ? { ...serverCfg, accentTheme: localAccent } : serverCfg);
            versionsRef.current = { ...versionsRef.current, config: currentVersion };
            setConflict(null);
            notify('Loaded latest workspace configuration from Cloud.', 'ok');
            return;
          }
          const next = mode === 'merge' ? { ...serverCfg, ...configRef.current } : configRef.current;
          setConfig(next);
          const res = await saveCloudConfig(next, 'Resolved workspace configuration', currentVersion);
          versionsRef.current = { ...versionsRef.current, config: res.version };
          appendAuditLocal(res.auditEntry);
          setConflict(null);
          notify('Workspace configuration synced to Cloud.', 'ok');
        }
      } catch (err: unknown) {
        if (err instanceof CloudConflictError) {
          setConflict({
            domain: err.domain,
            currentVersion: err.currentVersion,
            updatedBy: err.updatedBy,
            serverData: err.serverData,
          });
          notify('Cloud workspace changed again just now — please try merging again.', 'bad');
          return;
        }
        notify(err instanceof Error ? err.message : 'Failed to resolve conflict.', 'bad');
      }
    },
    [conflict, hydrateReceiptsWithBlobs, runReceiptCloudSync, appendAuditLocal, notify],
  );

  if (!ready) return null;

  if (!session) {
    return (
      <>
        <LoginGate
          appMode={appMode}
          onSelectAppMode={handleSelectAppMode}
          appName={config.appName}
          theme={config.theme}
          accentTheme={config.accentTheme}
          themeEnabled={config.themeEnabled}
          logoSrc={logoSrc}
          envLabel={config.envLabel}
          authError={authError}
          onCycleTheme={cycleTheme}
          onToggleAccentTheme={toggleAccentTheme}
          onGoogleLogin={handleGoogleLogin}
          onLocalSetup={handleLocalSetup}
          onLocalLogin={handleLocalLogin}
          onLocalRegister={handleLocalRegister}
        />
        {toast && (
          <div
            role="status"
            className={`fixed bottom-4 right-4 z-50 oh-panel rounded-xl px-4 py-2.5 text-sm shadow-lg ${
              toast.tone === 'bad'
                ? 'border-[var(--bad)] text-[var(--bad)]'
                : 'border-[var(--ok)] text-[var(--ok)]'
            }`}
          >
            {toast.msg}
          </div>
        )}
      </>
    );
  }

  const canEdit = can('act.edit');
  const pendingCount = users.filter((u) => u.role === 'guest' && u.active).length;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      <SidebarNav
        appName={config.appName}
        activeTab={activeTab}
        adminSub={adminSub}
        session={session}
        theme={config.theme}
        accentTheme={config.accentTheme}
        themeEnabled={config.themeEnabled}
        logoSrc={logoSrc}
        pendingCount={can('act.manageUsers') ? pendingCount : 0}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        can={can}
        onSelectTab={setActiveTab}
        onSelectAdminSub={setAdminSub}
        onCycleTheme={cycleTheme}
        onToggleAccentTheme={toggleAccentTheme}
        onOpenProfile={() => setShowProfile(true)}
        onLogout={handleLogout}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {conflict && (
          <div
            role="alert"
            className="bg-[var(--warnbg)] border-b border-[var(--warn)] px-4 py-2.5 text-xs"
          >
            <div className="max-w-[1140px] mx-auto flex flex-wrap items-center justify-between gap-2">
              <div className="text-[var(--ink)]">
                <strong className="text-[var(--warn)]">Concurrent Edit Detected ({DOMAIN_LABELS[conflict.domain]}):</strong>{' '}
                <span>
                  {conflict.updatedBy ? `${conflict.updatedBy} saved newer changes` : 'Another session saved newer changes'} while you were editing.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => resolveWorkspaceConflict('merge')}
                  className="px-2.5 py-1 rounded-md oh-btn-primary font-semibold cursor-pointer"
                >
                  Merge Safely & Save
                </button>
                <button
                  type="button"
                  onClick={() => resolveWorkspaceConflict('server')}
                  className="px-2.5 py-1 rounded-md oh-btn-ghost cursor-pointer"
                >
                  Load Cloud Version
                </button>
                <button
                  type="button"
                  onClick={() => resolveWorkspaceConflict('overwrite')}
                  className="px-2.5 py-1 rounded-md border border-[var(--bad)] text-[var(--bad)] hover:bg-[var(--badbg)] cursor-pointer"
                >
                  Overwrite Cloud with Mine
                </button>
              </div>
            </div>
          </div>
        )}

        {!canEdit && (
          <div
            role="status"
            className="bg-[var(--warnbg)] border-b border-[var(--warn)] px-4 py-2 text-xs text-[var(--warn)]"
          >
            <div className="max-w-[1140px] mx-auto">
              {session.role === 'guest' ? (
                <>
                  <strong>Guest Mode (View-Only) · Pending Admin Approval:</strong> You can browse existing workspace tabs, but uploading files, editing records, running AI reading, exporting, and Admin tools are locked until an Admin approves your account.
                </>
              ) : (
                <>
                  <strong>View-Only Access:</strong> Your role ({ROLE_LABELS[session.role]}) does not include editing permissions.
                </>
              )}
            </div>
          </div>
        )}

        <main className="flex-1 min-w-0">
        {activeTab === 'pos' && can('tab.pos') && (
          <PosTab
            config={config}
            logoSrc={logoSrc}
            products={products}
            receipts={receipts}
            vendingData={vendingData}
            setVendingData={setVendingData}
            dailySettlements={dailySettlements}
            onSaveSettlements={handleSaveSettlements}
            onCreateCatalogProduct={handleCreateProduct}
            onUpdateConfig={handleUpdateConfig}
            canEdit={canEdit}
            canManageProducts={can('act.manageProducts')}
            canManageConfig={can('act.manageConfig')}
            canDelete={can('act.delete')}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onNotify={notify}
            onOpenPosSalesTab={can('tab.posSales') ? () => setActiveTab('posSales') : undefined}
          />
        )}

        {activeTab === 'posSales' && can('tab.posSales') && (
          <PosSalesTab
            appName={config.appName}
            logoSrc={logoSrc}
            currency={config.currency}
            counterNameDefault={config.posCounterName || 'Counter 1'}
            vendingData={vendingData}
            setVendingData={setVendingData}
            products={products}
            receipts={receipts}
            canEdit={canEdit}
            canExport={can('act.export')}
            canDelete={can('act.delete')}
            onGuardExport={guardExport}
            onGuardDelete={guardDelete}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onLogExport={logExport}
            onNotify={notify}
            onOpenPosTab={can('tab.pos') ? () => setActiveTab('pos') : undefined}
            onOpenVendingTab={can('tab.vending') ? () => setActiveTab('vending') : undefined}
          />
        )}

        {activeTab === 'receipts' && can('tab.receipts') && (
          <ReceiptsTab
            receipts={receipts}
            setReceipts={setReceipts}
            products={products}
            aiReady={aiReady}
            onRefreshAiStatus={syncAiStatus}
            currency={config.currency}
            logoSrc={logoSrc}
            restoredCount={restoredCount}
            canEdit={canEdit}
            canManageProducts={can('act.manageProducts')}
            canExport={can('act.export')}
            canDelete={can('act.delete')}
            onCreateCatalogProduct={handleCreateProduct}
            onOpenProductsTab={() => setActiveTab('products')}
            onGuardExport={guardExport}
            onGuardDelete={guardDelete}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onLogExport={logExport}
            settingsEpoch={settingsEpoch}
            syncInfo={receiptSync}
            onRetrySync={() => runReceiptCloudSync(receipts)}
          />
        )}

        {activeTab === 'products' && can('tab.products') && (
          <ProductsTab
            products={products}
            receipts={receipts}
            archives={archives}
            vendingData={vendingData}
            reportPrefs={reportPrefs}
            dismissedLegacyKeys={dismissedLegacyKeys}
            currency={config.currency}
            canManage={can('act.manageProducts')}
            canExport={can('act.export')}
            onGuardExport={guardExport}
            onCreateProduct={handleCreateProduct}
            onUpdateProduct={handleUpdateProduct}
            onDeleteProduct={handleDeleteProduct}
            onBulkImportProducts={handleBulkImportProducts}
            onMergeProducts={handleMergeProducts}
            onUpdateDismissedLegacyKeys={handleUpdateDismissedLegacyKeys}
            onLearnCatalogAliases={handleLearnCatalogAliases}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onLogExport={logExport}
          />
        )}

        {activeTab === 'statements' && can('tab.statements') && (
          <StatementsTab
            statements={statements}
            setStatements={setStatements}
            aiReady={aiReady}
            currency={config.currency}
            logoSrc={logoSrc}
            canEdit={canEdit}
            canExport={can('act.export')}
            canDelete={can('act.delete')}
            onGuardExport={guardExport}
            onGuardDelete={guardDelete}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onLogExport={logExport}
            settingsEpoch={settingsEpoch}
          />
        )}

        {activeTab === 'vending' && can('tab.vending') && (
          <VendingTab
            receipts={receipts}
            products={products}
            vendingData={vendingData}
            setVendingData={setVendingData}
            posTemplates={posTemplates}
            onSavePosTemplates={handleSavePosTemplates}
            dailySettlements={dailySettlements}
            onSaveSettlements={handleSaveSettlements}
            aiReady={aiReady}
            currency={config.currency}
            canEdit={canEdit}
            canManageProducts={can('act.manageProducts')}
            canExport={can('act.export')}
            canDelete={can('act.delete')}
            onLearnCatalogAliases={handleLearnCatalogAliases}
            onGuardExport={guardExport}
            onGuardDelete={guardDelete}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onLogExport={logExport}
            onOpenPosSalesTab={can('tab.posSales') ? () => setActiveTab('posSales') : undefined}
          />
        )}

        {activeTab === 'stock' && can('tab.stock') && (
          <StockTab
            receipts={receipts}
            setReceipts={setReceipts}
            products={products}
            vendingData={vendingData}
            setVendingData={setVendingData}
            archives={archives}
            aiReady={aiReady}
            currency={config.currency}
            canEdit={canEdit}
            canManageProducts={can('act.manageProducts')}
            canExport={can('act.export')}
            onLearnCatalogAliases={handleLearnCatalogAliases}
            onGuardExport={guardExport}
            onLogData={(a, d, st) => logEvent('DATA', a, d, st || 'SUCCESS')}
            onLogExport={logExport}
          />
        )}

        {activeTab === 'match' && can('tab.match') && (
          <MatchTab
            receipts={receipts}
            statements={statements}
            vendingSales={vendingData.sales}
            dailySettlements={dailySettlements}
            aiReady={aiReady}
            currency={config.currency}
            canEdit={canEdit}
            canDelete={can('act.delete')}
            canExport={can('act.export')}
            onSaveSettlements={handleSaveSettlements}
            onGuardExport={guardExport}
            onLogExport={logExport}
          />
        )}

        {activeTab === 'reports' && can('tab.reports') && (
          <ReportsTab
            appName={config.appName}
            receipts={receipts}
            statements={statements}
            vendingData={vendingData}
            products={products}
            archives={archives}
            reportPrefs={reportPrefs}
            currency={config.currency}
            canEdit={canEdit}
            canDelete={can('act.delete')}
            canExport={can('act.export')}
            onGuardExport={guardExport}
            onUpdateReportPrefs={async (nextPrefs, detail) => {
              const prevPrefs = reportPrefs;
              setReportPrefs(nextPrefs);
              try {
                const res = await saveCloudReportPrefs(
                  nextPrefs,
                  detail,
                  versionsRef.current.reportPrefs,
                );
                versionsRef.current = { ...versionsRef.current, reportPrefs: res.version };
                setReportPrefs(res.reportPrefs);
                appendAuditLocal(res.auditEntry);
                if (res.warnings?.length) {
                  notify(res.warnings[0], 'bad');
                } else {
                  notify('Report preferences saved.', 'ok');
                }
              } catch (err: unknown) {
                if (err instanceof CloudConflictError) {
                  setConflict({
                    domain: 'reportPrefs',
                    currentVersion: err.currentVersion,
                    updatedBy: err.updatedBy,
                    serverData: err.serverData,
                  });
                  notify('Report settings changed in Cloud — review conflict banner above.', 'bad');
                  throw err;
                }
                setReportPrefs(prevPrefs);
                const msg =
                  err instanceof Error ? err.message : 'Failed to save report preferences.';
                notify(msg, 'bad');
                throw err;
              }
            }}
            onArchiveWorkspace={async (label, resetActive, carryForwardStock = true) => {
              const res = await archiveWorkspaceInCloud(label, resetActive, carryForwardStock);
              if (res.versions) {
                versionsRef.current = res.versions;
              }
              setArchives((prev) => [res.archive, ...prev]);
              appendAuditLocal(res.auditEntry);
              if (res.resetActive) {
                const nextVend: VendingWorkspaceData = res.nextVending || {
                  sales: [],
                  filePurchases: [],
                  mappings: {},
                  stockEdits: {},
                };
                dirtyDomainsRef.current.delete('receipts');
                dirtyDomainsRef.current.delete('statements');
                dirtyDomainsRef.current.delete('vending');
                skipNextReceiptsSyncRef.current = true;
                skipNextStatementsSyncRef.current = true;
                skipNextVendingSyncRef.current = true;
                setReceipts([]);
                setStatements([]);
                setVendingData(nextVend);
                setRestoredCount(0);
                persistReceipts([]).catch(() => {});
                persistStatements([]).catch(() => {});
                saveVendingMappings(nextVend.mappings);
                saveVendingStockEdits(nextVend.stockEdits);
                saveStoredPurchaseFiles(nextVend.filePurchases);
                setReceiptSync({
                  status: 'synced',
                  count: 0,
                  detail:
                    res.carriedSkuCount > 0
                      ? `Workspace reset · ${res.carriedSkuCount} SKU(s) retained as opening stock`
                      : 'Workspace reset · batch archived in Cloud',
                  updatedAt: new Date().toLocaleTimeString(),
                  visible: true,
                });
                notify(
                  res.carriedSkuCount > 0
                    ? `Batch archived. Workspace reset & retained ${res.carriedSkuCount} SKU(s) (${res.carriedTotalUnits} units) as opening stock.`
                    : 'Batch archived to Cloud and workspace reset for fresh entries.',
                  'ok',
                );
              } else {
                notify('Snapshot saved to Cloud archive history.', 'ok');
              }
            }}
            onDeleteArchive={async (id, label) => {
              const res = await deleteCloudArchive(id);
              setArchives((prev) => prev.filter((a) => a.id !== id));
              appendAuditLocal(res.auditEntry);
              notify(`Removed archived batch "${label}".`, 'ok');
            }}
            onLogExport={logExport}
          />
        )}

        {activeTab === 'admin' && can('tab.admin') && (
          <AdminTab
            appMode={appMode}
            session={session}
            config={config}
            logoSrc={logoSrc}
            users={users}
            rbac={rbac}
            raci={raci}
            audit={audit}
            receipts={receipts}
            statements={statements}
            vendingSales={vendingData.sales}
            dbStats={{
              products: products.length,
              receipts: receipts.length,
              statements: statements.length,
              sales: vendingData.sales.length,
              archives: archives.length,
            }}
            connectionGuide={connectionGuide}
            adminSub={adminSub}
            onChangeAdminSub={setAdminSub}
            can={can}
            onCreateLocalUser={async (params) => {
              const res = await createLocalUserAccount(params);
              setUsers((cur) => [...cur, res.user]);
              appendAuditLocal(res.auditEntry);
              notify(`Created local account "${res.user.username}".`, 'ok');
            }}
            onResetLocalPassword={async (uid, username, newPassword) => {
              const res = await updateCloudUser(uid, {
                newPassword,
                action: 'Local password reset',
                detail: `Password reset for ${username}`,
                status: 'WARNING',
              });
              setUsers((cur) => cur.map((u) => (u.id === uid ? res.user : u)));
              appendAuditLocal(res.auditEntry);
              notify(`Password updated for "${username}".`, 'ok');
            }}
            onWorkspaceImported={async () => {
              if (appMode === 'local') {
                await hydrateLocalWorkspace({ preserveNav: true });
              } else {
                const boot = await fetchWorkspaceBootstrap();
                await hydrateWorkspaceFromBoot(boot, () => true, 'Cloud', { preserveNav: true });
              }
            }}
            onUpdateConfig={handleUpdateConfig}
            onUpdateLogo={(dataUrl) => {
              setLogoSrc(dataUrl);
              saveCloudLogo(dataUrl)
                .then(({ auditEntry }) => appendAuditLocal(auditEntry))
                .catch((err: unknown) =>
                  notify(
                    err instanceof Error ? err.message : 'Failed to save logo.',
                    'bad',
                  ),
                );
            }}
            onUpdateUserRole={(uid, email, nextRole) => {
              const prevUsers = users;
              setUsers((cur) =>
                cur.map((u) => (u.id === uid ? { ...u, role: nextRole } : u)),
              );
              updateCloudUser(uid, {
                role: nextRole,
                action: 'User role changed',
                detail: `${email} changed to ${ROLE_LABELS[nextRole]}`,
              })
                .then(({ user, auditEntry }) => {
                  setUsers((cur) => cur.map((u) => (u.id === uid ? user : u)));
                  appendAuditLocal(auditEntry);
                  notify(`${email} role set to ${ROLE_LABELS[nextRole]}.`, 'ok');
                })
                .catch((err: unknown) => {
                  setUsers(prevUsers);
                  notify(
                    err instanceof Error ? err.message : 'Failed to update user role.',
                    'bad',
                  );
                });
            }}
            onToggleUserActive={(uid, email, nextActive) => {
              const prevUsers = users;
              setUsers((cur) =>
                cur.map((u) => (u.id === uid ? { ...u, active: nextActive } : u)),
              );
              updateCloudUser(uid, {
                active: nextActive,
                action: nextActive ? 'User enabled' : 'User disabled',
                detail: `${email} ${nextActive ? 'enabled' : 'disabled'}`,
                status: nextActive ? 'SUCCESS' : 'WARNING',
              })
                .then(({ user, auditEntry }) => {
                  setUsers((cur) => cur.map((u) => (u.id === uid ? user : u)));
                  appendAuditLocal(auditEntry);
                  notify(`${email} ${nextActive ? 'enabled' : 'disabled'}.`, 'ok');
                })
                .catch((err: unknown) => {
                  setUsers(prevUsers);
                  notify(
                    err instanceof Error ? err.message : 'Failed to update user status.',
                    'bad',
                  );
                });
            }}
            onDeleteUser={(uid, email) => {
              const prevUsers = users;
              setUsers((cur) => cur.filter((u) => u.id !== uid));
              deleteCloudUser(uid, email)
                .then(({ auditEntry }) => {
                  appendAuditLocal(auditEntry);
                  notify(`Removed ${email}.`, 'ok');
                })
                .catch((err: unknown) => {
                  setUsers(prevUsers);
                  notify(
                    err instanceof Error ? err.message : 'Failed to remove user.',
                    'bad',
                  );
                });
            }}
            onUpdateRbac={(next, detail) => {
              setRbac(next);
              saveCloudRbac(next, detail)
                .then(({ rbac: savedRbac, auditEntry }) => {
                  setRbac(savedRbac);
                  appendAuditLocal(auditEntry);
                })
                .catch((err: unknown) =>
                  notify(
                    err instanceof Error ? err.message : 'Failed to save RBAC rules.',
                    'bad',
                  ),
                );
            }}
            onUpdateRaci={(nextRaci, nextRbac, detail) => {
              const prevRaci = raci;
              const prevRbac = rbac;
              setRaci(nextRaci);
              if (nextRbac) setRbac(nextRbac);
              saveCloudRaci(nextRaci, nextRbac, detail)
                .then(({ raci: savedRaci, rbac: savedRbac, auditEntry }) => {
                  setRaci(savedRaci);
                  if (savedRbac) setRbac(savedRbac);
                  appendAuditLocal(auditEntry);
                })
                .catch((err: unknown) => {
                  setRaci(prevRaci);
                  if (nextRbac) setRbac(prevRbac);
                  notify(
                    err instanceof Error ? err.message : 'Failed to save RACI matrix.',
                    'bad',
                  );
                });
            }}
            onClearAudit={() => {
              clearCloudAudit()
                .then(({ auditEntry }) => {
                  setAudit([auditEntry]);
                  notify('Audit log cleared.', 'ok');
                })
                .catch((err: unknown) =>
                  notify(
                    err instanceof Error ? err.message : 'Failed to clear audit log.',
                    'bad',
                  ),
                );
            }}
            onLog={(cat, a, d, st) => logEvent(cat, a, d, st || 'SUCCESS')}
            onAiStatusChanged={() => {
              const readyNow = aiSample.hasKey();
              setAiReady(readyNow);
              if (!readyNow) {
                void syncAiStatus();
              }
            }}
            onSettingsRestored={() => {
              setSettingsEpoch((x) => x + 1);
            }}
            onResetAllData={async ({ includeArchives, clearLocalRules }) => {
              const res = await resetAllWorkspaceDataInCloud({ includeArchives });
              if (res.versions) {
                versionsRef.current = res.versions;
              }
              dirtyDomainsRef.current.clear();
              setConflict(null);
              skipNextReceiptsSyncRef.current = true;
              skipNextStatementsSyncRef.current = true;
              skipNextVendingSyncRef.current = true;
              setReceipts([]);
              setStatements([]);
              setVendingData({
                sales: [],
                filePurchases: [],
                mappings: {},
                stockEdits: {},
              });
              setRestoredCount(0);
              if (res.includeArchives) {
                setArchives([]);
              }
              appendAuditLocal(res.auditEntry);
              persistReceipts([]).catch(() => {});
              persistStatements([]).catch(() => {});
              saveVendingMappings({});
              saveVendingStockEdits({});
              saveStoredPurchaseFiles([]);
              if (clearLocalRules) {
                lsDel('rc_memory');
                lsDel('rc_brands');
                lsDel('rc_brands_dismissed');
                lsDel('bs_branches');
                lsDel('bs_rules');
                setSettingsEpoch((x) => x + 1);
              }
              setReceiptSync({
                status: 'synced',
                count: 0,
                detail: 'All workspace data reset in Cloud',
                updatedAt: new Date().toLocaleTimeString(),
                visible: true,
              });
              notify('All workspace data has been reset.', 'ok');
            }}
            onClearMonthData={async ({ month, clearReceipts, clearStatements, clearSales }) => {
              const res = await clearWorkspaceMonthInCloud({
                month,
                clearReceipts,
                clearStatements,
                clearSales,
              });
              if (res.versions) {
                versionsRef.current = res.versions;
              }
              dirtyDomainsRef.current.clear();
              if (clearReceipts) {
                const nextReceipts = receipts.filter(
                  (r) => String(r.d?.date || '').trim().slice(0, 7) !== month,
                );
                if (nextReceipts.length !== receipts.length) {
                  skipNextReceiptsSyncRef.current = true;
                  setReceipts(nextReceipts);
                  setRestoredCount(nextReceipts.length);
                  persistReceipts(nextReceipts).catch(() => {});
                  setReceiptSync({
                    status: 'synced',
                    count: nextReceipts.length,
                    detail: `Cleared ${month} receipts · ${nextReceipts.length} remaining`,
                    updatedAt: new Date().toLocaleTimeString(),
                    visible: true,
                  });
                }
              }
              if (clearStatements) {
                const nextStatements = statements
                  .map((st) => {
                    const keptTxns = (st.txns || []).filter((t) => {
                      const dt = new Date(t.date);
                      if (Number.isNaN(dt.getTime())) return true;
                      return dt.toISOString().slice(0, 7) !== month;
                    });
                    if (keptTxns.length === (st.txns || []).length) return st;
                    if (keptTxns.length === 0) return null;
                    return { ...st, txns: keptTxns };
                  })
                  .filter((st): st is BankStatementResult => st !== null);
                skipNextStatementsSyncRef.current = true;
                setStatements(nextStatements);
                persistStatements(nextStatements).catch(() => {});
              }
              if (clearSales) {
                const nextSales = vendingData.sales.filter(
                  (s) => !String(s.dateIso || '').startsWith(month),
                );
                if (nextSales.length !== vendingData.sales.length) {
                  skipNextVendingSyncRef.current = true;
                  setVendingData((prev) => ({
                    ...prev,
                    sales: nextSales,
                  }));
                }
              }
              appendAuditLocal(res.auditEntry);
              notify(`Cleared selected data for ${month}.`, 'ok');
            }}
            onNotify={notify}
          />
        )}
        </main>
      </div>

      {showProfile && (
        <ProfileModal
          session={session}
          theme={config.theme}
          accentTheme={config.accentTheme}
          themeEnabled={config.themeEnabled}
          onChangeTheme={setThemeMode}
          onChangeAccentTheme={setAccentTheme}
          onClose={() => setShowProfile(false)}
        />
      )}

      {receiptSync.visible && receiptSync.status !== 'idle' && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 left-4 ${
            sidebarCollapsed ? 'lg:left-[92px]' : 'lg:left-[272px]'
          } z-50 w-80 max-w-[calc(100vw-2rem)] oh-panel rounded-xl px-4 py-3 text-xs shadow-lg border ${
            receiptSync.status === 'error'
              ? 'border-[var(--bad)]'
              : receiptSync.status === 'synced'
                ? 'border-[var(--ok)]'
                : 'border-[var(--accent)]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {receiptSync.status === 'pending' || receiptSync.status === 'syncing' ? (
              <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin shrink-0 mt-0.5" />
            ) : receiptSync.status === 'error' ? (
              <AlertCircle className="w-4 h-4 text-[var(--bad)] shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[var(--ok)] shrink-0 mt-0.5" />
            )}
            <div className="flex-1 min-w-0">
              <div className="font-semibold flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-[var(--muted)]" />
                <span>
                  {receiptSync.status === 'pending' || receiptSync.status === 'syncing'
                    ? `Syncing receipts to ${appMode === 'local' ? 'Local SQLite' : 'Cloud'}`
                    : receiptSync.status === 'error'
                      ? `${appMode === 'local' ? 'Local save' : 'Cloud sync'} failed`
                      : appMode === 'local'
                        ? 'Saved to Local SQLite'
                        : 'Synced to Cloud'}
                </span>
              </div>
              <div className="text-[var(--muted)] mt-0.5 break-words">
                {receiptSync.detail}
                {receiptSync.updatedAt && receiptSync.status === 'synced'
                  ? ` · ${receiptSync.updatedAt}`
                  : ''}
              </div>
            </div>
            {receiptSync.status === 'error' ? (
              <button
                type="button"
                onClick={() => runReceiptCloudSync(receipts)}
                className="px-2 py-1 rounded oh-btn-primary text-[11px] cursor-pointer shrink-0"
              >
                Retry
              </button>
            ) : (
              receiptSync.status === 'synced' && (
                <button
                  type="button"
                  onClick={() => setReceiptSync((cur) => ({ ...cur, visible: false }))}
                  aria-label="Dismiss sync status"
                  className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )
            )}
          </div>
          {(receiptSync.status === 'pending' || receiptSync.status === 'syncing') && (
            <div className="mt-2.5 w-full h-1.5 rounded-full bg-[var(--line)] overflow-hidden">
              <div
                className={`h-full rounded-full bg-[var(--accent)] transition-all duration-500 ${
                  receiptSync.status === 'pending' ? 'w-1/3 animate-pulse' : 'w-4/5 animate-pulse'
                }`}
              />
            </div>
          )}
        </div>
      )}

      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 oh-panel rounded-xl px-4 py-2.5 text-sm shadow-lg ${
            toast.tone === 'bad'
              ? 'border-[var(--bad)] text-[var(--bad)]'
              : 'border-[var(--ok)] text-[var(--ok)]'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
