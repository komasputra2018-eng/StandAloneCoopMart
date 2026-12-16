import React, { useMemo, useState } from 'react';
import { Plus, RotateCcw, Search, Tags, Trash2, Wallet, X } from 'lucide-react';
import type {
  ProductCategoryGroup,
  ProductSubCategory,
  ReportKeywordRule,
  ReportMonthlyExpense,
  ReportVendingPrefs,
} from '../types/app';
import {
  ALL_SUBCATEGORIES_BY_GROUP,
  classifyReportProduct,
  groupForSubCategory,
  REPORT_CATEGORY_GROUPS,
  sumMonthlyCapex,
  sumMonthlyExpense,
} from '../services/reportKpiLogic';
import { fmtMoney, round2 } from '../services/storage';
import { normKey } from '../services/vendingLogic';

interface CategoryOverridesModalProps {
  open: boolean;
  products: string[];
  prefs: ReportVendingPrefs;
  canEdit: boolean;
  onClose: () => void;
  onSave: (nextPrefs: ReportVendingPrefs, detail: string) => Promise<void>;
}

const ALL_SUBCATEGORIES: ProductSubCategory[] = REPORT_CATEGORY_GROUPS.flatMap(
  (grp) => ALL_SUBCATEGORIES_BY_GROUP[grp],
);

const DEPT_BADGE_CLS: Record<ProductCategoryGroup, string> = {
  Beverages: 'text-[var(--accent)]',
  Snacks: 'text-[var(--ok)]',
  Groceries: 'text-amber-600 dark:text-amber-400',
  'Fresh & Frozen': 'text-cyan-600 dark:text-cyan-400',
  Household: 'text-violet-600 dark:text-violet-400',
  'Personal Care': 'text-rose-600 dark:text-rose-400',
  Stationery: 'text-indigo-600 dark:text-indigo-400',
  Other: 'text-[var(--warn)]',
};

