export type ThemeMode = 'light' | 'dark' | 'system';
export type AccentTheme = 'teal' | 'komas' | 'blue' | 'indigo' | 'amber' | 'slate';

export type TabId = 'pos' | 'posSales' | 'receipts' | 'products' | 'statements' | 'vending' | 'stock' | 'match' | 'reports' | 'backup' | 'setup' | 'admin';

export type RoleId = 'superadmin' | 'admin' | 'manager' | 'staff' | 'viewer' | 'guest';

export type AdminSubTab = 'cfg' | 'users' | 'rbac' | 'setup' | 'backup' | 'audit' | 'kb';

export type PermissionId =
  | 'tab.pos'
  | 'tab.posSales'
  | 'tab.receipts'
  | 'tab.products'
  | 'tab.statements'
  | 'tab.vending'
  | 'tab.stock'
  | 'tab.match'
  | 'tab.reports'
  | 'tab.backup'
  | 'tab.setup'
  | 'tab.admin'
  | 'act.edit'
  | 'act.manageProducts'
  | 'act.export'
  | 'act.delete'
  | 'act.manageUsers'
  | 'act.manageRbac'
  | 'act.viewAudit'
  | 'act.exportAudit'
  | 'act.clearAudit'
  | 'act.manageConfig'
  | 'act.resetWorkspace'
  | 'tab.kb';

export type RaciCode = 'A' | 'R' | 'C' | 'I' | '-';

export type RaciModuleId =
  | 'mod.pos'
  | 'mod.posSales'
  | 'mod.receipts'
  | 'mod.products'
  | 'mod.statements'
  | 'mod.vending'
  | 'mod.stock'
  | 'mod.match'
  | 'mod.reports'
  | 'mod.config'
  | 'mod.users'
  | 'mod.rbac'
  | 'mod.setup'
  | 'mod.backup'
  | 'mod.audit'
  | 'mod.reset'
  | 'mod.kb';

export type RaciMatrix = Record<RaciModuleId, Record<RoleId, RaciCode>>;

export interface UserAccount {
  id: string;
  username: string;
  name: string;
  role: RoleId;
  active: boolean;
  salt?: string;
  hash?: string;
  lastLogin: string | null;
  failedCount?: number;
  lockedUntil?: number | null;
  createdAt: string;
}

export interface SessionState {
  userId: string;
  username: string;
  name: string;
  role: RoleId;
  loginAt: number;
  lastActivity: number;
  remember: boolean;
}

export type AuditCategory = 'AUTH' | 'RBAC' | 'CONFIG' | 'DATA' | 'EXPORT' | 'SECURITY';
export type AuditStatus = 'SUCCESS' | 'DENIED' | 'WARNING';

export interface AuditEntry {
  id: string;
  ts: string;
  user: string;
  role: string;
  category: AuditCategory;
  action: string;
  status: AuditStatus;
  detail: string;
}

export interface AppConfig {
  appName: string;
  theme: ThemeMode;
  themeEnabled: boolean;
  accentTheme: AccentTheme;
  defaultTab: TabId;
  envLabel: string;
  currency: string;
  timeoutMins: number;
  maxFail: number;
  lockMins: number;
  minPwLen: number;
  auditCap: number;
  logExports: boolean;
  logDenied: boolean;
  posCounterName?: string;
  posReceiptFooter?: string;
  posDuitNowQr?: string;
  posAutoKickDrawer?: boolean;
  posBaudRate?: number;
}

export type RbacMatrix = Record<RoleId, Record<PermissionId, boolean>>;

// --- Receipts ---
export interface BrandRule {
  k: string;
  n: string;
}

export interface MemoryItem {
  name: string;
  code?: string;
  brand?: string;
  size?: string;
  pack?: number;
  desc?: string;
}

export type UomUnit = 'pcs' | 'pack' | 'box' | 'kg' | 'g' | 'L';

