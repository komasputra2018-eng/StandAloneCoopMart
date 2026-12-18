import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_CONFIG, DEFAULT_RACI, DEFAULT_RBAC, ROLE_LABELS } from '../services/rbacDefaults.ts';
import {
  groupForSubCategory,
  normalizeCategorySelection,
  normalizeUom,
} from '../services/retailTaxonomy.ts';
import { buildCarryForwardVendingState } from '../services/stockCore.ts';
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
  WorkspaceVersions,
} from '../types/app.ts';

export class ConflictLocalError<T = unknown> extends Error {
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
    this.name = 'ConflictLocalError';
    this.domain = params.domain;
    this.currentVersion = params.currentVersion;
    this.updatedBy = params.updatedBy;
    this.serverData = params.serverData;
  }
}

export interface LocalTransferPackage {
  format: 'coop-mart-workspace-transfer';
  version: 1;
  exportedAt: string;
  exportedBy: string;
  config: AppConfig;
  rbac: RbacMatrix;
  raci: RaciMatrix;
  logoSrc: string;
  reportPrefs: ReportVendingPrefs;
  posTemplates: PosTemplate[];
  dailySettlements: DailyZReadSettlement[];
  dismissedLegacyKeys: string[];
  products: CatalogProduct[];
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  statements: BankStatementResult[];
  vending: VendingWorkspaceData;
  archives: WorkspaceArchiveRecord[];
}

export interface LocalUserRow {
  id: string;
  username: string;
  name: string;
  role: RoleId;
  active: boolean;
  lastLogin: string | null;
  failedCount: number;
  lockedUntil: number | null;
  createdAt: string;
}

