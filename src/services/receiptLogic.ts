import * as pdfjsLib from 'pdfjs-dist';
import type {
  BrandRule,
  CatalogProduct,
  MemoryItem,
  ReceiptHeader,
  ReceiptItem,
  ReceiptItemBreakdown,
  ReceiptRecord,
} from '../types/app';
import {
  extractSizeWeight,
  formatCatalogProductLabel,
  matchCatalogProductForReceiptItem,
} from './stockCore';
import {
  buildCsv,
  buildXlsx,
  fmtMoney,
  idbGetAll,
  idbReplaceAll,
  longDateTime,
  lsGet,
  lsSet,
  near,
  round2,
  triggerDownload,
  type ExcelSheetSpec,
  type SheetCell,
} from './storage';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export const RECEIPTS_DB = 'supplier_receipts_session';
export const RECEIPTS_STORE = 'receipts';

export const RECEIPT_FIELDS: {
  key: keyof ReceiptHeader;
  label: string;
  type: 'text' | 'date' | 'num';
  span?: number;
}[] = [
  { key: 'supplier', label: 'Supplier / shop', type: 'text', span: 2 },
  { key: 'regNo', label: 'Company reg. no', type: 'text' },
  { key: 'receiptNo', label: 'Receipt / invoice no', type: 'text', span: 2 },
  { key: 'date', label: 'Date', type: 'date' },
  { key: 'time', label: 'Time', type: 'text' },
  { key: 'payment', label: 'Payment', type: 'text' },
  { key: 'branch', label: 'Branch / address', type: 'text', span: 3 },
  { key: 'totalQty', label: 'Total qty (printed)', type: 'num' },
  { key: 'subtotal', label: 'Subtotal', type: 'num' },
  { key: 'discount', label: 'Discount', type: 'num' },
  { key: 'tax', label: 'Tax', type: 'num' },
  { key: 'rounding', label: 'Rounding', type: 'num' },
  { key: 'total', label: 'Total', type: 'num' },
  { key: 'cash', label: 'Cash paid', type: 'num' },
  { key: 'change', label: 'Change', type: 'num' },
  { key: 'notes', label: 'Notes', type: 'text', span: 3 },
];

import { normalizeUom } from './retailTaxonomy';
export const RECEIPT_PROMPT = `You are reading ONE supplier invoice, receipt, or credit note from a shop, distributor, or wholesaler in Malaysia (Malay and English). The picture may be a crumpled thermal receipt, a phone photo, rotated, faded, or a scan on a larger page. Read it carefully.

Reply with ONLY one JSON object, nothing else, in exactly this shape:
{"doc_type": "invoice"|"credit_note", "supplier": string|null, "reg_no": string|null, "branch": string|null, "receipt_no": string|null, "date": "YYYY-MM-DD"|null, "time": "HH:MM"|null, "payment_method": string|null, "items": [{"code": string|null, "name": string, "brand": string|null, "size": string|null, "uom": "pcs"|"pack"|"box"|"kg"|"g"|"L"|null, "qty": number|null, "unit_price": number|null, "amount": number|null}], "total_qty": number|null, "subtotal": number|null, "discount": number|null, "tax": number|null, "rounding": number|null, "total": number|null, "cash_paid": number|null, "change": number|null, "notes": string|null}

Rules:
- You may be given several pictures. They are consecutive parts of the SAME document, top part first. If the bottom of one picture repeats the first lines of the next, list those lines once. Return one JSON object for the whole document.
- Copy text exactly as printed. Do not translate, correct spelling or shorten product names.
- doc_type: return "credit_note" if the document is clearly a Credit Note / Return Note / Returned Goods Slip; otherwise return "invoice".
- Numbers are plain JSON numbers: no "RM", no commas. Decimal quantities (like 2.5 kg or 1.25 L) should preserve their decimals. Rounding can be negative.
- Dates in Malaysia are day-month-year: 04-11-26 means 4 November 2026 and is returned as 2026-11-04. Time is 24-hour.
- supplier is the shop or company name at the top. receipt_no is the receipt, invoice, or credit note number. branch is the outlet or address line(s).
- One entry in items per purchased/returned line, in printed order. If quantity and unit price are printed on a second line under the product name (for example "2 x 32.95" or "@4 X RM 30.99"), put them in that same item.
- code is the barcode (EAN/UPC), SKU, or PLU code printed with the item, otherwise null.
- brand is the product brand name if printed or clearly recognizable in the item line (for example "Milo", "100Plus", "Nescafe", "Coca-Cola", "Gardenia", "Maggi"), otherwise null.
- size is the unit weight, volume, or size if printed on the item line (for example "240ml", "60g", "1.5L", "5kg"), otherwise null.
- uom is the billed unit of measure if visible: "pcs", "pack", "box" (or carton/ctn), "kg", "g", or "L" (or null if unclear).
- total is the final amount payable (the "TOTAL" or "NET TOTAL" line). subtotal is the amount before rounding, discount or tax. total_qty is the printed "TOTAL QTY" or "No of Items", otherwise null.
- Use null for anything that is not printed or that you cannot read. Never guess and never calculate a value that is not printed.
- notes: any other reference number printed on the receipt, and a short remark for any part you could not read. Otherwise null.
- If the picture is not a receipt, invoice, or credit note, reply {"error":"not a receipt"}.`;

export const AI_ERR_TEXT: Record<string, string> = {
  no_key: 'AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets or check the Setup tab.',
  bad_key: 'The provider did not accept the API key. Check Settings > Secrets or the Setup tab.',
  no_credit: 'Your AI account has no credit or quota. Add billing with the provider.',
  network: 'The page could not reach the AI service. Check the internet connection.',
  bad_model: 'The provider does not recognise the model name. Check the Setup tab.',
  not_granted: 'AI access was not allowed for this page.',
  rate_limited: 'Too many requests, or your AI usage limit was reached. Wait a little, then press Read again.',
  invalid_json: 'The AI answer could not be turned into data. Press Read again.',
  image_rejected: 'This picture could not be used. Try a clearer JPG or PNG.',
  upstream_error: 'The connection to the AI provider failed. Press Read again.',
  timeout: 'AI reading timed out because the service took too long. Press Read again.',
  too_many_parts: 'Too many pictures were joined into one receipt to read at once.',
};

