import React, { useMemo, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, X } from 'lucide-react';
import type { DailyReportColumnMap, DailyZReadSettlement } from '../types/app';
import {
  applyDailyReportMapping,
  settlementEffectiveNet,
  type ParsedDailyReportPreview,
} from '../services/vendingLogic';
import { fmtMoney, round2 } from '../services/storage';

interface DailyReportImportModalProps {
  preview: ParsedDailyReportPreview;
  currency: string;
  saving?: boolean;
  onImport: (
    rows: DailyZReadSettlement[],
    replaceSameDateCounter: boolean,
  ) => Promise<void> | void;
  onClose: () => void;
}

export const DailyReportImportModal: React.FC<DailyReportImportModalProps> = ({
  preview,
  currency,
  saving = false,
  onImport,
  onClose,
}) => {
  const [colMap, setColMap] = useState<DailyReportColumnMap>(preview.suggestedMap);
  const [defaultCounter, setDefaultCounter] = useState('Counter 1');
  const [replaceSame, setReplaceSame] = useState(true);
  const [errMsg, setErrMsg] = useState('');

  const parsedRows = useMemo(
    () =>
      applyDailyReportMapping({
        fileName: preview.fileName,
        headers: preview.headers,
        headerRowIndex: preview.headerRowIndex,
        matrix: preview.matrix,
        columnMap: colMap,
        defaultCounter,
      }),
    [preview, colMap, defaultCounter],
  );

  const parsedSummary = useMemo(() => {
    const netTotal = round2(parsedRows.reduce((a, r) => a + settlementEffectiveNet(r), 0));
    const cash = round2(parsedRows.reduce((a, r) => a + (r.posCashSales || 0), 0));
    const qr = round2(parsedRows.reduce((a, r) => a + (r.posQrSales || 0), 0));
    const card = round2(parsedRows.reduce((a, r) => a + (r.posCardSales || 0), 0));
    const other = round2(parsedRows.reduce((a, r) => a + (r.posOtherSales || 0), 0));
    const tenderTotal = round2(cash + qr + card + other);
    const tenderDiff = tenderTotal > 0 && netTotal > 0 ? round2(tenderTotal - netTotal) : 0;
    return { netTotal, cash, qr, card, other, tenderTotal, tenderDiff };
  }, [parsedRows]);

  const colOpts = (
    <>
      <option value="">— Not in file —</option>
      {preview.headers.map((h) => (
        <option key={h} value={h}>
          {h}
        </option>
      ))}
    </>
  );

  const fieldDefs: Array<{ key: keyof DailyReportColumnMap; label: string }> = [
    { key: 'dateCol', label: 'Report Date *' },
    { key: 'counterCol', label: 'Counter / Outlet' },
    { key: 'netSalesCol', label: 'Net / Total Sales *' },
    { key: 'grossSalesCol', label: 'Gross Sales' },
    { key: 'discountCol', label: 'Discount' },
    { key: 'taxCol', label: 'Tax / SST' },
    { key: 'cashCol', label: 'Cash Sales' },
    { key: 'qrCol', label: 'QR / DuitNow / E-Wallet' },
    { key: 'cardCol', label: 'Card Sales' },
    { key: 'otherCol', label: 'Other / Vouchers' },
    { key: 'bankedInCol', label: 'Actual Cash Banked-In' },
    { key: 'floatCol', label: 'Opening Float' },
    { key: 'txnCountCol', label: 'Bill / Txn Count' },
    { key: 'notesCol', label: 'Notes' },
  ];

  const handleConfirm = async () => {
    if (parsedRows.length === 0) {
      setErrMsg('No valid daily sales summary rows detected with the current column mapping.');
      return;
    }
    setErrMsg('');
    try {
      await onImport(parsedRows, replaceSame);
    } catch (err: unknown) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to import Daily Sales Report.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import separate daily sales report"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="oh-panel rounded-2xl w-[min(96vw,1000px)] max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[var(--line)] flex items-start justify-between gap-3 shrink-0">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[var(--accent)]" />
              <span>Map Separate Daily Sales Report — {preview.fileName}</span>
            </h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {preview.verticalSummaryConverted
                ? 'Detected a vertical single-day summary sheet and normalized fields automatically.'
                : `${preview.matrix.length - preview.headerRowIndex - 1} data row(s) detected in file.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close daily report mapper"
            className="text-[var(--muted)] hover:text-[var(--ink)] p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1 min-h-0">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--field)]/45 p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <div className="text-[11px] text-[var(--muted)]">Days Parsed</div>
                <div className="text-sm font-bold tabular-nums">{parsedRows.length}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--muted)]">Reported Net Sales</div>
                <div className="text-sm font-bold tabular-nums text-[var(--accent)]">
                  {currency} {fmtMoney(parsedSummary.netTotal)}
                </div>
              </div>
              {parsedSummary.tenderTotal > 0 && (
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Tender Sum (Cash+QR+Card)</div>
                  <div className="text-sm font-bold tabular-nums">
                    {currency} {fmtMoney(parsedSummary.tenderTotal)}{' '}
                    <span
                      className={
                        Math.abs(parsedSummary.tenderDiff) <= 0.1
                          ? 'text-[var(--ok)] font-semibold'
                          : 'text-[var(--bad)] font-semibold'
                      }
                    >
                      (
                      {Math.abs(parsedSummary.tenderDiff) <= 0.1
                        ? 'Balanced'
                        : `${parsedSummary.tenderDiff >= 0 ? '+' : ''}${fmtMoney(parsedSummary.tenderDiff)}`}
                      )
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1">Default Counter</label>
              <input
                value={defaultCounter}
                onChange={(e) => setDefaultCounter(e.target.value)}
                placeholder="Counter 1"
                className="w-36 px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {fieldDefs.map((fd) => (
              <div key={fd.key}>
                <label className="block text-[11px] font-semibold text-[var(--muted)] mb-1">
                  {fd.label}
                </label>
                <select
                  value={colMap[fd.key] || ''}
                  onChange={(e) =>
                    setColMap((prev) => ({ ...prev, [fd.key]: e.target.value }))
                  }
                  className="w-full px-2 py-1.5 rounded-lg oh-field text-xs"
                >
                  {colOpts}
                </select>
              </div>
            ))}
          </div>

          {parsedRows.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-[var(--muted)] mb-1.5">
                Parsed Daily Summary Preview ({Math.min(8, parsedRows.length)} of {parsedRows.length})
              </div>
              <div className="border border-[var(--line)] rounded-xl overflow-x-auto">
                <table className="w-full text-[11px] border-collapse tabular-nums">
                  <thead className="bg-[var(--accent2)] text-white text-left">
                    <tr>
                      <th className="py-1.5 px-2.5">Date</th>
                      <th className="py-1.5 px-2.5">Counter</th>
                      <th className="py-1.5 px-2.5 text-right">Net Sales</th>
                      <th className="py-1.5 px-2.5 text-right">Cash</th>
                      <th className="py-1.5 px-2.5 text-right">QR / DuitNow</th>
                      <th className="py-1.5 px-2.5 text-right">Card</th>
                      <th className="py-1.5 px-2.5 text-right">Banked-In</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedRows.slice(0, 8).map((r) => (
                      <tr key={r.id} className="border-t border-[var(--line)]">
                        <td className="py-1 px-2.5 font-mono-num font-semibold">{r.dateIso}</td>
                        <td className="py-1 px-2.5">{r.counter}</td>
                        <td className="py-1 px-2.5 text-right font-semibold">
                          {fmtMoney(settlementEffectiveNet(r))}
                        </td>
                        <td className="py-1 px-2.5 text-right">{fmtMoney(r.posCashSales)}</td>
                        <td className="py-1 px-2.5 text-right">{fmtMoney(r.posQrSales)}</td>
                        <td className="py-1 px-2.5 text-right">{fmtMoney(r.posCardSales)}</td>
                        <td className="py-1 px-2.5 text-right">{fmtMoney(r.cashBankedIn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {errMsg && (
            <div className="rounded-lg bg-[var(--badbg)] border border-[var(--bad)] text-[var(--bad)] px-3 py-2 text-xs">
              {errMsg}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--line)] bg-[var(--field)]/40 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={replaceSame}
              onChange={(e) => setReplaceSame(e.target.checked)}
            />
            <span>Overwrite existing Daily Sales Report / Z-Read for matching Date &amp; Counter</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg oh-btn-alt cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || parsedRows.length === 0}
              onClick={() => void handleConfirm()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg oh-btn-primary font-semibold cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving…' : 'Import & Verify Daily Sales'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
