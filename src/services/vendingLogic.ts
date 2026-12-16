import ExcelJS from 'exceljs';
import type {
  CatalogProduct,
  DailyReportColumnMap,
  DailyZReadSettlement,
  PosColumnMap,
  PosFormatType,
  PosImportBatch,
  PurchaseLine,
  ReceiptRecord,
  VendingSaleRow,
} from '../types/app';
import { buildCatalogIndex, matchCatalogProductForVendingName } from './stockCore';
import {
  buildXlsx,
  lsGet,
  lsJson,
  lsSet,
  round2,
  triggerDownload,
  type ExcelSheetSpec,
  type SheetCell,
} from './storage';
import {
  breakdownTargetUnits,
  costPerUnit,
  formatBreakdownProductName,
  hasBreakdown,
  hasItem,
  totalUnits,
} from './receiptLogic';

export const OLD_STOCK_MAPPING = '__OLD_STOCK__';

export function cleanVendingName(name: string): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[-_]+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function normKey(name: string): string {
  return String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

export function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQ = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') {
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
    } else if (c === ',') {
      row.push(field.trim());
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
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

const stripQuotes = (v: unknown): string =>
  String(v ?? '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();

export function parseDateTimeFlex(raw: string): { iso: string; hour: number; dow: number } | null {
  const s = stripQuotes(raw);
  if (!s) return null;
  let d: Date | null = null;
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2}))?/.exec(s);
  if (m) {
    d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0));
  } else if ((m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s+(\d{1,2}):(\d{1,2}))?/.exec(s))) {
    const yr = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    d = new Date(yr, +m[2] - 1, +m[1], +(m[4] || 12), +(m[5] || 0));
  } else {
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
  return { iso, hour: d.getHours(), dow: d.getDay() };
}

const numClean = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const s = String(v || '').trim();
  if (!s) return 0;
  const isParenNeg = /^\(.*\)$/.test(s);
  const n = parseFloat(s.replace(/[^\d.\-]/g, ''));
  if (!Number.isFinite(n)) return 0;
  return isParenNeg && n > 0 ? -n : n;
};

