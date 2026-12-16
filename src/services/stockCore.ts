import type {
  CatalogProduct,
  PurchaseLine,
  ReceiptItem,
  ReceiptItemBreakdown,
  ReceiptRecord,
  StockAdjustmentLogEntry,
  StockAdjustmentReason,
  UomUnit,
  VendingSaleRow,
  VendingStockEdit,
  VendingWorkspaceData,
} from '../types/app.ts';
import { WASTAGE_SHRINKAGE_REASONS, normalizeUom } from './retailTaxonomy.ts';

export type StockStatus = 'in_stock' | 'low' | 'sold_out' | 'oversold';

export interface StockPurchaseDetail {
  rawKey: string;
  rawName: string;
  dateIso: string;
  supplier: string;
  receiptNo: string;
  source: string;
  code: string;
  brand: string;
  desc: string;
  uom: UomUnit;
  docType: 'invoice' | 'credit_note';
  qty: number | null;
  pack: number | null;
  units: number;
  unitCost: number | null;
  amount: number | null;
  receiptId?: number;
  receiptItemIdx?: number;
  catalogProductId?: number | null;
  explicitProduct?: string;
  explicitVariant?: string;
  explicitSize?: string;
  parentRawName?: string;
  isBreakdown?: boolean;
}

export interface StockSaleLink {
  productClean: string;
  unitsSold: number;
  salesTotal: number;
  matchSource: 'confirmed' | 'vending_map' | 'auto';
}

export interface StockSkuRow {
  skuKey: string;
  catalogProductId?: number | null;
  skuCode: string;
  uom: UomUnit;
  productKey: string;
  sizeKey: string;
  productName: string;
  sizeLabel: string;
  brands: string[];
  codes: string[];
  suppliers: string[];
  rawNormKeys: string[];
  opening: number;
  adjustment: number;
  adjustmentReason?: StockAdjustmentReason;
  adjustNote: string;
  adjustmentLogs: StockAdjustmentLogEntry[];
  wastageUnits: number;
  wastageCost: number;
  bought: number;
  returnedUnits: number;
  available: number;
  sold: number;
  oldStockSold: number;
  inStock: number;
  minStock: number;
  suggestedReorderQty: number;
  counted: number | '';
  diff: number | '';
  avgUnitCost: number | null;
  latestUnitCost: number | null;
  prevUnitCost: number | null;
  costChangePct: number | null;
  priceIncreaseAlert: boolean;
  lastSupplier: string;
  lastPurchaseDate: string;
  sellingPrice: number | null;
  catalogCostPrice: number | null;
  stockValue: number | null;
  totalPurchaseAmount: number;
  purchaseCount: number;
  isManualOnly: boolean;
  status: StockStatus;
  purchaseLines: StockPurchaseDetail[];
  salesLinks: StockSaleLink[];
}

export interface SaleReconcileRow {
  productClean: string;
  sampleRaw: string;
  barcode?: string;
  skuCode?: string;
  unitsSold: number;
  salesAmount: number;
  lastSaleDate: string;
  matchedSkuKey: string;
  matchedSkuLabel: string;
  matchSource: 'confirmed' | 'vending_map' | 'auto' | 'ignored' | 'unmatched';
  skuInStock: number | null;
}

export interface StockReconciliationResult {
  skus: StockSkuRow[];
  saleMatches: SaleReconcileRow[];
  totals: {
    uniqueSkus: number;
    purchaseLineCount: number;
    totalPurchasedUnits: number;
    totalOpeningUnits: number;
    totalAdjustmentUnits: number;
    totalWastageUnits: number;
    totalWastageCost: number;
    totalSoldUnits: number;
    totalOldStockSold: number;
    unmatchedSoldUnits: number;
    totalInStockUnits: number;
    totalStockValue: number;
    soldOutCount: number;
    lowStockCount: number;
    oversoldCount: number;
    reorderAlertCount: number;
    priceIncreaseCount: number;
    unmatchedSaleProducts: number;
  };
}

export const SKU_MAP_PREFIX = '__sku__:';
export const RAW_OVERRIDE_PREFIX = '__raw__:';
export const IGNORE_SKU_VALUE = '__IGNORE__';
export const CAT_MAP_PREFIX = '__cat__:';
export const CAT_SKU_PREFIX = 'cat:';
const OLD_STOCK_MARKER = '__OLD_STOCK__';

const UNIT_WEIGHT_OR_VOL_RE = /(\d+(?:\.\d+)?)\s*(ML|L|KG|GM|G|OZ)\b/gi;

const round2 = (n: number): number => Math.round(n * 100) / 100;

