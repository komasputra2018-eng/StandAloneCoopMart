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
  WorkspaceVersions,
} from '../types/app';
import { getAppMode } from './appMode';
import {
  archiveWorkspaceInCloudFs,
  bulkImportCatalogProductsFs,
  clearCloudAuditFs,
  clearWorkspaceMonthInCloudFs,
  CloudConflictError,
  createCatalogProductFs,
  deleteCatalogProductFs,
  deleteCloudArchiveFs,
  deleteCloudUserFs,
  exportCloudWorkspaceTransferFs,
  fetchCatalogProductsFs,
  fetchPublicAppearanceFs,
  fetchWorkspaceBootstrapFs,
  fetchWorkspaceSliceFs,
  fetchWorkspaceVersionsFs,
  importCloudWorkspaceTransferFs,
  mergeCatalogProductsFs,
  recordCloudAuditFs,
  resetAllWorkspaceDataInCloudFs,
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
  updateCatalogProductFs,
  updateCloudUserFs,
  type ConnectionGuideInfo,
  type PublicWorkspaceAppearance,
  type WorkspaceBootstrap,
} from './firestoreRepo';
import {
  archiveWorkspaceInCloudLocal,
  bulkImportCatalogProductsLocal,
  clearCloudAuditLocal,
  clearWorkspaceMonthInCloudLocal,
  createCatalogProductLocal,
  createLocalUserAccount,
  deleteCatalogProductLocal,
  deleteCloudArchiveLocal,
  deleteCloudUserLocal,
  downloadLocalSqliteDbBlob,
  exportLocalTransferJson,
  fetchCatalogProductsLocal,
  fetchLocalAuthStatus,
  fetchLocalSessionMe,
  fetchPublicAppearanceLocal,
  fetchWorkspaceBootstrapLocal,
  fetchWorkspaceSliceLocal,
  fetchWorkspaceVersionsLocal,
  importLocalTransferJson,
  loginLocalAccount,
  logoutLocalAccount,
  mergeCatalogProductsLocal,
  pullCloudFirestoreToLocalSqlite,
  pushLocalSqliteToCloudFirestore,
  recordCloudAuditLocal,
  registerLocalAccount,
  resetAllWorkspaceDataInCloudLocal,
  saveCloudConfigLocal,
  saveCloudLogoLocal,
  saveCloudPosTemplatesLocal,
  saveCloudRaciLocal,
  saveCloudRbacLocal,
  saveCloudReportPrefsLocal,
  saveCloudSettlementsLocal,
  saveDismissedLegacyKeysLocal,
  setupLocalSuperAdmin,
  syncReceiptsToCloudLocal,
  syncStatementsToCloudLocal,
  syncVendingToCloudLocal,
  updateCatalogProductLocal,
  updateCloudUserLocal,
  type LocalTransferPackagePayload,
} from './localApiRepo';

export {
  CloudConflictError,
  type ConnectionGuideInfo,
  type LocalTransferPackagePayload,
  type PublicWorkspaceAppearance,
  type WorkspaceBootstrap,
};

export {
  getAppMode,
  setAppMode,
  subscribeAppMode,
  type AppMode,
} from './appMode';

export {
  createLocalUserAccount,
  downloadLocalSqliteDbBlob,
  exportLocalTransferJson,
  fetchLocalAuthStatus,
  fetchLocalSessionMe,
  importLocalTransferJson,
  loginLocalAccount,
  logoutLocalAccount,
  pullCloudFirestoreToLocalSqlite,
  pushLocalSqliteToCloudFirestore,
  registerLocalAccount,
  setupLocalSuperAdmin,
};

export function exportFullDatabaseBackup() {
  return isLocal() ? exportLocalTransferJson() : exportCloudWorkspaceTransferFs();
}

export function importFullDatabaseBackup(pkg: unknown, mode: 'merge' | 'replace') {
  return isLocal()
    ? importLocalTransferJson(pkg, mode)
    : importCloudWorkspaceTransferFs(pkg, mode);
}

const isLocal = () => getAppMode() === 'local';

