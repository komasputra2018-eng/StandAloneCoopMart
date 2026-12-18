import ExcelJS from 'exceljs';
import type {
  CatalogProduct,
  CatalogProductInput,
  CatalogProductUpdateField,
  MemoryItem,
  ProductCategoryGroup,
  ProductSubCategory,
  ReceiptRecord,
  ReportVendingPrefs,
  UomUnit,
  VendingSaleRow,
  VendingWorkspaceData,
  WorkspaceArchiveRecord,
} from '../types/app.ts';
import {
  CAT_MAP_PREFIX,
  CAT_SKU_PREFIX,
  IGNORE_SKU_VALUE,
  SKU_MAP_PREFIX,
  buildCatalogIndex,
  catalogSkuKey,
  cleanProductForStock,
  extractSizeWeight,
  formatCatalogProductLabel,
  matchCatalogProductForReceiptItem,
  matchCatalogProductForVendingName,
  normCatalogBarcode,
  normCatalogText,
  normalizeCatalogSizeLabel,
  parseCatalogIdFromRef,
} from './stockCore.ts';
import {
  groupForSubCategory,
  normalizeCategorySelection,
  normalizeDepartment,
  normalizeSubCategory,
  normalizeUom,
} from './retailTaxonomy.ts';
import { classifyReportProduct } from './reportKpiLogic.ts';
import {
  buildCsv,
  buildXlsx,
  round2,
  triggerDownload,
  type ExcelSheetSpec,
  type SheetCell,
} from './storage.ts';
import { parseCsvMatrix } from './vendingLogic.ts';

export {
  CAT_MAP_PREFIX,
  CAT_SKU_PREFIX,
  buildCatalogIndex,
  catalogSkuKey,
  formatCatalogProductLabel,
  matchCatalogProductForReceiptItem,
  matchCatalogProductForVendingName,
  normCatalogBarcode,
  normCatalogText,
  normalizeCatalogSizeLabel,
  parseCatalogIdFromRef,
};

export interface LegacyImportCandidate {
  key: string;
  selected: boolean;
  alreadyRegistered: boolean;
  matchedExistingId?: number;
  sources: string[];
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
  notes: string;
}

export function computeLegacyMemoryCandidateKey(
  m: Pick<MemoryItem, 'name' | 'size' | 'desc'>,
): string | null {
  const cleanRaw = String(m?.name || '').trim();
  if (!cleanRaw) return null;
  const cleaned = cleanProductForStock(cleanRaw);
  const prodName = cleaned.productName || cleanRaw;
  const prodNorm = normCatalogText(prodName);
  if (!prodNorm) return null;
  const sizeParsed = m.size?.trim()
    ? normalizeCatalogSizeLabel(m.size)
    : extractSizeWeight(cleanRaw, m.desc || '');
  return `${prodNorm}::${sizeParsed.sizeKey}`;
}