export const CategoryOverridesModal: React.FC<CategoryOverridesModalProps> = ({
  open,
  products,
  prefs,
  canEdit,
  onClose,
  onSave,
}) => {
  const [draft, setDraft] = useState<ReportVendingPrefs>(() => structuredClone(prefs));
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<
    'all' | 'uncategorized' | 'override' | ProductCategoryGroup
  >('all');
  const [newKeyword, setNewKeyword] = useState('');
  const [newRuleSubCat, setNewRuleSubCat] = useState<ProductSubCategory>('Carbonated Soft Drinks');
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  React.useEffect(() => {
    if (open) {
      setDraft(structuredClone(prefs));
      setErrMsg('');
    }
  }, [open, prefs]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .map((name) => {
        const cls = classifyReportProduct(name, draft);
        const norm = normKey(name);
        return {
          name,
          norm,
          group: cls.group,
          subCategory: cls.subCategory,
          source: cls.source,
        };
      })
      .filter((r) => {
        if (filterMode === 'uncategorized' && r.group !== 'Other') return false;
        if (filterMode === 'override' && r.source !== 'override') return false;
        if (
          REPORT_CATEGORY_GROUPS.includes(filterMode as ProductCategoryGroup) &&
          r.group !== filterMode
        ) {
          return false;
        }
        if (q) {
          return (
            r.name.toLowerCase().includes(q) ||
            r.subCategory.toLowerCase().includes(q) ||
            r.group.toLowerCase().includes(q)
          );
        }
        return true;
      });
  }, [products, draft, search, filterMode]);

  const uncategorizedCount = useMemo(
    () =>
      products.filter((p) => classifyReportProduct(p, draft).group === 'Other').length,
    [products, draft],
  );

  if (!open) return null;

  const setProductCategory = (name: string, subCategory: ProductSubCategory) => {
    const key = normKey(name) || name;
    const group = groupForSubCategory(subCategory);
    setDraft((prev) => ({
      ...prev,
      productOverrides: {
        ...prev.productOverrides,
        [key]: { group, subCategory },
      },
    }));
  };

  const clearProductOverride = (name: string) => {
    const key = normKey(name) || name;
    setDraft((prev) => {
      const next = { ...prev.productOverrides };
      delete next[key];
      delete next[name];
      return { ...prev, productOverrides: next };
    });
  };

  const addKeywordRule = () => {
    const kw = newKeyword.trim();
    if (!kw) return;
    const group = groupForSubCategory(newRuleSubCat);
    const rule: ReportKeywordRule = {
      id: `kw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      keyword: kw,
      group,
      subCategory: newRuleSubCat,
    };
    setDraft((prev) => ({
      ...prev,
      keywordRules: [rule, ...prev.keywordRules],
    }));
    setNewKeyword('');
  };

  const removeKeywordRule = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      keywordRules: prev.keywordRules.filter((r) => r.id !== id),
    }));
  };

  const handleSave = async () => {
    if (!canEdit) return;
    setSaving(true);
    setErrMsg('');
    try {
      const overrideCount = Object.keys(draft.productOverrides).length;
      const ruleCount = draft.keywordRules.length;
      await onSave(
        draft,
        `Updated report department categorization (${overrideCount} overrides, ${ruleCount} keyword rules)`,
      );
      onClose();
    } catch (err: unknown) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to save category rules.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="oh-panel rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold flex items-center gap-2">
              <Tags className="w-4 h-4 text-[var(--accent)]" />
              <span>Report Department &amp; Category Overrides</span>
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Organize uncataloged POS items into retail departments &amp; sub-categories for reporting. Does not alter Shelf Stock, Supplier Receipts, or imported POS rows.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {!canEdit && (
            <div className="rounded-lg px-3 py-2 text-xs bg-[var(--warnbg)] text-[var(--warn)] border border-[var(--warn)]/30">
              View-only mode: Edit permission is required to save report category changes.
            </div>
          )}

          {/* Custom Keyword Rules */}
          <div className="rounded-lg border border-[var(--line)] bg-[var(--field)]/45 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold">Custom Keyword Rules (Applied Automatically)</div>
                <div className="text-[11px] text-[var(--muted)]">
                  Match keywords in item names (e.g. “Beras”, “Colgate”, “Gardenia”, “Milo”) across current and future months.
                </div>
              </div>
              <span className="text-[11px] font-mono-num text-[var(--muted)]">
                {draft.keywordRules.length} custom rule(s)
              </span>
            </div>

            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newKeyword}
                  onChange={(e) => setNewKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addKeywordRule();
                    }
                  }}
                  placeholder="Keyword (e.g. Breeze, Beras, Faber)"
                  className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg oh-field text-xs"
                />
                <select
                  value={newRuleSubCat}
                  onChange={(e) => setNewRuleSubCat(e.target.value as ProductSubCategory)}
                  className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
                >
                  {REPORT_CATEGORY_GROUPS.map((grp) => (
                    <optgroup key={grp} label={grp}>
                      {ALL_SUBCATEGORIES_BY_GROUP[grp].map((sc) => (
                        <option key={sc} value={sc}>
                          {sc}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={addKeywordRule}
                  disabled={!newKeyword.trim()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Rule</span>
                </button>
              </div>
            )}

            {draft.keywordRules.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {draft.keywordRules.map((r) => (
                  <div
                    key={r.id}
                    className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-[var(--line)] bg-[var(--panel)] text-xs"
                  >
                    <span className="font-mono-num font-semibold text-[var(--ink)]">{r.keyword}</span>
                    <span className="text-[var(--muted)]">→</span>
                    <span className="text-[var(--accent)] font-medium">
                      {r.group}: {r.subCategory}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => removeKeywordRule(r.id)}
                        aria-label={`Delete rule ${r.keyword}`}
                        className="text-[var(--muted)] hover:text-[var(--bad)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Product Override List */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search product, department, or sub-category…"
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg oh-field text-xs"
                />
              </div>
              <select
                value={filterMode}
                onChange={(e) =>
                  setFilterMode(
                    e.target.value as 'all' | 'uncategorized' | 'override' | ProductCategoryGroup,
                  )
                }
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
              >
                <option value="all">All products ({products.length})</option>
                <option value="uncategorized">Uncategorized ({uncategorizedCount})</option>
                <option value="override">Manual overrides only</option>
                {REPORT_CATEGORY_GROUPS.map((grp) => (
                  <option key={grp} value={grp}>
                    {grp} only
                  </option>
                ))}
              </select>
            </div>

            <div className="border border-[var(--line)] rounded-lg overflow-hidden">
              <div className="max-h-[320px] overflow-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                    <tr>
                      <th className="py-2 px-3">Product Name</th>
                      <th className="py-2 px-3">Department</th>
                      <th className="py-2 px-3">Sub-Category</th>
                      <th className="py-2 px-3">Source</th>
                      <th className="py-2 px-3 text-right">Reset</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-[var(--muted)]">
                          No products match this filter.
                        </td>
                      </tr>
                    ) : (
                      rows.map((r) => (
                        <tr key={r.name} className="border-t border-[var(--line)] hover:bg-[var(--field)]/40">
                          <td className="py-2 px-3 font-medium">{r.name}</td>
                          <td className="py-2 px-3">
                            <span className={`font-medium ${DEPT_BADGE_CLS[r.group] || 'text-[var(--ink)]'}`}>
                              {r.group}
                            </span>
                          </td>
                          <td className="py-2 px-3">
                            <select
                              value={r.subCategory}
                              disabled={!canEdit}
                              onChange={(e) =>
                                setProductCategory(r.name, e.target.value as ProductSubCategory)
                              }
                              className="px-2 py-1 rounded-md oh-field text-xs max-w-[230px] disabled:opacity-70"
                            >
                              {ALL_SUBCATEGORIES.map((sc) => (
                                <option key={sc} value={sc}>
                                  {groupForSubCategory(sc)} · {sc}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-3 text-[var(--muted)]">
                            {r.source === 'override'
                              ? 'Manual override'
                              : r.source === 'custom_rule'
                                ? 'Custom rule'
                                : r.source === 'auto'
                                  ? 'Auto-detected'
                                  : 'Uncategorized'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {r.source === 'override' && canEdit && (
                              <button
                                type="button"
                                onClick={() => clearProductOverride(r.name)}
                                title="Revert to automatic detection"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--line)] text-[11px] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Auto</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {errMsg && <p className="text-xs text-[var(--bad)] font-medium">{errMsg}</p>}
        </div>

        <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--field)]/40 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
          >
            Cancel
          </button>
          {canEdit && (
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="px-4 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Category Rules'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface MonthlyExpensesModalProps {
  open: boolean;
  defaultMonth: string;
  availableMonths: string[];
  prefs: ReportVendingPrefs;
  currency: string;
  canEdit: boolean;
  onClose: () => void;
  onSave: (nextPrefs: ReportVendingPrefs, detail: string) => Promise<void>;
}

const ZERO_EXPENSE: ReportMonthlyExpense = {
  rent: 0,
  electricity: 0,
  telemetry: 0,
  restockTransport: 0,
  staffCost: 0,
  marketingCost: 0,
  other: 0,
  note: '',
  capex: 0,
  capexNote: '',
};

function hasExpenseData(v?: ReportMonthlyExpense | null): boolean {
  if (!v) return false;
  return (
    sumMonthlyExpense(v) > 0 ||
    sumMonthlyCapex(v) > 0 ||
    Boolean(v.note?.trim()) ||
    Boolean(v.capexNote?.trim())
  );
}

function prevMonthIso(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return '';
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return '';
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const MonthlyExpensesModal: React.FC<MonthlyExpensesModalProps> = ({
  open,
  defaultMonth,
  availableMonths,
  prefs,
  currency,
  canEdit,
  onClose,
  onSave,
}) => {
  const [draftExpenses, setDraftExpenses] = useState<Record<string, ReportMonthlyExpense>>(() =>
    structuredClone(prefs.monthlyExpenses || {}),
  );
  const [selectedMonth, setSelectedMonth] = useState<string>(
    defaultMonth || availableMonths[0] || new Date().toISOString().slice(0, 7),
  );
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  React.useEffect(() => {
    if (open) {
      setDraftExpenses(structuredClone(prefs.monthlyExpenses || {}));
      setSelectedMonth(
        defaultMonth || availableMonths[0] || new Date().toISOString().slice(0, 7),
      );
      setErrMsg('');
    }
  }, [open, prefs, defaultMonth, availableMonths]);

  if (!open) return null;

  const cur: ReportMonthlyExpense = {
    ...ZERO_EXPENSE,
    ...(draftExpenses[selectedMonth] || {}),
  };
  const curOpexTotal = sumMonthlyExpense(cur);
  const curCapexTotal = sumMonthlyCapex(cur);
  const prevKey = prevMonthIso(selectedMonth);
  const prevOpexSource = prevKey ? draftExpenses[prevKey] : undefined;
  const canCopyPrev = Boolean(canEdit && prevOpexSource && sumMonthlyExpense(prevOpexSource) > 0);

  const patchCur = (patch: Partial<ReportMonthlyExpense>) => {
    if (!/^\d{4}-\d{2}$/.test(selectedMonth)) return;
    setDraftExpenses((prev) => ({
      ...prev,
      [selectedMonth]: {
        ...ZERO_EXPENSE,
        ...(prev[selectedMonth] || {}),
        ...patch,
      },
    }));
  };

  const handleCopyPrevOpex = () => {
    if (!canCopyPrev || !prevOpexSource) return;
    patchCur({
      rent: prevOpexSource.rent || 0,
      staffCost: prevOpexSource.staffCost || 0,
      electricity: prevOpexSource.electricity || 0,
      marketingCost: prevOpexSource.marketingCost || 0,
      telemetry: prevOpexSource.telemetry || 0,
      restockTransport: prevOpexSource.restockTransport || 0,
      other: prevOpexSource.other || 0,
      note: prevOpexSource.note || cur.note || '',
    });
  };

  const handleClearMonth = () => {
    if (!canEdit || !/^\d{4}-\d{2}$/.test(selectedMonth)) return;
    setDraftExpenses((prev) => {
      const next = { ...prev };
      delete next[selectedMonth];
      return next;
    });
  };

  const numField = (val: string) => {
    const n = parseFloat(val);
    return Number.isFinite(n) && n >= 0 ? round2(n) : 0;
  };

  const monthChips = Array.from(
    new Set([
      ...availableMonths,
      ...Object.keys(draftExpenses),
      selectedMonth,
    ].filter((m) => /^\d{4}-\d{2}$/.test(m))),
  )
    .sort()
    .reverse();

  const savedEntries = Object.entries(draftExpenses)
    .filter(([, v]) => hasExpenseData(v))
    .sort((a, b) => b[0].localeCompare(a[0]));

  const handleSave = async () => {
    if (!canEdit) return;
    setSaving(true);
    setErrMsg('');
    try {
      const cleaned: Record<string, ReportMonthlyExpense> = {};
      Object.entries(draftExpenses).forEach(([m, v]) => {
        if (hasExpenseData(v)) {
          cleaned[m] = {
            ...ZERO_EXPENSE,
            ...v,
          };
        }
      });
      await onSave(
        {
          ...prefs,
          monthlyExpenses: cleaned,
        },
        `Updated monthly OPEX & CAPEX (${Object.keys(cleaned).length} month(s))`,
      );
      onClose();
    } catch (err: unknown) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to save OPEX & CAPEX.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="oh-panel rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold flex items-center gap-2">
              <Wallet className="w-4 h-4 text-[var(--accent)]" />
              <span>Monthly OPEX &amp; CAPEX Entry</span>
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Enter recurring store OPEX (deducted for Net Operating Profit) and one-off CAPEX equipment/renovation spend (tracked under Net After CAPEX).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {!canEdit && (
            <div className="rounded-lg px-3 py-2 text-xs bg-[var(--warnbg)] text-[var(--warn)] border border-[var(--warn)]/30">
              View-only mode: Edit permission is required to save OPEX &amp; CAPEX records.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-[var(--muted)]">Select Month:</label>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
              />
              {monthChips.slice(0, 6).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setSelectedMonth(m)}
                  className={`px-2 py-1 rounded-md text-xs font-mono-num border cursor-pointer ${
                    selectedMonth === m
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)] font-semibold'
                      : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            {canEdit && (
              <div className="flex items-center gap-2">
                {canCopyPrev && (
                  <button
                    type="button"
                    onClick={handleCopyPrevOpex}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md oh-btn-alt text-xs cursor-pointer"
                    title={`Copy recurring OPEX from ${prevKey}`}
                  >
                    <RotateCcw className="w-3 h-3 text-[var(--accent)]" />
                    <span>Copy {prevKey} OPEX</span>
                  </button>
                )}
                {hasExpenseData(cur) && (
                  <button
                    type="button"
                    onClick={handleClearMonth}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--bad)]/30 text-[var(--bad)] hover:bg-[var(--badbg)] text-xs cursor-pointer"
                    title={`Clear ${selectedMonth} amounts`}
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Clear month</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Section 1: OPEX */}
          <div className="rounded-lg border border-[var(--line)] p-4 bg-[var(--field)]/35 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase tracking-wide text-[var(--ink)]">
                  OPEX — Operating Expenses ({selectedMonth})
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  Recurring store running costs deducted from Gross Profit to calculate Net Operating Profit.
                </div>
              </div>
              <div className="text-xs font-mono-num font-bold text-[var(--accent)]">
                {currency} {fmtMoney(curOpexTotal)}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  Store / Counter Rent ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.rent || ''}
                  onChange={(e) => patchCur({ rent: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  Staff Cost / Payroll ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.staffCost || ''}
                  onChange={(e) => patchCur({ staffCost: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  Electricity &amp; Utilities ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.electricity || ''}
                  onChange={(e) => patchCur({ electricity: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  Marketing &amp; Promo Cost ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.marketingCost || ''}
                  onChange={(e) => patchCur({ marketingCost: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  POS System / Internet ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.telemetry || ''}
                  onChange={(e) => patchCur({ telemetry: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  Restock Transport / Delivery ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.restockTransport || ''}
                  onChange={(e) => patchCur({ restockTransport: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  Other OPEX / Maintenance ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.other || ''}
                  onChange={(e) => patchCur({ other: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-[var(--muted)] mb-1">OPEX Notes (Optional)</label>
                <input
                  type="text"
                  disabled={!canEdit}
                  value={cur.note || ''}
                  onChange={(e) => patchCur({ note: e.target.value })}
                  placeholder="e.g. 2 cashiers payroll, TNB bill, Meta promo campaign"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs"
                />
              </div>
            </div>
          </div>

          {/* Section 2: CAPEX */}
          <div className="rounded-lg border border-[var(--line)] p-4 bg-[var(--field)]/35 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold uppercase tracking-wide text-[var(--ink)]">
                  CAPEX — Capital Expenditure ({selectedMonth})
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  Equipment, chillers/freezers, POS hardware, shelving, or store renovation. Tracked separately from Net Operating Profit under Net After CAPEX.
                </div>
              </div>
              <div className="text-xs font-mono-num font-bold text-[var(--warn)]">
                {currency} {fmtMoney(curCapexTotal)}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  CAPEX Spend ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={!canEdit}
                  value={cur.capex || ''}
                  onChange={(e) => patchCur({ capex: numField(e.target.value) })}
                  placeholder="0.00"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-[var(--muted)] mb-1">
                  CAPEX Description / Asset Notes (Optional)
                </label>
                <input
                  type="text"
                  disabled={!canEdit}
                  value={cur.capexNote || ''}
                  onChange={(e) => patchCur({ capexNote: e.target.value })}
                  placeholder="e.g. Display chiller unit, barcode scanner, counter shelving"
                  className="w-full px-3 py-1.5 rounded-lg oh-field text-xs"
                />
              </div>
            </div>
          </div>

          {savedEntries.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--muted)]">Recorded Months (Click a row to edit)</div>
              <div className="border border-[var(--line)] rounded-lg overflow-x-auto">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                    <tr>
                      <th className="py-1.5 px-2.5">Month</th>
                      <th className="py-1.5 px-2.5 text-right">Rent</th>
                      <th className="py-1.5 px-2.5 text-right">Staff</th>
                      <th className="py-1.5 px-2.5 text-right">Elec</th>
                      <th className="py-1.5 px-2.5 text-right">Mktg</th>
                      <th className="py-1.5 px-2.5 text-right">Other OPEX</th>
                      <th className="py-1.5 px-2.5 text-right">Total OPEX</th>
                      <th className="py-1.5 px-2.5 text-right">CAPEX</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedEntries.map(([m, e]) => {
                      const otherOpex = round2(
                        (e.telemetry || 0) + (e.restockTransport || 0) + (e.other || 0),
                      );
                      return (
                        <tr
                          key={m}
                          onClick={() => setSelectedMonth(m)}
                          className={`border-t border-[var(--line)] cursor-pointer hover:bg-[var(--field)]/60 ${
                            m === selectedMonth ? 'bg-[var(--accent)]/10 font-semibold' : ''
                          }`}
                        >
                          <td className="py-1.5 px-2.5 font-mono-num">{m}</td>
                          <td className="py-1.5 px-2.5 text-right">{fmtMoney(e.rent || 0)}</td>
                          <td className="py-1.5 px-2.5 text-right">{fmtMoney(e.staffCost || 0)}</td>
                          <td className="py-1.5 px-2.5 text-right">{fmtMoney(e.electricity || 0)}</td>
                          <td className="py-1.5 px-2.5 text-right">{fmtMoney(e.marketingCost || 0)}</td>
                          <td className="py-1.5 px-2.5 text-right">{fmtMoney(otherOpex)}</td>
                          <td className="py-1.5 px-2.5 text-right font-semibold text-[var(--accent)]">
                            {fmtMoney(sumMonthlyExpense(e))}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-semibold text-[var(--warn)]">
                            {fmtMoney(sumMonthlyCapex(e))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {errMsg && <p className="text-xs text-[var(--bad)] font-medium">{errMsg}</p>}
        </div>

        <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--field)]/40 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-[var(--muted)] font-mono-num">
            {selectedMonth}: OPEX <strong className="text-[var(--ink)]">{currency} {fmtMoney(curOpexTotal)}</strong>
            {' · '}
            CAPEX <strong className="text-[var(--ink)]">{currency} {fmtMoney(curCapexTotal)}</strong>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
            >
              Cancel
            </button>
            {canEdit && (
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="px-4 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save OPEX & CAPEX'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