export function fetchPublicAppearance(): Promise<PublicWorkspaceAppearance | null> {
  return isLocal() ? fetchPublicAppearanceLocal() : fetchPublicAppearanceFs();
}

export function fetchWorkspaceBootstrap(): Promise<WorkspaceBootstrap> {
  return isLocal() ? fetchWorkspaceBootstrapLocal() : fetchWorkspaceBootstrapFs();
}

export function fetchWorkspaceVersions(): Promise<WorkspaceVersions> {
  return isLocal() ? fetchWorkspaceVersionsLocal() : fetchWorkspaceVersionsFs();
}

export function fetchWorkspaceSlice<T>(
  domain: Exclude<VersionDomain, 'products'>,
): Promise<{ data: T; version: string }> {
  return isLocal()
    ? fetchWorkspaceSliceLocal<T>(domain)
    : fetchWorkspaceSliceFs<T>(domain);
}

export function saveCloudConfig(
  config: AppConfig,
  detail: string,
  expectedVersion?: string,
): Promise<{ config: AppConfig; auditEntry: AuditEntry; version: string }> {
  return isLocal()
    ? saveCloudConfigLocal(config, detail, expectedVersion)
    : saveCloudConfigFs(config, detail, expectedVersion);
}

export function saveCloudReportPrefs(
  reportPrefs: ReportVendingPrefs,
  detail: string,
  expectedVersion?: string,
): Promise<{
  reportPrefs: ReportVendingPrefs;
  auditEntry: AuditEntry;
  version: string;
  warnings?: string[];
}> {
  return isLocal()
    ? saveCloudReportPrefsLocal(reportPrefs, detail, expectedVersion)
    : saveCloudReportPrefsFs(reportPrefs, detail, expectedVersion);
}

export function saveCloudLogo(
  dataUrl: string,
): Promise<{ logoSrc: string; auditEntry: AuditEntry }> {
  return isLocal() ? saveCloudLogoLocal(dataUrl) : saveCloudLogoFs(dataUrl);
}

export function saveCloudRbac(
  rbac: RbacMatrix,
  detail: string,
): Promise<{ rbac: RbacMatrix; auditEntry: AuditEntry }> {
  return isLocal() ? saveCloudRbacLocal(rbac, detail) : saveCloudRbacFs(rbac, detail);
}

export function saveCloudRaci(
  raci: RaciMatrix,
  rbac?: RbacMatrix,
  detail?: string,
): Promise<{ raci: RaciMatrix; rbac?: RbacMatrix; auditEntry: AuditEntry }> {
  return isLocal()
    ? saveCloudRaciLocal(raci, rbac, detail)
    : saveCloudRaciFs(raci, rbac, detail);
}

export function updateCloudUser(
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
  return isLocal() ? updateCloudUserLocal(uid, patch) : updateCloudUserFs(uid, patch);
}

export function deleteCloudUser(
  uid: string,
  email: string,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  return isLocal() ? deleteCloudUserLocal(uid, email) : deleteCloudUserFs(uid, email);
}

export function recordCloudAudit(
  category: AuditCategory,
  action: string,
  detail: string,
  status: AuditStatus = 'SUCCESS',
): Promise<{ auditEntry: AuditEntry }> {
  return isLocal()
    ? recordCloudAuditLocal(category, action, detail, status)
    : recordCloudAuditFs(category, action, detail, status);
}

export function clearCloudAudit(): Promise<{ auditEntry: AuditEntry }> {
  return isLocal() ? clearCloudAuditLocal() : clearCloudAuditFs();
}

export function syncReceiptsToCloud(
  receipts: ReceiptRecord[],
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  return isLocal()
    ? syncReceiptsToCloudLocal(receipts, expectedVersion)
    : syncReceiptsToCloudFs(receipts, expectedVersion);
}

export function syncStatementsToCloud(
  statements: BankStatementResult[],
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  return isLocal()
    ? syncStatementsToCloudLocal(statements, expectedVersion)
    : syncStatementsToCloudFs(statements, expectedVersion);
}