export function collectLegacyProductCandidates(params: {
  existingProducts: CatalogProduct[];
  memory: Record<string, MemoryItem>;
  receipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>;
  archives: WorkspaceArchiveRecord[];
  vendingData: VendingWorkspaceData;
  reportPrefs: ReportVendingPrefs;
  dismissedKeys?: string[] | Set<string>;
}): LegacyImportCandidate[] {
  const {
    existingProducts,
    memory,
    receipts,
    archives,
    vendingData,
    reportPrefs,
    dismissedKeys,
  } = params;

  const dismissedSet = new Set<string>(
    Array.from(dismissedKeys || [])
      .map((k) => String(k || '').trim().toUpperCase())
      .filter(Boolean),
  );

  const index = buildCatalogIndex(existingProducts);
  const candMap = new Map<
    string,
    {
      name: string;
      sizeLabel: string;
      sizeKey: string;
      brand: string;
      uom: UomUnit;
      defaultPack: number | null;
      costPrice: number | null;
      sellingPrice: number | null;
      barcode: string;
      supplierAliases: Set<string>;
      vendingAliases: Set<string>;
      sources: Set<string>;
      notes: string;
    }
  >();

  const ensureCandidate = (
    rawName: string,
    opts?: {
      size?: string;
      desc?: string;
      brand?: string;
      uom?: string;
      pack?: number | null;
      costPrice?: number | null;
      sellingPrice?: number | null;
      barcode?: string;
      supplierAlias?: string;
      vendingAlias?: string;
      source: string;
      keepExactName?: boolean;
    },
  ) => {
    const cleanRaw = String(rawName || '').trim();
    if (!cleanRaw) return;
    const cleaned = opts?.keepExactName
      ? { productName: cleanRaw, productKey: normCatalogText(cleanRaw) }
      : cleanProductForStock(cleanRaw);
    const prodName = cleaned.productName || cleanRaw;
    const prodNorm = normCatalogText(prodName);
    if (!prodNorm) return;

    const sizeParsed = opts?.size?.trim()
      ? normalizeCatalogSizeLabel(opts.size)
      : extractSizeWeight(cleanRaw, opts?.desc || '');
    const candKey = `${prodNorm}::${sizeParsed.sizeKey}`;

    let entry = candMap.get(candKey);
    if (!entry) {
      entry = {
        name: prodName,
        sizeLabel: sizeParsed.sizeLabel,
        sizeKey: sizeParsed.sizeKey,
        brand: (opts?.brand || '').trim(),
        uom: normalizeUom(opts?.uom),
        defaultPack:
          opts?.pack && Number.isFinite(opts.pack) && opts.pack > 0
            ? Math.round(opts.pack)
            : null,
        costPrice:
          opts?.costPrice != null && Number.isFinite(opts.costPrice) && opts.costPrice >= 0
            ? round2(opts.costPrice)
            : null,
        sellingPrice:
          opts?.sellingPrice != null && Number.isFinite(opts.sellingPrice) && opts.sellingPrice >= 0
            ? round2(opts.sellingPrice)
            : null,
        barcode: (opts?.barcode || '').trim(),
        supplierAliases: new Set<string>(),
        vendingAliases: new Set<string>(),
        sources: new Set<string>(),
        notes: (opts?.desc || '').trim(),
      };
      candMap.set(candKey, entry);
    } else {
      if (!entry.brand && opts?.brand?.trim()) entry.brand = opts.brand.trim();
      if (!entry.defaultPack && opts?.pack && opts.pack > 0) {
        entry.defaultPack = Math.round(opts.pack);
      }
      if (entry.costPrice == null && opts?.costPrice != null && opts.costPrice >= 0) {
        entry.costPrice = round2(opts.costPrice);
      }
      if (entry.sellingPrice == null && opts?.sellingPrice != null && opts.sellingPrice >= 0) {
        entry.sellingPrice = round2(opts.sellingPrice);
      }
      if (!entry.barcode && opts?.barcode?.trim()) entry.barcode = opts.barcode.trim();
      if (!entry.notes && opts?.desc?.trim()) entry.notes = opts.desc.trim();
    }

    if (opts?.supplierAlias?.trim()) entry.supplierAliases.add(opts.supplierAlias.trim());
    if (opts?.vendingAlias?.trim()) entry.vendingAliases.add(opts.vendingAlias.trim());
    entry.sources.add(opts?.source || 'Legacy');
  };

  Object.values(memory || {}).forEach((m) => {
    if (!m || !m.name?.trim()) return;
    ensureCandidate(m.name, {
      size: m.size,
      desc: m.desc,
      brand: m.brand,
      pack: m.pack ?? null,
      barcode: m.code,
      supplierAlias: m.name.trim(),
      source: 'Product memory',
    });
  });

  const allReceipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>> = [...receipts];
  archives.forEach((a) => {
    if (Array.isArray(a.receipts)) allReceipts.push(...a.receipts);
  });

  allReceipts.forEach((r) => {
    if (r.status === 'reading' || r.status === 'queued') return;
    (r.items || []).forEach((it) => {
      if (!it.name?.trim()) return;
      const unitAmt =
        it.amount != null && it.qty && it.pack && it.qty * it.pack > 0
          ? Math.abs(it.amount) / (Math.abs(it.qty) * it.pack)
          : it.unit != null && it.pack && it.pack > 0
            ? Math.abs(it.unit) / it.pack
            : null;
      if (Array.isArray(it.breakdown) && it.breakdown.some((b) => b.name.trim() && b.units > 0)) {
        it.breakdown.forEach((b) => {
          if (!b.name.trim() || !(b.units > 0)) return;
          const bName = b.variant?.trim()
            ? b.name.toLowerCase().includes(b.variant.trim().toLowerCase())
              ? b.name.trim()
              : `${b.name.trim()} - ${b.variant.trim()}`
            : b.name.trim();
          ensureCandidate(bName, {
            size: b.size || it.size,
            brand: it.brand,
            uom: it.uom,
            costPrice: unitAmt,
            source: 'Receipt breakdown',
            keepExactName: true,
          });
        });
      } else {
        ensureCandidate(it.name, {
          size: it.size,
          desc: it.desc,
          brand: it.brand,
          uom: it.uom,
          pack: it.pack,
          costPrice: unitAmt,
          barcode: it.code,
          supplierAlias: it.name.trim(),
          source: 'Supplier receipts',
        });
      }
    });
  });

  const allStockEdits: Array<VendingWorkspaceData['stockEdits']> = [vendingData.stockEdits || {}];
  archives.forEach((a) => {
    if (a.vending?.stockEdits) allStockEdits.push(a.vending.stockEdits);
  });
  allStockEdits.forEach((edits) => {
    Object.entries(edits || {}).forEach(([k, v]) => {
      if (!v || k.startsWith('__raw__:')) return;
      if (v.productName?.trim()) {
        ensureCandidate(v.productName, {
          size: v.sizeLabel,
          costPrice: v.unitCost ?? null,
          source: 'Stock ledger',
          keepExactName: true,
        });
      }
    });
  });

  const allMappings: Record<string, string> = {};
  archives
    .slice()
    .reverse()
    .forEach((a) => Object.assign(allMappings, a.vending?.mappings || {}));
  Object.assign(allMappings, vendingData.mappings || {});

  const allSales = [
    ...(vendingData.sales || []),
    ...archives.flatMap((a) => a.vending?.sales || []),
  ];
  const distinctPosNames = new Set<string>();
  allSales.forEach((s) => {
    const nm = (s.productClean || s.productRaw || '').trim();
    if (nm) distinctPosNames.add(nm);
  });

  distinctPosNames.forEach((posName) => {
    const rawTarget = allMappings[posName];
    const skuTarget = allMappings[`${SKU_MAP_PREFIX}${posName}`];
    if (skuTarget && skuTarget.includes('::') && !skuTarget.startsWith('__')) {
      const [pkPart, szPart] = skuTarget.split('::');
      const key = `${normCatalogText(pkPart)}::${szPart}`;
      const existing = candMap.get(key);
      if (existing) {
        existing.vendingAliases.add(posName);
        existing.sources.add('POS mapping');
        return;
      }
    }
    if (rawTarget && !rawTarget.startsWith('__')) {
      const cleaned = cleanProductForStock(rawTarget);
      const sz = extractSizeWeight(rawTarget);
      const key = `${normCatalogText(cleaned.productName)}::${sz.sizeKey}`;
      const existing = candMap.get(key);
      if (existing) {
        existing.vendingAliases.add(posName);
        existing.sources.add('POS mapping');
      }
    }
  });

  const results: LegacyImportCandidate[] = [];
  for (const [key, c] of candMap.entries()) {
    if (dismissedSet.has(key.toUpperCase())) continue;
    const cls = classifyReportProduct(c.name, reportPrefs);
    const matchedExisting = matchCatalogProductForReceiptItem(
      {
        code: c.barcode,
        name: c.name,
        size: c.sizeLabel,
        desc: c.notes,
      },
      existingProducts,
      index,
    );
    const alreadyRegistered = Boolean(matchedExisting);
    const subCategory = cls.subCategory;
    const categoryGroup =
      subCategory !== 'Uncategorized' ? groupForSubCategory(subCategory) : cls.group;

    results.push({
      key,
      selected: !alreadyRegistered,
      alreadyRegistered,
      matchedExistingId: matchedExisting?.id,
      sources: [...c.sources].sort(),
      skuCode: '',
      name: c.name,
      sizeLabel: c.sizeLabel,
      brand: c.brand,
      categoryGroup,
      subCategory,
      uom: c.uom,
      defaultPack: c.defaultPack,
      sellingPrice: c.sellingPrice,
      costPrice: c.costPrice,
      minStock: 5,
      barcode: c.barcode,
      supplierAliases: [...c.supplierAliases],
      vendingAliases: [...c.vendingAliases],
      notes: c.notes,
    });
  }

  return results.sort(
    (a, b) =>
      Number(a.alreadyRegistered) - Number(b.alreadyRegistered) ||
      a.name.localeCompare(b.name) ||
      a.sizeLabel.localeCompare(b.sizeLabel),
  );
}

