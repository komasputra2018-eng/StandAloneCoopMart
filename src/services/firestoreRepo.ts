import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreError';
import { DEFAULT_CONFIG, DEFAULT_RACI, DEFAULT_RBAC, ROLE_LABELS } from './rbacDefaults';
import { groupForSubCategory, normalizeCategorySelection, normalizeUom } from './retailTaxonomy';
import { buildCarryForwardVendingState } from './stockCore';
import { dedupPurchases, mergeDailySettlements } from './vendingLogic';
import type {
  AccentTheme,
  AppConfig,
  AuditCategory,
  AuditEntry,
  AuditStatus,
  BankStatementResult,
  CatalogProduct,
  CatalogProductInput,
  CatalogProductUpdateField,
  DailyZReadSettlement,
  PosColumnMap,
  PosFormatType,
  PosImportBatch,
  PosTemplate,
  RaciCode,
  RaciMatrix,
  RaciModuleId,
  RbacMatrix,
  ReceiptRecord,
  ReportMonthlyExpense,
  ReportVendingPrefs,
  RoleId,
  ThemeMode,
  UserAccount,
  VendingWorkspaceData,
  VersionDomain,
  WorkspaceArchiveRecord,
  WorkspaceDatabaseBackupPayload,
  WorkspaceVersions,
} from '../types/app';

export interface ConnectionGuideInfo {
  projectId: string;
  region: string;
  instanceName: string;
  instanceConnectionName: string;
  databaseName: string;
  appUser: string;
}

export interface WorkspaceBootstrap {
  me: UserAccount;
  config: AppConfig;
  rbac: RbacMatrix;
  raci: RaciMatrix;
  logoSrc: string;
  reportPrefs: ReportVendingPrefs;
  dismissedLegacyKeys?: string[];
  users: UserAccount[];
  audit: AuditEntry[];
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  statements: BankStatementResult[];
  vending: VendingWorkspaceData;
  posTemplates?: PosTemplate[];
  dailySettlements?: DailyZReadSettlement[];
  archives: WorkspaceArchiveRecord[];
  products: CatalogProduct[];
  versions: WorkspaceVersions;
  connectionGuide: ConnectionGuideInfo | null;
}

export interface PublicWorkspaceAppearance {
  appName: string;
  theme: ThemeMode;
  themeEnabled: boolean;
  accentTheme: AccentTheme;
  envLabel: string;
  logoSrc: string;
}

export class CloudConflictError<T = unknown> extends Error {
  readonly status = 409;
  readonly domain: VersionDomain;
  readonly currentVersion: string;
  readonly updatedBy: string;
  readonly serverData: T;

  constructor(params: {
    message: string;
    domain: VersionDomain;
    currentVersion: string;
    updatedBy: string;
    serverData: T;
  }) {
    super(params.message);
    this.name = 'CloudConflictError';
    this.domain = params.domain;
    this.currentVersion = params.currentVersion;
    this.updatedBy = params.updatedBy;
    this.serverData = params.serverData;
  }
}

const BOOTSTRAP_ADMIN_EMAIL = 'komasputra2018@gmail.com';
const WORKSPACE_ID = 'default';
const VENDING_CHUNK_SIZE = 400;

