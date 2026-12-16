import type {
  AppConfig,
  AuditCategory,
  AuditEntry,
  AuditStatus,
  BankStatementResult,
  CatalogProduct,
  CatalogProductInput,
  DailyZReadSettlement,
  PosTemplate,
  RaciMatrix,
  RbacMatrix,
  ReceiptRecord,
  ReportVendingPrefs,
  RoleId,
  UserAccount,
  VendingWorkspaceData,
  VersionDomain,
  WorkspaceArchiveRecord,
  WorkspaceDatabaseBackupPayload,
  WorkspaceVersions,
} from '../types/app';
import { getLocalRequestHeaders, setLocalSessionToken } from './appMode';
import {
  bulkImportCatalogProductsFs,
  CloudConflictError,
  fetchWorkspaceBootstrapFs,
  saveCloudConfigFs,
  saveCloudLogoFs,
  saveCloudPosTemplatesFs,
  saveCloudRaciFs,
  saveCloudRbacFs,
  saveCloudReportPrefsFs,
  saveCloudSettlementsFs,
  saveDismissedLegacyKeysFs,
  syncReceiptsToCloudFs,
  syncStatementsToCloudFs,
  syncVendingToCloudFs,
  type PublicWorkspaceAppearance,
  type WorkspaceBootstrap,
} from './firestoreRepo';
import { dedupPurchases, mergeDailySettlements } from './vendingLogic';

export type LocalTransferPackagePayload = WorkspaceDatabaseBackupPayload;

function hydrateStatementDates(raw: BankStatementResult): BankStatementResult {
  return {
    ...raw,
    created: raw.created ? new Date(String(raw.created)) : null,
    meta: {
      ...(raw.meta || ({} as BankStatementResult['meta'])),
      printedDate: raw.meta?.printedDate ? new Date(String(raw.meta.printedDate)) : null,
    },
    txns: (Array.isArray(raw.txns) ? raw.txns : []).map((t) => ({
      ...t,
      date: new Date(String(t.date)),
    })),
  };
}

function hydrateArchiveDates(raw: WorkspaceArchiveRecord): WorkspaceArchiveRecord {
  return {
    ...raw,
    statements: (Array.isArray(raw.statements) ? raw.statements : []).map(hydrateStatementDates),
  };
}

async function localFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = getLocalRequestHeaders(
    init.body && !(init.body instanceof FormData)
      ? { 'Content-Type': 'application/json' }
      : undefined,
  );
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...headers,
      ...(init.headers as Record<string, string> | undefined),
    },
  });

  let body: any = null;
  try {
    body = await res.json();
  } catch {
    // ignore non-json response
  }

  if (res.status === 409 && body?.code === 'CONFLICT') {
    throw new CloudConflictError({
      message: String(body.error || 'Concurrent edit conflict in local database.'),
      domain: body.domain as VersionDomain,
      currentVersion: String(body.currentVersion || 'v0'),
      updatedBy: String(body.updatedBy || ''),
      serverData: body.serverData,
    });
  }

  if (!res.ok) {
    throw new Error(String(body?.error || body?.message || `HTTP ${res.status}`));
  }

  return body as T;
}

// ===== Local Auth API =====
export async function fetchLocalAuthStatus(): Promise<{ hasUsers: boolean }> {
  return localFetch<{ hasUsers: boolean }>('/api/local/auth/status');
}

export async function fetchLocalSessionMe(): Promise<{ user: UserAccount | null }> {
  const data = await localFetch<{ user: UserAccount | null; token?: string }>('/api/local/auth/me');
  if (data.token) {
    setLocalSessionToken(data.token);
  }
  return { user: data.user };
}

