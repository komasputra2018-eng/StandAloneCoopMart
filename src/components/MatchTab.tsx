import React, { useMemo, useRef, useState } from 'react';
import { Banknote, CheckCircle2, Edit2, Plus, Sparkles, Trash2, Upload, Wallet } from 'lucide-react';
import type {
  BankStatementResult,
  DailyZReadSettlement,
  ReceiptRecord,
  VendingSaleRow,
} from '../types/app';
import {
  exportMatchExcel,
  runPaymentMatching,
  type MatchRunResult,
} from '../services/matchLogic';
import { aiSample } from '../services/ai';
import { prepareImageFile, preparePdfFile } from '../services/receiptLogic';
import { fmtD, fmtMoney, round2 } from '../services/storage';
import {
  classifyPaymentBucket,
  computeDailySalesTally,
  DAILY_REPORT_AI_PROMPT,
  isFailedSale,
  mergeDailySettlements,
  parseTabularDailyReportFile,
  settlementEffectiveNet,
  type ParsedDailyReportPreview,
} from '../services/vendingLogic';
import { DailyReportImportModal } from './DailyReportImportModal';
import {
  SortTh,
  cmpDate,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface MatchTabProps {
  receipts: ReceiptRecord[];
  statements: BankStatementResult[];
  vendingSales?: VendingSaleRow[];
  dailySettlements?: DailyZReadSettlement[];
  aiReady?: boolean;
  currency: string;
  canEdit?: boolean;
  canDelete?: boolean;
  canExport: boolean;
  onSaveSettlements?: (next: DailyZReadSettlement[], detail?: string) => Promise<void> | void;
  onGuardExport: () => boolean;
  onLogExport: (action: string, detail: string) => void;
}

type ReconSubTab = 'matching' | 'zread';

export const MatchTab: React.FC<MatchTabProps> = ({
  receipts,
  statements,
  vendingSales = [],
  dailySettlements = [],
  aiReady = false,
  currency,
  canEdit = true,
  canDelete = true,
  canExport,
  onSaveSettlements,
  onGuardExport,
  onLogExport,
}) => {
  const [subTab, setSubTab] = useState<ReconSubTab>('matching');
  const [beforeDays, setBeforeDays] = useState(3);
  const [afterDays, setAfterDays] = useState(14);
  const [result, setResult] = useState<MatchRunResult | null>(null);
  const [status, setStatus] = useState('');
  const [matchedSort, setMatchedSort] = useState<
    SortState<'kind' | 'supplier' | 'recDate' | 'bankDate' | 'desc' | 'amount' | 'dayDiff'> | null
  >(null);
  const [unRecSort, setUnRecSort] = useState<SortState<'date' | 'supplier' | 'total'> | null>(null);
  const [unDebSort, setUnDebSort] = useState<SortState<'date' | 'desc' | 'debit'> | null>(null);

  // Daily Z-Read Form & Separate Daily Report State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [zDate, setZDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [zCounter, setZCounter] = useState('Counter 1');
  const [zFloat, setZFloat] = useState('200.00');
  const [zReportedNet, setZReportedNet] = useState('');
  const [zPosCash, setZPosCash] = useState('');
  const [zPosQr, setZPosQr] = useState('');
  const [zPosCard, setZPosCard] = useState('');
  const [zPosOther, setZPosOther] = useState('');
  const [zBankedIn, setZBankedIn] = useState('');
  const [zNotes, setZNotes] = useState('');
  const [savingZ, setSavingZ] = useState(false);
  const [zStatus, setZStatus] = useState('');
  const [deleteArmedId, setDeleteArmedId] = useState<string | null>(null);
  const [dailyReportPreview, setDailyReportPreview] = useState<ParsedDailyReportPreview | null>(null);
  const [dailyReportBusy, setDailyReportBusy] = useState(false);
  const dailyReportInputRef = useRef<HTMLInputElement>(null);

  const counterOptions = useMemo(() => {
    const set = new Set<string>(['Counter 1', 'Counter 2', 'All Counters']);
    vendingSales.forEach((s) => {
      if (s.machine?.trim()) set.add(s.machine.trim());
    });
    dailySettlements.forEach((d) => {
      if (d.counter?.trim()) set.add(d.counter.trim());
    });
    return [...set].sort();
  }, [vendingSales, dailySettlements]);

  const recCount = useMemo(
    () =>
      receipts.filter(
        (r) =>
          r.status !== 'reading' &&
          r.status !== 'queued' &&
          r.d.docType !== 'credit_note' &&
          r.d.total != null &&
          r.d.total > 0,
      ).length,
    [receipts],
  );

  const debitCount = useMemo(
    () =>
      statements.reduce(
        (a, s) => a + s.txns.filter((t) => t.debit > 0).length,
        0,
      ),
    [statements],
  );

  const bankCashlessCredits = useMemo(() => {
    let total = 0;
    statements.forEach((s) => {
      s.txns.forEach((t) => {
        if ((t.credit || 0) <= 0) return;
        const txt = `${t.mnemonic} ${t.details.join(' ')} ${t.category || ''}`.toUpperCase();
        if (
          t.isQR ||
          /DUITNOW|QR|MERCHANT|CARD|TERMINAL|SETTLEMENT|MYDEBIT|VISA|MASTER|E-?WALLET|TNG|BOOST|GRAB/.test(txt)
        ) {
          total = round2(total + t.credit);
        }
      });
    });
    return total;
  }, [statements]);

  const settlementTotals = useMemo(() => {
    const posCash = round2(dailySettlements.reduce((a, d) => a + (d.posCashSales || 0), 0));
    const posQr = round2(dailySettlements.reduce((a, d) => a + (d.posQrSales || 0), 0));
    const posCard = round2(dailySettlements.reduce((a, d) => a + (d.posCardSales || 0), 0));
    const posOther = round2(dailySettlements.reduce((a, d) => a + (d.posOtherSales || 0), 0));
    const bankedIn = round2(dailySettlements.reduce((a, d) => a + (d.cashBankedIn || 0), 0));
    const cashVariance = round2(bankedIn - posCash);
    const totalCashlessZ = round2(posQr + posCard);
    return {
      count: dailySettlements.length,
      posCash,
      posQr,
      posCard,
      posOther,
      bankedIn,
      cashVariance,
      totalCashlessZ,
      cashlessBankVariance: round2(bankCashlessCredits - totalCashlessZ),
    };
  }, [dailySettlements, bankCashlessCredits]);

  const dailyTallyRows = useMemo(
    () => computeDailySalesTally(vendingSales, dailySettlements),
    [vendingSales, dailySettlements],
  );

  const tallyByDate = useMemo(
    () => new Map(dailyTallyRows.map((row) => [row.dateIso, row])),
    [dailyTallyRows],
  );

  const salesTallySummary = useMemo(() => {
    const itemTotal = round2(dailyTallyRows.reduce((a, r) => a + r.itemNetSales, 0));
    const reportTotal = round2(dailyTallyRows.reduce((a, r) => a + r.reportNetSales, 0));
    const salesDiff = round2(itemTotal - reportTotal);
    const tallyDays = dailyTallyRows.filter((r) => r.tallyStatus === 'TALLY').length;
    const mismatchDays = dailyTallyRows.filter((r) => r.tallyStatus === 'VARIANCE').length;
    const unpricedDays = dailyTallyRows.filter((r) => r.tallyStatus === 'UNPRICED').length;
    return { itemTotal, reportTotal, salesDiff, tallyDays, mismatchDays, unpricedDays };
  }, [dailyTallyRows]);

  const handleRun = () => {
    if (!recCount || !debitCount) {
      setStatus(
        'Load supplier invoices with totals and at least one bank statement first.',
      );
      setResult(null);
      return;
    }
    const res = runPaymentMatching(receipts, statements, beforeDays, afterDays);
    setResult(res);
    setStatus(
      `Matched ${res.matched.length} payment(s). ${res.unmatchedReceipts.length} invoice(s) and ${res.unmatchedDebits.length} bank debit(s) remain unmatched.`,
    );
  };

  const handleExport = async () => {
    if (!onGuardExport()) return;
    const matchRes: MatchRunResult = result || {
      matched: [],
      unmatchedReceipts: [],
      unmatchedDebits: [],
    };
    const fn = await exportMatchExcel(matchRes, dailySettlements, dailyTallyRows);
    onLogExport('Exported Bank & Cash Reconciliation (XLSX)', fn);
  };

  const handleAutoFillFromPos = () => {
    const matchingRows = vendingSales.filter((s) => {
      if (isFailedSale(s)) return false;
      if (zDate && s.dateIso !== zDate) return false;
      if (zCounter !== 'All Counters' && (s.machine || 'Counter 1').trim() !== zCounter) {
        return false;
      }
      return true;
    });
    if (matchingRows.length === 0) {
      setZStatus(`No valid imported POS rows found for ${zDate} (${zCounter}).`);
      return;
    }
    let cash = 0;
    let qr = 0;
    let card = 0;
    let other = 0;
    matchingRows.forEach((s) => {
      const amt = s.sales || 0;
      const bucket = classifyPaymentBucket(s.payment);
      if (bucket === 'qr') qr = round2(qr + amt);
      else if (bucket === 'card') card = round2(card + amt);
      else if (bucket === 'cash') cash = round2(cash + amt);
      else other = round2(other + amt);
    });
    const tot = round2(cash + qr + card + other);
    setZPosCash(cash.toFixed(2));
    setZPosQr(qr.toFixed(2));
    setZPosCard(card.toFixed(2));
    setZPosOther(other.toFixed(2));
    setZReportedNet(tot.toFixed(2));
    setZStatus(`Filled from ${matchingRows.length} POS row(s) on ${zDate}.`);
  };

  const handleDailyReportUpload = async (files: File[]) => {
    if (!canEdit || !files.length) return;
    const file = files[0];
    setZStatus('');

    if (/\.(?:xlsx|csv)$/i.test(file.name)) {
      setDailyReportBusy(true);
      try {
        const preview = await parseTabularDailyReportFile(file);
        if (preview.headers.length === 0 || preview.matrix.length <= preview.headerRowIndex + 1) {
          setZStatus(`No daily summary rows found inside "${file.name}".`);
          return;
        }
        setDailyReportPreview(preview);
      } catch (err: unknown) {
        setZStatus(err instanceof Error ? err.message : 'Unable to parse Daily Sales Report file.');
      } finally {
        setDailyReportBusy(false);
      }
      return;
    }

    if (/\.(?:pdf|png|jpe?g|webp)$/i.test(file.name)) {
      if (!aiReady) {
        setZStatus('AI reading is not configured yet for PDF/Image Daily Sales Reports. Upload .xlsx/.csv or configure Gemini in Admin & Settings.');
        return;
      }
      if (!onSaveSettlements) return;
      setDailyReportBusy(true);
      try {
        const images = /\.pdf$/i.test(file.name)
          ? (await preparePdfFile(file)).map((p) => p.blob)
          : [(await prepareImageFile(file)).blob];
        const res = await aiSample.json(DAILY_REPORT_AI_PROMPT, { images });
        const rawList = Array.isArray(res?.settlements) ? res.settlements : [];
        const parsed: DailyZReadSettlement[] = rawList
          .filter((x: any) => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.dateIso || '').trim()))
          .map((x: any, idx: number) => {
            const cash = round2(Math.max(0, Number(x.posCashSales) || 0));
            const qr = round2(Math.max(0, Number(x.posQrSales) || 0));
            const card = round2(Math.max(0, Number(x.posCardSales) || 0));
            const other = round2(Math.max(0, Number(x.posOtherSales) || 0));
            const net = round2(Math.max(0, Number(x.reportedNetSales) || cash + qr + card + other));
            return {
              id: `z_ai_${x.dateIso}_${idx}_${Date.now().toString(36)}`,
              dateIso: String(x.dateIso).trim(),
              counter: String(x.counter || 'Counter 1').trim() || 'Counter 1',
              openingFloat: round2(Math.max(0, Number(x.openingFloat) || 0)),
              reportedGrossSales: round2(Math.max(0, Number(x.reportedGrossSales) || 0)),
              reportedDiscount: round2(Math.max(0, Number(x.reportedDiscount) || 0)),
              reportedTax: round2(Math.max(0, Number(x.reportedTax) || 0)),
              reportedNetSales: net,
              posCashSales: cash,
              posQrSales: qr,
              posCardSales: card,
              posOtherSales: other,
              cashBankedIn: round2(Math.max(0, Number(x.cashBankedIn) || 0)),
              txnCount: Math.max(0, Math.round(Number(x.txnCount) || 0)),
              sourceFileName: file.name,
              notes: String(x.notes || '').trim(),
              recordedBy: '',
              updatedAt: new Date().toISOString(),
            };
          });
        if (!parsed.length) {
          setZStatus(`AI could not find dated Daily Sales summary figures in "${file.name}".`);
          return;
        }
        const merged = mergeDailySettlements(dailySettlements, parsed, true);
        await onSaveSettlements(
          merged,
          `Imported Daily Sales Report from ${file.name} (${parsed.length} day(s))`,
        );
        setZStatus(`Imported ${parsed.length} daily summary record(s) from "${file.name}" and checked tally.`);
      } catch (err: unknown) {
        setZStatus(err instanceof Error ? err.message : 'Failed to extract Daily Sales Report.');
      } finally {
        setDailyReportBusy(false);
      }
      return;
    }

    setZStatus('Supported Daily Sales Report formats: .xlsx, .csv, .pdf, .jpg, .png.');
  };

  const resetZForm = () => {
    setEditingId(null);
    setZDate(new Date().toISOString().slice(0, 10));
    setZCounter('Counter 1');
    setZFloat('200.00');
    setZReportedNet('');
    setZPosCash('');
    setZPosQr('');
    setZPosCard('');
    setZPosOther('');
    setZBankedIn('');
    setZNotes('');
  };

  const handleSaveZRead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !onSaveSettlements) return;
    if (!zDate) {
      setZStatus('Select a settlement date first.');
      return;
    }
    const num = (v: string) => {
      const n = parseFloat(v);
      return Number.isFinite(n) ? round2(n) : 0;
    };
    const existingRow = editingId ? dailySettlements.find((s) => s.id === editingId) : undefined;
    const posCash = num(zPosCash);
    const posQr = num(zPosQr);
    const posCard = num(zPosCard);
    const posOther = num(zPosOther);
    const tenderSum = round2(posCash + posQr + posCard + posOther);
    const typedNet = num(zReportedNet);
    const effectiveReportedNet = typedNet > 0 ? typedNet : tenderSum;

    const entry: DailyZReadSettlement = {
      ...(existingRow || {}),
      id: editingId || `z_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      dateIso: zDate,
      counter: zCounter.trim() || 'Counter 1',
      openingFloat: num(zFloat),
      ...(effectiveReportedNet > 0 ? { reportedNetSales: effectiveReportedNet } : {}),
      posCashSales: posCash,
      posQrSales: posQr,
      posCardSales: posCard,
      posOtherSales: posOther,
      cashBankedIn: num(zBankedIn),
      notes: zNotes.trim(),
      recordedBy: existingRow?.recordedBy || '',
      updatedAt: new Date().toISOString(),
    };
    const next = editingId
      ? dailySettlements.map((s) => (s.id === editingId ? entry : s))
      : [entry, ...dailySettlements];
    setSavingZ(true);
    setZStatus('');
    try {
      await onSaveSettlements(
        next,
        `${editingId ? 'Updated' : 'Logged'} Daily POS Z-Read for ${entry.dateIso} (${entry.counter})`,
      );
      resetZForm();
      setZStatus(`Saved Daily POS Z-Read for ${entry.dateIso}.`);
    } catch (err: unknown) {
      setZStatus(err instanceof Error ? err.message : 'Failed to save Z-Read.');
    } finally {
      setSavingZ(false);
    }
  };

  const handleDeleteZRead = async (id: string, dateIso: string) => {
    if (!canDelete || !onSaveSettlements) return;
    const next = dailySettlements.filter((s) => s.id !== id);
    await onSaveSettlements(next, `Deleted Daily POS Z-Read for ${dateIso}`);
    setDeleteArmedId(null);
    if (editingId === id) resetZForm();
  };

  const previewVariance = useMemo(() => {
    const posCash = parseFloat(zPosCash) || 0;
    const banked = parseFloat(zBankedIn) || 0;
    return round2(banked - posCash);
  }, [zPosCash, zBankedIn]);

  const sortedMatched = useMemo(
    () =>
      sortByState(result?.matched || [], matchedSort, {
        kind: (a, b) => cmpText(a.kind, b.kind),
        supplier: (a, b) =>
          cmpText(
            a.receipts.map((r) => r.d.supplier || r.name).join(', '),
            b.receipts.map((r) => r.d.supplier || r.name).join(', '),
          ),
        recDate: (a, b) =>
          cmpText(
            a.receipts.map((r) => r.d.date || '').join(', '),
            b.receipts.map((r) => r.d.date || '').join(', '),
          ),
        bankDate: (a, b) => cmpDate(a.bankTxn.date, b.bankTxn.date),
        desc: (a, b) =>
          cmpText(
            `${a.bankTxn.mnemonic} ${a.bankTxn.details.join(' ')}`,
            `${b.bankTxn.mnemonic} ${b.bankTxn.details.join(' ')}`,
          ),
        amount: (a, b) => cmpNum(a.amount, b.amount),
        dayDiff: (a, b) => cmpNum(a.dayDiff, b.dayDiff),
      }),
    [result, matchedSort],
  );

  const sortedUnmatchedReceipts = useMemo(
    () =>
      sortByState(result?.unmatchedReceipts || [], unRecSort, {
        date: (a, b) => cmpText(a.d.date, b.d.date),
        supplier: (a, b) => cmpText(a.d.supplier || a.name, b.d.supplier || b.name),
        total: (a, b) => cmpNum(a.d.total, b.d.total),
      }),
    [result, unRecSort],
  );

  const sortedUnmatchedDebits = useMemo(
    () =>
      sortByState(result?.unmatchedDebits || [], unDebSort, {
        date: (a, b) => cmpDate(a.date, b.date),
        desc: (a, b) =>
          cmpText(
            `${a.mnemonic} ${a.details.join(' ')}`,
            `${b.mnemonic} ${b.details.join(' ')}`,
          ),
        debit: (a, b) => cmpNum(a.debit, b.debit),
      }),
    [result, unDebSort],
  );

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1140px] mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-5 items-center">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">
              Bank &amp; Cash Reconciliation
            </h1>
            <p className="text-sm text-white/90 mt-1">
              Match supplier invoices to bank payouts and reconcile Daily POS Z-Reads, Cash Drawer banked-in totals, and QR/Card settlements.
            </p>
          </div>
          <dl className="grid grid-cols-2 md:grid-cols-1 gap-2 min-w-[220px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Invoices / Bank Debits</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {recCount} inv · {debitCount} debits
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Daily Z-Reads Logged</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {dailySettlements.length} day(s)
              </dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1140px] mx-auto px-4 py-6 pb-16 space-y-5">
        {/* Sub-tab Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-[var(--line)] bg-[var(--panel)] p-1 gap-1">
            <button
              type="button"
              onClick={() => setSubTab('matching')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                subTab === 'matching'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Supplier Invoice &amp; Bank Matching</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('zread')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                subTab === 'zread'
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Banknote className="w-4 h-4" />
              <span>Daily POS Z-Read &amp; Cash Drawer ({dailySettlements.length})</span>
            </button>
          </div>

          {(result || dailySettlements.length > 0) && (
            <button
              type="button"
              onClick={handleExport}
              disabled={!canExport}
              className="px-3.5 py-2 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
            >
              Download Reconciliation Excel (.xlsx)
            </button>
          )}
        </div>

        {subTab === 'matching' && (
          <div className="space-y-4">
            <p className="text-sm text-[var(--muted)] max-w-3xl">
              Matches supplier invoices (Supplier Receipts tab) to outgoing bank debits (Bank Statements tab) when amounts agree within the date window, including combined payments covering multiple invoices from the same supplier.
            </p>

            <div className="oh-panel rounded-xl p-4 flex flex-wrap items-center gap-2.5">
              <label htmlFor="x-before" className="text-sm font-semibold">
                Payment may come
              </label>
              <input
                id="x-before"
                type="number"
                min={0}
                max={120}
                value={beforeDays}
                onChange={(e) => setBeforeDays(Math.max(0, +e.target.value || 0))}
                className="w-20 px-2.5 py-1.5 rounded-lg oh-field text-sm tabular-nums"
              />
              <span className="text-xs text-[var(--muted)]">
                days before the invoice date, or up to
              </span>
              <input
                type="number"
                min={0}
                max={120}
                value={afterDays}
                onChange={(e) => setAfterDays(Math.max(0, +e.target.value || 0))}
                aria-label="Days after invoice date"
                className="w-20 px-2.5 py-1.5 rounded-lg oh-field text-sm tabular-nums"
              />
              <span className="text-xs text-[var(--muted)]">days after it.</span>

              <button
                type="button"
                onClick={handleRun}
                className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer ml-auto"
              >
                Run Match
              </button>
            </div>

            {status && <p className="text-sm text-[var(--muted)]">{status}</p>}

            {result && (
              <div className="space-y-6">
                <div>
                  <h2 className="font-display text-base font-semibold mb-2">
                    Matched supplier payments ({result.matched.length})
                  </h2>
                  <div className="oh-panel rounded-xl overflow-hidden">
                    <div className="overflow-auto max-h-[380px]">
                      <table className="w-full text-xs border-collapse tabular-nums">
                        <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                          <tr>
                            <SortTh label="Type" colKey="kind" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} />
                            <SortTh label="Supplier" colKey="supplier" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} />
                            <SortTh label="Invoice date(s)" colKey="recDate" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} />
                            <SortTh label="Bank date" colKey="bankDate" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} />
                            <SortTh label="Bank description" colKey="desc" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} />
                            <SortTh label={`Amount (${currency})`} colKey="amount" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                            <SortTh label="Days apart" colKey="dayDiff" sort={matchedSort} onSort={(k, d) => setMatchedSort((c) => toggleSortState(c, k, d))} align="right" />
                          </tr>
                        </thead>
                        <tbody>
                          {sortedMatched.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-6 text-center text-[var(--muted)]">
                                No matches found inside this date window.
                              </td>
                            </tr>
                          ) : (
                            sortedMatched.map((m) => (
                              <tr key={m.id} className="border-b border-[var(--line)]">
                                <td className="py-2 px-3 font-medium text-[var(--ok)]">
                                  {m.kind}
                                </td>
                                <td className="py-2 px-3">
                                  {m.receipts.map((r) => r.d.supplier || r.name).join(', ')}
                                </td>
                                <td className="py-2 px-3 font-mono-num">
                                  {m.receipts.map((r) => r.d.date || '—').join(', ')}
                                </td>
                                <td className="py-2 px-3 font-mono-num">
                                  {fmtD(new Date(m.bankTxn.date))}
                                </td>
                                <td className="py-2 px-3">
                                  {m.bankTxn.mnemonic} {m.bankTxn.details.join(' ')}
                                </td>
                                <td className="py-2 px-3 text-right font-semibold">
                                  {fmtMoney(m.amount)}
                                </td>
                                <td className="py-2 px-3 text-right">{m.dayDiff}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  <div>
                    <h2 className="font-display text-base font-semibold mb-2">
                      Unmatched supplier invoices ({result.unmatchedReceipts.length})
                    </h2>
                    <div className="oh-panel rounded-xl overflow-hidden">
                      <div className="overflow-auto max-h-[340px]">
                        <table className="w-full text-xs border-collapse tabular-nums">
                          <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                            <tr>
                              <SortTh label="Date" colKey="date" sort={unRecSort} onSort={(k, d) => setUnRecSort((c) => toggleSortState(c, k, d))} />
                              <SortTh label="Supplier" colKey="supplier" sort={unRecSort} onSort={(k, d) => setUnRecSort((c) => toggleSortState(c, k, d))} />
                              <SortTh label={`Total (${currency})`} colKey="total" sort={unRecSort} onSort={(k, d) => setUnRecSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                            </tr>
                          </thead>
                          <tbody>
                            {sortedUnmatchedReceipts.length === 0 ? (
                              <tr>
                                <td colSpan={3} className="py-5 text-center text-[var(--muted)]">
                                  All invoices matched!
                                </td>
                              </tr>
                            ) : (
                              sortedUnmatchedReceipts.map((r) => (
                                <tr key={r.id} className="border-b border-[var(--line)]">
                                  <td className="py-2 px-3 font-mono-num">{r.d.date || '—'}</td>
                                  <td className="py-2 px-3">{r.d.supplier || r.name}</td>
                                  <td className="py-2 px-3 text-right font-semibold">
                                    {fmtMoney(r.d.total)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  <div>
                    <h2 className="font-display text-base font-semibold mb-2">
                      Unmatched bank debits ({result.unmatchedDebits.length})
                    </h2>
                    <div className="oh-panel rounded-xl overflow-hidden">
                      <div className="overflow-auto max-h-[340px]">
                        <table className="w-full text-xs border-collapse tabular-nums">
                          <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                            <tr>
                              <SortTh label="Date" colKey="date" sort={unDebSort} onSort={(k, d) => setUnDebSort((c) => toggleSortState(c, k, d))} />
                              <SortTh label="Description" colKey="desc" sort={unDebSort} onSort={(k, d) => setUnDebSort((c) => toggleSortState(c, k, d))} />
                              <SortTh label={`Debit (${currency})`} colKey="debit" sort={unDebSort} onSort={(k, d) => setUnDebSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                            </tr>
                          </thead>
                          <tbody>
                            {sortedUnmatchedDebits.length === 0 ? (
                              <tr>
                                <td colSpan={3} className="py-5 text-center text-[var(--muted)]">
                                  All debits matched!
                                </td>
                              </tr>
                            ) : (
                              sortedUnmatchedDebits.map((t, i) => (
                                <tr key={i} className="border-b border-[var(--line)]">
                                  <td className="py-2 px-3 font-mono-num">
                                    {fmtD(new Date(t.date))}
                                  </td>
                                  <td className="py-2 px-3">
                                    {t.mnemonic} {t.details.join(' ')}
                                  </td>
                                  <td className="py-2 px-3 text-right font-semibold">
                                    {fmtMoney(t.debit)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {subTab === 'zread' && (
          <div className="space-y-5">
            {/* Z-Read & Tally Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="oh-panel rounded-xl p-4">
                <div className="text-xs text-[var(--muted)]">POS Z-Read Cash Sales</div>
                <div className="text-xl font-bold tabular-nums mt-1">
                  {currency} {fmtMoney(settlementTotals.posCash)}
                </div>
                <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
                  {settlementTotals.count} Z-Read session(s)
                </div>
              </div>
              <div className="oh-panel rounded-xl p-4">
                <div className="text-xs text-[var(--muted)]">Actual Cash Banked-In</div>
                <div className="text-xl font-bold tabular-nums mt-1 text-[var(--accent)]">
                  {currency} {fmtMoney(settlementTotals.bankedIn)}
                </div>
                <div className="text-xs text-[var(--muted)] mt-0.5">
                  Deposited / counted cash
                </div>
              </div>
              <div className="oh-panel rounded-xl p-4">
                <div className="text-xs text-[var(--muted)]">Net Cash Short / Over</div>
                <div
                  className={`text-xl font-bold tabular-nums mt-1 ${
                    Math.abs(settlementTotals.cashVariance) <= 0.5
                      ? 'text-[var(--ok)]'
                      : settlementTotals.cashVariance < 0
                        ? 'text-[var(--bad)]'
                        : 'text-[var(--warn)]'
                  }`}
                >
                  {settlementTotals.cashVariance >= 0 ? '+' : ''}
                  {currency} {fmtMoney(settlementTotals.cashVariance)}
                </div>
                <div className="text-xs text-[var(--muted)] mt-0.5">
                  {Math.abs(settlementTotals.cashVariance) <= 0.5
                    ? 'Balanced drawer'
                    : settlementTotals.cashVariance < 0
                      ? 'Cash shortage flagged'
                      : 'Cash overage'}
                </div>
              </div>
              <div className="oh-panel rounded-xl p-4">
                <div className="text-xs text-[var(--muted)]">POS QR/Card vs Bank Credits</div>
                <div className="text-xl font-bold tabular-nums mt-1">
                  {currency} {fmtMoney(settlementTotals.totalCashlessZ)}
                </div>
                <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
                  Bank credits: {fmtMoney(bankCashlessCredits)} (
                  {settlementTotals.cashlessBankVariance >= 0 ? '+' : ''}
                  {fmtMoney(settlementTotals.cashlessBankVariance)})
                </div>
              </div>
              <div className="oh-panel rounded-xl p-4">
                <div className="text-xs text-[var(--muted)]">Itemised POS vs Daily Report</div>
                <div
                  className={`text-xl font-bold tabular-nums mt-1 ${
                    salesTallySummary.unpricedDays > 0
                      ? 'text-[var(--warn)]'
                      : Math.abs(salesTallySummary.salesDiff) <= 0.1 &&
                          salesTallySummary.reportTotal > 0
                        ? 'text-[var(--ok)]'
                        : 'text-[var(--bad)]'
                  }`}
                >
                  {salesTallySummary.salesDiff >= 0 ? '+' : ''}
                  {currency} {fmtMoney(salesTallySummary.salesDiff)}
                </div>
                <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
                  Items {fmtMoney(salesTallySummary.itemTotal)} vs Report {fmtMoney(salesTallySummary.reportTotal)}
                </div>
              </div>
            </div>

            {/* Log / Edit Z-Read & Upload Separate Daily Sales Report */}
            {canEdit && (
              <form onSubmit={handleSaveZRead} className="oh-panel rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                      <Wallet className="w-4 h-4 text-[var(--accent)]" />
                      <span>
                        {editingId
                          ? 'Edit Daily POS Z-Read Settlement'
                          : 'Log or Import Daily Sales Report & Cash Bank-In'}
                      </span>
                    </h2>
                    <p className="text-xs text-[var(--muted)] mt-0.5">
                      Upload a separate Daily Sales Report / Z-Read file (.xlsx, .csv, .pdf, .jpg) or enter totals manually to verify against imported item sales and cash banked-in.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      ref={dailyReportInputRef}
                      type="file"
                      accept=".xlsx,.csv,.pdf,.jpg,.jpeg,.png,.webp"
                      onChange={(e) => {
                        const files = [...(e.target.files || [])];
                        e.target.value = '';
                        if (files.length) void handleDailyReportUpload(files);
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={dailyReportBusy}
                      onClick={() => dailyReportInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {dailyReportBusy ? 'Reading File…' : 'Upload Separate Daily Sales Report'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handleAutoFillFromPos}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Auto-fill from Imported POS Sales</span>
                    </button>
                    {editingId && (
                      <button
                        type="button"
                        onClick={resetZForm}
                        className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                      >
                        Cancel Edit
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      Settlement Date
                    </label>
                    <input
                      type="date"
                      value={zDate}
                      onChange={(e) => setZDate(e.target.value)}
                      required
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      Counter / Terminal
                    </label>
                    <select
                      value={zCounter}
                      onChange={(e) => setZCounter(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field"
                    >
                      {counterOptions.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      Daily Report Net Sales ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zReportedNet}
                      onChange={(e) => setZReportedNet(e.target.value)}
                      placeholder="Auto sum if blank"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      Opening Drawer Float ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zFloat}
                      onChange={(e) => setZFloat(e.target.value)}
                      placeholder="200.00"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      Actual Cash Banked-In ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zBankedIn}
                      onChange={(e) => setZBankedIn(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num font-semibold"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      POS Z-Read: Cash ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zPosCash}
                      onChange={(e) => setZPosCash(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      POS Z-Read: QR / DuitNow ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zPosQr}
                      onChange={(e) => setZPosQr(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      POS Z-Read: Card / E-Wallet ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zPosCard}
                      onChange={(e) => setZPosCard(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--muted)] mb-1">
                      POS Z-Read: Other ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={zPosOther}
                      onChange={(e) => setZPosOther(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 rounded-lg oh-field font-mono-num"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <input
                    type="text"
                    value={zNotes}
                    onChange={(e) => setZNotes(e.target.value)}
                    placeholder="Cashier / bank slip / discrepancy notes (optional)"
                    className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg oh-field text-xs"
                  />
                  <div className="flex items-center gap-3 text-xs">
                    <span className="text-[var(--muted)]">
                      Cash Short/Over:{' '}
                      <strong
                        className={`font-mono-num ${
                          Math.abs(previewVariance) <= 0.5
                            ? 'text-[var(--ok)]'
                            : previewVariance < 0
                              ? 'text-[var(--bad)]'
                              : 'text-[var(--warn)]'
                        }`}
                      >
                        {previewVariance >= 0 ? '+' : ''}
                        {currency} {fmtMoney(previewVariance)}
                      </strong>
                    </span>
                    <button
                      type="submit"
                      disabled={savingZ || !onSaveSettlements}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{savingZ ? 'Saving…' : editingId ? 'Update Z-Read' : 'Save Z-Read'}</span>
                    </button>
                  </div>
                </div>

                {zStatus && <p className="text-xs text-[var(--accent)] font-medium">{zStatus}</p>}
              </form>
            )}

            {/* Z-Read Ledger Table */}
            <div className="oh-panel rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold">
                  Daily POS Settlement, Report Tally &amp; Cash Bank-In Log ({dailySettlements.length})
                </h2>
                <span className="text-[11px] text-[var(--muted)]">
                  Tally verified against imported itemised POS sales by date
                </span>
              </div>
              <div className="overflow-auto max-h-[420px]">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                    <tr>
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Counter</th>
                      <th className="py-2 px-3 text-right">Report Net</th>
                      <th className="py-2 px-3 text-right">Itemised POS</th>
                      <th className="py-2 px-3 text-center">Tally</th>
                      <th className="py-2 px-3 text-right">POS Cash</th>
                      <th className="py-2 px-3 text-right">Banked-In</th>
                      <th className="py-2 px-3 text-right">Short / Over</th>
                      <th className="py-2 px-3 text-right">QR / Card</th>
                      <th className="py-2 px-3">Source / Notes</th>
                      {(canEdit || canDelete) && <th className="py-2 px-3 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {dailySettlements.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="py-6 text-center text-[var(--muted)]">
                          No Daily POS Z-Reads or Daily Sales Reports imported yet. Upload a separate Daily Sales Report or log counter settlements above.
                        </td>
                      </tr>
                    ) : (
                      dailySettlements
                        .slice()
                        .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
                        .map((row) => {
                          const variance = round2((row.cashBankedIn || 0) - (row.posCashSales || 0));
                          const reportNet = settlementEffectiveNet(row);
                          const cashless = round2((row.posQrSales || 0) + (row.posCardSales || 0) + (row.posOtherSales || 0));
                          const dayTally = tallyByDate.get(row.dateIso);
                          return (
                            <tr key={row.id} className="border-t border-[var(--line)] hover:bg-[var(--field)]/45">
                              <td className="py-2 px-3 font-mono-num font-semibold">{row.dateIso}</td>
                              <td className="py-2 px-3">{row.counter}</td>
                              <td className="py-2 px-3 text-right font-semibold">{fmtMoney(reportNet)}</td>
                              <td className="py-2 px-3 text-right">
                                {dayTally && dayTally.itemRowCount > 0 ? fmtMoney(dayTally.itemNetSales) : '—'}
                              </td>
                              <td className="py-2 px-3 text-center">
                                {!dayTally || dayTally.itemRowCount === 0 ? (
                                  <span className="text-[11px] text-[var(--muted)]">No item log</span>
                                ) : dayTally.tallyStatus === 'TALLY' ? (
                                  <span className="inline-block px-1.5 py-0.5 rounded bg-[var(--okbg)] text-[var(--ok)] text-[10px] font-semibold">
                                    TALLY ✓
                                  </span>
                                ) : dayTally.tallyStatus === 'UNPRICED' ? (
                                  <span className="inline-block px-1.5 py-0.5 rounded bg-[var(--warnbg)] text-[var(--warn)] text-[10px] font-semibold">
                                    NEEDS PRICES
                                  </span>
                                ) : (
                                  <span className="inline-block px-1.5 py-0.5 rounded bg-[var(--badbg)] text-[var(--bad)] text-[10px] font-semibold">
                                    {dayTally.salesDiff >= 0 ? '+' : ''}
                                    {fmtMoney(dayTally.salesDiff)}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right">{fmtMoney(row.posCashSales)}</td>
                              <td className="py-2 px-3 text-right font-semibold">
                                {fmtMoney(row.cashBankedIn)}
                              </td>
                              <td
                                className={`py-2 px-3 text-right font-semibold ${
                                  Math.abs(variance) <= 0.5
                                    ? 'text-[var(--ok)]'
                                    : variance < 0
                                      ? 'text-[var(--bad)]'
                                      : 'text-[var(--warn)]'
                                }`}
                              >
                                {variance >= 0 ? '+' : ''}
                                {fmtMoney(variance)}
                              </td>
                              <td className="py-2 px-3 text-right">{fmtMoney(cashless)}</td>
                              <td className="py-2 px-3 text-[var(--muted)] max-w-[190px] truncate" title={row.sourceFileName || row.notes || ''}>
                                {row.sourceFileName ? `[${row.sourceFileName}] ` : ''}
                                {row.notes || (!row.sourceFileName ? '—' : '')}
                              </td>
                              {(canEdit || canDelete) && (
                                <td className="py-2 px-3 text-right">
                                  <div className="inline-flex items-center gap-1">
                                    {canEdit && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingId(row.id);
                                          setZDate(row.dateIso);
                                          setZCounter(row.counter || 'Counter 1');
                                          setZFloat(String(row.openingFloat || 0));
                                          setZReportedNet(String(settlementEffectiveNet(row) || ''));
                                          setZPosCash(String(row.posCashSales || 0));
                                          setZPosQr(String(row.posQrSales || 0));
                                          setZPosCard(String(row.posCardSales || 0));
                                          setZPosOther(String(row.posOtherSales || 0));
                                          setZBankedIn(String(row.cashBankedIn || 0));
                                          setZNotes(row.notes || '');
                                        }}
                                        className="p-1 rounded hover:bg-[var(--field)] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                                        title="Edit settlement"
                                      >
                                        <Edit2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    {canDelete && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (deleteArmedId === row.id) {
                                            handleDeleteZRead(row.id, row.dateIso);
                                          } else {
                                            setDeleteArmedId(row.id);
                                            setTimeout(
                                              () =>
                                                setDeleteArmedId((cur) =>
                                                  cur === row.id ? null : cur,
                                                ),
                                              4000,
                                            );
                                          }
                                        }}
                                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] cursor-pointer ${
                                          deleteArmedId === row.id
                                            ? 'oh-btn-danger'
                                            : 'text-[var(--muted)] hover:text-[var(--bad)]'
                                        }`}
                                        title="Delete settlement"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        {deleteArmedId === row.id && <span>Confirm</span>}
                                      </button>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {dailyReportPreview && (
        <DailyReportImportModal
          preview={dailyReportPreview}
          currency={currency}
          saving={dailyReportBusy}
          onClose={() => setDailyReportPreview(null)}
          onImport={async (rows, replaceSame) => {
            if (!onSaveSettlements) return;
            const merged = mergeDailySettlements(dailySettlements, rows, replaceSame);
            setDailyReportBusy(true);
            try {
              await onSaveSettlements(
                merged,
                `Imported Daily Sales Report "${dailyReportPreview.fileName}" (${rows.length} day(s))`,
              );
              setZStatus(
                `Imported ${rows.length} daily summary row(s) from "${dailyReportPreview.fileName}" and updated tally verification.`,
              );
              setDailyReportPreview(null);
            } finally {
              setDailyReportBusy(false);
            }
          }}
        />
      )}
    </section>
  );
};