export function loadBrands(): BrandRule[] {
  try {
    const a = JSON.parse(lsGet('rc_brands') || 'null');
    if (
      Array.isArray(a) &&
      a.every((x) => x && typeof x.k === 'string' && typeof x.n === 'string')
    ) {
      return a;
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveBrands(brands: BrandRule[]): void {
  lsSet('rc_brands', JSON.stringify(brands));
}

export const normBrandText = (s: string): string =>
  ' ' +
  String(s || '')
    .toUpperCase()
    .replace(/\s*&\s*/g, '&')
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9&]+/g, ' ')
    .trim() +
  ' ';

export function guessBrand(name: string, brands: BrandRule[]): string {
  const t = normBrandText(name);
  let best: { n: string; len: number; pos: number } | null = null;
  for (const b of brands) {
    const k = normBrandText(b.k);
    if (!k.trim() || !b.n) continue;
    const pos = t.indexOf(k);
    if (pos >= 0 && (!best || k.length > best.len || (k.length === best.len && pos < best.pos))) {
      best = { n: b.n, len: k.length, pos };
    }
  }
  return best ? best.n : '';
}

export function loadDismissedBrands(): Set<string> {
  try {
    const a = JSON.parse(lsGet('rc_brands_dismissed') || 'null');
    if (Array.isArray(a)) {
      return new Set(a.map((x) => normBrandText(String(x || '')).trim()).filter(Boolean));
    }
  } catch {
    // ignore
  }
  return new Set();
}

export function saveDismissedBrands(keys: Set<string>): void {
  lsSet('rc_brands_dismissed', JSON.stringify([...keys]));
}

export function deriveBrandRuleFromItem(item: ReceiptItem): BrandRule | null {
  const brand = String(item.brand || '').trim();
  const name = String(item.name || '').trim();
  if (!brand || !name) return null;

  const normBrand = normBrandText(brand).trim();
  if (!normBrand || normBrand.length < 2 || /^\d+$/.test(normBrand)) return null;

  const normName = normBrandText(name);
  if (normName.includes(` ${normBrand} `)) {
    return { k: normBrand, n: brand };
  }

  const brandWords = normBrand.split(/\s+/).filter((w) => w.length >= 3);
  for (const w of brandWords) {
    if (normName.includes(` ${w} `)) {
      return { k: w, n: brand };
    }
  }

  const cleanedName = name
    .toUpperCase()
    .replace(/×/g, 'X')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:[X*]\s*\d+(?:\.\d+)?)+\s*(?:ML|L|KG|GM|G|OZ)?\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ML|L|KG|GM|G|OZ)\b/g, ' ')
    .replace(/\b\d+\s*['’`]?\s*S\b/g, ' ')
    .replace(/\b(?:CTN|CARTON|CASE|PEK|PACK|PKT|PKTS|NO RETURN)\b/g, ' ');

  const tokens = normBrandText(cleanedName)
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t));

  const fallbackKw = tokens.slice(0, 2).join(' ').trim();
  if (!fallbackKw || fallbackKw.length < 2) return null;
  return { k: fallbackKw, n: brand };
}

export function findRedundantBrandIndices(brands: BrandRule[]): Set<number> {
  const redundant = new Set<number>();
  const seenKw = new Map<string, number>();

  brands.forEach((b, idx) => {
    const nk = normBrandText(b.k).trim();
    if (!nk) {
      redundant.add(idx);
      return;
    }
    if (seenKw.has(nk)) {
      redundant.add(idx);
      return;
    }
    seenKw.set(nk, idx);
  });

  for (let i = 0; i < brands.length; i++) {
    if (redundant.has(i)) continue;
    const ki = normBrandText(brands[i].k);
    const ni = normBrandText(brands[i].n).trim();
    if (!ki.trim() || !ni) continue;

    for (let j = 0; j < brands.length; j++) {
      if (i === j || redundant.has(j)) continue;
      const kj = normBrandText(brands[j].k);
      const nj = normBrandText(brands[j].n).trim();
      if (!kj.trim() || ni !== nj) continue;
      // If shorter/broader keyword kj already matches keyword ki for the exact same brand name, i is redundant
      if (ki !== kj && ki.includes(kj) && kj.trim().length <= ki.trim().length) {
        redundant.add(i);
        break;
      }
    }
  }

  return redundant;
}

export function dedupeRedundantBrands(brands: BrandRule[]): {
  next: BrandRule[];
  removedCount: number;
} {
  const redundant = findRedundantBrandIndices(brands);
  const next = brands.filter((_, idx) => !redundant.has(idx));
  return { next, removedCount: brands.length - next.length };
}

export function mergeBrandsFromReceipts(
  receipts: ReceiptRecord[],
  currentBrands: BrandRule[],
  dismissedKeys: Set<string>,
): { next: BrandRule[]; addedCount: number } {
  const existingKw = new Set(
    currentBrands.map((b) => normBrandText(b.k).trim()).filter(Boolean),
  );
  const additions: BrandRule[] = [];

  for (const r of receipts) {
    if (r.status === 'reading' || r.status === 'queued') continue;
    for (const it of r.items || []) {
      const candidate = deriveBrandRuleFromItem(it);
      if (!candidate) continue;
      const nk = normBrandText(candidate.k).trim();
      if (!nk || dismissedKeys.has(nk) || existingKw.has(nk)) continue;

      // Skip if an existing rule already matches this item name with the same standard brand name
      const alreadyMatched = guessBrand(it.name, currentBrands.concat(additions));
      if (
        alreadyMatched &&
        normBrandText(alreadyMatched).trim() === normBrandText(candidate.n).trim()
      ) {
        continue;
      }

      existingKw.add(nk);
      additions.push(candidate);
    }
  }

  if (!additions.length) {
    return { next: currentBrands, addedCount: 0 };
  }
  return {
    next: [...currentBrands, ...additions],
    addedCount: additions.length,
  };
}