const VALID_CATALOG_FIELDS = new Set<CatalogProductUpdateField>([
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

const NULLISH_CELL_RE =
  /^(?:null|nil|none|n\/a|na|nan|undefined|-|--|—|–|#n\/a|#value!|#ref!|#name\?|#div\/0!|#null!)$/i;

export function isNullishCatalogToken(raw: unknown): boolean {
  if (raw == null) return true;
  const s = String(raw).trim();
  return !s || NULLISH_CELL_RE.test(s);
}

function cleanBoundedString(raw: unknown, maxLen: number): string {
  if (isNullishCatalogToken(raw)) return '';
  let s = String(raw).trim();
  // Unwrap CSV formula neutralization prefix added by buildCsv when exporting
  if (/^'[=+\-@]/.test(s)) s = s.slice(1).trim();
  return s.slice(0, maxLen).trim();
}

export function sanitizeProductInputClient(
  raw: CatalogProductInput,
): CatalogProductInput {
  const name = cleanBoundedString(raw.name, 160);
  const rawSize = cleanBoundedString(raw.sizeLabel, 60);
  const sz = normalizeCatalogSizeLabel(rawSize || 'Standard');
  const safeSizeLabel = sz.sizeLabel.slice(0, 60).trim() || 'Standard';
  const { group, subCategory } = normalizeCategorySelection(
    isNullishCatalogToken(raw.categoryGroup) ? 'Other' : raw.categoryGroup,
    isNullishCatalogToken(raw.subCategory) ? 'Uncategorized' : raw.subCategory,
  );
  let packNum: number | null = null;
  if (raw.defaultPack != null && !isNullishCatalogToken(raw.defaultPack)) {
    const p = Math.round(Number(raw.defaultPack));
    if (Number.isFinite(p) && p >= 1 && p <= 1000) packNum = p;
  }
  const optPrice = (v: unknown): number | null => {
    if (v == null || v === '' || isNullishCatalogToken(v)) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
  };
  let minStockNum = 5;
  if (raw.minStock != null && !isNullishCatalogToken(raw.minStock)) {
    const m = Number(raw.minStock);
    if (Number.isFinite(m) && m >= 0 && m <= 100_000) {
      minStockNum = round2(m);
    }
  }

  const dedupeStrings = (arr: string[] | undefined) => {
    const seen = new Set<string>();
    const out: string[] = [];
    (arr || []).slice(0, 100).forEach((s) => {
      const t = cleanBoundedString(s, 160);
      const k = normCatalogText(t);
      if (t && k && !seen.has(k)) {
        seen.add(k);
        out.push(t);
      }
    });
    return out;
  };

  const validId =
    typeof raw.id === 'number' && Number.isInteger(raw.id) && raw.id > 0
      ? raw.id
      : undefined;
  const providedFields = Array.isArray(raw.providedFields)
    ? raw.providedFields.filter((f) => VALID_CATALOG_FIELDS.has(f))
    : undefined;

  return {
    ...(validId ? { id: validId } : {}),
    ...(providedFields ? { providedFields } : {}),
    skuCode: cleanBoundedString(raw.skuCode, 60),
    name,
    sizeLabel: safeSizeLabel,
    brand: cleanBoundedString(raw.brand, 80),
    categoryGroup: group.slice(0, 60) as ProductCategoryGroup,
    subCategory: subCategory.slice(0, 80) as ProductSubCategory,
    uom: normalizeUom(isNullishCatalogToken(raw.uom) ? 'pcs' : raw.uom),
    defaultPack: packNum,
    sellingPrice: optPrice(raw.sellingPrice),
    costPrice: optPrice(raw.costPrice),
    minStock: minStockNum,
    barcode: cleanBoundedString(raw.barcode, 80),
    supplierAliases: dedupeStrings(raw.supplierAliases),
    vendingAliases: dedupeStrings(raw.vendingAliases),
    active: raw.active !== false,
    notes: cleanBoundedString(raw.notes, 400),
  };
}

export interface UnlinkedVendingNameCandidate {
  name: string;
  normKey: string;
  sampleRaw: string;
  barcode?: string;
  skuCode?: string;
  unitsSold: number;
  salesAmount: number;
  machines: string[];
  lastSaleDate: string;
  legacyMappedTarget: string;
}

const OLD_STOCK_MARKER = '__OLD_STOCK__';

export function collectUnlinkedVendingNames(params: {
  existingProducts: CatalogProduct[];
  sales: VendingSaleRow[];
  archives: WorkspaceArchiveRecord[];
  mappings: Record<string, string>;
}): UnlinkedVendingNameCandidate[] {
  const { existingProducts, sales, archives, mappings } = params;
  const index = buildCatalogIndex(existingProducts);

  const allMappings: Record<string, string> = {};
  archives
    .slice()
    .reverse()
    .forEach((a) => Object.assign(allMappings, a.vending?.mappings || {}));
  Object.assign(allMappings, mappings || {});

  const allSales: VendingSaleRow[] = [
    ...(sales || []),
    ...archives.flatMap((a) => a.vending?.sales || []),
  ];

  const grouped = new Map<
    string,
    {
      name: string;
      sampleRaw: string;
      barcode: string;
      skuCode: string;
      unitsSold: number;
      salesAmount: number;
      machines: Set<string>;
      lastSaleDate: string;
    }
  >();

  for (const s of allSales) {
    if (s.isVoid || /void|fail|error|cancel|unsuccess|not\s*dispens/i.test(s.status || '')) {
      continue;
    }
    const clean = (s.productClean || s.productRaw || '').trim();
    if (!clean) continue;
    const nk = normCatalogText(clean);
    if (!nk) continue;

    let entry = grouped.get(nk);
    if (!entry) {
      entry = {
        name: clean,
        sampleRaw: (s.productRaw || clean).trim(),
        barcode: (s.barcode || '').trim(),
        skuCode: (s.skuCode || '').trim(),
        unitsSold: 0,
        salesAmount: 0,
        machines: new Set<string>(),
        lastSaleDate: s.dateIso || '',
      };
      grouped.set(nk, entry);
    } else {
      if (!entry.barcode && s.barcode) entry.barcode = s.barcode.trim();
      if (!entry.skuCode && s.skuCode) entry.skuCode = s.skuCode.trim();
    }
    entry.unitsSold = Math.round((entry.unitsSold + (s.qty || 0)) * 100) / 100;
    entry.salesAmount = Math.round((entry.salesAmount + (s.sales || 0)) * 100) / 100;
    if (s.machine?.trim()) entry.machines.add(s.machine.trim());
    if (s.dateIso && s.dateIso > entry.lastSaleDate) {
      entry.lastSaleDate = s.dateIso;
    }
  }

  const out: UnlinkedVendingNameCandidate[] = [];
  for (const [nk, entry] of grouped.entries()) {
    const skuMap = allMappings[`${SKU_MAP_PREFIX}${entry.name}`];
    const vendMap = allMappings[entry.name];
    if (
      skuMap === IGNORE_SKU_VALUE ||
      skuMap === OLD_STOCK_MARKER ||
      vendMap === OLD_STOCK_MARKER ||
      vendMap === IGNORE_SKU_VALUE
    ) {
      continue;
    }

    const matched = matchCatalogProductForVendingName(
      entry.name,
      allMappings,
      existingProducts,
      index,
      { barcode: entry.barcode, skuCode: entry.skuCode },
    );
    if (matched) continue;

    const legacyTarget =
      (skuMap && !skuMap.startsWith('__') && !skuMap.startsWith('cat:') ? skuMap : '') ||
      (vendMap && !vendMap.startsWith('__') && !vendMap.startsWith('cat:') ? vendMap : '');

    out.push({
      name: entry.name,
      normKey: nk,
      sampleRaw: entry.sampleRaw,
      barcode: entry.barcode || undefined,
      skuCode: entry.skuCode || undefined,
      unitsSold: entry.unitsSold,
      salesAmount: entry.salesAmount,
      machines: [...entry.machines].sort(),
      lastSaleDate: entry.lastSaleDate,
      legacyMappedTarget: legacyTarget,
    });
  }

  return out.sort((a, b) => b.unitsSold - a.unitsSold || a.name.localeCompare(b.name));
}

function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  }
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    if ('error' in obj) return '';
    if ('result' in obj) return cellText(obj.result);
    if ('text' in obj) return String(obj.text ?? '').trim();
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((r: { text?: string }) => r?.text || '').join('').trim();
    }
  }
  return String(v).trim();
}