function normKey(name: string): string {
  return String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function isFailedSale(r: VendingSaleRow): boolean {
  if (r.isVoid) return true;
  if (/void|fail|error|cancel|unsuccess|not\s*dispens/i.test(r.status || '')) return true;
  if (!r.isReturn && r.qty >= 0 && /refund/i.test(r.status || '')) return true;
  return false;
}

const hasItem = (i: ReceiptItem): boolean =>
  !!(i.name || i.qty != null || i.unit != null || i.amount != null);

const packOK = (i: ReceiptItem): boolean => i.pack != null && i.pack > 0;

const totalUnits = (i: ReceiptItem): number | null =>
  i.qty != null && packOK(i) && i.pack != null
    ? Math.round(Math.abs(i.qty) * i.pack * 1000) / 1000
    : null;

const costPerUnit = (i: ReceiptItem): number | null => {
  const u = totalUnits(i);
  if (!u || u <= 0) return null;
  const a =
    i.amount != null
      ? Math.abs(i.amount)
      : i.unit != null && i.qty != null
        ? Math.abs(i.qty * i.unit)
        : null;
  return a == null ? null : Math.round((a / u) * 10000) / 10000;
};

const breakdownTargetUnits = (i: ReceiptItem): number => {
  const tu = totalUnits(i);
  if (tu != null && tu > 0) return tu;
  return i.qty != null && Math.abs(i.qty) > 0 ? Math.round(Math.abs(i.qty) * 1000) / 1000 : 0;
};

const hasBreakdown = (i: ReceiptItem): boolean =>
  Array.isArray(i.breakdown) &&
  i.breakdown.some((b) => b.name.trim() !== '' && Number(b.units) > 0);

function formatBreakdownProductName(b: ReceiptItemBreakdown): string {
  const name = String(b.name || '').trim();
  const variant = String(b.variant || '').trim();
  if (!variant) return name;
  if (name.toLowerCase().includes(variant.toLowerCase())) return name;
  return `${name} - ${variant}`;
}

function dedupPurchases(lines: PurchaseLine[]): PurchaseLine[] {
  const seen = new Set<string>();
  const out: PurchaseLine[] = [];
  for (const p of lines) {
    const k = `${p.dateIso}|${normKey(p.supplier)}|${normKey(p.item)}|${p.units}|${p.amount ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

export function normalizeSizeDisplay(
  numStr: string,
  unitRaw: string,
): {
  sizeLabel: string;
  sizeKey: string;
} {
  const num = parseFloat(numStr);
  const cleanNum = Number.isFinite(num)
    ? String(num)
    : numStr.trim();
  const uUpper = unitRaw.toUpperCase() === 'GM' ? 'G' : unitRaw.toUpperCase();
  const displayUnit = uUpper === 'L' ? 'L' : uUpper.toLowerCase();
  return {
    sizeLabel: `${cleanNum}${displayUnit}`,
    sizeKey: `${cleanNum}${uUpper}`,
  };
}

export function extractSizeWeight(
  name: string,
  desc = '',
): { sizeLabel: string; sizeKey: string } {
  const tryText = (raw: string): { sizeLabel: string; sizeKey: string } | null => {
    const s = String(raw || '')
      .toUpperCase()
      .replace(/×/g, 'X')
      .replace(/(\d)O(?=\d|G\b|ML\b|KG\b)/g, '$10');
    if (!s.trim()) return null;

    const matches = [...s.matchAll(UNIT_WEIGHT_OR_VOL_RE)];
    if (matches.length > 0) {
      const last = matches[matches.length - 1];
      return normalizeSizeDisplay(last[1], last[2]);
    }

    const packVol = s.match(
      /\b\d+\s*[X*]\s*(100|125|150|180|200|225|240|250|275|300|320|325|330|350|375|400|450|500|600|750)\b(?!\s*[X*])/,
    );
    if (packVol) {
      return normalizeSizeDisplay(packVol[1], 'ML');
    }

    return null;
  };

  return (
    tryText(name) ||
    tryText(desc) || {
      sizeLabel: 'Standard',
      sizeKey: 'STANDARD',
    }
  );
}

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .replace(/\b([a-z0-9])/g, (c) => c.toUpperCase())
    .trim();
}

export function cleanProductForStock(rawName: string): {
  productName: string;
  productKey: string;
} {
  let s = String(rawName || '')
    .toUpperCase()
    .replace(/×/g, 'X')
    .replace(/\bASSOTRED\b/g, 'ASSORTED')
    .replace(/\bKROISAN\b/g, 'KROISAN')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:[X*]\s*\d+(?:\.\d+)?)+\s*(?:ML|L|KG|GM|G|OZ)?\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ML|L|KG|GM|G|OZ)\b/g, ' ')
    .replace(/\b\d+\s*['’`]?\s*S\b/g, ' ')
    .replace(/\b(?:CTN|CARTON|CASE|PEK|PACK|PKT|PKTS|NO RETURN)\b/g, ' ')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/[^\w\s/&'.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  s = s.replace(/^\/+|\/+$/g, '').trim();
  s = s.replace(/\bMI\s+MI\b/g, 'MI');

  const cleanedUpper = s.trim() || String(rawName || '').trim().toUpperCase();
  const productKey = normKey(cleanedUpper);
  const productName = toTitleCase(cleanedUpper.replace(/\s+\/\s+/g, ' / '));
  return { productName, productKey };
}

export function skuDisplayLabel(productName: string, sizeLabel: string): string {
  return sizeLabel && sizeLabel !== 'Standard' ? `${productName} (${sizeLabel})` : productName;
}

export function normCatalogText(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/\s*&\s*/g, '&')
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normCatalogBarcode(s: string): string {
  const raw = String(s || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 6) return digits;
  return raw.toUpperCase();
}

export function normCatalogSkuCode(s: string): string {
  return String(s || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, '');
}

export function normalizeCatalogSizeLabel(raw: string | undefined): {
  sizeLabel: string;
  sizeKey: string;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'standard') {
    return { sizeLabel: 'Standard', sizeKey: 'STANDARD' };
  }
  const parsed = extractSizeWeight(trimmed);
  if (parsed.sizeKey !== 'STANDARD') {
    return parsed;
  }
  return {
    sizeLabel: trimmed,
    sizeKey: normCatalogText(trimmed) || 'STANDARD',
  };
}

export function formatCatalogProductLabel(
  p: Pick<CatalogProduct, 'name' | 'sizeLabel'>,
): string {
  const sz = (p.sizeLabel || '').trim();
  return sz && sz.toLowerCase() !== 'standard' ? `${p.name} (${sz})` : p.name;
}

export function catalogSkuKey(productId: number): string {
  return `${CAT_SKU_PREFIX}${productId}`;
}

export function parseCatalogIdFromRef(ref: string | undefined | null): number | null {
  if (!ref) return null;
  if (ref.startsWith(CAT_SKU_PREFIX)) {
    const id = Number(ref.slice(CAT_SKU_PREFIX.length));
    return Number.isInteger(id) && id > 0 ? id : null;
  }
  if (ref.startsWith(CAT_MAP_PREFIX)) {
    const id = Number(ref.slice(CAT_MAP_PREFIX.length));
    return Number.isInteger(id) && id > 0 ? id : null;
  }
  return null;
}

export function buildCatalogIndex(products: CatalogProduct[]): {
  byId: Map<number, CatalogProduct>;
  byBarcode: Map<string, CatalogProduct>;
  bySkuCode: Map<string, CatalogProduct>;
  bySupplierAlias: Map<string, CatalogProduct>;
  byVendingAlias: Map<string, CatalogProduct>;
  byNameSize: Map<string, CatalogProduct>;
  byNameOnly: Map<string, CatalogProduct[]>;
} {
  const byId = new Map<number, CatalogProduct>();
  const byBarcode = new Map<string, CatalogProduct>();
  const bySkuCode = new Map<string, CatalogProduct>();
  const bySupplierAlias = new Map<string, CatalogProduct>();
  const byVendingAlias = new Map<string, CatalogProduct>();
  const byNameSize = new Map<string, CatalogProduct>();
  const byNameOnly = new Map<string, CatalogProduct[]>();

  const ordered = products
    .slice()
    .sort((a, b) => Number(b.active) - Number(a.active) || a.id - b.id);

  for (const p of ordered) {
    byId.set(p.id, p);

    const bc = normCatalogBarcode(p.barcode);
    if (bc && !byBarcode.has(bc)) {
      byBarcode.set(bc, p);
    }

    const sc = normCatalogSkuCode(p.skuCode || '');
    if (sc && !bySkuCode.has(sc)) {
      bySkuCode.set(sc, p);
    }

    const sz = normalizeCatalogSizeLabel(p.sizeLabel);
    const nk = normCatalogText(p.name);
    if (nk) {
      const nsKey = `${nk}::${sz.sizeKey}`;
      if (!byNameSize.has(nsKey)) byNameSize.set(nsKey, p);
      const list = byNameOnly.get(nk) || [];
      list.push(p);
      byNameOnly.set(nk, list);

      const fullNorm = normCatalogText(formatCatalogProductLabel(p));
      if (fullNorm && !byVendingAlias.has(fullNorm)) {
        byVendingAlias.set(fullNorm, p);
      }
    }

    for (const al of p.supplierAliases || []) {
      const ak = normCatalogText(al);
      if (ak && !bySupplierAlias.has(ak)) {
        bySupplierAlias.set(ak, p);
      }
    }

    for (const val of p.vendingAliases || []) {
      const vk = normCatalogText(val);
      if (vk && !byVendingAlias.has(vk)) {
        byVendingAlias.set(vk, p);
      }
    }
  }

  return {
    byId,
    byBarcode,
    bySkuCode,
    bySupplierAlias,
    byVendingAlias,
    byNameSize,
    byNameOnly,
  };
}