export function loadMemory(): Record<string, MemoryItem> {
  try {
    const o = JSON.parse(lsGet('rc_memory') || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

export function saveMemory(mem: Record<string, MemoryItem>): void {
  lsSet('rc_memory', JSON.stringify(mem));
}

export const memKey = (n: string): string => 'n:' + normBrandText(n).trim();

export function memFind(
  it: ReceiptItem,
  memory: Record<string, MemoryItem>,
): MemoryItem | null {
  if (!it.name && !it.code) return null;
  if (it.code) {
    for (const k in memory) {
      if (memory[k].code === it.code) return memory[k];
    }
  }
  return it.name ? memory[memKey(it.name)] || null : null;
}

export function applyMem(
  it: ReceiptItem,
  memory: Record<string, MemoryItem>,
): ReceiptItem {
  const m = memFind(it, memory);
  if (!m) return it;
  const next = { ...it };
  if (m.pack && m.pack > 0 && (next.pack == null || next.packAuto)) {
    next.pack = m.pack;
    next.packAuto = true;
  }
  if (m.brand && (!next.brand || next.brandAuto)) {
    next.brand = m.brand;
    next.brandAuto = true;
  }
  if (m.size && (!next.size || next.sizeAuto)) {
    next.size = m.size;
    next.sizeAuto = true;
  }
  if (m.desc && !next.desc) {
    next.desc = m.desc;
  }
  return next;
}

export function memRemember(
  it: ReceiptItem,
  memory: Record<string, MemoryItem>,
): Record<string, MemoryItem> | null {
  if (!it.name) return null;
  const key = memKey(it.name);
  const e: MemoryItem = { ...(memory[key] || { name: it.name }) };
  let changed = !memory[key];
  if (it.code && e.code !== it.code) {
    e.code = it.code;
    changed = true;
  }
  if (it.pack && it.pack > 0 && !it.packAuto && e.pack !== it.pack) {
    e.pack = it.pack;
    changed = true;
  }
  if (it.brand && !it.brandAuto && e.brand !== it.brand) {
    e.brand = it.brand;
    changed = true;
  }
  const sz = (it.size || '').trim();
  if (sz && !it.sizeAuto && e.size !== sz) {
    e.size = sz;
    changed = true;
  }
  if (it.desc && e.desc !== it.desc) {
    e.desc = it.desc;
    changed = true;
  }
  if (!(e.pack || e.brand || e.size || e.desc) || !changed) return null;
  return { ...memory, [key]: e };
}

export interface PackCandidate {
  n: number;
  why: string;
  strong: boolean;
}

export function packCandidates(name: string): PackCandidate[] {
  const s = String(name || '')
    .toUpperCase()
    .replace(/×/g, 'X')
    .replace(/(\d)O(?=\d|G\b|ML\b|KG\b)/g, '$10');
  const out: PackCandidate[] = [];
  const add = (n: number, why: string, strong: boolean) => {
    const r = Math.round(n);
    if (r >= 1 && r <= 1000 && !out.some((o) => o.n === r)) {
      out.push({ n: r, why: String(why).trim(), strong });
    }
  };

  let m: RegExpMatchArray | null;
  if (
    (m = s.match(
      /(?<![A-Z0-9.])\d+(?:\.\d+)?\s*(?:ML|GM|KG|G|L)?(?:\s*[X*]\s*\d+(?:\.\d+)?\s*(?:ML|GM|KG|G|L)?)+/,
    ))
  ) {
    const parts = [...m[0].matchAll(/(\d+(?:\.\d+)?)\s*(ML|GM|KG|G|L)?/g)].map(
      (x) => ({ v: +x[1], dec: x[1].includes('.'), u: x[2] }),
    );
    const idx = (pred: (p: { v: number; dec: boolean; u?: string }) => boolean) =>
      parts.map((p, i) => (pred(p) ? i : -1)).filter((i) => i >= 0);
    let si = -1;
    let g = idx((p) => !!p.u);
    if (g.length === 1) si = g[0];
    else if (!g.length) {
      g = idx((p) => p.dec);
      if (g.length === 1) si = g[0];
      else {
        g = idx((p) => p.v >= 100);
        if (g.length === 1) si = g[0];
      }
    }
    if (si >= 0) {
      const prod = parts.filter((_, i) => i !== si).reduce((a, p) => a * p.v, 1);
      if (prod >= 1 && prod <= 1000 && Number.isFinite(prod)) {
        return [{ n: Math.round(prod), why: m[0].trim(), strong: true }];
      }
    } else if (parts.length >= 3 && !parts.some((p) => p.u || p.dec)) {
      const prod = parts.reduce((a, p) => a * p.v, 1);
      if (prod >= 1 && prod <= 1000) return [{ n: prod, why: m[0].trim(), strong: false }];
    }
  }
  if (
    (m = s.match(
      /\b(?:(?:CTN|CARTON|CASE)\s*(?:OF\s*)?|(?:BOX|PACK|PKT|PKTS)\s*OF\s*)(\d+)\b(?!\s*(?:ML|GM|KG|G|L)\b)/,
    ))
  ) {
    add(+m[1], m[0], true);
  }
  if ((m = s.match(/\b(\d+)\s*(?:DOZEN|DOZ|DZ)\b/))) add(+m[1] * 12, m[0], true);
  else if (/\bDOZEN\b/.test(s)) add(12, 'DOZEN', true);
  if ((m = s.match(/\b(\d+)\s*['’`]?\s*S\b/))) add(+m[1], m[0], true);
  if (
    (m = s.match(
      /\b(\d+)\s*(?:PCS|PC|PKTS?|PACKS?|BTLS?|CANS?|BOTTLES?|SACHETS?|STICKS?|ROLLS?|SLICES?|BARS?|UNITS?|PAX)\b/,
    ))
  ) {
    add(+m[1], m[0], true);
  }
  if ((m = s.match(/\b(\d+)\s*[X*]\s*\d+(?:\.\d+)?\s*(?:ML|GM|KG|G|L)\b/))) {
    add(+m[1], m[0], true);
  }
  if (
    (m = s.match(
      /\b\d+(?:\.\d+)?\s*(?:ML|GM|KG|G|L)\s*[X*]\s*(\d+)\b(?!\s*(?:ML|GM|KG|G|L)\b)(?!\.\d)/,
    ))
  ) {
    add(+m[1], m[0], true);
  }
  if (!out.length && (m = s.match(/\b(\d+)\s*[X*]\s*(\d+)\b(?!\s*(?:ML|GM|KG|G|L)\b)/))) {
    const a = +m[1];
    const b = +m[2];
    if (b === 1) add(a, m[0], false);
    else if (a === 1) add(b, m[0], false);
    else {
      add(a * b, m[0], false);
      add(a, m[0], false);
      add(b, m[0], false);
    }
  }
  return out;
}

export function guessPack(name: string): number | null {
  const c = packCandidates(name);
  return c.length ? c[0].n : null;
}

export const toNum = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

export const toStr = (v: unknown): string => (v == null ? '' : String(v).trim());

export function guessSizeWeight(name: string, desc = ''): string {
  const parsed = extractSizeWeight(name, desc);
  return parsed.sizeKey !== 'STANDARD' ? parsed.sizeLabel : '';
}

export const newReceiptItem = (): ReceiptItem => ({
  code: '',
  name: '',
  qty: null,
  unit: null,
  amount: null,
  pack: null,
  packAuto: false,
  uom: 'pcs',
  size: '',
  sizeAuto: false,
  desc: '',
  brand: '',
  brandAuto: false,
});

export function blankReceipt(id: number, name: string): ReceiptRecord {
  return {
    id,
    name,
    sig: '',
    status: 'done',
    error: '',
    thumb: '',
    full: '',
    blobs: [],
    d: {
      docType: 'invoice',
      supplier: '',
      regNo: '',
      branch: '',
      receiptNo: '',
      date: '',
      time: '',
      payment: '',
      totalQty: null,
      subtotal: null,
      discount: null,
      tax: null,
      rounding: null,
      total: null,
      cash: null,
      change: null,
      notes: '',
    },
    items: [newReceiptItem()],
  };
}

export function normalizeAiReceipt(
  raw: any,
  brands: BrandRule[],
  memory: Record<string, MemoryItem>,
  products: CatalogProduct[] = [],
): { d: ReceiptHeader; items: ReceiptItem[] } {
  const rawDate = toStr(raw.date);
  const rawDocType = toStr(raw.doc_type).toLowerCase();
  const d: ReceiptHeader = {
    docType: rawDocType === 'credit_note' ? 'credit_note' : 'invoice',
    supplier: toStr(raw.supplier),
    regNo: toStr(raw.reg_no),
    branch: toStr(raw.branch),
    receiptNo: toStr(raw.receipt_no),
    date: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '',
    time: toStr(raw.time),
    payment: toStr(raw.payment_method),
    totalQty: toNum(raw.total_qty),
    subtotal: toNum(raw.subtotal),
    discount: toNum(raw.discount),
    tax: toNum(raw.tax),
    rounding: toNum(raw.rounding),
    total: toNum(raw.total),
    cash: toNum(raw.cash_paid),
    change: toNum(raw.change),
    notes: toStr(raw.notes),
  };
  const items: ReceiptItem[] = (Array.isArray(raw.items) ? raw.items : []).map((i: any) => {
    const nm = toStr(i.name);
    const cd = toStr(i.code);
    const uom = normalizeUom(i.uom);
    const pk = guessPack(nm) ?? (uom === 'kg' || uom === 'g' || uom === 'L' ? 1 : null);
    const br = guessBrand(nm, brands) || toStr(i.brand);
    const rawSize = toStr(i.size);
    const parsedAiSize = rawSize ? extractSizeWeight(rawSize) : null;
    const sz =
      rawSize && parsedAiSize
        ? parsedAiSize.sizeKey !== 'STANDARD'
          ? parsedAiSize.sizeLabel
          : rawSize
        : guessSizeWeight(nm);
    const base: ReceiptItem = {
      code: cd,
      name: nm,
      qty: toNum(i.qty),
      unit: toNum(i.unit_price),
      amount: toNum(i.amount),
      pack: pk,
      packAuto: pk != null,
      uom,
      size: sz,
      sizeAuto: Boolean(sz),
      desc: '',
      brand: br,
      brandAuto: !!br,
    };
    const afterMem = applyMem(base, memory);
    const matchedCat = products.length
      ? matchCatalogProductForReceiptItem(afterMem, products)
      : null;
    if (!matchedCat) return afterMem;

    return {
      ...afterMem,
      catalogProductId: matchedCat.id,
      code: afterMem.code || matchedCat.barcode || '',
      uom: i.uom ? normalizeUom(i.uom) : matchedCat.uom || 'pcs',
      brand: afterMem.brand || matchedCat.brand || '',
      brandAuto: !afterMem.brand && Boolean(matchedCat.brand),
      size:
        afterMem.size ||
        (matchedCat.sizeLabel && matchedCat.sizeLabel !== 'Standard'
          ? matchedCat.sizeLabel
          : ''),
      sizeAuto:
        !afterMem.size &&
        Boolean(matchedCat.sizeLabel && matchedCat.sizeLabel !== 'Standard'),
      pack:
        afterMem.pack == null && matchedCat.defaultPack != null
          ? matchedCat.defaultPack
          : afterMem.pack,
      packAuto:
        afterMem.pack == null && matchedCat.defaultPack != null
          ? true
          : afterMem.packAuto,
    };
  });
  return { d, items };
}

export const hasItem = (i: ReceiptItem): boolean =>
  !!(i.name || i.qty != null || i.unit != null || i.amount != null);

export const packOK = (i: ReceiptItem): boolean => i.pack != null && i.pack > 0;

export const missingPacks = (r: ReceiptRecord): number[] =>
  r.items
    .map((i, ix) => (hasItem(i) && !packOK(i) ? ix : -1))
    .filter((x) => x >= 0);

export const totalUnits = (i: ReceiptItem): number | null =>
  i.qty != null && packOK(i) && i.pack != null
    ? Math.round(i.qty * i.pack * 1000) / 1000
    : null;

export const costPerUnit = (i: ReceiptItem): number | null => {
  const u = totalUnits(i);
  if (!u || u <= 0) return null;
  const a =
    i.amount != null
      ? i.amount
      : i.unit != null && i.qty != null
        ? i.qty * i.unit
        : null;
  return a == null ? null : Math.round((a / u) * 10000) / 10000;
};

export const fmtUnits = (u: number | null): string =>
  u == null ? '' : u.toLocaleString('en-MY', { maximumFractionDigits: 3 });

export const fmtCost = (c: number | null): string =>
  c == null
    ? ''
    : c.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export const breakdownTargetUnits = (i: ReceiptItem): number => {
  const tu = totalUnits(i);
  if (tu != null && tu > 0) return tu;
  return i.qty != null && i.qty > 0 ? Math.round(i.qty * 1000) / 1000 : 0;
};

export const hasBreakdown = (i: ReceiptItem): boolean =>
  Array.isArray(i.breakdown) &&
  i.breakdown.some((b) => b.name.trim() !== '' && Number(b.units) > 0);

export const breakdownAllocatedUnits = (
  rows?: ReceiptItemBreakdown[],
): number => {
  if (!Array.isArray(rows)) return 0;
  return round2(
    rows.reduce((sum, b) => sum + (Number.isFinite(b.units) && b.units > 0 ? b.units : 0), 0),
  );
};

export function formatBreakdownProductName(b: ReceiptItemBreakdown): string {
  const name = String(b.name || '').trim();
  const variant = String(b.variant || '').trim();
  if (!variant) return name;
  if (name.toLowerCase().includes(variant.toLowerCase())) return name;
  return `${name} - ${variant}`;
}

export function formatBreakdownSummary(i: ReceiptItem): string {
  if (!hasBreakdown(i)) return '';
  return (i.breakdown || [])
    .filter((b) => b.name.trim() && b.units > 0)
    .map((b) => {
      const label = formatBreakdownProductName(b);
      const sz = b.size?.trim() ? ` (${b.size.trim()})` : '';
      return `${label}${sz} ×${b.units}`;
    })
    .join('; ');
}

function splitUnitsEvenly(total: number, count: number): number[] {
  if (count <= 0) return [];
  if (total <= 0) return Array(count).fill(0);
  if (Number.isInteger(total)) {
    const base = Math.floor(total / count);
    const rem = total - base * count;
    return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
  }
  const each = round2(total / count);
  const arr = Array(count).fill(each);
  const diff = round2(total - arr.reduce((a, b) => a + b, 0));
  arr[0] = round2(arr[0] + diff);
  return arr;
}

export function suggestBreakdownRows(
  itemName: string,
  targetUnits: number,
  defaultSize: string,
): ReceiptItemBreakdown[] {
  const cleanPart = (raw: string) =>
    raw
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:[X*]\s*\d+(?:\.\d+)?)+\s*(?:ML|L|KG|GM|G|OZ)?\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:ML|L|KG|GM|G|OZ)\b/gi, ' ')
      .replace(/\b\d+\s*['’`]?\s*S\b/gi, ' ')
      .replace(/\b(?:CTN|CARTON|CASE|PEK|PACK|PKT|PKTS|ASSORTED|ASSOTRED|MIX|VARIOUS|NO RETURN)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/\b([a-z0-9])/g, (c) => c.toUpperCase());

  if (itemName.includes('/')) {
    const rawParts = itemName
      .split('/')
      .map((p) => cleanPart(p))
      .filter(Boolean);
    if (rawParts.length >= 2) {
      const counts = splitUnitsEvenly(targetUnits, rawParts.length);
      return rawParts.map((part, idx) => ({
        name: part,
        variant: '',
        size: defaultSize,
        units: counts[idx] ?? 0,
      }));
    }
  }

  const baseName = cleanPart(itemName) || itemName.trim();
  const rowCount = targetUnits >= 2 ? 2 : 1;
  const counts = splitUnitsEvenly(targetUnits, rowCount);
  return counts.map((u) => ({
    name: baseName,
    variant: '',
    size: defaultSize,
    units: u,
  }));
}

export const isReceiptEmpty = (r: ReceiptRecord): boolean =>
  !r.d.supplier &&
  !r.d.receiptNo &&
  r.d.total == null &&
  !r.items.some((i) => i.name || i.amount != null);

const dkey = (s: string): string =>
  String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');

export function dupKey(r: ReceiptRecord): string {
  const d = r.d;
  if (d.total == null) return '';
  if (d.receiptNo) return `N|${dkey(d.receiptNo)}|${d.total}|${d.date || ''}`;
  if (d.supplier && d.date && d.time) {
    return `T|${dkey(d.supplier)}|${d.date}|${d.time}|${d.total}`;
  }
  return '';
}

export function dupsOf(r: ReceiptRecord, all: ReceiptRecord[]): ReceiptRecord[] {
  const k = dupKey(r);
  if (!k) return [];
  return all.filter(
    (x) =>
      x.id !== r.id &&
      x.status !== 'reading' &&
      x.status !== 'queued' &&
      dupKey(x) === k,
  );
}

export function runReceiptChecks(
  r: ReceiptRecord,
  all: ReceiptRecord[],
): { list: { ok: boolean; text: string }[]; badLines: Set<number>; ok: boolean } {
  const d = r.d;
  const items = r.items.filter(hasItem);
  const out: { ok: boolean; text: string }[] = [];
  const badLines = new Set<number>();
  const isCreditNote = d.docType === 'credit_note';
  const sumAmt = round2(items.reduce((a, i) => a + Math.abs(i.amount || 0), 0));
  const rawSignedSumAmt = round2(items.reduce((a, i) => a + (i.amount || 0), 0));
  const allAmt = items.length > 0 && items.every((i) => i.amount != null);

  if (!items.length) {
    out.push({ ok: false, text: 'No item lines were found' });
  } else if (d.subtotal != null) {
    const cmpSub = isCreditNote ? Math.abs(d.subtotal) : d.subtotal;
    const cmpItems = isCreditNote ? sumAmt : rawSignedSumAmt;
    out.push({
      ok: allAmt && near(cmpItems, cmpSub),
      text: `Item amounts add up to ${fmtMoney(cmpItems)}; subtotal on ${isCreditNote ? 'credit note' : 'receipt'} is ${fmtMoney(cmpSub)}`,
    });
  } else {
    out.push({
      ok: false,
      text: `Subtotal is missing, so item amounts (${fmtMoney(isCreditNote ? sumAmt : rawSignedSumAmt)}) cannot be compared`,
    });
  }

  r.items.forEach((i, ix) => {
    if (
      i.qty != null &&
      i.unit != null &&
      i.amount != null &&
      !near(round2(Math.abs(i.qty * i.unit)), Math.abs(i.amount))
    ) {
      badLines.add(ix);
    }
  });
  out.push({
    ok: !badLines.size,
    text: badLines.size
      ? 'Qty × price does not equal amount on line ' +
        [...badLines].map((x) => x + 1).join(', ')
      : 'Every line: qty × price = amount',
  });

  if (d.total != null) {
    const cmpTot = isCreditNote ? Math.abs(d.total) : d.total;
    const base = d.subtotal != null ? (isCreditNote ? Math.abs(d.subtotal) : d.subtotal) : isCreditNote ? sumAmt : rawSignedSumAmt;
    const exp = round2(
      base - Math.abs(d.discount || 0) + Math.abs(d.tax || 0) + (d.rounding || 0),
    );
    out.push({
      ok: near(exp, cmpTot),
      text: `Subtotal − discount + tax + rounding = ${fmtMoney(
        exp,
      )}; total on document is ${fmtMoney(cmpTot)}`,
    });
  } else {
    out.push({ ok: false, text: 'Total is missing' });
  }

  if (d.cash != null && d.total != null && d.change != null) {
    const c = round2(d.cash - d.total);
    out.push({
      ok: near(c, d.change),
      text: `Cash paid − total = ${fmtMoney(c)}; change on receipt is ${fmtMoney(d.change)}`,
    });
  }

  if (d.totalQty != null && items.length && items.every((i) => i.qty != null)) {
    const q = round2(items.reduce((a, i) => a + Math.abs(i.qty || 0), 0));
    out.push({
      ok: near(q, Math.abs(d.totalQty)),
      text: `Item quantities add up to ${q}; receipt says ${d.totalQty}`,
    });
  }

  const miss = [!d.date && 'date', !d.supplier && 'supplier', !d.receiptNo && 'receipt number'].filter(
    Boolean,
  ) as string[];
  if (miss.length) out.push({ ok: false, text: 'Missing: ' + miss.join(', ') });

  const dups = dupsOf(r, all);
  if (dups.length) {
    out.push({
      ok: false,
      text: `Possible duplicate of ${dups
        .map((x) => x.name)
        .join(', ')} (same document number and total). Remove one copy if it is the same document.`,
    });
  }

  return { list: out, badLines, ok: out.every((x) => x.ok) };
}

// Image / PDF helpers
export const readAsDataURL = (f: Blob): Promise<string> =>
  new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(f);
  });

export const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('image'));
    i.src = src;
  });

export function scaledCanvas(
  src: HTMLImageElement | HTMLCanvasElement,
  max: number,
): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * k));
  c.height = Math.max(1, Math.round(src.height * k));
  const ctx = c.getContext('2d');
  if (ctx) ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export async function prepareCanvas(
  c: HTMLImageElement | HTMLCanvasElement,
): Promise<{ blob: Blob; thumb: string; full: string }> {
  const send = scaledCanvas(c, 1800);
  const blob = await new Promise<Blob>((res, rej) =>
    send.toBlob((b) => (b ? res(b) : rej(new Error('blob'))), 'image/jpeg', 0.88),
  );
  return {
    blob,
    thumb: scaledCanvas(c, 520).toDataURL('image/jpeg', 0.75),
    full: scaledCanvas(c, 1400).toDataURL('image/jpeg', 0.8),
  };
}