export type StockAdjustmentReason =
  | 'Stock Take Variance'
  | 'Damaged'
  | 'Expired'
  | 'Wastage/Spoilage'
  | 'Internal Co-op Use'
  | 'Shrinkage/Loss';

export interface StockAdjustmentLogEntry {
  id: string;
  ts: string;
  delta: number;
  reason: StockAdjustmentReason;
  note: string;
  user?: string;
}

export interface ReceiptItemBreakdown {
  catalogProductId?: number | null;
  name: string;
  variant?: string;
  size?: string;
  units: number;
}

export interface ReceiptItem {
  catalogProductId?: number | null;
  code: string;
  name: string;
  qty: number | null;
  unit: number | null;
  amount: number | null;
  pack: number | null;
  packAuto: boolean;
  uom?: UomUnit | string;
  size?: string;
  sizeAuto?: boolean;
  desc: string;
  brand: string;
  brandAuto: boolean;
  breakdown?: ReceiptItemBreakdown[];
}

export interface ReceiptHeader {
  docType?: 'invoice' | 'credit_note';
  supplier: string;
  regNo: string;
  branch: string;
  receiptNo: string;
  date: string;
  time: string;
  payment: string;
  totalQty: number | null;
  subtotal: number | null;
  discount: number | null;
  tax: number | null;
  rounding: number | null;
  total: number | null;
  cash: number | null;
  change: number | null;
  notes: string;
}

export interface ReceiptRecord {
  id: number;
  name: string;
  sig: string;
  status: 'queued' | 'reading' | 'done' | 'error';
  error: string;
  thumb: string;
  full: string;
  blobs: Blob[];
  d: ReceiptHeader;
  items: ReceiptItem[];
}

// --- Bank Statements ---
export interface CategoryRule {
  k: string;
  c: string;
}

export interface BankTxn {
  page: number;
  dateStr: string;
  date: Date;
  branchCode: string;
  branch: string;
  mnemonic: string;
  isQR: boolean;
  debit: number;
  credit: number;
  balance: number;
  details: string[];
  category?: string;
  check?: string;
}

export interface BankValidation {
  count: number;
  sumCredit: number;
  sumDebit: number;
  nCredit: number;
  nDebit: number;
  opening: number;
  closing: number;
  balanceErrors: number;
  unparsed: string[];
  footer: {
    creditAmt?: number;
    creditCnt?: number;
    debitAmt?: number;
    debitCnt?: number;
    endBal?: number;
  };
  creditAmtOK: boolean | null;
  creditCntOK: boolean | null;
  debitAmtOK: boolean | null;
  debitCntOK: boolean | null;
  endBalOK: boolean | null;
  begBalKnown: boolean;
}

export interface BankStatementMeta {
  bank: string;
  bankPrinted?: string;
  accountNo: string;
  currency: string;
  product: string;
  accountName: string;
  printed: string;
  printedDate: Date | null;
  dateLabel: string;
  branch?: string;
  notes: string[];
}

export interface BankStatementResult {
  sig: string;
  bank: string;
  name: string;
  created: Date | null;
  createdSource: string;
  meta: BankStatementMeta;
  txns: BankTxn[];
  validation: BankValidation;
  carry: {
    ok: boolean;
    prev: number;
    prevName: string;
  } | null;
}

// --- POS Sales & Stock Ledger ---
export type PosFormatType = 'auto' | 'aggregated' | 'transaction';

export interface PosColumnMap {
  dateCol: string;
  counterCol: string;
  barcodeCol: string;
  skuCodeCol: string;
  itemNameCol: string;
  posCategoryCol: string;
  qtyCol: string;
  unitPriceCol: string;
  discountCol: string;
  netSalesCol: string;
  grossAmountCol: string;
  paymentCol: string;
  statusCol: string;
  priceIsLineTotal?: boolean;
}

export interface PosTemplate {
  id: string;
  name: string;
  format: PosFormatType;
  defaultCounter: string;
  columnMap: PosColumnMap;
  updatedAt: string;
}

