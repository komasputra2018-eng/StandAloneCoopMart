import React, { useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, Plus, Sparkles, Trash2, X, Copy } from 'lucide-react';
import type {
  CatalogProduct,
  ReceiptItem,
  ReceiptItemBreakdown,
  ReceiptRecord,
} from '../types/app';
import { CatalogProductPicker } from './CatalogProductPicker';
import {
  breakdownAllocatedUnits,
  breakdownTargetUnits,
  costPerUnit,
  fmtCost,
  fmtUnits,
  hasBreakdown,
  suggestBreakdownRows,
} from '../services/receiptLogic';
import { extractSizeWeight } from '../services/stockLogic';
import { fmtMoney, round2 } from '../services/storage';

interface ItemBreakdownModalProps {
  receipt: ReceiptRecord;
  item: ReceiptItem;
  itemIdx: number;
  allReceipts: ReceiptRecord[];
  products?: CatalogProduct[];
  currency: string;
  onSave: (nextBreakdown: ReceiptItemBreakdown[] | undefined) => void;
  onClose: () => void;
}

function distributeUnits(total: number, count: number): number[] {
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

export const ItemBreakdownModal: React.FC<ItemBreakdownModalProps> = ({
  receipt,
  item,
  itemIdx,
  allReceipts,
  products = [],
  currency,
  onSave,
  onClose,
}) => {
  const targetUnits = breakdownTargetUnits(item);
  const parentSize = extractSizeWeight(item.name, item.desc);
  const defaultSize =
    (item.size || '').trim() ||
    (parentSize.sizeKey !== 'STANDARD' ? parentSize.sizeLabel : '');
  const unitCost = costPerUnit(item);
  const lineAmount =
    item.amount != null
      ? item.amount
      : item.unit != null && item.qty != null
        ? round2(item.qty * item.unit)
        : null;

  const [rows, setRows] = useState<ReceiptItemBreakdown[]>(() => {
    if (hasBreakdown(item) && item.breakdown) {
      return item.breakdown.map((b) => ({
        catalogProductId: b.catalogProductId ?? undefined,
        name: b.name,
        variant: b.variant || '',
        size: b.size ?? defaultSize,
        units: b.units,
      }));
    }
    return suggestBreakdownRows(item.name, targetUnits, defaultSize);
  });

  // Collect known product names for autocomplete suggestions
  const suggestedNames = useMemo(() => {
    const set = new Set<string>();
    allReceipts.forEach((r) => {
      (r.items || []).forEach((it) => {
        if (it.name?.trim() && !hasBreakdown(it)) set.add(it.name.trim());
        (it.breakdown || []).forEach((b) => {
          if (b.name?.trim()) set.add(b.name.trim());
        });
      });
    });
    return [...set].sort();
  }, [allReceipts]);

  // Look for a previous receipt item with the exact same name that already has a breakdown
  const previousTemplate = useMemo(() => {
    const targetName = item.name.trim().toLowerCase();
    if (!targetName) return null;
    for (const r of allReceipts) {
      for (let ix = 0; ix < (r.items || []).length; ix++) {
        if (r.id === receipt.id && ix === itemIdx) continue;
        const other = r.items[ix];
        if (
          other.name.trim().toLowerCase() === targetName &&
          hasBreakdown(other) &&
          other.breakdown
        ) {
          return other.breakdown;
        }
      }
    }
    return null;
  }, [allReceipts, item.name, receipt.id, itemIdx]);

  const allocated = breakdownAllocatedUnits(rows);
  const remaining = round2(targetUnits - allocated);
  const matchesTarget =
    targetUnits > 0 ? Math.abs(remaining) <= 0.001 : allocated > 0;
  const allNamed =
    rows.length > 0 &&
    rows.every((r) => r.name.trim() !== '' && Number.isFinite(r.units) && r.units > 0);
  const canSave = allNamed && matchesTarget;

  const handleAddRow = () => {
    const nextUnits = remaining > 0 ? remaining : 0;
    setRows((prev) => [
      ...prev,
      {
        name: prev[0]?.name || '',
        variant: '',
        size: defaultSize,
        units: nextUnits,
      },
    ]);
  };

  const handleSplitEvenly = () => {
    if (!rows.length) return;
    const dist = distributeUnits(targetUnits, rows.length);
    setRows((prev) => prev.map((r, i) => ({ ...r, units: dist[i] ?? 0 })));
  };

  const handleFillRemainingOnLast = () => {
    if (!rows.length || remaining <= 0) return;
    setRows((prev) =>
      prev.map((r, i) =>
        i === prev.length - 1 ? { ...r, units: round2((r.units || 0) + remaining) } : r,
      ),
    );
  };

  const handleApplyPrevious = () => {
    if (!previousTemplate) return;
    const prevSum = breakdownAllocatedUnits(previousTemplate);
    if (prevSum > 0 && targetUnits > 0 && Math.abs(prevSum - targetUnits) > 0.001) {
      // Scale proportionally to match current targetUnits, keeping last row exact
      const scaled = previousTemplate.map((b) => ({
        catalogProductId: b.catalogProductId ?? undefined,
        name: b.name,
        variant: b.variant || '',
        size: b.size ?? defaultSize,
        units: Math.max(0, Math.round((b.units / prevSum) * targetUnits)),
      }));
      const diff = round2(targetUnits - breakdownAllocatedUnits(scaled));
      if (scaled.length > 0 && diff !== 0) {
        scaled[0].units = Math.max(0, round2(scaled[0].units + diff));
      }
      setRows(scaled);
    } else {
      setRows(
        previousTemplate.map((b) => ({
          catalogProductId: b.catalogProductId ?? undefined,
          name: b.name,
          variant: b.variant || '',
          size: b.size ?? defaultSize,
          units: b.units,
        })),
      );
    }
  };

  const handleCommit = () => {
    if (!canSave) return;
    const cleaned: ReceiptItemBreakdown[] = rows.map((r) => ({
      ...(r.catalogProductId ? { catalogProductId: r.catalogProductId } : {}),
      name: r.name.trim(),
      variant: r.variant?.trim() || undefined,
      size: r.size?.trim() || undefined,
      units: round2(r.units),
    }));
    onSave(cleaned);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Item unit breakdown"
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="oh-panel rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--line)] flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold">
              Receipt Item Breakdown (Variant / Flavour / Size)
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Split bulk or assorted receipt items into exact product names, colours/flavours, and weights so the sum equals your receipt units.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close breakdown modal"
            className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 bg-[var(--field)]/60 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <div className="font-semibold text-[var(--ink)]">
              Line #{itemIdx + 1}: {item.name || '(Unnamed item)'}
            </div>
            <div className="text-[var(--muted)] mt-0.5">
              {[receipt.d.supplier || receipt.name, receipt.d.date || 'No date']
                .filter(Boolean)
                .join(' · ')}
              {item.brand ? ` · Brand: ${item.brand}` : ''}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 tabular-nums">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--muted)]">
                Target Units
              </div>
              <div className="font-bold text-sm text-[var(--accent)]">
                {fmtUnits(targetUnits) || '0'} unit(s)
                {item.qty != null && item.pack != null && (
                  <span className="font-normal text-[11px] text-[var(--muted)] ml-1">
                    ({item.qty}×{item.pack})
                  </span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--muted)]">
                Unit Cost
              </div>
              <div className="font-semibold text-sm">
                {unitCost != null ? `${currency} ${fmtCost(unitCost)}` : '—'}
              </div>
            </div>
          </div>
        </div>

        <div className="px-5 py-2.5 border-b border-[var(--line)] flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRows(suggestBreakdownRows(item.name, targetUnits, defaultSize))}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Auto-suggest split</span>
          </button>
          <button
            type="button"
            onClick={handleSplitEvenly}
            disabled={rows.length === 0 || targetUnits <= 0}
            className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
          >
            Split evenly
          </button>
          {previousTemplate && (
            <button
              type="button"
              onClick={handleApplyPrevious}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy previous split</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleAddRow}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg oh-btn-primary text-xs cursor-pointer ml-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add product row</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {targetUnits <= 0 && (
            <div className="mb-3 rounded-lg border border-[var(--warn)] bg-[var(--warnbg)] px-3 py-2 text-xs text-[var(--warn)]">
              Tip: Set <b>Qty</b> and <b>Units/pack</b> on the receipt line first so the breakdown validates against the exact receipt total.
            </div>
          )}

          <datalist id="breakdown-product-suggestions">
            {suggestedNames.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>

          <div className="border border-[var(--line)] rounded-xl overflow-hidden">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                <tr>
                  <th className="py-2 px-2.5">#</th>
                  {products.length > 0 && (
                    <th className="py-2 px-2.5">Catalog Product</th>
                  )}
                  <th className="py-2 px-2.5">Product Name</th>
                  <th className="py-2 px-2.5">Colour / Flavour</th>
                  <th className="py-2 px-2.5">Weight / Size</th>
                  <th className="py-2 px-2.5 text-right">Units</th>
                  <th className="py-2 px-2.5 text-right">Est. Amt</th>
                  <th className="py-2 px-2.5 w-9"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => {
                  const estAmt =
                    lineAmount != null && targetUnits > 0
                      ? round2((lineAmount * (row.units || 0)) / targetUnits)
                      : unitCost != null
                        ? round2(unitCost * (row.units || 0))
                        : null;
                  return (
                    <tr key={idx} className="border-t border-[var(--line)]">
                      <td className="py-1.5 px-2.5 text-[var(--muted)]">{idx + 1}</td>
                      {products.length > 0 && (
                        <td className="py-1.5 px-1.5 min-w-[180px]">
                          <CatalogProductPicker
                            products={products}
                            selectedId={row.catalogProductId ?? null}
                            queryHint={row.name || item.name}
                            placeholder="Link catalog…"
                            compact
                            onSelect={(picked) => {
                              setRows((prev) =>
                                prev.map((x, i) => {
                                  if (i !== idx) return x;
                                  if (!picked) {
                                    return { ...x, catalogProductId: undefined };
                                  }
                                  return {
                                    ...x,
                                    catalogProductId: picked.id,
                                    name: picked.name,
                                    size:
                                      picked.sizeLabel &&
                                      picked.sizeLabel.toLowerCase() !== 'standard'
                                        ? picked.sizeLabel
                                        : x.size,
                                  };
                                }),
                              );
                            }}
                          />
                        </td>
                      )}
                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          list="breakdown-product-suggestions"
                          value={row.name}
                          placeholder="e.g. F&N Orange, Mi-Mi"
                          onChange={(e) => {
                            const val = e.target.value;
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, name: val } : x)),
                            );
                          }}
                          className="w-full min-w-[150px] px-2 py-1 rounded oh-field text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={row.variant || ''}
                          placeholder="e.g. Orange, Red (opt.)"
                          onChange={(e) => {
                            const val = e.target.value;
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, variant: val } : x)),
                            );
                          }}
                          className="w-full min-w-[120px] px-2 py-1 rounded oh-field text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5">
                        <input
                          type="text"
                          value={row.size || ''}
                          placeholder={defaultSize || 'e.g. 325ml, 18g'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, size: val } : x)),
                            );
                          }}
                          className="w-24 px-2 py-1 rounded oh-field text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-1.5 text-right">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={row.units === 0 ? '0' : row.units || ''}
                          onChange={(e) => {
                            const n = parseFloat(e.target.value);
                            setRows((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? { ...x, units: Number.isFinite(n) && n >= 0 ? n : 0 }
                                  : x,
                              ),
                            );
                          }}
                          className="w-20 px-2 py-1 rounded oh-field text-xs text-right font-semibold"
                        />
                      </td>
                      <td className="py-1.5 px-2.5 text-right text-[var(--muted)]">
                        {estAmt != null ? fmtMoney(estAmt) : '—'}
                      </td>
                      <td className="py-1.5 px-1.5 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            setRows((prev) => prev.filter((_, i) => i !== idx))
                          }
                          disabled={rows.length <= 1}
                          title="Remove row"
                          className="p-1 rounded text-[var(--bad)] hover:bg-[var(--badbg)] cursor-pointer disabled:opacity-30"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--line)] bg-[var(--field)]/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {matchesTarget ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ok)]">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  Allocated {fmtUnits(allocated)} / {fmtUnits(targetUnits)} units (balanced)
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--warn)]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Allocated {fmtUnits(allocated)} / {fmtUnits(targetUnits)} units ·{' '}
                  {remaining > 0
                    ? `${fmtUnits(remaining)} remaining`
                    : `${fmtUnits(Math.abs(remaining))} over target`}
                </span>
              </span>
            )}
            {remaining > 0 && rows.length > 0 && (
              <button
                type="button"
                onClick={handleFillRemainingOnLast}
                className="px-2 py-0.5 rounded border border-[var(--accent)] text-[var(--accent)] text-[11px] cursor-pointer"
              >
                +{fmtUnits(remaining)} to last row
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {hasBreakdown(item) && (
              <button
                type="button"
                onClick={() => onSave(undefined)}
                className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
              >
                Clear breakdown
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={handleCommit}
              className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
            >
              Save breakdown
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