const DEFAULT_VERSIONS: WorkspaceVersions = {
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

const DEFAULT_REPORT_PREFS: ReportVendingPrefs = {
  productOverrides: {},
  keywordRules: [],
  monthlyExpenses: {},
};

let dbInstance: DatabaseSync | null = null;

export function getLocalDataDir(): string {
  const dir = path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getLocalDbPath(): string {
  const dataDir = getLocalDataDir();
  const custom = (process.env.SQLITE_DB_PATH || '').trim();
  if (custom) {
    const resolved = path.resolve(dataDir, path.basename(custom));
    if (resolved.startsWith(dataDir + path.sep)) return resolved;
  }
  return path.join(dataDir, 'workspace.db');
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dbPath = getLocalDbPath();
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS local_users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      failed_count INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER,
      last_login TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_audit_logs (
      id TEXT PRIMARY KEY,
      ts TEXT NOT NULL,
      user_email TEXT NOT NULL,
      role TEXT NOT NULL,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_receipts (
      id INTEGER PRIMARY KEY,
      sig TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT NOT NULL,
      thumb TEXT NOT NULL,
      d_json TEXT NOT NULL,
      items_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_statements (
      sig TEXT PRIMARY KEY,
      bank TEXT NOT NULL,
      name TEXT NOT NULL,
      created_iso TEXT,
      created_source TEXT NOT NULL,
      meta_json TEXT NOT NULL,
      txns_json TEXT NOT NULL,
      validation_json TEXT NOT NULL,
      carry_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_vending_meta (
      id TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku_code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      size_label TEXT NOT NULL DEFAULT 'Standard',
      brand TEXT NOT NULL DEFAULT '',
      category_group TEXT NOT NULL DEFAULT 'Other',
      sub_category TEXT NOT NULL DEFAULT 'Uncategorized',
      uom TEXT NOT NULL DEFAULT 'pcs',
      default_pack INTEGER,
      selling_price REAL,
      cost_price REAL,
      min_stock REAL NOT NULL DEFAULT 5,
      barcode TEXT NOT NULL DEFAULT '',
      supplier_aliases_json TEXT NOT NULL DEFAULT '[]',
      vending_aliases_json TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_archives (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      receipts_count INTEGER NOT NULL,
      statements_count INTEGER NOT NULL,
      sales_count INTEGER NOT NULL,
      receipts_json TEXT NOT NULL,
      statements_json TEXT NOT NULL,
      vending_json TEXT NOT NULL,
      archived_by_email TEXT NOT NULL,
      archived_at TEXT NOT NULL
    );
  `);

  dbInstance = db;
  return db;
}

function hashPasswordScrypt(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPasswordScrypt(password: string, salt: string, storedHex: string): boolean {
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(storedHex, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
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

export function sanitizeReportPrefs(raw: unknown): { prefs: ReportVendingPrefs; warnings: string[] } {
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
      productOverrides[k] = normalizeCategorySelection(
        (val as { group?: string }).group,
        (val as { subCategory?: string }).subCategory,
      );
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

export function sanitizePosTemplates(raw: unknown): PosTemplate[] {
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

export function sanitizeDailySettlements(raw: unknown): DailyZReadSettlement[] {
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

export function sanitizeCatalogProductInput(raw: CatalogProductInput): CatalogProductInput {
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

function normProdKey(s: string): string {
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
    const k = normProdKey(clean);
    if (clean && k && !seen.has(k) && out.length < 100) {
      seen.add(k);
      out.push(clean);
    }
  }
  return out;
}

function getSettingRaw(key: string): unknown {
  const db = getDb();
  const row = db.prepare('SELECT value_json FROM local_settings WHERE key = ?').get(key) as
    | { value_json?: string }
    | undefined;
  return row ? safeParseJson(row.value_json, null) : null;
}

function setSettingRaw(key: string, value: unknown, actor: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO local_settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), (actor || '').slice(0, 254), now);
}

export function getLocalVersions(): WorkspaceVersions {
  return normalizeVersions(getSettingRaw('workspace_versions'));
}

function bumpLocalVersions(
  domains: VersionDomain[],
  actor: string,
  expected?: { domain: VersionDomain; version?: string },
): { version: string; versions: WorkspaceVersions } {
  const cur = getLocalVersions();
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
    next.updatedBy[d] = (actor || '').slice(0, 254);
  }
  setSettingRaw('workspace_versions', next, actor);
  return { version: nextVer, versions: next };
}

function runWithTx<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = fn();
    db.exec('COMMIT');
    return res;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function setSettingVersioned(
  key: string,
  value: unknown,
  actor: string,
  domain: VersionDomain,
  expectedVersion: string | undefined,
  loadOnConflict: () => unknown,
): { version: string; versions: WorkspaceVersions } {
  try {
    return runWithTx(() => {
      const bumped = bumpLocalVersions([domain], actor, { domain, version: expectedVersion });
      setSettingRaw(key, value, actor);
      return bumped;
    });
  } catch (err: unknown) {
    const maybe = err as { isConflict?: boolean; currentVersion?: string; updatedBy?: string };
    if (maybe?.isConflict) {
      throw new ConflictLocalError({
        message: 'Another local session saved newer changes before you. Review and merge before saving.',
        domain,
        currentVersion: maybe.currentVersion || 'v0',
        updatedBy: maybe.updatedBy || '',
        serverData: loadOnConflict(),
      });
    }
    throw err;
  }
}

// ===== Public Appearance & Auth =====
export function getLocalConfig(): AppConfig {
  return mergeConfig(getSettingRaw('app_config'));
}

export function getLocalRbac(): RbacMatrix {
  return mergeRbac(getSettingRaw('rbac_matrix'));
}

export function getLocalRaci(): RaciMatrix {
  return mergeRaci(getSettingRaw('raci_matrix'));
}

export function getLocalPublicAppearance(): {
  appName: string;
  theme: ThemeMode;
  themeEnabled: boolean;
  accentTheme: AccentTheme;
  envLabel: string;
  logoSrc: string;
} {
  const cfg = getLocalConfig();
  const rawLogo = getSettingRaw('workspace_logo') as { dataUrl?: string } | null;
  return {
    appName: cfg.appName || DEFAULT_CONFIG.appName,
    theme: cfg.theme,
    themeEnabled: cfg.themeEnabled,
    accentTheme: cfg.accentTheme,
    envLabel: cfg.envLabel || '',
    logoSrc: typeof rawLogo?.dataUrl === 'string' ? rawLogo.dataUrl : '',
  };
}

export function getLocalUserCount(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM local_users').get() as { cnt?: number };
  return Number(row?.cnt || 0);
}

function mapLocalUserRow(r: Record<string, unknown>): LocalUserRow {
  return {
    id: String(r.id),
    username: String(r.username),
    name: String(r.name),
    role: (r.role || 'guest') as RoleId,
    active: Number(r.active) !== 0,
    lastLogin: typeof r.last_login === 'string' ? r.last_login : null,
    failedCount: Number(r.failed_count || 0),
    lockedUntil: typeof r.locked_until === 'number' ? r.locked_until : null,
    createdAt: String(r.created_at),
  };
}

export function getLocalUserById(uid: string): LocalUserRow | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT id, username, name, role, active, failed_count, locked_until, last_login, created_at FROM local_users WHERE id = ?',
    )
    .get(uid) as Record<string, unknown> | undefined;
  return row ? mapLocalUserRow(row) : null;
}

export function listLocalUsers(): UserAccount[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, username, name, role, active, failed_count, locked_until, last_login, created_at FROM local_users ORDER BY created_at ASC',
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    username: String(r.username),
    name: String(r.name),
    role: (r.role || 'guest') as RoleId,
    active: Number(r.active) !== 0,
    lastLogin: typeof r.last_login === 'string' ? r.last_login : null,
    createdAt: String(r.created_at),
  }));
}

export function setupFirstLocalSuperAdmin(params: {
  username: string;
  name: string;
  password: string;
}): LocalUserRow {
  const cfg = getLocalConfig();
  const minLen = Math.max(4, cfg.minPwLen || 6);
  const username = params.username.trim().toLowerCase().slice(0, 120);
  const name = (params.name || params.username).trim().slice(0, 120);
  if (!username || username.length < 3 || !/^[a-z0-9._@+-]+$/i.test(username)) {
    throw new Error('Username must be at least 3 characters (letters, numbers, ., _, -, @).');
  }
  if (!params.password || params.password.length < minLen) {
    throw new Error(`Password must be at least ${minLen} characters.`);
  }

  return runWithTx(() => {
    if (getLocalUserCount() > 0) {
      throw new Error('Initial Super Admin account already exists. Please sign in.');
    }
    const db = getDb();
    const id = `loc_${crypto.randomUUID()}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPasswordScrypt(params.password, salt);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO local_users (id, username, name, role, active, password_hash, salt, failed_count, locked_until, last_login, created_at)
       VALUES (?, ?, ?, 'superadmin', 1, ?, ?, 0, NULL, ?, ?)`,
    ).run(id, username, name || username, hash, salt, now, now);

    recordLocalAudit({
      user: username,
      role: ROLE_LABELS.superadmin,
      category: 'AUTH',
      action: 'Local Super Admin created',
      status: 'SUCCESS',
      detail: `First local administrator "${username}" initialized`,
    });

    return {
      id,
      username,
      name: name || username,
      role: 'superadmin',
      active: true,
      lastLogin: now,
      failedCount: 0,
      lockedUntil: null,
      createdAt: now,
    };
  });
}

export function authenticateLocalUser(usernameRaw: string, password: string): LocalUserRow {
  const db = getDb();
  const cfg = getLocalConfig();
  const username = usernameRaw.trim().toLowerCase();
  const row = db
    .prepare(
      'SELECT id, username, name, role, active, password_hash, salt, failed_count, locked_until, last_login, created_at FROM local_users WHERE username = ?',
    )
    .get(username) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error('Invalid username or password.');
  }
  const user = mapLocalUserRow(row);
  if (!user.active) {
    throw new Error('This account has been disabled by an administrator.');
  }
  const nowMs = Date.now();
  if (user.lockedUntil && user.lockedUntil > nowMs) {
    const minsLeft = Math.max(1, Math.ceil((user.lockedUntil - nowMs) / 60000));
    throw new Error(`Account temporarily locked. Try again in ${minsLeft} minute(s).`);
  }

  const ok = verifyPasswordScrypt(password, String(row.salt || ''), String(row.password_hash || ''));
  if (!ok) {
    const nextFail = (user.failedCount || 0) + 1;
    const maxFail = Math.max(3, cfg.maxFail || 5);
    const lockUntil = nextFail >= maxFail ? nowMs + Math.max(1, cfg.lockMins || 15) * 60000 : null;
    db.prepare('UPDATE local_users SET failed_count = ?, locked_until = ? WHERE id = ?').run(
      lockUntil ? 0 : nextFail,
      lockUntil,
      user.id,
    );
    recordLocalAudit({
      user: user.username,
      role: ROLE_LABELS[user.role] || user.role,
      category: 'SECURITY',
      action: lockUntil ? 'Local account locked' : 'Failed local sign-in',
      status: 'WARNING',
      detail: lockUntil
        ? `Locked after ${maxFail} failed attempts`
        : `Failed password attempt (${nextFail}/${maxFail})`,
    });
    throw new Error(
      lockUntil
        ? `Too many failed attempts. Account locked for ${cfg.lockMins || 15} minutes.`
        : 'Invalid username or password.',
    );
  }

  const nowIso = new Date().toISOString();
  db.prepare(
    'UPDATE local_users SET failed_count = 0, locked_until = NULL, last_login = ? WHERE id = ?',
  ).run(nowIso, user.id);

  recordLocalAudit({
    user: user.username,
    role: ROLE_LABELS[user.role] || user.role,
    category: 'AUTH',
    action: user.role === 'guest' ? 'Guest signed in (pending approval)' : 'User signed in (local)',
    status: 'SUCCESS',
    detail: `Signed in locally as ${user.username}`,
  });

  return {
    ...user,
    failedCount: 0,
    lockedUntil: null,
    lastLogin: nowIso,
  };
}

export function registerLocalGuestUser(params: {
  username: string;
  name: string;
  password: string;
}): LocalUserRow {
  const cfg = getLocalConfig();
  const minLen = Math.max(4, cfg.minPwLen || 6);
  const username = params.username.trim().toLowerCase().slice(0, 120);
  const name = (params.name || params.username).trim().slice(0, 120);
  if (!username || username.length < 3 || !/^[a-z0-9._@+-]+$/i.test(username)) {
    throw new Error('Username must be at least 3 characters (letters, numbers, ., _, -, @).');
  }
  if (!params.password || params.password.length < minLen) {
    throw new Error(`Password must be at least ${minLen} characters.`);
  }
  if (getLocalUserCount() === 0) {
    return setupFirstLocalSuperAdmin(params);
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM local_users WHERE username = ?').get(username);
  if (existing) {
    throw new Error('That username is already taken.');
  }
  const id = `loc_${crypto.randomUUID()}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordScrypt(params.password, salt);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO local_users (id, username, name, role, active, password_hash, salt, failed_count, locked_until, last_login, created_at)
     VALUES (?, ?, ?, 'guest', 1, ?, ?, 0, NULL, ?, ?)`,
  ).run(id, username, name || username, hash, salt, now, now);

  recordLocalAudit({
    user: username,
    role: ROLE_LABELS.guest,
    category: 'AUTH',
    action: 'New local account registered (pending approval)',
    status: 'SUCCESS',
    detail: `${username} registered and awaits Admin role approval`,
  });

  return {
    id,
    username,
    name: name || username,
    role: 'guest',
    active: true,
    lastLogin: now,
    failedCount: 0,
    lockedUntil: null,
    createdAt: now,
  };
}

export function createLocalUserByAdmin(params: {
  username: string;
  name: string;
  password: string;
  role: RoleId;
  actor: LocalUserRow;
}): { user: UserAccount; auditEntry: AuditEntry } {
  const cfg = getLocalConfig();
  const minLen = Math.max(4, cfg.minPwLen || 6);
  const username = params.username.trim().toLowerCase().slice(0, 120);
  const name = (params.name || params.username).trim().slice(0, 120);
  if (!username || username.length < 3 || !/^[a-z0-9._@+-]+$/i.test(username)) {
    throw new Error('Username must be at least 3 characters.');
  }
  if (!params.password || params.password.length < minLen) {
    throw new Error(`Password must be at least ${minLen} characters.`);
  }
  if (params.role === 'superadmin' && params.actor.role !== 'superadmin') {
    throw new Error('Only a Super Admin can create a Super Admin account.');
  }
  const db = getDb();
  const existing = db.prepare('SELECT id FROM local_users WHERE username = ?').get(username);
  if (existing) {
    throw new Error('That username already exists.');
  }
  const id = `loc_${crypto.randomUUID()}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordScrypt(params.password, salt);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO local_users (id, username, name, role, active, password_hash, salt, failed_count, locked_until, last_login, created_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, 0, NULL, NULL, ?)`,
  ).run(id, username, name || username, params.role, hash, salt, now);

  const auditEntry = recordLocalAudit({
    user: params.actor.username,
    role: ROLE_LABELS[params.actor.role] || params.actor.role,
    category: 'SECURITY',
    action: 'Local user created',
    status: 'SUCCESS',
    detail: `Created ${username} (${ROLE_LABELS[params.role] || params.role})`,
  });

  return {
    user: {
      id,
      username,
      name: name || username,
      role: params.role,
      active: true,
      lastLogin: null,
      createdAt: now,
    },
    auditEntry,
  };
}

export function updateLocalUserByAdmin(params: {
  uid: string;
  role?: RoleId;
  active?: boolean;
  newPassword?: string;
  action?: string;
  detail?: string;
  status?: AuditStatus;
  actor: LocalUserRow;
}): { user: UserAccount; auditEntry: AuditEntry } {
  if (params.uid === params.actor.id) {
    throw new Error('You cannot modify your own role or active state.');
  }
  const target = getLocalUserById(params.uid);
  if (!target) throw new Error('User not found.');
  if (target.role === 'superadmin' && params.actor.role !== 'superadmin') {
    throw new Error('Only a Super Admin can modify a Super Admin account.');
  }
  if (params.role === 'superadmin' && params.actor.role !== 'superadmin') {
    throw new Error('Only a Super Admin can grant the Super Admin role.');
  }

  const db = getDb();
  const nextRole = params.role || target.role;
  const nextActive = typeof params.active === 'boolean' ? params.active : target.active;
  db.prepare('UPDATE local_users SET role = ?, active = ? WHERE id = ?').run(
    nextRole,
    nextActive ? 1 : 0,
    target.id,
  );

  if (params.newPassword) {
    const cfg = getLocalConfig();
    const minLen = Math.max(4, cfg.minPwLen || 6);
    if (params.newPassword.length < minLen) {
      throw new Error(`Password must be at least ${minLen} characters.`);
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPasswordScrypt(params.newPassword, salt);
    db.prepare(
      'UPDATE local_users SET password_hash = ?, salt = ?, failed_count = 0, locked_until = NULL WHERE id = ?',
    ).run(hash, salt, target.id);
  }

  const auditEntry = recordLocalAudit({
    user: params.actor.username,
    role: ROLE_LABELS[params.actor.role] || params.actor.role,
    category: 'SECURITY',
    action: params.action || 'User updated',
    status: params.status || 'SUCCESS',
    detail: params.detail || `${target.username} updated`,
  });

  return {
    user: {
      id: target.id,
      username: target.username,
      name: target.name,
      role: nextRole,
      active: nextActive,
      lastLogin: target.lastLogin,
      createdAt: target.createdAt,
    },
    auditEntry,
  };
}

export function deleteLocalUserByAdmin(params: {
  uid: string;
  actor: LocalUserRow;
}): { ok: boolean; auditEntry: AuditEntry } {
  if (params.uid === params.actor.id) {
    throw new Error('You cannot delete your own account.');
  }
  const target = getLocalUserById(params.uid);
  if (!target) throw new Error('User not found.');
  if (target.role === 'superadmin' && params.actor.role !== 'superadmin') {
    throw new Error('Only a Super Admin can remove a Super Admin account.');
  }
  const db = getDb();
  db.prepare('DELETE FROM local_users WHERE id = ?').run(target.id);
  const auditEntry = recordLocalAudit({
    user: params.actor.username,
    role: ROLE_LABELS[params.actor.role] || params.actor.role,
    category: 'SECURITY',
    action: 'User deleted',
    status: 'WARNING',
    detail: `Removed local user ${target.username}`,
  });
  return { ok: true, auditEntry };
}

// ===== Audit =====
export function recordLocalAudit(params: {
  user: string;
  role: string;
  category: AuditCategory;
  action: string;
  status: AuditStatus;
  detail: string;
}): AuditEntry {
  const db = getDb();
  const entry: AuditEntry = {
    id: `loclog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ts: new Date().toISOString(),
    user: (params.user || '').slice(0, 254),
    role: (params.role || 'User').slice(0, 60),
    category: params.category,
    action: String(params.action || 'Event').slice(0, 160),
    status: params.status,
    detail: String(params.detail || '').slice(0, 400),
  };
  db.prepare(
    `INSERT INTO local_audit_logs (id, ts, user_email, role, category, action, status, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.id,
    entry.ts,
    entry.user,
    entry.role,
    entry.category,
    entry.action,
    entry.status,
    entry.detail,
  );
  return entry;
}

export function listLocalAuditEntries(limitCount = 500): AuditEntry[] {
  const db = getDb();
  const maxItems = Math.max(10, Math.min(2000, limitCount));
  const rows = db
    .prepare(
      'SELECT id, ts, user_email, role, category, action, status, detail FROM local_audit_logs ORDER BY ts DESC LIMIT ?',
    )
    .all(maxItems) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    ts: String(r.ts),
    user: String(r.user_email || ''),
    role: String(r.role || ''),
    category: (r.category || 'DATA') as AuditCategory,
    action: String(r.action || ''),
    status: (r.status || 'SUCCESS') as AuditStatus,
    detail: String(r.detail || ''),
  }));
}

export function clearLocalAuditEntries(actor: LocalUserRow): { auditEntry: AuditEntry } {
  const db = getDb();
  db.prepare('DELETE FROM local_audit_logs').run();
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'SECURITY',
    action: 'Audit log cleared',
    status: 'WARNING',
    detail: `Cleared locally by ${actor.username}`,
  });
  return { auditEntry };
}

// ===== Domain Loaders =====
export function listLocalReceipts(): Array<Omit<ReceiptRecord, 'blobs' | 'full'>> {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, sig, name, status, error, thumb, d_json, items_json FROM local_receipts ORDER BY id ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    sig: String(r.sig || ''),
    name: String(r.name || ''),
    status: (r.status || 'done') as ReceiptRecord['status'],
    error: String(r.error || ''),
    thumb: String(r.thumb || ''),
    d: safeParseJson(r.d_json, {} as ReceiptRecord['d']),
    items: safeParseJson(r.items_json, [] as ReceiptRecord['items']),
  }));
}

function hydrateStatementRow(raw: Record<string, unknown>): BankStatementResult {
  const meta = safeParseJson<BankStatementResult['meta']>(raw.meta_json, {} as BankStatementResult['meta']);
  const rawTxns = safeParseJson<Array<Record<string, unknown>>>(raw.txns_json, []);
  const txns = rawTxns.map((t) => ({
    ...t,
    date: new Date(String(t.date)),
  })) as BankStatementResult['txns'];
  return {
    sig: String(raw.sig || ''),
    bank: String(raw.bank || ''),
    name: String(raw.name || ''),
    created: raw.created_iso ? new Date(String(raw.created_iso)) : null,
    createdSource: String(raw.created_source || ''),
    meta: {
      ...meta,
      printedDate: meta?.printedDate ? new Date(String(meta.printedDate)) : null,
    },
    txns,
    validation: safeParseJson(raw.validation_json, {} as BankStatementResult['validation']),
    carry: safeParseJson(raw.carry_json, null),
  };
}

export function listLocalStatements(): BankStatementResult[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT sig, bank, name, created_iso, created_source, meta_json, txns_json, validation_json, carry_json FROM local_statements ORDER BY rowid ASC',
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(hydrateStatementRow);
}

export function getLocalVendingWorkspace(): VendingWorkspaceData {
  const db = getDb();
  const row = db
    .prepare('SELECT data_json FROM local_vending_meta WHERE id = ?')
    .get('default') as { data_json?: string } | undefined;
  const parsed = safeParseJson<Partial<VendingWorkspaceData>>(row?.data_json, {});
  return {
    sales: Array.isArray(parsed.sales) ? parsed.sales : [],
    filePurchases: Array.isArray(parsed.filePurchases) ? parsed.filePurchases : [],
    mappings: parsed.mappings && typeof parsed.mappings === 'object' ? parsed.mappings : {},
    stockEdits: parsed.stockEdits && typeof parsed.stockEdits === 'object' ? parsed.stockEdits : {},
    posImportBatches: Array.isArray(parsed.posImportBatches) ? parsed.posImportBatches : [],
  };
}

function saveLocalVendingRaw(vending: VendingWorkspaceData): void {
  const db = getDb();
  const now = new Date().toISOString();
  const payload: VendingWorkspaceData = {
    sales: Array.isArray(vending.sales) ? vending.sales : [],
    filePurchases: Array.isArray(vending.filePurchases) ? vending.filePurchases : [],
    mappings: vending.mappings && typeof vending.mappings === 'object' ? vending.mappings : {},
    stockEdits: vending.stockEdits && typeof vending.stockEdits === 'object' ? vending.stockEdits : {},
    posImportBatches: Array.isArray(vending.posImportBatches) ? vending.posImportBatches : [],
  };
  db.prepare(
    `INSERT INTO local_vending_meta (id, data_json, updated_at)
     VALUES ('default', ?, ?)
     ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`,
  ).run(JSON.stringify(payload), now);
}

function mapProductRow(r: Record<string, unknown>): CatalogProduct {
  const cat = normalizeCategorySelection(
    typeof r.category_group === 'string' ? r.category_group : undefined,
    typeof r.sub_category === 'string' ? r.sub_category : undefined,
  );
  return {
    id: Number(r.id),
    skuCode: String(r.sku_code || ''),
    name: String(r.name || ''),
    sizeLabel: String(r.size_label || 'Standard'),
    brand: String(r.brand || ''),
    categoryGroup: cat.group,
    subCategory: cat.subCategory,
    uom: normalizeUom(typeof r.uom === 'string' ? r.uom : undefined),
    defaultPack: typeof r.default_pack === 'number' ? r.default_pack : null,
    sellingPrice: typeof r.selling_price === 'number' ? r.selling_price : null,
    costPrice: typeof r.cost_price === 'number' ? r.cost_price : null,
    minStock: typeof r.min_stock === 'number' ? r.min_stock : 5,
    barcode: String(r.barcode || ''),
    supplierAliases: safeParseJson<string[]>(r.supplier_aliases_json, []),
    vendingAliases: safeParseJson<string[]>(r.vending_aliases_json, []),
    active: Number(r.active) !== 0,
    notes: String(r.notes || ''),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

export function listLocalProducts(): CatalogProduct[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM local_products ORDER BY name COLLATE NOCASE ASC, size_label COLLATE NOCASE ASC, id ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapProductRow);
}

export function listLocalArchives(): WorkspaceArchiveRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM local_archives ORDER BY id DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const rawSt = safeParseJson<Array<Record<string, unknown>>>(r.statements_json, []);
    const statements = rawSt.map((st) => {
      const meta = (st.meta || {}) as BankStatementResult['meta'];
      return {
        ...st,
        created: st.created ? new Date(String(st.created)) : null,
        meta: {
          ...meta,
          printedDate: meta?.printedDate ? new Date(String(meta.printedDate)) : null,
        },
        txns: (Array.isArray(st.txns) ? st.txns : []).map((t: Record<string, unknown>) => ({
          ...t,
          date: new Date(String(t.date)),
        })),
      } as BankStatementResult;
    });
    return {
      id: Number(r.id),
      label: String(r.label || ''),
      periodStart: String(r.period_start || ''),
      periodEnd: String(r.period_end || ''),
      receiptsCount: Number(r.receipts_count || 0),
      statementsCount: Number(r.statements_count || 0),
      salesCount: Number(r.sales_count || 0),
      receipts: safeParseJson(r.receipts_json, []),
      statements,
      vending: safeParseJson<VendingWorkspaceData>(r.vending_json, {
        sales: [],
        filePurchases: [],
        mappings: {},
        stockEdits: {},
        posImportBatches: [],
      }),
      archivedByEmail: String(r.archived_by_email || ''),
      archivedAt: String(r.archived_at || ''),
    };
  });
}

// ===== Bootstrap & Slices =====
export function getLocalBootstrap(me: LocalUserRow) {
  const config = getLocalConfig();
  const rbac = getLocalRbac();
  const raci = getLocalRaci();
  const rawLogo = getSettingRaw('workspace_logo') as { dataUrl?: string } | null;
  const logoSrc = typeof rawLogo?.dataUrl === 'string' ? rawLogo.dataUrl : '';
  const reportPrefs = sanitizeReportPrefs(getSettingRaw('report_vending_prefs')).prefs;
  const posTemplates = sanitizePosTemplates(getSettingRaw('pos_templates'));
  const dailySettlements = sanitizeDailySettlements(getSettingRaw('daily_settlements'));
  const rawLegacy = getSettingRaw('legacy_import_dismissed');
  const dismissedLegacyKeys = Array.isArray(rawLegacy)
    ? rawLegacy.map((k) => String(k || '').trim()).filter(Boolean)
    : [];
  const versions = getLocalVersions();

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

  return {
    me: {
      id: me.id,
      username: me.username,
      name: me.name,
      role: me.role,
      active: me.active,
      lastLogin: me.lastLogin,
      createdAt: me.createdAt,
    } satisfies UserAccount,
    config,
    rbac,
    raci,
    logoSrc,
    reportPrefs,
    dismissedLegacyKeys,
    posTemplates: perms['tab.vending'] ? posTemplates : [],
    dailySettlements:
      perms['tab.pos'] || perms['tab.posSales'] || perms['tab.vending'] || perms['tab.match'] || perms['tab.reports'] ? dailySettlements : [],
    users: perms['act.manageUsers'] ? listLocalUsers() : [],
    audit: perms['act.viewAudit'] ? listLocalAuditEntries(config.auditCap || 500) : [],
    receipts:
      perms['tab.pos'] ||
      perms['tab.posSales'] ||
      perms['tab.receipts'] ||
      perms['tab.vending'] ||
      perms['tab.stock'] ||
      perms['tab.match'] ||
      perms['tab.reports']
        ? listLocalReceipts()
        : [],
    statements:
      perms['tab.statements'] || perms['tab.match'] || perms['tab.reports']
        ? listLocalStatements()
        : [],
    vending:
      perms['tab.pos'] || perms['tab.posSales'] || perms['tab.vending'] || perms['tab.stock'] || perms['tab.reports'] || perms['tab.match']
        ? getLocalVendingWorkspace()
        : {
            sales: [],
            filePurchases: [],
            mappings: {},
            stockEdits: {},
            posImportBatches: [],
          },
    archives:
      perms['tab.pos'] ||
      perms['tab.posSales'] ||
      perms['tab.reports'] ||
      perms['tab.receipts'] ||
      perms['tab.statements'] ||
      perms['tab.vending'] ||
      perms['tab.stock'] ||
      perms['tab.products']
        ? listLocalArchives()
        : [],
    products: canLoadCatalog ? listLocalProducts() : [],
    versions,
    connectionGuide: null,
  };
}

export function getLocalSlice(domain: Exclude<VersionDomain, 'products'>): {
  data: unknown;
  version: string;
} {
  const versions = getLocalVersions();
  const version = versions[domain] || 'v0';
  if (domain === 'receipts') return { data: listLocalReceipts(), version };
  if (domain === 'statements') return { data: listLocalStatements(), version };
  if (domain === 'vending') return { data: getLocalVendingWorkspace(), version };
  if (domain === 'settlements') {
    return { data: sanitizeDailySettlements(getSettingRaw('daily_settlements')), version };
  }
  if (domain === 'posTemplates') {
    return { data: sanitizePosTemplates(getSettingRaw('pos_templates')), version };
  }
  if (domain === 'reportPrefs') {
    return { data: sanitizeReportPrefs(getSettingRaw('report_vending_prefs')).prefs, version };
  }
  return { data: getLocalConfig(), version };
}

// ===== Settings & Config Mutations =====
export function saveLocalConfig(
  config: AppConfig,
  detail: string,
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { config: AppConfig; auditEntry: AuditEntry; version: string } {
  const next = mergeConfig(config);
  const { version } = setSettingVersioned(
    'app_config',
    next,
    actor.username,
    'config',
    expectedVersion,
    () => getLocalConfig(),
  );
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'CONFIG',
    action: 'Configuration updated',
    status: 'SUCCESS',
    detail: detail || 'Configuration updated',
  });
  return { config: next, auditEntry, version };
}

export function saveLocalReportPrefs(
  reportPrefs: ReportVendingPrefs,
  detail: string,
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { reportPrefs: ReportVendingPrefs; auditEntry: AuditEntry; version: string; warnings?: string[] } {
  const { prefs: sanitized, warnings } = sanitizeReportPrefs(reportPrefs);
  const { version } = setSettingVersioned(
    'report_vending_prefs',
    sanitized,
    actor.username,
    'reportPrefs',
    expectedVersion,
    () => sanitizeReportPrefs(getSettingRaw('report_vending_prefs')).prefs,
  );
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'CONFIG',
    action: 'Report preferences updated',
    status: 'SUCCESS',
    detail: detail || 'Updated report product category rules or monthly operating expenses',
  });
  return { reportPrefs: sanitized, auditEntry, version, ...(warnings.length ? { warnings } : {}) };
}

export function saveLocalLogo(
  dataUrl: string,
  actor: LocalUserRow,
): { logoSrc: string; auditEntry: AuditEntry } {
  const clean = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (clean && (!clean.startsWith('data:image/') || clean.length > 2_500_000)) {
    throw new Error('Invalid image data URL.');
  }
  setSettingRaw('workspace_logo', { dataUrl: clean }, actor.username);
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'CONFIG',
    action: clean ? 'Workspace logo updated' : 'Workspace logo removed',
    status: 'SUCCESS',
    detail: clean ? 'Logo updated in Admin & Settings' : 'Logo cleared in Admin & Settings',
  });
  return { logoSrc: clean, auditEntry };
}

export function saveLocalRbac(
  rbac: RbacMatrix,
  detail: string,
  actor: LocalUserRow,
): { rbac: RbacMatrix; auditEntry: AuditEntry } {
  const clean = mergeRbac(rbac);
  setSettingRaw('rbac_matrix', clean, actor.username);
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'RBAC',
    action: 'Role permission changed',
    status: 'SUCCESS',
    detail: detail || 'Role permission changed',
  });
  return { rbac: clean, auditEntry };
}

export function saveLocalRaci(
  raci: RaciMatrix,
  rbac: RbacMatrix | undefined,
  detail: string | undefined,
  actor: LocalUserRow,
): { raci: RaciMatrix; rbac?: RbacMatrix; auditEntry: AuditEntry } {
  const cleanRaci = mergeRaci(raci);
  setSettingRaw('raci_matrix', cleanRaci, actor.username);
  let savedRbac: RbacMatrix | undefined;
  if (rbac && typeof rbac === 'object') {
    savedRbac = mergeRbac(rbac);
    setSettingRaw('rbac_matrix', savedRbac, actor.username);
  }
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'RBAC',
    action: savedRbac ? 'RACI synced to menu & permissions' : 'RACI matrix updated',
    status: 'SUCCESS',
    detail: detail || 'RACI responsibility matrix updated',
  });
  return { raci: cleanRaci, rbac: savedRbac, auditEntry };
}

export function saveLocalPosTemplates(
  posTemplates: PosTemplate[],
  detail: string | undefined,
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { posTemplates: PosTemplate[]; auditEntry: AuditEntry; version: string } {
  const clean = sanitizePosTemplates(posTemplates);
  const { version } = setSettingVersioned(
    'pos_templates',
    clean,
    actor.username,
    'posTemplates',
    expectedVersion,
    () => sanitizePosTemplates(getSettingRaw('pos_templates')),
  );
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'CONFIG',
    action: 'POS import templates updated',
    status: 'SUCCESS',
    detail: detail || `Saved ${clean.length} POS import template(s)`,
  });
  return { posTemplates: clean, auditEntry, version };
}

export function saveLocalSettlements(
  dailySettlements: DailyZReadSettlement[],
  detail: string | undefined,
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { dailySettlements: DailyZReadSettlement[]; auditEntry: AuditEntry; version: string } {
  const clean = sanitizeDailySettlements(dailySettlements);
  const { version } = setSettingVersioned(
    'daily_settlements',
    clean,
    actor.username,
    'settlements',
    expectedVersion,
    () => sanitizeDailySettlements(getSettingRaw('daily_settlements')),
  );
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'DATA',
    action: 'Daily POS Z-Read settlements updated',
    status: 'SUCCESS',
    detail: detail || `Updated daily POS Z-Read cash settlements (${clean.length} record(s))`,
  });
  return { dailySettlements: clean, auditEntry, version };
}

// ===== Receipts, Statements, Vending Sync =====
export function syncLocalReceipts(
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { ok: boolean; count: number; version: string } {
  try {
    return runWithTx(() => {
      const bumped = bumpLocalVersions(['receipts'], actor.username, {
        domain: 'receipts',
        version: expectedVersion,
      });
      const db = getDb();
      db.prepare('DELETE FROM local_receipts').run();
      const stmt = db.prepare(
        `INSERT INTO local_receipts (id, sig, name, status, error, thumb, d_json, items_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const now = new Date().toISOString();
      for (const r of receipts) {
        const cleanThumb = typeof r.thumb === 'string' && r.thumb.length <= 290_000 ? r.thumb : '';
        stmt.run(
          Math.trunc(Number(r.id) || 0),
          String(r.sig || `manual_${r.id}`).slice(0, 200),
          String(r.name || '').slice(0, 200),
          String(r.status || 'done'),
          String(r.error || '').slice(0, 500),
          cleanThumb,
          JSON.stringify(r.d || {}),
          JSON.stringify(Array.isArray(r.items) ? r.items.slice(0, 2000) : []),
          now,
        );
      }
      return { ok: true, count: receipts.length, version: bumped.version };
    });
  } catch (err: unknown) {
    const maybe = err as { isConflict?: boolean; currentVersion?: string; updatedBy?: string };
    if (maybe?.isConflict) {
      throw new ConflictLocalError({
        message: 'Another local session saved newer receipts before you. Review and merge before saving.',
        domain: 'receipts',
        currentVersion: maybe.currentVersion || 'v0',
        updatedBy: maybe.updatedBy || '',
        serverData: listLocalReceipts(),
      });
    }
    throw err;
  }
}

export function syncLocalStatements(
  statements: BankStatementResult[],
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { ok: boolean; count: number; version: string } {
  try {
    return runWithTx(() => {
      const bumped = bumpLocalVersions(['statements'], actor.username, {
        domain: 'statements',
        version: expectedVersion,
      });
      const db = getDb();
      db.prepare('DELETE FROM local_statements').run();
      const stmt = db.prepare(
        `INSERT INTO local_statements (sig, bank, name, created_iso, created_source, meta_json, txns_json, validation_json, carry_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const now = new Date().toISOString();
      for (const s of statements) {
        const sig = String(s.sig || s.name || `stmt_${Math.random()}`).slice(0, 200);
        stmt.run(
          sig,
          String(s.bank || '').slice(0, 120),
          String(s.name || '').slice(0, 200),
          s.created ? new Date(s.created).toISOString().slice(0, 40) : null,
          String(s.createdSource || '').slice(0, 80),
          JSON.stringify(s.meta || {}),
          JSON.stringify((Array.isArray(s.txns) ? s.txns : []).slice(0, 5000)),
          JSON.stringify(s.validation || {}),
          s.carry ? JSON.stringify(s.carry) : null,
          now,
        );
      }
      return { ok: true, count: statements.length, version: bumped.version };
    });
  } catch (err: unknown) {
    const maybe = err as { isConflict?: boolean; currentVersion?: string; updatedBy?: string };
    if (maybe?.isConflict) {
      throw new ConflictLocalError({
        message: 'Another local session saved newer statements before you. Review and merge before saving.',
        domain: 'statements',
        currentVersion: maybe.currentVersion || 'v0',
        updatedBy: maybe.updatedBy || '',
        serverData: listLocalStatements(),
      });
    }
    throw err;
  }
}

export function syncLocalVending(
  vending: VendingWorkspaceData,
  expectedVersion: string | undefined,
  actor: LocalUserRow,
): { ok: boolean; count: number; version: string } {
  try {
    return runWithTx(() => {
      const bumped = bumpLocalVersions(['vending'], actor.username, {
        domain: 'vending',
        version: expectedVersion,
      });
      saveLocalVendingRaw(vending);
      return { ok: true, count: (vending.sales || []).length, version: bumped.version };
    });
  } catch (err: unknown) {
    const maybe = err as { isConflict?: boolean; currentVersion?: string; updatedBy?: string };
    if (maybe?.isConflict) {
      throw new ConflictLocalError({
        message: 'Another local session saved newer POS sales & stock before you. Review and merge before saving.',
        domain: 'vending',
        currentVersion: maybe.currentVersion || 'v0',
        updatedBy: maybe.updatedBy || '',
        serverData: getLocalVendingWorkspace(),
      });
    }
    throw err;
  }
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
  return { periodStart: dates[0] || '', periodEnd: dates[dates.length - 1] || '' };
}

export function archiveLocalWorkspace(
  label: string,
  resetActive: boolean,
  carryForwardStock: boolean,
  actor: LocalUserRow,
) {
  return runWithTx(() => {
    const receipts = listLocalReceipts();
    const statements = listLocalStatements();
    const vending = getLocalVendingWorkspace();
    const catalogProducts = listLocalProducts();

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

    const db = getDb();
    const now = new Date().toISOString();
    const res = db
      .prepare(
        `INSERT INTO local_archives (label, period_start, period_end, receipts_count, statements_count, sales_count, receipts_json, statements_json, vending_json, archived_by_email, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cleanLabel,
        periodStart,
        periodEnd,
        receipts.length,
        statements.length,
        vending.sales.length,
        JSON.stringify(compactReceipts),
        JSON.stringify(serializedStatements),
        JSON.stringify(vending),
        actor.username,
        now,
      );

    let nextVersions: WorkspaceVersions | undefined;
    if (resetActive) {
      db.prepare('DELETE FROM local_receipts').run();
      db.prepare('DELETE FROM local_statements').run();
      saveLocalVendingRaw(carried.vending);
      nextVersions = bumpLocalVersions(['receipts', 'statements', 'vending'], actor.username).versions;
    }

    const carryNote =
      resetActive && carryForwardStock && carried.carriedSkuCount > 0
        ? ` · retained ${carried.carriedSkuCount} SKU(s) (${carried.carriedTotalUnits} units) as opening stock`
        : resetActive && !carryForwardStock
          ? ' · stock cleared (no carry-forward)'
          : '';

    const auditEntry = recordLocalAudit({
      user: actor.username,
      role: ROLE_LABELS[actor.role] || actor.role,
      category: 'DATA',
      action: resetActive ? 'Archived batch & reset workspace' : 'Saved workspace snapshot',
      status: resetActive ? 'WARNING' : 'SUCCESS',
      detail: `${cleanLabel} (${receipts.length} receipts, ${statements.length} statements, ${vending.sales.length} sales)${carryNote}`,
    });

    return {
      archive: {
        id: Number(res.lastInsertRowid),
        label: cleanLabel,
        periodStart,
        periodEnd,
        receiptsCount: receipts.length,
        statementsCount: statements.length,
        salesCount: vending.sales.length,
        receipts: compactReceipts,
        statements,
        vending,
        archivedByEmail: actor.username,
        archivedAt: now,
      } satisfies WorkspaceArchiveRecord,
      resetActive,
      carryForwardStock,
      nextVending: carried.vending,
      carriedSkuCount: carried.carriedSkuCount,
      carriedTotalUnits: carried.carriedTotalUnits,
      versions: nextVersions,
      auditEntry,
    };
  });
}

export function deleteLocalArchive(id: number, actor: LocalUserRow) {
  const db = getDb();
  db.prepare('DELETE FROM local_archives WHERE id = ?').run(id);
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'DATA',
    action: 'Deleted archived batch',
    status: 'WARNING',
    detail: `Archive #${id} deleted by ${actor.username}`,
  });
  return { ok: true, auditEntry };
}

export function resetAllLocalWorkspaceData(includeArchives: boolean, actor: LocalUserRow) {
  return runWithTx(() => {
    const db = getDb();
    const recCnt = Number(
      (db.prepare('SELECT COUNT(*) AS cnt FROM local_receipts').get() as { cnt?: number })?.cnt || 0,
    );
    const stCnt = Number(
      (db.prepare('SELECT COUNT(*) AS cnt FROM local_statements').get() as { cnt?: number })?.cnt || 0,
    );
    const archCnt = includeArchives
      ? Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM local_archives').get() as { cnt?: number })?.cnt || 0,
        )
      : 0;

    db.prepare('DELETE FROM local_receipts').run();
    db.prepare('DELETE FROM local_statements').run();
    if (includeArchives) {
      db.prepare('DELETE FROM local_archives').run();
    }
    saveLocalVendingRaw({
      sales: [],
      filePurchases: [],
      mappings: {},
      stockEdits: {},
      posImportBatches: [],
    });
    setSettingRaw('daily_settlements', [], actor.username);

    const { versions } = bumpLocalVersions(
      ['receipts', 'statements', 'vending', 'settlements'],
      actor.username,
    );

    const auditEntry = recordLocalAudit({
      user: actor.username,
      role: ROLE_LABELS[actor.role] || actor.role,
      category: 'DATA',
      action: 'Reset all workspace data',
      status: 'WARNING',
      detail: `Wiped ${recCnt} receipt(s), ${stCnt} statement(s), POS sales/stock${
        includeArchives ? `, and ${archCnt} archived batch(es)` : ' (archives kept)'
      } by ${actor.username}`,
    });

    return {
      ok: true,
      summary: { deletedReceipts: recCnt, deletedStatements: stCnt, deletedArchives: archCnt },
      includeArchives,
      versions,
      auditEntry,
    };
  });
}

export function clearLocalWorkspaceMonth(
  options: { month: string; clearReceipts: boolean; clearStatements: boolean; clearSales: boolean },
  actor: LocalUserRow,
) {
  const { month, clearReceipts, clearStatements, clearSales } = options;
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error('Valid month in YYYY-MM format is required.');
  }

  return runWithTx(() => {
    const db = getDb();
    let deletedReceipts = 0;
    if (clearReceipts) {
      const allRecs = listLocalReceipts();
      const toDelete = allRecs.filter((r) => String(r.d?.date || '').trim().slice(0, 7) === month);
      deletedReceipts = toDelete.length;
      const delStmt = db.prepare('DELETE FROM local_receipts WHERE id = ?');
      toDelete.forEach((r) => delStmt.run(r.id));
    }

    let deletedStatements = 0;
    let deletedStatementTxns = 0;
    if (clearStatements) {
      const allSts = listLocalStatements();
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
        db.prepare('DELETE FROM local_statements').run();
        const insStmt = db.prepare(
          `INSERT INTO local_statements (sig, bank, name, created_iso, created_source, meta_json, txns_json, validation_json, carry_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const now = new Date().toISOString();
        for (const s of keptStatements) {
          insStmt.run(
            String(s.sig || s.name).slice(0, 200),
            String(s.bank || '').slice(0, 120),
            String(s.name || '').slice(0, 200),
            s.created ? new Date(s.created).toISOString().slice(0, 40) : null,
            String(s.createdSource || '').slice(0, 80),
            JSON.stringify(s.meta || {}),
            JSON.stringify(s.txns || []),
            JSON.stringify(s.validation || {}),
            s.carry ? JSON.stringify(s.carry) : null,
            now,
          );
        }
      }
    }

    let deletedSales = 0;
    if (clearSales) {
      const vending = getLocalVendingWorkspace();
      const keptSales = (vending.sales || []).filter((s) => !String(s.dateIso || '').startsWith(month));
      deletedSales = (vending.sales || []).length - keptSales.length;
      if (deletedSales > 0) {
        const keptBatchIds = new Set(keptSales.map((s) => s.importBatchId).filter(Boolean) as string[]);
        const keptBatches = (vending.posImportBatches || []).filter(
          (b) => keptBatchIds.has(b.id) || (b.dateMin && !b.dateMin.startsWith(month)),
        );
        saveLocalVendingRaw({
          ...vending,
          sales: keptSales,
          posImportBatches: keptBatches,
        });
      }
      const curSet = sanitizeDailySettlements(getSettingRaw('daily_settlements'));
      const keptSet = curSet.filter((s) => !String(s.dateIso || '').startsWith(month));
      if (keptSet.length !== curSet.length) {
        setSettingRaw('daily_settlements', keptSet, actor.username);
      }
    }

    const clearedDomains: VersionDomain[] = [];
    if (deletedReceipts > 0) clearedDomains.push('receipts');
    if (deletedStatements > 0 || deletedStatementTxns > 0) clearedDomains.push('statements');
    if (clearSales) clearedDomains.push('vending', 'settlements');
    const versions = clearedDomains.length
      ? bumpLocalVersions(clearedDomains, actor.username).versions
      : getLocalVersions();

    const auditEntry = recordLocalAudit({
      user: actor.username,
      role: ROLE_LABELS[actor.role] || actor.role,
      category: 'DATA',
      action: `Cleared workspace data for ${month}`,
      status: 'WARNING',
      detail: `Removed ${deletedReceipts} receipt(s), ${deletedStatementTxns} bank txn(s) (${deletedStatements} statement(s)), and ${deletedSales} POS sale row(s) for ${month} by ${actor.username}`,
    });

    return {
      ok: true,
      month,
      summary: { deletedReceipts, deletedStatements, deletedStatementTxns, deletedSales },
      versions,
      auditEntry,
    };
  });
}

// ===== Master Product Catalog =====
export function createLocalProduct(
  input: CatalogProductInput,
  actor: LocalUserRow,
): { product: CatalogProduct; auditEntry: AuditEntry } {
  const clean = sanitizeCatalogProductInput(input);
  if (!clean.name) throw new Error('Product name is required.');
  const db = getDb();
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO local_products (sku_code, name, size_label, brand, category_group, sub_category, uom, default_pack, selling_price, cost_price, min_stock, barcode, supplier_aliases_json, vending_aliases_json, active, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      clean.skuCode || '',
      clean.name,
      clean.sizeLabel || 'Standard',
      clean.brand || '',
      clean.categoryGroup || 'Other',
      clean.subCategory || 'Uncategorized',
      clean.uom || 'pcs',
      clean.defaultPack ?? null,
      clean.sellingPrice ?? null,
      clean.costPrice ?? null,
      clean.minStock ?? 5,
      clean.barcode || '',
      JSON.stringify(clean.supplierAliases || []),
      JSON.stringify(clean.vendingAliases || []),
      clean.active !== false ? 1 : 0,
      clean.notes || '',
      now,
      now,
    );

  const row = db
    .prepare('SELECT * FROM local_products WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as Record<string, unknown>;
  const product = mapProductRow(row);

  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'DATA',
    action: 'Created catalog product',
    status: 'SUCCESS',
    detail: `${product.name} (${product.sizeLabel})${product.brand ? ` · ${product.brand}` : ''}`,
  });
  return { product, auditEntry };
}

export function updateLocalProduct(
  id: number,
  input: CatalogProductInput,
  actor: LocalUserRow,
): { product: CatalogProduct; auditEntry: AuditEntry } {
  const clean = sanitizeCatalogProductInput(input);
  if (!clean.name) throw new Error('Product name is required.');
  const db = getDb();
  const existing = db.prepare('SELECT id FROM local_products WHERE id = ?').get(id);
  if (!existing) throw new Error('Catalog product not found.');
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE local_products SET
      sku_code = ?, name = ?, size_label = ?, brand = ?, category_group = ?, sub_category = ?, uom = ?,
      default_pack = ?, selling_price = ?, cost_price = ?, min_stock = ?, barcode = ?,
      supplier_aliases_json = ?, vending_aliases_json = ?, active = ?, notes = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    clean.skuCode || '',
    clean.name,
    clean.sizeLabel || 'Standard',
    clean.brand || '',
    clean.categoryGroup || 'Other',
    clean.subCategory || 'Uncategorized',
    clean.uom || 'pcs',
    clean.defaultPack ?? null,
    clean.sellingPrice ?? null,
    clean.costPrice ?? null,
    clean.minStock ?? 5,
    clean.barcode || '',
    JSON.stringify(clean.supplierAliases || []),
    JSON.stringify(clean.vendingAliases || []),
    clean.active !== false ? 1 : 0,
    clean.notes || '',
    now,
    id,
  );
  const row = db.prepare('SELECT * FROM local_products WHERE id = ?').get(id) as Record<string, unknown>;
  const product = mapProductRow(row);
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'DATA',
    action: 'Updated catalog product',
    status: 'SUCCESS',
    detail: `#${product.id} ${product.name} (${product.sizeLabel})`,
  });
  return { product, auditEntry };
}

export function deleteLocalProduct(
  id: number,
  label: string,
  actor: LocalUserRow,
): { ok: boolean; auditEntry: AuditEntry } {
  const db = getDb();
  db.prepare('DELETE FROM local_products WHERE id = ?').run(id);
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'DATA',
    action: 'Deleted catalog product',
    status: 'WARNING',
    detail: `${label || `#${id}`} deleted by ${actor.username}`,
  });
  return { ok: true, auditEntry };
}

export function bulkImportLocalProducts(
  items: CatalogProductInput[],
  actor: LocalUserRow,
): { createdCount: number; updatedCount: number; products: CatalogProduct[]; auditEntry: AuditEntry } {
  return runWithTx(() => {
    const db = getDb();
    const existing = listLocalProducts();
    const byId = new Map<number, CatalogProduct>();
    const byKey = new Map<string, CatalogProduct>();
    const byBarcode = new Map<string, CatalogProduct>();
    const bySku = new Map<string, CatalogProduct>();
    const indexProduct = (p: CatalogProduct) => {
      if (p.id > 0) byId.set(p.id, p);
      byKey.set(`${normProdKey(p.name)}::${normProdKey(p.sizeLabel || 'Standard')}`, p);
      const bc = (p.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (bc.length >= 4) byBarcode.set(bc, p);
      const sku = normProdKey(p.skuCode || '');
      if (sku) bySku.set(sku, p);
    };
    existing.forEach(indexProduct);

    const insStmt = db.prepare(
      `INSERT INTO local_products (sku_code, name, size_label, brand, category_group, sub_category, uom, default_pack, selling_price, cost_price, min_stock, barcode, supplier_aliases_json, vending_aliases_json, active, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updStmt = db.prepare(
      `UPDATE local_products SET
        sku_code = ?, name = ?, size_label = ?, brand = ?, category_group = ?, sub_category = ?, uom = ?,
        default_pack = ?, selling_price = ?, cost_price = ?, min_stock = ?, barcode = ?,
        supplier_aliases_json = ?, vending_aliases_json = ?, active = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
    );

    const now = new Date().toISOString();
    let createdCount = 0;
    let updatedCount = 0;
    const seenUpdatedIds = new Set<number>();

    for (const rawItem of items) {
      const item = sanitizeCatalogProductInput(rawItem);
      if (!item.name) continue;
      const sizeLabel = item.sizeLabel || 'Standard';
      const key = `${normProdKey(item.name)}::${normProdKey(sizeLabel)}`;
      const bc = (item.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const sku = normProdKey(item.skuCode || '');

      let match =
        (bc.length >= 4 ? byBarcode.get(bc) : undefined) ||
        (sku ? bySku.get(sku) : undefined) ||
        byKey.get(key);
      if (!match && item.id && item.id > 0) {
        const idCand = byId.get(item.id);
        if (idCand && normProdKey(idCand.name) === normProdKey(item.name)) {
          match = idCand;
        }
      }

      const cat = normalizeCategorySelection(item.categoryGroup, item.subCategory);

      if (match && match.id > 0) {
        const hasProvided = Array.isArray(item.providedFields);
        const hasField = (f: CatalogProductUpdateField) =>
          hasProvided && item.providedFields!.includes(f);

        let merged: {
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

          merged = {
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
          const nextSub = match.subCategory !== 'Uncategorized' ? match.subCategory : nextCat.subCategory;
          merged = {
            skuCode: match.skuCode || item.skuCode || '',
            name: match.name,
            sizeLabel: match.sizeLabel || 'Standard',
            brand: match.brand || item.brand || '',
            categoryGroup: nextCat.group,
            subCategory: nextSub,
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

        updStmt.run(
          merged.skuCode,
          merged.name,
          merged.sizeLabel,
          merged.brand,
          merged.categoryGroup,
          merged.subCategory,
          merged.uom,
          merged.defaultPack,
          merged.sellingPrice,
          merged.costPrice,
          merged.minStock,
          merged.barcode,
          JSON.stringify(merged.supplierAliases),
          JSON.stringify(merged.vendingAliases),
          merged.active ? 1 : 0,
          merged.notes,
          now,
          match.id,
        );
        if (!seenUpdatedIds.has(match.id)) {
          seenUpdatedIds.add(match.id);
          updatedCount += 1;
        }
        indexProduct({ ...match, ...merged });
      } else {
        const res = insStmt.run(
          item.skuCode || '',
          item.name,
          sizeLabel,
          item.brand || '',
          cat.group,
          cat.subCategory,
          normalizeUom(item.uom),
          item.defaultPack ?? null,
          item.sellingPrice ?? null,
          item.costPrice ?? null,
          typeof item.minStock === 'number' ? item.minStock : 5,
          item.barcode || '',
          JSON.stringify(mergeAliasLists([], item.supplierAliases || [])),
          JSON.stringify(mergeAliasLists([], item.vendingAliases || [])),
          item.active !== false ? 1 : 0,
          item.notes || '',
          now,
          now,
        );
        const placeholder: CatalogProduct = {
          id: Number(res.lastInsertRowid),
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
          supplierAliases: item.supplierAliases || [],
          vendingAliases: item.vendingAliases || [],
          active: item.active !== false,
          notes: item.notes || '',
          createdAt: now,
          updatedAt: now,
        };
        indexProduct(placeholder);
        createdCount += 1;
      }
    }

    const products = listLocalProducts();
    const auditEntry = recordLocalAudit({
      user: actor.username,
      role: ROLE_LABELS[actor.role] || actor.role,
      category: 'DATA',
      action: 'Registered products into Master Catalog',
      status: 'SUCCESS',
      detail: `Created ${createdCount}, updated ${updatedCount} catalog product(s)`,
    });
    return { createdCount, updatedCount, products, auditEntry };
  });
}

export function mergeLocalProducts(
  targetId: number,
  sourceIdsRaw: number[],
  actor: LocalUserRow,
) {
  const sourceIds = [...new Set(sourceIdsRaw.filter((id) => id !== targetId))];
  if (sourceIds.length === 0) {
    throw new Error('Select at least one duplicate product to merge.');
  }

  return runWithTx(() => {
    const db = getDb();
    const allProducts = listLocalProducts();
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
        normProdKey(src.name) !== normProdKey(target.name)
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

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE local_products SET
        sku_code = ?, brand = ?, barcode = ?, default_pack = ?, selling_price = ?, cost_price = ?,
        notes = ?, supplier_aliases_json = ?, vending_aliases_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      mergedSkuCode,
      mergedBrand,
      mergedBarcode,
      mergedPack,
      mergedSellingPrice,
      mergedCostPrice,
      mergedNotes,
      JSON.stringify(mergedSupplierAliases),
      JSON.stringify(mergedVendingAliases),
      now,
      targetId,
    );

    let updatedReceiptsCount = 0;
    const receipts = listLocalReceipts();
    const updRecStmt = db.prepare('UPDATE local_receipts SET items_json = ?, updated_at = ? WHERE id = ?');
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
        updRecStmt.run(JSON.stringify(nextItems), now, rec.id);
      }
    }

    const vending = getLocalVendingWorkspace();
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
      saveLocalVendingRaw({ ...vending, mappings: nextMappings });
    }

    const delStmt = db.prepare('DELETE FROM local_products WHERE id = ?');
    removedIdSet.forEach((sid) => delStmt.run(sid));

    const updatedProducts = listLocalProducts();
    const updatedTarget = updatedProducts.find((p) => p.id === targetId) || target;
    const auditEntry = recordLocalAudit({
      user: actor.username,
      role: ROLE_LABELS[actor.role] || actor.role,
      category: 'DATA',
      action: 'Merged duplicate catalog products',
      status: 'WARNING',
      detail: `Merged ${removedIdSet.size} duplicate(s) into "${updatedTarget.name} (${updatedTarget.sizeLabel})" · updated ${updatedReceiptsCount} receipt(s)`,
    });

    return {
      target: updatedTarget,
      removedIds: [...removedIdSet],
      updatedReceiptsCount,
      products: updatedProducts,
      auditEntry,
    };
  });
}

export function saveLocalDismissedLegacyKeys(
  keys: string[],
  detail: string | undefined,
  actor: LocalUserRow,
): { dismissedLegacyKeys: string[]; auditEntry: AuditEntry } {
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
  setSettingRaw('legacy_import_dismissed', sanitizedKeys, actor.username);
  const auditEntry = recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'DATA',
    action: 'Updated dismissed legacy import items',
    status: 'SUCCESS',
    detail: detail || `Updated dismissed legacy import items (${sanitizedKeys.length} total)`,
  });
  return { dismissedLegacyKeys: sanitizedKeys, auditEntry };
}

// ===== Portable PC-to-PC Transfer & Atomic Snapshot =====
export function exportLocalTransferPackage(actor: LocalUserRow): LocalTransferPackage {
  const rawLogo = getSettingRaw('workspace_logo') as { dataUrl?: string } | null;
  const rawLegacy = getSettingRaw('legacy_import_dismissed');
  const pkg: LocalTransferPackage = {
    format: 'coop-mart-workspace-transfer',
    version: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: actor.username,
    config: getLocalConfig(),
    rbac: getLocalRbac(),
    raci: getLocalRaci(),
    logoSrc: typeof rawLogo?.dataUrl === 'string' ? rawLogo.dataUrl : '',
    reportPrefs: sanitizeReportPrefs(getSettingRaw('report_vending_prefs')).prefs,
    posTemplates: sanitizePosTemplates(getSettingRaw('pos_templates')),
    dailySettlements: sanitizeDailySettlements(getSettingRaw('daily_settlements')),
    dismissedLegacyKeys: Array.isArray(rawLegacy)
      ? rawLegacy.map((k) => String(k || '').trim()).filter(Boolean)
      : [],
    products: listLocalProducts(),
    receipts: listLocalReceipts(),
    statements: listLocalStatements(),
    vending: getLocalVendingWorkspace(),
    archives: listLocalArchives(),
  };

  recordLocalAudit({
    user: actor.username,
    role: ROLE_LABELS[actor.role] || actor.role,
    category: 'EXPORT',
    action: 'Exported workspace transfer package',
    status: 'SUCCESS',
    detail: `${pkg.products.length} SKU(s), ${pkg.receipts.length} receipt(s), ${pkg.statements.length} statement(s), ${pkg.vending.sales.length} POS row(s)`,
  });

  return pkg;
}

function remapProductRef(val: number | null | undefined, idMap: Map<number, number>): number | undefined {
  if (val == null || !Number.isFinite(val)) return undefined;
  return idMap.get(val) ?? val;
}

export function importLocalTransferPackage(
  rawPkg: unknown,
  mode: 'merge' | 'replace',
  actor: LocalUserRow,
): {
  mode: 'merge' | 'replace';
  summary: {
    products: number;
    receipts: number;
    statements: number;
    sales: number;
    archives: number;
  };
  auditEntry: AuditEntry;
} {
  if (!rawPkg || typeof rawPkg !== 'object' || Array.isArray(rawPkg)) {
    throw new Error('Invalid transfer package file.');
  }
  const src = rawPkg as Partial<LocalTransferPackage>;
  if (src.format !== 'coop-mart-workspace-transfer' || src.version !== 1) {
    throw new Error('Unrecognized transfer package format or version.');
  }

  return runWithTx(() => {
    const db = getDb();
    const now = new Date().toISOString();
    const idMap = new Map<number, number>();

    const incomingProducts = Array.isArray(src.products) ? src.products : [];
    const incomingReceipts = Array.isArray(src.receipts) ? src.receipts : [];
    const incomingStatements = Array.isArray(src.statements) ? src.statements : [];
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
    const incomingArchives = Array.isArray(src.archives) ? src.archives : [];

    if (mode === 'replace') {
      // Replace workspace data while keeping local_users private per PC
      if (src.config) setSettingRaw('app_config', mergeConfig(src.config), actor.username);
      if (src.rbac) setSettingRaw('rbac_matrix', mergeRbac(src.rbac), actor.username);
      if (src.raci) setSettingRaw('raci_matrix', mergeRaci(src.raci), actor.username);
      if (typeof src.logoSrc === 'string') {
        setSettingRaw('workspace_logo', { dataUrl: src.logoSrc }, actor.username);
      }
      if (src.reportPrefs) {
        setSettingRaw('report_vending_prefs', sanitizeReportPrefs(src.reportPrefs).prefs, actor.username);
      }
      if (Array.isArray(src.posTemplates)) {
        setSettingRaw('pos_templates', sanitizePosTemplates(src.posTemplates), actor.username);
      }
      if (Array.isArray(src.dailySettlements)) {
        setSettingRaw('daily_settlements', sanitizeDailySettlements(src.dailySettlements), actor.username);
      }
      if (Array.isArray(src.dismissedLegacyKeys)) {
        setSettingRaw(
          'legacy_import_dismissed',
          src.dismissedLegacyKeys.map((k) => String(k || '').trim()).filter(Boolean),
          actor.username,
        );
      }

      db.prepare('DELETE FROM local_products').run();
      const insProd = db.prepare(
        `INSERT INTO local_products (id, sku_code, name, size_label, brand, category_group, sub_category, uom, default_pack, selling_price, cost_price, min_stock, barcode, supplier_aliases_json, vending_aliases_json, active, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let nextSeqId = 1;
      for (const rawP of incomingProducts) {
        const clean = sanitizeCatalogProductInput(rawP);
        if (!clean.name) continue;
        const requestedId = Number(rawP.id);
        const assignedId = Number.isInteger(requestedId) && requestedId > 0 ? requestedId : nextSeqId++;
        if (assignedId >= nextSeqId) nextSeqId = assignedId + 1;
        idMap.set(Number(rawP.id || assignedId), assignedId);
        insProd.run(
          assignedId,
          clean.skuCode || '',
          clean.name,
          clean.sizeLabel || 'Standard',
          clean.brand || '',
          clean.categoryGroup || 'Other',
          clean.subCategory || 'Uncategorized',
          clean.uom || 'pcs',
          clean.defaultPack ?? null,
          clean.sellingPrice ?? null,
          clean.costPrice ?? null,
          clean.minStock ?? 5,
          clean.barcode || '',
          JSON.stringify(clean.supplierAliases || []),
          JSON.stringify(clean.vendingAliases || []),
          clean.active !== false ? 1 : 0,
          clean.notes || '',
          String(rawP.createdAt || now),
          String(rawP.updatedAt || now),
        );
      }

      db.prepare('DELETE FROM local_receipts').run();
      const insRec = db.prepare(
        `INSERT INTO local_receipts (id, sig, name, status, error, thumb, d_json, items_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      incomingReceipts.forEach((r, idx) => {
        const cleanThumb = typeof r.thumb === 'string' && r.thumb.length <= 290_000 ? r.thumb : '';
        insRec.run(
          Math.trunc(Number(r.id) || idx + 1),
          String(r.sig || `imp_${idx + 1}`).slice(0, 200),
          String(r.name || '').slice(0, 200),
          String(r.status || 'done'),
          String(r.error || '').slice(0, 500),
          cleanThumb,
          JSON.stringify(r.d || {}),
          JSON.stringify(Array.isArray(r.items) ? r.items : []),
          now,
        );
      });

      db.prepare('DELETE FROM local_statements').run();
      const insSt = db.prepare(
        `INSERT INTO local_statements (sig, bank, name, created_iso, created_source, meta_json, txns_json, validation_json, carry_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      incomingStatements.forEach((s, idx) => {
        const sig = String(s.sig || s.name || `stmt_${idx + 1}`).slice(0, 200);
        insSt.run(
          sig,
          String(s.bank || '').slice(0, 120),
          String(s.name || '').slice(0, 200),
          s.created ? new Date(s.created).toISOString().slice(0, 40) : null,
          String(s.createdSource || '').slice(0, 80),
          JSON.stringify(s.meta || {}),
          JSON.stringify(Array.isArray(s.txns) ? s.txns : []),
          JSON.stringify(s.validation || {}),
          s.carry ? JSON.stringify(s.carry) : null,
          now,
        );
      });

      saveLocalVendingRaw(incomingVending);

      db.prepare('DELETE FROM local_archives').run();
      const insArch = db.prepare(
        `INSERT INTO local_archives (label, period_start, period_end, receipts_count, statements_count, sales_count, receipts_json, statements_json, vending_json, archived_by_email, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const a of incomingArchives) {
        insArch.run(
          String(a.label || 'Imported Archive').slice(0, 120),
          String(a.periodStart || ''),
          String(a.periodEnd || ''),
          Number(a.receiptsCount || 0),
          Number(a.statementsCount || 0),
          Number(a.salesCount || 0),
          JSON.stringify(a.receipts || []),
          JSON.stringify(a.statements || []),
          JSON.stringify(a.vending || {}),
          String(a.archivedByEmail || actor.username),
          String(a.archivedAt || now),
        );
      }

      bumpLocalVersions(
        ['receipts', 'statements', 'vending', 'settlements', 'posTemplates', 'reportPrefs', 'config', 'products'],
        actor.username,
      );

      const auditEntry = recordLocalAudit({
        user: actor.username,
        role: ROLE_LABELS[actor.role] || actor.role,
        category: 'DATA',
        action: 'Imported transfer package (Replace)',
        status: 'WARNING',
        detail: `Replaced local workspace: ${incomingProducts.length} SKU(s), ${incomingReceipts.length} receipt(s), ${incomingStatements.length} statement(s), ${incomingVending.sales.length} POS row(s)`,
      });

      return {
        mode,
        summary: {
          products: incomingProducts.length,
          receipts: incomingReceipts.length,
          statements: incomingStatements.length,
          sales: incomingVending.sales.length,
          archives: incomingArchives.length,
        },
        auditEntry,
      };
    }

    // ===== MERGE MODE =====
    const existingProducts = listLocalProducts();
    const byKey = new Map<string, CatalogProduct>();
    const byBarcode = new Map<string, CatalogProduct>();
    const bySku = new Map<string, CatalogProduct>();
    existingProducts.forEach((p) => {
      byKey.set(`${normProdKey(p.name)}::${normProdKey(p.sizeLabel || 'Standard')}`, p);
      const bc = (p.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (bc.length >= 4) byBarcode.set(bc, p);
      const sku = normProdKey(p.skuCode || '');
      if (sku) bySku.set(sku, p);
    });

    const insProd = db.prepare(
      `INSERT INTO local_products (sku_code, name, size_label, brand, category_group, sub_category, uom, default_pack, selling_price, cost_price, min_stock, barcode, supplier_aliases_json, vending_aliases_json, active, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updProd = db.prepare(
      `UPDATE local_products SET sku_code = ?, brand = ?, barcode = ?, supplier_aliases_json = ?, vending_aliases_json = ?, updated_at = ? WHERE id = ?`,
    );

    let mergedProdCount = 0;
    for (const rawP of incomingProducts) {
      const clean = sanitizeCatalogProductInput(rawP);
      if (!clean.name) continue;
      const sizeLabel = clean.sizeLabel || 'Standard';
      const key = `${normProdKey(clean.name)}::${normProdKey(sizeLabel)}`;
      const bc = (clean.barcode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const sku = normProdKey(clean.skuCode || '');
      const match =
        (bc.length >= 4 ? byBarcode.get(bc) : undefined) ||
        (sku ? bySku.get(sku) : undefined) ||
        byKey.get(key);

      if (match) {
        if (rawP.id) idMap.set(Number(rawP.id), match.id);
        const nextSup = mergeAliasLists(match.supplierAliases, clean.supplierAliases || []);
        const nextVend = mergeAliasLists(match.vendingAliases, clean.vendingAliases || []);
        updProd.run(
          match.skuCode || clean.skuCode || '',
          match.brand || clean.brand || '',
          match.barcode || clean.barcode || '',
          JSON.stringify(nextSup),
          JSON.stringify(nextVend),
          now,
          match.id,
        );
      } else {
        const res = insProd.run(
          clean.skuCode || '',
          clean.name,
          sizeLabel,
          clean.brand || '',
          clean.categoryGroup || 'Other',
          clean.subCategory || 'Uncategorized',
          normalizeUom(clean.uom),
          clean.defaultPack ?? null,
          clean.sellingPrice ?? null,
          clean.costPrice ?? null,
          clean.minStock ?? 5,
          clean.barcode || '',
          JSON.stringify(clean.supplierAliases || []),
          JSON.stringify(clean.vendingAliases || []),
          clean.active !== false ? 1 : 0,
          clean.notes || '',
          String(rawP.createdAt || now),
          now,
        );
        const newId = Number(res.lastInsertRowid);
        if (rawP.id) idMap.set(Number(rawP.id), newId);
        const created: CatalogProduct = {
          id: newId,
          skuCode: clean.skuCode || '',
          name: clean.name,
          sizeLabel,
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
          createdAt: now,
          updatedAt: now,
        };
        byKey.set(key, created);
        if (bc.length >= 4) byBarcode.set(bc, created);
        if (sku) bySku.set(sku, created);
        mergedProdCount += 1;
      }
    }

    // Merge receipts by signature
    const existingReceipts = listLocalReceipts();
    const existingRecSigs = new Set(existingReceipts.map((r) => r.sig).filter(Boolean));
    let nextRecId = existingReceipts.reduce((m, r) => Math.max(m, Number(r.id || 0)), 0) + 1;
    const insRec = db.prepare(
      `INSERT INTO local_receipts (id, sig, name, status, error, thumb, d_json, items_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let addedRecCount = 0;
    for (const r of incomingReceipts) {
      const sig = String(r.sig || '').trim();
      if (sig && existingRecSigs.has(sig)) continue;
      const assignedId = nextRecId++;
      if (sig) existingRecSigs.add(sig);
      const remappedItems = (Array.isArray(r.items) ? r.items : []).map((it) => ({
        ...it,
        catalogProductId: remapProductRef(it.catalogProductId, idMap),
        breakdown: it.breakdown?.map((b) => ({
          ...b,
          catalogProductId: remapProductRef(b.catalogProductId, idMap),
        })),
      }));
      const cleanThumb = typeof r.thumb === 'string' && r.thumb.length <= 290_000 ? r.thumb : '';
      insRec.run(
        assignedId,
        sig || `merge_${assignedId}`,
        String(r.name || '').slice(0, 200),
        String(r.status || 'done'),
        String(r.error || '').slice(0, 500),
        cleanThumb,
        JSON.stringify(r.d || {}),
        JSON.stringify(remappedItems),
        now,
      );
      addedRecCount += 1;
    }

    // Merge statements by signature
    const existingStatements = listLocalStatements();
    const existingStSigs = new Set(existingStatements.map((s) => s.sig || s.name));
    const insSt = db.prepare(
      `INSERT INTO local_statements (sig, bank, name, created_iso, created_source, meta_json, txns_json, validation_json, carry_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let addedStCount = 0;
    for (const s of incomingStatements) {
      const sig = String(s.sig || s.name || '').slice(0, 200);
      if (!sig || existingStSigs.has(sig)) continue;
      existingStSigs.add(sig);
      insSt.run(
        sig,
        String(s.bank || '').slice(0, 120),
        String(s.name || '').slice(0, 200),
        s.created ? new Date(s.created).toISOString().slice(0, 40) : null,
        String(s.createdSource || '').slice(0, 80),
        JSON.stringify(s.meta || {}),
        JSON.stringify(Array.isArray(s.txns) ? s.txns : []),
        JSON.stringify(s.validation || {}),
        s.carry ? JSON.stringify(s.carry) : null,
        now,
      );
      addedStCount += 1;
    }

    // Merge vending sales, purchases, mappings, stockEdits, batches
    const curVend = getLocalVendingWorkspace();
    const saleKey = (r: VendingWorkspaceData['sales'][number]) =>
      r.rowHash ||
      `${r.dateIso}|${r.machine}|${r.productRaw}|${r.qty}|${r.sales}|${r.payment}|${r.status}`;
    const salesMap = new Map<string, VendingWorkspaceData['sales'][number]>();
    curVend.sales.forEach((s) => salesMap.set(saleKey(s), s));
    let addedSalesCount = 0;
    for (const s of incomingVending.sales) {
      const k = saleKey(s);
      if (!salesMap.has(k)) {
        salesMap.set(k, s);
        addedSalesCount += 1;
      }
    }

    const remappedMappings: Record<string, string> = {};
    for (const [k, v] of Object.entries(incomingVending.mappings || {})) {
      if (typeof v === 'string' && v.startsWith('__cat__:')) {
        const oldId = Number(v.slice('__cat__:'.length));
        remappedMappings[k] = `__cat__:${idMap.get(oldId) ?? oldId}`;
      } else if (typeof v === 'string' && v.startsWith('cat:')) {
        const oldId = Number(v.slice('cat:'.length));
        remappedMappings[k] = `cat:${idMap.get(oldId) ?? oldId}`;
      } else {
        remappedMappings[k] = v;
      }
    }

    const remappedStockEdits: VendingWorkspaceData['stockEdits'] = {};
    for (const [k, edit] of Object.entries(incomingVending.stockEdits || {})) {
      remappedStockEdits[k] = {
        ...edit,
        catalogProductId: remapProductRef(edit.catalogProductId, idMap),
      };
    }

    const batchMap = new Map<string, PosImportBatch>();
    (curVend.posImportBatches || []).forEach((b) => batchMap.set(b.id, b));
    (incomingVending.posImportBatches || []).forEach((b) => {
      if (!batchMap.has(b.id)) batchMap.set(b.id, b);
    });

    const purchSeen = new Set(
      curVend.filePurchases.map((p) => `${p.source}|${p.dateIso}|${p.supplier}|${p.item}|${p.units}|${p.amount}`),
    );
    const mergedPurchases = [...curVend.filePurchases];
    for (const p of incomingVending.filePurchases) {
      const k = `${p.source}|${p.dateIso}|${p.supplier}|${p.item}|${p.units}|${p.amount}`;
      if (!purchSeen.has(k)) {
        purchSeen.add(k);
        mergedPurchases.push(p);
      }
    }

    saveLocalVendingRaw({
      sales: Array.from(salesMap.values()),
      filePurchases: mergedPurchases,
      mappings: { ...remappedMappings, ...curVend.mappings },
      stockEdits: { ...remappedStockEdits, ...curVend.stockEdits },
      posImportBatches: Array.from(batchMap.values()),
    });

    // Merge templates, settlements, reportPrefs
    const curTpls = sanitizePosTemplates(getSettingRaw('pos_templates'));
    const tplMap = new Map(curTpls.map((t) => [t.id || t.name.toLowerCase(), t]));
    for (const t of sanitizePosTemplates(src.posTemplates)) {
      const k = t.id || t.name.toLowerCase();
      if (!tplMap.has(k)) tplMap.set(k, t);
    }
    setSettingRaw('pos_templates', Array.from(tplMap.values()), actor.username);

    const curSets = sanitizeDailySettlements(getSettingRaw('daily_settlements'));
    const setMap = new Map(curSets.map((s) => [`${s.dateIso}::${s.counter}`, s]));
    for (const s of sanitizeDailySettlements(src.dailySettlements)) {
      const k = `${s.dateIso}::${s.counter}`;
      if (!setMap.has(k)) setMap.set(k, s);
    }
    setSettingRaw('daily_settlements', Array.from(setMap.values()), actor.username);

    const curPrefs = sanitizeReportPrefs(getSettingRaw('report_vending_prefs')).prefs;
    const incPrefs = sanitizeReportPrefs(src.reportPrefs).prefs;
    const ruleMap = new Map(curPrefs.keywordRules.map((r) => [r.id || r.keyword, r]));
    for (const r of incPrefs.keywordRules) {
      const k = r.id || r.keyword;
      if (!ruleMap.has(k)) ruleMap.set(k, r);
    }
    setSettingRaw(
      'report_vending_prefs',
      {
        productOverrides: { ...incPrefs.productOverrides, ...curPrefs.productOverrides },
        keywordRules: Array.from(ruleMap.values()),
        monthlyExpenses: { ...incPrefs.monthlyExpenses, ...curPrefs.monthlyExpenses },
      },
      actor.username,
    );

    if (Array.isArray(src.dismissedLegacyKeys) && src.dismissedLegacyKeys.length > 0) {
      const curDismissed = getSettingRaw('legacy_import_dismissed');
      const curList = Array.isArray(curDismissed)
        ? curDismissed.map((k) => String(k || '').trim()).filter(Boolean)
        : [];
      const mergedDismissed = Array.from(
        new Set([
          ...curList,
          ...src.dismissedLegacyKeys.map((k) => String(k || '').trim()).filter(Boolean),
        ]),
      );
      setSettingRaw('legacy_import_dismissed', mergedDismissed, actor.username);
    }

    // Merge archives (dedup by label + periodStart + periodEnd + archivedAt)
    const curArch = listLocalArchives();
    const archKeys = new Set(
      curArch.map((a) => `${a.label}|${a.periodStart}|${a.periodEnd}|${a.archivedAt}`),
    );
    const insArch = db.prepare(
      `INSERT INTO local_archives (label, period_start, period_end, receipts_count, statements_count, sales_count, receipts_json, statements_json, vending_json, archived_by_email, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let addedArchCount = 0;
    for (const a of incomingArchives) {
      const k = `${a.label}|${a.periodStart}|${a.periodEnd}|${a.archivedAt}`;
      if (archKeys.has(k)) continue;
      archKeys.add(k);
      insArch.run(
        String(a.label || 'Imported Archive').slice(0, 120),
        String(a.periodStart || ''),
        String(a.periodEnd || ''),
        Number(a.receiptsCount || 0),
        Number(a.statementsCount || 0),
        Number(a.salesCount || 0),
        JSON.stringify(a.receipts || []),
        JSON.stringify(a.statements || []),
        JSON.stringify(a.vending || {}),
        String(a.archivedByEmail || actor.username),
        String(a.archivedAt || now),
      );
      addedArchCount += 1;
    }

    bumpLocalVersions(
      ['receipts', 'statements', 'vending', 'settlements', 'posTemplates', 'reportPrefs', 'products'],
      actor.username,
    );

    const auditEntry = recordLocalAudit({
      user: actor.username,
      role: ROLE_LABELS[actor.role] || actor.role,
      category: 'DATA',
      action: 'Imported transfer package (Add & Merge)',
      status: 'SUCCESS',
      detail: `Added ${mergedProdCount} SKU(s), ${addedRecCount} receipt(s), ${addedStCount} statement(s), ${addedSalesCount} POS row(s), ${addedArchCount} archive(s)`,
    });

    return {
      mode,
      summary: {
        products: mergedProdCount,
        receipts: addedRecCount,
        statements: addedStCount,
        sales: addedSalesCount,
        archives: addedArchCount,
      },
      auditEntry,
    };
  });
}

export function createAtomicSqliteSnapshot(): string {
  const db = getDb();
  const dataDir = getLocalDataDir();
  const fileName = `snapshot_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.db`;
  const targetPath = path.resolve(dataDir, fileName);
  if (!targetPath.startsWith(dataDir + path.sep)) {
    throw new Error('Invalid snapshot path.');
  }
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }
  const escaped = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  return targetPath;
}
