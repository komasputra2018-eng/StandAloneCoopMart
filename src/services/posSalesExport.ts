import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { PosImportBatch, VendingSaleRow } from '../types/app';
import { buildXlsx, fmtMoney, round2, triggerDownload, type ExcelSheetSpec, type SheetCell } from './storage';
import { isFailedSale, isReturnSale } from './vendingLogic';

const DEFAULT_LOGO_PATH = '/assets/aistudio/KomasPutra-300_db39d4ae.png';

export interface ResolvedSaleTime {
  time: string;
  hasExactTime: boolean;
  source: 'recorded' | 'ref' | 'hour' | 'none';
}

export function isOwnPosSaleRow(row: VendingSaleRow): boolean {
  if (row.sourceType === 'pos_counter') return true;
  if (row.sourceType === 'imported') return false;
  const ref = String(row.importBatchId || '');
  return ref.startsWith('POS-') || ref.startsWith('RET-') || ref.startsWith('MAN-');
}

export function resolveSaleRowTime(row: VendingSaleRow): ResolvedSaleTime {
  const rawTime = String(row.timeStr || '').trim();
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(rawTime)) {
    const parts = rawTime.split(':');
    const hh = parts[0].padStart(2, '0');
    const mm = parts[1].padStart(2, '0');
    const ss = (parts[2] || '00').padStart(2, '0');
    return { time: `${hh}:${mm}:${ss}`, hasExactTime: true, source: 'recorded' };
  }

  const ref = String(row.importBatchId || '').trim();
  const posMatch = ref.match(/^(?:POS|MAN)-\d{8}-(\d{2})(\d{2})(\d{2})/);
  if (posMatch) {
    return {
      time: `${posMatch[1]}:${posMatch[2]}:${posMatch[3]}`,
      hasExactTime: true,
      source: 'ref',
    };
  }
  const retMatch = ref.match(/^RET-.*-(\d{2})(\d{2})(\d{2})$/);
  if (retMatch) {
    return {
      time: `${retMatch[1]}:${retMatch[2]}:${retMatch[3]}`,
      hasExactTime: true,
      source: 'ref',
    };
  }

  if (isOwnPosSaleRow(row) && Number.isFinite(row.hour) && row.hour >= 0 && row.hour <= 23) {
    return {
      time: `${String(Math.trunc(row.hour)).padStart(2, '0')}:00:00`,
      hasExactTime: false,
      source: 'hour',
    };
  }

  return {
    time: 'No time',
    hasExactTime: false,
    source: 'none',
  };
}

export function resolveSaleSortTimestamp(row: VendingSaleRow): string {
  const t = resolveSaleRowTime(row);
  return `${row.dateIso || '0000-00-00'} ${t.source === 'none' ? '00:00:00' : t.time}`;
}

export function resolveSaleBatchLabel(
  row: VendingSaleRow,
  batchById: Map<string, PosImportBatch>,
): string {
  if (isOwnPosSaleRow(row)) {
    return row.importBatchId || 'POS-MANUAL';
  }
  if (row.importBatchId) {
    const batch = batchById.get(row.importBatchId);
    if (batch) return batch.fileName;
    return row.importBatchId;
  }
  return 'External POS';
}