export async function sha256File(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export function extractDateHintFromFilename(fileName: string): { iso: string; hour: number; dow: number } {
  const base = String(fileName || '');
  let m = /(\d{4})[-_](\d{1,2})[-_](\d{1,2})/.exec(base);
  if (m) {
    const dt = new Date(+m[1], +m[2] - 1, +m[3], 12, 0);
    if (!Number.isNaN(dt.getTime())) {
      return {
        iso: `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`,
        hour: 12,
        dow: dt.getDay(),
      };
    }
  }
  m = /(\d{4})[-_](\d{1,2})/.exec(base);
  if (m) {
    const dt = new Date(+m[1], +m[2] - 1, 1, 12, 0);
    if (!Number.isNaN(dt.getTime())) {
      return {
        iso: `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-01`,
        hour: 12,
        dow: dt.getDay(),
      };
    }
  }
  const today = new Date();
  return {
    iso: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
    hour: 12,
    dow: today.getDay(),
  };
}

export const EMPTY_POS_COLUMN_MAP: PosColumnMap = {
  dateCol: '',
  counterCol: '',
  barcodeCol: '',
  skuCodeCol: '',
  itemNameCol: '',
  posCategoryCol: '',
  qtyCol: '',
  unitPriceCol: '',
  discountCol: '',
  netSalesCol: '',
  grossAmountCol: '',
  paymentCol: '',
  statusCol: '',
  priceIsLineTotal: false,
};

export interface ParsedTabularPosPreview {
  fileName: string;
  fileHash: string;
  headers: string[];
  headerRowIndex: number;
  matrix: string[][];
  sampleRows: string[][];
  suggestedFormat: Exclude<PosFormatType, 'auto'>;
  suggestedMap: PosColumnMap;
}

function cellToText(val: unknown): string {
  if (val == null) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    const hh = val.getHours();
    const mm = val.getMinutes();
    if (hh || mm) {
      return `${y}-${m}-${d} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('result' in obj) return cellToText(obj.result);
    if ('text' in obj) return String(obj.text ?? '').trim();
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((r: { text?: string }) => r?.text || '').join('').trim();
    }
  }
  return String(val).trim();
}

export function detectPosColumnMap(headers: string[]): {
  suggestedMap: PosColumnMap;
  suggestedFormat: Exclude<PosFormatType, 'auto'>;
} {
  const lower = headers.map((h) => stripQuotes(h).toLowerCase());
  const pick = (patterns: RegExp[], excludeCols: Set<string> = new Set()): string => {
    for (const rx of patterns) {
      const idx = lower.findIndex((h, i) => h && !excludeCols.has(headers[i]) && rx.test(h));
      if (idx >= 0) return headers[idx];
    }
    return '';
  };

  const hasTxSignals = lower.some((h) =>
    /receipt|invoice|bill|trans(?:action)?\s*(?:id|no)|time|cashier/i.test(h),
  );
  const hasAggSignals = lower.some((h) =>
    /qty\s*sold|sold\s*qty|net\s*sales|gross\s*sales|summary|period|pos\s*category/i.test(h),
  );
  const suggestedFormat: Exclude<PosFormatType, 'auto'> =
    hasAggSignals && !hasTxSignals ? 'aggregated' : hasTxSignals ? 'transaction' : 'aggregated';

  let netSalesCol = pick([
    /^(?:net\s*sales|net\s*amount|actual\s*amount|pay\s*amount|total\s*sales|total\s*amount|total\s*price|line\s*total|line\s*price|price\s*\(total\)|sales|amount|total)$/,
    /net\s*sales|net\s*amount|actual\s*amount|total\s*sales|total\s*price|line\s*total|sales|amount|total/,
  ]);
  const grossAmountCol = pick([/^(?:gross\s*sales|gross\s*amount|gross|subtotal)$/, /gross/]);

  const explicitUnitPriceCol = pick([
    /^(?:unit\s*price|selling\s*price|unit\s*selling\s*price|rsp|unit\s*rate)$/,
    /unit\s*price|selling\s*price|unit\s*rate/,
  ]);
  const genericPriceCol = pick(
    [/^(?:price|item\s*price)$/, /\bprice\b/],
    new Set([netSalesCol, grossAmountCol].filter(Boolean)),
  );

  // If the export has NO separate Net/Gross Sales column and NO explicit "Unit Price" column,
  // treat a generic "Price" column as Line Total (Qty * Unit Price, so Unit = Price / Qty).
  let unitPriceCol = explicitUnitPriceCol;
  let priceIsLineTotal = false;

  if (!netSalesCol && !grossAmountCol && !explicitUnitPriceCol && genericPriceCol) {
    netSalesCol = genericPriceCol;
    unitPriceCol = '';
    priceIsLineTotal = true;
  } else if (!unitPriceCol && genericPriceCol && genericPriceCol !== netSalesCol) {
    unitPriceCol = genericPriceCol;
  }

  const map: PosColumnMap = {
    dateCol: pick([
      /^(?:date|sale\s*date|trans(?:action)?\s*date|payment\s*date|order\s*time|create\s*time|period)$/,
      /date|time/,
    ]),
    counterCol: pick([
      /^(?:counter|outlet|branch|register|terminal|till|machine\s*name|device\s*name|station)$/,
      /counter|outlet|branch|register|terminal|machine|device/,
    ]),
    barcodeCol: pick([/^(?:barcode|ean|upc|gtin|plu)$/, /barcode|ean|upc/]),
    skuCodeCol: pick([/^(?:sku|sku\s*code|item\s*code|product\s*code|code)$/, /sku\s*code|item\s*code|product\s*code/]),
    itemNameCol: pick([
      /^(?:product\s*name|item\s*name|description|product|item|commodity|goods\s*name)$/,
      /product\s*name|item\s*name|commodity|item|product|desc/,
    ]),
    posCategoryCol: pick([
      /^(?:pos\s*category|category|department|dept|group)$/,
      /category|department|dept/,
    ]),
    qtyCol: pick([/^(?:qty\s*sold|sold\s*qty|quantity|qty|units?)$/, /qty|quantity|units/]),
    unitPriceCol,
    discountCol: pick([/^(?:discount|disc|promo|markdown)$/, /discount|promo/]),
    grossAmountCol,
    netSalesCol,
    paymentCol: pick([
      /^(?:payment\s*method|payment\s*type|pay\s*type|pay\s*method|tender|payment|channel)$/,
      /payment|tender|channel/,
    ]),
    statusCol: pick([
      /^(?:status|void|return|refund\s*status|sale\s*status|state|type)$/,
      /status|void|return|refund/,
    ]),
    priceIsLineTotal,
  };

  return { suggestedMap: map, suggestedFormat };
}

export async function parseTabularPosFile(file: File): Promise<ParsedTabularPosPreview> {
  const fileHash = await sha256File(file);
  let matrix: string[][] = [];

  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
  } else {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets[0];
    if (ws) {
      ws.eachRow({ includeEmpty: false }, (row) => {
        const arr: string[] = [];
        const maxCol = Math.max(row.cellCount, row.actualCellCount, 1);
        for (let c = 1; c <= maxCol; c++) {
          arr.push(cellToText(row.getCell(c).value));
        }
        while (arr.length > 0 && arr[arr.length - 1] === '') arr.pop();
        if (arr.some((x) => x !== '')) matrix.push(arr);
      });
    }
  }

  if (matrix.length === 0) {
    return {
      fileName: file.name,
      fileHash,
      headers: [],
      headerRowIndex: 0,
      matrix: [],
      sampleRows: [],
      suggestedFormat: 'aggregated',
      suggestedMap: { ...EMPTY_POS_COLUMN_MAP },
    };
  }

  // Locate header row cleanly (even if POS report has title banner rows above header)
  let headerRowIndex = 0;
  let bestScore = -1;
  const searchLimit = Math.min(15, matrix.length);
  for (let r = 0; r < searchLimit; r++) {
    const row = matrix[r];
    if (row.filter((c) => c.trim() !== '').length < 2) continue;
    let score = 0;
    for (const c of row) {
      const t = stripQuotes(c).toLowerCase();
      if (/product|item|description|commodity/.test(t)) score += 3;
      if (/barcode|ean|upc|sku/.test(t)) score += 2;
      if (/qty|quantity|units/.test(t)) score += 2;
      if (/sales|amount|total|price|discount/.test(t)) score += 2;
      if (/date|time|counter|outlet|payment|status|category/.test(t)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIndex = r;
    }
  }

  const rawHeaders = matrix[headerRowIndex] || [];
  const usedNames = new Map<string, number>();
  const headers = rawHeaders.map((h, i) => {
    const base = stripQuotes(h) || `Column ${i + 1}`;
    const count = usedNames.get(base) || 0;
    usedNames.set(base, count + 1);
    return count > 0 ? `${base} (${count + 1})` : base;
  });

  const sampleRows = matrix.slice(headerRowIndex + 1, headerRowIndex + 6);
  const { suggestedMap, suggestedFormat } = detectPosColumnMap(headers);

  return {
    fileName: file.name,
    fileHash,
    headers,
    headerRowIndex,
    matrix,
    sampleRows,
    suggestedFormat,
    suggestedMap,
  };
}

export interface PosPrintedTotalsCheck {
  printedTotalQty?: number;
  printedTotalSales?: number;
  footerLabels: string[];
}

export function extractPrintedTotalsFromPosMatrix(params: {
  headers: string[];
  headerRowIndex: number;
  matrix: string[][];
  columnMap: PosColumnMap;
}): PosPrintedTotalsCheck {
  const { headers, headerRowIndex, matrix, columnMap } = params;
  const colIdx = (colName: string): number => (colName ? headers.indexOf(colName) : -1);

  const cItem = colIdx(columnMap.itemNameCol);
  const cQty = colIdx(columnMap.qtyCol);
  const cNet = colIdx(columnMap.netSalesCol);
  const cGross = colIdx(columnMap.grossAmountCol);
  const cUnit = colIdx(columnMap.unitPriceCol);
  const cSalesFallback =
    cNet >= 0 ? cNet : cGross >= 0 ? cGross : columnMap.priceIsLineTotal && cUnit >= 0 ? cUnit : -1;

  const grandRx = /^(?:grand\s*total|net\s*total|total\s*sales|total(?:\s*\(.*\))?)\s*:?$/i;
  const subRx = /^sub\s*total\s*:?$/i;
  const hasNumeric = (s: string) => /^-?(?:RM|\$)?\s*[\d,.]+$/i.test(stripQuotes(s)) && /\d/.test(s);

  let printedTotalQty: number | undefined;
  let printedTotalSales: number | undefined;
  let foundGrand = false;
  const footerLabels: string[] = [];

  for (let i = headerRowIndex + 1; i < matrix.length; i++) {
    const r = matrix[i];
    if (!r || r.every((x) => !x.trim())) continue;

    const firstCell = stripQuotes(r[0] || '');
    const itemCell = cItem >= 0 ? stripQuotes(r[cItem] || '') : '';
    const matchedLabel =
      (grandRx.test(firstCell) && firstCell) ||
      (grandRx.test(itemCell) && itemCell) ||
      (!foundGrand && subRx.test(firstCell) && firstCell) ||
      (!foundGrand && subRx.test(itemCell) && itemCell) ||
      '';

    if (!matchedLabel) continue;
    const isGrand = grandRx.test(matchedLabel);
    if (foundGrand && !isGrand) continue;

    footerLabels.push(matchedLabel);

    let rowQty: number | undefined;
    if (cQty >= 0 && r[cQty] != null && hasNumeric(r[cQty])) {
      rowQty = round2(numClean(r[cQty]));
    }

    let rowSales: number | undefined;
    if (cSalesFallback >= 0 && r[cSalesFallback] != null && hasNumeric(r[cSalesFallback])) {
      rowSales = round2(numClean(r[cSalesFallback]));
    } else {
      const nonEmpty = r
        .map((val, idx) => ({ idx, val: stripQuotes(val) }))
        .filter((x) => x.val !== '');
      if (nonEmpty.length <= 3) {
        for (let k = nonEmpty.length - 1; k >= 0; k--) {
          if (hasNumeric(nonEmpty[k].val) && nonEmpty[k].idx !== cQty) {
            rowSales = round2(numClean(nonEmpty[k].val));
            break;
          }
        }
      }
    }

    if (rowQty !== undefined || rowSales !== undefined) {
      if (isGrand) foundGrand = true;
      if (rowQty !== undefined) printedTotalQty = rowQty;
      if (rowSales !== undefined) printedTotalSales = rowSales;
    }
  }

  return { printedTotalQty, printedTotalSales, footerLabels };
}

export function buildPosRowHash(r: {
  dateIso: string;
  machine: string;
  barcode?: string;
  productRaw: string;
  qty: number;
  sales: number;
  payment: string;
  status: string;
}): string {
  return [
    r.dateIso,
    normKey(r.machine),
    (r.barcode || '').trim(),
    normKey(r.productRaw),
    round2(r.qty),
    round2(r.sales),
    normKey(r.payment),
    normKey(r.status),
  ].join('|');
}

export function applyPosColumnMapping(params: {
  fileName: string;
  fileHash: string;
  templateName: string;
  headers: string[];
  headerRowIndex: number;
  matrix: string[][];
  columnMap: PosColumnMap;
  format: PosFormatType;
  defaultCounter: string;
  batchId: string;
  existingRowHashes?: Set<string>;
  skipDuplicateRows?: boolean;
  products?: CatalogProduct[];
  mappings?: Record<string, string>;
  fillMissingPriceFromCatalog?: boolean;
}): {
  rows: VendingSaleRow[];
  skippedDuplicateRows: number;
  catalogPricedRows: number;
  missingPriceRows: number;
  batch: PosImportBatch;
} {
  const {
    fileName,
    fileHash,
    templateName,
    headers,
    headerRowIndex,
    matrix,
    columnMap,
    defaultCounter,
    batchId,
    existingRowHashes,
    skipDuplicateRows = true,
    products = [],
    mappings = {},
    fillMissingPriceFromCatalog = true,
  } = params;

  const colIdx = (colName: string): number => {
    if (!colName) return -1;
    return headers.indexOf(colName);
  };

  const cDate = colIdx(columnMap.dateCol);
  const cCounter = colIdx(columnMap.counterCol);
  const cBarcode = colIdx(columnMap.barcodeCol);
  const cSku = colIdx(columnMap.skuCodeCol);
  const cItem = colIdx(columnMap.itemNameCol);
  const cCat = colIdx(columnMap.posCategoryCol);
  const cQty = colIdx(columnMap.qtyCol);
  const cUnit = colIdx(columnMap.unitPriceCol);
  const cDisc = colIdx(columnMap.discountCol);
  const cNet = colIdx(columnMap.netSalesCol);
  const cGross = colIdx(columnMap.grossAmountCol);
  const cPay = colIdx(columnMap.paymentCol);
  const cStat = colIdx(columnMap.statusCol);

  const catalogIndex =
    fillMissingPriceFromCatalog && products.length > 0 ? buildCatalogIndex(products) : null;

  const fallbackDt = extractDateHintFromFilename(fileName);
  const rows: VendingSaleRow[] = [];
  let skippedDuplicateRows = 0;
  let catalogPricedRows = 0;
  let missingPriceRows = 0;
  let parsedTotalQty = 0;
  let parsedNetSales = 0;
  let importedTotalQty = 0;
  let importedNetSales = 0;
  const seenHashes = new Set<string>(existingRowHashes ? [...existingRowHashes] : []);
  let dateMin = '';
  let dateMax = '';

  for (let i = headerRowIndex + 1; i < matrix.length; i++) {
    const r = matrix[i];
    if (!r || r.every((x) => !x.trim())) continue;
    const firstCell = stripQuotes(r[0] || '');
    if (
      (r.length <= 2 && /^(?:payment\s*details|grand\s*total|summary|total)/i.test(firstCell)) ||
      /^grand\s*total$/i.test(firstCell)
    ) {
      continue;
    }

    const itemRaw = cItem >= 0 ? stripQuotes(r[cItem]) : '';
    const barcode = cBarcode >= 0 ? stripQuotes(r[cBarcode]) : '';
    const skuCode = cSku >= 0 ? stripQuotes(r[cSku]) : '';
    const effectiveName = itemRaw || (barcode ? `Barcode ${barcode}` : skuCode ? `SKU ${skuCode}` : '');
    if (!effectiveName || /^(?:total|grand\s*total|sub\s*total|item\s*name|product\s*name)$/i.test(effectiveName)) {
      continue;
    }

    const rawDt = cDate >= 0 ? stripQuotes(r[cDate]) : '';
    const parsedDt = parseDateTimeFlex(rawDt);
    const dt = parsedDt || fallbackDt;

    const rawStatus = (cStat >= 0 ? stripQuotes(r[cStat]) : '') || '';
    const isVoid = /\b(?:void|voided|cancel(?:led)?|fail(?:ed)?|error)\b/i.test(rawStatus);

    const rawQty = cQty >= 0 ? numClean(r[cQty]) : 1;
    const rawUnitPrice = cUnit >= 0 ? numClean(r[cUnit]) : 0;
    const rawDisc = cDisc >= 0 ? Math.abs(numClean(r[cDisc])) : 0;
    const rawGross = cGross >= 0 ? numClean(r[cGross]) : 0;
    const rawNet = cNet >= 0 ? numClean(r[cNet]) : 0;

    let qty = cQty >= 0 ? rawQty : 1;
    if (qty === 0 && rawNet === 0 && rawGross === 0 && !isVoid) continue;

    const cleanName = cleanVendingName(effectiveName);
    const hasFilePriceOrAmt =
      (cUnit >= 0 && rawUnitPrice !== 0) ||
      (cGross >= 0 && rawGross !== 0) ||
      (cNet >= 0 && rawNet !== 0);

    const treatUnitColAsLineTotal =
      Boolean(columnMap.priceIsLineTotal) &&
      cUnit >= 0 &&
      (cNet < 0 || cUnit === cNet) &&
      cGross < 0;

    let effectiveUnitPrice = treatUnitColAsLineTotal
      ? qty !== 0
        ? round2(Math.abs(rawUnitPrice / qty))
        : 0
      : rawUnitPrice;

    let computedGross =
      cGross >= 0 && rawGross !== 0
        ? rawGross
        : treatUnitColAsLineTotal
          ? rawUnitPrice
          : rawUnitPrice !== 0 && (cNet < 0 || cUnit !== cNet)
            ? round2(rawUnitPrice * qty)
            : round2(rawNet + rawDisc);

    let netSales =
      cNet >= 0 && rawNet !== 0
        ? rawNet
        : round2(computedGross - (qty < 0 ? -rawDisc : rawDisc));

    if (cNet >= 0 && cUnit < 0 && cGross < 0 && qty !== 0 && netSales !== 0) {
      effectiveUnitPrice = round2(Math.abs(computedGross / qty));
    }

    let priceSource: VendingSaleRow['priceSource'] = hasFilePriceOrAmt ? 'pos' : 'missing';

    if (!hasFilePriceOrAmt && !isVoid && qty !== 0 && fillMissingPriceFromCatalog && catalogIndex && products.length > 0) {
      const catMatch = matchCatalogProductForVendingName(
        cleanName,
        mappings,
        products,
        catalogIndex,
        { barcode, skuCode },
      );
      const sp = catMatch?.product.sellingPrice;
      if (sp != null && sp > 0) {
        effectiveUnitPrice = round2(sp);
        computedGross = round2(effectiveUnitPrice * qty);
        netSales = round2(computedGross - (qty < 0 ? -rawDisc : rawDisc));
        priceSource = 'catalog';
        catalogPricedRows += 1;
      } else {
        missingPriceRows += 1;
      }
    } else if (!hasFilePriceOrAmt && !isVoid && qty !== 0) {
      missingPriceRows += 1;
    }

    const isReturn =
      !isVoid &&
      (/\b(?:return|returned|refund|refunded|credit)\b/i.test(rawStatus) || qty < 0 || netSales < 0);

    if (isReturn) {
      if (qty > 0) qty = -qty;
      if (netSales > 0) netSales = -netSales;
    }

    const counter =
      (cCounter >= 0 ? stripQuotes(r[cCounter]) : '') || defaultCounter.trim() || 'Counter 1';
    const payment = (cPay >= 0 ? stripQuotes(r[cPay]) : '') || 'Cash';
    const posCategory = cCat >= 0 ? stripQuotes(r[cCat]) : '';
    const status = isVoid ? rawStatus || 'Void' : isReturn ? rawStatus || 'Return' : rawStatus || 'Success';

    const rowHash = buildPosRowHash({
      dateIso: dt.iso,
      machine: counter,
      barcode,
      productRaw: effectiveName,
      qty,
      sales: netSales,
      payment,
      status,
    });

    if (!isVoid) {
      parsedTotalQty = round2(parsedTotalQty + qty);
      parsedNetSales = round2(parsedNetSales + netSales);
    }

    if (skipDuplicateRows && seenHashes.has(rowHash)) {
      skippedDuplicateRows += 1;
      continue;
    }
    seenHashes.add(rowHash);

    if (!isVoid) {
      importedTotalQty = round2(importedTotalQty + qty);
      importedNetSales = round2(importedNetSales + netSales);
    }

    if (!dateMin || dt.iso < dateMin) dateMin = dt.iso;
    if (!dateMax || dt.iso > dateMax) dateMax = dt.iso;

    rows.push({
      machine: counter,
      productRaw: effectiveName,
      productClean: cleanName,
      barcode: barcode || undefined,
      skuCode: skuCode || undefined,
      posCategory: posCategory || undefined,
      dateIso: dt.iso,
      hour: dt.hour,
      dow: dt.dow,
      qty: round2(qty),
      price:
        effectiveUnitPrice > 0
          ? round2(effectiveUnitPrice)
          : qty !== 0 && netSales !== 0
            ? round2(Math.abs(netSales / qty))
            : 0,
      grossAmount: round2(computedGross),
      discount: round2(rawDisc),
      sales: round2(netSales),
      machineCost: 0,
      payment,
      status,
      refunded: isReturn,
      isVoid,
      isReturn,
      priceSource,
      importBatchId: batchId,
      rowHash,
    });
  }

  const printedTotals = extractPrintedTotalsFromPosMatrix({
    headers,
    headerRowIndex,
    matrix,
    columnMap,
  });
  const printedTotalDiff =
    printedTotals.printedTotalSales != null
      ? round2(parsedNetSales - printedTotals.printedTotalSales)
      : undefined;

  return {
    rows,
    skippedDuplicateRows,
    catalogPricedRows,
    missingPriceRows,
    batch: {
      id: batchId,
      fileName,
      fileHash,
      importedAt: new Date().toISOString(),
      templateName: templateName || 'Custom Mapping',
      rowCount: rows.length,
      skippedDuplicateRows,
      dateMin,
      dateMax,
      ...(printedTotals.printedTotalQty != null
        ? { printedTotalQty: printedTotals.printedTotalQty }
        : {}),
      ...(printedTotals.printedTotalSales != null
        ? { printedTotalSales: printedTotals.printedTotalSales }
        : {}),
      importedTotalQty: round2(importedTotalQty),
      importedNetSales: round2(importedNetSales),
      ...(printedTotalDiff !== undefined ? { printedTotalDiff } : {}),
    },
  };
}

export function backfillPosPricesFromCatalog(
  sales: VendingSaleRow[],
  products: CatalogProduct[],
  mappings: Record<string, string>,
): {
  nextSales: VendingSaleRow[];
  updatedCount: number;
  stillMissingCount: number;
} {
  if (!sales.length) return { nextSales: sales, updatedCount: 0, stillMissingCount: 0 };
  const catalogIndex = products.length > 0 ? buildCatalogIndex(products) : null;
  let updatedCount = 0;
  let stillMissingCount = 0;

  const nextSales = sales.map((row) => {
    if (isFailedSale(row) || row.qty === 0 || (row.sales !== 0 && row.price > 0)) {
      return row;
    }
    const match = catalogIndex
      ? matchCatalogProductForVendingName(row.productClean, mappings, products, catalogIndex, {
          barcode: row.barcode,
          skuCode: row.skuCode,
        })
      : null;
    const sp = match?.product.sellingPrice;
    if (sp != null && sp > 0) {
      const unitPrice = round2(sp);
      const gross = round2(unitPrice * row.qty);
      const disc = row.discount || 0;
      const net = round2(gross - (row.qty < 0 ? -disc : disc));
      updatedCount += 1;
      return {
        ...row,
        price: unitPrice,
        grossAmount: gross,
        sales: net,
        priceSource: 'catalog' as const,
      };
    }
    stillMissingCount += 1;
    return row.priceSource ? row : { ...row, priceSource: 'missing' as const };
  });

  return { nextSales, updatedCount, stillMissingCount };
}

export function applyManualUnitPricesToSales(
  sales: VendingSaleRow[],
  unitPricesByClean: Record<string, number>,
): { nextSales: VendingSaleRow[]; updatedCount: number } {
  let updatedCount = 0;
  const nextSales = sales.map((row) => {
    if (isFailedSale(row) || row.qty === 0) return row;
    const manualPrice = unitPricesByClean[row.productClean];
    if (manualPrice == null || !Number.isFinite(manualPrice) || manualPrice <= 0) return row;
    if (row.sales !== 0 && row.price > 0) return row;
    const unitPrice = round2(manualPrice);
    const gross = round2(unitPrice * row.qty);
    const disc = row.discount || 0;
    const net = round2(gross - (row.qty < 0 ? -disc : disc));
    updatedCount += 1;
    return {
      ...row,
      price: unitPrice,
      grossAmount: gross,
      sales: net,
      priceSource: 'manual' as const,
    };
  });
  return { nextSales, updatedCount };
}

export const POS_ITEM_SUMMARY_AI_PROMPT = `Extract all POS Product / Item Sales rows from this POS sales document or printout.
Important: In many POS summary exports, there are NO itemised bills — each row summarizes one item sold with Qty purchased and a single Price/Amount number that ALREADY equals the total line sales (Qty × Unit Price, e.g. Qty=2, Price=3.00 means 1 item is 1.50 and Total Sales is 3.00).
Read the printed figures literally without guessing or multiplying!
For every item row extract:
- dateIso: YYYY-MM-DD (use the document/report date if shown in the header, or "" if absent)
- counter: Counter / Outlet name (or "Counter 1")
- barcode: string (if printed, else "")
- skuCode: string (if printed, else "")
- itemName: product name string
- posCategory: category string (else "")
- qty: number (quantity purchased/sold; negative if return/refund)
- printedAmount: number (the printed Price / Total / Amount value on that row)
- discount: number (positive discount if printed, else 0)
- payment: payment method if printed (else "Cash")
- status: "Success" | "Void" | "Return"
Also extract printedPriceIsLineTotal: boolean (true if the printed column on each row is already the summed line total = Qty × Unit Price, false if each row is strictly per-unit price that was NOT multiplied by Qty yet).

Reply with ONLY one JSON object: {"printedPriceIsLineTotal": true, "reportDateIso": "YYYY-MM-DD", "items": [{...}]}`;

export function buildAiPosDocumentPreview(params: {
  fileName: string;
  fileHash: string;
  aiJson: any;
}): ParsedTabularPosPreview {
  const { fileName, fileHash, aiJson } = params;
  const fallbackDt = extractDateHintFromFilename(fileName);
  const headerDate =
    parseDateTimeFlex(String(aiJson?.reportDateIso || ''))?.iso || fallbackDt.iso;
  const priceIsLineTotal = aiJson?.printedPriceIsLineTotal !== false;
  const rawItems = Array.isArray(aiJson?.items) ? aiJson.items : [];

  const headers = [
    'Date',
    'Counter',
    'Barcode',
    'SKU Code',
    'Item Name',
    'Category',
    'Qty',
    priceIsLineTotal ? 'Price (Total)' : 'Unit Price',
    'Discount',
    'Payment',
    'Status',
  ];

  const dataRows: string[][] = rawItems
    .filter((it: any) => it && String(it.itemName || it.productName || '').trim())
    .map((it: any) => {
      const dtIso =
        parseDateTimeFlex(String(it.dateIso || ''))?.iso || headerDate;
      const qtyVal = Number(it.qty ?? 1);
      const amtVal = Number(it.printedAmount ?? it.total ?? it.price ?? 0);
      const discVal = Number(it.discount ?? 0);
      return [
        dtIso,
        String(it.counter || 'Counter 1').trim() || 'Counter 1',
        String(it.barcode || '').trim(),
        String(it.skuCode || '').trim(),
        String(it.itemName || it.productName || '').trim(),
        String(it.posCategory || '').trim(),
        Number.isFinite(qtyVal) ? String(qtyVal) : '1',
        Number.isFinite(amtVal) ? String(amtVal) : '0',
        Number.isFinite(discVal) && discVal !== 0 ? String(Math.abs(discVal)) : '0',
        String(it.payment || 'Cash').trim() || 'Cash',
        String(it.status || 'Success').trim() || 'Success',
      ];
    });

  const matrix = [headers, ...dataRows];
  const priceHeader = headers[7];
  return {
    fileName,
    fileHash,
    headers,
    headerRowIndex: 0,
    matrix,
    sampleRows: dataRows.slice(0, 5),
    suggestedFormat: 'aggregated',
    suggestedMap: {
      ...EMPTY_POS_COLUMN_MAP,
      dateCol: 'Date',
      counterCol: 'Counter',
      barcodeCol: 'Barcode',
      skuCodeCol: 'SKU Code',
      itemNameCol: 'Item Name',
      posCategoryCol: 'Category',
      qtyCol: 'Qty',
      unitPriceCol: priceIsLineTotal ? '' : priceHeader,
      netSalesCol: priceIsLineTotal ? priceHeader : '',
      discountCol: 'Discount',
      paymentCol: 'Payment',
      statusCol: 'Status',
      priceIsLineTotal,
    },
  };
}

export function convertBatchPriceToLineTotal(
  sales: VendingSaleRow[],
  batchId: string,
): {
  nextSales: VendingSaleRow[];
  convertedCount: number;
  oldTotal: number;
  newTotal: number;
} {
  let convertedCount = 0;
  let oldTotal = 0;
  let newTotal = 0;

  const nextSales = sales.map((row) => {
    if (row.importBatchId !== batchId) return row;
    if (isFailedSale(row) || row.qty === 0 || row.price <= 0) return row;
    const printedLineTotal = round2(row.price);
    const absQty = Math.abs(row.qty);
    if (absQty <= 1 && Math.abs(Math.abs(row.sales) - printedLineTotal) <= 0.05) {
      return row;
    }
    const disc = row.discount || 0;
    const signedGross = row.qty < 0 ? -printedLineTotal : printedLineTotal;
    const nextNet = round2(signedGross - (row.qty < 0 ? -disc : disc));
    const nextUnitPrice = round2(printedLineTotal / absQty);
    oldTotal = round2(oldTotal + (row.sales || 0));
    newTotal = round2(newTotal + nextNet);
    convertedCount += 1;
    const updated: VendingSaleRow = {
      ...row,
      price: nextUnitPrice,
      grossAmount: signedGross,
      sales: nextNet,
      priceSource: 'pos',
    };
    return {
      ...updated,
      rowHash: buildPosRowHash(updated),
    };
  });

  return { nextSales, convertedCount, oldTotal, newTotal };
}

// ===== Separate Daily Sales Report Parser & 3-Way Tally Verification =====
export const EMPTY_DAILY_REPORT_MAP: DailyReportColumnMap = {
  dateCol: '',
  counterCol: '',
  grossSalesCol: '',
  discountCol: '',
  taxCol: '',
  netSalesCol: '',
  cashCol: '',
  qrCol: '',
  cardCol: '',
  otherCol: '',
  bankedInCol: '',
  floatCol: '',
  txnCountCol: '',
  notesCol: '',
};

export interface ParsedDailyReportPreview {
  fileName: string;
  headers: string[];
  headerRowIndex: number;
  matrix: string[][];
  sampleRows: string[][];
  suggestedMap: DailyReportColumnMap;
  verticalSummaryConverted: boolean;
}

export function detectDailyReportColumnMap(headers: string[]): DailyReportColumnMap {
  const lower = headers.map((h) => stripQuotes(h).toLowerCase());
  const pick = (patterns: RegExp[]): string => {
    for (const rx of patterns) {
      const idx = lower.findIndex((h) => h && rx.test(h));
      if (idx >= 0) return headers[idx];
    }
    return '';
  };

  return {
    dateCol: pick([/^(?:date|sale\s*date|business\s*date|report\s*date|z[- ]?read\s*date)$/, /date/]),
    counterCol: pick([/^(?:counter|outlet|branch|register|terminal|till|station)$/, /counter|outlet|branch|terminal|register/]),
    grossSalesCol: pick([/^(?:gross\s*sales|gross\s*amount|gross|subtotal)$/, /gross/]),
    discountCol: pick([/^(?:discount|disc|promo|markdown)$/, /discount|promo/]),
    taxCol: pick([/^(?:tax|sst|gst|vat|service\s*charge)$/, /\btax\b|sst|gst/]),
    netSalesCol: pick([
      /^(?:net\s*sales|total\s*sales|total\s*net\s*sales|net\s*amount|sales\s*total|total\s*collection|grand\s*total|total|sales|amount)$/,
      /net\s*sales|total\s*sales|sales\s*amount|net\s*amount|total/,
    ]),
    cashCol: pick([/^(?:cash\s*sales|cash|tunai)$/, /\bcash\b|tunai/]),
    qrCol: pick([/^(?:qr|duitnow|qr\s*pay|tng|e-?wallet|ewallet|qr\s*sales)$/, /duitnow|qr|ewallet|e-?wallet|tng|grab|boost|shopee/]),
    cardCol: pick([/^(?:card|card\s*sales|credit\s*card|debit\s*card|visa|master|mydebit|terminal)$/, /\bcard\b|visa|master|debit|credit/]),
    otherCol: pick([/^(?:other|voucher|coupon|credit\s*sales|member|points)$/, /other|voucher|coupon|bank\s*transfer|fpx/]),
    bankedInCol: pick([/^(?:bank(?:ed)?[- ]?in|cash\s*banked|deposit|cash\s*deposit|actual\s*cash)$/, /bank(?:ed)?[- ]?in|deposit|counted\s*cash/]),
    floatCol: pick([/^(?:float|opening\s*float|cash\s*float)$/, /float/]),
    txnCountCol: pick([/^(?:txn|txns|transactions?|receipt\s*count|bill\s*count|orders?)$/, /txn|transaction|bill\s*count|receipt\s*count|orders/]),
    notesCol: pick([/^(?:notes?|remarks?|comment)$/, /note|remark|comment/]),
  };
}

function tryNormalizeVerticalSummaryMatrix(matrix: string[][], fileName: string): string[][] | null {
  if (matrix.length < 2 || matrix.length > 40) return null;
  const nonEmptyColCounts = matrix.map((r) => r.filter((c) => c.trim() !== '').length);
  const mostlyTwoCol = nonEmptyColCounts.filter((c) => c >= 1 && c <= 3).length >= matrix.length * 0.75;
  if (!mostlyTwoCol) return null;

  const kv: Record<string, string> = {};
  for (const row of matrix) {
    const label = stripQuotes(row[0] || '').toLowerCase();
    const val = stripQuotes(row[1] ?? row[row.length - 1] ?? '');
    if (!label || !val) continue;
    if (/date|period/.test(label) && !kv.date && parseDateTimeFlex(val)) kv.date = val;
    else if (/counter|outlet|terminal|branch/.test(label) && !kv.counter) kv.counter = val;
    else if (/gross/.test(label)) kv.gross = val;
    else if (/discount|disc/.test(label)) kv.discount = val;
    else if (/tax|sst|gst/.test(label)) kv.tax = val;
    else if (/net\s*sales|total\s*sales|grand\s*total|sales\s*total|total\s*amount/.test(label)) kv.net = val;
    else if (/bank.*in|deposit/.test(label)) kv.banked = val;
    else if (/float/.test(label)) kv.float = val;
    else if (/duitnow|qr|ewallet|e-?wallet|tng/.test(label)) kv.qr = val;
    else if (/card|visa|master|debit/.test(label)) kv.card = val;
    else if (/\bcash\b|tunai/.test(label)) kv.cash = val;
    else if (/other|voucher/.test(label)) kv.other = val;
    else if (/txn|transaction|bill|receipt\s*count|orders/.test(label)) kv.txn = val;
    else if (/note|remark/.test(label)) kv.notes = val;
  }

  const hasNumericSignal = Boolean(kv.net || kv.gross || kv.cash || kv.qr || kv.card);
  if (!hasNumericSignal) return null;

  const fallbackDt = extractDateHintFromFilename(fileName);
  return [
    [
      'Date',
      'Counter',
      'Gross Sales',
      'Discount',
      'Tax',
      'Net Sales',
      'Cash',
      'QR / DuitNow',
      'Card',
      'Other',
      'Cash Banked-In',
      'Opening Float',
      'Txn Count',
      'Notes',
    ],
    [
      kv.date || fallbackDt.iso,
      kv.counter || 'Counter 1',
      kv.gross || '',
      kv.discount || '',
      kv.tax || '',
      kv.net || '',
      kv.cash || '',
      kv.qr || '',
      kv.card || '',
      kv.other || '',
      kv.banked || '',
      kv.float || '',
      kv.txn || '',
      kv.notes || '',
    ],
  ];
}

export async function parseTabularDailyReportFile(file: File): Promise<ParsedDailyReportPreview> {
  let matrix: string[][] = [];
  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
  } else {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets[0];
    if (ws) {
      ws.eachRow({ includeEmpty: false }, (row) => {
        const arr: string[] = [];
        const maxCol = Math.max(row.cellCount, row.actualCellCount, 1);
        for (let c = 1; c <= maxCol; c++) {
          arr.push(cellToText(row.getCell(c).value));
        }
        while (arr.length > 0 && arr[arr.length - 1] === '') arr.pop();
        if (arr.some((x) => x !== '')) matrix.push(arr);
      });
    }
  }

  if (matrix.length === 0) {
    return {
      fileName: file.name,
      headers: [],
      headerRowIndex: 0,
      matrix: [],
      sampleRows: [],
      suggestedMap: { ...EMPTY_DAILY_REPORT_MAP },
      verticalSummaryConverted: false,
    };
  }

  // Check if a single-day vertical Z-Read summary sheet was uploaded
  const vertical = tryNormalizeVerticalSummaryMatrix(matrix, file.name);
  if (vertical) {
    const headers = vertical[0];
    return {
      fileName: file.name,
      headers,
      headerRowIndex: 0,
      matrix: vertical,
      sampleRows: vertical.slice(1),
      suggestedMap: detectDailyReportColumnMap(headers),
      verticalSummaryConverted: true,
    };
  }

  let headerRowIndex = 0;
  let bestScore = -1;
  const searchLimit = Math.min(15, matrix.length);
  for (let r = 0; r < searchLimit; r++) {
    const row = matrix[r];
    if (row.filter((c) => c.trim() !== '').length < 2) continue;
    let score = 0;
    for (const c of row) {
      const t = stripQuotes(c).toLowerCase();
      if (/date|period/.test(t)) score += 3;
      if (/net\s*sales|total\s*sales|gross|amount|total|sales/.test(t)) score += 3;
      if (/cash|duitnow|qr|card|ewallet|bank/.test(t)) score += 2;
      if (/counter|outlet|branch|discount|tax|txn|bill|float/.test(t)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIndex = r;
    }
  }

  const rawHeaders = matrix[headerRowIndex] || [];
  const usedNames = new Map<string, number>();
  const headers = rawHeaders.map((h, i) => {
    const base = stripQuotes(h) || `Column ${i + 1}`;
    const count = usedNames.get(base) || 0;
    usedNames.set(base, count + 1);
    return count > 0 ? `${base} (${count + 1})` : base;
  });

  const sampleRows = matrix.slice(headerRowIndex + 1, headerRowIndex + 6);
  const suggestedMap = detectDailyReportColumnMap(headers);

  return {
    fileName: file.name,
    headers,
    headerRowIndex,
    matrix,
    sampleRows,
    suggestedMap,
    verticalSummaryConverted: false,
  };
}

export function applyDailyReportMapping(params: {
  fileName: string;
  headers: string[];
  headerRowIndex: number;
  matrix: string[][];
  columnMap: DailyReportColumnMap;
  defaultCounter: string;
}): DailyZReadSettlement[] {
  const { fileName, headers, headerRowIndex, matrix, columnMap, defaultCounter } = params;
  const colIdx = (name: string) => (name ? headers.indexOf(name) : -1);

  const cDate = colIdx(columnMap.dateCol);
  const cCounter = colIdx(columnMap.counterCol);
  const cGross = colIdx(columnMap.grossSalesCol);
  const cDisc = colIdx(columnMap.discountCol);
  const cTax = colIdx(columnMap.taxCol);
  const cNet = colIdx(columnMap.netSalesCol);
  const cCash = colIdx(columnMap.cashCol);
  const cQr = colIdx(columnMap.qrCol);
  const cCard = colIdx(columnMap.cardCol);
  const cOther = colIdx(columnMap.otherCol);
  const cBanked = colIdx(columnMap.bankedInCol);
  const cFloat = colIdx(columnMap.floatCol);
  const cTxn = colIdx(columnMap.txnCountCol);
  const cNotes = colIdx(columnMap.notesCol);

  const fallbackDt = extractDateHintFromFilename(fileName);
  const out: DailyZReadSettlement[] = [];

  for (let i = headerRowIndex + 1; i < matrix.length; i++) {
    const r = matrix[i];
    if (!r || r.every((x) => !x.trim())) continue;
    const firstCell = stripQuotes(r[0] || '');
    if (/^(?:grand\s*total|total|summary)$/i.test(firstCell)) continue;

    const rawDt = cDate >= 0 ? stripQuotes(r[cDate]) : '';
    const parsedDt = parseDateTimeFlex(rawDt);
    if (cDate >= 0 && rawDt && !parsedDt && /^(?:total|summary|grand)/i.test(rawDt)) continue;
    const dateIso = parsedDt?.iso || fallbackDt.iso;

    const counter = (cCounter >= 0 ? stripQuotes(r[cCounter]) : '') || defaultCounter.trim() || 'Counter 1';
    const gross = cGross >= 0 ? Math.max(0, round2(numClean(r[cGross]))) : 0;
    const discount = cDisc >= 0 ? Math.abs(round2(numClean(r[cDisc]))) : 0;
    const tax = cTax >= 0 ? Math.max(0, round2(numClean(r[cTax]))) : 0;
    const explicitNet = cNet >= 0 ? Math.max(0, round2(numClean(r[cNet]))) : 0;

    const cash = cCash >= 0 ? Math.max(0, round2(numClean(r[cCash]))) : 0;
    const qr = cQr >= 0 ? Math.max(0, round2(numClean(r[cQr]))) : 0;
    const card = cCard >= 0 ? Math.max(0, round2(numClean(r[cCard]))) : 0;
    const other = cOther >= 0 ? Math.max(0, round2(numClean(r[cOther]))) : 0;
    const tenderSum = round2(cash + qr + card + other);

    const reportedNetSales =
      explicitNet > 0
        ? explicitNet
        : tenderSum > 0
          ? tenderSum
          : gross > 0
            ? Math.max(0, round2(gross - discount + tax))
            : 0;

    const bankedIn = cBanked >= 0 ? Math.max(0, round2(numClean(r[cBanked]))) : 0;
    const openingFloat = cFloat >= 0 ? Math.max(0, round2(numClean(r[cFloat]))) : 0;
    const txnCount = cTxn >= 0 ? Math.max(0, Math.round(numClean(r[cTxn]))) : 0;
    const notes = cNotes >= 0 ? stripQuotes(r[cNotes]) : '';

    if (reportedNetSales === 0 && tenderSum === 0 && gross === 0 && bankedIn === 0) continue;

    out.push({
      id: `z_${dateIso}_${out.length + 1}_${Date.now().toString(36)}`,
      dateIso,
      counter,
      openingFloat,
      ...(gross > 0 ? { reportedGrossSales: gross } : {}),
      ...(discount > 0 ? { reportedDiscount: discount } : {}),
      ...(tax > 0 ? { reportedTax: tax } : {}),
      reportedNetSales,
      posCashSales: cash,
      posQrSales: qr,
      posCardSales: card,
      posOtherSales: other,
      cashBankedIn: bankedIn,
      ...(txnCount > 0 ? { txnCount } : {}),
      sourceFileName: fileName,
      notes,
      recordedBy: '',
      updatedAt: new Date().toISOString(),
    });
  }

  return out;
}

export const DAILY_REPORT_AI_PROMPT = `Extract all Daily POS Sales Summary / End-of-Day Z-Read records from the attached document or printout.
There may be one daily summary or multiple dates/counters in a table.
For every date and counter present, extract:
- dateIso: YYYY-MM-DD
- counter: Counter / Register / Outlet name (default "Counter 1" if not shown)
- openingFloat: number (0 if not shown)
- reportedGrossSales: number (0 if not shown)
- reportedDiscount: number (positive amount, 0 if not shown)
- reportedTax: number (0 if not shown)
- reportedNetSales: number (final Net Sales / Total Sales / Grand Total for that day)
- posCashSales: number (Cash tender total, 0 if not shown)
- posQrSales: number (QR / DuitNow / TNG / E-Wallet total, 0 if not shown)
- posCardSales: number (Debit / Credit Card total, 0 if not shown)
- posOtherSales: number (Other / Voucher / Transfer total, 0 if not shown)
- cashBankedIn: number (Actual cash banked in / safe drop if printed, else 0)
- txnCount: integer (Total bills/transactions if printed, else 0)
- notes: short string (any remarks)

Reply with ONLY one JSON object: {"settlements": [{...}]}`;

export function settlementEffectiveNet(s: DailyZReadSettlement): number {
  const tender = round2(
    (s.posCashSales || 0) +
      (s.posQrSales || 0) +
      (s.posCardSales || 0) +
      (s.posOtherSales || 0),
  );
  if (s.reportedNetSales != null && s.reportedNetSales > 0) return round2(s.reportedNetSales);
  return tender;
}

export function classifyPaymentBucket(payment: string): 'cash' | 'qr' | 'card' | 'other' {
  const s = String(payment || '').toUpperCase();
  if (/QR|DUITNOW|TNG|TOUCH.?N.?GO|E-?WALLET|EWALLET|GRABPAY|BOOST|SHOPEEPAY|ALIPAY/.test(s)) return 'qr';
  if (/CARD|VISA|MASTER|DEBIT|CREDIT|MYDEBIT|AMEX|BANK|TRANSFER|FPX/.test(s)) return 'card';
  if (/CASH|TUNAI/.test(s) || !s.trim()) return 'cash';
  return 'other';
}

export function mergeDailySettlements(
  existing: DailyZReadSettlement[],
  incoming: DailyZReadSettlement[],
  replaceSameDateCounter = true,
): DailyZReadSettlement[] {
  if (!replaceSameDateCounter) {
    return [...incoming, ...existing];
  }
  const byKey = new Map<string, DailyZReadSettlement>();
  existing.forEach((s) => {
    const key = `${s.dateIso}|${normKey(s.counter || 'Counter 1')}`;
    byKey.set(key, s);
  });
  incoming.forEach((s) => {
    const key = `${s.dateIso}|${normKey(s.counter || 'Counter 1')}`;
    const prev = byKey.get(key);
    byKey.set(
      key,
      prev
        ? {
            ...prev,
            ...s,
            id: prev.id,
            openingFloat: s.openingFloat || prev.openingFloat,
            cashBankedIn: s.cashBankedIn || prev.cashBankedIn,
            notes: s.notes || prev.notes,
          }
        : s,
    );
  });
  return [...byKey.values()].sort((a, b) => b.dateIso.localeCompare(a.dateIso));
}

export type DailyTallyStatus = 'TALLY' | 'UNPRICED' | 'VARIANCE' | 'NO_REPORT' | 'NO_ITEMS';

export interface DailySalesTallyRow {
  dateIso: string;
  counters: string[];
  itemRowCount: number;
  itemUnits: number;
  unpricedRowCount: number;
  itemNetSales: number;
  itemCash: number;
  itemQr: number;
  itemCard: number;
  itemOther: number;
  reportCount: number;
  reportNetSales: number;
  reportCash: number;
  reportQr: number;
  reportCard: number;
  reportOther: number;
  reportTenderSum: number;
  reportBankedIn: number;
  salesDiff: number; // itemNetSales - reportNetSales
  tenderDiff: number; // reportTenderSum - reportNetSales (when both > 0)
  cashDiff: number; // reportBankedIn - reportCash
  tallyStatus: DailyTallyStatus;
}

export function computeDailySalesTally(
  sales: VendingSaleRow[],
  settlements: DailyZReadSettlement[],
  counterFilter = '__ALL__',
): DailySalesTallyRow[] {
  const byDate = new Map<
    string,
    {
      counters: Set<string>;
      itemRowCount: number;
      itemUnits: number;
      unpricedRowCount: number;
      itemNetSales: number;
      itemCash: number;
      itemQr: number;
      itemCard: number;
      itemOther: number;
      reportCount: number;
      reportNetSales: number;
      reportCash: number;
      reportQr: number;
      reportCard: number;
      reportOther: number;
      reportBankedIn: number;
    }
  >();

  const ensure = (dateIso: string) => {
    let cur = byDate.get(dateIso);
    if (!cur) {
      cur = {
        counters: new Set(),
        itemRowCount: 0,
        itemUnits: 0,
        unpricedRowCount: 0,
        itemNetSales: 0,
        itemCash: 0,
        itemQr: 0,
        itemCard: 0,
        itemOther: 0,
        reportCount: 0,
        reportNetSales: 0,
        reportCash: 0,
        reportQr: 0,
        reportCard: 0,
        reportOther: 0,
        reportBankedIn: 0,
      };
      byDate.set(dateIso, cur);
    }
    return cur;
  };

  sales.forEach((s) => {
    if (isFailedSale(s)) return;
    if (counterFilter !== '__ALL__' && s.machine !== counterFilter) return;
    if (!s.dateIso) return;
    const cur = ensure(s.dateIso);
    if (s.machine?.trim()) cur.counters.add(s.machine.trim());
    cur.itemRowCount += 1;
    cur.itemUnits = round2(cur.itemUnits + (s.qty || 0));
    if (s.qty !== 0 && (s.sales || 0) === 0) {
      cur.unpricedRowCount += 1;
    }
    const amt = s.sales || 0;
    cur.itemNetSales = round2(cur.itemNetSales + amt);
    const bucket = classifyPaymentBucket(s.payment);
    if (bucket === 'qr') cur.itemQr = round2(cur.itemQr + amt);
    else if (bucket === 'card') cur.itemCard = round2(cur.itemCard + amt);
    else if (bucket === 'cash') cur.itemCash = round2(cur.itemCash + amt);
    else cur.itemOther = round2(cur.itemOther + amt);
  });

  settlements.forEach((st) => {
    if (
      counterFilter !== '__ALL__' &&
      st.counter !== counterFilter &&
      st.counter !== 'All Counters'
    ) {
      return;
    }
    if (!st.dateIso) return;
    const cur = ensure(st.dateIso);
    if (st.counter?.trim()) cur.counters.add(st.counter.trim());
    cur.reportCount += 1;
    cur.reportNetSales = round2(cur.reportNetSales + settlementEffectiveNet(st));
    cur.reportCash = round2(cur.reportCash + (st.posCashSales || 0));
    cur.reportQr = round2(cur.reportQr + (st.posQrSales || 0));
    cur.reportCard = round2(cur.reportCard + (st.posCardSales || 0));
    cur.reportOther = round2(cur.reportOther + (st.posOtherSales || 0));
    cur.reportBankedIn = round2(cur.reportBankedIn + (st.cashBankedIn || 0));
  });

  const out: DailySalesTallyRow[] = [];
  byDate.forEach((v, dateIso) => {
    const reportTenderSum = round2(v.reportCash + v.reportQr + v.reportCard + v.reportOther);
    const salesDiff = round2(v.itemNetSales - v.reportNetSales);
    const tenderDiff =
      reportTenderSum > 0 && v.reportNetSales > 0 ? round2(reportTenderSum - v.reportNetSales) : 0;
    const cashDiff =
      v.reportBankedIn > 0 || v.reportCash > 0 ? round2(v.reportBankedIn - v.reportCash) : 0;

    let tallyStatus: DailyTallyStatus;
    if (v.reportCount === 0) {
      tallyStatus = v.unpricedRowCount > 0 ? 'UNPRICED' : 'NO_REPORT';
    } else if (v.itemRowCount === 0) {
      tallyStatus = 'NO_ITEMS';
    } else if (v.unpricedRowCount > 0 && Math.abs(salesDiff) > 0.05) {
      tallyStatus = 'UNPRICED';
    } else if (Math.abs(salesDiff) <= 0.1 && Math.abs(tenderDiff) <= 0.1) {
      tallyStatus = 'TALLY';
    } else {
      tallyStatus = 'VARIANCE';
    }

    out.push({
      dateIso,
      counters: [...v.counters].sort(),
      itemRowCount: v.itemRowCount,
      itemUnits: v.itemUnits,
      unpricedRowCount: v.unpricedRowCount,
      itemNetSales: v.itemNetSales,
      itemCash: v.itemCash,
      itemQr: v.itemQr,
      itemCard: v.itemCard,
      itemOther: v.itemOther,
      reportCount: v.reportCount,
      reportNetSales: v.reportNetSales,
      reportCash: v.reportCash,
      reportQr: v.reportQr,
      reportCard: v.reportCard,
      reportOther: v.reportOther,
      reportTenderSum,
      reportBankedIn: v.reportBankedIn,
      salesDiff,
      tenderDiff,
      cashDiff,
      tallyStatus,
    });
  });

  return out.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
}

export function parseNuboxCsv(text: string): VendingSaleRow[] {
  const mat = parseCsvMatrix(text);
  if (mat.length < 2) return [];

  const isProdHeader = (h: string) =>
    /^(?:product|goods|item)\s*name$|^commodity$|^product$|^item$/i.test(stripQuotes(h));
  const isMetaColHeader = (h: string) =>
    /(?:unit|selling)\s*price|pay(?:ment)?\s*date|create\s*time|order\s*time|sale\s*status|transaction\s*id|^price$|^amount$|^qty$|^quantity$/i.test(
      stripQuotes(h),
    );

  let headIdx = mat.findIndex(
    (r) => r.length >= 3 && r.some(isProdHeader) && r.some(isMetaColHeader),
  );
  if (headIdx < 0) {
    headIdx = mat.findIndex(
      (r) =>
        r.some(isProdHeader) &&
        r.some((c) => /time|date|amount|price|total|sales/i.test(c)),
    );
  }
  const startIdx = headIdx >= 0 ? headIdx : 0;
  const headers = mat[startIdx].map((h) => stripQuotes(h).toLowerCase());

  const findCol = (patterns: RegExp[]): number => {
    for (const p of patterns) {
      const idx = headers.findIndex((h) => p.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const cProd = findCol([
    /^(?:product|goods|item)\s*name$/,
    /^(?:product|item|goods|commodity)$/,
    /product\s*name|goods\s*name|commodity|item\s*name/,
  ]);
  const cDate = findCol([
    /payment\s*date|pay\s*time|create\s*time|order\s*time|sale\s*time/,
    /date|time/,
  ]);
  const cMach = findCol([
    /counter|outlet|branch|register|machine\s*name|device\s*name|terminal\s*name|cabinet\s*name/,
    /counter|outlet|machine|device|terminal|cabinet/,
  ]);
  const cBarcode = findCol([/barcode|ean|upc/]);
  const cQty = findCol([/^qty$|^quantity$/, /count|pcs/]);
  const cPrice = findCol([/unit\s*price|selling\s*price|^price$/]);
  const cDisc = findCol([/discount\s*price|^discount$/]);
  const cSales = findCol([/actual\s*amount|pay\s*amount|net\s*sales|total\s*amount|^amount$|^sales$|^total$/]);
  const cCost = findCol([/^cost$|cost\s*price|purchase\s*price/]);
  const cPay = findCol([
    /^payment\s*type$|^pay\s*type$|^pay\s*method$|^payment\s*method$|^channel$|^payment$/,
    /^payment\s*option$/,
  ]);
  const cStat = findCol([/^sale\s*status$|^status$|^state$|^result$/, /deliver|void/]);
  const cRefund = findCol([/^refund\s*status$|^refunded$/]);

  if (cProd < 0) return [];

  const today = new Date();
  const fallbackDt = {
    iso: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
      today.getDate(),
    ).padStart(2, '0')}`,
    hour: 12,
    dow: today.getDay(),
  };

  const out: VendingSaleRow[] = [];
  for (let i = startIdx + 1; i < mat.length; i++) {
    const row = mat[i];
    const firstCell = stripQuotes(row[0] || '');
    if (
      (row.length <= 2 && /^(?:payment\s*details|summary|total)/i.test(firstCell)) ||
      /^payment\s*(?:type|option)$/i.test(firstCell)
    ) {
      break;
    }
    if (row.length <= cProd) continue;
    const prodRaw = stripQuotes(row[cProd]);
    if (!prodRaw || /^(?:total|product\s*name)$/i.test(prodRaw)) continue;

    const rawDate = cDate >= 0 ? row[cDate] : '';
    const parsedDt = parseDateTimeFlex(rawDate);
    if (cDate >= 0 && rawDate && !parsedDt && row.length < mat[startIdx].length - 2) {
      continue;
    }
    const dt = parsedDt || fallbackDt;

    const rawQty = cQty >= 0 ? numClean(row[cQty]) : 1;
    const price = cPrice >= 0 ? numClean(row[cPrice]) : 0;
    const disc = cDisc >= 0 ? Math.max(0, numClean(row[cDisc])) : 0;
    const status = (cStat >= 0 ? stripQuotes(row[cStat]) : '') || 'Success';
    const isVoid = /void|cancel|fail|error|unsuccess|not\s*dispens/i.test(status);
    const refundColVal = cRefund >= 0 ? stripQuotes(row[cRefund]) : '';
    const refunded =
      /refund|return/i.test(status) ||
      (/refund/i.test(refundColVal) && !/not\s*yet/i.test(refundColVal));
    const isReturn = !isVoid && (refunded || rawQty < 0);

    let qty = cQty >= 0 ? rawQty || (isVoid ? 0 : 1) : 1;
    const netUnit = Math.max(0, price - disc);
    const salesRaw = cSales >= 0 ? numClean(row[cSales]) : netUnit * qty;
    let sales = cSales >= 0 ? salesRaw : netUnit * qty;
    if (isReturn) {
      if (qty > 0) qty = -qty;
      if (sales > 0) sales = -sales;
    }

    const machineCost = cCost >= 0 ? numClean(row[cCost]) : 0;
    const payment = (cPay >= 0 ? stripQuotes(row[cPay]) : '') || 'Other';
    const counter = (cMach >= 0 ? stripQuotes(row[cMach]) : '') || 'Counter 1';
    const barcode = cBarcode >= 0 ? stripQuotes(row[cBarcode]) : '';

    out.push({
      machine: counter,
      productRaw: prodRaw,
      productClean: cleanVendingName(prodRaw),
      barcode: barcode || undefined,
      dateIso: dt.iso,
      hour: dt.hour,
      dow: dt.dow,
      qty: round2(qty),
      price: price || (qty !== 0 ? round2(Math.abs(sales / qty)) : 0),
      grossAmount: round2(sales + (isReturn ? -disc : disc)),
      discount: round2(disc),
      sales: round2(sales),
      machineCost: round2(machineCost),
      payment,
      status,
      refunded,
      isVoid,
      isReturn,
    });
  }
  return out;
}

/**
 * Returns true if the POS row is voided / failed / cancelled (should NOT affect net sales or stock).
 * Customer return rows (isReturn / negative qty without void) are NOT failed: they credit stock back and reduce revenue.
 */
export function isFailedSale(r: VendingSaleRow): boolean {
  if (r.isVoid) return true;
  if (/void|fail|error|cancel|unsuccess|not\s*dispens/i.test(r.status || '')) return true;
  if (!r.isReturn && r.qty >= 0 && /refund/i.test(r.status || '')) return true;
  return false;
}

export function isReturnSale(r: VendingSaleRow): boolean {
  if (isFailedSale(r)) return false;
  return Boolean(r.isReturn) || r.qty < 0 || r.sales < 0;
}

export function purchasesFromReceipts(receipts: ReceiptRecord[]): PurchaseLine[] {
  const out: PurchaseLine[] = [];
  receipts
    .filter((r) => r.status !== 'reading' && r.status !== 'queued')
    .forEach((r) => {
      const isCredit = r.d?.docType === 'credit_note';
      const sign = isCredit ? -1 : 1;
      r.items.filter(hasItem).forEach((it) => {
        if (!it.name) return;
        const rawU = Math.abs(totalUnits(it) ?? it.qty ?? 0);
        const u = round2(rawU * sign);
        const cpu = costPerUnit(it) ?? (it.unit != null ? Math.abs(it.unit) : null);
        const rawLineAmt =
          it.amount != null
            ? Math.abs(it.amount)
            : it.unit != null && it.qty != null
              ? round2(Math.abs(it.qty * it.unit))
              : null;
        const lineAmt = rawLineAmt != null ? round2(rawLineAmt * sign) : null;

        if (hasBreakdown(it)) {
          const valid = (it.breakdown || []).filter((b) => b.name.trim() && b.units > 0);
          const targetU =
            breakdownTargetUnits(it) || valid.reduce((a, b) => a + b.units, 0);
          valid.forEach((b) => {
            const label = formatBreakdownProductName(b);
            const sz = (b.size || '').trim();
            const fullName = sz && !label.toLowerCase().includes(sz.toLowerCase()) ? `${label} ${sz}` : label;
            const bUnits = round2(b.units * sign);
            const bAmt =
              lineAmt != null && targetU > 0
                ? round2((lineAmt * b.units) / targetU)
                : cpu != null
                  ? round2(cpu * bUnits)
                  : null;
            out.push({
              source: `${isCredit ? 'Credit Note' : 'Receipt'}: ${r.name}`,
              dateIso: r.d.date || '',
              supplier: r.d.supplier || '',
              item: fullName,
              units: bUnits,
              costPerUnit: cpu,
              amount: bAmt,
              docType: isCredit ? 'credit_note' : 'invoice',
              barcode: (it.code || '').trim() || undefined,
              uom: it.uom || 'pcs',
            });
          });
          return;
        }

        out.push({
          source: `${isCredit ? 'Credit Note' : 'Receipt'}: ${r.name}`,
          dateIso: r.d.date || '',
          supplier: r.d.supplier || '',
          item: it.name,
          units: u,
          costPerUnit: cpu,
          amount: lineAmt,
          docType: isCredit ? 'credit_note' : 'invoice',
          barcode: (it.code || '').trim() || undefined,
          uom: it.uom || 'pcs',
        });
      });
    });
  return out;
}

export interface PurchaseFileParseResult {
  lines: PurchaseLine[];
  skippedRows: number;
  warnings: string[];
}

export async function parsePurchaseFileWithMeta(file: File): Promise<PurchaseFileParseResult> {
  let matrix: string[][] = [];
  const warnings: string[] = [];

  if (/\.csv$/i.test(file.name)) {
    matrix = parseCsvMatrix(await file.text());
  } else {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.getWorksheet('Items') || wb.worksheets[0];
    if (!ws) {
      return {
        lines: [],
        skippedRows: 0,
        warnings: [`${file.name}: Workbook contains no worksheets.`],
      };
    }
    ws.eachRow({ includeEmpty: false }, (row) => {
      const arr: string[] = [];
      const maxCol = Math.max(row.cellCount, row.actualCellCount, 1);
      for (let c = 1; c <= maxCol; c++) {
        arr.push(cellToText(row.getCell(c).value));
      }
      while (arr.length > 0 && arr[arr.length - 1] === '') arr.pop();
      if (arr.some((x) => x !== '')) matrix.push(arr);
    });
  }

  if (matrix.length < 2) {
    return {
      lines: [],
      skippedRows: 0,
      warnings: [`${file.name}: File contains fewer than 2 non-empty rows.`],
    };
  }

  // Scan up to the first 15 rows to locate the real header row (skipping banner/title lines)
  let headerRowIndex = 0;
  let bestScore = -1;
  const searchLimit = Math.min(15, matrix.length);
  for (let r = 0; r < searchLimit; r++) {
    const row = matrix[r];
    if (row.filter((c) => c.trim() !== '').length < 2) continue;
    let score = 0;
    for (const c of row) {
      const t = stripQuotes(c).toLowerCase();
      if (/^(?:item|product|description|commodity|item\s*name|product\s*name)$/.test(t)) score += 3;
      else if (/item\s*name|product\s*name|description/.test(t)) score += 2;
      if (/date|supplier|vendor|qty|quantity|total\s*units|cost|amount|price|barcode|uom|doc/.test(t)) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIndex = r;
    }
  }

  const headers = matrix[headerRowIndex].map((x) => stripQuotes(x).toLowerCase());
  const findCol = (patterns: RegExp[]): number => {
    for (const rx of patterns) {
      const idx = headers.findIndex((x) => x && rx.test(x));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const cItem = findCol([
    /^(?:item|product|description|commodity|item\s*name|product\s*name)$/,
    /item\s*name|product\s*name|description|commodity|item|product/,
  ]);
  if (cItem < 0) {
    return {
      lines: [],
      skippedRows: Math.max(0, matrix.length - headerRowIndex - 1),
      warnings: [`${file.name}: Could not find an Item / Product Name / Description column.`],
    };
  }

  const cDate = findCol([
    /^(?:date|receipt\s*date|purchase\s*date|inv(?:oice)?\s*date)$/,
    /date/,
  ]);
  const cSup = findCol([/supplier|vendor|merchant/]);
  const cDocType = findCol([/^(?:doc\s*type|document\s*type|type)$/]);
  const cBarcode = findCol([/^(?:barcode|code|ean|upc|sku|item\s*code|sku\s*code)$/, /barcode|sku\s*code/]);
  const cUom = findCol([/^(?:uom|unit|unit\s*of\s*measure)$/]);
  const cQty = findCol([/^(?:qty|quantity|packs?|cartons?|ctns?)$/]);
  const cPack = findCol([/^(?:units?\s*per\s*pack|pack\s*size|pack|per\s*pack)$/]);
  const cUnits = findCol([/^(?:total\s*units?|units?)$/, /total\s*units/]);
  const cCost = findCol([/^(?:cost\s*per\s*unit|unit\s*cost|cost|unit\s*price|price)$/, /cost\s*per\s*unit|unit\s*cost|price/]);
  const cAmt = findCol([/^(?:line\s*amount|total\s*amount|amount|net\s*amount|total)$/, /amount/]);

  const out: PurchaseLine[] = [];
  let skippedRows = 0;

  for (let i = headerRowIndex + 1; i < matrix.length; i++) {
    const r = matrix[i];
    if (!r || r.every((x) => !x.trim())) continue;
    const item = stripQuotes(r[cItem] || '');
    if (!item || /^(?:total|grand\s*total|sub\s*total)$/i.test(item)) continue;

    const rawDate = cDate >= 0 ? stripQuotes(r[cDate] || '') : '';
    const dt = parseDateTimeFlex(rawDate);
    const dateIso = dt ? dt.iso : '';

    const rawDocType = cDocType >= 0 ? stripQuotes(r[cDocType] || '') : '';
    const explicitCredit = /credit|return|\bcn\b/i.test(rawDocType);

    const rawUnits = cUnits >= 0 && r[cUnits] !== '' ? numClean(r[cUnits]) : 0;
    const rawQty = cQty >= 0 && r[cQty] !== '' ? numClean(r[cQty]) : 0;
    const rawPack = cPack >= 0 && r[cPack] !== '' ? numClean(r[cPack]) : 1;
    let units =
      rawUnits !== 0
        ? rawUnits
        : rawQty !== 0
          ? round2(rawQty * (rawPack > 0 ? rawPack : 1))
          : 0;

    const costRaw = cCost >= 0 ? stripQuotes(r[cCost] || '') : '';
    const amtRaw = cAmt >= 0 ? stripQuotes(r[cAmt] || '') : '';
    const costPerUnitVal = costRaw !== '' ? Math.abs(numClean(costRaw)) : null;
    let amountVal = amtRaw !== '' ? numClean(amtRaw) : null;

    if (amountVal == null && units !== 0 && costPerUnitVal != null) {
      amountVal = round2(units * costPerUnitVal);
    }

    const isCredit = explicitCredit || units < 0 || (amountVal != null && amountVal < 0);
    if (isCredit) {
      if (units > 0) units = -units;
      if (amountVal != null && amountVal > 0) amountVal = -amountVal;
    }

    if (units === 0 && (amountVal == null || amountVal === 0)) {
      skippedRows += 1;
      continue;
    }

    const barcode = cBarcode >= 0 ? stripQuotes(r[cBarcode] || '') : '';
    const uom = cUom >= 0 ? stripQuotes(r[cUom] || '') : '';

    out.push({
      source: file.name,
      dateIso,
      supplier: cSup >= 0 ? stripQuotes(r[cSup] || '') : '',
      item,
      units: round2(units),
      costPerUnit: costPerUnitVal,
      amount: amountVal != null ? round2(amountVal) : null,
      docType: isCredit ? 'credit_note' : 'invoice',
      ...(barcode ? { barcode } : {}),
      ...(uom ? { uom } : {}),
    });
  }

  if (skippedRows > 0) {
    warnings.push(`${file.name}: Skipped ${skippedRows} row(s) with 0 units and 0 amount.`);
  }
  if (out.length === 0 && warnings.length === 0) {
    warnings.push(`${file.name}: No valid purchase rows found.`);
  }

  return { lines: out, skippedRows, warnings };
}

export async function parsePurchaseFile(file: File): Promise<PurchaseLine[]> {
  const res = await parsePurchaseFileWithMeta(file);
  return res.lines;
}

export function dedupPurchases(lines: PurchaseLine[]): PurchaseLine[] {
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

function matchTokens(text: string): string[] {
  const joinedAmp = String(text || '').replace(/([A-Za-z0-9])&([A-Za-z0-9])/g, '$1$2');
  return normKey(joinedAmp)
    .split(' ')
    .filter((t) => t.length >= 2);
}

export function suggestPurchaseMatch(
  posItemName: string,
  purchaseNames: string[],
): string {
  if (!purchaseNames.length) return '';
  const mTokens = new Set(matchTokens(posItemName));
  if (!mTokens.size) return '';
  let best = '';
  let bestScore = 0;
  for (const pn of purchaseNames) {
    const pTokens = matchTokens(pn);
    if (!pTokens.length) continue;
    let hits = 0;
    mTokens.forEach((t) => {
      const exact = pTokens.includes(t);
      const partial =
        t.length >= 3 && pTokens.some((pt) => pt.length >= 3 && (pt.includes(t) || t.includes(pt)));
      if (exact || partial) {
        hits++;
      }
    });
    const score = hits / Math.max(mTokens.size, 1);
    if (hits >= 1 && score > bestScore) {
      bestScore = score;
      best = pn;
    }
  }
  return bestScore >= 0.45 ? best : '';
}

export function loadVendingMappings(): Record<string, string> {
  return lsJson<Record<string, string>>('vm_map_v1', {});
}

export function saveVendingMappings(m: Record<string, string>): void {
  lsSet('vm_map_v1', JSON.stringify(m));
}

export function loadVendingStockEdits(): Record<
  string,
  { opening?: number; counted?: number }
> {
  return lsJson('vm_stock_v1', {});
}

export function saveVendingStockEdits(
  s: Record<string, { opening?: number; counted?: number }>,
): void {
  lsSet('vm_stock_v1', JSON.stringify(s));
}

export function loadStoredPurchaseFiles(): PurchaseLine[] {
  return lsJson<PurchaseLine[]>('vm_pfiles_v1', []);
}

export function saveStoredPurchaseFiles(lines: PurchaseLine[]): void {
  lsSet('vm_pfiles_v1', JSON.stringify(lines));
}

export const VENDING_AI_PROMPT = (
  unmatched: string[],
  purchaseItems: string[],
) => `Match each Co-op Mart POS product name to the closest Master Product / supplier purchase item name from the list below.
If there is no clear match in the purchase list, return null for that POS product.

POS products:
${unmatched.map((x, i) => `${i + 1}. ${x}`).join('\n')}

Catalog / purchase items:
${purchaseItems.map((x, i) => `${i + 1}. ${x}`).join('\n')}

Reply with ONLY one JSON object: {"matches": {"<POS product exact string>": "<catalog/purchase item exact string or null>"}}`;

export interface ProductSummary {
  key: string;
  displayName: string;
  purchaseName: string;
  units: number;
  sales: number;
  cost: number;
  profit: number;
  marginPct: number;
  abc: 'A' | 'B' | 'C';
  sharePct: number;
  cumPct: number;
}

export async function exportVendingExcel(
  products: ProductSummary[],
  payments: { method: string; count: number; total: number }[],
  stockRows: {
    item: string;
    opening: number;
    bought: number;
    sold: number;
    expected: number;
    counted: number | '';
    diff: number | '';
  }[],
  voidOrReturnRows: VendingSaleRow[],
  periodLabel: string,
  dailyTallyRows: DailySalesTallyRow[] = [],
): Promise<string> {
  const prodHead: SheetCell[] = [
    'ABC',
    'POS Product',
    'Mapped Catalog / Purchase SKU',
    'Net Units Sold',
    'Net Sales (RM)',
    'Cost (RM)',
    'Gross Profit (RM)',
    'Margin %',
    'Share %',
  ];
  const prodRows: SheetCell[][] = products.map((p) => [
    p.abc,
    p.displayName,
    p.purchaseName,
    p.units,
    p.sales,
    p.cost,
    p.profit,
    round2(p.marginPct),
    round2(p.sharePct),
  ]);

  const payHead: SheetCell[] = ['Payment Method', 'Rows / Orders', 'Net Total (RM)'];
  const payRows: SheetCell[][] = payments.map((p) => [p.method, p.count, p.total]);

  const stkHead: SheetCell[] = [
    'Item',
    'Opening',
    'Purchased',
    'POS Sold',
    'In Stock',
    'Counted',
    'Variance',
  ];
  const stkRows: SheetCell[][] = stockRows.map((s) => [
    s.item,
    s.opening,
    s.bought,
    s.sold,
    s.expected,
    s.counted,
    s.diff,
  ]);

  const vrHead: SheetCell[] = ['Date', 'Counter / Outlet', 'Product', 'Qty', 'Amount (RM)', 'Status'];
  const vrRows: SheetCell[][] = voidOrReturnRows.map((f) => [
    f.dateIso,
    f.machine,
    f.productRaw,
    f.qty,
    f.sales,
    f.isVoid ? 'Void' : f.isReturn ? 'Return' : f.status,
  ]);

  const tallyHead: SheetCell[] = [
    'Date',
    'Counters',
    'Item Units',
    'Unpriced Rows',
    'Item Sales Total (RM)',
    'Daily Report Net (RM)',
    'Sales Tally Diff (RM)',
    'Report Cash (RM)',
    'Report QR (RM)',
    'Report Card (RM)',
    'Cash Banked-In (RM)',
    'Cash Short/Over (RM)',
    'Tally Status',
  ];
  const tallyRows: SheetCell[][] = dailyTallyRows.map((t) => [
    t.dateIso,
    t.counters.join(', '),
    t.itemUnits,
    t.unpricedRowCount,
    t.itemNetSales,
    t.reportNetSales,
    t.salesDiff,
    t.reportCash,
    t.reportQr,
    t.reportCard,
    t.reportBankedIn,
    t.cashDiff,
    t.tallyStatus,
  ]);

  const specs: ExcelSheetSpec[] = [
    {
      name: 'Products & ABC',
      rows: [prodHead, ...prodRows],
      widths: [8, 30, 32, 14, 14, 14, 16, 12, 12],
      fmts: { 4: '#,##0.00', 5: '#,##0.00', 6: '#,##0.00', 7: '0.0', 8: '0.0' },
      freeze: 1,
      filter: prodRows.length + 1,
    },
    ...(dailyTallyRows.length > 0
      ? [
          {
            name: 'Daily Tally & Balance',
            rows: [tallyHead, ...tallyRows],
            widths: [14, 22, 12, 14, 18, 18, 18, 15, 15, 15, 18, 18, 14],
            fmts: {
              4: '#,##0.00',
              5: '#,##0.00',
              6: '#,##0.00',
              7: '#,##0.00',
              8: '#,##0.00',
              9: '#,##0.00',
              10: '#,##0.00',
              11: '#,##0.00',
            },
            freeze: 1,
            filter: tallyRows.length + 1,
          } satisfies ExcelSheetSpec,
        ]
      : []),
    {
      name: 'Shelf Stock Movement',
      rows: [stkHead, ...stkRows],
      widths: [36, 12, 12, 12, 14, 12, 12],
      freeze: 1,
    },
    {
      name: 'Payments',
      rows: [payHead, ...payRows],
      widths: [24, 14, 16],
      fmts: { 2: '#,##0.00' },
      freeze: 1,
    },
    {
      name: 'Voids & Returns',
      rows: [vrHead, ...vrRows],
      widths: [14, 22, 32, 10, 14, 18],
      fmts: { 4: '#,##0.00' },
      freeze: 1,
    },
  ];
  const fn = `POS-Sales_${periodLabel || lsGet('bs_company') || 'coop-mart'}.xlsx`.replace(
    /[^a-zA-Z0-9._-]+/g,
    '-',
  );
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}