export interface PosImportBatch {
  id: string;
  fileName: string;
  fileHash: string;
  importedAt: string;
  templateName: string;
  rowCount: number;
  skippedDuplicateRows: number;
  dateMin: string;
  dateMax: string;
  printedTotalQty?: number;
  printedTotalSales?: number;
  importedTotalQty?: number;
  importedNetSales?: number;
  printedTotalDiff?: number;
}

export type VersionDomain =
  | 'receipts'
  | 'statements'
  | 'vending'
  | 'settlements'
  | 'posTemplates'
  | 'reportPrefs'
  | 'config'
  | 'products';

export interface WorkspaceVersions {
  receipts: string;
  statements: string;
  vending: string;
  settlements: string;
  posTemplates: string;
  reportPrefs: string;
  config: string;
  products: string;
  updatedBy: Partial<Record<VersionDomain, string>>;
}

export interface VendingSaleRow {
  machine: string; // Counter / Outlet label (kept as 'machine' for backward data compatibility)
  productRaw: string;
  productClean: string;
  barcode?: string;
  skuCode?: string;
  posCategory?: string;
  dateIso: string; // YYYY-MM-DD
  timeStr?: string; // HH:MM:SS (recorded by Own POS or manually entered)
  hour: number;
  dow: number; // 0-6
  qty: number;
  price: number;
  grossAmount?: number;
  discount?: number;
  sales: number;
  machineCost: number;
  payment: string;
  status: string;
  refunded: boolean;
  isVoid?: boolean;
  isReturn?: boolean;
  priceSource?: 'pos' | 'catalog' | 'manual' | 'missing';
  sourceType?: 'pos_counter' | 'imported';
  notes?: string;
  importBatchId?: string;
  rowHash?: string;
}

export interface PurchaseLine {
  source: string;
  dateIso: string;
  supplier: string;
  item: string;
  units: number;
  costPerUnit: number | null;
  amount: number | null;
  docType?: 'invoice' | 'credit_note';
  barcode?: string;
  uom?: string;
}

export interface VendingStockEdit {
  catalogProductId?: number | null;
  opening?: number;
  carriedOpening?: number;
  adjustment?: number;
  adjustmentReason?: StockAdjustmentReason;
  adjustNote?: string;
  adjustmentLogs?: StockAdjustmentLogEntry[];
  productName?: string;
  sizeLabel?: string;
  unitCost?: number;
  counted?: number;
  productOverride?: string;
  sizeOverride?: string;
}

export interface VendingWorkspaceData {
  sales: VendingSaleRow[];
  filePurchases: PurchaseLine[];
  mappings: Record<string, string>;
  stockEdits: Record<string, VendingStockEdit>;
  posImportBatches?: PosImportBatch[];
}

export interface DailyReportColumnMap {
  dateCol: string;
  counterCol: string;
  grossSalesCol: string;
  discountCol: string;
  taxCol: string;
  netSalesCol: string;
  cashCol: string;
  qrCol: string;
  cardCol: string;
  otherCol: string;
  bankedInCol: string;
  floatCol: string;
  txnCountCol: string;
  notesCol: string;
}

export interface DailyZReadSettlement {
  id: string;
  dateIso: string; // YYYY-MM-DD
  counter: string;
  openingFloat: number;
  reportedGrossSales?: number;
  reportedDiscount?: number;
  reportedTax?: number;
  reportedNetSales?: number;
  posCashSales: number;
  posQrSales: number;
  posCardSales: number;
  posOtherSales: number;
  cashBankedIn: number;
  txnCount?: number;
  sourceFileName?: string;
  notes: string;
  recordedBy: string;
  updatedAt: string;
}

export interface WorkspaceArchiveRecord {
  id: number;
  label: string;
  periodStart: string;
  periodEnd: string;
  receiptsCount: number;
  statementsCount: number;
  salesCount: number;
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  statements: BankStatementResult[];
  vending: VendingWorkspaceData;
  archivedByEmail: string;
  archivedAt: string;
}