export function syncVendingToCloud(
  vending: VendingWorkspaceData,
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  return isLocal()
    ? syncVendingToCloudLocal(vending, expectedVersion)
    : syncVendingToCloudFs(vending, expectedVersion);
}

export function saveCloudPosTemplates(
  posTemplates: PosTemplate[],
  detail?: string,
  expectedVersion?: string,
): Promise<{ posTemplates: PosTemplate[]; auditEntry: AuditEntry; version: string }> {
  return isLocal()
    ? saveCloudPosTemplatesLocal(posTemplates, detail, expectedVersion)
    : saveCloudPosTemplatesFs(posTemplates, detail, expectedVersion);
}

export function saveCloudSettlements(
  dailySettlements: DailyZReadSettlement[],
  detail?: string,
  expectedVersion?: string,
): Promise<{ dailySettlements: DailyZReadSettlement[]; auditEntry: AuditEntry; version: string }> {
  return isLocal()
    ? saveCloudSettlementsLocal(dailySettlements, detail, expectedVersion)
    : saveCloudSettlementsFs(dailySettlements, detail, expectedVersion);
}

export function archiveWorkspaceInCloud(
  label: string,
  resetActive: boolean,
  carryForwardStock = true,
) {
  return isLocal()
    ? archiveWorkspaceInCloudLocal(label, resetActive, carryForwardStock)
    : archiveWorkspaceInCloudFs(label, resetActive, carryForwardStock);
}

export function deleteCloudArchive(id: number): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  return isLocal() ? deleteCloudArchiveLocal(id) : deleteCloudArchiveFs(id);
}

export function resetAllWorkspaceDataInCloud(options: { includeArchives: boolean }) {
  return isLocal()
    ? resetAllWorkspaceDataInCloudLocal(options)
    : resetAllWorkspaceDataInCloudFs(options);
}

export function clearWorkspaceMonthInCloud(options: {
  month: string;
  clearReceipts: boolean;
  clearStatements: boolean;
  clearSales: boolean;
}) {
  return isLocal()
    ? clearWorkspaceMonthInCloudLocal(options)
    : clearWorkspaceMonthInCloudFs(options);
}

export function fetchCatalogProducts(): Promise<CatalogProduct[]> {
  return isLocal() ? fetchCatalogProductsLocal() : fetchCatalogProductsFs();
}

export function createCatalogProduct(
  input: CatalogProductInput,
): Promise<{ product: CatalogProduct; auditEntry: AuditEntry }> {
  return isLocal() ? createCatalogProductLocal(input) : createCatalogProductFs(input);
}

export function updateCatalogProduct(
  id: number,
  input: CatalogProductInput,
): Promise<{ product: CatalogProduct; auditEntry: AuditEntry }> {
  return isLocal() ? updateCatalogProductLocal(id, input) : updateCatalogProductFs(id, input);
}

export function deleteCatalogProduct(
  id: number,
  label: string,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  return isLocal() ? deleteCatalogProductLocal(id, label) : deleteCatalogProductFs(id, label);
}

export function bulkImportCatalogProducts(
  items: CatalogProductInput[],
): Promise<{
  createdCount: number;
  updatedCount: number;
  products: CatalogProduct[];
  auditEntry: AuditEntry;
}> {
  return isLocal()
    ? bulkImportCatalogProductsLocal(items)
    : bulkImportCatalogProductsFs(items);
}

export function mergeCatalogProducts(
  targetId: number,
  sourceIds: number[],
): Promise<{
  target: CatalogProduct;
  removedIds: number[];
  updatedReceiptsCount: number;
  products: CatalogProduct[];
  auditEntry: AuditEntry;
}> {
  return isLocal()
    ? mergeCatalogProductsLocal(targetId, sourceIds)
    : mergeCatalogProductsFs(targetId, sourceIds);
}

export function saveDismissedLegacyKeys(
  keys: string[],
  detail?: string,
): Promise<{ dismissedLegacyKeys: string[]; auditEntry: AuditEntry }> {
  return isLocal()
    ? saveDismissedLegacyKeysLocal(keys, detail)
    : saveDismissedLegacyKeysFs(keys, detail);
}