export async function prepareImageFile(file: File) {
  return prepareCanvas(await loadImage(await readAsDataURL(file)));
}

export async function preparePdfFile(file: File) {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
    .promise;
  const out: { blob: Blob; thumb: string; full: string }[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 2 });
    const c = document.createElement('canvas');
    c.width = vp.width;
    c.height = vp.height;
    const ctx = c.getContext('2d');
    if (ctx) await page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
    out.push(await prepareCanvas(c));
  }
  return out;
}

export async function stitchDisplayUrls(
  urls: string[],
): Promise<{ thumb: string; full: string }> {
  const imgs = await Promise.all(urls.map(loadImage));
  const w = Math.max(...imgs.map((i) => i.width));
  const parts = imgs.map((i) => ({ i, h: Math.round((i.height * w) / i.width) }));
  const h = parts.reduce((a, p) => a + p.h + 8, -8);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = Math.max(1, h);
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
    let y = 0;
    parts.forEach((p) => {
      g.drawImage(p.i, 0, y, w, p.h);
      y += p.h + 8;
    });
  }
  return {
    thumb: scaledCanvas(c, 520).toDataURL('image/jpeg', 0.75),
    full: scaledCanvas(c, 2400).toDataURL('image/jpeg', 0.8),
  };
}

// IndexedDB session persistence
export async function loadSavedReceipts(): Promise<ReceiptRecord[]> {
  const rows = await idbGetAll<any>(RECEIPTS_DB, RECEIPTS_STORE);
  rows.sort((a, b) => a.id - b.id);
  return rows.map((x) => {
    const live = x.status === 'reading' || x.status === 'queued';
    return {
      id: x.id,
      name: x.name || 'Receipt',
      sig: x.sig || '',
      status: live ? 'error' : x.status || 'done',
      error: live ? 'Reading was interrupted. Press Read to try again.' : x.error || '',
      thumb: x.thumb || '',
      full: x.full || '',
      blobs: x.blobs || (x.blob ? [x.blob] : []),
      d: x.d,
      items: x.items && x.items.length ? x.items : [newReceiptItem()],
    } as ReceiptRecord;
  });
}