// --- Reports Retail Analytics & Categorization ---
export type ProductCategoryGroup =
  | 'Beverages'
  | 'Snacks'
  | 'Groceries'
  | 'Fresh & Frozen'
  | 'Household'
  | 'Personal Care'
  | 'Stationery'
  | 'Other';

export type ProductSubCategory =
  | 'Carbonated Soft Drinks'
  | 'Isotonic & Energy'
  | 'Dairy & Chocolate Milk'
  | 'Coffee & Tea'
  | 'Asian / Herbal & Soy'
  | 'Water & Juices'
  | 'Snacks & Chips (Jajan)'
  | 'Chocolate & Candy Bars'
  | 'Biscuits & Wafers'
  | 'Bakery & Bread'
  | 'Instant & Cup Meals'
  | 'Rice, Grains & Pasta'
  | 'Cooking Oil & Condiments'
  | 'Canned & Jarred Goods'
  | 'Dry Goods & Spreads'
  | 'Fresh Produce & Eggs'
  | 'Chilled Dairy & Yogurt'
  | 'Frozen Foods & Ice Cream'
  | 'Ready-to-Eat & Deli'
  | 'Cleaning & Laundry'
  | 'Paper & Disposables'
  | 'Home & Kitchen Supplies'
  | 'Oral & Bath Care'
  | 'Skin, Hair & Hygiene'
  | 'Writing & School Supplies'
  | 'Office & Paper Goods'
  | 'Uncategorized';

export interface ReportCategorySelection {
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
}

export interface ReportKeywordRule {
  id: string;
  keyword: string;
  group: ProductCategoryGroup;
  subCategory: ProductSubCategory;
}

export interface ReportMonthlyExpense {
  rent: number;
  electricity: number;
  telemetry: number; // POS & Internet
  restockTransport: number; // Restock & Delivery
  staffCost?: number; // Staff Cost / Payroll
  marketingCost?: number; // Marketing & Promo Cost
  other: number; // Maintenance / Other OPEX
  note?: string;
  capex?: number; // Capital Expenditure (Equipment / Renovation / Hardware)
  capexNote?: string;
}

export interface ReportVendingPrefs {
  productOverrides: Record<string, ReportCategorySelection>;
  keywordRules: ReportKeywordRule[];
  monthlyExpenses: Record<string, ReportMonthlyExpense>;
}

// --- Master Product Catalog ---
export interface CatalogProduct {
  id: number;
  skuCode: string;
  name: string;
  sizeLabel: string;
  brand: string;
  categoryGroup: ProductCategoryGroup;
  subCategory: ProductSubCategory;
  uom: UomUnit;
  defaultPack: number | null;
  sellingPrice: number | null;
  costPrice: number | null;
  minStock: number;
  barcode: string;
  supplierAliases: string[];
  vendingAliases: string[];
  active: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export type CatalogProductUpdateField =
  | 'skuCode'
  | 'name'
  | 'sizeLabel'
  | 'brand'
  | 'categoryGroup'
  | 'subCategory'
  | 'uom'
  | 'defaultPack'
  | 'sellingPrice'
  | 'costPrice'
  | 'minStock'
  | 'barcode'
  | 'supplierAliases'
  | 'vendingAliases'
  | 'active'
  | 'notes';

export interface CatalogProductInput {
  id?: number;
  providedFields?: CatalogProductUpdateField[];
  skuCode?: string;
  name: string;
  sizeLabel?: string;
  brand?: string;
  categoryGroup?: ProductCategoryGroup;
  subCategory?: ProductSubCategory;
  uom?: UomUnit;
  defaultPack?: number | null;
  sellingPrice?: number | null;
  costPrice?: number | null;
  minStock?: number;
  barcode?: string;
  supplierAliases?: string[];
  vendingAliases?: string[];
  active?: boolean;
  notes?: string;
}

// --- AI Provider ---
export type AiProviderId = 'anthropic' | 'openai' | 'gemini';

// --- Full Workspace Database Backup & Transfer Package ---
export interface WorkspaceDatabaseBackupPayload {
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

