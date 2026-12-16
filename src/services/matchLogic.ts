import type {
  BankStatementResult,
  BankTxn,
  DailyZReadSettlement,
  ReceiptRecord,
} from '../types/app';
import { settlementEffectiveNet, type DailySalesTallyRow } from './vendingLogic';
import {
  buildXlsx,
  fmtD,
  near,
  round2,
  triggerDownload,
  type ExcelSheetSpec,
  type SheetCell,
} from './storage';

export interface MatchedPair {
  id: string;
  kind: 'Single' | 'Combined batch';
  receipts: ReceiptRecord[];
  bankTxn: BankTxn & { source: string };
  amount: number;
  dayDiff: number;
}

export interface MatchRunResult {
  matched: MatchedPair[];
  unmatchedReceipts: ReceiptRecord[];
  unmatchedDebits: (BankTxn & { source: string })[];
}

const isoToUtcMs = (iso: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
};

const dayDiffBetween = (receiptIso: string, txnDate: Date): number | null => {
  const rms = isoToUtcMs(receiptIso);
  if (rms == null) return null;
  const tms = Date.UTC(
    txnDate.getUTCFullYear(),
    txnDate.getUTCMonth(),
    txnDate.getUTCDate(),
  );
  return Math.round((tms - rms) / 86400000);
};