export async function exportPosSalesExcel(params: {
  rows: VendingSaleRow[];
  batchById: Map<string, PosImportBatch>;
  currency: string;
  filterSummary: string;
  fileStamp: string;
}): Promise<string> {
  const { rows, batchById, currency, filterSummary, fileStamp } = params;

  const head: SheetCell[] = [
    'Date',
    'Time',
    'Source',
    'Ref / Import Batch',
    'Counter',
    'Barcode',
    'SKU',
    'Product',
    'Category',
    'Qty',
    `Unit Price (${currency})`,
    `Discount (${currency})`,
    `Net Sales (${currency})`,
    `Cost (${currency})`,
    `Profit (${currency})`,
    'Payment',
    'Status',
    'Notes',
  ];

  const ledgerRows: SheetCell[][] = rows.map((r) => {
    const t = resolveSaleRowTime(r);
    const own = isOwnPosSaleRow(r);
    const voided = isFailedSale(r) && !r.refunded;
    const net = voided ? 0 : round2(r.sales || 0);
    const cost = voided ? 0 : round2(r.machineCost || 0);
    const profit = round2(net - cost);
    return [
      r.dateIso || '',
      t.source === 'none' ? 'No time (External)' : t.time,
      own ? 'Own POS' : 'Imported POS',
      resolveSaleBatchLabel(r, batchById),
      r.machine || '',
      r.barcode || '',
      r.skuCode || '',
      r.productClean || r.productRaw || '',
      r.posCategory || '',
      round2(r.qty || 0),
      round2(r.price || 0),
      round2(r.discount || 0),
      net,
      cost,
      profit,
      r.payment || '',
      r.isVoid ? 'Void' : isReturnSale(r) ? 'Return' : r.status || 'Completed',
      r.notes || '',
    ];
  });

  // Summary & daily breakdown sheet
  let validCount = 0;
  let voidCount = 0;
  let returnCount = 0;
  let netUnits = 0;
  let netSales = 0;
  let totalCost = 0;
  let totalDiscount = 0;
  const payMap = new Map<string, { rows: number; total: number }>();
  const dayMap = new Map<
    string,
    { rows: number; units: number; sales: number; cash: number; qr: number; card: number; other: number }
  >();

  rows.forEach((r) => {
    const voided = isFailedSale(r) && !r.refunded;
    if (voided) {
      voidCount++;
      return;
    }
    if (isReturnSale(r)) returnCount++;
    else validCount++;

    const qty = round2(r.qty || 0);
    const s = round2(r.sales || 0);
    const c = round2(r.machineCost || 0);
    const d = round2(r.discount || 0);
    netUnits = round2(netUnits + qty);
    netSales = round2(netSales + s);
    totalCost = round2(totalCost + c);
    totalDiscount = round2(totalDiscount + d);

    const payKey = (r.payment || 'Other').trim() || 'Other';
    const pm = payMap.get(payKey) || { rows: 0, total: 0 };
    pm.rows += 1;
    pm.total = round2(pm.total + s);
    payMap.set(payKey, pm);

    const dayKey = r.dateIso || 'Unknown';
    const dm = dayMap.get(dayKey) || {
      rows: 0,
      units: 0,
      sales: 0,
      cash: 0,
      qr: 0,
      card: 0,
      other: 0,
    };
    dm.rows += 1;
    dm.units = round2(dm.units + qty);
    dm.sales = round2(dm.sales + s);
    const lowPay = payKey.toLowerCase();
    if (lowPay.includes('cash') && !lowPay.includes('cashless')) dm.cash = round2(dm.cash + s);
    else if (lowPay.includes('qr') || lowPay.includes('duit') || lowPay.includes('ewallet') || lowPay.includes('tng'))
      dm.qr = round2(dm.qr + s);
    else if (lowPay.includes('card') || lowPay.includes('debit') || lowPay.includes('visa') || lowPay.includes('master'))
      dm.card = round2(dm.card + s);
    else dm.other = round2(dm.other + s);
    dayMap.set(dayKey, dm);
  });

  const summaryRows: SheetCell[][] = [
    ['POS Sales Ledger Summary', '', '', '', '', '', '', ''],
    ['Filter Scope', filterSummary, '', '', '', '', '', ''],
    ['Generated At', new Date().toISOString().slice(0, 19).replace('T', ' '), '', '', '', '', '', ''],
    ['Total Rows Exported', rows.length, 'Completed Rows', validCount, 'Return Rows', returnCount, 'Void Rows', voidCount],
    ['Net Units', netUnits, `Net Sales (${currency})`, netSales, `Discounts (${currency})`, totalDiscount, `Est. Profit (${currency})`, round2(netSales - totalCost)],
    ['', '', '', '', '', '', '', ''],
    ['Payment Method', 'Row Count', `Net Total (${currency})`, '', '', '', '', ''],
    ...[...payMap.entries()].sort((a, b) => b[1].total - a[1].total).map(([m, v]) => [m, v.rows, v.total, '', '', '', '', '']),
    ['', '', '', '', '', '', '', ''],
    ['Date', 'Active Rows', 'Net Units', `Net Sales (${currency})`, `Cash (${currency})`, `DuitNow QR (${currency})`, `Card (${currency})`, `Other (${currency})`],
    ...[...dayMap.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([dt, d]) => [dt, d.rows, d.units, d.sales, d.cash, d.qr, d.card, d.other]),
  ];

  const specs: ExcelSheetSpec[] = [
    {
      name: 'POS Sales Ledger',
      rows: [head, ...ledgerRows],
      widths: [13, 12, 14, 24, 15, 16, 13, 30, 18, 10, 13, 13, 14, 13, 13, 14, 15, 26],
      fmts: { 9: '#,##0.##', 10: '#,##0.00', 11: '#,##0.00', 12: '#,##0.00', 13: '#,##0.00', 14: '#,##0.00' },
      freeze: 1,
      filter: ledgerRows.length + 1,
    },
    {
      name: 'Summary & Daily',
      rows: summaryRows,
      widths: [22, 16, 16, 16, 16, 16, 16, 16],
      freeze: 1,
    },
  ];

  const safeStamp =
    (fileStamp || 'all').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'all';
  const fn = `POS-Sales-Ledger_${safeStamp}.xlsx`;
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}