export function matchCatalogProductForReceiptItem(
  item: {
    catalogProductId?: number | null;
    code?: string;
    name?: string;
    size?: string;
    desc?: string;
  },
  products: CatalogProduct[],
  index = buildCatalogIndex(products),
): CatalogProduct | null {
  if (!products.length) return null;

  if (item.catalogProductId && index.byId.has(item.catalogProductId)) {
    return index.byId.get(item.catalogProductId)!;
  }

  const bc = item.code ? normCatalogBarcode(item.code) : '';
  if (bc && bc.length >= 6 && index.byBarcode.has(bc)) {
    return index.byBarcode.get(bc)!;
  }

  const sc = item.code ? normCatalogSkuCode(item.code) : '';
  if (sc && index.bySkuCode.has(sc)) {
    return index.bySkuCode.get(sc)!;
  }

  const rawName = String(item.name || '').trim();
  if (!rawName) return null;
  const rawNorm = normCatalogText(rawName);
  if (rawNorm && index.bySupplierAlias.has(rawNorm)) {
    return index.bySupplierAlias.get(rawNorm)!;
  }

  const cleaned = cleanProductForStock(rawName);
  const cleanNorm = normCatalogText(cleaned.productName);
  const explicitSz = normalizeCatalogSizeLabel(item.size);
  const parsedSz =
    explicitSz.sizeKey !== 'STANDARD'
      ? explicitSz
      : extractSizeWeight(rawName, item.desc || '');

  for (const nameCand of [rawNorm, cleanNorm]) {
    if (!nameCand) continue;
    if (parsedSz.sizeKey !== 'STANDARD') {
      const exact = index.byNameSize.get(`${nameCand}::${parsedSz.sizeKey}`);
      if (exact) return exact;
    }
    const candidates = index.byNameOnly.get(nameCand);
    if (candidates && candidates.length === 1) {
      const only = candidates[0];
      const onlySz = normalizeCatalogSizeLabel(only.sizeLabel).sizeKey;
      if (
        parsedSz.sizeKey === 'STANDARD' ||
        onlySz === 'STANDARD' ||
        onlySz === parsedSz.sizeKey
      ) {
        return only;
      }
    }
    const stdExact = index.byNameSize.get(`${nameCand}::STANDARD`);
    if (stdExact && parsedSz.sizeKey === 'STANDARD') {
      return stdExact;
    }
  }

  return null;
}

export function matchCatalogProductForVendingName(
  vendingName: string,
  mappings: Record<string, string>,
  products: CatalogProduct[],
  index = buildCatalogIndex(products),
  hints?: { barcode?: string; skuCode?: string },
): { product: CatalogProduct; source: 'barcode' | 'mapped' | 'alias' | 'exact' } | null {
  if (!products.length) return null;

  // 1. Explicit manual mapping always wins if present
  if (vendingName.trim()) {
    const skuMapId = parseCatalogIdFromRef(mappings[`${SKU_MAP_PREFIX}${vendingName}`]);
    if (skuMapId && index.byId.has(skuMapId)) {
      return { product: index.byId.get(skuMapId)!, source: 'mapped' };
    }
    const vendMapId = parseCatalogIdFromRef(mappings[vendingName]);
    if (vendMapId && index.byId.has(vendMapId)) {
      return { product: index.byId.get(vendMapId)!, source: 'mapped' };
    }
  }

  // 2. Barcode-first matching for retail POS imports
  const bc = hints?.barcode ? normCatalogBarcode(hints.barcode) : '';
  if (bc && bc.length >= 6 && index.byBarcode.has(bc)) {
    return { product: index.byBarcode.get(bc)!, source: 'barcode' };
  }

  // 3. SKU Code matching
  const sc = hints?.skuCode ? normCatalogSkuCode(hints.skuCode) : '';
  if (sc && index.bySkuCode.has(sc)) {
    return { product: index.bySkuCode.get(sc)!, source: 'barcode' };
  }

  if (!vendingName.trim()) return null;

  // 4. Saved POS aliases
  const vk = normCatalogText(vendingName);
  if (vk && index.byVendingAlias.has(vk)) {
    return { product: index.byVendingAlias.get(vk)!, source: 'alias' };
  }

  // 5. Name + Size or unambiguous single-variant Name
  const vSize = extractSizeWeight(vendingName);
  const vCleaned = normCatalogText(cleanProductForStock(vendingName).productName);
  for (const nm of [vk, vCleaned]) {
    if (!nm) continue;
    if (vSize.sizeKey !== 'STANDARD') {
      const exact = index.byNameSize.get(`${nm}::${vSize.sizeKey}`);
      if (exact) return { product: exact, source: 'exact' };
    }
    const onlyList = index.byNameOnly.get(nm);
    if (onlyList && onlyList.length === 1) {
      return { product: onlyList[0], source: 'exact' };
    }
  }

  return null;
}

export function buildManualSkuKey(
  productName: string,
  sizeInput: string,
): {
  skuKey: string;
  productKey: string;
  productName: string;
  sizeKey: string;
  sizeLabel: string;
} {
  const cleanName = productName.trim() || 'Stock Item';
  const productKey = normKey(cleanName) || normKey(cleanProductForStock(cleanName).productName);
  const rawSize = sizeInput.trim();
  let sizeLabel = 'Standard';
  let sizeKey = 'STANDARD';
  if (rawSize && rawSize.toLowerCase() !== 'standard') {
    const parsed = extractSizeWeight(rawSize);
    if (parsed.sizeKey !== 'STANDARD') {
      sizeLabel = parsed.sizeLabel;
      sizeKey = parsed.sizeKey;
    } else {
      sizeLabel = rawSize;
      sizeKey = normKey(rawSize) || 'STANDARD';
    }
  }
  return {
    skuKey: `${productKey}::${sizeKey}`,
    productKey,
    productName: cleanName,
    sizeKey,
    sizeLabel,
  };
}

