import { buildXlsx, triggerDownload, type ExcelSheetSpec, type SheetCell } from './storage';
import {
  type StockReconciliationResult,
  type StockStatus,
} from './stockCore';

export * from './stockCore';

export const STOCK_AI_PROMPT = (
  unmatchedSales: string[],
  skus: { skuKey: string; label: string }[],
) => `Match each Co-op Mart POS sold product name to the closest purchased stock SKU (product + size/weight) from the list below.
Pay close attention to product variant AND size/weight (e.g. 60g vs 12g, 240ml vs 250ml, 1kg vs 5kg).
If there is no clear match, return null.

POS sold products to match:
${unmatchedSales.map((x, i) => `${i + 1}. ${x}`).join('\n')}

Stock SKUs (key => label):
${skus.map((x, i) => `${i + 1}. "${x.skuKey}" => ${x.label}`).join('\n')}

Reply with ONLY one JSON object: {"matches": {"<POS sold product exact string>": "<exact skuKey string or null>"}}`;

export async function exportStockExcel(
  res: StockReconciliationResult,
  currency: string,
  scopeLabel: string,
): Promise<string> {
  const stockHead: SheetCell[] = [
    'SKU Code',
    'Product',
    'Size / Weight',
    'UOM',
    'Brand',
    'Barcode / Code',
    'Opening',
    'Adjustment',
    'Adj Reason',
    'Adjustment Note',
    'Purchased',
    'Available',
    'POS Sold',
    'From Old Stock',
    'In Stock',
    'Min Stock',
    'Suggested Reorder',
    'Status',
    'Counted',
    'Variance',
    `Latest Cost (${currency})`,
    'Cost Change %',
    `Avg Unit Cost (${currency})`,
    `Selling Price (${currency})`,
    `Wastage Cost (${currency})`,
    `Stock Value (${currency})`,
  ];

  const statusText = (st: StockStatus) =>
    st === 'in_stock'
      ? 'In Stock'
      : st === 'low'
        ? 'Low Stock'
        : st === 'sold_out'
          ? 'Sold Out'
          : 'Sold + Old Stock';

  const stockRows: SheetCell[][] = res.skus.map((s) => [
    s.skuCode || '',
    s.productName,
    s.sizeLabel,
    s.uom,
    s.brands.join(', '),
    s.codes.join(', '),
    s.opening,
    s.adjustment,
    s.adjustmentReason || '',
    s.adjustNote,
    s.bought,
    s.available,
    s.sold,
    s.oldStockSold,
    s.inStock,
    s.minStock,
    s.suggestedReorderQty,
    statusText(s.status),
    s.counted,
    s.diff,
    s.latestUnitCost ?? '',
    s.costChangePct ?? '',
    s.avgUnitCost ?? '',
    s.sellingPrice ?? '',
    s.wastageCost || '',
    s.stockValue ?? '',
  ]);

  const purchaseHead: SheetCell[] = [
    'Stock Product',
    'Size / Weight',
    'Doc Type',
    'Purchase Date',
    'Supplier',
    'Receipt No',
    'Raw Item Name',
    'Code',
    'UOM',
    'Qty',
    'Pack',
    'Total Units',
    `Unit Cost (${currency})`,
    `Amount (${currency})`,
  ];

  const purchaseRows: SheetCell[][] = [];
  res.skus.forEach((s) => {
    s.purchaseLines.forEach((p) => {
      purchaseRows.push([
        s.productName,
        s.sizeLabel,
        p.docType === 'credit_note' ? 'Credit Note' : 'Invoice',
        p.dateIso,
        p.supplier,
        p.receiptNo,
        p.isBreakdown && p.parentRawName ? `${p.rawName} (from ${p.parentRawName})` : p.rawName,
        p.code,
        p.uom,
        p.qty ?? '',
        p.pack ?? '',
        p.units,
        p.unitCost ?? '',
        p.amount ?? '',
      ]);
    });
  });

  const salesHead: SheetCell[] = [
    'POS Sold Product',
    'Barcode',
    'Units Sold',
    `Sales (${currency})`,
    'Match Status',
    'Deducted From Stock SKU',
    'Remaining In Stock',
  ];

  const salesRows: SheetCell[][] = res.saleMatches.map((m) => [
    m.productClean,
    m.barcode || '',
    m.unitsSold,
    m.salesAmount,
    m.matchSource,
    m.matchedSkuLabel || 'Unmatched',
    m.skuInStock ?? '',
  ]);

  const specs: ExcelSheetSpec[] = [
    {
      name: 'Shelf Stock Inventory',
      rows: [stockHead, ...stockRows],
      widths: [14, 30, 14, 8, 16, 18, 10, 11, 20, 22, 11, 11, 10, 13, 11, 11, 15, 16, 10, 10, 15, 13, 15, 15, 14, 15],
      fmts: { 20: '#,##0.0000', 21: '0.0', 22: '#,##0.0000', 23: '#,##0.00', 24: '#,##0.00', 25: '#,##0.00' },
      freeze: 1,
      filter: stockRows.length + 1,
    },
    {
      name: 'Purchase Breakdown',
      rows: [purchaseHead, ...purchaseRows],
      widths: [28, 14, 13, 13, 26, 18, 34, 16, 8, 8, 8, 12, 14, 14],
      fmts: { 12: '#,##0.0000', 13: '#,##0.00' },
      freeze: 1,
    },
    {
      name: 'POS Sales Reconciliation',
      rows: [salesHead, ...salesRows],
      widths: [30, 16, 12, 14, 14, 34, 16],
      fmts: { 3: '#,##0.00' },
      freeze: 1,
    },
  ];

  const stamp = new Date().toISOString().slice(0, 10);
  const fn = `Stock-Inventory_${scopeLabel}_${stamp}.xlsx`.replace(/[^a-zA-Z0-9._-]+/g, '-');
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}

