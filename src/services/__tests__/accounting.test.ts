import { describe, expect, it } from 'bun:test';
import ExcelJS from 'exceljs';
import type {
  BankStatementResult,
  CatalogProduct,
  DailyZReadSettlement,
  PosColumnMap,
  ReceiptRecord,
  VendingSaleRow,
} from '../../types/app';
import {
  categorizeTxn,
  parseBankRakyat,
  parseMaybank,
  RULES_DEFAULT,
  sortAndChainStatements,
} from '../bankLogic';
import { runPaymentMatching } from '../matchLogic';
import {
  blankReceipt,
  costPerUnit,
  guessPack,
  newReceiptItem,
  packCandidates,
  runReceiptChecks,
  totalUnits,
} from '../receiptLogic';
import {
  computeReportVendingAnalytics,
  sumMonthlyCapex,
  sumMonthlyExpense,
  type ReportSaleInput,
} from '../reportKpiLogic';
import { computeStockReconciliation } from '../stockCore';
import {
  buildCatalogExportTable,
  parseCatalogImportXlsx,
  sanitizeProductInputClient,
} from '../productCatalogLogic';
import { buildCsv } from '../storage';
import { DEFAULT_RBAC } from '../rbacDefaults';
import {
  applyPosColumnMapping,
  computeDailySalesTally,
  convertBatchPriceToLineTotal,
  detectPosColumnMap,
  EMPTY_POS_COLUMN_MAP,
  extractPrintedTotalsFromPosMatrix,
  parsePurchaseFileWithMeta,
} from '../vendingLogic';

function makeReceipt(
  id: number,
  overrides: Partial<ReceiptRecord['d']>,
  items: ReceiptRecord['items'],
  name = `Receipt-${id}`,
): ReceiptRecord {
  const base = blankReceipt(id, name);
  return {
    ...base,
    d: { ...base.d, ...overrides },
    items,
  };
}

describe('receiptLogic — pack parsing & invoice verification', () => {
  it('parses compound carton/pack multipliers cleanly', () => {
    expect(guessPack('MILO UHT 2x24x250ML')).toBe(48);
    expect(guessPack('100PLUS CAN 325ML CTN OF 24')).toBe(24);
    expect(guessPack('OREO CRUMB 2 DZ')).toBe(24);
    expect(guessPack('MAGGI CURRY 5 PKTS')).toBe(5);
    expect(packCandidates('CHIPS 12X18G').length).toBeGreaterThan(0);
  });

  it('calculates totalUnits and costPerUnit including decimal weights', () => {
    const cartonItem = {
      ...newReceiptItem(),
      name: 'Cola 325ml',
      qty: 2,
      pack: 24,
      unit: 36,
      amount: 72,
    };
    expect(totalUnits(cartonItem)).toBe(48);
    expect(costPerUnit(cartonItem)).toBe(1.5);

    const bulkItem = {
      ...newReceiptItem(),
      name: 'Sugar Coarse 1kg',
      qty: 2.5,
      pack: 1,
      uom: 'kg' as const,
      unit: 10,
      amount: 25,
    };
    expect(totalUnits(bulkItem)).toBe(2.5);
    expect(costPerUnit(bulkItem)).toBe(10);
  });

  it('verifies balanced invoices, line mismatches, credit notes, and duplicates', () => {
    const validInv = makeReceipt(
      1,
      {
        docType: 'invoice',
        supplier: 'ABC Beverage Sdn Bhd',
        receiptNo: 'INV-1001',
        date: '2026-11-05',
        subtotal: 100,
        discount: 5,
        tax: 6,
        rounding: -0.01,
        total: 100.99,
      },
      [
        { ...newReceiptItem(), name: 'Cola 325ml', qty: 2, unit: 30, amount: 60, pack: 24 },
        { ...newReceiptItem(), name: 'Mineral Water', qty: 4, unit: 10, amount: 40, pack: 12 },
      ],
    );
    const validCheck = runReceiptChecks(validInv, [validInv]);
    expect(validCheck.ok).toBe(true);
    expect(validCheck.badLines.size).toBe(0);

    const badLineInv = makeReceipt(
      2,
      {
        docType: 'invoice',
        supplier: 'XYZ Trading',
        receiptNo: 'INV-2002',
        date: '2026-11-06',
        subtotal: 12,
        total: 12,
      },
      [{ ...newReceiptItem(), name: 'Snack', qty: 2, unit: 5, amount: 12, pack: 1 }],
    );
    const badCheck = runReceiptChecks(badLineInv, [badLineInv]);
    expect(badCheck.ok).toBe(false);
    expect(badCheck.badLines.has(0)).toBe(true);

    const creditNote = makeReceipt(
      3,
      {
        docType: 'credit_note',
        supplier: 'ABC Beverage Sdn Bhd',
        receiptNo: 'CN-001',
        date: '2026-11-08',
        subtotal: -50,
        total: -50,
      },
      [{ ...newReceiptItem(), name: 'Damaged Cola', qty: -1, unit: 50, amount: -50, pack: 24 }],
    );
    const cnCheck = runReceiptChecks(creditNote, [creditNote]);
    expect(cnCheck.ok).toBe(true);

    const dupCopy = makeReceipt(
      4,
      { ...validInv.d },
      validInv.items,
      'Receipt-4-dup',
    );
    const dupCheck = runReceiptChecks(validInv, [validInv, dupCopy]);
    expect(dupCheck.ok).toBe(false);
    expect(dupCheck.list.some((x) => !x.ok && /duplicate/i.test(x.text))).toBe(true);
  });
});