export function collectStockPurchases(
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
  filePurchases: PurchaseLine[],
): StockPurchaseDetail[] {
  const fromReceipts: StockPurchaseDetail[] = [];
  const receiptDedupKeys = new Set<string>();

  receipts
    .filter((r) => r.status !== 'reading' && r.status !== 'queued')
    .forEach((r) => {
      const isCreditNote = r.d?.docType === 'credit_note';
      const sign = isCreditNote ? -1 : 1;
      const docType: 'invoice' | 'credit_note' = isCreditNote ? 'credit_note' : 'invoice';

      (r.items || []).forEach((it, itemIdx) => {
        if (!hasItem(it) || !it.name || !it.name.trim()) return;
        const absUnits = Math.abs(totalUnits(it) ?? it.qty ?? 0);
        const signedUnits = round2(absUnits * sign);
        const unitCost = costPerUnit(it) ?? (it.unit != null ? Math.abs(it.unit) : null);
        const absAmount =
          it.amount != null
            ? Math.abs(it.amount)
            : it.unit != null && it.qty != null
              ? round2(Math.abs(it.qty * it.unit))
              : null;
        const amount = absAmount != null ? round2(absAmount * sign) : null;
        const uom = normalizeUom(it.uom);

        const dk = `${r.d?.date || ''}|${normKey(r.d?.supplier || '')}|${normKey(it.name)}|${signedUnits}|${amount ?? ''}`;
        receiptDedupKeys.add(dk);

        if (hasBreakdown(it)) {
          const valid = (it.breakdown || []).filter((b) => b.name.trim() && b.units > 0);
          const parentUnits =
            breakdownTargetUnits(it) || valid.reduce((a, b) => a + b.units, 0);
          const parentSize = extractSizeWeight(it.name, it.desc);

          valid.forEach((b) => {
            const explicitProduct = formatBreakdownProductName(b);
            const rawExplicitSize = (b.size || '').trim();
            const explicitSize =
              rawExplicitSize ||
              (parentSize.sizeKey !== 'STANDARD' ? parentSize.sizeLabel : '');
            const displayRaw = explicitSize
              ? `${explicitProduct} (${explicitSize})`
              : explicitProduct;
            const bUnits = round2(b.units * sign);
            const bAmount =
              amount != null && parentUnits > 0
                ? round2((amount * b.units) / parentUnits)
                : unitCost != null
                  ? round2(unitCost * bUnits)
                  : null;

            const bdk = `${r.d?.date || ''}|${normKey(r.d?.supplier || '')}|${normKey(explicitProduct)}|${bUnits}|${bAmount ?? ''}`;
            receiptDedupKeys.add(bdk);

            fromReceipts.push({
              rawKey: normKey(displayRaw),
              rawName: displayRaw,
              dateIso: r.d?.date || '',
              supplier: r.d?.supplier || '',
              receiptNo: r.d?.receiptNo || '',
              source: `${isCreditNote ? 'Credit Note' : 'Receipt'}: ${r.name}`,
              code: (it.code || '').trim(),
              brand: (it.brand || '').trim(),
              desc: (it.desc || '').trim(),
              uom,
              docType,
              qty: round2(b.units * sign),
              pack: 1,
              units: bUnits,
              unitCost,
              amount: bAmount,
              receiptId: r.id,
              receiptItemIdx: itemIdx,
              catalogProductId: b.catalogProductId ?? null,
              explicitProduct,
              explicitVariant: (b.variant || '').trim(),
              explicitSize,
              parentRawName: it.name.trim(),
              isBreakdown: true,
            });
          });
          return;
        }

        fromReceipts.push({
          rawKey: normKey(it.name),
          rawName: it.name.trim(),
          dateIso: r.d?.date || '',
          supplier: r.d?.supplier || '',
          receiptNo: r.d?.receiptNo || '',
          source: `${isCreditNote ? 'Credit Note' : 'Receipt'}: ${r.name}`,
          code: (it.code || '').trim(),
          brand: (it.brand || '').trim(),
          desc: (it.desc || '').trim(),
          uom,
          docType,
          catalogProductId: it.catalogProductId ?? null,
          explicitSize: (it.size || '').trim() || undefined,
          qty: it.qty != null ? round2(Math.abs(it.qty) * sign) : null,
          pack: it.pack,
          units: signedUnits,
          unitCost,
          amount,
          receiptId: r.id,
          receiptItemIdx: itemIdx,
          isBreakdown: false,
        });
      });
    });

  const cleanFiles = dedupPurchases(filePurchases);
  cleanFiles.forEach((fp) => {
    const dk = `${fp.dateIso}|${normKey(fp.supplier)}|${normKey(fp.item)}|${fp.units}|${fp.amount ?? ''}`;
    if (receiptDedupKeys.has(dk)) return;
    const isCn = fp.docType === 'credit_note' || fp.units < 0;
    fromReceipts.push({
      rawKey: normKey(fp.item),
      rawName: fp.item.trim(),
      dateIso: fp.dateIso || '',
      supplier: fp.supplier || '',
      receiptNo: '',
      source: fp.source || 'Purchase file',
      code: (fp.barcode || '').trim(),
      brand: '',
      desc: '',
      uom: normalizeUom(fp.uom),
      docType: isCn ? 'credit_note' : 'invoice',
      qty: fp.units,
      pack: 1,
      units: round2(fp.units || 0),
      unitCost: fp.costPerUnit != null ? Math.abs(fp.costPerUnit) : null,
      amount: fp.amount,
    });
  });

  return fromReceipts;
}

function skuMatchTokens(text: string): string[] {
  const joinedAmp = String(text || '').replace(/([A-Za-z0-9])&([A-Za-z0-9])/g, '$1$2');
  return normKey(joinedAmp)
    .split(' ')
    .filter((t) => t.length >= 2);
}

export function suggestSkuMatch(
  posClean: string,
  skus: StockSkuRow[],
): { skuKey: string; score: number } | null {
  if (!skus.length || !posClean.trim()) return null;
  const saleSize = extractSizeWeight(posClean).sizeKey;
  const saleTokens = new Set(skuMatchTokens(posClean));
  if (!saleTokens.size) return null;

  let bestSku = '';
  let bestScore = 0;

  for (const sku of skus) {
    const brandTokens = skuMatchTokens(sku.brands.join(' '));
    const primaryTokens = skuMatchTokens(`${sku.productName} ${sku.brands.join(' ')}`);
    const descTokens = skuMatchTokens(sku.purchaseLines.map((l) => l.desc).join(' '));
    if (!primaryTokens.length && !descTokens.length) continue;

    let weightedHits = 0;
    let primaryHits = 0;
    let brandHits = 0;
    saleTokens.forEach((t) => {
      if (brandTokens.includes(t)) {
        brandHits += 1;
      }
      const hitPrimary =
        primaryTokens.includes(t) ||
        (t.length >= 3 &&
          primaryTokens.some((pt) => pt.length >= 3 && (pt.includes(t) || t.includes(pt))));
      if (hitPrimary) {
        weightedHits += 1;
        primaryHits += 1;
        return;
      }
      const hitDesc =
        descTokens.includes(t) ||
        (t.length >= 4 &&
          descTokens.some((dt) => dt.length >= 4 && (dt.includes(t) || t.includes(dt))));
      if (hitDesc) {
        weightedHits += 0.5;
      }
    });
    if (weightedHits === 0 || (primaryHits === 0 && weightedHits < 0.9)) continue;

    let score = weightedHits / saleTokens.size + (brandHits > 0 ? 0.25 : 0);
    if (saleSize !== 'STANDARD') {
      if (sku.sizeKey === saleSize) score += 0.35;
      else if (sku.sizeKey !== 'STANDARD') score -= 0.25;
    }

    if (score > bestScore) {
      bestScore = score;
      bestSku = sku.skuKey;
    }
  }

  return bestScore >= 0.45 && bestSku ? { skuKey: bestSku, score: bestScore } : null;
}