function parseDelimitedText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const hasComma = firstLine.includes(',');
  if (!hasComma && (firstLine.includes(';') || firstLine.includes('\t'))) {
    const delim = firstLine.includes('\t') ? '\t' : ';';
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQ = false;
    for (let i = 0; i < clean.length; i++) {
      const c = clean[i];
      if (inQ) {
        if (c === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQ = false;
          }
        } else {
          field += c;
        }
      } else if (c === '"') {
        inQ = true;
      } else if (c === delim) {
        row.push(field.trim());
        field = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && clean[i + 1] === '\n') i++;
        row.push(field.trim());
        if (row.some((x) => x !== '')) rows.push(row);
        row = [];
        field = '';
      } else {
        field += c;
      }
    }
    if (field !== '' || row.length) {
      row.push(field.trim());
      if (row.some((x) => x !== '')) rows.push(row);
    }
    return rows;
  }
  return parseCsvMatrix(clean);
}

export interface CatalogImportParseResult {
  items: CatalogProductInput[];
  skippedRows: number;
  skippedReasons: Array<{ rowNum: number; reason: string }>;
  warnings: Array<{ rowNum: number; name: string; message: string }>;
  headersFound: string[];
  recognizedColumns: string[];
}

export async function parseCatalogImportXlsx(file: File): Promise<CatalogImportParseResult> {
  if (/\.xls$/i.test(file.name)) {
    throw new Error(
      'Legacy .xls binary format is not supported. Please save the spreadsheet as .xlsx or .csv and upload again.',
    );
  }

  let matrix: string[][] = [];
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') {
    matrix = parseDelimitedText(await file.text());
  } else {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.getWorksheet('Master Products') || wb.worksheets[0];
    if (ws) {
      ws.eachRow({ includeEmpty: false }, (row) => {
        const arr: string[] = [];
        const maxCol = Math.max(row.cellCount, row.actualCellCount, 1);
        for (let c = 1; c <= maxCol; c++) arr.push(cellText(row.getCell(c).value));
        while (arr.length > 0 && arr[arr.length - 1] === '') arr.pop();
        if (arr.some((x) => x !== '')) matrix.push(arr);
      });
    }
  }

  if (matrix.length < 2) {
    return {
      items: [],
      skippedRows: 0,
      skippedReasons: [],
      warnings: [],
      headersFound: matrix[0] || [],
      recognizedColumns: [],
    };
  }

  const nameHeaderRx = /^(?:product\s*name|canonical\s*product\s*name|item\s*name|name|product|description)$/i;
  let headerRowIdx = 0;
  for (let rIdx = 0; rIdx < Math.min(5, matrix.length - 1); rIdx++) {
    if (matrix[rIdx].some((cell) => nameHeaderRx.test(cell.trim()))) {
      headerRowIdx = rIdx;
      break;
    }
  }

  const rawHeaders = matrix[headerRowIdx].map((h) => h.trim());
  const lower = rawHeaders.map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim());
  const findCol = (patterns: RegExp[]): number => {
    for (const rx of patterns) {
      const idx = lower.findIndex((h) => h && rx.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const cId = findCol([/^(?:id|product\s*id|catalog\s*id)$/]);
  const cSku = findCol([/^(?:sku\s*code|internal\s*sku\s*code|sku|item\s*code)$/]);
  const cName = findCol([/^(?:product\s*name|canonical\s*product\s*name|item\s*name|name|product|description)$/]);
  const cSize = findCol([/^(?:size\s*\/?\s*weight|size|weight|pack\s*size|variant)$/]);
  const cBrand = findCol([/^brand$/]);
  const cDept = findCol([/^(?:department|category\s*group|dept|group|category)$/]);
  const cSub = findCol([/^(?:sub-?category|sub\s*group|subcategory)$/]);
  const cUom = findCol([/^(?:uom|unit|unit\s*of\s*measure)$/]);
  const cPack = findCol([/^(?:default\s*pack|default\s*units\s*\/?\s*pack|pack|units\s*per\s*pack)$/]);
  const cSell = findCol([/^(?:selling\s*price|retail\s*price|rsp|unit\s*price|price)(?:\s*\(.*\))?$/]);
  const cCost = findCol([/^(?:cost\s*price|cost|unit\s*cost)(?:\s*\(.*\))?$/]);
  const cMin = findCol([/^(?:min\s*stock|min\s*stock\s*alert|reorder\s*(?:level|threshold|min)|par\s*level)(?:\s*\(.*\))?$/]);
  const cBarcode = findCol([/^(?:barcode|ean|upc|gtin)(?:\s*\(.*\))?$/]);
  const cStatus = findCol([/^(?:status|active)$/]);
  const cSupAlias = findCol([/supplier.*alias/]);
  const cPosAlias = findCol([/(?:pos|vending).*alias/]);
  const cNotes = findCol([/^notes?$/]);

  if (cName < 0) {
    return {
      items: [],
      skippedRows: Math.max(0, matrix.length - headerRowIdx - 1),
      skippedReasons: [
        {
          rowNum: headerRowIdx + 1,
          reason: 'Required column "Product Name" (or "Name") was not found in the header row.',
        },
      ],
      warnings: [],
      headersFound: rawHeaders,
      recognizedColumns: [],
    };
  }

  const recognizedColumns = [
    cId >= 0 ? rawHeaders[cId] : null,
    cSku >= 0 ? rawHeaders[cSku] : null,
    cBarcode >= 0 ? rawHeaders[cBarcode] : null,
    rawHeaders[cName],
    cSize >= 0 ? rawHeaders[cSize] : null,
    cBrand >= 0 ? rawHeaders[cBrand] : null,
    cDept >= 0 ? rawHeaders[cDept] : null,
    cSub >= 0 ? rawHeaders[cSub] : null,
    cUom >= 0 ? rawHeaders[cUom] : null,
    cPack >= 0 ? rawHeaders[cPack] : null,
    cSell >= 0 ? rawHeaders[cSell] : null,
    cCost >= 0 ? rawHeaders[cCost] : null,
    cMin >= 0 ? rawHeaders[cMin] : null,
    cStatus >= 0 ? rawHeaders[cStatus] : null,
    cSupAlias >= 0 ? rawHeaders[cSupAlias] : null,
    cPosAlias >= 0 ? rawHeaders[cPosAlias] : null,
    cNotes >= 0 ? rawHeaders[cNotes] : null,
  ].filter((x): x is string => Boolean(x));

  const splitAliases = (raw: string): string[] => {
    if (isNullishCatalogToken(raw)) return [];
    let unescaped = raw.trim();
    if (/^'[=+\-@]/.test(unescaped)) unescaped = unescaped.slice(1).trim();
    return unescaped
      .split(/[,\n;|]+/)
      .map((s) => cleanBoundedString(s, 160))
      .filter(Boolean);
  };

  const parseOptFloatField = (
    raw: string,
    opts?: { integer?: boolean; min?: number; max?: number },
  ): { value: number | null; invalidReason?: string } => {
    const trimmed = String(raw || '').trim();
    if (isNullishCatalogToken(trimmed)) return { value: null };
    let cleaned = trimmed.replace(/^(?:RM|USD|SGD|\$|MYR)\s*/i, '').replace(/,/g, '').trim();
    if (/^'[=+\-@]/.test(cleaned)) cleaned = cleaned.slice(1).trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
      return { value: null, invalidReason: `"${trimmed}" is not a valid number` };
    }
    const n = Number(cleaned);
    if (!Number.isFinite(n)) {
      return { value: null, invalidReason: `"${trimmed}" is not finite` };
    }
    const min = opts?.min ?? 0;
    const max = opts?.max ?? Number.MAX_SAFE_INTEGER;
    if (n < min || n > max) {
      return {
        value: null,
        invalidReason: `${n} is outside valid range (${min}–${max})`,
      };
    }
    return { value: opts?.integer ? Math.round(n) : round2(n) };
  };

  const KNOWN_UOM_INPUTS = new Set([
    'pcs',
    'pc',
    'piece',
    'pieces',
    'unit',
    'units',
    'pack',
    'pkt',
    'pck',
    'box',
    'ctn',
    'carton',
    'case',
    'kg',
    'kilo',
    'kilogram',
    'g',
    'gm',
    'gram',
    'grams',
    'l',
    'ltr',
    'liter',
    'litre',
  ]);

  const items: CatalogProductInput[] = [];
  let skippedRows = 0;
  const skippedReasons: Array<{ rowNum: number; reason: string }> = [];
  const warnings: Array<{ rowNum: number; name: string; message: string }> = [];

  for (let i = headerRowIdx + 1; i < matrix.length && items.length < 5000; i++) {
    const rowNum = i + 1;
    const r = matrix[i];
    const rawName = (r[cName] || '').trim();
    const name = cleanBoundedString(rawName, 160);
    if (!name) {
      skippedRows += 1;
      skippedReasons.push({
        rowNum,
        reason: rawName
          ? `Row ${rowNum}: Product Name ("${rawName}") cannot be null/blank`
          : `Row ${rowNum}: Empty Product Name`,
      });
      continue;
    }

    if (rawName.length > 160) {
      warnings.push({
        rowNum,
        name,
        message: 'Product Name exceeded 160 characters and was truncated.',
      });
    }

    const rowProvidedFields: CatalogProductUpdateField[] = ['name'];
    if (cSku >= 0) rowProvidedFields.push('skuCode');
    if (cSize >= 0) rowProvidedFields.push('sizeLabel');
    if (cBrand >= 0) rowProvidedFields.push('brand');
    if (cDept >= 0) rowProvidedFields.push('categoryGroup');
    if (cSub >= 0) rowProvidedFields.push('subCategory');
    if (cPack >= 0) rowProvidedFields.push('defaultPack');
    if (cSell >= 0) rowProvidedFields.push('sellingPrice');
    if (cCost >= 0) rowProvidedFields.push('costPrice');
    if (cBarcode >= 0) rowProvidedFields.push('barcode');
    if (cSupAlias >= 0) rowProvidedFields.push('supplierAliases');
    if (cPosAlias >= 0) rowProvidedFields.push('vendingAliases');
    if (cNotes >= 0) rowProvidedFields.push('notes');

    // Optional exported ID for matching edited exports safely
    let parsedId: number | undefined;
    if (cId >= 0 && !isNullishCatalogToken(r[cId])) {
      const nId = Number(String(r[cId]).replace(/,/g, '').trim());
      if (Number.isInteger(nId) && nId > 0) parsedId = nId;
    }

    const rawDept = cDept >= 0 ? cleanBoundedString(r[cDept], 60) : '';
    const rawSub = cSub >= 0 ? cleanBoundedString(r[cSub], 80) : '';
    const dept = normalizeDepartment(rawDept);
    const sub = normalizeSubCategory(rawSub);

    let uomVal: UomUnit = 'pcs';
    if (cUom >= 0 && !isNullishCatalogToken(r[cUom])) {
      rowProvidedFields.push('uom');
      const uRaw = cleanBoundedString(r[cUom], 30).toLowerCase();
      if (!KNOWN_UOM_INPUTS.has(uRaw)) {
        warnings.push({
          rowNum,
          name,
          message: `Unknown UOM "${r[cUom]}" defaulted to "pcs".`,
        });
      }
      uomVal = normalizeUom(uRaw);
    }

    const packParsed =
      cPack >= 0
        ? parseOptFloatField(r[cPack] || '', { integer: true, min: 1, max: 1000 })
        : { value: null };
    if (packParsed.invalidReason) {
      warnings.push({
        rowNum,
        name,
        message: `Default Pack (${packParsed.invalidReason}) set to null.`,
      });
    }

    const sellParsed =
      cSell >= 0
        ? parseOptFloatField(r[cSell] || '', { min: 0 })
        : { value: null };
    if (sellParsed.invalidReason) {
      warnings.push({
        rowNum,
        name,
        message: `Selling Price (${sellParsed.invalidReason}) set to null.`,
      });
    }

    const costParsed =
      cCost >= 0
        ? parseOptFloatField(r[cCost] || '', { min: 0 })
        : { value: null };
    if (costParsed.invalidReason) {
      warnings.push({
        rowNum,
        name,
        message: `Cost Price (${costParsed.invalidReason}) set to null.`,
      });
    }

    let minStockVal = 5;
    if (cMin >= 0 && !isNullishCatalogToken(r[cMin])) {
      const minParsed = parseOptFloatField(r[cMin] || '', { min: 0, max: 100_000 });
      if (minParsed.value != null) {
        minStockVal = minParsed.value;
        rowProvidedFields.push('minStock');
      } else if (minParsed.invalidReason) {
        warnings.push({
          rowNum,
          name,
          message: `Min Stock (${minParsed.invalidReason}) defaulted to 5.`,
        });
      }
    }

    let active = true;
    if (cStatus >= 0 && !isNullishCatalogToken(r[cStatus])) {
      const stRaw = cleanBoundedString(r[cStatus], 30).toLowerCase();
      if (/^(?:inactive|archived|disabled|false|no|0)$/.test(stRaw)) {
        active = false;
        rowProvidedFields.push('active');
      } else if (/^(?:active|enabled|true|yes|1)$/.test(stRaw)) {
        active = true;
        rowProvidedFields.push('active');
      } else {
        warnings.push({
          rowNum,
          name,
          message: `Unrecognized Status "${r[cStatus]}" kept as Active.`,
        });
      }
    }

    items.push(
      sanitizeProductInputClient({
        ...(parsedId ? { id: parsedId } : {}),
        providedFields: rowProvidedFields,
        skuCode: cSku >= 0 ? r[cSku] : '',
        name,
        sizeLabel: cSize >= 0 ? r[cSize] : 'Standard',
        brand: cBrand >= 0 ? r[cBrand] : '',
        categoryGroup: dept,
        subCategory: sub,
        uom: uomVal,
        defaultPack: packParsed.value,
        sellingPrice: sellParsed.value,
        costPrice: costParsed.value,
        minStock: minStockVal,
        barcode: cBarcode >= 0 ? r[cBarcode] : '',
        supplierAliases: cSupAlias >= 0 ? splitAliases(r[cSupAlias] || '') : [],
        vendingAliases: cPosAlias >= 0 ? splitAliases(r[cPosAlias] || '') : [],
        active,
        notes: cNotes >= 0 ? r[cNotes] : '',
      }),
    );
  }

  return {
    items,
    skippedRows,
    skippedReasons: skippedReasons.slice(0, 50),
    warnings: warnings.slice(0, 100),
    headersFound: rawHeaders,
    recognizedColumns,
  };
}

export function buildCatalogExportTable(
  exportedProducts: CatalogProduct[],
  currency = 'RM',
): { head: SheetCell[]; rows: SheetCell[][] } {
  const head: SheetCell[] = [
    'ID',
    'SKU Code',
    'Barcode',
    'Product Name',
    'Size / Weight',
    'Brand',
    'Department',
    'Sub-Category',
    'UOM',
    'Default Pack',
    `Selling Price (${currency})`,
    `Cost Price (${currency})`,
    'Margin %',
    'Min Stock',
    'Status',
    'Supplier Aliases',
    'POS Aliases',
    'Notes',
  ];

  const rows: SheetCell[][] = exportedProducts.map((p) => {
    const marginPct =
      p.sellingPrice != null && p.sellingPrice > 0 && p.costPrice != null
        ? round2(((p.sellingPrice - p.costPrice) / p.sellingPrice) * 100)
        : '';
    return [
      p.id,
      p.skuCode || '',
      p.barcode || '',
      p.name,
      p.sizeLabel || 'Standard',
      p.brand || '',
      p.categoryGroup,
      p.subCategory,
      p.uom || 'pcs',
      p.defaultPack ?? '',
      p.sellingPrice ?? '',
      p.costPrice ?? '',
      marginPct,
      p.minStock ?? 5,
      p.active ? 'Active' : 'Archived',
      (p.supplierAliases || []).join(', '),
      (p.vendingAliases || []).join(', '),
      p.notes || '',
    ];
  });

  return { head, rows };
}

export function exportCatalogProductsCsv(
  exportedProducts: CatalogProduct[],
  currency = 'RM',
): string {
  const { head, rows } = buildCatalogExportTable(exportedProducts, currency);
  const stamp = new Date().toISOString().slice(0, 10);
  const fn = `Master-Product-Catalog_${stamp}.csv`;
  triggerDownload(fn, buildCsv([head, ...rows]));
  return fn;
}

export async function exportCatalogProductsXlsx(
  exportedProducts: CatalogProduct[],
  allProducts: CatalogProduct[],
  filterSummary?: string,
  currency = 'RM',
): Promise<string> {
  const { head: productHead, rows: productRows } = buildCatalogExportTable(
    exportedProducts,
    currency,
  );

  const catMap = new Map<
    string,
    {
      group: string;
      sub: string;
      total: number;
      active: number;
      archived: number;
      withBarcode: number;
      missingPricing: number;
    }
  >();
  for (const p of exportedProducts) {
    const key = `${p.categoryGroup}\t${p.subCategory}`;
    let row = catMap.get(key);
    if (!row) {
      row = {
        group: p.categoryGroup,
        sub: p.subCategory,
        total: 0,
        active: 0,
        archived: 0,
        withBarcode: 0,
        missingPricing: 0,
      };
      catMap.set(key, row);
    }
    row.total++;
    if (p.active) row.active++;
    else row.archived++;
    if (p.barcode?.trim()) row.withBarcode++;
    if (p.sellingPrice == null || p.costPrice == null) {
      row.missingPricing++;
    }
  }

  const catSorted = [...catMap.values()].sort(
    (a, b) => a.group.localeCompare(b.group) || a.sub.localeCompare(b.sub),
  );
  const catHead: SheetCell[] = [
    'Department',
    'Sub-Category',
    'Total SKUs',
    'Active',
    'Archived',
    'With Barcode',
    'Missing Price / Cost',
  ];
  const catDataStart = 2;
  const catDataEnd = catDataStart + Math.max(0, catSorted.length - 1);
  const catRows: SheetCell[][] = catSorted.map((c) => [
    c.group,
    c.sub,
    c.total,
    c.active,
    c.archived,
    c.withBarcode,
    c.missingPricing,
  ]);
  const catTotalRow: SheetCell[] = catSorted.length
    ? [
        'Total',
        filterSummary ? `Filter: ${filterSummary}` : `All (${allProducts.length} in DB)`,
        { f: `SUM(C${catDataStart}:C${catDataEnd})`, v: exportedProducts.length },
        {
          f: `SUM(D${catDataStart}:D${catDataEnd})`,
          v: catSorted.reduce((a, c) => a + c.active, 0),
        },
        {
          f: `SUM(E${catDataStart}:E${catDataEnd})`,
          v: catSorted.reduce((a, c) => a + c.archived, 0),
        },
        {
          f: `SUM(F${catDataStart}:F${catDataEnd})`,
          v: catSorted.reduce((a, c) => a + c.withBarcode, 0),
        },
        {
          f: `SUM(G${catDataStart}:G${catDataEnd})`,
          v: catSorted.reduce((a, c) => a + c.missingPricing, 0),
        },
      ]
    : ['Total', '', 0, 0, 0, 0, 0];

  const aliasHead: SheetCell[] = [
    'Product ID',
    'Canonical Product',
    'Department',
    'Alias Type',
    'Alias / Source Name',
  ];
  const aliasRows: SheetCell[][] = [];
  for (const p of exportedProducts) {
    const label = formatCatalogProductLabel(p);
    for (const a of p.supplierAliases || []) {
      aliasRows.push([p.id, label, p.categoryGroup, 'Supplier / Receipt', a]);
    }
    for (const a of p.vendingAliases || []) {
      aliasRows.push([p.id, label, p.categoryGroup, 'POS System', a]);
    }
  }

  const specs: ExcelSheetSpec[] = [
    {
      name: 'Master Products',
      rows: [productHead, ...productRows],
      widths: [8, 14, 18, 28, 14, 14, 16, 24, 8, 12, 16, 15, 11, 11, 11, 32, 32, 26],
      fmts: { 0: '#,##0', 9: '#,##0', 10: '#,##0.00', 11: '#,##0.00', 12: '0.0', 13: '#,##0' },
      wrap: [15, 16, 17],
      freeze: 1,
      filter: productRows.length + 1,
    },
    {
      name: 'Department Summary',
      rows: [catHead, ...catRows, catTotalRow],
      widths: [18, 28, 14, 12, 12, 14, 18],
      fmts: { 2: '#,##0', 3: '#,##0', 4: '#,##0', 5: '#,##0', 6: '#,##0' },
      freeze: 1,
      totalRow: true,
    },
    {
      name: 'Alias Directory',
      rows: [aliasHead, ...aliasRows],
      widths: [12, 34, 20, 20, 40],
      fmts: { 0: '#,##0' },
      freeze: 1,
      filter: aliasRows.length + 1,
    },
  ];

  const stamp = new Date().toISOString().slice(0, 10);
  const fn = `Master-Product-Catalog_${stamp}.xlsx`;
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}