describe('bankLogic — Bank Rakyat, Maybank, QR rules & statement chaining', () => {
  it('parses Bank Rakyat statement lines, QRPAY detection, and validates running balance & footer', () => {
    const pages = [
      [
        'BANK KERJASAMA RAKYAT MALAYSIA BERHAD',
        'Account No : 11022033044 MYR',
        'Product Code : CURRENT ACCOUNT-I',
        'KOPERASI MART BERHAD',
        'DATE PRINTED: 30/11/2026 17:00',
        'DATE BRANCH DESCRIPTION DEBIT CREDIT BALANCE',
        '--------------------------------------------------',
        '01/11/2026 001 - HQ DUITNOW QRPAY GL 0.00 120.50 1120.50',
        'MYQR/COOP MART',
        '02/11/2026 001 - HQ IBG TRF 220.00 0.00 900.50',
        'ABC BEVERAGE SDN BHD',
        'Total Debit Amount : 220.00',
        'Total Debit Count : 1',
        'Total Credit Amount : 120.50',
        'Total Credit Count : 1',
        'End Of Report',
      ],
    ];
    const parsed = parseBankRakyat(pages, RULES_DEFAULT, ['HQ']);
    expect(parsed.txns).toHaveLength(2);
    expect(parsed.txns[0].isQR).toBe(true);
    expect(parsed.txns[0].category).toBe('QR payment');
    expect(parsed.txns[1].isQR).toBe(false);
    expect(parsed.validation.opening).toBe(1000);
    expect(parsed.validation.closing).toBe(900.5);
    expect(parsed.validation.balanceErrors).toBe(0);
    expect(parsed.validation.debitAmtOK).toBe(true);
    expect(parsed.validation.creditAmtOK).toBe(true);
    expect(parsed.validation.debitCntOK).toBe(true);
    expect(parsed.validation.creditCntOK).toBe(true);
  });

  it('parses Maybank statement lines and DUITNOW QR flag with running balance check', () => {
    const pages = [
      [
        'Maybank Islamic Berhad',
        'STATEMENT DATE : 30/11/26',
        '564012345678',
        'KOPERASI MART',
        'STATEMENT DATE',
        'ENTRY DATE VALUE DATE TRANSACTION DESCRIPTION AMOUNT STATEMENT BALANCE',
        'BEGINNING BALANCE 500.00',
        '03/11 03/11 QR PMT 45.00+ 545.00',
        'DUITNOW QR CAFE *',
        '04/11 04/11 IBG PMT 145.00- 400.00',
        'SUPPLIER X',
        'ENDING BALANCE : 400.00',
        'TOTAL DEBIT : 145.00',
        'TOTAL CREDIT : 45.00',
      ],
    ];
    const parsed = parseMaybank(pages, RULES_DEFAULT);
    expect(parsed.txns).toHaveLength(2);
    expect(parsed.txns[0].isQR).toBe(true);
    expect(parsed.txns[0].details[0]).toBe('DUITNOW QR CAFE');
    expect(categorizeTxn(parsed.txns[0], RULES_DEFAULT)).toBe('QR payment');
    expect(parsed.validation.balanceErrors).toBe(0);
    expect(parsed.validation.endBalOK).toBe(true);
    expect(parsed.validation.debitAmtOK).toBe(true);
    expect(parsed.validation.creditAmtOK).toBe(true);
  });

  it('chains multi-month statements on matching accountNo', () => {
    const mkStmt = (
      name: string,
      isoDate: string,
      opening: number,
      closing: number,
    ): BankStatementResult => ({
      sig: name,
      bank: 'maybank',
      name,
      created: null,
      createdSource: '',
      carry: null,
      meta: {
        bank: 'Maybank',
        accountNo: '564012345678',
        currency: 'MYR',
        product: '',
        accountName: '',
        printed: '',
        printedDate: null,
        dateLabel: '',
        notes: [],
      },
      txns: [
        {
          page: 1,
          dateStr: isoDate,
          date: new Date(isoDate),
          branchCode: '',
          branch: '',
          mnemonic: 'TRF',
          isQR: false,
          debit: 0,
          credit: closing - opening,
          balance: closing,
          details: [],
        },
      ],
      validation: {
        count: 1,
        sumCredit: Math.max(0, closing - opening),
        sumDebit: 0,
        nCredit: 1,
        nDebit: 0,
        opening,
        closing,
        balanceErrors: 0,
        unparsed: [],
        footer: {},
        creditAmtOK: null,
        creditCntOK: null,
        debitAmtOK: null,
        debitCntOK: null,
        endBalOK: null,
        begBalKnown: true,
      },
    });

    const oct = mkStmt('Oct.pdf', '2026-10-05', 100, 350);
    const novOk = mkStmt('Nov.pdf', '2026-11-05', 350, 500);
    const novGap = mkStmt('NovGap.pdf', '2026-11-05', 360, 500);

    const chainedOk = sortAndChainStatements([novOk, oct]);
    expect(chainedOk[1].carry?.ok).toBe(true);
    expect(chainedOk[1].carry?.prev).toBe(350);

    const chainedGap = sortAndChainStatements([oct, novGap]);
    expect(chainedGap[1].carry?.ok).toBe(false);
  });
});