export function computeStockReconciliation(params: {
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  filePurchases: PurchaseLine[];
  sales: VendingSaleRow[];
  mappings: Record<string, string>;
  stockEdits: Record<string, VendingStockEdit>;
  lowThreshold?: number;
  products?: CatalogProduct[];
}): StockReconciliationResult {
  const {
    receipts,
    filePurchases,
    sales,
    mappings,
    stockEdits,
    lowThreshold = 5,
    products = [],
  } = params;

  const catalogIndex = buildCatalogIndex(products);
  const purchaseDetails = collectStockPurchases(receipts, filePurchases);

  const barcodeSkuMap = new Map<string, string>();
  const rawKeyToSkuKey = new Map<string, string>();
  const legacyKeyToCatSkuKey = new Map<string, string>();
  const catIdToSkuKey = new Map<number, string>();

  const skuMap = new Map<
    string,
    {
      skuKey: string;
      catalogProductId: number | null;
      skuCode: string;
      uom: UomUnit;
      productKey: string;
      sizeKey: string;
      productName: string;
      sizeLabel: string;
      brands: Set<string>;
      codes: Set<string>;
      suppliers: Set<string>;
      rawNormKeys: Set<string>;
      bought: number;
      returnedUnits: number;
      totalPurchaseAmount: number;
      costWeightedSum: number;
      costUnitCount: number;
      purchaseLines: StockPurchaseDetail[];
    }
  >();

  for (const line of purchaseDetails) {
    const rawOverride = stockEdits[`${RAW_OVERRIDE_PREFIX}${line.rawKey}`];
    const autoProd = cleanProductForStock(line.rawName);
    const autoSize = extractSizeWeight(line.rawName, line.desc);

    let productName =
      rawOverride?.productOverride?.trim() ||
      line.explicitProduct?.trim() ||
      autoProd.productName;
    let productKey = normKey(productName) || autoProd.productKey;

    let sizeLabel = autoSize.sizeLabel;
    let sizeKey = autoSize.sizeKey;
    const sizeSource = rawOverride?.sizeOverride?.trim() || line.explicitSize?.trim() || '';
    if (sizeSource) {
      const parsed = extractSizeWeight(sizeSource);
      if (parsed.sizeKey !== 'STANDARD') {
        sizeLabel = parsed.sizeLabel;
        sizeKey = parsed.sizeKey;
      } else if (sizeSource.toLowerCase() === 'standard') {
        sizeLabel = 'Standard';
        sizeKey = 'STANDARD';
      } else {
        sizeLabel = sizeSource;
        sizeKey = normKey(sizeSource) || 'STANDARD';
      }
    }

    const legacySkuKey = `${productKey}::${sizeKey}`;
    const matchedCatalog = !rawOverride?.productOverride
      ? matchCatalogProductForReceiptItem(
          {
            catalogProductId: line.catalogProductId,
            code: line.isBreakdown ? '' : line.code,
            name: line.isBreakdown ? line.explicitProduct || line.rawName : line.rawName,
            size: line.explicitSize,
            desc: line.desc,
          },
          products,
          catalogIndex,
        )
      : null;

    let skuKey = legacySkuKey;
    let catalogProductId: number | null = null;
    let skuCode = '';
    let uom: UomUnit = line.uom || 'pcs';

    if (matchedCatalog) {
      catalogProductId = matchedCatalog.id;
      skuKey = catalogSkuKey(matchedCatalog.id);
      skuCode = matchedCatalog.skuCode || '';
      uom = matchedCatalog.uom || uom;
      productName = matchedCatalog.name;
      productKey = normKey(matchedCatalog.name) || productKey;
      const catSz = normalizeCatalogSizeLabel(matchedCatalog.sizeLabel);
      sizeLabel = catSz.sizeLabel;
      sizeKey = catSz.sizeKey;
      legacyKeyToCatSkuKey.set(legacySkuKey, skuKey);
      legacyKeyToCatSkuKey.set(`${productKey}::${sizeKey}`, skuKey);
      catIdToSkuKey.set(matchedCatalog.id, skuKey);
    } else {
      const cleanCode = line.code.replace(/\D/g, '');
      if (!line.isBreakdown && !rawOverride?.productOverride && cleanCode.length >= 8) {
        const barcodeKey = `${cleanCode}::${sizeKey}`;
        const existingSku = barcodeSkuMap.get(barcodeKey);
        if (existingSku) {
          skuKey = existingSku;
        } else {
          barcodeSkuMap.set(barcodeKey, skuKey);
        }
      }
    }

    rawKeyToSkuKey.set(line.rawKey, skuKey);

    let bucket = skuMap.get(skuKey);
    if (!bucket) {
      bucket = {
        skuKey,
        catalogProductId,
        skuCode,
        uom,
        productKey,
        sizeKey,
        productName,
        sizeLabel,
        brands: new Set(),
        codes: new Set(),
        suppliers: new Set(),
        rawNormKeys: new Set(),
        bought: 0,
        returnedUnits: 0,
        totalPurchaseAmount: 0,
        costWeightedSum: 0,
        costUnitCount: 0,
        purchaseLines: [],
      };
      skuMap.set(skuKey, bucket);
    }

    if (matchedCatalog?.brand) bucket.brands.add(matchedCatalog.brand);
    if (matchedCatalog?.barcode) bucket.codes.add(matchedCatalog.barcode);
    if (line.brand) bucket.brands.add(line.brand);
    if (line.code) bucket.codes.add(line.code);
    if (line.supplier) bucket.suppliers.add(line.supplier);
    bucket.rawNormKeys.add(line.rawKey);
    bucket.bought = round2(bucket.bought + (line.units || 0));
    if (line.docType === 'credit_note' && line.units < 0) {
      bucket.returnedUnits = round2(bucket.returnedUnits + Math.abs(line.units));
    }

    const lineAmount =
      line.amount != null
        ? line.amount
        : line.unitCost != null && line.units !== 0
          ? round2(line.unitCost * line.units)
          : null;
    if (lineAmount != null) {
      bucket.totalPurchaseAmount = round2(bucket.totalPurchaseAmount + lineAmount);
    }
    // Only invoice purchases (positive units) contribute to weighted avg unit cost
    if (line.docType !== 'credit_note' && line.units > 0) {
      if (line.unitCost != null && line.unitCost >= 0) {
        bucket.costWeightedSum += line.unitCost * line.units;
        bucket.costUnitCount += line.units;
      } else if (lineAmount != null && lineAmount > 0) {
        bucket.costWeightedSum += lineAmount;
        bucket.costUnitCount += line.units;
      }
    }

    bucket.purchaseLines.push(line);
  }

  // Hydrate manual/carried-forward stock entries stored in stockEdits
  const bridgedLegacyEditMap = new Map<string, VendingStockEdit>();
  for (const [editKey, edit] of Object.entries(stockEdits || {})) {
    if (!edit || editKey.startsWith(RAW_OVERRIDE_PREFIX)) continue;

    const bridgedCatKey =
      legacyKeyToCatSkuKey.get(editKey) ||
      (edit.catalogProductId ? catIdToSkuKey.get(edit.catalogProductId) : undefined);
    if (bridgedCatKey && bridgedCatKey !== editKey && skuMap.has(bridgedCatKey)) {
      bridgedLegacyEditMap.set(bridgedCatKey, edit);
      continue;
    }

    if (skuMap.has(editKey)) continue;
    const hasValues =
      (typeof edit.opening === 'number' && edit.opening !== 0) ||
      (typeof edit.adjustment === 'number' && edit.adjustment !== 0) ||
      (typeof edit.counted === 'number' && Number.isFinite(edit.counted)) ||
      (Array.isArray(edit.adjustmentLogs) && edit.adjustmentLogs.length > 0) ||
      Boolean(edit.productName && edit.productName.trim());
    if (!hasValues) continue;

    const directCatId =
      parseCatalogIdFromRef(editKey) ??
      (edit.catalogProductId && catalogIndex.byId.has(edit.catalogProductId)
        ? edit.catalogProductId
        : null);
    const catalogProd =
      (directCatId ? catalogIndex.byId.get(directCatId) : undefined) ||
      (edit.productName
        ? matchCatalogProductForReceiptItem(
            {
              catalogProductId: directCatId,
              name: edit.productName,
              size: edit.sizeLabel,
            },
            products,
            catalogIndex,
          )
        : null);

    if (catalogProd) {
      const catKey = catalogSkuKey(catalogProd.id);
      const catSz = normalizeCatalogSizeLabel(catalogProd.sizeLabel);
      const catProdKey = normKey(catalogProd.name);
      legacyKeyToCatSkuKey.set(editKey, catKey);
      legacyKeyToCatSkuKey.set(`${catProdKey}::${catSz.sizeKey}`, catKey);
      catIdToSkuKey.set(catalogProd.id, catKey);
      if (catKey !== editKey) {
        bridgedLegacyEditMap.set(catKey, edit);
      }
      if (!skuMap.has(catKey)) {
        const bSet = new Set<string>();
        const cSet = new Set<string>();
        if (catalogProd.brand) bSet.add(catalogProd.brand);
        if (catalogProd.barcode) cSet.add(catalogProd.barcode);
        skuMap.set(catKey, {
          skuKey: catKey,
          catalogProductId: catalogProd.id,
          skuCode: catalogProd.skuCode || '',
          uom: catalogProd.uom || 'pcs',
          productKey: catProdKey,
          sizeKey: catSz.sizeKey,
          productName: catalogProd.name,
          sizeLabel: catSz.sizeLabel,
          brands: bSet,
          codes: cSet,
          suppliers: new Set(),
          rawNormKeys: new Set(),
          bought: 0,
          returnedUnits: 0,
          totalPurchaseAmount: 0,
          costWeightedSum: 0,
          costUnitCount: 0,
          purchaseLines: [],
        });
      }
      continue;
    }

    const [keyProdPart, keySizePart] = editKey.split('::');
    const prodName = edit.productName?.trim() || toTitleCase(keyProdPart || 'Manual Stock Item');
    const sizeRaw = edit.sizeLabel?.trim() || keySizePart || 'Standard';
    const parsedSize = extractSizeWeight(sizeRaw);
    const sizeLabel =
      sizeRaw.toUpperCase() === 'STANDARD'
        ? 'Standard'
        : parsedSize.sizeKey !== 'STANDARD'
          ? parsedSize.sizeLabel
          : edit.sizeLabel?.trim() || sizeRaw;
    const sizeKey =
      sizeRaw.toUpperCase() === 'STANDARD'
        ? 'STANDARD'
        : parsedSize.sizeKey !== 'STANDARD'
          ? parsedSize.sizeKey
          : normKey(sizeRaw) || 'STANDARD';

    skuMap.set(editKey, {
      skuKey: editKey,
      catalogProductId: directCatId,
      skuCode: '',
      uom: 'pcs',
      productKey: keyProdPart || normKey(prodName),
      sizeKey,
      productName: prodName,
      sizeLabel,
      brands: new Set(),
      codes: new Set(),
      suppliers: new Set(),
      rawNormKeys: new Set(),
      bought: 0,
      returnedUnits: 0,
      totalPurchaseAmount: 0,
      costWeightedSum: 0,
      costUnitCount: 0,
      purchaseLines: [],
    });
  }

  const validSales = sales.filter((s) => !isFailedSale(s));
  const salesGroupMap = new Map<
    string,
    {
      productClean: string;
      sampleRaw: string;
      barcode: string;
      skuCode: string;
      unitsSold: number;
      salesAmount: number;
      lastSaleDate: string;
    }
  >();

  for (const s of validSales) {
    const key = s.productClean || s.productRaw || 'Unknown Product';
    let grp = salesGroupMap.get(key);
    if (!grp) {
      grp = {
        productClean: key,
        sampleRaw: s.productRaw || key,
        barcode: (s.barcode || '').trim(),
        skuCode: (s.skuCode || '').trim(),
        unitsSold: 0,
        salesAmount: 0,
        lastSaleDate: s.dateIso || '',
      };
      salesGroupMap.set(key, grp);
    } else {
      if (!grp.barcode && s.barcode) grp.barcode = s.barcode.trim();
      if (!grp.skuCode && s.skuCode) grp.skuCode = s.skuCode.trim();
    }
    grp.unitsSold = round2(grp.unitsSold + (s.qty || 0));
    grp.salesAmount = round2(grp.salesAmount + (s.sales || 0));
    if (s.dateIso && s.dateIso > grp.lastSaleDate) {
      grp.lastSaleDate = s.dateIso;
    }
  }

  const prelimSkus: StockSkuRow[] = [...skuMap.values()].map((b) => {
    const catProd = b.catalogProductId ? catalogIndex.byId.get(b.catalogProductId) : undefined;
    const sortedLines = b.purchaseLines
      .slice()
      .sort((a, c) => (c.dateIso || '').localeCompare(a.dateIso || '') || (c.receiptId || 0) - (a.receiptId || 0));
    const invoiceLines = sortedLines.filter(
      (l) => l.docType !== 'credit_note' && l.units > 0 && l.unitCost != null && l.unitCost > 0,
    );
    const latestLine = invoiceLines[0];
    const prevLine = invoiceLines.find((l) => l !== latestLine);
    const latestUnitCost = latestLine?.unitCost ?? null;
    const prevUnitCost = prevLine?.unitCost ?? null;
    const costChangePct =
      latestUnitCost != null && prevUnitCost != null && prevUnitCost > 0
        ? round2(((latestUnitCost - prevUnitCost) / prevUnitCost) * 100)
        : null;
    const priceIncreaseAlert = costChangePct != null && costChangePct >= 1;

    const skuMinStock =
      catProd && typeof catProd.minStock === 'number' && catProd.minStock >= 0
        ? catProd.minStock
        : lowThreshold;

    return {
      skuKey: b.skuKey,
      catalogProductId: b.catalogProductId,
      skuCode: catProd?.skuCode || b.skuCode || '',
      uom: catProd?.uom || b.uom || 'pcs',
      productKey: b.productKey,
      sizeKey: b.sizeKey,
      productName: b.productName,
      sizeLabel: b.sizeLabel,
      brands: [...b.brands].sort(),
      codes: [...b.codes].sort(),
      suppliers: [...b.suppliers].sort(),
      rawNormKeys: [...b.rawNormKeys],
      opening: 0,
      adjustment: 0,
      adjustmentReason: undefined,
      adjustNote: '',
      adjustmentLogs: [],
      wastageUnits: 0,
      wastageCost: 0,
      bought: b.bought,
      returnedUnits: b.returnedUnits,
      available: b.bought,
      sold: 0,
      oldStockSold: 0,
      inStock: Math.max(0, b.bought),
      minStock: skuMinStock,
      suggestedReorderQty: 0,
      counted: '',
      diff: '',
      avgUnitCost:
        b.costUnitCount > 0 ? Math.round((b.costWeightedSum / b.costUnitCount) * 10000) / 10000 : null,
      latestUnitCost,
      prevUnitCost,
      costChangePct,
      priceIncreaseAlert,
      lastSupplier: sortedLines[0]?.supplier || '',
      lastPurchaseDate: sortedLines[0]?.dateIso || '',
      sellingPrice: catProd?.sellingPrice ?? null,
      catalogCostPrice: catProd?.costPrice ?? null,
      stockValue: null,
      totalPurchaseAmount: b.totalPurchaseAmount,
      purchaseCount: b.purchaseLines.length,
      isManualOnly: b.purchaseLines.length === 0,
      status: 'in_stock',
      purchaseLines: sortedLines,
      salesLinks: [],
    };
  });

  const skuByKey = new Map(prelimSkus.map((s) => [s.skuKey, s]));
  const saleMatches: SaleReconcileRow[] = [];

  for (const grp of salesGroupMap.values()) {
    const explicitSkuMap = mappings[`${SKU_MAP_PREFIX}${grp.productClean}`];
    let matchedSkuKey = '';
    let matchSource: SaleReconcileRow['matchSource'] = 'unmatched';

    const resolveSkuRef = (ref: string | undefined): string => {
      if (!ref) return '';
      if (skuByKey.has(ref)) return ref;
      const cid = parseCatalogIdFromRef(ref);
      if (cid) {
        const ck = catIdToSkuKey.get(cid) || catalogSkuKey(cid);
        if (skuByKey.has(ck)) return ck;
      }
      const remapped = legacyKeyToCatSkuKey.get(ref);
      if (remapped && skuByKey.has(remapped)) return remapped;
      return '';
    };

    if (explicitSkuMap === IGNORE_SKU_VALUE || explicitSkuMap === OLD_STOCK_MARKER) {
      matchSource = 'ignored';
    } else {
      const resolvedExplicit = resolveSkuRef(explicitSkuMap);
      if (resolvedExplicit) {
        matchedSkuKey = resolvedExplicit;
        matchSource = 'confirmed';
      } else {
        const vendingRawTarget = mappings[grp.productClean];
        if (vendingRawTarget === OLD_STOCK_MARKER || vendingRawTarget === IGNORE_SKU_VALUE) {
          matchSource = 'ignored';
        } else if (vendingRawTarget) {
          const resolvedVendRef = resolveSkuRef(vendingRawTarget);
          if (resolvedVendRef) {
            matchedSkuKey = resolvedVendRef;
            matchSource = 'vending_map';
          } else {
            const mappedSku = rawKeyToSkuKey.get(normKey(vendingRawTarget));
            if (mappedSku && skuByKey.has(mappedSku)) {
              matchedSkuKey = mappedSku;
              matchSource = 'vending_map';
            }
          }
        }
        if (!matchedSkuKey && matchSource !== 'ignored' && products.length > 0) {
          const catMatch = matchCatalogProductForVendingName(
            grp.productClean,
            mappings,
            products,
            catalogIndex,
            { barcode: grp.barcode, skuCode: grp.skuCode },
          );
          if (catMatch) {
            const ck = catalogSkuKey(catMatch.product.id);
            if (skuByKey.has(ck)) {
              matchedSkuKey = ck;
              matchSource =
                catMatch.source === 'mapped'
                  ? 'confirmed'
                  : catMatch.source === 'alias' || catMatch.source === 'barcode'
                    ? 'vending_map'
                    : 'auto';
            }
          }
        }
        if (!matchedSkuKey && matchSource !== 'ignored') {
          const auto = suggestSkuMatch(grp.productClean, prelimSkus);
          if (auto && skuByKey.has(auto.skuKey)) {
            matchedSkuKey = auto.skuKey;
            matchSource = 'auto';
          }
        }
      }
    }

    if (matchedSkuKey && matchSource !== 'ignored') {
      const target = skuByKey.get(matchedSkuKey)!;
      target.sold = round2(target.sold + grp.unitsSold);
      target.salesLinks.push({
        productClean: grp.productClean,
        unitsSold: grp.unitsSold,
        salesTotal: grp.salesAmount,
        matchSource: matchSource as 'confirmed' | 'vending_map' | 'auto',
      });
    }

    saleMatches.push({
      productClean: grp.productClean,
      sampleRaw: grp.sampleRaw,
      barcode: grp.barcode || undefined,
      skuCode: grp.skuCode || undefined,
      unitsSold: grp.unitsSold,
      salesAmount: grp.salesAmount,
      lastSaleDate: grp.lastSaleDate,
      matchedSkuKey,
      matchedSkuLabel: '',
      matchSource,
      skuInStock: null,
    });
  }

  for (const sku of prelimSkus) {
    const directEdit = stockEdits[sku.skuKey];
    const bridgedEdit = bridgedLegacyEditMap.get(sku.skuKey);
    const edit: VendingStockEdit = bridgedEdit
      ? { ...bridgedEdit, ...directEdit }
      : directEdit || {};
    const opening = Number.isFinite(edit.opening as number) ? Number(edit.opening) : 0;
    const adjustment = Number.isFinite(edit.adjustment as number) ? Number(edit.adjustment) : 0;
    const adjustNote = typeof edit.adjustNote === 'string' ? edit.adjustNote.trim() : '';
    const adjustmentLogs: StockAdjustmentLogEntry[] = Array.isArray(edit.adjustmentLogs)
      ? edit.adjustmentLogs
      : [];

    const available = round2(Math.max(0, opening + adjustment + sku.bought));
    const rawRem = round2(available - sku.sold);
    const inStock = Math.max(0, rawRem);
    const oldStockSold = rawRem < 0 ? round2(-rawRem) : 0;
    const counted: number | '' =
      typeof edit.counted === 'number' && Number.isFinite(edit.counted) ? edit.counted : '';
    const diff: number | '' = counted === '' ? '' : round2(counted - inStock);

    sku.opening = opening;
    sku.adjustment = adjustment;
    sku.adjustmentReason = edit.adjustmentReason;
    sku.adjustNote = adjustNote;
    sku.adjustmentLogs = adjustmentLogs;
    sku.available = available;
    sku.oldStockSold = oldStockSold;
    sku.inStock = inStock;
    sku.counted = counted;
    sku.diff = diff;

    const rawBucket = skuMap.get(sku.skuKey)!;
    const manualCost =
      typeof edit.unitCost === 'number' && Number.isFinite(edit.unitCost) && edit.unitCost >= 0
        ? edit.unitCost
        : null;
    sku.avgUnitCost =
      rawBucket.costUnitCount > 0
        ? Math.round((rawBucket.costWeightedSum / rawBucket.costUnitCount) * 10000) / 10000
        : manualCost ?? sku.catalogCostPrice;
    sku.stockValue = sku.avgUnitCost != null ? round2(inStock * sku.avgUnitCost) : null;

    // Wastage & shrinkage calculation from categorized logs or legacy adjustment note
    let wastageUnits = 0;
    if (adjustmentLogs.length > 0) {
      wastageUnits = round2(
        adjustmentLogs
          .filter((l) => WASTAGE_SHRINKAGE_REASONS.has(l.reason) && l.delta < 0)
          .reduce((a, l) => a + Math.abs(l.delta), 0),
      );
    } else if (
      adjustment < 0 &&
      ((sku.adjustmentReason && WASTAGE_SHRINKAGE_REASONS.has(sku.adjustmentReason)) ||
        /damag|expir|wast|spoil|shrink|loss|internal/i.test(adjustNote))
    ) {
      wastageUnits = round2(Math.abs(adjustment));
    }
    sku.wastageUnits = wastageUnits;
    sku.wastageCost =
      wastageUnits > 0 && sku.avgUnitCost != null ? round2(wastageUnits * sku.avgUnitCost) : 0;

    sku.status =
      oldStockSold > 0
        ? 'oversold'
        : inStock <= 0
          ? 'sold_out'
          : inStock <= sku.minStock
            ? 'low'
            : 'in_stock';

    sku.suggestedReorderQty =
      inStock <= sku.minStock ? Math.max(1, Math.ceil(Math.max(1, sku.minStock) * 2 - inStock)) : 0;
  }

  for (const sm of saleMatches) {
    if (sm.matchedSkuKey && skuByKey.has(sm.matchedSkuKey)) {
      const target = skuByKey.get(sm.matchedSkuKey)!;
      sm.matchedSkuLabel = skuDisplayLabel(target.productName, target.sizeLabel);
      sm.skuInStock = target.inStock;
    }
  }

  prelimSkus.sort(
    (a, b) => a.productName.localeCompare(b.productName) || a.sizeLabel.localeCompare(b.sizeLabel),
  );
  saleMatches.sort((a, b) => b.unitsSold - a.unitsSold);

  const totalPurchasedUnits = round2(prelimSkus.reduce((a, s) => a + s.bought, 0));
  const totalOpeningUnits = round2(prelimSkus.reduce((a, s) => a + s.opening, 0));
  const totalAdjustmentUnits = round2(prelimSkus.reduce((a, s) => a + s.adjustment, 0));
  const totalWastageUnits = round2(prelimSkus.reduce((a, s) => a + s.wastageUnits, 0));
  const totalWastageCost = round2(prelimSkus.reduce((a, s) => a + s.wastageCost, 0));
  const totalSoldUnits = round2(prelimSkus.reduce((a, s) => a + s.sold, 0));
  const totalOldStockSold = round2(
    prelimSkus.reduce((a, s) => a + s.oldStockSold, 0) +
      saleMatches
        .filter((m) => m.matchSource === 'ignored')
        .reduce((a, m) => a + m.unitsSold, 0),
  );
  const unmatchedSoldUnits = round2(
    saleMatches
      .filter((m) => m.matchSource === 'unmatched')
      .reduce((a, m) => a + m.unitsSold, 0),
  );
  const totalInStockUnits = round2(prelimSkus.reduce((a, s) => a + s.inStock, 0));
  const totalStockValue = round2(prelimSkus.reduce((a, s) => a + (s.stockValue || 0), 0));

  return {
    skus: prelimSkus,
    saleMatches,
    totals: {
      uniqueSkus: prelimSkus.length,
      purchaseLineCount: purchaseDetails.length,
      totalPurchasedUnits,
      totalOpeningUnits,
      totalAdjustmentUnits,
      totalWastageUnits,
      totalWastageCost,
      totalSoldUnits,
      totalOldStockSold,
      unmatchedSoldUnits,
      totalInStockUnits,
      totalStockValue,
      soldOutCount: prelimSkus.filter((s) => s.status === 'sold_out').length,
      lowStockCount: prelimSkus.filter((s) => s.status === 'low').length,
      oversoldCount: prelimSkus.filter((s) => s.status === 'oversold').length,
      reorderAlertCount: prelimSkus.filter((s) => s.suggestedReorderQty > 0).length,
      priceIncreaseCount: prelimSkus.filter((s) => s.priceIncreaseAlert).length,
      unmatchedSaleProducts: saleMatches.filter((m) => m.matchSource === 'unmatched').length,
    },
  };
}