export const DEFAULT_WORKSPACE_VERSIONS: WorkspaceVersions = {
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

export const DEFAULT_REPORT_PREFS: ReportVendingPrefs = {
  productOverrides: {},
  keywordRules: [],
  monthlyExpenses: {},
};

// Local metadata caches so updates preserve immutable fields (createdAt, createdByUid)
const receiptMetaCache = new Map<string, { createdAt: unknown; createdByUid: string }>();
const statementMetaCache = new Map<string, { createdAt: unknown; createdByUid: string }>();
const productMetaCache = new Map<number, { docId: string; createdAt: unknown }>();
const archiveDocIdCache = new Map<number, string>();
let cachedActorRoleLabel = 'User';

function requireSignedInUser() {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  return user;
}

function stripUndefined<T>(val: T): T {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return val.toISOString() as unknown as T;
  if (val instanceof Timestamp) return val as T;
  if (Array.isArray(val)) {
    return val
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  if (typeof val === 'object') {
    const proto = Object.getPrototypeOf(val);
    if (proto !== Object.prototype && proto !== null) {
      return val;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return val;
}

function toIsoString(val: unknown, fallback = new Date().toISOString()): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? fallback : val.toISOString();
  if (typeof val === 'string' && val.trim()) return val;
  return fallback;
}

function safeDocId(prefix: string, raw: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  const slug = raw
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 40);
  return `${prefix}_${slug || 'doc'}_${h1.toString(36)}_${h2.toString(36)}`;
}

function receiptDocId(clientId: number): string {
  const n = Math.trunc(Number(clientId) || 0);
  return `r_${n < 0 ? `neg_${Math.abs(n)}` : n}`;
}

function statementDocId(sig: string): string {
  return safeDocId('st', sig || 'stmt');
}

function productDocId(numericId: number): string {
  return `p_${Math.max(1, Math.trunc(numericId))}`;
}

function archiveDocId(numericId: number): string {
  return `a_${Math.max(1, Math.trunc(numericId))}`;
}

function normalizeVersions(raw: unknown): WorkspaceVersions {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<WorkspaceVersions>;
  return {
    receipts: typeof src.receipts === 'string' && src.receipts ? src.receipts : 'v0',
    statements: typeof src.statements === 'string' && src.statements ? src.statements : 'v0',
    vending: typeof src.vending === 'string' && src.vending ? src.vending : 'v0',
    settlements: typeof src.settlements === 'string' && src.settlements ? src.settlements : 'v0',
    posTemplates: typeof src.posTemplates === 'string' && src.posTemplates ? src.posTemplates : 'v0',
    reportPrefs: typeof src.reportPrefs === 'string' && src.reportPrefs ? src.reportPrefs : 'v0',
    config: typeof src.config === 'string' && src.config ? src.config : 'v0',
    products: typeof src.products === 'string' && src.products ? src.products : 'v0',
    updatedBy:
      src.updatedBy && typeof src.updatedBy === 'object' && !Array.isArray(src.updatedBy)
        ? { ...src.updatedBy }
        : {},
  };
}

function mergeConfig(raw: unknown): AppConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<AppConfig>;
  const rawQr = typeof src.posDuitNowQr === 'string' ? src.posDuitNowQr.trim() : '';
  const safeQr =
    rawQr.startsWith('data:image/') && rawQr.length <= 350_000 ? rawQr : '';
  const rawBaud = Number(src.posBaudRate);
  const posBaudRate =
    rawBaud === 9600 || rawBaud === 19200 || rawBaud === 38400 || rawBaud === 115200
      ? rawBaud
      : 9600;
  return {
    ...DEFAULT_CONFIG,
    ...src,
    appName:
      typeof src.appName === 'string' && src.appName.trim()
        ? src.appName.trim().slice(0, 80)
        : DEFAULT_CONFIG.appName,
    currency: typeof src.currency === 'string' && src.currency.trim() ? src.currency.trim().slice(0, 12) : 'RM',
    posCounterName:
      typeof src.posCounterName === 'string' && src.posCounterName.trim()
        ? src.posCounterName.trim().slice(0, 60)
        : DEFAULT_CONFIG.posCounterName,
    posReceiptFooter:
      typeof src.posReceiptFooter === 'string'
        ? src.posReceiptFooter.trim().slice(0, 200)
        : DEFAULT_CONFIG.posReceiptFooter,
    posDuitNowQr: safeQr,
    posAutoKickDrawer: src.posAutoKickDrawer !== false,
    posBaudRate,
  };
}

function mergeRbac(raw: unknown): RbacMatrix {
  const next = structuredClone(DEFAULT_RBAC);
  if (!raw || typeof raw !== 'object') return next;
  const src = raw as Partial<RbacMatrix>;
  (Object.keys(next) as RoleId[]).forEach((role) => {
    if (src[role] && typeof src[role] === 'object') {
      next[role] = { ...next[role], ...src[role] };
    }
  });
  next.superadmin = { ...DEFAULT_RBAC.superadmin };
  return next;
}

function mergeRaci(raw: unknown): RaciMatrix {
  const next = structuredClone(DEFAULT_RACI);
  if (!raw || typeof raw !== 'object') return next;
  const src = raw as Partial<RaciMatrix>;
  const validCodes = new Set<RaciCode>(['A', 'R', 'C', 'I', '-']);
  (Object.keys(next) as RaciModuleId[]).forEach((modId) => {
    const row = src[modId];
    if (row && typeof row === 'object') {
      (Object.keys(next[modId]) as RoleId[]).forEach((role) => {
        const val = row[role];
        if (val && validCodes.has(val)) {
          next[modId][role] = val;
        }
      });
    }
    next[modId].superadmin = 'A';
  });
  return next;
}

async function getSettingValue<T>(key: string): Promise<T | null> {
  if (key !== 'public_appearance') {
    requireSignedInUser();
  }
  const path = `settings/${key}`;
  try {
    const snap = await getDoc(doc(db, 'settings', key));
    if (!snap.exists()) return null;
    const data = snap.data() as { value?: T };
    return data?.value ?? null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

async function writeSettingDoc(
  key: string,
  value: Record<string, unknown>,
  actorEmail: string,
  actorUid: string,
): Promise<void> {
  const path = `settings/${key}`;
  const ref = doc(db, 'settings', key);
  const cleanValue = stripUndefined(value);
  const cleanEmail = (actorEmail || '').slice(0, 254);
  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await updateDoc(ref, {
        value: cleanValue,
        updatedBy: cleanEmail,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        key,
        workspaceId: WORKSPACE_ID,
        value: cleanValue,
        updatedBy: cleanEmail,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function bumpWorkspaceVersions(
  domains: VersionDomain[],
  actorEmail: string,
  actorUid: string,
  expected?: { domain: VersionDomain; version?: string },
): Promise<{ version: string; versions: WorkspaceVersions }> {
  const path = 'settings/workspace_versions';
  const ref = doc(db, 'settings', 'workspace_versions');
  const cleanEmail = (actorEmail || '').slice(0, 254);

  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const cur = normalizeVersions(snap.exists() ? (snap.data() as { value?: unknown })?.value : null);

      if (expected?.version) {
        const serverVer = cur[expected.domain] || 'v0';
        if (serverVer !== expected.version) {
          throw {
            isConflict: true,
            domain: expected.domain,
            currentVersion: serverVer,
            updatedBy: cur.updatedBy[expected.domain] || '',
          };
        }
      }

      const nextVer = `v_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const next: WorkspaceVersions = {
        ...cur,
        updatedBy: { ...cur.updatedBy },
      };
      for (const d of domains) {
        next[d] = nextVer;
        next.updatedBy[d] = cleanEmail;
      }

      if (snap.exists()) {
        tx.update(ref, {
          value: stripUndefined(next) as unknown as Record<string, unknown>,
          updatedBy: cleanEmail,
          updatedByUid: actorUid,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ref, {
          key: 'workspace_versions',
          workspaceId: WORKSPACE_ID,
          value: stripUndefined(next) as unknown as Record<string, unknown>,
          updatedBy: cleanEmail,
          updatedByUid: actorUid,
          updatedAt: serverTimestamp(),
        });
      }

      return { version: nextVer, versions: next };
    });
  } catch (err: unknown) {
    const maybeConflict = err as {
      isConflict?: boolean;
      domain?: VersionDomain;
      currentVersion?: string;
      updatedBy?: string;
    };
    if (maybeConflict?.isConflict && maybeConflict.domain) {
      throw maybeConflict;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function writeSettingVersioned(
  key: string,
  value: Record<string, unknown>,
  actorEmail: string,
  actorUid: string,
  domain: VersionDomain,
  expectedVersion: string | undefined,
  loadServerDataOnConflict: () => Promise<unknown>,
): Promise<{ version: string; versions: WorkspaceVersions }> {
  try {
    const bumped = await bumpWorkspaceVersions([domain], actorEmail, actorUid, {
      domain,
      version: expectedVersion,
    });
    await writeSettingDoc(key, value, actorEmail, actorUid);
    return bumped;
  } catch (err: unknown) {
    const maybeConflict = err as {
      isConflict?: boolean;
      domain?: VersionDomain;
      currentVersion?: string;
      updatedBy?: string;
    };
    if (maybeConflict?.isConflict) {
      const serverData = await loadServerDataOnConflict();
      throw new CloudConflictError({
        message: 'Another team member saved newer changes before you. Review and merge before saving.',
        domain,
        currentVersion: maybeConflict.currentVersion || 'v0',
        updatedBy: maybeConflict.updatedBy || '',
        serverData,
      });
    }
    throw err;
  }
}

function sanitizeNonNegMoney(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

const NULL_TOKEN_RE =
  /^(?:null|nil|none|n\/a|na|nan|undefined|-|--|—|–|#n\/a|#value!|#ref!|#name\?|#div\/0!|#null!)$/i;

function isNullCellToken(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  const s = String(val).trim();
  return !s || NULL_TOKEN_RE.test(s);
}

function sanitizeOptionalPrice(val: unknown): number | null {
  if (isNullCellToken(val)) return null;
  const n = typeof val === 'number' ? val : Number(String(val).replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function sanitizeReportPrefs(raw: unknown): { prefs: ReportVendingPrefs; warnings: string[] } {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<ReportVendingPrefs>;
  const warnings: string[] = [];
  const productOverrides: ReportVendingPrefs['productOverrides'] = {};
  if (src.productOverrides && typeof src.productOverrides === 'object' && !Array.isArray(src.productOverrides)) {
    const entries = Object.entries(src.productOverrides);
    if (entries.length > 25_000) {
      warnings.push(`Product category overrides exceeded 25,000 entries (${entries.length}); truncated to 25,000.`);
    }
    for (const [key, val] of entries.slice(0, 25_000)) {
      const k = String(key || '').trim().slice(0, 160);
      if (!k || !val || typeof val !== 'object') continue;
      const sel = normalizeCategorySelection(
        (val as { group?: string }).group,
        (val as { subCategory?: string }).subCategory,
      );
      productOverrides[k] = sel;
    }
  }
  const keywordRules: ReportVendingPrefs['keywordRules'] = [];
  if (Array.isArray(src.keywordRules)) {
    if (src.keywordRules.length > 2000) {
      warnings.push(`Category keyword rules exceeded 2,000 entries (${src.keywordRules.length}); truncated to 2,000.`);
    }
    for (const item of src.keywordRules.slice(0, 2000)) {
      if (!item || typeof item !== 'object') continue;
      const id = String((item as { id?: string }).id || '').trim().slice(0, 80) || `rule_${keywordRules.length + 1}`;
      const keyword = String((item as { keyword?: string }).keyword || '').trim().slice(0, 80);
      if (!keyword) continue;
      const sel = normalizeCategorySelection(
        (item as { group?: string }).group,
        (item as { subCategory?: string }).subCategory,
      );
      keywordRules.push({ id, keyword, group: sel.group, subCategory: sel.subCategory });
    }
  }
  const monthlyExpenses: ReportVendingPrefs['monthlyExpenses'] = {};
  if (src.monthlyExpenses && typeof src.monthlyExpenses === 'object' && !Array.isArray(src.monthlyExpenses)) {
    const expEntries = Object.entries(src.monthlyExpenses);
    if (expEntries.length > 600) {
      warnings.push(`Monthly expense entries exceeded 600 months (${expEntries.length}); truncated to 600.`);
    }
    for (const [mKey, val] of expEntries.slice(0, 600)) {
      const month = String(mKey || '').trim();
      if (!/^\d{4}-\d{2}$/.test(month) || !val || typeof val !== 'object') continue;
      const v = val as Partial<Record<keyof ReportMonthlyExpense, unknown>>;
      monthlyExpenses[month] = {
        rent: sanitizeNonNegMoney(v.rent),
        electricity: sanitizeNonNegMoney(v.electricity),
        telemetry: sanitizeNonNegMoney(v.telemetry),
        restockTransport: sanitizeNonNegMoney(v.restockTransport),
        staffCost: sanitizeNonNegMoney(v.staffCost),
        marketingCost: sanitizeNonNegMoney(v.marketingCost),
        other: sanitizeNonNegMoney(v.other),
        note: typeof v.note === 'string' ? v.note.trim().slice(0, 240) : '',
        capex: sanitizeNonNegMoney(v.capex),
        capexNote: typeof v.capexNote === 'string' ? v.capexNote.trim().slice(0, 240) : '',
      };
    }
  }
  return { prefs: { productOverrides, keywordRules, monthlyExpenses }, warnings };
}

function sanitizePosTemplates(raw: unknown): PosTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: PosTemplate[] = [];
  const validFormats = new Set<PosFormatType>(['auto', 'aggregated', 'transaction']);
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Partial<PosTemplate>;
    const name = String(t.name || '').trim().slice(0, 80);
    if (!name) continue;
    const colSrc = (t.columnMap && typeof t.columnMap === 'object' ? t.columnMap : {}) as Partial<PosColumnMap>;
    const columnMap: PosColumnMap = {
      dateCol: String(colSrc.dateCol || '').slice(0, 80),
      counterCol: String(colSrc.counterCol || '').slice(0, 80),
      barcodeCol: String(colSrc.barcodeCol || '').slice(0, 80),
      skuCodeCol: String(colSrc.skuCodeCol || '').slice(0, 80),
      itemNameCol: String(colSrc.itemNameCol || '').slice(0, 80),
      posCategoryCol: String(colSrc.posCategoryCol || '').slice(0, 80),
      qtyCol: String(colSrc.qtyCol || '').slice(0, 80),
      unitPriceCol: String(colSrc.unitPriceCol || '').slice(0, 80),
      discountCol: String(colSrc.discountCol || '').slice(0, 80),
      netSalesCol: String(colSrc.netSalesCol || '').slice(0, 80),
      grossAmountCol: String(colSrc.grossAmountCol || '').slice(0, 80),
      paymentCol: String(colSrc.paymentCol || '').slice(0, 80),
      statusCol: String(colSrc.statusCol || '').slice(0, 80),
      ...(colSrc.priceIsLineTotal === true ? { priceIsLineTotal: true } : {}),
    };
    out.push({
      id: String(t.id || `tpl_${out.length + 1}`).trim().slice(0, 60),
      name,
      format: validFormats.has(t.format as PosFormatType) ? (t.format as PosFormatType) : 'auto',
      defaultCounter: String(t.defaultCounter || 'Counter 1').trim().slice(0, 60) || 'Counter 1',
      columnMap,
      updatedAt: String(t.updatedAt || new Date().toISOString()).slice(0, 40),
    });
  }
  return out;
}

function sanitizeDailySettlements(raw: unknown): DailyZReadSettlement[] {
  if (!Array.isArray(raw)) return [];
  const out: DailyZReadSettlement[] = [];
  for (const item of raw.slice(0, 20_000)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<DailyZReadSettlement>;
    const dateIso = String(s.dateIso || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) continue;
    const rawTxnCount =
      s.txnCount != null && Number.isFinite(Number(s.txnCount))
        ? Math.max(0, Math.round(Number(s.txnCount)))
        : undefined;
    out.push({
      id: String(s.id || `z_${dateIso}_${out.length + 1}`).trim().slice(0, 80),
      dateIso,
      counter: String(s.counter || 'Counter 1').trim().slice(0, 60) || 'Counter 1',
      openingFloat: sanitizeNonNegMoney(s.openingFloat),
      ...(s.reportedGrossSales != null ? { reportedGrossSales: sanitizeNonNegMoney(s.reportedGrossSales) } : {}),
      ...(s.reportedDiscount != null ? { reportedDiscount: sanitizeNonNegMoney(s.reportedDiscount) } : {}),
      ...(s.reportedTax != null ? { reportedTax: sanitizeNonNegMoney(s.reportedTax) } : {}),
      ...(s.reportedNetSales != null ? { reportedNetSales: sanitizeNonNegMoney(s.reportedNetSales) } : {}),
      posCashSales: sanitizeNonNegMoney(s.posCashSales),
      posQrSales: sanitizeNonNegMoney(s.posQrSales),
      posCardSales: sanitizeNonNegMoney(s.posCardSales),
      posOtherSales: sanitizeNonNegMoney(s.posOtherSales),
      cashBankedIn: sanitizeNonNegMoney(s.cashBankedIn),
      ...(rawTxnCount !== undefined ? { txnCount: rawTxnCount } : {}),
      ...(typeof s.sourceFileName === 'string' && s.sourceFileName.trim()
        ? { sourceFileName: s.sourceFileName.trim().slice(0, 160) }
        : {}),
      notes: String(s.notes || '').trim().slice(0, 300),
      recordedBy: String(s.recordedBy || '').trim().slice(0, 120),
      updatedAt: String(s.updatedAt || new Date().toISOString()).slice(0, 40),
    });
  }
  return out;
}

const VALID_PRODUCT_UPDATE_FIELDS = new Set<CatalogProductUpdateField>([
  'skuCode',
  'name',
  'sizeLabel',
  'brand',
  'categoryGroup',
  'subCategory',
  'uom',
  'defaultPack',
  'sellingPrice',
  'costPrice',
  'minStock',
  'barcode',
  'supplierAliases',
  'vendingAliases',
  'active',
  'notes',
]);

function cleanProductStr(raw: unknown, maxLen: number): string {
  if (isNullCellToken(raw)) return '';
  let s = String(raw).trim();
  if (/^'[=+\-@]/.test(s)) s = s.slice(1).trim();
  return s.slice(0, maxLen).trim();
}

function sanitizeAliasArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw.slice(0, 100)) {
    const s = cleanProductStr(item, 160);
    const k = s.toUpperCase();
    if (s && !seen.has(k)) {
      seen.add(k);
      out.push(s);
    }
  }
  return out;
}

function sanitizeCatalogProductInput(raw: CatalogProductInput): CatalogProductInput {
  const cat = normalizeCategorySelection(
    isNullCellToken(raw.categoryGroup) ? 'Other' : raw.categoryGroup,
    isNullCellToken(raw.subCategory) ? 'Uncategorized' : raw.subCategory,
  );
  let defaultPack: number | null = null;
  if (!isNullCellToken(raw.defaultPack)) {
    const p = Math.round(Number(raw.defaultPack));
    if (Number.isFinite(p) && p >= 1 && p <= 1000) defaultPack = p;
  }
  let minStock = 5;
  if (!isNullCellToken(raw.minStock)) {
    const m = Number(raw.minStock);
    if (Number.isFinite(m) && m >= 0 && m <= 100_000) {
      minStock = Math.round(m * 100) / 100;
    }
  }
  const sizeLabel = cleanProductStr(raw.sizeLabel, 60) || 'Standard';
  const validId =
    typeof raw.id === 'number' && Number.isInteger(raw.id) && raw.id > 0
      ? raw.id
      : undefined;
  const providedFields = Array.isArray(raw.providedFields)
    ? raw.providedFields.filter((f) => VALID_PRODUCT_UPDATE_FIELDS.has(f))
    : undefined;

  return {
    ...(validId ? { id: validId } : {}),
    ...(providedFields ? { providedFields } : {}),
    skuCode: cleanProductStr(raw.skuCode, 60),
    name: cleanProductStr(raw.name, 160),
    sizeLabel,
    brand: cleanProductStr(raw.brand, 80),
    categoryGroup: String(cat.group).slice(0, 60) as CatalogProduct['categoryGroup'],
    subCategory: String(cat.subCategory).slice(0, 80) as CatalogProduct['subCategory'],
    uom: normalizeUom(isNullCellToken(raw.uom) ? 'pcs' : raw.uom),
    defaultPack,
    sellingPrice: sanitizeOptionalPrice(raw.sellingPrice),
    costPrice: sanitizeOptionalPrice(raw.costPrice),
    minStock,
    barcode: cleanProductStr(raw.barcode, 80),
    supplierAliases: sanitizeAliasArray(raw.supplierAliases),
    vendingAliases: sanitizeAliasArray(raw.vendingAliases),
    active: raw.active !== false,
    notes: cleanProductStr(raw.notes, 400),
  };
}

function normProdKeyDb(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/\s*&\s*/g, '&')
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mergeAliasLists(a: string[], b: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of [...a, ...b]) {
    const clean = String(s || '').trim().slice(0, 160);
    const k = normProdKeyDb(clean);
    if (clean && k && !seen.has(k) && out.length < 100) {
      seen.add(k);
      out.push(clean);
    }
  }
  return out;
}

// ===== Public Appearance =====
export async function fetchPublicAppearanceFs(): Promise<PublicWorkspaceAppearance | null> {
  try {
    const snap = await getDoc(doc(db, 'settings', 'public_appearance'));
    if (!snap.exists()) return null;
    const raw = (snap.data() as { value?: Partial<PublicWorkspaceAppearance> })?.value;
    if (!raw || typeof raw !== 'object') return null;
    return {
      appName: raw.appName || DEFAULT_CONFIG.appName,
      theme: raw.theme || DEFAULT_CONFIG.theme,
      themeEnabled: raw.themeEnabled !== false,
      accentTheme: raw.accentTheme || DEFAULT_CONFIG.accentTheme,
      envLabel: raw.envLabel || '',
      logoSrc: raw.logoSrc || '',
    };
  } catch {
    return null;
  }
}

async function syncPublicAppearance(
  cfg: AppConfig,
  logoSrc: string,
  actorEmail: string,
  actorUid: string,
): Promise<void> {
  await writeSettingDoc(
    'public_appearance',
    {
      appName: cfg.appName || DEFAULT_CONFIG.appName,
      theme: cfg.theme,
      themeEnabled: cfg.themeEnabled,
      accentTheme: cfg.accentTheme,
      envLabel: cfg.envLabel || '',
      logoSrc: logoSrc || '',
    },
    actorEmail,
    actorUid,
  );
}

// ===== User Sync & Audit =====
async function ensureCurrentUser(): Promise<UserAccount> {
  const fbUser = requireSignedInUser();
  const path = `users/${fbUser.uid}`;
  const ref = doc(db, 'users', fbUser.uid);
  const email = (fbUser.email || '').trim().slice(0, 254);
  const isBootstrap = email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
  const cleanName = (
    (fbUser.displayName || '').trim() ||
    (email ? email.split('@')[0] : 'Workspace User')
  ).slice(0, 120);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const assignedRole: RoleId = isBootstrap ? 'superadmin' : 'guest';
      cachedActorRoleLabel = ROLE_LABELS[assignedRole] || assignedRole;
      await setDoc(ref, {
        uid: fbUser.uid,
        email,
        name: cleanName || 'Workspace User',
        role: assignedRole,
        active: true,
        lastLogin: serverTimestamp(),
        createdAt: serverTimestamp(),
      });
      const nowIso = new Date().toISOString();
      return {
        id: fbUser.uid,
        username: email,
        name: cleanName || 'Workspace User',
        role: assignedRole,
        active: true,
        lastLogin: nowIso,
        createdAt: nowIso,
      };
    }

    const data = snap.data() as {
      uid: string;
      email?: string;
      name?: string;
      role?: RoleId;
      active?: boolean;
      lastLogin?: unknown;
      createdAt?: unknown;
    };
    if (data.active === false) {
      throw new Error('This account has been disabled by an administrator.');
    }

    const currentRole = (data.role || 'guest') as RoleId;
    const effectiveRole: RoleId = isBootstrap ? 'superadmin' : currentRole;
    cachedActorRoleLabel = ROLE_LABELS[effectiveRole] || effectiveRole;
    await updateDoc(ref, {
      email: email || data.email || '',
      name: cleanName || data.name || 'Workspace User',
      role: effectiveRole,
      lastLogin: serverTimestamp(),
    });

    return {
      id: fbUser.uid,
      username: email || data.email || '',
      name: cleanName || data.name || 'Workspace User',
      role: effectiveRole,
      active: true,
      lastLogin: new Date().toISOString(),
      createdAt: toIsoString(data.createdAt),
    };
  } catch (err) {
    if (err instanceof Error && err.message.includes('disabled by an administrator')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function recordCloudAuditFs(
  category: AuditCategory,
  action: string,
  detail: string,
  status: AuditStatus = 'SUCCESS',
  actorOverride?: { uid: string; email: string; roleLabel: string },
): Promise<{ auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const uid = actorOverride?.uid || fbUser.uid;
  const userEmail = (actorOverride?.email || fbUser.email || '').slice(0, 254);
  const role = (actorOverride?.roleLabel || cachedActorRoleLabel || 'User').slice(0, 60);
  const ts = new Date().toISOString();
  const docId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `audit_logs/${docId}`;

  const cleanAction = String(action || 'Event').slice(0, 160);
  const cleanDetail = String(detail || '').slice(0, 400);

  try {
    await setDoc(doc(db, 'audit_logs', docId), {
      workspaceId: WORKSPACE_ID,
      userUid: uid,
      user: userEmail,
      role,
      category,
      action: cleanAction,
      status,
      detail: cleanDetail,
      ts,
      createdAt: serverTimestamp(),
    });
    return {
      auditEntry: {
        id: docId,
        ts,
        user: userEmail,
        role,
        category,
        action: cleanAction,
        status,
        detail: cleanDetail,
      },
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

async function listAuditEntriesFs(limitCount = 500): Promise<AuditEntry[]> {
  requireSignedInUser();
  const path = 'audit_logs';
  const maxItems = Math.max(10, Math.min(2000, limitCount));
  try {
    const q = query(
      collection(db, 'audit_logs'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(2000),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const r = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          ts: toIsoString(r.createdAt, typeof r.ts === 'string' ? r.ts : new Date().toISOString()),
          user: String(r.user || ''),
          role: String(r.role || ''),
          category: (r.category || 'DATA') as AuditCategory,
          action: String(r.action || ''),
          status: (r.status || 'SUCCESS') as AuditStatus,
          detail: String(r.detail || ''),
        };
      })
      .sort((a, b) => b.ts.localeCompare(a.ts))
      .slice(0, maxItems);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function clearCloudAuditFs(): Promise<{ auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const path = 'audit_logs';
  try {
    const q = query(
      collection(db, 'audit_logs'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(1000),
    );
    const snap = await getDocs(q);
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    const { auditEntry } = await recordCloudAuditFs(
      'SECURITY',
      'Audit log cleared',
      `Cleared by ${fbUser.email || fbUser.uid}`,
      'WARNING',
      { uid: fbUser.uid, email: fbUser.email || '', roleLabel: 'Super Admin' },
    );
    return { auditEntry };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

async function listUsersFs(): Promise<UserAccount[]> {
  requireSignedInUser();
  const path = 'users';
  try {
    const q = query(collection(db, 'users'), limit(500));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const u = d.data() as Record<string, unknown>;
        return {
          id: String(u.uid || d.id),
          username: String(u.email || ''),
          name: String(u.name || ''),
          role: (u.role || 'guest') as RoleId,
          active: u.active !== false,
          lastLogin: u.lastLogin ? toIsoString(u.lastLogin) : null,
          createdAt: toIsoString(u.createdAt),
        };
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

// ===== Domain Loaders =====
async function listReceiptsFs(): Promise<Array<Omit<ReceiptRecord, 'blobs' | 'full'>>> {
  requireSignedInUser();
  const path = 'receipts';
  try {
    const q = query(
      collection(db, 'receipts'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(2000),
    );
    const snap = await getDocs(q);
    receiptMetaCache.clear();
    const list = snap.docs.map((d) => {
      const r = d.data() as Record<string, unknown>;
      receiptMetaCache.set(d.id, {
        createdAt: r.createdAt,
        createdByUid: String(r.createdByUid || ''),
      });
      return {
        id: Number(r.clientId || 0),
        name: String(r.name || ''),
        sig: String(r.sig || ''),
        status: (r.status || 'done') as ReceiptRecord['status'],
        error: String(r.error || ''),
        thumb: String(r.thumb || ''),
        d: r.d as ReceiptRecord['d'],
        items: Array.isArray(r.items) ? (r.items as ReceiptRecord['items']) : [],
      };
    });
    return list.sort((a, b) => a.id - b.id);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

function hydrateStatementRow(r: Record<string, unknown>): BankStatementResult {
  const meta = (r.meta || {}) as BankStatementResult['meta'];
  const rawTxns = Array.isArray(r.txns) ? (r.txns as Array<Record<string, unknown>>) : [];
  const txns = rawTxns.map((t) => ({
    ...t,
    date: new Date(String(t.date)),
  })) as BankStatementResult['txns'];
  return {
    sig: String(r.sig || ''),
    bank: String(r.bank || ''),
    name: String(r.name || ''),
    created: r.createdIso ? new Date(String(r.createdIso)) : null,
    createdSource: String(r.createdSource || ''),
    meta: {
      ...meta,
      printedDate: meta?.printedDate ? new Date(String(meta.printedDate)) : null,
    },
    txns,
    validation: (r.validation || {}) as BankStatementResult['validation'],
    carry: (r.carry as BankStatementResult['carry']) || null,
  };
}

async function listStatementsFs(): Promise<BankStatementResult[]> {
  requireSignedInUser();
  const path = 'statements';
  try {
    const q = query(
      collection(db, 'statements'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(500),
    );
    const snap = await getDocs(q);
    statementMetaCache.clear();
    return snap.docs.map((d) => {
      const r = d.data() as Record<string, unknown>;
      statementMetaCache.set(d.id, {
        createdAt: r.createdAt,
        createdByUid: String(r.createdByUid || ''),
      });
      return hydrateStatementRow(r);
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

async function getVendingWorkspaceFs(): Promise<VendingWorkspaceData> {
  requireSignedInUser();
  const metaPath = 'vending_meta/default';
  try {
    const metaSnap = await getDoc(doc(db, 'vending_meta', 'default'));
    if (!metaSnap.exists()) {
      return {
        sales: [],
        filePurchases: [],
        mappings: {},
        stockEdits: {},
        posImportBatches: [],
      };
    }
    const meta = metaSnap.data() as Record<string, unknown>;
    const chunkQuery = query(
      collection(db, 'vending_sales_chunks'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(500),
    );
    const chunkSnap = await getDocs(chunkQuery);
    const orderedChunks = chunkSnap.docs
      .map((d) => d.data() as { chunkIndex?: number; rows?: VendingWorkspaceData['sales'] })
      .sort((a, b) => Number(a.chunkIndex || 0) - Number(b.chunkIndex || 0));
    const sales = orderedChunks.flatMap((c) => (Array.isArray(c.rows) ? c.rows : []));

    return {
      sales,
      filePurchases: Array.isArray(meta.filePurchases)
        ? (meta.filePurchases as VendingWorkspaceData['filePurchases'])
        : [],
      mappings:
        meta.mappings && typeof meta.mappings === 'object' && !Array.isArray(meta.mappings)
          ? (meta.mappings as VendingWorkspaceData['mappings'])
          : {},
      stockEdits:
        meta.stockEdits && typeof meta.stockEdits === 'object' && !Array.isArray(meta.stockEdits)
          ? (meta.stockEdits as VendingWorkspaceData['stockEdits'])
          : {},
      posImportBatches: Array.isArray(meta.posImportBatches)
        ? (meta.posImportBatches as PosImportBatch[])
        : [],
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, metaPath);
  }
}

async function listProductsFs(): Promise<CatalogProduct[]> {
  requireSignedInUser();
  const path = 'products';
  try {
    const q = query(
      collection(db, 'products'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(5000),
    );
    const snap = await getDocs(q);
    productMetaCache.clear();
    const list = snap.docs.map((d) => {
      const r = d.data() as Record<string, unknown>;
      const numId = Number(r.numericId || 0);
      productMetaCache.set(numId, { docId: d.id, createdAt: r.createdAt });
      const cat = normalizeCategorySelection(
        typeof r.categoryGroup === 'string' ? r.categoryGroup : undefined,
        typeof r.subCategory === 'string' ? r.subCategory : undefined,
      );
      return {
        id: numId,
        skuCode: String(r.skuCode || ''),
        name: String(r.name || ''),
        sizeLabel: String(r.sizeLabel || 'Standard'),
        brand: String(r.brand || ''),
        categoryGroup: cat.group,
        subCategory: cat.subCategory,
        uom: normalizeUom(typeof r.uom === 'string' ? r.uom : undefined),
        defaultPack: typeof r.defaultPack === 'number' ? r.defaultPack : null,
        sellingPrice: typeof r.sellingPrice === 'number' ? r.sellingPrice : null,
        costPrice: typeof r.costPrice === 'number' ? r.costPrice : null,
        minStock: typeof r.minStock === 'number' && Number.isFinite(r.minStock) ? r.minStock : 5,
        barcode: String(r.barcode || ''),
        supplierAliases: Array.isArray(r.supplierAliases)
          ? (r.supplierAliases as string[]).map((s) => String(s || '').trim()).filter(Boolean)
          : [],
        vendingAliases: Array.isArray(r.vendingAliases)
          ? (r.vendingAliases as string[]).map((s) => String(s || '').trim()).filter(Boolean)
          : [],
        active: r.active !== false,
        notes: String(r.notes || ''),
        createdAt: toIsoString(r.createdAt),
        updatedAt: toIsoString(r.updatedAt),
      } satisfies CatalogProduct;
    });
    return list.sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.sizeLabel.localeCompare(b.sizeLabel) ||
        a.id - b.id,
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

async function listArchivesFs(): Promise<WorkspaceArchiveRecord[]> {
  requireSignedInUser();
  const path = 'archives';
  try {
    const q = query(
      collection(db, 'archives'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(500),
    );
    const snap = await getDocs(q);
    archiveDocIdCache.clear();
    const list = snap.docs.map((d) => {
      const row = d.data() as Record<string, unknown>;
      const numId = Number(row.numericId || 0);
      archiveDocIdCache.set(numId, d.id);
      const rawSt = Array.isArray(row.statements) ? (row.statements as Array<Record<string, unknown>>) : [];
      return {
        id: numId,
        label: String(row.label || ''),
        periodStart: String(row.periodStart || ''),
        periodEnd: String(row.periodEnd || ''),
        receiptsCount: Number(row.receiptsCount || 0),
        statementsCount: Number(row.statementsCount || 0),
        salesCount: Number(row.salesCount || 0),
        receipts: Array.isArray(row.receipts)
          ? (row.receipts as Array<Omit<ReceiptRecord, 'blobs' | 'full'>>)
          : [],
        statements: rawSt.map(hydrateStatementRow),
        vending:
          row.vending && typeof row.vending === 'object' && !Array.isArray(row.vending)
            ? (row.vending as VendingWorkspaceData)
            : { sales: [], filePurchases: [], mappings: {}, stockEdits: {} },
        archivedByEmail: String(row.archivedByEmail || ''),
        archivedAt: toIsoString(row.archivedAt),
      } satisfies WorkspaceArchiveRecord;
    });
    return list.sort((a, b) => b.id - a.id);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

// ===== Bootstrap & Versions =====
export async function fetchWorkspaceBootstrapFs(): Promise<WorkspaceBootstrap> {
  const me = await ensureCurrentUser();
  const [
    rawCfg,
    rawRbac,
    rawRaci,
    rawLogo,
    rawReportPrefs,
    rawPosTemplates,
    rawSettlements,
    rawLegacyDismissed,
    rawVersions,
  ] = await Promise.all([
    getSettingValue<AppConfig>('app_config'),
    getSettingValue<RbacMatrix>('rbac_matrix'),
    getSettingValue<RaciMatrix>('raci_matrix'),
    getSettingValue<{ dataUrl?: string }>('workspace_logo'),
    getSettingValue<ReportVendingPrefs>('report_vending_prefs'),
    getSettingValue<{ items?: PosTemplate[] }>('pos_templates'),
    getSettingValue<{ items?: DailyZReadSettlement[] }>('daily_settlements'),
    getSettingValue<{ items?: string[] }>('legacy_import_dismissed'),
    getSettingValue<WorkspaceVersions>('workspace_versions'),
  ]);

  const config = mergeConfig(rawCfg);
  const rbac = mergeRbac(rawRbac);
  const raci = mergeRaci(rawRaci);
  const logoSrc = typeof rawLogo?.dataUrl === 'string' ? rawLogo.dataUrl : '';
  const reportPrefs = sanitizeReportPrefs(rawReportPrefs).prefs;
  const posTemplates = sanitizePosTemplates(rawPosTemplates?.items);
  const dailySettlements = sanitizeDailySettlements(rawSettlements?.items);
  const dismissedLegacyKeys = Array.isArray(rawLegacyDismissed?.items)
    ? rawLegacyDismissed.items.map((k) => String(k || '').trim()).filter(Boolean)
    : [];
  const versions = normalizeVersions(rawVersions);

  const perms = rbac[me.role] || DEFAULT_RBAC.guest;
  const canLoadCatalog = Boolean(
    perms['tab.pos'] ||
      perms['tab.posSales'] ||
      perms['tab.products'] ||
      perms['tab.receipts'] ||
      perms['tab.vending'] ||
      perms['tab.stock'] ||
      perms['tab.reports'],
  );

  const [allUsers, audit, receipts, statements, vending, archives, products] = await Promise.all([
    perms['act.manageUsers'] && (me.role === 'superadmin' || me.role === 'admin')
      ? listUsersFs()
      : Promise.resolve([]),
    perms['act.viewAudit'] && me.role !== 'guest' && me.role !== 'staff'
      ? listAuditEntriesFs(config.auditCap || 500)
      : Promise.resolve([]),
    perms['tab.pos'] || perms['tab.posSales'] || perms['tab.receipts'] || perms['tab.vending'] || perms['tab.stock'] || perms['tab.match'] || perms['tab.reports']
      ? listReceiptsFs()
      : Promise.resolve([]),
    perms['tab.statements'] || perms['tab.match'] || perms['tab.reports']
      ? listStatementsFs()
      : Promise.resolve([]),
    perms['tab.pos'] || perms['tab.posSales'] || perms['tab.vending'] || perms['tab.stock'] || perms['tab.reports'] || perms['tab.match']
      ? getVendingWorkspaceFs()
      : Promise.resolve({
          sales: [],
          filePurchases: [],
          mappings: {},
          stockEdits: {},
          posImportBatches: [],
        }),
    perms['tab.pos'] || perms['tab.posSales'] || perms['tab.reports'] || perms['tab.receipts'] || perms['tab.statements'] || perms['tab.vending'] || perms['tab.stock'] || perms['tab.products']
      ? listArchivesFs()
      : Promise.resolve([]),
    canLoadCatalog ? listProductsFs() : Promise.resolve([]),
  ]);

  // Seed public appearance on first admin sign-in if missing
  if (me.role === 'superadmin' || me.role === 'admin') {
    getDoc(doc(db, 'settings', 'public_appearance'))
      .then((snap) => {
        if (!snap.exists()) {
          void syncPublicAppearance(config, logoSrc, me.username, me.id);
        }
      })
      .catch(() => {});
  }

  // Record sign-in audit entry asynchronously
  void recordCloudAuditFs(
    'AUTH',
    me.role === 'guest' ? 'Guest signed in (pending approval)' : 'User signed in',
    `Signed in as ${me.username} (${ROLE_LABELS[me.role] || me.role})`,
    'SUCCESS',
    { uid: me.id, email: me.username, roleLabel: ROLE_LABELS[me.role] || me.role },
  ).catch(() => {});

  return {
    me,
    config,
    rbac,
    raci,
    logoSrc,
    reportPrefs,
    dismissedLegacyKeys,
    posTemplates: perms['tab.vending'] ? posTemplates : [],
    dailySettlements:
      perms['tab.pos'] || perms['tab.vending'] || perms['tab.match'] || perms['tab.reports'] ? dailySettlements : [],
    users: allUsers,
    audit,
    receipts,
    statements,
    vending,
    archives,
    products,
    versions,
    connectionGuide: null,
  };
}

export async function fetchWorkspaceVersionsFs(): Promise<WorkspaceVersions> {
  requireSignedInUser();
  const val = await getSettingValue<WorkspaceVersions>('workspace_versions');
  return normalizeVersions(val);
}

export async function fetchWorkspaceSliceFs<T>(
  domain: Exclude<VersionDomain, 'products'>,
): Promise<{ data: T; version: string }> {
  requireSignedInUser();
  const versions = await fetchWorkspaceVersionsFs();
  const version = versions[domain] || 'v0';
  if (domain === 'receipts') {
    return { data: (await listReceiptsFs()) as unknown as T, version };
  }
  if (domain === 'statements') {
    return { data: (await listStatementsFs()) as unknown as T, version };
  }
  if (domain === 'vending') {
    return { data: (await getVendingWorkspaceFs()) as unknown as T, version };
  }
  if (domain === 'settlements') {
    const raw = await getSettingValue<{ items?: DailyZReadSettlement[] }>('daily_settlements');
    return { data: sanitizeDailySettlements(raw?.items) as unknown as T, version };
  }
  if (domain === 'posTemplates') {
    const raw = await getSettingValue<{ items?: PosTemplate[] }>('pos_templates');
    return { data: sanitizePosTemplates(raw?.items) as unknown as T, version };
  }
  if (domain === 'reportPrefs') {
    const raw = await getSettingValue<ReportVendingPrefs>('report_vending_prefs');
    return { data: sanitizeReportPrefs(raw).prefs as unknown as T, version };
  }
  const rawCfg = await getSettingValue<AppConfig>('app_config');
  return { data: mergeConfig(rawCfg) as unknown as T, version };
}

// ===== Settings, Config, RBAC, Users =====
export async function saveCloudConfigFs(
  config: AppConfig,
  detail: string,
  expectedVersion?: string,
): Promise<{ config: AppConfig; auditEntry: AuditEntry; version: string }> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';
  const nextConfig = mergeConfig(config);

  const { version } = await writeSettingVersioned(
    'app_config',
    nextConfig as unknown as Record<string, unknown>,
    actorEmail,
    fbUser.uid,
    'config',
    expectedVersion,
    async () => mergeConfig(await getSettingValue<AppConfig>('app_config')),
  );

  const rawLogo = await getSettingValue<{ dataUrl?: string }>('workspace_logo').catch(() => null);
  await syncPublicAppearance(
    nextConfig,
    typeof rawLogo?.dataUrl === 'string' ? rawLogo.dataUrl : '',
    actorEmail,
    fbUser.uid,
  );

  const { auditEntry } = await recordCloudAuditFs(
    'CONFIG',
    'Configuration updated',
    detail || 'Configuration updated',
    'SUCCESS',
  );
  return { config: nextConfig, auditEntry, version };
}

export async function saveCloudReportPrefsFs(
  reportPrefs: ReportVendingPrefs,
  detail: string,
  expectedVersion?: string,
): Promise<{
  reportPrefs: ReportVendingPrefs;
  auditEntry: AuditEntry;
  version: string;
  warnings?: string[];
}> {
  const fbUser = requireSignedInUser();
  const { prefs: sanitized, warnings } = sanitizeReportPrefs(reportPrefs);

  const { version } = await writeSettingVersioned(
    'report_vending_prefs',
    sanitized as unknown as Record<string, unknown>,
    fbUser.email || '',
    fbUser.uid,
    'reportPrefs',
    expectedVersion,
    async () => sanitizeReportPrefs(await getSettingValue<ReportVendingPrefs>('report_vending_prefs')).prefs,
  );

  const { auditEntry } = await recordCloudAuditFs(
    'CONFIG',
    'Report preferences updated',
    detail || 'Updated report product category rules or monthly operating expenses',
    'SUCCESS',
  );
  return {
    reportPrefs: sanitized,
    auditEntry,
    version,
    ...(warnings.length ? { warnings } : {}),
  };
}

export async function saveCloudLogoFs(
  dataUrl: string,
): Promise<{ logoSrc: string; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const cleanUrl = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (cleanUrl && (!cleanUrl.startsWith('data:image/') || cleanUrl.length > 2_500_000)) {
    throw new Error('Invalid image data URL');
  }
  await writeSettingDoc('workspace_logo', { dataUrl: cleanUrl }, fbUser.email || '', fbUser.uid);
  const cfg = mergeConfig(await getSettingValue<AppConfig>('app_config').catch(() => null));
  await syncPublicAppearance(cfg, cleanUrl, fbUser.email || '', fbUser.uid);

  const { auditEntry } = await recordCloudAuditFs(
    'CONFIG',
    cleanUrl ? 'Workspace logo updated' : 'Workspace logo removed',
    cleanUrl ? 'Logo updated in Admin & Settings' : 'Logo cleared in Admin & Settings',
    'SUCCESS',
  );
  return { logoSrc: cleanUrl, auditEntry };
}

export async function saveCloudRbacFs(
  rbac: RbacMatrix,
  detail: string,
): Promise<{ rbac: RbacMatrix; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const clean = mergeRbac(rbac);
  await writeSettingDoc(
    'rbac_matrix',
    clean as unknown as Record<string, unknown>,
    fbUser.email || '',
    fbUser.uid,
  );
  const { auditEntry } = await recordCloudAuditFs(
    'RBAC',
    'Role permission changed',
    detail || 'Role permission changed',
    'SUCCESS',
  );
  return { rbac: clean, auditEntry };
}

export async function saveCloudRaciFs(
  raci: RaciMatrix,
  rbac?: RbacMatrix,
  detail?: string,
): Promise<{ raci: RaciMatrix; rbac?: RbacMatrix; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const cleanRaci = mergeRaci(raci);
  await writeSettingDoc(
    'raci_matrix',
    cleanRaci as unknown as Record<string, unknown>,
    fbUser.email || '',
    fbUser.uid,
  );
  let savedRbac: RbacMatrix | undefined;
  if (rbac && typeof rbac === 'object') {
    savedRbac = mergeRbac(rbac);
    await writeSettingDoc(
      'rbac_matrix',
      savedRbac as unknown as Record<string, unknown>,
      fbUser.email || '',
      fbUser.uid,
    );
  }
  const { auditEntry } = await recordCloudAuditFs(
    'RBAC',
    savedRbac ? 'RACI synced to menu & permissions' : 'RACI matrix updated',
    detail || 'RACI responsibility matrix updated',
    'SUCCESS',
  );
  return { raci: cleanRaci, rbac: savedRbac, auditEntry };
}

export async function updateCloudUserFs(
  uid: string,
  patch: { role?: RoleId; active?: boolean; action: string; detail: string; status?: AuditStatus },
): Promise<{ user: UserAccount; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  if (uid === fbUser.uid) {
    throw new Error('You cannot modify your own role or active state.');
  }
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('User not found');
    const cur = snap.data() as Record<string, unknown>;
    const updatePayload: Record<string, unknown> = {};
    if (patch.role) updatePayload.role = patch.role;
    if (typeof patch.active === 'boolean') updatePayload.active = patch.active;
    if (Object.keys(updatePayload).length > 0) {
      await updateDoc(ref, updatePayload);
    }
    const { auditEntry } = await recordCloudAuditFs(
      'SECURITY',
      patch.action || 'User updated',
      patch.detail || `${String(cur.email || uid)} updated`,
      patch.status || 'SUCCESS',
    );
    return {
      user: {
        id: uid,
        username: String(cur.email || ''),
        name: String(cur.name || ''),
        role: (patch.role || cur.role || 'guest') as RoleId,
        active: typeof patch.active === 'boolean' ? patch.active : cur.active !== false,
        lastLogin: cur.lastLogin ? toIsoString(cur.lastLogin) : null,
        createdAt: toIsoString(cur.createdAt),
      },
      auditEntry,
    };
  } catch (err) {
    if (err instanceof Error && err.message === 'User not found') throw err;
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCloudUserFs(
  uid: string,
  email: string,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  if (uid === fbUser.uid) {
    throw new Error('You cannot delete your own account.');
  }
  const path = `users/${uid}`;
  try {
    await deleteDoc(doc(db, 'users', uid));
    const { auditEntry } = await recordCloudAuditFs(
      'SECURITY',
      'User deleted',
      `Removed user ${email || uid}`,
      'WARNING',
    );
    return { ok: true, auditEntry };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ===== Receipts, Statements, Vending =====
export async function syncReceiptsToCloudFs(
  receipts: ReceiptRecord[],
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';

  let version: string;
  try {
    const bumped = await bumpWorkspaceVersions(['receipts'], actorEmail, fbUser.uid, {
      domain: 'receipts',
      version: expectedVersion,
    });
    version = bumped.version;
  } catch (err: unknown) {
    const maybeConflict = err as {
      isConflict?: boolean;
      currentVersion?: string;
      updatedBy?: string;
    };
    if (maybeConflict?.isConflict) {
      const serverData = await listReceiptsFs();
      throw new CloudConflictError({
        message: 'Another team member saved newer changes before you. Review and merge before saving.',
        domain: 'receipts',
        currentVersion: maybeConflict.currentVersion || 'v0',
        updatedBy: maybeConflict.updatedBy || '',
        serverData,
      });
    }
    throw err;
  }

  const targetIds = new Set<string>();
  const path = 'receipts';
  try {
    // Diff against known receipt docs in Firestore
    const snap = await getDocs(
      query(collection(db, 'receipts'), where('workspaceId', '==', WORKSPACE_ID), limit(2000)),
    );
    const existingIds = new Set(snap.docs.map((d) => d.id));
    snap.docs.forEach((d) => {
      const data = d.data() as { createdAt?: unknown; createdByUid?: string };
      receiptMetaCache.set(d.id, {
        createdAt: data.createdAt,
        createdByUid: String(data.createdByUid || fbUser.uid),
      });
    });

    const ops: Array<{ type: 'create' | 'update' | 'delete'; docId: string; payload?: Record<string, unknown> }> = [];
    for (const r of receipts) {
      const docId = receiptDocId(r.id);
      targetIds.add(docId);
      const cleanThumb =
        typeof r.thumb === 'string' && r.thumb.length <= 290_000 ? r.thumb : '';
      const baseFields = {
        clientId: Math.trunc(Number(r.id) || 0),
        sig: String(r.sig || `manual_${r.id}`).slice(0, 200),
        name: String(r.name || '').slice(0, 200),
        status: String(r.status || 'done'),
        error: String(r.error || '').slice(0, 500),
        thumb: cleanThumb,
        d: stripUndefined(r.d) as unknown as Record<string, unknown>,
        items: stripUndefined((Array.isArray(r.items) ? r.items : []).slice(0, 2000)) as unknown as Record<string, unknown>[],
        updatedAt: serverTimestamp(),
      };
      if (existingIds.has(docId)) {
        ops.push({ type: 'update', docId, payload: baseFields });
      } else {
        ops.push({
          type: 'create',
          docId,
          payload: {
            workspaceId: WORKSPACE_ID,
            ...baseFields,
            createdByUid: fbUser.uid,
            createdAt: serverTimestamp(),
          },
        });
      }
    }

    for (const oldId of existingIds) {
      if (!targetIds.has(oldId)) {
        ops.push({ type: 'delete', docId: oldId });
      }
    }

    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + 400)) {
        const ref = doc(db, 'receipts', op.docId);
        if (op.type === 'create') batch.set(ref, op.payload!);
        else if (op.type === 'update') batch.update(ref, op.payload!);
        else batch.delete(ref);
      }
      await batch.commit();
    }

    return { ok: true, count: receipts.length, version };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncStatementsToCloudFs(
  statements: BankStatementResult[],
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';

  let version: string;
  try {
    const bumped = await bumpWorkspaceVersions(['statements'], actorEmail, fbUser.uid, {
      domain: 'statements',
      version: expectedVersion,
    });
    version = bumped.version;
  } catch (err: unknown) {
    const maybeConflict = err as {
      isConflict?: boolean;
      currentVersion?: string;
      updatedBy?: string;
    };
    if (maybeConflict?.isConflict) {
      const serverData = await listStatementsFs();
      throw new CloudConflictError({
        message: 'Another team member saved newer changes before you. Review and merge before saving.',
        domain: 'statements',
        currentVersion: maybeConflict.currentVersion || 'v0',
        updatedBy: maybeConflict.updatedBy || '',
        serverData,
      });
    }
    throw err;
  }

  const path = 'statements';
  try {
    const snap = await getDocs(
      query(collection(db, 'statements'), where('workspaceId', '==', WORKSPACE_ID), limit(500)),
    );
    const existingIds = new Set(snap.docs.map((d) => d.id));
    const targetIds = new Set<string>();

    const ops: Array<{ type: 'create' | 'update' | 'delete'; docId: string; payload?: Record<string, unknown> }> = [];
    for (const r of statements) {
      const sig = String(r.sig || r.name || 'stmt').slice(0, 200);
      const docId = statementDocId(sig);
      targetIds.add(docId);
      const baseFields = {
        sig,
        bank: String(r.bank || '').slice(0, 120),
        name: String(r.name || '').slice(0, 200),
        createdIso: r.created ? new Date(r.created).toISOString().slice(0, 40) : null,
        createdSource: String(r.createdSource || '').slice(0, 80),
        meta: stripUndefined(r.meta) as unknown as Record<string, unknown>,
        txns: stripUndefined((Array.isArray(r.txns) ? r.txns : []).slice(0, 5000)) as unknown as Record<string, unknown>[],
        validation: stripUndefined(r.validation) as unknown as Record<string, unknown>,
        carry: r.carry ? (stripUndefined(r.carry) as unknown as Record<string, unknown>) : null,
      };
      if (existingIds.has(docId)) {
        ops.push({ type: 'update', docId, payload: baseFields });
      } else {
        ops.push({
          type: 'create',
          docId,
          payload: {
            workspaceId: WORKSPACE_ID,
            ...baseFields,
            createdByUid: fbUser.uid,
            createdAt: serverTimestamp(),
          },
        });
      }
    }

    for (const oldId of existingIds) {
      if (!targetIds.has(oldId)) {
        ops.push({ type: 'delete', docId: oldId });
      }
    }

    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + 400)) {
        const ref = doc(db, 'statements', op.docId);
        if (op.type === 'create') batch.set(ref, op.payload!);
        else if (op.type === 'update') batch.update(ref, op.payload!);
        else batch.delete(ref);
      }
      await batch.commit();
    }

    return { ok: true, count: statements.length, version };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

async function writeVendingToFirestore(vending: VendingWorkspaceData, actorUid: string): Promise<void> {
  const sales = Array.isArray(vending.sales) ? vending.sales : [];
  const chunks: VendingWorkspaceData['sales'][] = [];
  for (let i = 0; i < sales.length; i += VENDING_CHUNK_SIZE) {
    chunks.push(sales.slice(i, i + VENDING_CHUNK_SIZE));
  }

  const existingChunkSnap = await getDocs(
    query(
      collection(db, 'vending_sales_chunks'),
      where('workspaceId', '==', WORKSPACE_ID),
      limit(500),
    ),
  );
  const existingChunkIds = new Set(existingChunkSnap.docs.map((d) => d.id));
  const targetChunkIds = new Set<string>();

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunkId = `chunk_${idx}`;
    targetChunkIds.add(chunkId);
    const ref = doc(db, 'vending_sales_chunks', chunkId);
    const rows = stripUndefined(chunks[idx]) as unknown as Record<string, unknown>[];
    if (existingChunkIds.has(chunkId)) {
      await updateDoc(ref, {
        rows,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        workspaceId: WORKSPACE_ID,
        chunkIndex: idx,
        rows,
        updatedByUid: actorUid,
        updatedAt: serverTimestamp(),
      });
    }
  }

  for (const oldChunkId of existingChunkIds) {
    if (!targetChunkIds.has(oldChunkId)) {
      await deleteDoc(doc(db, 'vending_sales_chunks', oldChunkId));
    }
  }

  const metaRef = doc(db, 'vending_meta', 'default');
  const metaSnap = await getDoc(metaRef);
  const metaFields = {
    filePurchases: stripUndefined(
      (Array.isArray(vending.filePurchases) ? vending.filePurchases : []).slice(0, 5000),
    ),
    mappings: stripUndefined(
      vending.mappings && typeof vending.mappings === 'object' && !Array.isArray(vending.mappings)
        ? vending.mappings
        : {},
    ),
    stockEdits: stripUndefined(
      vending.stockEdits && typeof vending.stockEdits === 'object' && !Array.isArray(vending.stockEdits)
        ? vending.stockEdits
        : {},
    ),
    posImportBatches: stripUndefined(
      (Array.isArray(vending.posImportBatches) ? vending.posImportBatches : []).slice(0, 5000),
    ),
    salesChunkCount: chunks.length,
    updatedByUid: actorUid,
    updatedAt: serverTimestamp(),
  };

  if (metaSnap.exists()) {
    await updateDoc(metaRef, metaFields);
  } else {
    await setDoc(metaRef, {
      workspaceId: WORKSPACE_ID,
      ...metaFields,
    });
  }
}

export async function syncVendingToCloudFs(
  vending: VendingWorkspaceData,
  expectedVersion?: string,
): Promise<{ ok: boolean; count: number; version: string }> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';

  let version: string;
  try {
    const bumped = await bumpWorkspaceVersions(['vending'], actorEmail, fbUser.uid, {
      domain: 'vending',
      version: expectedVersion,
    });
    version = bumped.version;
  } catch (err: unknown) {
    const maybeConflict = err as {
      isConflict?: boolean;
      currentVersion?: string;
      updatedBy?: string;
    };
    if (maybeConflict?.isConflict) {
      const serverData = await getVendingWorkspaceFs();
      throw new CloudConflictError({
        message: 'Another team member saved newer changes before you. Review and merge before saving.',
        domain: 'vending',
        currentVersion: maybeConflict.currentVersion || 'v0',
        updatedBy: maybeConflict.updatedBy || '',
        serverData,
      });
    }
    throw err;
  }

  try {
    await writeVendingToFirestore(vending, fbUser.uid);
    return { ok: true, count: (vending.sales || []).length, version };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'vending_meta/default');
  }
}

export async function saveCloudPosTemplatesFs(
  posTemplates: PosTemplate[],
  detail?: string,
  expectedVersion?: string,
): Promise<{ posTemplates: PosTemplate[]; auditEntry: AuditEntry; version: string }> {
  const fbUser = requireSignedInUser();
  const clean = sanitizePosTemplates(posTemplates);
  const { version } = await writeSettingVersioned(
    'pos_templates',
    { items: clean },
    fbUser.email || '',
    fbUser.uid,
    'posTemplates',
    expectedVersion,
    async () => {
      const raw = await getSettingValue<{ items?: PosTemplate[] }>('pos_templates');
      return sanitizePosTemplates(raw?.items);
    },
  );
  const { auditEntry } = await recordCloudAuditFs(
    'CONFIG',
    'POS import templates updated',
    detail || `Saved ${clean.length} POS import template(s)`,
    'SUCCESS',
  );
  return { posTemplates: clean, auditEntry, version };
}

export async function saveCloudSettlementsFs(
  dailySettlements: DailyZReadSettlement[],
  detail?: string,
  expectedVersion?: string,
): Promise<{ dailySettlements: DailyZReadSettlement[]; auditEntry: AuditEntry; version: string }> {
  const fbUser = requireSignedInUser();
  const clean = sanitizeDailySettlements(dailySettlements);
  const { version } = await writeSettingVersioned(
    'daily_settlements',
    { items: clean },
    fbUser.email || '',
    fbUser.uid,
    'settlements',
    expectedVersion,
    async () => {
      const raw = await getSettingValue<{ items?: DailyZReadSettlement[] }>('daily_settlements');
      return sanitizeDailySettlements(raw?.items);
    },
  );
  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    'Daily POS Z-Read settlements updated',
    detail || `Updated daily POS Z-Read cash settlements (${clean.length} record(s))`,
    'SUCCESS',
  );
  return { dailySettlements: clean, auditEntry, version };
}

// ===== Archives, Reset & Clear Month =====
function collectDateBounds(
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
  statements: BankStatementResult[],
  vending: VendingWorkspaceData,
): { periodStart: string; periodEnd: string } {
  const dates: string[] = [];
  receipts.forEach((r) => {
    if (r.d?.date && /^\d{4}-\d{2}-\d{2}$/.test(r.d.date)) dates.push(r.d.date);
  });
  statements.forEach((s) => {
    (s.txns || []).forEach((t) => {
      const dt = new Date(t.date);
      if (!Number.isNaN(dt.getTime())) dates.push(dt.toISOString().slice(0, 10));
    });
  });
  (vending.sales || []).forEach((s) => {
    if (s.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(s.dateIso)) dates.push(s.dateIso);
  });
  dates.sort();
  return {
    periodStart: dates[0] || '',
    periodEnd: dates[dates.length - 1] || '',
  };
}

export async function archiveWorkspaceInCloudFs(
  label: string,
  resetActive: boolean,
  carryForwardStock = true,
): Promise<{
  archive: WorkspaceArchiveRecord;
  resetActive: boolean;
  carryForwardStock: boolean;
  nextVending: VendingWorkspaceData;
  carriedSkuCount: number;
  carriedTotalUnits: number;
  versions?: WorkspaceVersions;
  auditEntry: AuditEntry;
}> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';

  const [receipts, statements, vending, catalogProducts, existingArchives] = await Promise.all([
    listReceiptsFs(),
    listStatementsFs(),
    getVendingWorkspaceFs(),
    listProductsFs(),
    listArchivesFs(),
  ]);

  const totalItems =
    receipts.length +
    statements.length +
    vending.sales.length +
    Object.keys(vending.stockEdits || {}).length;
  if (totalItems === 0) {
    throw new Error('Workspace is already empty — nothing to archive.');
  }

  const { periodStart, periodEnd } = collectDateBounds(receipts, statements, vending);
  const defaultLabel =
    periodStart && periodEnd
      ? periodStart === periodEnd
        ? `Batch ${periodStart}`
        : `Batch ${periodStart} to ${periodEnd}`
      : `Batch ${new Date().toISOString().slice(0, 10)}`;
  const cleanLabel = (label || '').trim().slice(0, 120) || defaultLabel;

  const carried = resetActive
    ? carryForwardStock
      ? buildCarryForwardVendingState({
          receipts,
          filePurchases: vending.filePurchases,
          sales: vending.sales,
          mappings: vending.mappings,
          stockEdits: vending.stockEdits,
          products: catalogProducts,
        })
      : {
          vending: {
            sales: [],
            filePurchases: [],
            mappings: {},
            stockEdits: {},
            posImportBatches: [],
          },
          carriedSkuCount: 0,
          carriedTotalUnits: 0,
        }
    : { vending, carriedSkuCount: 0, carriedTotalUnits: 0 };

  const numericId =
    existingArchives.reduce((max, a) => Math.max(max, Number(a.id || 0)), 0) + 1;
  const docId = archiveDocId(numericId);
  const compactReceipts = receipts.map((r) => ({ ...r, thumb: '' }));
  const serializedStatements = statements.map((s) => ({
    ...s,
    created: s.created ? new Date(s.created).toISOString() : null,
    meta: {
      ...s.meta,
      printedDate: s.meta?.printedDate ? new Date(s.meta.printedDate).toISOString() : null,
    },
    txns: (s.txns || []).map((t) => ({
      ...t,
      date: new Date(t.date).toISOString(),
    })),
  }));

  try {
    await setDoc(doc(db, 'archives', docId), {
      workspaceId: WORKSPACE_ID,
      numericId,
      label: cleanLabel,
      periodStart,
      periodEnd,
      receiptsCount: receipts.length,
      statementsCount: statements.length,
      salesCount: vending.sales.length,
      receipts: stripUndefined(compactReceipts.slice(0, 2000)),
      statements: stripUndefined(serializedStatements.slice(0, 500)),
      vending: stripUndefined(vending),
      archivedByUid: fbUser.uid,
      archivedByEmail: actorEmail.slice(0, 254),
      archivedAt: serverTimestamp(),
    });
    archiveDocIdCache.set(numericId, docId);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `archives/${docId}`);
  }

  let nextVersions: WorkspaceVersions | undefined;
  if (resetActive) {
    const recSnap = await getDocs(
      query(collection(db, 'receipts'), where('workspaceId', '==', WORKSPACE_ID), limit(2000)),
    );
    for (let i = 0; i < recSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      recSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    const stSnap = await getDocs(
      query(collection(db, 'statements'), where('workspaceId', '==', WORKSPACE_ID), limit(500)),
    );
    for (let i = 0; i < stSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      stSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await writeVendingToFirestore(carried.vending, fbUser.uid);
    const bumped = await bumpWorkspaceVersions(['receipts', 'statements', 'vending'], actorEmail, fbUser.uid);
    nextVersions = bumped.versions;
  }

  const carryNote =
    resetActive && carryForwardStock && carried.carriedSkuCount > 0
      ? ` · retained ${carried.carriedSkuCount} SKU(s) (${carried.carriedTotalUnits} units) as opening stock`
      : resetActive && !carryForwardStock
        ? ' · stock cleared (no carry-forward)'
        : '';

  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    resetActive ? 'Archived batch & reset workspace' : 'Saved workspace snapshot',
    `${cleanLabel} (${receipts.length} receipts, ${statements.length} statements, ${vending.sales.length} sales)${carryNote}`,
    resetActive ? 'WARNING' : 'SUCCESS',
  );

  return {
    archive: {
      id: numericId,
      label: cleanLabel,
      periodStart,
      periodEnd,
      receiptsCount: receipts.length,
      statementsCount: statements.length,
      salesCount: vending.sales.length,
      receipts: compactReceipts,
      statements,
      vending,
      archivedByEmail: actorEmail,
      archivedAt: new Date().toISOString(),
    },
    resetActive,
    carryForwardStock,
    nextVending: carried.vending,
    carriedSkuCount: carried.carriedSkuCount,
    carriedTotalUnits: carried.carriedTotalUnits,
    versions: nextVersions,
    auditEntry,
  };
}

export async function deleteCloudArchiveFs(
  id: number,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const docId = archiveDocIdCache.get(id) || archiveDocId(id);
  const path = `archives/${docId}`;
  try {
    await deleteDoc(doc(db, 'archives', docId));
    archiveDocIdCache.delete(id);
    const { auditEntry } = await recordCloudAuditFs(
      'DATA',
      'Deleted archived batch',
      `Archive #${id} deleted by ${fbUser.email || fbUser.uid}`,
      'WARNING',
    );
    return { ok: true, auditEntry };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function resetAllWorkspaceDataInCloudFs(options: {
  includeArchives: boolean;
}): Promise<{
  ok: boolean;
  summary: {
    deletedReceipts: number;
    deletedStatements: number;
    deletedArchives: number;
  };
  includeArchives: boolean;
  versions?: WorkspaceVersions;
  auditEntry: AuditEntry;
}> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';

  const recSnap = await getDocs(
    query(collection(db, 'receipts'), where('workspaceId', '==', WORKSPACE_ID), limit(2000)),
  );
  for (let i = 0; i < recSnap.docs.length; i += 400) {
    const batch = writeBatch(db);
    recSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  const stSnap = await getDocs(
    query(collection(db, 'statements'), where('workspaceId', '==', WORKSPACE_ID), limit(500)),
  );
  for (let i = 0; i < stSnap.docs.length; i += 400) {
    const batch = writeBatch(db);
    stSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  let deletedArchives = 0;
  if (options.includeArchives) {
    const archSnap = await getDocs(
      query(collection(db, 'archives'), where('workspaceId', '==', WORKSPACE_ID), limit(500)),
    );
    deletedArchives = archSnap.docs.length;
    for (let i = 0; i < archSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      archSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }

  await writeVendingToFirestore(
    { sales: [], filePurchases: [], mappings: {}, stockEdits: {}, posImportBatches: [] },
    fbUser.uid,
  );
  await writeSettingDoc('daily_settlements', { items: [] }, actorEmail, fbUser.uid);

  const { versions } = await bumpWorkspaceVersions(
    ['receipts', 'statements', 'vending', 'settlements'],
    actorEmail,
    fbUser.uid,
  );

  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    'Reset all workspace data',
    `Wiped ${recSnap.docs.length} receipt(s), ${stSnap.docs.length} statement(s), POS sales/stock${
      options.includeArchives ? `, and ${deletedArchives} archived batch(es)` : ' (archives kept)'
    } by ${actorEmail}`,
    'WARNING',
  );

  return {
    ok: true,
    summary: {
      deletedReceipts: recSnap.docs.length,
      deletedStatements: stSnap.docs.length,
      deletedArchives,
    },
    includeArchives: options.includeArchives,
    versions,
    auditEntry,
  };
}

export async function clearWorkspaceMonthInCloudFs(options: {
  month: string;
  clearReceipts: boolean;
  clearStatements: boolean;
  clearSales: boolean;
}): Promise<{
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
}> {
  const fbUser = requireSignedInUser();
  const actorEmail = fbUser.email || '';
  const { month, clearReceipts, clearStatements, clearSales } = options;
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error('Valid month in YYYY-MM format is required.');
  }

  let deletedReceipts = 0;
  if (clearReceipts) {
    const allRecs = await listReceiptsFs();
    const toDelete = allRecs.filter(
      (r) => String(r.d?.date || '').trim().slice(0, 7) === month,
    );
    deletedReceipts = toDelete.length;
    for (let i = 0; i < toDelete.length; i += 400) {
      const batch = writeBatch(db);
      toDelete.slice(i, i + 400).forEach((r) => batch.delete(doc(db, 'receipts', receiptDocId(r.id))));
      await batch.commit();
    }
  }

  let deletedStatements = 0;
  let deletedStatementTxns = 0;
  if (clearStatements) {
    const allSts = await listStatementsFs();
    const keptStatements: BankStatementResult[] = [];
    for (const st of allSts) {
      const txns = st.txns || [];
      const keptTxns = txns.filter((t) => {
        const dt = new Date(t.date);
        return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 7) !== month;
      });
      const removedHere = txns.length - keptTxns.length;
      deletedStatementTxns += removedHere;
      if (keptTxns.length === 0 && removedHere > 0) {
        deletedStatements += 1;
      } else {
        keptStatements.push(removedHere > 0 ? { ...st, txns: keptTxns } : st);
      }
    }
    if (deletedStatementTxns > 0) {
      await syncStatementsToCloudFs(keptStatements);
    }
  }

  let deletedSales = 0;
  if (clearSales) {
    const vending = await getVendingWorkspaceFs();
    const keptSales = (vending.sales || []).filter(
      (s) => !String(s.dateIso || '').startsWith(month),
    );
    deletedSales = (vending.sales || []).length - keptSales.length;
    if (deletedSales > 0) {
      const keptBatchIds = new Set(
        keptSales.map((s) => s.importBatchId).filter(Boolean) as string[],
      );
      const keptBatches = (vending.posImportBatches || []).filter(
        (b) => keptBatchIds.has(b.id) || (b.dateMin && !b.dateMin.startsWith(month)),
      );
      await writeVendingToFirestore(
        {
          ...vending,
          sales: keptSales,
          posImportBatches: keptBatches,
        },
        fbUser.uid,
      );
    }

    const rawSet = await getSettingValue<{ items?: DailyZReadSettlement[] }>('daily_settlements');
    const curSet = sanitizeDailySettlements(rawSet?.items);
    const keptSet = curSet.filter((s) => !String(s.dateIso || '').startsWith(month));
    if (keptSet.length !== curSet.length) {
      await writeSettingDoc('daily_settlements', { items: keptSet }, actorEmail, fbUser.uid);
    }
  }

  const clearedDomains: VersionDomain[] = [];
  if (deletedReceipts > 0) clearedDomains.push('receipts');
  if (deletedStatements > 0 || deletedStatementTxns > 0) clearedDomains.push('statements');
  if (clearSales) clearedDomains.push('vending', 'settlements');
  const versions = clearedDomains.length
    ? (await bumpWorkspaceVersions(clearedDomains, actorEmail, fbUser.uid)).versions
    : await fetchWorkspaceVersionsFs();

  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    `Cleared workspace data for ${month}`,
    `Removed ${deletedReceipts} receipt(s), ${deletedStatementTxns} bank txn(s) (${deletedStatements} statement(s)), and ${deletedSales} POS sale row(s) for ${month} by ${actorEmail}`,
    'WARNING',
  );

  return {
    ok: true,
    month,
    summary: {
      deletedReceipts,
      deletedStatements,
      deletedStatementTxns,
      deletedSales,
    },
    versions,
    auditEntry,
  };
}

// ===== Master Product Catalog =====
export async function fetchCatalogProductsFs(): Promise<CatalogProduct[]> {
  requireSignedInUser();
  return listProductsFs();
}

export async function createCatalogProductFs(
  input: CatalogProductInput,
): Promise<{ product: CatalogProduct; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const clean = sanitizeCatalogProductInput(input);
  if (!clean.name) throw new Error('Product name is required.');

  const existing = await listProductsFs();
  const numericId = existing.reduce((max, p) => Math.max(max, p.id), 0) + 1;
  const docId = productDocId(numericId);

  try {
    await setDoc(doc(db, 'products', docId), {
      workspaceId: WORKSPACE_ID,
      numericId,
      skuCode: clean.skuCode || '',
      name: clean.name,
      sizeLabel: clean.sizeLabel || 'Standard',
      brand: clean.brand || '',
      categoryGroup: clean.categoryGroup || 'Other',
      subCategory: clean.subCategory || 'Uncategorized',
      uom: clean.uom || 'pcs',
      defaultPack: clean.defaultPack ?? null,
      sellingPrice: clean.sellingPrice ?? null,
      costPrice: clean.costPrice ?? null,
      minStock: clean.minStock ?? 5,
      barcode: clean.barcode || '',
      supplierAliases: clean.supplierAliases || [],
      vendingAliases: clean.vendingAliases || [],
      active: clean.active !== false,
      notes: clean.notes || '',
      updatedByUid: fbUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `products/${docId}`);
  }

  const nowIso = new Date().toISOString();
  const product: CatalogProduct = {
    id: numericId,
    skuCode: clean.skuCode || '',
    name: clean.name,
    sizeLabel: clean.sizeLabel || 'Standard',
    brand: clean.brand || '',
    categoryGroup: clean.categoryGroup || 'Other',
    subCategory: clean.subCategory || 'Uncategorized',
    uom: normalizeUom(clean.uom),
    defaultPack: clean.defaultPack ?? null,
    sellingPrice: clean.sellingPrice ?? null,
    costPrice: clean.costPrice ?? null,
    minStock: clean.minStock ?? 5,
    barcode: clean.barcode || '',
    supplierAliases: clean.supplierAliases || [],
    vendingAliases: clean.vendingAliases || [],
    active: clean.active !== false,
    notes: clean.notes || '',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    'Created catalog product',
    `${product.name} (${product.sizeLabel})${product.brand ? ` · ${product.brand}` : ''}`,
    'SUCCESS',
  );
  return { product, auditEntry };
}

export async function updateCatalogProductFs(
  id: number,
  input: CatalogProductInput,
): Promise<{ product: CatalogProduct; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const clean = sanitizeCatalogProductInput(input);
  if (!clean.name) throw new Error('Product name is required.');

  const docId = productMetaCache.get(id)?.docId || productDocId(id);
  const path = `products/${docId}`;
  const ref = doc(db, 'products', docId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('Catalog product not found.');
    const cur = snap.data() as Record<string, unknown>;

    await updateDoc(ref, {
      skuCode: clean.skuCode || '',
      name: clean.name,
      sizeLabel: clean.sizeLabel || 'Standard',
      brand: clean.brand || '',
      categoryGroup: clean.categoryGroup || 'Other',
      subCategory: clean.subCategory || 'Uncategorized',
      uom: clean.uom || 'pcs',
      defaultPack: clean.defaultPack ?? null,
      sellingPrice: clean.sellingPrice ?? null,
      costPrice: clean.costPrice ?? null,
      minStock: clean.minStock ?? 5,
      barcode: clean.barcode || '',
      supplierAliases: clean.supplierAliases || [],
      vendingAliases: clean.vendingAliases || [],
      active: clean.active !== false,
      notes: clean.notes || '',
      updatedByUid: fbUser.uid,
      updatedAt: serverTimestamp(),
    });

    const product: CatalogProduct = {
      id,
      skuCode: clean.skuCode || '',
      name: clean.name,
      sizeLabel: clean.sizeLabel || 'Standard',
      brand: clean.brand || '',
      categoryGroup: clean.categoryGroup || 'Other',
      subCategory: clean.subCategory || 'Uncategorized',
      uom: normalizeUom(clean.uom),
      defaultPack: clean.defaultPack ?? null,
      sellingPrice: clean.sellingPrice ?? null,
      costPrice: clean.costPrice ?? null,
      minStock: clean.minStock ?? 5,
      barcode: clean.barcode || '',
      supplierAliases: clean.supplierAliases || [],
      vendingAliases: clean.vendingAliases || [],
      active: clean.active !== false,
      notes: clean.notes || '',
      createdAt: toIsoString(cur.createdAt),
      updatedAt: new Date().toISOString(),
    };

    const { auditEntry } = await recordCloudAuditFs(
      'DATA',
      'Updated catalog product',
      `#${product.id} ${product.name} (${product.sizeLabel})`,
      'SUCCESS',
    );
    return { product, auditEntry };
  } catch (err) {
    if (err instanceof Error && err.message === 'Catalog product not found.') throw err;
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCatalogProductFs(
  id: number,
  label: string,
): Promise<{ ok: boolean; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const docId = productMetaCache.get(id)?.docId || productDocId(id);
  try {
    await deleteDoc(doc(db, 'products', docId));
    productMetaCache.delete(id);
    const { auditEntry } = await recordCloudAuditFs(
      'DATA',
      'Deleted catalog product',
      `${label || `#${id}`} deleted by ${fbUser.email || fbUser.uid}`,
      'WARNING',
    );
    return { ok: true, auditEntry };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `products/${docId}`);
  }
}

export async function bulkImportCatalogProductsFs(
  items: CatalogProductInput[],
): Promise<{
  createdCount: number;
  updatedCount: number;
  products: CatalogProduct[];
  auditEntry: AuditEntry;
}> {
  const fbUser = requireSignedInUser();
  const existing = await listProductsFs();
  let nextNumericId = existing.reduce((max, p) => Math.max(max, p.id), 0) + 1;

  const byId = new Map<number, CatalogProduct>();
  const byKey = new Map<string, CatalogProduct>();
  const byBarcode = new Map<string, CatalogProduct>();
  const bySku = new Map<string, CatalogProduct>();
  const indexProduct = (p: CatalogProduct) => {
    if (p.id > 0) byId.set(p.id, p);
    byKey.set(`${normProdKeyDb(p.name)}::${normProdKeyDb(p.sizeLabel || 'Standard')}`, p);
    const bc = (p.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (bc.length >= 4) byBarcode.set(bc, p);
    const sku = normProdKeyDb(p.skuCode || '');
    if (sku) bySku.set(sku, p);
  };
  existing.forEach(indexProduct);

  let createdCount = 0;
  let updatedCount = 0;
  const ops: Array<{ type: 'create' | 'update'; docId: string; payload: Record<string, unknown> }> = [];
  const opIndexByDocId = new Map<string, number>();

  for (const rawItem of items) {
    const item = sanitizeCatalogProductInput(rawItem);
    if (!item.name) continue;
    const sizeLabel = item.sizeLabel || 'Standard';
    const key = `${normProdKeyDb(item.name)}::${normProdKeyDb(sizeLabel)}`;
    const bc = (item.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const sku = normProdKeyDb(item.skuCode || '');

    let match =
      (bc.length >= 4 ? byBarcode.get(bc) : undefined) ||
      (sku ? bySku.get(sku) : undefined) ||
      byKey.get(key);
    if (!match && item.id && item.id > 0) {
      const idCand = byId.get(item.id);
      if (idCand && normProdKeyDb(idCand.name) === normProdKeyDb(item.name)) {
        match = idCand;
      }
    }

    const cat = normalizeCategorySelection(item.categoryGroup, item.subCategory);

    if (match && match.id > 0) {
      const docId = productMetaCache.get(match.id)?.docId || productDocId(match.id);
      const hasProvided = Array.isArray(item.providedFields);
      const hasField = (f: CatalogProductUpdateField) =>
        hasProvided && item.providedFields!.includes(f);

      let mergedFields: {
        skuCode: string;
        name: string;
        sizeLabel: string;
        brand: string;
        categoryGroup: CatalogProduct['categoryGroup'];
        subCategory: CatalogProduct['subCategory'];
        uom: CatalogProduct['uom'];
        defaultPack: number | null;
        sellingPrice: number | null;
        costPrice: number | null;
        minStock: number;
        barcode: string;
        supplierAliases: string[];
        vendingAliases: string[];
        active: boolean;
        notes: string;
      };

      if (hasProvided) {
        let nextGroup = match.categoryGroup;
        let nextSub = match.subCategory;
        if (hasField('subCategory') && cat.subCategory !== 'Uncategorized') {
          nextGroup = cat.group;
          nextSub = cat.subCategory;
        } else if (hasField('subCategory') && cat.subCategory === 'Uncategorized') {
          nextGroup = hasField('categoryGroup') ? cat.group : match.categoryGroup;
          nextSub = 'Uncategorized';
        } else if (hasField('categoryGroup')) {
          nextGroup = cat.group;
          nextSub =
            match.subCategory !== 'Uncategorized' && groupForSubCategory(match.subCategory) === cat.group
              ? match.subCategory
              : 'Uncategorized';
        }

        mergedFields = {
          skuCode: hasField('skuCode') ? (item.skuCode || '') : match.skuCode,
          name: hasField('name') ? item.name : match.name,
          sizeLabel: hasField('sizeLabel') ? sizeLabel : (match.sizeLabel || 'Standard'),
          brand: hasField('brand') ? (item.brand || '') : match.brand,
          categoryGroup: nextGroup,
          subCategory: nextSub,
          uom: hasField('uom') ? normalizeUom(item.uom) : match.uom,
          defaultPack: hasField('defaultPack') ? (item.defaultPack ?? null) : (match.defaultPack ?? null),
          sellingPrice: hasField('sellingPrice') ? (item.sellingPrice ?? null) : (match.sellingPrice ?? null),
          costPrice: hasField('costPrice') ? (item.costPrice ?? null) : (match.costPrice ?? null),
          minStock: hasField('minStock') && typeof item.minStock === 'number' ? item.minStock : match.minStock,
          barcode: hasField('barcode') ? (item.barcode || '') : match.barcode,
          supplierAliases: hasField('supplierAliases')
            ? mergeAliasLists([], item.supplierAliases || [])
            : match.supplierAliases,
          vendingAliases: hasField('vendingAliases')
            ? mergeAliasLists([], item.vendingAliases || [])
            : match.vendingAliases,
          active: hasField('active') ? (item.active !== false) : match.active,
          notes: hasField('notes') ? (item.notes || '') : match.notes,
        };
      } else {
        const nextSup = mergeAliasLists(match.supplierAliases, item.supplierAliases || []);
        const nextVend = mergeAliasLists(match.vendingAliases, item.vendingAliases || []);
        const nextCat =
          match.categoryGroup !== 'Other'
            ? { group: match.categoryGroup, subCategory: match.subCategory }
            : cat;
        mergedFields = {
          skuCode: match.skuCode || item.skuCode || '',
          name: match.name,
          sizeLabel: match.sizeLabel || 'Standard',
          brand: match.brand || item.brand || '',
          categoryGroup: nextCat.group,
          subCategory:
            match.subCategory !== 'Uncategorized' ? match.subCategory : nextCat.subCategory,
          uom: item.uom ? normalizeUom(item.uom) : match.uom,
          defaultPack: item.defaultPack ?? match.defaultPack ?? null,
          sellingPrice: item.sellingPrice ?? match.sellingPrice ?? null,
          costPrice: item.costPrice ?? match.costPrice ?? null,
          minStock: typeof item.minStock === 'number' ? item.minStock : match.minStock,
          barcode: match.barcode || item.barcode || '',
          supplierAliases: nextSup,
          vendingAliases: nextVend,
          active: match.active,
          notes: match.notes || item.notes || '',
        };
      }

      const payload: Record<string, unknown> = {
        ...mergedFields,
        updatedByUid: fbUser.uid,
        updatedAt: serverTimestamp(),
      };

      const existingOpIdx = opIndexByDocId.get(docId);
      if (existingOpIdx !== undefined) {
        const prevOp = ops[existingOpIdx];
        ops[existingOpIdx] = {
          type: prevOp.type,
          docId,
          payload:
            prevOp.type === 'create'
              ? { ...prevOp.payload, ...payload }
              : payload,
        };
      } else {
        opIndexByDocId.set(docId, ops.length);
        ops.push({ type: 'update', docId, payload });
        updatedCount += 1;
      }

      const updatedPlaceholder: CatalogProduct = {
        ...match,
        ...mergedFields,
      };
      indexProduct(updatedPlaceholder);
    } else if (!match) {
      const numericId = nextNumericId++;
      const docId = productDocId(numericId);
      const newFields = {
        workspaceId: WORKSPACE_ID,
        numericId,
        skuCode: item.skuCode || '',
        name: item.name,
        sizeLabel,
        brand: item.brand || '',
        categoryGroup: cat.group,
        subCategory: cat.subCategory,
        uom: normalizeUom(item.uom),
        defaultPack: item.defaultPack ?? null,
        sellingPrice: item.sellingPrice ?? null,
        costPrice: item.costPrice ?? null,
        minStock: typeof item.minStock === 'number' ? item.minStock : 5,
        barcode: item.barcode || '',
        supplierAliases: mergeAliasLists([], item.supplierAliases || []),
        vendingAliases: mergeAliasLists([], item.vendingAliases || []),
        active: item.active !== false,
        notes: item.notes || '',
        updatedByUid: fbUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      opIndexByDocId.set(docId, ops.length);
      ops.push({ type: 'create', docId, payload: newFields });
      createdCount += 1;
      const placeholder: CatalogProduct = {
        id: numericId,
        skuCode: newFields.skuCode,
        name: newFields.name,
        sizeLabel,
        brand: newFields.brand,
        categoryGroup: cat.group,
        subCategory: cat.subCategory,
        uom: newFields.uom,
        defaultPack: newFields.defaultPack,
        sellingPrice: newFields.sellingPrice,
        costPrice: newFields.costPrice,
        minStock: newFields.minStock,
        barcode: newFields.barcode,
        supplierAliases: newFields.supplierAliases,
        vendingAliases: newFields.vendingAliases,
        active: newFields.active,
        notes: newFields.notes,
        createdAt: '',
        updatedAt: '',
      };
      indexProduct(placeholder);
    }
  }

  try {
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + 400)) {
        const ref = doc(db, 'products', op.docId);
        if (op.type === 'create') batch.set(ref, op.payload);
        else batch.update(ref, op.payload);
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'products');
  }

  const products = await listProductsFs();
  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    'Registered products into Master Catalog',
    `Created ${createdCount}, updated ${updatedCount} catalog product(s)`,
    'SUCCESS',
  );
  return { createdCount, updatedCount, products, auditEntry };
}

export async function mergeCatalogProductsFs(
  targetId: number,
  sourceIdsRaw: number[],
): Promise<{
  target: CatalogProduct;
  removedIds: number[];
  updatedReceiptsCount: number;
  products: CatalogProduct[];
  auditEntry: AuditEntry;
}> {
  const fbUser = requireSignedInUser();
  const sourceIds = [...new Set(sourceIdsRaw.filter((id) => id !== targetId))];
  if (sourceIds.length === 0) {
    throw new Error('Select at least one duplicate product to merge.');
  }

  const allProducts = await listProductsFs();
  const target = allProducts.find((p) => p.id === targetId);
  if (!target) throw new Error('Target product not found.');
  const sources = allProducts.filter((p) => sourceIds.includes(p.id));
  if (sources.length === 0) throw new Error('Selected duplicate products were not found.');
  const removedIdSet = new Set(sources.map((s) => s.id));

  let mergedSupplierAliases = [...target.supplierAliases];
  let mergedVendingAliases = [...target.vendingAliases];
  let mergedBrand = target.brand;
  let mergedBarcode = target.barcode;
  let mergedSkuCode = target.skuCode;
  let mergedPack = target.defaultPack;
  let mergedSellingPrice = target.sellingPrice;
  let mergedCostPrice = target.costPrice;
  let mergedNotes = target.notes;

  for (const src of sources) {
    const extraSup =
      normProdKeyDb(src.name) !== normProdKeyDb(target.name)
        ? [src.name, ...src.supplierAliases]
        : src.supplierAliases;
    mergedSupplierAliases = mergeAliasLists(mergedSupplierAliases, extraSup);
    mergedVendingAliases = mergeAliasLists(mergedVendingAliases, src.vendingAliases);
    if (!mergedBrand && src.brand) mergedBrand = src.brand;
    if (!mergedBarcode && src.barcode) mergedBarcode = src.barcode;
    if (!mergedSkuCode && src.skuCode) mergedSkuCode = src.skuCode;
    if (mergedPack == null && src.defaultPack != null) mergedPack = src.defaultPack;
    if (mergedSellingPrice == null && src.sellingPrice != null) mergedSellingPrice = src.sellingPrice;
    if (mergedCostPrice == null && src.costPrice != null) mergedCostPrice = src.costPrice;
    if (!mergedNotes && src.notes) mergedNotes = src.notes;
  }

  const targetDocId = productMetaCache.get(targetId)?.docId || productDocId(targetId);
  try {
    await updateDoc(doc(db, 'products', targetDocId), {
      skuCode: mergedSkuCode,
      brand: mergedBrand,
      barcode: mergedBarcode,
      defaultPack: mergedPack,
      sellingPrice: mergedSellingPrice,
      costPrice: mergedCostPrice,
      notes: mergedNotes,
      supplierAliases: mergedSupplierAliases,
      vendingAliases: mergedVendingAliases,
      updatedByUid: fbUser.uid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `products/${targetDocId}`);
  }

  let updatedReceiptsCount = 0;
  const receipts = await listReceiptsFs();
  for (const rec of receipts) {
    let touched = false;
    const nextItems = (rec.items || []).map((it) => {
      let nextIt = it;
      if (it.catalogProductId && removedIdSet.has(it.catalogProductId)) {
        nextIt = { ...nextIt, catalogProductId: targetId };
        touched = true;
      }
      if (Array.isArray(it.breakdown)) {
        let bdTouched = false;
        const nextBd = it.breakdown.map((b) => {
          if (b.catalogProductId && removedIdSet.has(b.catalogProductId)) {
            bdTouched = true;
            return { ...b, catalogProductId: targetId };
          }
          return b;
        });
        if (bdTouched) {
          nextIt = { ...nextIt, breakdown: nextBd };
          touched = true;
        }
      }
      return nextIt;
    });
    if (touched) {
      updatedReceiptsCount += 1;
      await updateDoc(doc(db, 'receipts', receiptDocId(rec.id)), {
        items: stripUndefined(nextItems),
        updatedAt: serverTimestamp(),
      });
    }
  }

  const vending = await getVendingWorkspaceFs();
  const nextMappings = { ...(vending.mappings || {}) };
  let mapChanged = false;
  for (const [k, v] of Object.entries(nextMappings)) {
    for (const sid of removedIdSet) {
      if (v === `__cat__:${sid}`) {
        nextMappings[k] = `__cat__:${targetId}`;
        mapChanged = true;
      } else if (v === `cat:${sid}`) {
        nextMappings[k] = `cat:${targetId}`;
        mapChanged = true;
      }
    }
  }
  if (mapChanged) {
    await updateDoc(doc(db, 'vending_meta', 'default'), {
      mappings: nextMappings,
      updatedByUid: fbUser.uid,
      updatedAt: serverTimestamp(),
    });
  }

  const batch = writeBatch(db);
  for (const sid of removedIdSet) {
    const docId = productMetaCache.get(sid)?.docId || productDocId(sid);
    batch.delete(doc(db, 'products', docId));
  }
  await batch.commit();

  const updatedProducts = await listProductsFs();
  const updatedTarget = updatedProducts.find((p) => p.id === targetId) || target;
  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    'Merged duplicate catalog products',
    `Merged ${removedIdSet.size} duplicate(s) into "${updatedTarget.name} (${updatedTarget.sizeLabel})" · updated ${updatedReceiptsCount} receipt(s)`,
    'WARNING',
  );

  return {
    target: updatedTarget,
    removedIds: [...removedIdSet],
    updatedReceiptsCount,
    products: updatedProducts,
    auditEntry,
  };
}

export async function saveDismissedLegacyKeysFs(
  keys: string[],
  detail?: string,
): Promise<{ dismissedLegacyKeys: string[]; auditEntry: AuditEntry }> {
  const fbUser = requireSignedInUser();
  const seen = new Set<string>();
  const sanitizedKeys: string[] = [];
  for (const raw of keys) {
    const k = String(raw || '').trim().toUpperCase().slice(0, 200);
    if (k && !seen.has(k)) {
      seen.add(k);
      sanitizedKeys.push(k);
      if (sanitizedKeys.length >= 10_000) break;
    }
  }
  await writeSettingDoc(
    'legacy_import_dismissed',
    { items: sanitizedKeys },
    fbUser.email || '',
    fbUser.uid,
  );
  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    'Updated dismissed legacy import items',
    detail || `Updated dismissed legacy import items (${sanitizedKeys.length} total)`,
    'SUCCESS',
  );
  return { dismissedLegacyKeys: sanitizedKeys, auditEntry };
}

// ===== Full Cloud Database Backup & Restore (Firestore) =====
function hydrateBackupStatementDates(raw: BankStatementResult): BankStatementResult {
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

export async function exportCloudWorkspaceTransferFs(): Promise<WorkspaceDatabaseBackupPayload> {
  const me = await ensureCurrentUser();
  if (me.role === 'guest') {
    throw new Error('Pending accounts cannot export the Cloud workspace database.');
  }

  const [
    rawCfg,
    rawRbac,
    rawRaci,
    rawLogo,
    rawReportPrefs,
    rawPosTemplates,
    rawSettlements,
    rawLegacyDismissed,
    products,
    receipts,
    statements,
    vending,
    archives,
  ] = await Promise.all([
    getSettingValue<AppConfig>('app_config'),
    getSettingValue<RbacMatrix>('rbac_matrix'),
    getSettingValue<RaciMatrix>('raci_matrix'),
    getSettingValue<{ dataUrl?: string }>('workspace_logo'),
    getSettingValue<ReportVendingPrefs>('report_vending_prefs'),
    getSettingValue<{ items?: PosTemplate[] }>('pos_templates'),
    getSettingValue<{ items?: DailyZReadSettlement[] }>('daily_settlements'),
    getSettingValue<{ items?: string[] }>('legacy_import_dismissed'),
    listProductsFs(),
    listReceiptsFs(),
    listStatementsFs(),
    getVendingWorkspaceFs(),
    listArchivesFs(),
  ]);

  const pkg: WorkspaceDatabaseBackupPayload = {
    format: 'coop-mart-workspace-transfer',
    version: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: me.username || 'cloud-user',
    config: mergeConfig(rawCfg),
    rbac: mergeRbac(rawRbac),
    raci: mergeRaci(rawRaci),
    logoSrc: typeof rawLogo?.dataUrl === 'string' ? rawLogo.dataUrl : '',
    reportPrefs: sanitizeReportPrefs(rawReportPrefs).prefs,
    posTemplates: sanitizePosTemplates(rawPosTemplates?.items),
    dailySettlements: sanitizeDailySettlements(rawSettlements?.items),
    dismissedLegacyKeys: Array.isArray(rawLegacyDismissed?.items)
      ? rawLegacyDismissed.items.map((k) => String(k || '').trim()).filter(Boolean)
      : [],
    products,
    receipts,
    statements,
    vending,
    archives,
  };

  await recordCloudAuditFs(
    'EXPORT',
    'Exported full Cloud database backup',
    `${pkg.products.length} SKU(s), ${pkg.receipts.length} receipt(s), ${pkg.statements.length} statement(s), ${pkg.vending.sales.length} POS row(s), ${pkg.archives.length} archive(s)`,
    'SUCCESS',
  ).catch(() => {});

  return pkg;
}

export async function importCloudWorkspaceTransferFs(
  rawPkg: unknown,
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
  if (!rawPkg || typeof rawPkg !== 'object' || Array.isArray(rawPkg)) {
    throw new Error('Invalid database backup file.');
  }
  const src = rawPkg as Partial<WorkspaceDatabaseBackupPayload>;
  if (src.format !== 'coop-mart-workspace-transfer' || src.version !== 1) {
    throw new Error('Unrecognized database backup format or version.');
  }

  const fbUser = requireSignedInUser();
  const cloudBoot = await fetchWorkspaceBootstrapFs();

  if (cloudBoot.me.role === 'guest' || !cloudBoot.rbac[cloudBoot.me.role]?.['act.edit']) {
    throw new Error(
      'Your account does not have Cloud edit permissions. Ask a Cloud Super Admin to approve your account first.',
    );
  }

  const canManageProducts =
    cloudBoot.me.role === 'superadmin' ||
    cloudBoot.me.role === 'admin' ||
    cloudBoot.me.role === 'manager';

  if (mode === 'replace' && !canManageProducts) {
    throw new Error(
      'Only Managers, Admins, or Super Admins can replace the entire Cloud database. Use Add & Merge instead.',
    );
  }

  const incomingProducts = Array.isArray(src.products) ? src.products : [];
  const incomingReceiptsRaw = Array.isArray(src.receipts) ? src.receipts : [];
  const incomingStatementsRaw = Array.isArray(src.statements) ? src.statements : [];
  const incomingVending: VendingWorkspaceData =
    src.vending && typeof src.vending === 'object'
      ? {
          sales: Array.isArray(src.vending.sales) ? src.vending.sales : [],
          filePurchases: Array.isArray(src.vending.filePurchases) ? src.vending.filePurchases : [],
          mappings:
            src.vending.mappings && typeof src.vending.mappings === 'object'
              ? src.vending.mappings
              : {},
          stockEdits:
            src.vending.stockEdits && typeof src.vending.stockEdits === 'object'
              ? src.vending.stockEdits
              : {},
          posImportBatches: Array.isArray(src.vending.posImportBatches)
            ? src.vending.posImportBatches
            : [],
        }
      : { sales: [], filePurchases: [], mappings: {}, stockEdits: {}, posImportBatches: [] };
  const incomingPosTemplates = sanitizePosTemplates(src.posTemplates);
  const incomingSettlements = sanitizeDailySettlements(src.dailySettlements);
  const incomingPrefs = sanitizeReportPrefs(src.reportPrefs).prefs;
  const incomingArchives = Array.isArray(src.archives) ? src.archives : [];

  const prodIdMap = new Map<number, number>();
  let finalProductCount = (cloudBoot.products || []).length;

  if (mode === 'replace') {
    // Delete all existing products and recreate from backup
    const existingProdSnap = await getDocs(
      query(collection(db, 'products'), where('workspaceId', '==', WORKSPACE_ID), limit(5000)),
    );
    for (let i = 0; i < existingProdSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      existingProdSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    productMetaCache.clear();

    const usedIds = new Set<number>();
    let nextSeqId = 1;
    const createOps: Array<{ docId: string; payload: Record<string, unknown> }> = [];
    for (const rawP of incomingProducts) {
      const clean = sanitizeCatalogProductInput(rawP);
      if (!clean.name) continue;
      const reqId = Number(rawP.id);
      let assignedId =
        Number.isInteger(reqId) && reqId > 0 && !usedIds.has(reqId) ? reqId : nextSeqId;
      while (usedIds.has(assignedId)) {
        assignedId++;
      }
      usedIds.add(assignedId);
      if (assignedId >= nextSeqId) nextSeqId = assignedId + 1;
      if (Number.isFinite(reqId) && reqId > 0) {
        prodIdMap.set(reqId, assignedId);
      }

      const docId = productDocId(assignedId);
      createOps.push({
        docId,
        payload: {
          workspaceId: WORKSPACE_ID,
          numericId: assignedId,
          skuCode: clean.skuCode || '',
          name: clean.name,
          sizeLabel: clean.sizeLabel || 'Standard',
          brand: clean.brand || '',
          categoryGroup: clean.categoryGroup || 'Other',
          subCategory: clean.subCategory || 'Uncategorized',
          uom: clean.uom || 'pcs',
          defaultPack: clean.defaultPack ?? null,
          sellingPrice: clean.sellingPrice ?? null,
          costPrice: clean.costPrice ?? null,
          minStock: clean.minStock ?? 5,
          barcode: clean.barcode || '',
          supplierAliases: clean.supplierAliases || [],
          vendingAliases: clean.vendingAliases || [],
          active: clean.active !== false,
          notes: clean.notes || '',
          updatedByUid: fbUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
    for (let i = 0; i < createOps.length; i += 400) {
      const batch = writeBatch(db);
      for (const op of createOps.slice(i, i + 400)) {
        batch.set(doc(db, 'products', op.docId), op.payload);
      }
      await batch.commit();
    }
    await listProductsFs();
    finalProductCount = createOps.length;
  } else {
    let cloudProducts = cloudBoot.products || [];
    if (canManageProducts && incomingProducts.length > 0) {
      const prodRes = await bulkImportCatalogProductsFs(incomingProducts);
      cloudProducts = prodRes.products;
    }
    const byBarcode = new Map<string, CatalogProduct>();
    const bySku = new Map<string, CatalogProduct>();
    const byKey = new Map<string, CatalogProduct>();
    cloudProducts.forEach((cp) => {
      const bc = (cp.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (bc.length >= 4) byBarcode.set(bc, cp);
      const sku = normProdKeyDb(cp.skuCode || '');
      if (sku) bySku.set(sku, cp);
      byKey.set(`${normProdKeyDb(cp.name)}::${normProdKeyDb(cp.sizeLabel || 'Standard')}`, cp);
    });
    incomingProducts.forEach((lp) => {
      const bc = (lp.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const sku = normProdKeyDb(lp.skuCode || '');
      const key = `${normProdKeyDb(lp.name)}::${normProdKeyDb(lp.sizeLabel || 'Standard')}`;
      const match =
        (bc.length >= 4 ? byBarcode.get(bc) : undefined) ||
        (sku ? bySku.get(sku) : undefined) ||
        byKey.get(key);
      if (match) {
        prodIdMap.set(lp.id, match.id);
      }
    });
    finalProductCount = incomingProducts.length;
  }

  const remapPid = (id?: number | null) => (id != null ? prodIdMap.get(id) ?? id : undefined);
  const validStatuses = new Set(['queued', 'reading', 'done', 'error']);

  const mappedIncomingReceipts: ReceiptRecord[] = [];
  const usedRecIds = new Set<number>();
  let nextReplaceRecId = 1;
  for (const r of incomingReceiptsRaw) {
    let cid = Math.trunc(Number(r.id) || 0);
    if (mode === 'replace') {
      if (cid <= 0 || usedRecIds.has(cid)) {
        while (usedRecIds.has(nextReplaceRecId)) nextReplaceRecId++;
        cid = nextReplaceRecId++;
      }
      usedRecIds.add(cid);
    }
    mappedIncomingReceipts.push({
      ...r,
      id: cid,
      status: validStatuses.has(r.status) ? r.status : 'done',
      thumb: typeof r.thumb === 'string' && r.thumb.length <= 290_000 ? r.thumb : '',
      full: typeof r.thumb === 'string' && r.thumb.length <= 290_000 ? r.thumb : '',
      blobs: [],
      items: (r.items || []).map((it) => ({
        ...it,
        catalogProductId: remapPid(it.catalogProductId),
        breakdown: it.breakdown?.map((b) => ({
          ...b,
          catalogProductId: remapPid(b.catalogProductId),
        })),
      })),
    });
  }

  const remappedIncomingMappings: Record<string, string> = {};
  for (const [k, v] of Object.entries(incomingVending.mappings || {})) {
    if (typeof v === 'string' && v.startsWith('__cat__:')) {
      const oldId = Number(v.slice('__cat__:'.length));
      remappedIncomingMappings[k] = `__cat__:${prodIdMap.get(oldId) ?? oldId}`;
    } else if (typeof v === 'string' && v.startsWith('cat:')) {
      const oldId = Number(v.slice('cat:'.length));
      remappedIncomingMappings[k] = `cat:${prodIdMap.get(oldId) ?? oldId}`;
    } else if (typeof v === 'string') {
      remappedIncomingMappings[k] = v;
    }
  }

  const remappedStockEdits: VendingWorkspaceData['stockEdits'] = {};
  for (const [k, edit] of Object.entries(incomingVending.stockEdits || {})) {
    remappedStockEdits[k] = {
      ...edit,
      catalogProductId: remapPid(edit.catalogProductId),
    };
  }

  const mappedIncomingVending: VendingWorkspaceData = {
    sales: incomingVending.sales || [],
    filePurchases: incomingVending.filePurchases || [],
    mappings: remappedIncomingMappings,
    stockEdits: remappedStockEdits,
    posImportBatches: incomingVending.posImportBatches || [],
  };

  let targetReceipts: ReceiptRecord[] = mappedIncomingReceipts;
  let targetStatements: BankStatementResult[] = incomingStatementsRaw.map(hydrateBackupStatementDates);
  let targetVending: VendingWorkspaceData = mappedIncomingVending;
  let targetTemplates = incomingPosTemplates;
  let targetSettlements = incomingSettlements;
  let targetPrefs = incomingPrefs;

  if (mode === 'merge') {
    const cloudReceipts: ReceiptRecord[] = (cloudBoot.receipts || []).map((r) => ({
      ...r,
      full: r.thumb || '',
      blobs: [] as Blob[],
    }));
    const recKey = (r: ReceiptRecord) => (r.sig ? `sig:${r.sig}` : `id:${r.id}`);
    const recMap = new Map<string, ReceiptRecord>();
    cloudReceipts.forEach((r) => recMap.set(recKey(r), r));
    let nextRecId = cloudReceipts.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    mappedIncomingReceipts.forEach((r) => {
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
    mappedIncomingVending.sales.forEach((s) => {
      const k = saleKey(s);
      if (!salesMap.has(k)) salesMap.set(k, s);
    });
    const batchMap = new Map(
      (cloudBoot.vending?.posImportBatches || []).map((b) => [b.id, b]),
    );
    (mappedIncomingVending.posImportBatches || []).forEach((b) => {
      if (!batchMap.has(b.id)) batchMap.set(b.id, b);
    });
    targetVending = {
      sales: Array.from(salesMap.values()),
      filePurchases: dedupPurchases([
        ...(cloudBoot.vending?.filePurchases || []),
        ...mappedIncomingVending.filePurchases,
      ]),
      mappings: { ...mappedIncomingVending.mappings, ...(cloudBoot.vending?.mappings || {}) },
      stockEdits: { ...mappedIncomingVending.stockEdits, ...(cloudBoot.vending?.stockEdits || {}) },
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
    (incomingPrefs.keywordRules || []).forEach((r) => {
      const k = r.id || r.keyword;
      if (!ruleMap.has(k)) ruleMap.set(k, r);
    });
    targetPrefs = {
      productOverrides: {
        ...(incomingPrefs.productOverrides || {}),
        ...(cloudBoot.reportPrefs?.productOverrides || {}),
      },
      keywordRules: Array.from(ruleMap.values()),
      monthlyExpenses: {
        ...(incomingPrefs.monthlyExpenses || {}),
        ...(cloudBoot.reportPrefs?.monthlyExpenses || {}),
      },
    };
  }

  await syncReceiptsToCloudFs(targetReceipts, cloudBoot.versions.receipts);
  await syncStatementsToCloudFs(targetStatements, cloudBoot.versions.statements);
  await syncVendingToCloudFs(targetVending, cloudBoot.versions.vending);
  await saveCloudPosTemplatesFs(
    targetTemplates,
    `Database restore (${mode})`,
    cloudBoot.versions.posTemplates,
  );
  await saveCloudSettlementsFs(
    targetSettlements,
    `Database restore (${mode})`,
    cloudBoot.versions.settlements,
  );
  await saveCloudReportPrefsFs(
    targetPrefs,
    `Database restore (${mode})`,
    cloudBoot.versions.reportPrefs,
  );

  // Restore archives (immutable docs in Firestore: delete all on replace, append unseen on merge)
  const existingArchives = await listArchivesFs();
  let importedArchivesCount = 0;
  let nextArchiveId = 1;

  if (mode === 'replace') {
    const archSnap = await getDocs(
      query(collection(db, 'archives'), where('workspaceId', '==', WORKSPACE_ID), limit(500)),
    );
    for (let i = 0; i < archSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      archSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    archiveDocIdCache.clear();
  } else {
    nextArchiveId = existingArchives.reduce((m, a) => Math.max(m, Number(a.id || 0)), 0) + 1;
  }

  const existingArchKeys = new Set(
    existingArchives.map(
      (a) => `${a.label}|${a.periodStart}|${a.periodEnd}|${a.receiptsCount}|${a.salesCount}`,
    ),
  );
  const actorEmail = (fbUser.email || '').slice(0, 254);

  for (const arch of incomingArchives.slice(0, 200)) {
    const label = String(arch.label || '').trim().slice(0, 120) || 'Restored Archive';
    const periodStart = String(arch.periodStart || '').slice(0, 20);
    const periodEnd = String(arch.periodEnd || '').slice(0, 20);
    const archRecs = (Array.isArray(arch.receipts) ? arch.receipts : [])
      .slice(0, 2000)
      .map((r) => ({ ...r, thumb: '' }));
    const archSts = (Array.isArray(arch.statements) ? arch.statements : [])
      .slice(0, 500)
      .map((s) => ({
        ...s,
        created: s.created ? new Date(s.created).toISOString() : null,
        meta: {
          ...s.meta,
          printedDate: s.meta?.printedDate ? new Date(s.meta.printedDate).toISOString() : null,
        },
        txns: (s.txns || []).map((t) => ({
          ...t,
          date: new Date(t.date).toISOString(),
        })),
      }));
    const archVend: VendingWorkspaceData =
      arch.vending && typeof arch.vending === 'object'
        ? arch.vending
        : { sales: [], filePurchases: [], mappings: {}, stockEdits: {}, posImportBatches: [] };

    const key = `${label}|${periodStart}|${periodEnd}|${archRecs.length}|${(archVend.sales || []).length}`;
    if (mode === 'merge' && existingArchKeys.has(key)) {
      continue;
    }

    const numericId = nextArchiveId++;
    const docId = archiveDocId(numericId);
    await setDoc(doc(db, 'archives', docId), {
      workspaceId: WORKSPACE_ID,
      numericId,
      label,
      periodStart,
      periodEnd,
      receiptsCount: archRecs.length,
      statementsCount: archSts.length,
      salesCount: (archVend.sales || []).length,
      receipts: stripUndefined(archRecs),
      statements: stripUndefined(archSts),
      vending: stripUndefined(archVend),
      archivedByUid: fbUser.uid,
      archivedByEmail: String(arch.archivedByEmail || actorEmail).slice(0, 254),
      archivedAt: serverTimestamp(),
    });
    archiveDocIdCache.set(numericId, docId);
    importedArchivesCount += 1;
  }

  if (mode === 'replace' && (cloudBoot.me.role === 'admin' || cloudBoot.me.role === 'superadmin')) {
    if (src.config) {
      await saveCloudConfigFs(
        mergeConfig(src.config),
        'Restored workspace config from database backup',
        cloudBoot.versions.config,
      ).catch(() => {});
    }
    if (typeof src.logoSrc === 'string') {
      await saveCloudLogoFs(src.logoSrc).catch(() => {});
    }
    if (cloudBoot.me.role === 'superadmin') {
      if (src.rbac) {
        await saveCloudRbacFs(src.rbac, 'Restored RBAC matrix from database backup').catch(() => {});
      }
      if (src.raci) {
        await saveCloudRaciFs(src.raci, undefined, 'Restored RACI matrix from database backup').catch(() => {});
      }
    }
  }

  if (canManageProducts && Array.isArray(src.dismissedLegacyKeys) && src.dismissedLegacyKeys.length > 0) {
    const mergedKeys =
      mode === 'replace'
        ? src.dismissedLegacyKeys
        : [...(cloudBoot.dismissedLegacyKeys || []), ...src.dismissedLegacyKeys];
    await saveDismissedLegacyKeysFs(mergedKeys, 'Updated dismissed legacy items from backup').catch(() => {});
  }

  const { auditEntry } = await recordCloudAuditFs(
    'DATA',
    mode === 'replace' ? 'Restored Cloud database (Replace)' : 'Restored Cloud database (Merge)',
    `${finalProductCount} SKU(s), ${targetReceipts.length} receipt(s), ${targetStatements.length} statement(s), ${targetVending.sales.length} POS row(s), ${importedArchivesCount} archive(s)`,
    mode === 'replace' ? 'WARNING' : 'SUCCESS',
  );

  return {
    mode,
    summary: {
      products: finalProductCount,
      receipts: targetReceipts.length,
      statements: targetStatements.length,
      sales: targetVending.sales.length,
      archives: mode === 'replace' ? importedArchivesCount : existingArchives.length + importedArchivesCount,
    },
    auditEntry,
  };
}