export async function persistReceipts(list: ReceiptRecord[]): Promise<void> {
  const packed = list.map((r) => {
    const live = r.status === 'reading' || r.status === 'queued';
    return {
      id: r.id,
      name: r.name,
      sig: r.sig || '',
      status: live ? 'error' : r.status,
      error: live ? 'Reading was interrupted. Press Read to try again.' : r.error,
      thumb: r.thumb,
      full: r.full,
      blobs: r.blobs,
      d: r.d,
      items: r.items,
    };
  });
  await idbReplaceAll(RECEIPTS_DB, RECEIPTS_STORE, packed);
}

// Excel / CSV export
const toDateCell = (s: string): Date | '' => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : '';
};

const sumCol = (rows: SheetCell[][], col: number): number =>
  round2(
    rows.reduce((a, r) => a + (typeof r[col] === 'number' ? (r[col] as number) : 0), 0),
  );

export function sortedUsableReceipts(all: ReceiptRecord[]): ReceiptRecord[] {
  return all
    .filter(
      (r) => r.status !== 'reading' && r.status !== 'queued' && !isReceiptEmpty(r),
    )
    .slice()
    .sort(
      (a, b) =>
        (a.d.date || '9').localeCompare(b.d.date || '9') ||
        (a.d.time || '').localeCompare(b.d.time || ''),
    );
}