export async function setupLocalSuperAdmin(params: {
  username: string;
  name: string;
  password: string;
}): Promise<UserAccount> {
  const data = await localFetch<{ user: UserAccount; token?: string }>('/api/local/auth/setup', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (data.token) setLocalSessionToken(data.token);
  return data.user;
}

export async function loginLocalAccount(username: string, password: string): Promise<UserAccount> {
  const data = await localFetch<{ user: UserAccount; token?: string }>('/api/local/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  if (data.token) setLocalSessionToken(data.token);
  return data.user;
}

export async function registerLocalAccount(params: {
  username: string;
  name: string;
  password: string;
}): Promise<UserAccount> {
  const data = await localFetch<{ user: UserAccount; token?: string }>('/api/local/auth/register', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (data.token) setLocalSessionToken(data.token);
  return data.user;
}

export async function logoutLocalAccount(): Promise<void> {
  try {
    await localFetch<{ ok: boolean }>('/api/local/auth/logout', { method: 'POST' });
  } finally {
    setLocalSessionToken(null);
  }
}

// ===== Workspace API Parity =====
export async function fetchPublicAppearanceLocal(): Promise<PublicWorkspaceAppearance | null> {
  try {
    return await localFetch<PublicWorkspaceAppearance>('/api/local/public');
  } catch {
    return null;
  }
}

export async function fetchWorkspaceBootstrapLocal(): Promise<WorkspaceBootstrap> {
  const boot = await localFetch<WorkspaceBootstrap>('/api/local/bootstrap');
  return {
    ...boot,
    statements: (boot.statements || []).map(hydrateStatementDates),
    archives: (boot.archives || []).map(hydrateArchiveDates),
  };
}

export async function fetchWorkspaceVersionsLocal(): Promise<WorkspaceVersions> {
  return localFetch<WorkspaceVersions>('/api/local/versions');
}

export async function fetchWorkspaceSliceLocal<T>(
  domain: Exclude<VersionDomain, 'products'>,
): Promise<{ data: T; version: string }> {
  const res = await localFetch<{ data: unknown; version: string }>(`/api/local/slice/${domain}`);
  if (domain === 'statements' && Array.isArray(res.data)) {
    return {
      version: res.version,
      data: (res.data as BankStatementResult[]).map(hydrateStatementDates) as unknown as T,
    };
  }
  return res as { data: T; version: string };
}

export async function saveCloudConfigLocal(
  config: AppConfig,
  detail: string,
  expectedVersion?: string,
): Promise<{ config: AppConfig; auditEntry: AuditEntry; version: string }> {
  return localFetch('/api/local/config', {
    method: 'PUT',
    body: JSON.stringify({ config, detail, expectedVersion }),
  });
}

export async function saveCloudReportPrefsLocal(
  reportPrefs: ReportVendingPrefs,
  detail: string,
  expectedVersion?: string,
): Promise<{
  reportPrefs: ReportVendingPrefs;
  auditEntry: AuditEntry;
  version: string;
  warnings?: string[];
}> {
  return localFetch('/api/local/report-prefs', {
    method: 'PUT',
    body: JSON.stringify({ reportPrefs, detail, expectedVersion }),
  });
}

export async function saveCloudLogoLocal(
  dataUrl: string,
): Promise<{ logoSrc: string; auditEntry: AuditEntry }> {
  return localFetch('/api/local/logo', {
    method: 'PUT',
    body: JSON.stringify({ dataUrl }),
  });
}

export async function saveCloudRbacLocal(
  rbac: RbacMatrix,
  detail: string,
): Promise<{ rbac: RbacMatrix; auditEntry: AuditEntry }> {
  return localFetch('/api/local/rbac', {
    method: 'PUT',
    body: JSON.stringify({ rbac, detail }),
  });
}

export async function saveCloudRaciLocal(
  raci: RaciMatrix,
  rbac?: RbacMatrix,
  detail?: string,
): Promise<{ raci: RaciMatrix; rbac?: RbacMatrix; auditEntry: AuditEntry }> {
  return localFetch('/api/local/raci', {
    method: 'PUT',
    body: JSON.stringify({ raci, rbac, detail }),
  });
}

export async function createLocalUserAccount(params: {
  username: string;
  name: string;
  password: string;
  role: RoleId;
}): Promise<{ user: UserAccount; auditEntry: AuditEntry }> {
  return localFetch('/api/local/users', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function updateCloudUserLocal(
  uid: string,
  patch: {
    role?: RoleId;
    active?: boolean;
    newPassword?: string;
    action: string;
    detail: string;
    status?: AuditStatus;
  },
): Promise<{ user: UserAccount; auditEntry: AuditEntry }> {
  return localFetch(`/api/local/users/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteCloudUserLocal(
  uid: string,
  _email: string,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  return localFetch(`/api/local/users/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
  });
}

export async function recordCloudAuditLocal(
  category: AuditCategory,
  action: string,
  detail: string,
  status: AuditStatus = 'SUCCESS',
): Promise<{ auditEntry: AuditEntry }> {
  return localFetch('/api/local/audit', {
    method: 'POST',
    body: JSON.stringify({ category, action, detail, status }),
  });
}

export async function clearCloudAuditLocal(): Promise<{ auditEntry: AuditEntry }> {
  return localFetch('/api/local/audit', { method: 'DELETE' });
}

export async function syncReceiptsToCloudLocal(
  receipts: ReceiptRecord[],
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  const clean = receipts.map(({ blobs: _b, full: _f, ...rest }) => rest);
  return localFetch('/api/local/receipts', {
    method: 'PUT',
    body: JSON.stringify({ receipts: clean, expectedVersion }),
  });
}

export async function syncStatementsToCloudLocal(
  statements: BankStatementResult[],
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  return localFetch('/api/local/statements', {
    method: 'PUT',
    body: JSON.stringify({ statements, expectedVersion }),
  });
}

export async function syncVendingToCloudLocal(
  vending: VendingWorkspaceData,
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  return localFetch('/api/local/vending', {
    method: 'PUT',
    body: JSON.stringify({ vending, expectedVersion }),
  });
}

export async function saveCloudPosTemplatesLocal(
  posTemplates: PosTemplate[],
  detail?: string,
  expectedVersion?: string,
): Promise<{ posTemplates: PosTemplate[]; auditEntry: AuditEntry; version: string }> {
  return localFetch('/api/local/pos-templates', {
    method: 'PUT',
    body: JSON.stringify({ posTemplates, detail, expectedVersion }),
  });
}

export async function saveCloudSettlementsLocal(
  dailySettlements: DailyZReadSettlement[],
  detail?: string,
  expectedVersion?: string,
): Promise<{ dailySettlements: DailyZReadSettlement[]; auditEntry: AuditEntry; version: string }> {
  return localFetch('/api/local/settlements', {
    method: 'PUT',
    body: JSON.stringify({ dailySettlements, detail, expectedVersion }),
  });
}

export async function archiveWorkspaceInCloudLocal(
  label: string,
  resetActive: boolean,
  carryForwardStock = true,
) {
  const res = await localFetch<{
    archive: WorkspaceArchiveRecord;
    resetActive: boolean;
    carryForwardStock: boolean;
    nextVending: VendingWorkspaceData;
    carriedSkuCount: number;
    carriedTotalUnits: number;
    versions?: WorkspaceVersions;
    auditEntry: AuditEntry;
  }>('/api/local/archive', {
    method: 'POST',
    body: JSON.stringify({ label, resetActive, carryForwardStock }),
  });
  return {
    ...res,
    archive: hydrateArchiveDates(res.archive),
  };
}

export async function deleteCloudArchiveLocal(
  id: number,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  return localFetch(`/api/local/archives/${id}`, { method: 'DELETE' });
}

export async function resetAllWorkspaceDataInCloudLocal(options: { includeArchives: boolean }) {
  return localFetch<{
    ok: boolean;
    summary: { deletedReceipts: number; deletedStatements: number; deletedArchives: number };
    includeArchives: boolean;
    versions?: WorkspaceVersions;
    auditEntry: AuditEntry;
  }>('/api/local/reset', {
    method: 'POST',
    body: JSON.stringify(options),
  });
}

export async function clearWorkspaceMonthInCloudLocal(options: {
  month: string;
  clearReceipts: boolean;
  clearStatements: boolean;
  clearSales: boolean;
}) {
  return localFetch<{
    ok: boolean;
    month: string;
    summary: {
      deletedReceipts: number;
      deletedStatements: number;
      deletedStatementTxns: number;
      deletedSales: number;
    };
    versions?: WorkspaceVersions;
    auditEntry: AuditEntry;
  }>('/api/local/clear-month', {
    method: 'POST',
    body: JSON.stringify(options),
  });
}

export async function fetchCatalogProductsLocal(): Promise<CatalogProduct[]> {
  const res = await localFetch<{ products: CatalogProduct[] }>('/api/local/products');
  return res.products || [];
}

export async function createCatalogProductLocal(
  input: CatalogProductInput,
): Promise<{ product: CatalogProduct; auditEntry: AuditEntry }> {
  return localFetch('/api/local/products', {
    method: 'POST',
    body: JSON.stringify({ input }),
  });
}

export async function updateCatalogProductLocal(
  id: number,
  input: CatalogProductInput,
): Promise<{ product: CatalogProduct; auditEntry: AuditEntry }> {
  return localFetch(`/api/local/products/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ input }),
  });
}

export async function deleteCatalogProductLocal(
  id: number,
  label: string,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  return localFetch(`/api/local/products/${id}`, {
    method: 'DELETE',
    body: JSON.stringify({ label }),
  });
}

export async function bulkImportCatalogProductsLocal(
  items: CatalogProductInput[],
): Promise<{
  createdCount: number;
  updatedCount: number;
  products: CatalogProduct[];
  auditEntry: AuditEntry;
}> {
  return localFetch('/api/local/products/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

export async function mergeCatalogProductsLocal(
  targetId: number,
  sourceIds: number[],
): Promise<{
  target: CatalogProduct;
  removedIds: number[];
  updatedReceiptsCount: number;
  products: CatalogProduct[];
  auditEntry: AuditEntry;
}> {
  return localFetch('/api/local/products/merge', {
    method: 'POST',
    body: JSON.stringify({ targetId, sourceIds }),
  });
}

export async function saveDismissedLegacyKeysLocal(
  keys: string[],
  detail?: string,
): Promise<{ dismissedLegacyKeys: string[]; auditEntry: AuditEntry }> {
  return localFetch('/api/local/products/legacy-dismissed', {
    method: 'PUT',
    body: JSON.stringify({ keys, detail }),
  });
}

// ===== PC-to-PC Portable Transfer & SQLite Snapshot =====
export async function exportLocalTransferJson(): Promise<LocalTransferPackagePayload> {
  return localFetch<LocalTransferPackagePayload>('/api/local/transfer/export');
}

export async function importLocalTransferJson(
  pkg: unknown,
  mode: 'merge' | 'replace',
): Promise<{
  mode: 'merge' | 'replace';
  summary: {
    products: number;
    receipts: number;
    statements: number;
    sales: number;
    archives: number;
  };
  auditEntry: AuditEntry;
}> {
  return localFetch('/api/local/transfer/import', {
    method: 'POST',
    body: JSON.stringify({ package: pkg, mode }),
  });
}

export async function downloadLocalSqliteDbBlob(): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch('/api/local/transfer/snapshot.db', {
    method: 'GET',
    credentials: 'include',
    headers: getLocalRequestHeaders(),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      msg = String(body?.error || msg);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const cd = res.headers.get('content-disposition') || '';
  const match = cd.match(/filename="([^"]+)"/i);
  const filename = match?.[1] || `coop-mart-sqlite-${new Date().toISOString().slice(0, 10)}.db`;
  const blob = await res.blob();
  return { blob, filename };
}

// ===== Online Cloud Sync Bridge (Local SQLite <-> Cloud Firestore) =====
function normBridgeKey(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/\s*&\s*/g, '&')
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function pushLocalSqliteToCloudFirestore(mode: 'merge' | 'overwrite'): Promise<{
  products: number;
  receipts: number;
  statements: number;
  sales: number;
}> {
  const localPkg = await exportLocalTransferJson();
  const cloudBoot = await fetchWorkspaceBootstrapFs();

  if (cloudBoot.me.role === 'guest' || !cloudBoot.rbac[cloudBoot.me.role]?.['act.edit']) {
    throw new Error(
      'Your Google account does not yet have Cloud edit permissions (currently View-Only / Pending Approval). Ask a Cloud Super Admin to approve your account first.',
    );
  }

  const canManageProducts =
    cloudBoot.me.role === 'superadmin' ||
    cloudBoot.me.role === 'admin' ||
    cloudBoot.me.role === 'manager';

  let cloudProducts = cloudBoot.products || [];
  if (canManageProducts && localPkg.products.length > 0) {
    const prodRes = await bulkImportCatalogProductsFs(localPkg.products);
    cloudProducts = prodRes.products;
  }

  // Build local product id -> cloud product id map
  const prodIdMap = new Map<number, number>();
  const byBarcode = new Map<string, CatalogProduct>();
  const bySku = new Map<string, CatalogProduct>();
  const byKey = new Map<string, CatalogProduct>();
  cloudProducts.forEach((cp) => {
    const bc = (cp.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (bc.length >= 4) byBarcode.set(bc, cp);
    const sku = normBridgeKey(cp.skuCode || '');
    if (sku) bySku.set(sku, cp);
    byKey.set(`${normBridgeKey(cp.name)}::${normBridgeKey(cp.sizeLabel || 'Standard')}`, cp);
  });
  localPkg.products.forEach((lp) => {
    const bc = (lp.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const sku = normBridgeKey(lp.skuCode || '');
    const key = `${normBridgeKey(lp.name)}::${normBridgeKey(lp.sizeLabel || 'Standard')}`;
    const match =
      (bc.length >= 4 ? byBarcode.get(bc) : undefined) ||
      (sku ? bySku.get(sku) : undefined) ||
      byKey.get(key);
    if (match) {
      prodIdMap.set(lp.id, match.id);
    }
  });

  const remapPid = (id?: number | null) => (id != null ? prodIdMap.get(id) ?? id : undefined);

  const mappedLocalReceipts: ReceiptRecord[] = (localPkg.receipts || []).map((r) => ({
    ...r,
    full: r.thumb || '',
    blobs: [],
    items: (r.items || []).map((it) => ({
      ...it,
      catalogProductId: remapPid(it.catalogProductId),
      breakdown: it.breakdown?.map((b) => ({
        ...b,
        catalogProductId: remapPid(b.catalogProductId),
      })),
    })),
  }));

  const remappedLocalMappings: Record<string, string> = {};
  for (const [k, v] of Object.entries(localPkg.vending?.mappings || {})) {
    if (typeof v === 'string' && v.startsWith('__cat__:')) {
      const oldId = Number(v.slice('__cat__:'.length));
      remappedLocalMappings[k] = `__cat__:${prodIdMap.get(oldId) ?? oldId}`;
    } else if (typeof v === 'string' && v.startsWith('cat:')) {
      const oldId = Number(v.slice('cat:'.length));
      remappedLocalMappings[k] = `cat:${prodIdMap.get(oldId) ?? oldId}`;
    } else {
      remappedLocalMappings[k] = v;
    }
  }

  const remappedStockEdits: VendingWorkspaceData['stockEdits'] = {};
  for (const [k, edit] of Object.entries(localPkg.vending?.stockEdits || {})) {
    remappedStockEdits[k] = {
      ...edit,
      catalogProductId: remapPid(edit.catalogProductId),
    };
  }

  const mappedLocalVending: VendingWorkspaceData = {
    sales: localPkg.vending?.sales || [],
    filePurchases: localPkg.vending?.filePurchases || [],
    mappings: remappedLocalMappings,
    stockEdits: remappedStockEdits,
    posImportBatches: localPkg.vending?.posImportBatches || [],
  };

  let targetReceipts: ReceiptRecord[] = mappedLocalReceipts;
  let targetStatements: BankStatementResult[] = (localPkg.statements || []).map(hydrateStatementDates);
  let targetVending: VendingWorkspaceData = mappedLocalVending;
  let targetTemplates = localPkg.posTemplates || [];
  let targetSettlements = localPkg.dailySettlements || [];
  let targetPrefs = localPkg.reportPrefs;

  if (mode === 'merge') {
    const cloudReceipts = (cloudBoot.receipts || []).map((r) => ({
      ...r,
      full: r.thumb || '',
      blobs: [] as Blob[],
    }));
    const recKey = (r: ReceiptRecord) => (r.sig ? `sig:${r.sig}` : `id:${r.id}`);
    const recMap = new Map<string, ReceiptRecord>();
    cloudReceipts.forEach((r) => recMap.set(recKey(r), r));
    let nextRecId = cloudReceipts.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    mappedLocalReceipts.forEach((r) => {
      const k = recKey(r);
      if (!recMap.has(k)) {
        recMap.set(k, { ...r, id: nextRecId++ });
      }
    });
    targetReceipts = Array.from(recMap.values());

    const stMap = new Map<string, BankStatementResult>();
    (cloudBoot.statements || []).forEach((s) => stMap.set(s.sig || s.name, s));
    targetStatements.forEach((s) => {
      const k = s.sig || s.name;
      if (!stMap.has(k)) stMap.set(k, s);
    });
    targetStatements = Array.from(stMap.values());

    const saleKey = (r: VendingWorkspaceData['sales'][number]) =>
      r.rowHash ||
      `${r.dateIso}|${r.machine}|${r.productRaw}|${r.qty}|${r.sales}|${r.payment}|${r.status}`;
    const salesMap = new Map<string, VendingWorkspaceData['sales'][number]>();
    (cloudBoot.vending?.sales || []).forEach((s) => salesMap.set(saleKey(s), s));
    mappedLocalVending.sales.forEach((s) => {
      const k = saleKey(s);
      if (!salesMap.has(k)) salesMap.set(k, s);
    });
    const batchMap = new Map(
      (cloudBoot.vending?.posImportBatches || []).map((b) => [b.id, b]),
    );
    (mappedLocalVending.posImportBatches || []).forEach((b) => {
      if (!batchMap.has(b.id)) batchMap.set(b.id, b);
    });
    targetVending = {
      sales: Array.from(salesMap.values()),
      filePurchases: dedupPurchases([
        ...(cloudBoot.vending?.filePurchases || []),
        ...mappedLocalVending.filePurchases,
      ]),
      mappings: { ...(cloudBoot.vending?.mappings || {}), ...mappedLocalVending.mappings },
      stockEdits: { ...(cloudBoot.vending?.stockEdits || {}), ...mappedLocalVending.stockEdits },
      posImportBatches: Array.from(batchMap.values()),
    };

    const tplMap = new Map(
      (cloudBoot.posTemplates || []).map((t) => [t.id || t.name.toLowerCase(), t]),
    );
    targetTemplates.forEach((t) => {
      const k = t.id || t.name.toLowerCase();
      if (!tplMap.has(k)) tplMap.set(k, t);
    });
    targetTemplates = Array.from(tplMap.values());

    targetSettlements = mergeDailySettlements(
      cloudBoot.dailySettlements || [],
      targetSettlements,
      false,
    );

    const ruleMap = new Map(
      (cloudBoot.reportPrefs?.keywordRules || []).map((r) => [r.id || r.keyword, r]),
    );
    (localPkg.reportPrefs?.keywordRules || []).forEach((r) => {
      const k = r.id || r.keyword;
      if (!ruleMap.has(k)) ruleMap.set(k, r);
    });
    targetPrefs = {
      productOverrides: {
        ...(localPkg.reportPrefs?.productOverrides || {}),
        ...(cloudBoot.reportPrefs?.productOverrides || {}),
      },
      keywordRules: Array.from(ruleMap.values()),
      monthlyExpenses: {
        ...(localPkg.reportPrefs?.monthlyExpenses || {}),
        ...(cloudBoot.reportPrefs?.monthlyExpenses || {}),
      },
    };
  }

  await syncReceiptsToCloudFs(targetReceipts, cloudBoot.versions.receipts);
  await syncStatementsToCloudFs(targetStatements, cloudBoot.versions.statements);
  await syncVendingToCloudFs(targetVending, cloudBoot.versions.vending);
  await saveCloudPosTemplatesFs(
    targetTemplates,
    `Cloud sync (${mode}) from local PC`,
    cloudBoot.versions.posTemplates,
  );
  await saveCloudSettlementsFs(
    targetSettlements,
    `Cloud sync (${mode}) from local PC`,
    cloudBoot.versions.settlements,
  );
  await saveCloudReportPrefsFs(
    targetPrefs,
    `Cloud sync (${mode}) from local PC`,
    cloudBoot.versions.reportPrefs,
  );

  if (mode === 'overwrite' && (cloudBoot.me.role === 'admin' || cloudBoot.me.role === 'superadmin')) {
    await saveCloudConfigFs(
      localPkg.config,
      'Cloud sync (overwrite) config from local PC',
      cloudBoot.versions.config,
    );
    if (localPkg.logoSrc) {
      await saveCloudLogoFs(localPkg.logoSrc).catch(() => {});
    }
    if (cloudBoot.me.role === 'superadmin') {
      await saveCloudRbacFs(localPkg.rbac, 'Cloud sync (overwrite) RBAC from local PC').catch(() => {});
      await saveCloudRaciFs(localPkg.raci, undefined, 'Cloud sync (overwrite) RACI from local PC').catch(() => {});
    }
  }

  if (canManageProducts && localPkg.dismissedLegacyKeys.length > 0) {
    await saveDismissedLegacyKeysFs(localPkg.dismissedLegacyKeys, 'Cloud sync from local PC').catch(() => {});
  }

  return {
    products: localPkg.products.length,
    receipts: targetReceipts.length,
    statements: targetStatements.length,
    sales: targetVending.sales.length,
  };
}

export async function pullCloudFirestoreToLocalSqlite(mode: 'merge' | 'replace'): Promise<{
  mode: 'merge' | 'replace';
  summary: {
    products: number;
    receipts: number;
    statements: number;
    sales: number;
    archives: number;
  };
  auditEntry: AuditEntry;
}> {
  const cloudBoot = await fetchWorkspaceBootstrapFs();
  const pkg: LocalTransferPackagePayload = {
    format: 'coop-mart-workspace-transfer',
    version: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: cloudBoot.me.username || 'cloud-sync',
    config: cloudBoot.config,
    rbac: cloudBoot.rbac,
    raci: cloudBoot.raci,
    logoSrc: cloudBoot.logoSrc || '',
    reportPrefs: cloudBoot.reportPrefs,
    posTemplates: cloudBoot.posTemplates || [],
    dailySettlements: cloudBoot.dailySettlements || [],
    dismissedLegacyKeys: cloudBoot.dismissedLegacyKeys || [],
    products: cloudBoot.products || [],
    receipts: cloudBoot.receipts || [],
    statements: cloudBoot.statements || [],
    vending: cloudBoot.vending,
    archives: cloudBoot.archives || [],
  };

  return importLocalTransferJson(pkg, mode);
}