async function loadLogoDataUrl(src: string): Promise<string | null> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || 300;
          canvas.height = img.naturalHeight || 300;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    } catch {
      resolve(null);
    }
  });
}

export async function exportPosSalesPdf(params: {
  appName?: string;
  logoSrc?: string;
  rows: VendingSaleRow[];
  batchById: Map<string, PosImportBatch>;
  currency: string;
  filterSummary: string;
  fileStamp: string;
}): Promise<string> {
  const {
    appName = 'Co-op Mart Back-Office',
    logoSrc,
    rows,
    batchById,
    currency,
    filterSummary,
    fileStamp,
  } = params;

  const logoDataUrl = await loadLogoDataUrl(logoSrc || DEFAULT_LOGO_PATH);
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentW = pageW - margin * 2;

  // Header Banner
  doc.setFillColor(0, 87, 168);
  doc.rect(0, 0, pageW, 20, 'F');
  doc.setFillColor(0, 168, 63);
  doc.rect(0, 20, pageW, 1.3, 'F');

  let textX = margin;
  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, 2.5, 15, 15, 2, 2, 'F');
    doc.addImage(logoDataUrl, 'PNG', margin + 1, 3.5, 13, 13);
    textX = margin + 18;
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(`${appName} — POS Sales Ledger`, textX, 9.2);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(filterSummary || 'All POS Sales', textX, 15.2, { maxWidth: contentW - 55 });
  doc.text(
    `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    pageW - margin,
    15.2,
    { align: 'right' },
  );

  // Compute KPI totals
  let ownCount = 0;
  let importedCount = 0;
  let netUnits = 0;
  let netSales = 0;
  let netCost = 0;
  let cashTotal = 0;
  let cashlessTotal = 0;
  let returnTotal = 0;
  let voidCount = 0;

  rows.forEach((r) => {
    if (isOwnPosSaleRow(r)) ownCount++;
    else importedCount++;
    const voided = isFailedSale(r) && !r.refunded;
    if (voided) {
      voidCount++;
      return;
    }
    const s = round2(r.sales || 0);
    netUnits = round2(netUnits + (r.qty || 0));
    netSales = round2(netSales + s);
    netCost = round2(netCost + (r.machineCost || 0));
    if (isReturnSale(r)) returnTotal = round2(returnTotal + Math.abs(s));
    const lowPay = (r.payment || '').toLowerCase();
    if (lowPay.includes('cash') && !lowPay.includes('cashless')) cashTotal = round2(cashTotal + s);
    else cashlessTotal = round2(cashlessTotal + s);
  });

  const y = 26;
  const kpis = [
    {
      label: 'ROWS / SOURCE MIX',
      value: `${rows.length} rows`,
      sub: `Own POS: ${ownCount} · Imported: ${importedCount} · Void: ${voidCount}`,
    },
    {
      label: 'NET UNITS SOLD',
      value: `${netUnits} units`,
      sub: `Returns/Refunds: ${currency} ${fmtMoney(returnTotal)}`,
    },
    {
      label: 'NET SALES REVENUE',
      value: `${currency} ${fmtMoney(netSales)}`,
      sub: `Est. Gross Profit: ${currency} ${fmtMoney(round2(netSales - netCost))}`,
    },
    {
      label: 'PAYMENT SPLIT',
      value: `Cash ${currency} ${fmtMoney(cashTotal)}`,
      sub: `QR / Card / Other: ${currency} ${fmtMoney(cashlessTotal)}`,
    },
  ];

  const gap = 4;
  const cardW = (contentW - gap * 3) / 4;
  const cardH = 15.5;
  kpis.forEach((c, idx) => {
    const cx = margin + idx * (cardW + gap);
    doc.setDrawColor(214, 222, 228);
    doc.setFillColor(246, 249, 253);
    doc.roundedRect(cx, y, cardW, cardH, 2, 2, 'FD');

    doc.setTextColor(75, 95, 118);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.text(c.label, cx + 3, y + 4.4);

    doc.setTextColor(18, 35, 58);
    doc.setFontSize(9.5);
    doc.text(c.value, cx + 3, y + 9.6);

    doc.setTextColor(85, 102, 120);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.7);
    doc.text(c.sub, cx + 3, y + 13.6, { maxWidth: cardW - 6 });
  });

  const tableRows = rows.map((r) => {
    const t = resolveSaleRowTime(r);
    const own = isOwnPosSaleRow(r);
    const voided = isFailedSale(r) && !r.refunded;
    const net = voided ? 0 : round2(r.sales || 0);
    return [
      r.dateIso || '—',
      t.source === 'none' ? 'No time' : t.time,
      own ? 'Own POS' : 'Imported',
      resolveSaleBatchLabel(r, batchById),
      r.machine || '—',
      r.productClean || r.productRaw || '—',
      String(round2(r.qty || 0)),
      fmtMoney(r.price || 0),
      fmtMoney(net),
      r.payment || '—',
      r.isVoid ? 'Void' : isReturnSale(r) ? 'Return' : r.status || 'Completed',
    ];
  });

  autoTable(doc, {
    startY: y + cardH + 5,
    margin: { left: margin, right: margin },
    styles: {
      fontSize: 7.1,
      cellPadding: 1.5,
      lineColor: [214, 222, 228],
      lineWidth: 0.1,
      overflow: 'linebreak',
    },
    headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [246, 249, 253] },
    head: [[
      'Date',
      'Time',
      'Source',
      'Ref / Batch',
      'Counter',
      'Product',
      'Qty',
      `Price (${currency})`,
      `Net Sales (${currency})`,
      'Payment',
      'Status',
    ]],
    body: tableRows,
    columnStyles: {
      0: { cellWidth: 19 },
      1: { cellWidth: 16 },
      2: { cellWidth: 16 },
      3: { cellWidth: 32 },
      4: { cellWidth: 20 },
      6: { halign: 'right', cellWidth: 12 },
      7: { halign: 'right', cellWidth: 17 },
      8: { halign: 'right', cellWidth: 20 },
      9: { cellWidth: 20 },
      10: { cellWidth: 18 },
    },
    didParseCell(hook) {
      if (hook.section === 'body' && Array.isArray(hook.row.raw)) {
        const statusCell = String(hook.row.raw[10] || '');
        if (statusCell === 'Void') {
          hook.cell.styles.textColor = [170, 40, 40];
        } else if (statusCell.startsWith('Return')) {
          hook.cell.styles.textColor = [154, 90, 0];
        }
      }
    },
  });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(85, 102, 120);
    doc.text(`${appName} · POS Sales Ledger (${rows.length} rows)`, margin, pageH - 5);
    doc.text(`Page ${p} of ${totalPages}`, pageW - margin, pageH - 5, { align: 'right' });
  }

  const safeStamp =
    (fileStamp || 'all').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'all';
  const fn = `POS-Sales-Ledger_${safeStamp}.pdf`;
  triggerDownload(fn, doc.output('blob'));
  return fn;
}