export function buildCarryForwardVendingState(params: {
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  filePurchases: PurchaseLine[];
  sales: VendingSaleRow[];
  mappings: Record<string, string>;
  stockEdits: Record<string, VendingStockEdit>;
  products?: CatalogProduct[];
}): {
  vending: VendingWorkspaceData;
  carriedSkuCount: number;
  carriedTotalUnits: number;
} {
  const { receipts, filePurchases, sales, mappings, stockEdits, products = [] } = params;
  const reconciled = computeStockReconciliation({
    receipts,
    filePurchases,
    sales,
    mappings,
    stockEdits,
    products,
  });

  const nextStockEdits: Record<string, VendingStockEdit> = {};

  for (const [k, v] of Object.entries(stockEdits || {})) {
    if (k.startsWith(RAW_OVERRIDE_PREFIX) && v && typeof v === 'object') {
      nextStockEdits[k] = {
        productOverride: v.productOverride,
        sizeOverride: v.sizeOverride,
      };
    }
  }

  let carriedSkuCount = 0;
  let carriedTotalUnits = 0;

  for (const sku of reconciled.skus) {
    if (sku.inStock <= 0) continue;
    const prevEdit = stockEdits?.[sku.skuKey];
    const unitCost =
      sku.avgUnitCost != null
        ? sku.avgUnitCost
        : typeof prevEdit?.unitCost === 'number' &&
            Number.isFinite(prevEdit.unitCost) &&
            prevEdit.unitCost >= 0
          ? prevEdit.unitCost
          : undefined;

    nextStockEdits[sku.skuKey] = {
      ...(sku.catalogProductId ? { catalogProductId: sku.catalogProductId } : {}),
      productName: sku.productName,
      sizeLabel: sku.sizeLabel,
      opening: sku.inStock,
      carriedOpening: sku.inStock,
      adjustment: 0,
      ...(unitCost != null ? { unitCost } : {}),
    };
    carriedSkuCount += 1;
    carriedTotalUnits = round2(carriedTotalUnits + sku.inStock);
  }

  const nextMappings: Record<string, string> = {};
  for (const [k, v] of Object.entries(mappings || {})) {
    if (typeof v === 'string' && v) {
      nextMappings[k] = v;
    }
  }

  return {
    vending: {
      sales: [],
      filePurchases: [],
      mappings: nextMappings,
      stockEdits: nextStockEdits,
      posImportBatches: [],
    },
    carriedSkuCount,
    carriedTotalUnits,
  };
}