export function runPaymentMatching(
  receipts: ReceiptRecord[],
  statements: BankStatementResult[],
  beforeDays: number,
  afterDays: number,
): MatchRunResult {
  const usableRecs = receipts.filter(
    (r) =>
      r.status !== 'reading' &&
      r.status !== 'queued' &&
      r.d.docType !== 'credit_note' &&
      r.d.total != null &&
      r.d.total > 0,
  );
  const debits: (BankTxn & { source: string })[] = statements.flatMap((s) =>
    s.txns
      .filter((t) => t.debit > 0)
      .map((t) => ({ ...t, source: s.name })),
  );

  const usedRecIds = new Set<number>();
  const usedDebitIdx = new Set<number>();
  const matched: MatchedPair[] = [];

  // Pass 1: 1-to-1 exact amount inside date window (preferring smallest |dayDiff| and supplier name hint)
  usableRecs.forEach((r) => {
    const tot = r.d.total!;
    let bestIdx = -1;
    let bestScore = Infinity;

    debits.forEach((t, idx) => {
      if (usedDebitIdx.has(idx)) return;
      if (!near(t.debit, tot)) return;
      const dd = r.d.date ? dayDiffBetween(r.d.date, new Date(t.date)) : 0;
      if (dd === null) return;
      if (dd < -beforeDays || dd > afterDays) return;

      const supWords = (r.d.supplier || '')
        .toUpperCase()
        .split(/\s+/)
        .filter((w) => w.length >= 3);
      const bankText = `${t.mnemonic} ${t.details.join(' ')}`.toUpperCase();
      const nameHit = supWords.some((w) => bankText.includes(w)) ? -5 : 0;
      const score = Math.abs(dd) + nameHit;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    if (bestIdx >= 0) {
      usedRecIds.add(r.id);
      usedDebitIdx.add(bestIdx);
      const t = debits[bestIdx];
      const dd = r.d.date ? dayDiffBetween(r.d.date, new Date(t.date)) || 0 : 0;
      matched.push({
        id: `m1_${r.id}_${bestIdx}`,
        kind: 'Single',
        receipts: [r],
        bankTxn: t,
        amount: tot,
        dayDiff: dd,
      });
    }
  });

  // Pass 2: Combined same-supplier receipts paid in one bank debit
  const remBySupplier = new Map<string, ReceiptRecord[]>();
  usableRecs.forEach((r) => {
    if (usedRecIds.has(r.id)) return;
    const key = (r.d.supplier || '(unknown)').toUpperCase().trim();
    const arr = remBySupplier.get(key) || [];
    arr.push(r);
    remBySupplier.set(key, arr);
  });

  debits.forEach((t, idx) => {
    if (usedDebitIdx.has(idx)) return;
    for (const [, group] of remBySupplier.entries()) {
      const avail = group.filter((r) => !usedRecIds.has(r.id));
      if (avail.length < 2) continue;
      // Filter to receipts within window of this bank debit
      const inWin = avail.filter((r) => {
        if (!r.d.date) return true;
        const dd = dayDiffBetween(r.d.date, new Date(t.date));
        return dd !== null && dd >= -beforeDays && dd <= afterDays;
      });
      if (inWin.length < 2) continue;

      // Subset sum search (capped at first 14 items to stay instant)
      const slice = inWin.slice(0, 14);
      let found: ReceiptRecord[] | null = null;
      const dfs = (start: number, sum: number, picked: ReceiptRecord[]) => {
        if (found) return;
        if (picked.length >= 2 && near(round2(sum), t.debit)) {
          found = picked.slice();
          return;
        }
        if (sum > t.debit + 0.01) return;
        for (let i = start; i < slice.length; i++) {
          picked.push(slice[i]);
          dfs(i + 1, sum + (slice[i].d.total || 0), picked);
          picked.pop();
        }
      };
      dfs(0, 0, []);

      if (found) {
        const picked = found as ReceiptRecord[];
        picked.forEach((r) => usedRecIds.add(r.id));
        usedDebitIdx.add(idx);
        const dd = picked[0].d.date
          ? dayDiffBetween(picked[0].d.date, new Date(t.date)) || 0
          : 0;
        matched.push({
          id: `mN_${idx}`,
          kind: 'Combined batch',
          receipts: picked,
          bankTxn: t,
          amount: t.debit,
          dayDiff: dd,
        });
        break;
      }
    }
  });

  const unmatchedReceipts = usableRecs.filter((r) => !usedRecIds.has(r.id));
  const unmatchedDebits = debits.filter((_, idx) => !usedDebitIdx.has(idx));

  return { matched, unmatchedReceipts, unmatchedDebits };
}

export async function exportMatchExcel(
  res: MatchRunResult,
  settlements: DailyZReadSettlement[] = [],
  dailyTallyRows: DailySalesTallyRow[] = [],
): Promise<string> {
  const mHead: SheetCell[] = [
    'Match Type',
    'Supplier',
    'Receipt Date(s)',
    'Receipt No(s)',
    'Bank Date',
    'Bank Description',
    'Amount (RM)',
    'Days Apart',
    'Statement File',
  ];
  const mRows: SheetCell[][] = res.matched.map((m) => [
    m.kind,
    m.receipts.map((r) => r.d.supplier || r.name).join(', '),
    m.receipts.map((r) => r.d.date || '—').join(', '),
    m.receipts.map((r) => r.d.receiptNo || r.name).join(', '),
    fmtD(new Date(m.bankTxn.date)),
    `${m.bankTxn.mnemonic} ${m.bankTxn.details.join(' ')}`.trim(),
    m.amount,
    m.dayDiff,
    m.bankTxn.source,
  ]);

  const urHead: SheetCell[] = ['Date', 'Supplier', 'Receipt No', 'Total (RM)', 'File'];
  const urRows: SheetCell[][] = res.unmatchedReceipts.map((r) => [
    r.d.date || '',
    r.d.supplier,
    r.d.receiptNo,
    r.d.total ?? 0,
    r.name,
  ]);

  const udHead: SheetCell[] = ['Date', 'Type', 'Details', 'Debit (RM)', 'Statement File'];
  const udRows: SheetCell[][] = res.unmatchedDebits.map((t) => [
    fmtD(new Date(t.date)),
    t.mnemonic,
    t.details.join(' '),
    t.debit,
    t.source,
  ]);

  const zHead: SheetCell[] = [
    'Date',
    'Counter',
    'Opening Float (RM)',
    'Reported Daily Net (RM)',
    'POS Cash Sales (RM)',
    'Expected Cash Bank-In (RM)',
    'Actual Cash Banked-In (RM)',
    'Cash Short/Over (RM)',
    'POS QR / DuitNow (RM)',
    'POS Card / E-Wallet (RM)',
    'POS Other (RM)',
    'Source File',
    'Notes',
  ];
  const zRows: SheetCell[][] = settlements
    .slice()
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
    .map((s) => {
      const expectedBankIn = round2(s.posCashSales || 0);
      const variance = round2((s.cashBankedIn || 0) - expectedBankIn);
      return [
        s.dateIso,
        s.counter,
        s.openingFloat,
        settlementEffectiveNet(s),
        s.posCashSales,
        expectedBankIn,
        s.cashBankedIn,
        variance,
        s.posQrSales,
        s.posCardSales,
        s.posOtherSales,
        s.sourceFileName || 'Manual Entry',
        s.notes,
      ];
    });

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
      name: 'Matched Invoices',
      rows: [mHead, ...mRows],
      widths: [16, 28, 18, 22, 13, 38, 14, 12, 26],
      fmts: { 6: '#,##0.00' },
      freeze: 1,
    },
    {
      name: 'Unmatched Receipts',
      rows: [urHead, ...urRows],
      widths: [13, 28, 22, 14, 28],
      fmts: { 3: '#,##0.00' },
      freeze: 1,
    },
    {
      name: 'Unmatched Bank Debits',
      rows: [udHead, ...udRows],
      widths: [13, 22, 42, 14, 28],
      fmts: { 3: '#,##0.00' },
      freeze: 1,
    },
    ...(zRows.length > 0
      ? [
          {
            name: 'Daily Z-Read Cash Drawer',
            rows: [zHead, ...zRows],
            widths: [13, 18, 16, 20, 18, 20, 20, 18, 18, 18, 16, 24, 30],
            fmts: {
              2: '#,##0.00',
              3: '#,##0.00',
              4: '#,##0.00',
              5: '#,##0.00',
              6: '#,##0.00',
              7: '#,##0.00',
              8: '#,##0.00',
              9: '#,##0.00',
              10: '#,##0.00',
            },
            freeze: 1,
          } as ExcelSheetSpec,
        ]
      : []),
    ...(tallyRows.length > 0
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
          } as ExcelSheetSpec,
        ]
      : []),
  ];
  const fn = `Bank-Cash-Reconciliation_${new Date().toISOString().slice(0, 10)}.xlsx`;
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}
