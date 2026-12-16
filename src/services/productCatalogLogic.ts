import ExcelJS from 'exceljs';
import type {
  CatalogProduct,
  CatalogProductInput,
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

export function sanitizeProductInputClient(
  raw: CatalogProductInput,
): CatalogProductInput {
  const name = String(raw.name || '').trim();
  const sz = normalizeCatalogSizeLabel(raw.sizeLabel);
  const { group, subCategory } = normalizeCategorySelection(
    raw.categoryGroup,
    raw.subCategory,
  );
  const packNum =
    raw.defaultPack != null && Number.isFinite(Number(raw.defaultPack)) && Number(raw.defaultPack) > 0
      ? Math.round(Number(raw.defaultPack))
      : null;
  const optPrice = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
  };
  const minStockNum =
    raw.minStock != null && Number.isFinite(Number(raw.minStock)) && Number(raw.minStock) >= 0
      ? Math.round(Number(raw.minStock))
      : 5;

  const dedupeStrings = (arr: string[] | undefined) => {
    const seen = new Set<string>();
    const out: string[] = [];
    (arr || []).forEach((s) => {
      const t = String(s || '').trim();
      const k = normCatalogText(t);
      if (t && k && !seen.has(k)) {
        seen.add(k);
        out.push(t);
      }
    });
    return out;
  };

  return {
    skuCode: String(raw.skuCode || '').trim(),
    name,
    sizeLabel: sz.sizeLabel,
    brand: String(raw.brand || '').trim(),
    categoryGroup: group,
    subCategory,
    uom: normalizeUom(raw.uom),
    defaultPack: packNum,
    sellingPrice: optPrice(raw.sellingPrice),
    costPrice: optPrice(raw.costPrice),
    minStock: minStockNum,
    barcode: String(raw.barcode || '').trim(),
    supplierAliases: dedupeStrings(raw.supplierAliases),
    vendingAliases: dedupeStrings(raw.vendingAliases),
    active: raw.active !== false,
    notes: String(raw.notes || '').trim(),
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
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    if ('result' in obj) return cellText(obj.result);
    if ('text' in obj) return String(obj.text ?? '').trim();
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((r: { text?: string }) => r?.text || '').join('').trim();
    }
  }
  return String(v).trim();
}

export async function parseCatalogImportXlsx(file: File): Promise<{
  items: CatalogProductInput[];
  skippedRows: number;
  headersFound: string[];
}> {
  let matrix: string[][] = [];
  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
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
    return { items: [], skippedRows: 0, headersFound: [] };
  }

  const rawHeaders = matrix[0].map((h) => h.trim());
  const lower = rawHeaders.map((h) => h.toLowerCase());
  const findCol = (patterns: RegExp[]): number => {
    for (const rx of patterns) {
      const idx = lower.findIndex((h) => h && rx.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const cSku = findCol([/^sku\s*code$|^sku$|^item\s*code$/]);
  const cName = findCol([/^(?:product\s*name|item\s*name|name|product|description)$/]);
  const cSize = findCol([/^size\s*\/?\s*weight$|^size$|^weight$|^pack\s*size$/]);
  const cBrand = findCol([/^brand$/]);
  const cDept = findCol([/^(?:department|category\s*group|dept|group|category)$/]);
  const cSub = findCol([/^sub-?category$|^sub\s*group$/]);
  const cUom = findCol([/^uom$|^unit$|^unit\s*of\s*measure$/]);
  const cPack = findCol([/^default\s*pack$|^pack$|^units\s*per\s*pack$/]);
  const cSell = findCol([/^selling\s*price|^retail\s*price|^rsp$|^price$/]);
  const cCost = findCol([/^cost\s*price|^cost$|^unit\s*cost$/]);
  const cMin = findCol([/^min\s*stock|^reorder\s*(?:level|threshold|min)$|^par\s*level$/]);
  const cBarcode = findCol([/^barcode|^ean|^upc|^gtin$/]);
  const cStatus = findCol([/^status$|^active$/]);
  const cSupAlias = findCol([/supplier\s*alias/]);
  const cPosAlias = findCol([/(?:pos|vending)\s*alias/]);
  const cNotes = findCol([/^notes?$/]);

  if (cName < 0) {
    return { items: [], skippedRows: matrix.length - 1, headersFound: rawHeaders };
  }

  const splitAliases = (raw: string): string[] =>
    raw
      .split(/[,\n;|]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const parseOptFloat = (raw: string): number | null => {
    const cleaned = raw.replace(/[^\d.-]/g, '');
    if (!cleaned) return null;
    const n = parseFloat(cleaned);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
  };

  const items: CatalogProductInput[] = [];
  let skippedRows = 0;

  for (let i = 1; i < matrix.length && items.length < 5000; i++) {
    const r = matrix[i];
    const name = (r[cName] || '').trim();
    if (!name) {
      skippedRows += 1;
      continue;
    }
    const rawDept = cDept >= 0 ? r[cDept] : '';
    const rawSub = cSub >= 0 ? r[cSub] : '';
    const dept = normalizeDepartment(rawDept);
    const sub = normalizeSubCategory(rawSub);
    const packVal = cPack >= 0 ? parseOptFloat(r[cPack] || '') : null;
    const minVal = cMin >= 0 ? parseOptFloat(r[cMin] || '') : null;
    const stRaw = cStatus >= 0 ? (r[cStatus] || '').trim().toLowerCase() : '';
    const active = !stRaw || !/^(?:inactive|archived|disabled|false|no|0)$/.test(stRaw);

    items.push(
      sanitizeProductInputClient({
        skuCode: cSku >= 0 ? r[cSku] : '',
        name,
        sizeLabel: cSize >= 0 ? r[cSize] : 'Standard',
        brand: cBrand >= 0 ? r[cBrand] : '',
        categoryGroup: dept,
        subCategory: sub,
        uom: cUom >= 0 ? normalizeUom(r[cUom]) : 'pcs',
        defaultPack: packVal && packVal > 0 ? Math.round(packVal) : null,
        sellingPrice: cSell >= 0 ? parseOptFloat(r[cSell] || '') : null,
        costPrice: cCost >= 0 ? parseOptFloat(r[cCost] || '') : null,
        minStock: minVal != null ? Math.round(minVal) : 5,
        barcode: cBarcode >= 0 ? r[cBarcode] : '',
        supplierAliases: cSupAlias >= 0 ? splitAliases(r[cSupAlias] || '') : [],
        vendingAliases: cPosAlias >= 0 ? splitAliases(r[cPosAlias] || '') : [],
        active,
        notes: cNotes >= 0 ? r[cNotes] : '',
      }),
    );
  }

  return { items, skippedRows, headersFound: rawHeaders };
}

export async function exportCatalogProductsXlsx(
  exportedProducts: CatalogProduct[],
  allProducts: CatalogProduct[],
  filterSummary?: string,
): Promise<string> {
  const productHead: SheetCell[] = [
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
    'Selling Price (RM)',
    'Cost Price (RM)',
    'Margin %',
    'Min Stock',
    'Status',
    'Supplier Aliases',
    'POS Aliases',
    'Notes',
  ];

  const productRows: SheetCell[][] = exportedProducts.map((p) => {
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