export function mergeStockEditsForAllScope(
  archivedStockEditsList: Array<Record<string, VendingStockEdit> | undefined>,
  activeStockEdits: Record<string, VendingStockEdit> | undefined,
): Record<string, VendingStockEdit> {
  const merged: Record<string, VendingStockEdit> = {};

  archivedStockEditsList.forEach((edits) => {
    if (!edits || typeof edits !== 'object') return;
    for (const [k, v] of Object.entries(edits)) {
      if (!v || typeof v !== 'object') continue;
      if (k.startsWith(RAW_OVERRIDE_PREFIX)) {
        merged[k] = { ...merged[k], ...v };
        continue;
      }
      const prev = merged[k];
      if (!prev) {
        merged[k] = {
          ...v,
          opening:
            typeof v.opening === 'number'
              ? round2(v.opening - (typeof v.carriedOpening === 'number' ? v.carriedOpening : 0))
              : v.opening,
          adjustment: typeof v.adjustment === 'number' ? v.adjustment : 0,
          adjustmentLogs: Array.isArray(v.adjustmentLogs) ? [...v.adjustmentLogs] : [],
        };
      } else {
        const extraOpening =
          typeof v.opening === 'number'
            ? round2(v.opening - (typeof v.carriedOpening === 'number' ? v.carriedOpening : 0))
            : 0;
        merged[k] = {
          ...prev,
          ...v,
          opening: round2((prev.opening || 0) + extraOpening),
          adjustment: round2((prev.adjustment || 0) + (typeof v.adjustment === 'number' ? v.adjustment : 0)),
          adjustmentLogs: [
            ...(Array.isArray(prev.adjustmentLogs) ? prev.adjustmentLogs : []),
            ...(Array.isArray(v.adjustmentLogs) ? v.adjustmentLogs : []),
          ],
        };
      }
    }
  });

  if (activeStockEdits && typeof activeStockEdits === 'object') {
    for (const [k, v] of Object.entries(activeStockEdits)) {
      if (!v || typeof v !== 'object') continue;
      if (k.startsWith(RAW_OVERRIDE_PREFIX)) {
        merged[k] = { ...merged[k], ...v };
        continue;
      }
      const prev = merged[k];
      const deltaOpening =
        typeof v.opening === 'number'
          ? round2(v.opening - (typeof v.carriedOpening === 'number' ? v.carriedOpening : 0))
          : 0;
      if (!prev) {
        merged[k] = {
          ...v,
          opening: deltaOpening,
          adjustment: typeof v.adjustment === 'number' ? v.adjustment : 0,
          adjustmentLogs: Array.isArray(v.adjustmentLogs) ? [...v.adjustmentLogs] : [],
        };
      } else {
        merged[k] = {
          ...prev,
          ...v,
          opening: round2((prev.opening || 0) + deltaOpening),
          adjustment: round2((prev.adjustment || 0) + (typeof v.adjustment === 'number' ? v.adjustment : 0)),
          adjustmentLogs: [
            ...(Array.isArray(prev.adjustmentLogs) ? prev.adjustmentLogs : []),
            ...(Array.isArray(v.adjustmentLogs) ? v.adjustmentLogs : []),
          ],
        };
      }
    }
  }

  return merged;
}