export async function exportReceiptsFile(
  list: ReceiptRecord[],
  allReceipts: ReceiptRecord[],
  kind: 'xlsx' | 'csv',
  companyName: string,
  reportTitle: string,
  products: CatalogProduct[] = [],
): Promise<string> {
  const ds = list.map((r) => r.d.date).filter(Boolean).sort();
  let stamp = 'receipts';
  if (ds.length) {
    const d = toDateCell(ds[ds.length - 1]);
    if (d instanceof Date) {
      const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
        d.getUTCMonth()
      ];
      stamp = `${m}-${d.getUTCFullYear()}`;
    }
  }

  const prodById = new Map(products.map((p) => [p.id, p]));

  const headItems: SheetCell[] = [
    'No',
    'Date',
    'Doc Type',
    'Supplier',
    'Receipt / Invoice No',
    'Barcode / Code',
    'Item',
    'Size / Weight',
    'Brand',
    'Description',
    'Qty',
    'UOM',
    'Price per Pack (RM)',
    'Units per Pack',
    'Total Units',
    'Cost per Unit (RM)',
    'Amount (RM)',
    'Line Check',
    'Source File',
    'Breakdown',
    'Catalog Product',
  ];
  const src: { r: ReceiptRecord; i: ReceiptItem }[] = [];
  list.forEach((r) =>
    r.items.filter(hasItem).forEach((i) => src.push({ r, i })),
  );
  const itemRows: SheetCell[][] = src.map(({ r, i }, ix) => {
    const x = ix + 2;
    const isCredit = r.d?.docType === 'credit_note';
    const sign = isCredit ? -1 : 1;
    const cost = costPerUnit(i);
    const tuRaw = totalUnits(i);
    const tu = tuRaw == null ? null : round2(tuRaw * sign);
    const signedAmt = i.amount == null ? null : round2(Math.abs(i.amount) * sign);
    const signedQty = i.qty == null ? null : round2(Math.abs(i.qty) * sign);
    const resolvedSize = i.size !== undefined ? i.size : guessSizeWeight(i.name, i.desc);
    const catProd = i.catalogProductId ? prodById.get(i.catalogProductId) : undefined;
    return [
      ix + 1,
      toDateCell(r.d.date),
      isCredit ? 'Credit Note' : 'Invoice',
      r.d.supplier,
      r.d.receiptNo,
      i.code,
      i.name,
      resolvedSize || '',
      i.brand || '',
      i.desc || '',
      signedQty == null ? '' : signedQty,
      i.uom || 'pcs',
      i.unit == null ? '' : i.unit,
      packOK(i) && i.pack != null ? i.pack : '',
      {
        f: `IF(AND(ISNUMBER(K${x}),ISNUMBER(N${x}),N${x}>0),K${x}*N${x},"")`,
        v: tu == null ? '' : tu,
      },
      {
        f: `IF(AND(ISNUMBER(Q${x}),ISNUMBER(O${x})),IF(O${x}<>0,ROUND(ABS(Q${x})/ABS(O${x}),4),""),"")`,
        v: cost == null ? '' : cost,
      },
      signedAmt == null ? '' : signedAmt,
      i.qty != null && i.unit != null && i.amount != null
        ? near(round2(Math.abs(i.qty * i.unit)), Math.abs(i.amount))
          ? 'OK'
          : 'Qty × price ≠ amount'
        : 'Incomplete',
      r.name,
      formatBreakdownSummary(i),
      catProd ? formatCatalogProductLabel(catProd) : '',
    ];
  });
  const nItems = itemRows.length + 1;
  const totalItems: SheetCell[] = [
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'Total',
    { f: `SUM(K2:K${nItems})`, v: sumCol(itemRows, 10) },
    '',
    '',
    '',
    { f: `SUM(O2:O${nItems})`, v: sumCol(itemRows, 14) },
    '',
    { f: `SUM(Q2:Q${nItems})`, v: sumCol(itemRows, 16) },
  ];

  if (kind === 'csv') {
    const fn = `Supplier-Receipt-Items_${stamp}.csv`;
    triggerDownload(fn, buildCsv([headItems, ...itemRows, totalItems]));
    return fn;
  }

  const headReceipts: SheetCell[] = [
    'No',
    'Date',
    'Time',
    'Doc Type',
    'Supplier',
    'Company Reg No',
    'Branch / Address',
    'Receipt / Invoice No',
    'Payment',
    'Total Qty',
    'Subtotal (RM)',
    'Discount (RM)',
    'Tax (RM)',
    'Rounding (RM)',
    'Total (RM)',
    'Cash Paid (RM)',
    'Change (RM)',
    'Check',
    'Notes',
    'Source File',
  ];
  const rRows: SheetCell[][] = list.map((r, i) => {
    const d = r.d;
    const isCredit = d?.docType === 'credit_note';
    const sign = isCredit ? -1 : 1;
    const c = runReceiptChecks(r, allReceipts);
    return [
      i + 1,
      toDateCell(d.date),
      d.time,
      isCredit ? 'Credit Note' : 'Invoice',
      d.supplier,
      d.regNo,
      d.branch,
      d.receiptNo,
      d.payment,
      d.totalQty == null ? '' : d.totalQty,
      d.subtotal == null ? '' : round2(Math.abs(d.subtotal) * sign),
      d.discount == null ? '' : d.discount,
      d.tax == null ? '' : d.tax,
      d.rounding == null ? '' : d.rounding,
      d.total == null ? '' : round2(Math.abs(d.total) * sign),
      d.cash == null ? '' : d.cash,
      d.change == null ? '' : d.change,
      c.ok
        ? 'OK'
        : 'Review: ' +
          c.list
            .filter((x) => !x.ok)
            .map((x) => x.text)
            .join('; '),
      d.notes,
      r.name,
    ];
  });
  const nRec = rRows.length + 1;
  const totalRec: SheetCell[] = [
    '',
    '',
    '',
    '',
    'Total',
    '',
    '',
    '',
    '',
    { f: `SUM(J2:J${nRec})`, v: sumCol(rRows, 9) },
    { f: `SUM(K2:K${nRec})`, v: sumCol(rRows, 10) },
    '',
    '',
    '',
    { f: `SUM(O2:O${nRec})`, v: sumCol(rRows, 14) },
  ];

  const sumRows: SheetCell[][] = [
    [companyName || 'Company name', ''],
    [reportTitle || '', ''],
    ['Report generated', longDateTime(new Date())],
    ['Documents', list.length],
    [
      'Documents that passed all checks',
      list.filter((r) => runReceiptChecks(r, allReceipts).ok).length,
    ],
    [
      'Documents marked for review',
      list.filter((r) => !runReceiptChecks(r, allReceipts).ok).length,
    ],
    ['Note', 'Read from supplier invoice/credit note pictures, then checked and verified by user.'],
    ['Checked by', ''],
    ['', ''],
    ['Supplier', 'Documents', 'Net Total (RM)'],
  ];
  const by = new Map<string, { n: number; t: number }>();
  list.forEach((r) => {
    const k = r.d.supplier || '(no supplier)';
    const sign = r.d?.docType === 'credit_note' ? -1 : 1;
    const o = by.get(k) || { n: 0, t: 0 };
    o.n++;
    o.t += r.d.total != null ? Math.abs(r.d.total) * sign : 0;
    by.set(k, o);
  });
  const start = sumRows.length + 1;
  let sn = 0;
  let st = 0;
  [...by.entries()].forEach(([k, o]) => {
    sumRows.push([k, o.n, round2(o.t)]);
    sn += o.n;
    st += o.t;
  });
  sumRows.push([
    'Total',
    { f: `SUM(B${start}:B${sumRows.length})`, v: sn },
    { f: `SUM(C${start}:C${sumRows.length})`, v: round2(st) },
  ]);

  const breakdownRows: SheetCell[][] = [];
  src.forEach(({ r, i }) => {
    if (!hasBreakdown(i)) return;
    const sign = r.d?.docType === 'credit_note' ? -1 : 1;
    const targetU = breakdownTargetUnits(i);
    const lineAmt =
      i.amount != null
        ? Math.abs(i.amount)
        : i.unit != null && i.qty != null
          ? round2(Math.abs(i.qty * i.unit))
          : null;
    const cpu = costPerUnit(i);
    (i.breakdown || [])
      .filter((b) => b.name.trim() && b.units > 0)
      .forEach((b) => {
        const amtShare =
          lineAmt != null && targetU > 0
            ? round2(((lineAmt * b.units) / targetU) * sign)
            : cpu != null
              ? round2(cpu * b.units * sign)
              : '';
        breakdownRows.push([
          toDateCell(r.d.date),
          r.d.supplier,
          r.d.receiptNo,
          i.name,
          b.name.trim(),
          (b.variant || '').trim(),
          (b.size || '').trim(),
          round2(b.units * sign),
          cpu ?? '',
          amtShare,
        ]);
      });
  });

  const specs: ExcelSheetSpec[] = [
    {
      name: 'Receipts',
      rows: [headReceipts, ...rRows, totalRec],
      widths: [5, 12, 8, 13, 26, 20, 34, 22, 10, 9, 13, 13, 10, 13, 13, 14, 12, 40, 24, 30],
      fmts: {
        1: 'dd/mm/yyyy',
        10: '#,##0.00',
        11: '#,##0.00',
        12: '#,##0.00',
        13: '#,##0.00',
        14: '#,##0.00',
        15: '#,##0.00',
        16: '#,##0.00',
      },
      freeze: 1,
      filter: nRec,
      totalRow: true,
    },
    {
      name: 'Items',
      rows: [headItems, ...itemRows, totalItems],
      widths: [5, 12, 13, 26, 22, 18, 40, 14, 18, 38, 11, 8, 17, 13, 12, 17, 13, 20, 30, 40, 30],
      fmts: {
        1: 'dd/mm/yyyy',
        10: '#,##0.00',
        12: '#,##0.00',
        14: '#,##0.###',
        15: '#,##0.00##',
        16: '#,##0.00',
      },
      wrap: [6, 9, 19],
      freeze: 1,
      filter: nItems,
      totalRow: true,
    },
    ...(breakdownRows.length > 0
      ? [
          {
            name: 'Item Breakdown',
            rows: [
              [
                'Date',
                'Supplier',
                'Receipt No',
                'Receipt Item',
                'Product Name',
                'Color / Flavour',
                'Size / Weight',
                'Units',
                'Unit Cost (RM)',
                'Amount (RM)',
              ] as SheetCell[],
              ...breakdownRows,
            ],
            widths: [12, 24, 18, 34, 28, 18, 14, 10, 15, 14],
            fmts: { 0: 'dd/mm/yyyy', 8: '#,##0.00##', 9: '#,##0.00' },
            freeze: 1,
          } as ExcelSheetSpec,
        ]
      : []),
    {
      name: 'Summary',
      rows: sumRows,
      widths: [40, 40, 16],
      fmts: { 2: '#,##0.00' },
      fmtFrom: 10,
      merges: [
        [0, 0, 0, 1],
        [1, 0, 1, 1],
      ],
      title: [0],
      head: [9],
      boldCol0: true,
      totalRow: true,
    },
  ];

  const fn = `Supplier-Receipts_${stamp}.xlsx`;
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}
