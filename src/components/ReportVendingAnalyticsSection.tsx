import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  CreditCard,
  Layers,
  Package,
  Search,
  Store,
  Tags,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type {
  ProductCategoryGroup,
  ProductSubCategory,
  ReportVendingPrefs,
} from '../types/app';
import type {
  ReportVendingAnalytics,
  StockRiskLevel,
} from '../services/reportKpiLogic';
import { fmtMoney } from '../services/storage';
import {
  SortTh,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

export type DrillView =
  | 'products'
  | 'top_sellers'
  | 'highest_margin'
  | 'dead_stock'
  | 'stock_risk'
  | 'price_inflation'
  | 'slow_movers';
export type TimeChartMode = 'hour' | 'dow' | 'payment';

interface ReportVendingAnalyticsSectionProps {
  analytics: ReportVendingAnalytics;
  machineList: string[];
  machineFilter: string;
  onChangeMachineFilter: (machine: string) => void;
  periodLabel: string;
  currency: string;
  reportPrefs: ReportVendingPrefs;
  deadStockDays?: number;
  onChangeDeadStockDays?: (days: number) => void;
  onOpenCategoryModal: () => void;
  onOpenExpenseModal: () => void;
  groupFilter?: 'all' | ProductCategoryGroup;
  onChangeGroupFilter?: (grp: 'all' | ProductCategoryGroup) => void;
  subCategoryFilter?: ProductSubCategory | 'all';
  onChangeSubCategoryFilter?: (sub: ProductSubCategory | 'all') => void;
  productSearch?: string;
  onChangeProductSearch?: (q: string) => void;
  drillView?: DrillView;
  onChangeDrillView?: (view: DrillView) => void;
  timeChartMode?: 'hour' | 'dow';
  onChangeTimeChartMode?: (mode: 'hour' | 'dow') => void;
}

const DEPT_COLORS = [
  '#0057a8',
  '#00a83f',
  '#d49b1a',
  '#e11d48',
  '#7c3aed',
  '#0891b2',
  '#ea580c',
  '#475569',
];

const DEPT_TEXT_CLS: Record<ProductCategoryGroup, string> = {
  Beverages: 'text-[var(--accent)] font-medium',
  Snacks: 'text-[var(--ok)] font-medium',
  Groceries: 'text-amber-600 dark:text-amber-400 font-medium',
  'Fresh & Frozen': 'text-cyan-600 dark:text-cyan-400 font-medium',
  Household: 'text-violet-600 dark:text-violet-400 font-medium',
  'Personal Care': 'text-rose-600 dark:text-rose-400 font-medium',
  Stationery: 'text-indigo-600 dark:text-indigo-400 font-medium',
  Other: 'text-[var(--warn)] font-medium',
};

function riskLabel(risk: StockRiskLevel): { text: string; cls: string } {
  switch (risk) {
    case 'out':
      return { text: 'Out of stock', cls: 'text-[var(--bad)] font-semibold' };
    case 'critical':
      return { text: 'Critical (<3d)', cls: 'text-[var(--bad)] font-semibold' };
    case 'low':
      return { text: 'Reorder low', cls: 'text-[var(--warn)] font-semibold' };
    case 'healthy':
      return { text: 'Healthy', cls: 'text-[var(--ok)]' };
    default:
      return { text: 'Not tracked', cls: 'text-[var(--muted)]' };
  }
}

export const ReportVendingAnalyticsSection: React.FC<ReportVendingAnalyticsSectionProps> = ({
  analytics,
  machineList,
  machineFilter,
  onChangeMachineFilter,
  periodLabel,
  currency,
  deadStockDays = 30,
  onChangeDeadStockDays,
  onOpenCategoryModal,
  onOpenExpenseModal,
  groupFilter: controlledGroupFilter,
  onChangeGroupFilter,
  subCategoryFilter: controlledSubFilter,
  onChangeSubCategoryFilter,
  productSearch: controlledSearch,
  onChangeProductSearch,
  drillView: controlledDrillView,
  onChangeDrillView,
  timeChartMode: controlledTimeChartMode,
  onChangeTimeChartMode,
}) => {
  const [internalGroupFilter, setInternalGroupFilter] = useState<'all' | ProductCategoryGroup>('all');
  const [internalSubFilter, setInternalSubFilter] = useState<ProductSubCategory | 'all'>('all');
  const [internalSearch, setInternalSearch] = useState('');
  const [internalDrillView, setInternalDrillView] = useState<DrillView>('products');
  const [rightPanelMode, setRightPanelMode] = useState<TimeChartMode>(controlledTimeChartMode || 'hour');

  const groupFilter = controlledGroupFilter ?? internalGroupFilter;
  const setGroupFilter = (val: 'all' | ProductCategoryGroup) => {
    if (onChangeGroupFilter) onChangeGroupFilter(val);
    else setInternalGroupFilter(val);
  };

  const subCategoryFilter = controlledSubFilter ?? internalSubFilter;
  const setSubCategoryFilter = (
    val: ProductSubCategory | 'all' | ((cur: ProductSubCategory | 'all') => ProductSubCategory | 'all'),
  ) => {
    const resolved = typeof val === 'function' ? val(subCategoryFilter) : val;
    if (onChangeSubCategoryFilter) onChangeSubCategoryFilter(resolved);
    else setInternalSubFilter(resolved);
  };

  const productSearch = controlledSearch ?? internalSearch;
  const setProductSearch = (val: string) => {
    if (onChangeProductSearch) onChangeProductSearch(val);
    else setInternalSearch(val);
  };

  const drillView = controlledDrillView ?? internalDrillView;
  const setDrillView = (val: DrillView) => {
    if (onChangeDrillView) onChangeDrillView(val);
    else setInternalDrillView(val);
  };

  const handleSwitchTimingMode = (mode: TimeChartMode) => {
    setRightPanelMode(mode);
    if ((mode === 'hour' || mode === 'dow') && onChangeTimeChartMode) {
      onChangeTimeChartMode(mode);
    }
  };

  const [subSort, setSubSort] = useState<
    SortState<'group' | 'sub' | 'skus' | 'units' | 'avgPrice' | 'rev' | 'share' | 'cogs' | 'gp' | 'gm'> | null
  >(null);
  const [prodSort, setProdSort] = useState<
    SortState<'product' | 'group' | 'sub' | 'units' | 'avgPrice' | 'rev' | 'unitCost' | 'gp' | 'gm' | 'stock' | 'days'> | null
  >(null);
  const [machineSort, setMachineSort] = useState<
    SortState<'machine' | 'orders' | 'success' | 'units' | 'rev' | 'daily' | 'cashless' | 'gp' | 'gm'> | null
  >(null);

  const {
    kpis,
    categoryGroups,
    subCategories,
    products,
    topBestSellers,
    highestMarginSkus,
    stockAlerts,
    slowMovers,
    deadStockSkus,
    machines,
    paymentBreakdown,
    supplierInflation,
    hourly,
    weekday,
  } = analytics;

  const activeDepartmentRows = useMemo(() => {
    const active = categoryGroups.filter((g) => g.skuCount > 0 || g.revenue !== 0 || g.unitsSold !== 0);
    return active.length > 0 ? active : categoryGroups.slice(0, 4);
  }, [categoryGroups]);

  const filteredSubCategories = useMemo(() => {
    const list =
      groupFilter === 'all'
        ? subCategories
        : subCategories.filter((s) => s.group === groupFilter);
    return sortByState(list, subSort, {
      group: (a, b) => cmpText(a.group, b.group),
      sub: (a, b) => cmpText(a.subCategory, b.subCategory),
      skus: (a, b) => cmpNum(a.skuCount, b.skuCount),
      units: (a, b) => cmpNum(a.unitsSold, b.unitsSold),
      avgPrice: (a, b) => cmpNum(a.avgPrice, b.avgPrice),
      rev: (a, b) => cmpNum(a.revenue, b.revenue),
      share: (a, b) => cmpNum(a.revenueSharePct, b.revenueSharePct),
      cogs: (a, b) => cmpNum(a.cogs, b.cogs),
      gp: (a, b) => cmpNum(a.grossProfit, b.grossProfit),
      gm: (a, b) => cmpNum(a.grossMarginPct, b.grossMarginPct),
    });
  }, [subCategories, groupFilter, subSort]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = products.filter((p) => {
      if (groupFilter !== 'all' && p.group !== groupFilter) return false;
      if (subCategoryFilter !== 'all' && p.subCategory !== subCategoryFilter) return false;
      if (
        q &&
        !p.product.toLowerCase().includes(q) &&
        !p.subCategory.toLowerCase().includes(q) &&
        !p.group.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    return sortByState(list, prodSort, {
      product: (a, b) => cmpText(a.product, b.product),
      group: (a, b) => cmpText(a.group, b.group),
      sub: (a, b) => cmpText(a.subCategory, b.subCategory),
      units: (a, b) => cmpNum(a.unitsSold, b.unitsSold),
      avgPrice: (a, b) => cmpNum(a.avgPrice, b.avgPrice),
      rev: (a, b) => cmpNum(a.revenue, b.revenue),
      unitCost: (a, b) => cmpNum(a.unitCost ?? -1, b.unitCost ?? -1),
      gp: (a, b) => cmpNum(a.grossProfit, b.grossProfit),
      gm: (a, b) => cmpNum(a.grossMarginPct ?? -999, b.grossMarginPct ?? -999),
      stock: (a, b) => cmpNum(a.inStock ?? -999, b.inStock ?? -999),
      days: (a, b) => cmpNum(a.daysRemaining ?? 9999, b.daysRemaining ?? 9999),
    });
  }, [products, groupFilter, subCategoryFilter, productSearch, prodSort]);

  const sortedMachines = useMemo(
    () =>
      sortByState(machines, machineSort, {
        machine: (a, b) => cmpText(a.machine, b.machine),
        orders: (a, b) => cmpNum(a.validOrders, b.validOrders),
        success: (a, b) => cmpNum(a.successRatePct, b.successRatePct),
        units: (a, b) => cmpNum(a.unitsSold, b.unitsSold),
        rev: (a, b) => cmpNum(a.revenue, b.revenue),
        daily: (a, b) => cmpNum(a.dailyAvgRevenue, b.dailyAvgRevenue),
        cashless: (a, b) => cmpNum(a.cashlessPct, b.cashlessPct),
        gp: (a, b) => cmpNum(a.grossProfit, b.grossProfit),
        gm: (a, b) => cmpNum(a.grossMarginPct, b.grossMarginPct),
      }),
    [machines, machineSort],
  );

  const timeSeries = rightPanelMode === 'dow' ? weekday : hourly;
  const maxTimeRev = Math.max(1, ...timeSeries.map((t) => t.revenue));

  const deadRows = drillView === 'slow_movers' ? slowMovers : deadStockSkus;

  return (
    <div className="space-y-5">
      {/* Section Header & Report-Only Controls */}
      <div className="oh-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[var(--accent)]" />
            <span>Co-op Mart Retail KPIs &amp; Department Intelligence</span>
          </h2>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            Retail profitability for <span className="font-medium text-[var(--ink)]">{periodLabel}</span> · Reconciles weighted supplier COGS, gross/net margins, wastage/shrinkage, payment channels, and SKU velocity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {machineList.length > 1 && (
            <select
              value={machineFilter}
              onChange={(e) => onChangeMachineFilter(e.target.value)}
              aria-label="Filter retail KPIs by counter"
              className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
            >
              <option value="all">All Counters ({machineList.length})</option>
              {machineList.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={onOpenCategoryModal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
          >
            <Tags className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              Manage Categories
              {kpis.uncategorizedProductCount > 0
                ? ` (${kpis.uncategorizedProductCount} unassigned)`
                : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenExpenseModal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
          >
            <Wallet className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              OPEX &amp; CAPEX
              {kpis.operatingExpensesTotal > 0 || kpis.capexTotal > 0
                ? ` (${currency} ${fmtMoney(kpis.operatingExpensesTotal)}${kpis.capexTotal > 0 ? ` · CAPEX ${fmtMoney(kpis.capexTotal)}` : ''})`
                : ''}
            </span>
          </button>
        </div>
      </div>

      {!kpis.hasSales ? (
        <div className="oh-panel rounded-xl p-6 text-center space-y-2">
          <div className="text-sm font-semibold">No POS Sales Found in {periodLabel}</div>
          <p className="text-xs text-[var(--muted)] max-w-xl mx-auto">
            Switch the period filter above or import POS sales exports (.xlsx / .csv) to view gross margin, department sales, best sellers, dead stock, and counter breakdowns.
          </p>
        </div>
      ) : (
        <>
          {/* 4-Pillar Retail KPI Grid */}
          <div data-pdf-block="vending-kpis" className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {/* Pillar 1: Revenue, Discounts & Velocity */}
            <div className="oh-panel rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="font-semibold uppercase tracking-wide text-[11px]">
                  Net POS Sales &amp; Velocity
                </span>
                <span className="font-mono-num">{kpis.activeDays} day(s)</span>
              </div>
              <div>
                <div className="text-xl font-bold font-mono-num">
                  {currency} {fmtMoney(kpis.totalSalesRevenue)}
                </div>
                <div className="text-xs text-[var(--muted)] font-mono-num mt-0.5">
                  {currency} {fmtMoney(kpis.dailyAvgRevenue)}/day · Disc {currency} {fmtMoney(kpis.discountsTotal)}
                </div>
              </div>
              <div className="pt-2 border-t border-[var(--line)] flex items-center justify-between text-xs">
                <span className="text-[var(--muted)]">Returns / Voids</span>
                <span className="font-mono-num font-medium">
                  {kpis.returnsCount} ret ({fmtMoney(kpis.returnsAmount)}) · {kpis.failedOrderCount} void
                </span>
              </div>
            </div>

            {/* Pillar 2: Gross & Net Profit */}
            <div className="oh-panel rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="font-semibold uppercase tracking-wide text-[11px]">
                  Gross &amp; Net Profit
                </span>
                <span className="font-mono-num">
                  Margin {kpis.grossMarginPct.toFixed(1)}%
                </span>
              </div>
              <div>
                <div
                  className={`text-xl font-bold font-mono-num ${
                    kpis.grossProfit >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                  }`}
                >
                  {currency} {fmtMoney(kpis.grossProfit)}
                  <span className="text-xs font-normal text-[var(--muted)]"> gross</span>
                </div>
                <div className="text-xs text-[var(--muted)] font-mono-num mt-0.5">
                  COGS {currency} {fmtMoney(kpis.reconciledCogs)} ({kpis.cogsReceiptMatchedPct.toFixed(0)}% matched)
                </div>
              </div>
              <div className="pt-2 border-t border-[var(--line)] space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">
                    Net After OPEX ({fmtMoney(kpis.operatingExpensesTotal)}) &amp; Shrink
                  </span>
                  <span
                    className={`font-mono-num font-semibold ${
                      kpis.netProfit >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                    }`}
                  >
                    {currency} {fmtMoney(kpis.netProfit)} ({kpis.netMarginPct.toFixed(1)}%)
                  </span>
                </div>
                {kpis.capexTotal > 0 && (
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--muted)]">
                      After CAPEX ({currency} {fmtMoney(kpis.capexTotal)})
                    </span>
                    <span
                      className={`font-mono-num font-semibold ${
                        kpis.netCashAfterCapex >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                      }`}
                    >
                      {currency} {fmtMoney(kpis.netCashAfterCapex)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Pillar 3: Wastage / Shrinkage & Inventory Value */}
            <div className="oh-panel rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="font-semibold uppercase tracking-wide text-[11px]">
                  Inventory &amp; Shrinkage
                </span>
                <span className="font-mono-num">{kpis.totalTrackedSkus} SKUs</span>
              </div>
              <div>
                <div className="text-xl font-bold font-mono-num">
                  {currency} {fmtMoney(kpis.netInventoryValue)}
                  <span className="text-xs font-normal text-[var(--muted)]"> value</span>
                </div>
                <div className="text-xs text-[var(--muted)] font-mono-num mt-0.5">
                  Wastage/Shrink: {currency} {fmtMoney(kpis.wastageShrinkageCost)} ({kpis.wastageShrinkageUnits}u)
                </div>
              </div>
              <div className="pt-2 border-t border-[var(--line)] flex items-center justify-between text-xs">
                <span className="text-[var(--muted)]">Reorder / Price Alerts</span>
                <span className="font-mono-num">
                  <span className={kpis.reorderAlertCount > 0 ? 'text-[var(--warn)] font-semibold' : 'text-[var(--ok)]'}>
                    {kpis.reorderAlertCount} reorder
                  </span>
                  {' · '}
                  <span className={kpis.priceInflationCount > 0 ? 'text-[var(--bad)] font-semibold' : ''}>
                    {kpis.priceInflationCount} cost↑
                  </span>
                </span>
              </div>
            </div>

            {/* Pillar 4: Payment Channels & Bank Match */}
            <div className="oh-panel rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="font-semibold uppercase tracking-wide text-[11px]">
                  Payment Mix &amp; Bank Match
                </span>
                <span className="font-mono-num">{kpis.cashlessMixPct.toFixed(1)}% QR/Card</span>
              </div>
              <div>
                <div className="text-xl font-bold font-mono-num">
                  {currency} {fmtMoney(kpis.cashlessBankVariance)}
                  <span className="text-xs font-normal text-[var(--muted)]"> bank diff</span>
                </div>
                <div className="text-xs text-[var(--muted)] font-mono-num mt-0.5">
                  QR {fmtMoney(kpis.qrRevenue)} · Card {fmtMoney(kpis.cardRevenue)} · Cash {fmtMoney(kpis.cashRevenue)}
                </div>
              </div>
              <div className="pt-2 border-t border-[var(--line)] flex items-center justify-between text-xs">
                <span className="text-[var(--muted)]">Stockout / Count Var.</span>
                <span className="font-mono-num">
                  <span
                    className={
                      kpis.outOfStockCount + kpis.criticalStockCount > 0
                        ? 'text-[var(--bad)] font-semibold'
                        : 'text-[var(--ok)]'
                    }
                  >
                    {kpis.outOfStockCount} out / {kpis.criticalStockCount + kpis.lowStockCount} low
                  </span>
                  {kpis.countedSkusCount > 0 && (
                    <span className="text-[var(--muted)]">
                      {' '}· {kpis.totalVarianceUnits >= 0 ? '+' : ''}
                      {kpis.totalVarianceUnits}u
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>

          {/* Retail Department & Category Breakdown */}
          <div data-pdf-block="category-breakdown" className="oh-panel rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-sm font-semibold flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[var(--accent)]" />
                  <span>Retail Department &amp; Category Performance</span>
                </h3>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Revenue share, units sold, and gross margin across all store departments. Click any sub-category row to filter the SKU table below.
                </p>
              </div>

              <div className="flex flex-wrap rounded-lg border border-[var(--line)] overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setGroupFilter('all');
                    setSubCategoryFilter('all');
                  }}
                  className={`px-2.5 py-1.5 cursor-pointer ${
                    groupFilter === 'all'
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                      : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  All Departments
                </button>
                {activeDepartmentRows.map((d) => (
                  <button
                    key={d.group}
                    type="button"
                    onClick={() => {
                      setGroupFilter(d.group);
                      setSubCategoryFilter('all');
                    }}
                    className={`px-2.5 py-1.5 border-l border-[var(--line)] cursor-pointer ${
                      groupFilter === d.group
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                        : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {d.group}
                  </button>
                ))}
              </div>
            </div>

            {/* Stacked Department Bar + Summary Cards */}
            <div className="p-4 border-b border-[var(--line)] bg-[var(--field)]/30 space-y-3">
              <div className="h-3 rounded-full overflow-hidden flex bg-[var(--line)]">
                {activeDepartmentRows.map((d, idx) =>
                  d.revenueSharePct > 0 ? (
                    <div
                      key={d.group}
                      style={{
                        width: `${d.revenueSharePct}%`,
                        backgroundColor: DEPT_COLORS[idx % DEPT_COLORS.length],
                      }}
                      className="transition-all"
                      title={`${d.group}: ${d.revenueSharePct.toFixed(1)}%`}
                    />
                  ) : null,
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {activeDepartmentRows.map((row, idx) => (
                  <div
                    key={row.group}
                    className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <span
                          style={{ backgroundColor: DEPT_COLORS[idx % DEPT_COLORS.length] }}
                          className="w-2.5 h-2.5 rounded-sm"
                        />
                        {row.group}
                      </span>
                      <span className="font-mono-num text-[var(--muted)]">
                        {row.revenueSharePct.toFixed(1)}% · {row.skuCount} SKU(s)
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between mt-1">
                      <span className="text-base font-bold font-mono-num">
                        {currency} {fmtMoney(row.revenue)}
                      </span>
                      <span className="text-xs font-mono-num text-[var(--muted)]">
                        {row.unitsSold} units
                      </span>
                    </div>
                    <div className="text-[11px] font-mono-num text-[var(--muted)] flex items-center justify-between">
                      <span>Profit: {currency} {fmtMoney(row.grossProfit)}</span>
                      <span className={row.grossMarginPct >= 20 ? 'text-[var(--ok)] font-medium' : ''}>
                        {row.grossMarginPct.toFixed(1)}% margin
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Sub-Category Performance Table */}
            <div className="overflow-auto">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-[var(--accent2)] text-white text-left">
                  <tr>
                    <SortTh label="Department" colKey="group" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} />
                    <SortTh label="Sub-Category" colKey="sub" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} />
                    <SortTh label="SKUs" colKey="skus" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label="Units Sold" colKey="units" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label={`Avg Price (${currency})`} colKey="avgPrice" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label={`Revenue (${currency})`} colKey="rev" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label="Share %" colKey="share" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label={`COGS (${currency})`} colKey="cogs" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label={`Gross Profit (${currency})`} colKey="gp" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                    <SortTh label="Margin %" colKey="gm" sort={subSort} onSort={(k, d) => setSubSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  </tr>
                </thead>
                <tbody>
                  {filteredSubCategories.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-6 text-center text-[var(--muted)]">
                        No sub-category sales found for this filter.
                      </td>
                    </tr>
                  ) : (
                    filteredSubCategories.map((sc) => {
                      const active = subCategoryFilter === sc.subCategory;
                      return (
                        <tr
                          key={`${sc.group}-${sc.subCategory}`}
                          onClick={() => {
                            setSubCategoryFilter((cur) =>
                              cur === sc.subCategory ? 'all' : sc.subCategory,
                            );
                            setDrillView('products');
                          }}
                          className={`border-b border-[var(--line)] cursor-pointer ${
                            active ? 'bg-[var(--accent)]/10 font-medium' : 'hover:bg-[var(--field)]'
                          }`}
                        >
                          <td className="py-2 px-3">
                            <span className={DEPT_TEXT_CLS[sc.group] || 'font-medium'}>
                              {sc.group}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-medium">
                            {sc.subCategory}
                            {active && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-ink)] text-[10px]">
                                Filtered
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right">{sc.skuCount}</td>
                          <td className="py-2 px-3 text-right">{sc.unitsSold}</td>
                          <td className="py-2 px-3 text-right">{fmtMoney(sc.avgPrice)}</td>
                          <td className="py-2 px-3 text-right font-semibold">{fmtMoney(sc.revenue)}</td>
                          <td className="py-2 px-3 text-right text-[var(--muted)]">
                            {sc.revenueSharePct.toFixed(1)}%
                          </td>
                          <td className="py-2 px-3 text-right text-[var(--muted)]">
                            {fmtMoney(sc.cogs)}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-semibold ${
                              sc.grossProfit >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                            }`}
                          >
                            {fmtMoney(sc.grossProfit)}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold">
                            {sc.grossMarginPct.toFixed(1)}%
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Counter Leaderboard + Peak Timing / Payment Channels */}
          <div data-pdf-block="machines-timing" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Counter / Outlet Ranking */}
            <div className="oh-panel rounded-xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold flex items-center gap-2">
                    <Store className="w-4 h-4 text-[var(--accent)]" />
                    <span>Counter / Outlet Performance</span>
                  </h3>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Sales revenue, QR/Card mix, and gross margin across checkout counters.
                  </p>
                </div>
              </div>
              <div className="overflow-auto flex-1">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                    <tr>
                      <SortTh label="Counter / Outlet" colKey="machine" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} variant="light" />
                      <SortTh label="Txns" colKey="orders" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                      <SortTh label="Valid %" colKey="success" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                      <SortTh label={`Revenue (${currency})`} colKey="rev" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                      <SortTh label="Daily Avg" colKey="daily" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                      <SortTh label="Cashless" colKey="cashless" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                      <SortTh label="Margin" colKey="gm" sort={machineSort} onSort={(k, d) => setMachineSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    </tr>
                  </thead>
                  <tbody>
                    {sortedMachines.map((m) => (
                      <tr key={m.machine} className="border-t border-[var(--line)] hover:bg-[var(--field)]/50">
                        <td className="py-2 px-3 font-medium">
                          <div>{m.machine}</div>
                          <div className="h-1.5 w-24 rounded-full bg-[var(--line)] overflow-hidden mt-1">
                            <div
                              style={{ width: `${Math.min(100, m.revenueSharePct)}%` }}
                              className="h-full bg-[var(--accent)]"
                            />
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right">
                          {m.validOrders}
                          {m.failedOrders > 0 && (
                            <span className="text-[var(--bad)]"> ({m.failedOrders}V)</span>
                          )}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-medium ${
                            m.successRatePct >= 97
                              ? 'text-[var(--ok)]'
                              : m.successRatePct >= 92
                                ? 'text-[var(--warn)]'
                                : 'text-[var(--bad)]'
                          }`}
                        >
                          {m.successRatePct.toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-right font-semibold">{fmtMoney(m.revenue)}</td>
                        <td className="py-2 px-3 text-right text-[var(--muted)]">
                          {fmtMoney(m.dailyAvgRevenue)}
                        </td>
                        <td className="py-2 px-3 text-right">{m.cashlessPct.toFixed(0)}%</td>
                        <td className="py-2 px-3 text-right font-semibold">
                          {m.grossMarginPct.toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Hourly / Weekday Timing OR Payment Method Breakdown */}
            <div className="oh-panel rounded-xl p-4 flex flex-col justify-between gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold flex items-center gap-2">
                    {rightPanelMode === 'payment' ? (
                      <CreditCard className="w-4 h-4 text-[var(--accent)]" />
                    ) : (
                      <Clock className="w-4 h-4 text-[var(--accent)]" />
                    )}
                    <span>
                      {rightPanelMode === 'payment'
                        ? 'Payment Channel Mix (Cash vs QR vs Card)'
                        : 'Peak Hours & Shopping Traffic'}
                    </span>
                  </h3>
                  <p className="text-xs text-[var(--muted)] mt-0.5 font-mono-num">
                    {kpis.peakHour
                      ? `Peak hour: ${kpis.peakHour.label} (${currency} ${fmtMoney(kpis.peakHour.revenue)})`
                      : 'Peak hour: —'}
                    {kpis.bestDow
                      ? ` · Best day: ${kpis.bestDow.label} (${currency} ${fmtMoney(kpis.bestDow.revenue)})`
                      : ''}
                  </p>
                </div>
                <div className="inline-flex rounded-lg border border-[var(--line)] overflow-hidden text-xs">
                  {(
                    [
                      ['hour', 'By Hour'],
                      ['dow', 'By Weekday'],
                      ['payment', 'Payments'],
                    ] as const
                  ).map(([mode, lbl]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => handleSwitchTimingMode(mode)}
                      className={`px-2.5 py-1 cursor-pointer ${
                        rightPanelMode === mode
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                          : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {rightPanelMode === 'payment' ? (
                <div className="space-y-2.5 pt-1">
                  {paymentBreakdown.map((pm, idx) => (
                    <div key={pm.bucket} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold">{pm.bucket}</span>
                        <span className="font-mono-num">
                          {currency} {fmtMoney(pm.revenue)} ({pm.sharePct.toFixed(1)}% · {pm.orders} txn)
                        </span>
                      </div>
                      <div className="h-2.5 rounded-full bg-[var(--line)] overflow-hidden">
                        <div
                          style={{
                            width: `${Math.max(0, Math.min(100, pm.sharePct))}%`,
                            backgroundColor: DEPT_COLORS[idx % DEPT_COLORS.length],
                          }}
                          className="h-full"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                (() => {
                  const w = 520;
                  const h = 154;
                  const padL = 10;
                  const padR = 10;
                  const padT = 12;
                  const padB = 24;
                  const plotW = w - padL - padR;
                  const plotH = h - padT - padB;
                  const slotW = plotW / timeSeries.length;
                  const barW = Math.max(8, Math.min(34, slotW - 4));
                  const peakKey =
                    rightPanelMode === 'hour' ? kpis.peakHour?.key : kpis.bestDow?.key;

                  return (
                    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto max-h-[180px] block">
                      <line
                        x1={padL}
                        y1={h - padB}
                        x2={w - padR}
                        y2={h - padB}
                        stroke="var(--line)"
                      />
                      {timeSeries.map((bucket, idx) => {
                        const bh = bucket.revenue > 0 ? Math.max(3, (plotH * bucket.revenue) / maxTimeRev) : 0;
                        const bx = padL + idx * slotW + (slotW - barW) / 2;
                        const by = h - padB - bh;
                        const isPeak = peakKey === bucket.key && bucket.revenue > 0;
                        const showLabel =
                          rightPanelMode === 'dow' || idx % 3 === 0 || isPeak;
                        return (
                          <g key={bucket.key}>
                            <rect
                              x={bx}
                              y={by}
                              width={barW}
                              height={bh}
                              rx={2}
                              fill={isPeak ? 'var(--ok)' : 'var(--accent)'}
                              opacity={isPeak ? 1 : 0.78}
                            >
                              <title>
                                {bucket.label}: {currency} {fmtMoney(bucket.revenue)} ({bucket.units} units · {bucket.orders} orders)
                              </title>
                            </rect>
                            {showLabel && (
                              <text
                                x={padL + idx * slotW + slotW / 2}
                                y={h - 7}
                                textAnchor="middle"
                                fontSize={rightPanelMode === 'hour' ? 9 : 10}
                                fontWeight={isPeak ? 'bold' : 'normal'}
                                fill={isPeak ? 'var(--ok)' : 'var(--muted)'}
                              >
                                {rightPanelMode === 'hour'
                                  ? String(bucket.key).padStart(2, '0')
                                  : bucket.label}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </svg>
                  );
                })()
              )}
            </div>
          </div>

          {/* Drilldown Intelligence Tables */}
          <div data-pdf-block="drilldown" className="oh-panel rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['products', `All SKU Profit (${filteredProducts.length})`],
                    ['top_sellers', `Top 20 Best Sellers (${topBestSellers.length})`],
                    ['highest_margin', `Highest Margin (${highestMarginSkus.length})`],
                    ['dead_stock', `Slow / Dead Stock (${deadStockSkus.length})`],
                    ['stock_risk', `Low Stock Alerts (${stockAlerts.length})`],
                    ['price_inflation', `Cost Changes (${supplierInflation.length})`],
                  ] as [DrillView, string][]
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setDrillView(k)}
                    className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                      drillView === k
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
                {subCategoryFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setSubCategoryFilter('all')}
                    className="ml-1 px-2 py-1 rounded-md border border-[var(--accent)] text-[var(--accent)] text-[11px] font-medium cursor-pointer"
                  >
                    Category: {subCategoryFilter} ×
                  </button>
                )}
              </div>

              {drillView === 'products' && (
                <div className="relative min-w-[210px]">
                  <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Search SKU, dept, or category…"
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg oh-field text-xs"
                  />
                </div>
              )}

              {(drillView === 'dead_stock' || drillView === 'slow_movers') && onChangeDeadStockDays && (
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-[var(--muted)]">No sales in:</span>
                  {[14, 30, 60, 90].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => onChangeDeadStockDays(d)}
                      className={`px-2 py-1 rounded-md border cursor-pointer font-mono-num ${
                        deadStockDays === d
                          ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--accent)] font-semibold'
                          : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="overflow-auto max-h-[440px] pdf-unscroll">
              {(drillView === 'products' || drillView === 'top_sellers' || drillView === 'highest_margin') && (() => {
                const rows =
                  drillView === 'top_sellers'
                    ? topBestSellers
                    : drillView === 'highest_margin'
                      ? highestMarginSkus
                      : filteredProducts;
                return (
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                      <tr>
                        {drillView !== 'products' && <th className="py-2 px-3 w-10">#</th>}
                        <SortTh label="Product" colKey="product" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} variant="light" />
                        <SortTh label="Department" colKey="group" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} variant="light" />
                        <SortTh label="Category" colKey="sub" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} variant="light" />
                        <SortTh label="Units" colKey="units" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                        <SortTh label="Price" colKey="avgPrice" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                        <SortTh label="Revenue" colKey="rev" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                        <SortTh label="Unit Cost" colKey="unitCost" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                        <SortTh label="Gross Profit" colKey="gp" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                        <SortTh label="Margin %" colKey="gm" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                        <SortTh label="In Stock" colKey="stock" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="asc" align="right" variant="light" />
                        <SortTh label="Days Left" colKey="days" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="asc" align="right" variant="light" />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.length === 0 ? (
                        <tr>
                          <td colSpan={drillView === 'products' ? 11 : 12} className="py-6 text-center text-[var(--muted)]">
                            No products match this filter.
                          </td>
                        </tr>
                      ) : (
                        rows.map((p, idx) => {
                          const risk = riskLabel(p.stockRisk);
                          return (
                            <tr key={p.normProductKey} className="border-t border-[var(--line)] hover:bg-[var(--field)]/45">
                              {drillView !== 'products' && (
                                <td className="py-2 px-3 font-mono-num text-[var(--muted)]">{idx + 1}</td>
                              )}
                              <td className="py-2 px-3 font-medium">{p.product}</td>
                              <td className="py-2 px-3">
                                <span className={DEPT_TEXT_CLS[p.group] || 'font-medium'}>
                                  {p.group}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-[var(--muted)]">{p.subCategory}</td>
                              <td className="py-2 px-3 text-right">{p.unitsSold}</td>
                              <td className="py-2 px-3 text-right">{fmtMoney(p.avgPrice)}</td>
                              <td className="py-2 px-3 text-right font-semibold">{fmtMoney(p.revenue)}</td>
                              <td className="py-2 px-3 text-right">
                                {p.unitCost != null ? (
                                  <span>
                                    {fmtMoney(p.unitCost)}
                                    {p.costSource === 'machine' && (
                                      <span className="text-[10px] text-[var(--muted)]"> (POS)</span>
                                    )}
                                  </span>
                                ) : (
                                  <span className="text-[var(--muted)]">—</span>
                                )}
                              </td>
                              <td
                                className={`py-2 px-3 text-right font-semibold ${
                                  p.grossProfit >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                                }`}
                              >
                                {fmtMoney(p.grossProfit)}
                              </td>
                              <td className="py-2 px-3 text-right font-semibold">
                                {p.grossMarginPct != null ? `${p.grossMarginPct.toFixed(1)}%` : '—'}
                              </td>
                              <td className="py-2 px-3 text-right">
                                {p.inStock != null ? p.inStock : '—'}
                              </td>
                              <td className={`py-2 px-3 text-right ${risk.cls}`}>
                                {p.daysRemaining != null ? `${p.daysRemaining.toFixed(1)}d` : risk.text}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                );
              })()}

              {drillView === 'stock_risk' && (
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                    <tr>
                      <th className="py-2 px-3">SKU</th>
                      <th className="py-2 px-3">Size</th>
                      <th className="py-2 px-3">Department · Category</th>
                      <th className="py-2 px-3 text-right">In Stock</th>
                      <th className="py-2 px-3 text-right">Min Stock</th>
                      <th className="py-2 px-3 text-right">Reorder Qty</th>
                      <th className="py-2 px-3 text-right">Days Left</th>
                      <th className="py-2 px-3 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stockAlerts.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-[var(--muted)]">
                          All tracked SKUs are above Min Stock threshold and have healthy stock coverage.
                        </td>
                      </tr>
                    ) : (
                      stockAlerts.map((s) => {
                        const r = riskLabel(s.risk);
                        return (
                          <tr key={s.skuKey} className="border-t border-[var(--line)]">
                            <td className="py-2 px-3 font-medium">{s.productName}</td>
                            <td className="py-2 px-3 text-[var(--muted)]">{s.sizeLabel}</td>
                            <td className="py-2 px-3">
                              {s.group} · <span className="text-[var(--muted)]">{s.subCategory}</span>
                            </td>
                            <td className="py-2 px-3 text-right font-semibold">{s.inStock}</td>
                            <td className="py-2 px-3 text-right text-[var(--muted)]">{s.minStock}</td>
                            <td className="py-2 px-3 text-right font-semibold text-[var(--accent)]">
                              {s.suggestedReorderQty > 0 ? `+${s.suggestedReorderQty}` : '—'}
                            </td>
                            <td className="py-2 px-3 text-right">
                              {s.daysRemaining != null ? `${s.daysRemaining.toFixed(1)}d` : '—'}
                            </td>
                            <td className={`py-2 px-3 text-right ${r.cls}`}>
                              <span className="inline-flex items-center gap-1 justify-end">
                                <AlertTriangle className="w-3 h-3" />
                                {r.text}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              )}

              {(drillView === 'dead_stock' || drillView === 'slow_movers') && (
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                    <tr>
                      <th className="py-2 px-3">SKU</th>
                      <th className="py-2 px-3">Size</th>
                      <th className="py-2 px-3">Department · Category</th>
                      <th className="py-2 px-3 text-right">Purchased</th>
                      <th className="py-2 px-3 text-right">In Stock</th>
                      <th className="py-2 px-3 text-right">Last Sale</th>
                      <th className="py-2 px-3 text-right">Days Idle</th>
                      <th className="py-2 px-3 text-right">Tied Capital ({currency})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deadRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-[var(--muted)]">
                          No slow-moving or dead stock detected (threshold: {deadStockDays}+ days with no sales).
                        </td>
                      </tr>
                    ) : (
                      deadRows.map((s) => (
                        <tr key={s.skuKey} className="border-t border-[var(--line)]">
                          <td className="py-2 px-3 font-medium">{s.productName}</td>
                          <td className="py-2 px-3 text-[var(--muted)]">{s.sizeLabel}</td>
                          <td className="py-2 px-3">
                            {s.group} · <span className="text-[var(--muted)]">{s.subCategory}</span>
                          </td>
                          <td className="py-2 px-3 text-right">{s.bought}</td>
                          <td className="py-2 px-3 text-right font-semibold">{s.inStock}</td>
                          <td className="py-2 px-3 text-right font-mono-num text-[var(--muted)]">
                            {s.lastSaleDate || 'Never'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-num text-[var(--warn)] font-semibold">
                            {s.daysSinceLastSale != null ? `${s.daysSinceLastSale}d` : '0 sales'}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold">
                            {s.stockValue != null ? (
                              fmtMoney(s.stockValue)
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[var(--muted)]">
                                <Package className="w-3 h-3" /> —
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}

              {drillView === 'price_inflation' && (
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                    <tr>
                      <th className="py-2 px-3">SKU</th>
                      <th className="py-2 px-3">Size</th>
                      <th className="py-2 px-3">Supplier</th>
                      <th className="py-2 px-3 text-right">Prev Cost</th>
                      <th className="py-2 px-3 text-right">Latest Cost</th>
                      <th className="py-2 px-3 text-right">Cost Change</th>
                      <th className="py-2 px-3 text-right">POS Sell Price</th>
                      <th className="py-2 px-3 text-right">Last Invoice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {supplierInflation.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-[var(--muted)]">
                          No significant supplier cost changes detected across repeated invoices.
                        </td>
                      </tr>
                    ) : (
                      supplierInflation.map((r, i) => (
                        <tr key={`${r.productName}-${i}`} className="border-t border-[var(--line)]">
                          <td className="py-2 px-3 font-medium">{r.productName}</td>
                          <td className="py-2 px-3 text-[var(--muted)]">{r.sizeLabel}</td>
                          <td className="py-2 px-3">{r.supplier || '—'}</td>
                          <td className="py-2 px-3 text-right text-[var(--muted)]">{fmtMoney(r.prevCost)}</td>
                          <td className="py-2 px-3 text-right font-semibold">{fmtMoney(r.latestCost)}</td>
                          <td
                            className={`py-2 px-3 text-right font-semibold ${
                              r.changePct > 0 ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
                            }`}
                          >
                            {r.changePct >= 0 ? '+' : ''}
                            {r.changePct.toFixed(1)}%
                          </td>
                          <td className="py-2 px-3 text-right">
                            {r.sellingPrice != null ? fmtMoney(r.sellingPrice) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-num text-[var(--muted)]">
                            {r.lastPurchaseDate || '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