describe('vendingLogic — POS line-total Price mode, footer check, purchase import & tally', () => {
  it('auto-detects generic Price without Sales column as line total (Qty=2, Price=3 -> Unit=1.50, Sales=3.00)', () => {
    const headers = ['Date', 'Item Name', 'Qty', 'Price', 'Payment', 'Status'];
    const { suggestedMap } = detectPosColumnMap(headers);
    expect(suggestedMap.priceIsLineTotal).toBe(true);
    expect(suggestedMap.netSalesCol).toBe('Price');

    // Also test explicit columnMap where user sets Price -> unitPriceCol AND priceIsLineTotal = true
    const explicitMap: PosColumnMap = {
      ...EMPTY_POS_COLUMN_MAP,
      dateCol: 'Date',
      itemNameCol: 'Item Name',
      qtyCol: 'Qty',
      unitPriceCol: 'Price',
      paymentCol: 'Payment',
      statusCol: 'Status',
      priceIsLineTotal: true,
    };
    const matrix = [
      headers,
      ['2026-11-10', 'Bun Coklat', '2', '3.00', 'Cash', 'Success'],
      ['2026-11-10', 'Air Mineral', '1', '2.00', 'QR', 'Success'],
      ['2026-11-10', 'Cancelled Item', '1', '5.00', 'Cash', 'Void'],
      ['2026-11-10', 'Air Mineral', '-1', '-2.00', 'Cash', 'Return'],
      ['Grand Total', '', '2', '3.00', '', ''],
    ];

    const res = applyPosColumnMapping({
      fileName: 'pos_2026-11-10.csv',
      fileHash: 'h1',
      templateName: 'Summary Export',
      headers,
      headerRowIndex: 0,
      matrix,
      columnMap: explicitMap,
      format: 'aggregated',
      defaultCounter: 'Counter 1',
      batchId: 'b_1',
    });

    const bun = res.rows.find((r) => r.productRaw === 'Bun Coklat')!;
    expect(bun.qty).toBe(2);
    expect(bun.price).toBe(1.5);
    expect(bun.sales).toBe(3);

    const ret = res.rows.find((r) => r.isReturn)!;
    expect(ret.qty).toBe(-1);
    expect(ret.sales).toBe(-2);

    const voided = res.rows.find((r) => r.isVoid)!;
    expect(voided.isVoid).toBe(true);

    // Imported totals exclude void row: 2 + 1 - 1 = 2 units; 3 + 2 - 2 = RM 3.00
    expect(res.batch.importedTotalQty).toBe(2);
    expect(res.batch.importedNetSales).toBe(3);
    expect(res.batch.printedTotalQty).toBe(2);
    expect(res.batch.printedTotalSales).toBe(3);
    expect(res.batch.printedTotalDiff).toBe(0);
  });

  it('extractPrintedTotalsFromPosMatrix detects mismatch against parsed sales', () => {
    const headers = ['Item Name', 'Qty', 'Price'];
    const matrix = [
      headers,
      ['Tea', '2', '4.00'],
      ['Coffee', '1', '3.50'],
      ['Grand Total', '3', '10.00'],
    ];
    const check = extractPrintedTotalsFromPosMatrix({
      headers,
      headerRowIndex: 0,
      matrix,
      columnMap: {
        ...EMPTY_POS_COLUMN_MAP,
        itemNameCol: 'Item Name',
        qtyCol: 'Qty',
        netSalesCol: 'Price',
        priceIsLineTotal: true,
      },
    });
    expect(check.printedTotalQty).toBe(3);
    expect(check.printedTotalSales).toBe(10);

    const applied = applyPosColumnMapping({
      fileName: 'mismatch.csv',
      fileHash: 'h2',
      templateName: 'Default',
      headers,
      headerRowIndex: 0,
      matrix,
      columnMap: {
        ...EMPTY_POS_COLUMN_MAP,
        itemNameCol: 'Item Name',
        qtyCol: 'Qty',
        netSalesCol: 'Price',
        priceIsLineTotal: true,
      },
      format: 'aggregated',
      defaultCounter: 'Counter 1',
      batchId: 'b_2',
    });
    expect(applied.batch.printedTotalDiff).toBe(-2.5);
  });

  it('retroactively converts a wrongly multiplied batch with convertBatchPriceToLineTotal', () => {
    const wrongRows: VendingSaleRow[] = [
      {
        machine: 'Counter 1',
        productRaw: 'Bun',
        productClean: 'Bun',
        dateIso: '2026-11-10',
        hour: 10,
        dow: 2,
        qty: 2,
        price: 3,
        grossAmount: 6,
        discount: 0,
        sales: 6,
        machineCost: 0,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
        importBatchId: 'batch_fix',
      },
    ];
    const fixed = convertBatchPriceToLineTotal(wrongRows, 'batch_fix');
    expect(fixed.convertedCount).toBe(1);
    expect(fixed.nextSales[0].price).toBe(1.5);
    expect(fixed.nextSales[0].sales).toBe(3);
  });

  it('computes 3-way daily sales tally statuses (TALLY, VARIANCE, UNPRICED)', () => {
    const sales: VendingSaleRow[] = [
      {
        machine: 'Counter 1',
        productRaw: 'Item A',
        productClean: 'Item A',
        dateIso: '2026-11-01',
        hour: 10,
        dow: 0,
        qty: 2,
        price: 5,
        sales: 10,
        machineCost: 0,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
      },
      {
        machine: 'Counter 1',
        productRaw: 'Item B',
        productClean: 'Item B',
        dateIso: '2026-11-02',
        hour: 11,
        dow: 1,
        qty: 3,
        price: 0,
        sales: 0,
        machineCost: 0,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
      },
      {
        machine: 'Counter 1',
        productRaw: 'Item C',
        productClean: 'Item C',
        dateIso: '2026-11-03',
        hour: 12,
        dow: 2,
        qty: 1,
        price: 10,
        sales: 10,
        machineCost: 0,
        payment: 'QR',
        status: 'Success',
        refunded: false,
      },
    ];
    const settlements: DailyZReadSettlement[] = [
      {
        id: 'z1',
        dateIso: '2026-11-01',
        counter: 'Counter 1',
        openingFloat: 100,
        reportedNetSales: 10,
        posCashSales: 10,
        posQrSales: 0,
        posCardSales: 0,
        posOtherSales: 0,
        cashBankedIn: 10,
        notes: '',
        recordedBy: 'admin',
        updatedAt: '2026-11-01',
      },
      {
        id: 'z2',
        dateIso: '2026-11-02',
        counter: 'Counter 1',
        openingFloat: 100,
        reportedNetSales: 15,
        posCashSales: 15,
        posQrSales: 0,
        posCardSales: 0,
        posOtherSales: 0,
        cashBankedIn: 15,
        notes: '',
        recordedBy: 'admin',
        updatedAt: '2026-11-02',
      },
      {
        id: 'z3',
        dateIso: '2026-11-03',
        counter: 'Counter 1',
        openingFloat: 100,
        reportedNetSales: 25,
        posCashSales: 0,
        posQrSales: 25,
        posCardSales: 0,
        posOtherSales: 0,
        cashBankedIn: 0,
        notes: '',
        recordedBy: 'admin',
        updatedAt: '2026-11-03',
      },
    ];

    const tally = computeDailySalesTally(sales, settlements);
    const byDay = new Map(tally.map((t) => [t.dateIso, t]));
    expect(byDay.get('2026-11-01')?.tallyStatus).toBe('TALLY');
    expect(byDay.get('2026-11-02')?.tallyStatus).toBe('UNPRICED');
    expect(byDay.get('2026-11-03')?.tallyStatus).toBe('VARIANCE');
    expect(byDay.get('2026-11-03')?.salesDiff).toBe(-15);
  });

  it('parses purchase CSV and ExcelJS XLSX files with banner rows, pack sizes, formulas & credit notes', async () => {
    const csv = [
      'Supplier Purchase Export,,,',
      'Date,Supplier,Doc Type,Item Name,Qty,Units per Pack,Cost per Unit,Barcode,UOM',
      '2026-11-02,Supplier A,Invoice,Cola 325ml,2,24,1.50,9556001234567,pcs',
      '2026-11-03,Supplier A,Credit Note,Cola 325ml,1,12,1.50,9556001234567,pcs',
      '2026-11-03,Supplier A,Invoice,Zero Row,0,1,0,,pcs',
    ].join('\n');
    const csvFile = new File([csv], 'purchases.csv', { type: 'text/csv' });
    const csvRes = await parsePurchaseFileWithMeta(csvFile);
    expect(csvRes.lines).toHaveLength(2);
    expect(csvRes.skippedRows).toBe(1);
    expect(csvRes.lines[0].units).toBe(48);
    expect(csvRes.lines[0].amount).toBe(72);
    expect(csvRes.lines[0].barcode).toBe('9556001234567');
    expect(csvRes.lines[1].docType).toBe('credit_note');
    expect(csvRes.lines[1].units).toBe(-12);
    expect(csvRes.lines[1].amount).toBe(-18);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Items');
    ws.addRow(['Company Purchase Register']);
    ws.addRow(['Date', 'Supplier', 'Item', 'Total Units', 'Line Amount']);
    ws.addRow([new Date(2026, 10, 12), 'Supplier B', 'Milo Pack', 30, { formula: '30*2', result: 60 }]);
    const buf = await wb.xlsx.writeBuffer();
    const xlsxFile = new File([buf], 'purchases.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const xlsxRes = await parsePurchaseFileWithMeta(xlsxFile);
    expect(xlsxRes.lines).toHaveLength(1);
    expect(xlsxRes.lines[0].dateIso).toBe('2026-11-12');
    expect(xlsxRes.lines[0].units).toBe(30);
    expect(xlsxRes.lines[0].amount).toBe(60);
  });
});

describe('matchLogic — supplier receipt & bank debit matching', () => {
  it('matches 1-to-1 and combined supplier batches while ignoring credit notes', () => {
    const r1 = makeReceipt(
      1,
      { supplier: 'ABC TRADING', receiptNo: 'R1', date: '2026-11-02', total: 120.5 },
      [],
    );
    const r2 = makeReceipt(
      2,
      { supplier: 'FRESH MART', receiptNo: 'R2', date: '2026-11-04', total: 40 },
      [],
    );
    const r3 = makeReceipt(
      3,
      { supplier: 'FRESH MART', receiptNo: 'R3', date: '2026-11-05', total: 60 },
      [],
    );
    const cn = makeReceipt(
      4,
      {
        docType: 'credit_note',
        supplier: 'ABC TRADING',
        receiptNo: 'CN1',
        date: '2026-11-06',
        total: -20,
      },
      [],
    );
    const rOutOfWindow = makeReceipt(
      5,
      { supplier: 'LATE CO', receiptNo: 'R5', date: '2026-10-01', total: 75 },
      [],
    );

    const stmt: BankStatementResult = {
      sig: 's1',
      bank: 'maybank',
      name: 'Nov.pdf',
      created: null,
      createdSource: '',
      carry: null,
      meta: {
        bank: 'Maybank',
        accountNo: '123',
        currency: 'MYR',
        product: '',
        accountName: '',
        printed: '',
        printedDate: null,
        dateLabel: '',
        notes: [],
      },
      txns: [
        {
          page: 1,
          dateStr: '03/11/2026',
          date: new Date(Date.UTC(2026, 10, 3)),
          branchCode: '',
          branch: '',
          mnemonic: 'IBG',
          isQR: false,
          debit: 120.5,
          credit: 0,
          balance: 879.5,
          details: ['ABC TRADING'],
        },
        {
          page: 1,
          dateStr: '06/11/2026',
          date: new Date(Date.UTC(2026, 10, 6)),
          branchCode: '',
          branch: '',
          mnemonic: 'IBG',
          isQR: false,
          debit: 100,
          credit: 0,
          balance: 779.5,
          details: ['FRESH MART'],
        },
      ],
      validation: {
        count: 2,
        sumCredit: 0,
        sumDebit: 220.5,
        nCredit: 0,
        nDebit: 2,
        opening: 1000,
        closing: 779.5,
        balanceErrors: 0,
        unparsed: [],
        footer: {},
        creditAmtOK: null,
        creditCntOK: null,
        debitAmtOK: null,
        debitCntOK: null,
        endBalOK: null,
        begBalKnown: true,
      },
    };

    const matchRes = runPaymentMatching([r1, r2, r3, cn, rOutOfWindow], [stmt], 2, 7);
    expect(matchRes.matched).toHaveLength(2);
    expect(matchRes.matched[0].kind).toBe('Single');
    expect(matchRes.matched[0].amount).toBe(120.5);
    expect(matchRes.matched[1].kind).toBe('Combined batch');
    expect(matchRes.matched[1].receipts).toHaveLength(2);
    expect(matchRes.unmatchedReceipts).toHaveLength(1);
    expect(matchRes.unmatchedReceipts[0].id).toBe(5);
    expect(matchRes.unmatchedDebits).toHaveLength(0);
  });
});

describe('stockCore — barcode-first stock reconciliation & costing', () => {
  it('reconciles purchases, credit notes, barcode-matched sales, wastage logs & oversold balances', () => {
    const colaProd: CatalogProduct = {
      id: 101,
      skuCode: 'DRK-01',
      name: 'Cola Can',
      sizeLabel: '325ml',
      brand: 'Cola',
      categoryGroup: 'Beverages',
      subCategory: 'Carbonated Soft Drinks',
      uom: 'pcs',
      defaultPack: 24,
      sellingPrice: 2.5,
      costPrice: 1.5,
      minStock: 10,
      barcode: '9556001234567',
      supplierAliases: ['ABC Beverage'],
      vendingAliases: [],
      active: true,
      notes: '',
      createdAt: '2026-11-01',
      updatedAt: '2026-11-01',
    };

    const inv = makeReceipt(
      10,
      { supplier: 'ABC Beverage', receiptNo: 'I-10', date: '2026-11-01', total: 72 },
      [
        {
          ...newReceiptItem(),
          catalogProductId: 101,
          code: '9556001234567',
          name: 'COCA COLA 325ML CTN 24',
          qty: 2,
          pack: 24,
          unit: 36,
          amount: 72,
        },
      ],
    );
    const cn = makeReceipt(
      11,
      {
        docType: 'credit_note',
        supplier: 'ABC Beverage',
        receiptNo: 'CN-11',
        date: '2026-11-02',
        total: -12,
      },
      [
        {
          ...newReceiptItem(),
          catalogProductId: 101,
          code: '9556001234567',
          name: 'COCA COLA 325ML',
          qty: -8,
          pack: 1,
          unit: 1.5,
          amount: -12,
        },
      ],
    );

    const sales: VendingSaleRow[] = [
      {
        machine: 'Counter 1',
        productRaw: 'Coke Classic Can',
        productClean: 'Coke Classic Can',
        barcode: '9556001234567',
        dateIso: '2026-11-05',
        hour: 14,
        dow: 4,
        qty: 15,
        price: 2.5,
        sales: 37.5,
        machineCost: 0,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
      },
      {
        machine: 'Counter 1',
        productRaw: 'Unknown Biscuit',
        productClean: 'Unknown Biscuit',
        dateIso: '2026-11-05',
        hour: 15,
        dow: 4,
        qty: 4,
        price: 3,
        sales: 12,
        machineCost: 0,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
      },
    ];

    const recon = computeStockReconciliation({
      receipts: [inv, cn],
      filePurchases: [],
      sales,
      mappings: {},
      stockEdits: {
        'cat:101': {
          opening: 10,
          adjustment: -2,
          adjustmentReason: 'Damaged',
          adjustNote: '2 dented cans',
          adjustmentLogs: [
            {
              id: 'log1',
              ts: '2026-11-06T10:00:00Z',
              delta: -2,
              reason: 'Damaged',
              note: '2 dented cans',
              user: 'admin',
            },
          ],
        },
      },
      products: [colaProd],
    });

    const colaSku = recon.skus.find((s) => s.catalogProductId === 101)!;
    // Bought = 48 - 8 (credit note) = 40; Opening = 10; Adj = -2 -> Available = 48
    // Sold via barcode match = 15 -> InStock = 33
    expect(colaSku.bought).toBe(40);
    expect(colaSku.returnedUnits).toBe(8);
    expect(colaSku.available).toBe(48);
    expect(colaSku.sold).toBe(15);
    expect(colaSku.inStock).toBe(33);
    expect(colaSku.avgUnitCost).toBe(1.5);
    expect(colaSku.wastageUnits).toBe(2);
    expect(colaSku.wastageCost).toBe(3);

    expect(recon.totals.unmatchedSaleProducts).toBe(1);
    expect(recon.totals.unmatchedSoldUnits).toBe(4);
  });
});

describe('reportKpiLogic — OPEX & CAPEX calculation', () => {
  it('sums all OPEX fields separately from CAPEX and computes Net Operating Profit and Net After CAPEX', () => {
    const entry = {
      rent: 1500,
      staffCost: 2200,
      electricity: 350,
      marketingCost: 180,
      telemetry: 120,
      restockTransport: 90,
      other: 60,
      note: 'Nov OPEX',
      capex: 3000,
      capexNote: 'New display chiller',
    };
    expect(sumMonthlyExpense(entry)).toBe(4500);
    expect(sumMonthlyCapex(entry)).toBe(3000);

    const filteredSales: ReportSaleInput[] = [
      {
        batch: 'Active',
        product: 'Cola Can',
        machine: 'Counter 1',
        dateIso: '2026-11-10',
        hour: 10,
        dow: 2,
        qty: 1000,
        sales: 10000,
        machineCost: 4,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
      },
    ];
    const allSales: VendingSaleRow[] = [
      {
        machine: 'Counter 1',
        productRaw: 'Cola Can',
        productClean: 'Cola Can',
        dateIso: '2026-11-10',
        hour: 10,
        dow: 2,
        qty: 1000,
        price: 10,
        sales: 10000,
        machineCost: 4,
        payment: 'Cash',
        status: 'Success',
        refunded: false,
      },
    ];
    const analytics = computeReportVendingAnalytics({
      filteredSales,
      filteredBank: [],
      scopedReceipts: [],
      scopedFilePurchases: [],
      scopedAllSales: allSales,
      scopedMappings: {},
      scopedStockEdits: {},
      reportPrefs: {
        productOverrides: {},
        keywordRules: [],
        monthlyExpenses: { '2026-11': entry },
      },
      catalogProducts: [],
      explicitMonthKeys: ['2026-11'],
    });

    // Revenue 10000 - COGS 4000 = Gross Profit 6000
    // Gross Profit 6000 - OPEX 4500 = Net Operating Profit 1500
    // Net Operating Profit 1500 - CAPEX 3000 = Net After CAPEX -1500
    expect(analytics.kpis.grossProfit).toBe(6000);
    expect(analytics.kpis.operatingExpensesTotal).toBe(4500);
    expect(analytics.kpis.operatingExpensesBreakdown.staffCost).toBe(2200);
    expect(analytics.kpis.operatingExpensesBreakdown.marketingCost).toBe(180);
    expect(analytics.kpis.capexTotal).toBe(3000);
    expect(analytics.kpis.netProfit).toBe(1500);
    expect(analytics.kpis.netCashAfterCapex).toBe(-1500);
    expect(analytics.kpis.monthsWithExpensesCount).toBe(1);
    expect(analytics.kpis.monthsWithCapexCount).toBe(1);
  });
});

describe('productCatalogLogic — Export/Import round-trip, null safety & permissions', () => {
  it('round-trips exported Master Product Catalog through both CSV and XLSX including nulls, Archived status, aliases, and formula chars', async () => {
    const sampleProducts: CatalogProduct[] = [
      {
        id: 11,
        skuCode: 'BEV-011',
        name: 'Milo Active',
        sizeLabel: '240ml',
        brand: 'Nestle',
        categoryGroup: 'Beverages',
        subCategory: 'Dairy & Chocolate Milk',
        uom: 'pcs',
        defaultPack: 24,
        sellingPrice: 3.2,
        costPrice: 2.1,
        minStock: 10,
        barcode: '9556001201122',
        supplierAliases: ['MILO TIN 240ML', 'NESTLE MILO 240'],
        vendingAliases: ['Milo Can 240ml'],
        active: true,
        notes: 'Chiller shelf 1',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      {
        id: 12,
        skuCode: '',
        name: '+Special Mineral',
        sizeLabel: 'Standard',
        brand: '',
        categoryGroup: 'Other',
        subCategory: 'Uncategorized',
        uom: 'box',
        defaultPack: null,
        sellingPrice: null,
        costPrice: null,
        minStock: 0,
        barcode: '',
        supplierAliases: [],
        vendingAliases: [],
        active: false,
        notes: '',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ];

    const { head, rows } = buildCatalogExportTable(sampleProducts, 'RM');

    // 1. CSV round-trip
    const csvText = buildCsv([head, ...rows]);
    const csvFile = new File([csvText], 'Master-Product-Catalog_2026-12-17.csv', {
      type: 'text/csv',
    });
    const parsedCsv = await parseCatalogImportXlsx(csvFile);
    expect(parsedCsv.skippedRows).toBe(0);
    expect(parsedCsv.warnings).toHaveLength(0);
    expect(parsedCsv.items).toHaveLength(2);

    expect(parsedCsv.items[0].id).toBe(11);
    expect(parsedCsv.items[0].skuCode).toBe('BEV-011');
    expect(parsedCsv.items[0].barcode).toBe('9556001201122');
    expect(parsedCsv.items[0].name).toBe('Milo Active');
    expect(parsedCsv.items[0].sizeLabel).toBe('240ml');
    expect(parsedCsv.items[0].brand).toBe('Nestle');
    expect(parsedCsv.items[0].categoryGroup).toBe('Beverages');
    expect(parsedCsv.items[0].subCategory).toBe('Dairy & Chocolate Milk');
    expect(parsedCsv.items[0].uom).toBe('pcs');
    expect(parsedCsv.items[0].defaultPack).toBe(24);
    expect(parsedCsv.items[0].sellingPrice).toBe(3.2);
    expect(parsedCsv.items[0].costPrice).toBe(2.1);
    expect(parsedCsv.items[0].minStock).toBe(10);
    expect(parsedCsv.items[0].active).toBe(true);
    expect(parsedCsv.items[0].supplierAliases).toEqual([
      'MILO TIN 240ML',
      'NESTLE MILO 240',
    ]);
    expect(parsedCsv.items[0].vendingAliases).toEqual(['Milo Can 240ml']);
    expect(parsedCsv.items[0].notes).toBe('Chiller shelf 1');

    for (const f of [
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
    ] as const) {
      expect(parsedCsv.items[0].providedFields).toContain(f);
    }

    expect(parsedCsv.items[1].id).toBe(12);
    expect(parsedCsv.items[1].skuCode).toBe('');
    expect(parsedCsv.items[1].barcode).toBe('');
    expect(parsedCsv.items[1].name).toBe('+Special Mineral');
    expect(parsedCsv.items[1].sizeLabel).toBe('Standard');
    expect(parsedCsv.items[1].brand).toBe('');
    expect(parsedCsv.items[1].categoryGroup).toBe('Other');
    expect(parsedCsv.items[1].subCategory).toBe('Uncategorized');
    expect(parsedCsv.items[1].uom).toBe('box');
    expect(parsedCsv.items[1].defaultPack).toBeNull();
    expect(parsedCsv.items[1].sellingPrice).toBeNull();
    expect(parsedCsv.items[1].costPrice).toBeNull();
    expect(parsedCsv.items[1].minStock).toBe(0);
    expect(parsedCsv.items[1].active).toBe(false);
    expect(parsedCsv.items[1].notes).toBe('');

    // 2. XLSX round-trip
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Master Products');
    ws.addRow(head.map((c) => (c == null || c === '' ? null : c)));
    rows.forEach((r) => ws.addRow(r.map((c) => (c == null || c === '' ? null : c))));
    const xlsxBuf = await wb.xlsx.writeBuffer();
    const xlsxFile = new File([xlsxBuf], 'Master-Product-Catalog_2026-12-17.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const parsedXlsx = await parseCatalogImportXlsx(xlsxFile);
    expect(parsedXlsx.items).toHaveLength(2);
    expect(parsedXlsx.items[0].sellingPrice).toBe(3.2);
    expect(parsedXlsx.items[1].sellingPrice).toBeNull();
    expect(parsedXlsx.items[1].defaultPack).toBeNull();
    expect(parsedXlsx.items[1].active).toBe(false);
    expect(parsedXlsx.items[1].minStock).toBe(0);
  });

  it('normalizes literal null/N/A/dash tokens cleanly and flags out-of-range fields', async () => {
    const csv = [
      'SKU Code,Barcode,Product Name,Size / Weight,Brand,Department,UOM,Default Pack,Selling Price,Cost Price,Min Stock,Status,Supplier Aliases,Notes',
      'null,N/A,Mineral Water,—,NULL,Beverages,pcs,null,null,-2,5,Active,—,none',
      'SKU-2,9550000000002,Soda Can,320ml,BrandX,Beverages,bottle,5000,4.50,2.00,-1,Archived,Soda Alias,Note 2',
      'SKU-3,9550000000003,null,320ml,BrandY,Snacks,pcs,12,2.00,1.00,5,Active,,',
    ].join('\r\n');

    const file = new File([csv], 'null-checks.csv', { type: 'text/csv' });
    const parsed = await parseCatalogImportXlsx(file);

    // Row 3 has "null" product name -> skipped cleanly
    expect(parsed.skippedRows).toBe(1);
    expect(parsed.items).toHaveLength(2);

    // Row 1: literal null/N/A/dash converted cleanly without creating "null" strings
    expect(parsed.items[0].skuCode).toBe('');
    expect(parsed.items[0].barcode).toBe('');
    expect(parsed.items[0].name).toBe('Mineral Water');
    expect(parsed.items[0].sizeLabel).toBe('Standard');
    expect(parsed.items[0].brand).toBe('');
    expect(parsed.items[0].categoryGroup).toBe('Beverages');
    expect(parsed.items[0].uom).toBe('pcs');
    expect(parsed.items[0].defaultPack).toBeNull();
    expect(parsed.items[0].sellingPrice).toBeNull();
    expect(parsed.items[0].costPrice).toBeNull();
    expect(parsed.items[0].minStock).toBe(5);
    expect(parsed.items[0].supplierAliases).toEqual([]);
    expect(parsed.items[0].notes).toBe('');

    // Row 2: invalid UOM, out-of-range pack (5000 > 1000), negative minStock -> warnings + safe bounds
    expect(parsed.items[1].uom).toBe('pcs');
    expect(parsed.items[1].defaultPack).toBeNull();
    expect(parsed.items[1].minStock).toBe(5);
    expect(parsed.items[1].active).toBe(false);
    expect(parsed.warnings.length).toBeGreaterThan(2);

    // Client sanitizer enforces Firestore length bounds
    const longItem = sanitizeProductInputClient({
      name: 'X'.repeat(200),
      skuCode: 'S'.repeat(80),
      notes: 'N'.repeat(500),
      defaultPack: 2000,
      minStock: 200000,
    });
    expect(longItem.name.length).toBe(160);
    expect(longItem.skuCode?.length).toBe(60);
    expect(longItem.notes?.length).toBe(400);
    expect(longItem.defaultPack).toBeNull();
    expect(longItem.minStock).toBe(5);
  });

  it('restricts act.manageProducts strictly to manager, admin, and superadmin', () => {
    expect(DEFAULT_RBAC.superadmin['act.manageProducts']).toBe(true);
    expect(DEFAULT_RBAC.admin['act.manageProducts']).toBe(true);
    expect(DEFAULT_RBAC.manager['act.manageProducts']).toBe(true);
    expect(DEFAULT_RBAC.staff['act.manageProducts']).toBe(false);
    expect(DEFAULT_RBAC.viewer['act.manageProducts']).toBe(false);
    expect(DEFAULT_RBAC.guest['act.manageProducts']).toBe(false);
  });
});

