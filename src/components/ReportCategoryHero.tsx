import React, { useMemo, useState } from 'react';
import { BarChart2, Compass, PieChart, Tags, TrendingUp } from 'lucide-react';
import type { ProductCategoryGroup } from '../types/app';
import {
  REPORT_CATEGORY_GROUPS,
  type ReportVendingAnalytics,
} from '../services/reportKpiLogic';
import { fmtMoney, round2 } from '../services/storage';

export type HeroChartType = 'bar' | 'pie' | 'radar';
export type HeroMetricFocus = 'profit' | 'sales';

interface ReportCategoryHeroProps {
  analytics: ReportVendingAnalytics;
  machineList: string[];
  machineFilter: string;
  onChangeMachineFilter: (machine: string) => void;
  periodLabel: string;
  currency: string;
  canResetPeriod: boolean;
  onResetPeriod: () => void;
  onOpenCategoryModal: () => void;
  chartType?: HeroChartType;
  onChangeChartType?: (mode: HeroChartType) => void;
  metricFocus?: HeroMetricFocus;
  onChangeMetricFocus?: (focus: HeroMetricFocus) => void;
  groupScope?: 'all' | ProductCategoryGroup;
  onChangeGroupScope?: (scope: 'all' | ProductCategoryGroup) => void;
}

const SLICE_PALETTE = [
  '#0057a8', // Royal Blue
  '#00a83f', // Emerald
  '#d49b1a', // Gold
  '#e11d48', // Crimson
  '#7c3aed', // Violet
  '#0891b2', // Cyan
  '#ea580c', // Orange
  '#475569', // Slate
];

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeDonutArc(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = endAngle - startAngle;
  if (sweep >= 359.99) {
    const p1 = polarToCartesian(cx, cy, rOuter, 0);
    const p2 = polarToCartesian(cx, cy, rOuter, 180);
    const i1 = polarToCartesian(cx, cy, rInner, 0);
    const i2 = polarToCartesian(cx, cy, rInner, 180);
    return [
      `M ${p1.x} ${p1.y}`,
      `A ${rOuter} ${rOuter} 0 1 1 ${p2.x} ${p2.y}`,
      `A ${rOuter} ${rOuter} 0 1 1 ${p1.x} ${p1.y}`,
      `L ${i1.x} ${i1.y}`,
      `A ${rInner} ${rInner} 0 1 0 ${i2.x} ${i2.y}`,
      `A ${rInner} ${rInner} 0 1 0 ${i1.x} ${i1.y}`,
      'Z',
    ].join(' ');
  }
  const startOuter = polarToCartesian(cx, cy, rOuter, endAngle);
  const endOuter = polarToCartesian(cx, cy, rOuter, startAngle);
  const startInner = polarToCartesian(cx, cy, rInner, endAngle);
  const endInner = polarToCartesian(cx, cy, rInner, startAngle);
  const largeArc = sweep <= 180 ? '0' : '1';
  return [
    `M ${startOuter.x} ${startOuter.y}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 0 ${endOuter.x} ${endOuter.y}`,
    `L ${endInner.x} ${endInner.y}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 1 ${startInner.x} ${startInner.y}`,
    'Z',
  ].join(' ');
}

export const ReportCategoryHero: React.FC<ReportCategoryHeroProps> = ({
  analytics,
  machineList,
  machineFilter,
  onChangeMachineFilter,
  periodLabel,
  currency,
  canResetPeriod,
  onResetPeriod,
  onOpenCategoryModal,
  chartType: controlledChartType,
  onChangeChartType,
  metricFocus: controlledMetricFocus,
  onChangeMetricFocus,
  groupScope: controlledGroupScope,
  onChangeGroupScope,
}) => {
  const [internalChartType, setInternalChartType] = useState<HeroChartType>('bar');
  const [internalMetricFocus, setInternalMetricFocus] = useState<HeroMetricFocus>('profit');
  const [internalGroupScope, setInternalGroupScope] = useState<'all' | ProductCategoryGroup>('all');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const chartType = controlledChartType ?? internalChartType;
  const setChartType = (mode: HeroChartType) => {
    if (onChangeChartType) onChangeChartType(mode);
    else setInternalChartType(mode);
  };

  const metricFocus = controlledMetricFocus ?? internalMetricFocus;
  const setMetricFocus = (focus: HeroMetricFocus) => {
    if (onChangeMetricFocus) onChangeMetricFocus(focus);
    else setInternalMetricFocus(focus);
  };

  const groupScope = controlledGroupScope ?? internalGroupScope;
  const setGroupScope = (scope: 'all' | ProductCategoryGroup) => {
    if (onChangeGroupScope) onChangeGroupScope(scope);
    else setInternalGroupScope(scope);
  };

  const { kpis, subCategories, categoryGroups, products } = analytics;

  const activeDepartments = useMemo(() => {
    const active = categoryGroups.filter((g) => g.skuCount > 0 || g.revenue !== 0 || g.unitsSold !== 0);
    return active.length > 0 ? active : categoryGroups.slice(0, 4);
  }, [categoryGroups]);

  const scopedSubs = useMemo(() => {
    const base =
      groupScope === 'all'
        ? subCategories
        : subCategories.filter((s) => s.group === groupScope);
    return base
      .slice()
      .sort((a, b) =>
        metricFocus === 'profit'
          ? b.grossProfit - a.grossProfit || b.revenue - a.revenue
          : b.revenue - a.revenue || b.grossProfit - a.grossProfit,
      );
  }, [subCategories, groupScope, metricFocus]);

  const totalScopedRevenue = useMemo(
    () => round2(scopedSubs.reduce((a, s) => a + s.revenue, 0)),
    [scopedSubs],
  );
  const totalScopedProfit = useMemo(
    () => round2(scopedSubs.reduce((a, s) => a + s.grossProfit, 0)),
    [scopedSubs],
  );
  const scopedMarginPct =
    totalScopedRevenue > 0 ? round2((totalScopedProfit / totalScopedRevenue) * 100) : 0;

  const topProfitCat = useMemo(() => {
    if (!scopedSubs.length) return null;
    return scopedSubs.slice().sort((a, b) => b.grossProfit - a.grossProfit)[0];
  }, [scopedSubs]);

  const highestMarginCat = useMemo(() => {
    const eligible = scopedSubs.filter((s) => s.unitsSold >= 3 && s.revenue > 0);
    const pool = eligible.length > 0 ? eligible : scopedSubs.filter((s) => s.revenue > 0);
    if (!pool.length) return null;
    return pool.slice().sort((a, b) => b.grossMarginPct - a.grossMarginPct)[0];
  }, [scopedSubs]);

  const topSkuInWinner = useMemo(() => {
    if (!topProfitCat) return null;
    return (
      products
        .filter((p) => p.subCategory === topProfitCat.subCategory)
        .sort((a, b) => b.grossProfit - a.grossProfit)[0] || null
    );
  }, [products, topProfitCat]);

  const deptProfitMix = useMemo(() => {
    const ranked = categoryGroups
      .filter((g) => g.grossProfit > 0 || g.revenue > 0)
      .slice()
      .sort((a, b) => b.grossProfit - a.grossProfit);
    const posTotal = Math.max(
      1,
      ranked.reduce((sum, g) => sum + Math.max(0, g.grossProfit), 0),
    );
    return ranked.slice(0, 5).map((g, idx) => ({
      group: g.group,
      grossProfit: g.grossProfit,
      grossMarginPct: g.grossMarginPct,
      sharePct: round2((Math.max(0, g.grossProfit) / posTotal) * 100),
      color: SLICE_PALETTE[idx % SLICE_PALETTE.length],
    }));
  }, [categoryGroups]);

  const pieSlices = useMemo(() => {
    const positiveList: Array<{
      label: string;
      group: ProductCategoryGroup;
      revenue: number;
      grossProfit: number;
      grossMarginPct: number;
      unitsSold: number;
      val: number;
    }> = scopedSubs.map((s) => ({
      label: s.subCategory,
      group: s.group,
      revenue: s.revenue,
      grossProfit: s.grossProfit,
      grossMarginPct: s.grossMarginPct,
      unitsSold: s.unitsSold,
      val: Math.max(0, metricFocus === 'profit' ? s.grossProfit : s.revenue),
    }));
    const sorted = positiveList.filter((x) => x.val > 0);
    const top = sorted.slice(0, 7);
    const rest = sorted.slice(7);
    if (rest.length > 0) {
      const restRev = round2(rest.reduce((a, r) => a + r.revenue, 0));
      const restProf = round2(rest.reduce((a, r) => a + r.grossProfit, 0));
      const restUnits = rest.reduce((a, r) => a + r.unitsSold, 0);
      const restVal = round2(rest.reduce((a, r) => a + r.val, 0));
      top.push({
        label: `Other (${rest.length} categories)`,
        group: 'Other',
        revenue: restRev,
        grossProfit: restProf,
        grossMarginPct: restRev > 0 ? round2((restProf / restRev) * 100) : 0,
        unitsSold: restUnits,
        val: restVal,
      });
    }
    const sumVal = top.reduce((a, x) => a + x.val, 0);
    let cursor = 0;
    return top.map((item, idx) => {
      const share = sumVal > 0 ? (item.val / sumVal) * 100 : 0;
      const sweep = sumVal > 0 ? (item.val / sumVal) * 360 : 0;
      const startAngle = cursor;
      const endAngle = cursor + sweep;
      cursor = endAngle;
      return {
        ...item,
        color: SLICE_PALETTE[idx % SLICE_PALETTE.length],
        sharePct: round2(share),
        startAngle,
        endAngle,
      };
    });
  }, [scopedSubs, metricFocus]);

  const radarData = useMemo(() => {
    const axes = scopedSubs.slice(0, 8);
    const maxAxisVal = Math.max(
      1,
      ...axes.map((a) => Math.max(a.revenue, Math.max(0, a.grossProfit))),
    );
    return { axes, maxAxisVal };
  }, [scopedSubs]);

  const activeSlice = hoveredIdx != null ? pieSlices[hoveredIdx] || null : null;

  return (
    <div data-pdf-block="hero" className="oh-panel rounded-xl overflow-hidden">
      {/* Hero Header & Chart Mode Controls */}
      <div className="px-5 py-4 border-b border-[var(--line)] flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="text-xs text-[var(--muted)] flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--accent)]">Sales &amp; Profit Department Hero</span>
            <span aria-hidden="true">·</span>
            <span>{periodLabel}</span>
            {machineFilter !== 'all' && (
              <>
                <span aria-hidden="true">·</span>
                <span>{machineFilter}</span>
              </>
            )}
          </div>
          <h2 className="font-display text-lg sm:text-xl font-bold tracking-tight text-balance">
            {kpis.hasSales && topProfitCat ? (
              <>
                <span className="text-[var(--accent)]">{topProfitCat.subCategory}</span> generates the most profit at{' '}
                <span className="font-mono-num">
                  {currency} {fmtMoney(topProfitCat.grossProfit)}
                </span>{' '}
                <span className="text-sm font-semibold text-[var(--muted)] font-mono-num">
                  ({topProfitCat.grossMarginPct.toFixed(1)}% margin)
                </span>
              </>
            ) : (
              'Department Sales & Profit Distribution'
            )}
          </h2>
          <p className="text-xs text-[var(--muted)]">
            Compare POS net revenue against reconciled gross profit across store departments and product categories to spot your highest-earning lines.
          </p>
        </div>

        {/* Interactive Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Chart visualization type"
            className="inline-flex rounded-lg border border-[var(--line)] overflow-hidden text-xs"
          >
            {(
              [
                ['bar', 'Bar', BarChart2],
                ['pie', 'Pie / Donut', PieChart],
                ['radar', 'Radar', Compass],
              ] as const
            ).map(([mode, lbl, Icon]) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setChartType(mode);
                  setHoveredIdx(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 cursor-pointer transition-colors ${
                  chartType === mode
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                    : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{lbl}</span>
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="Chart metric focus"
            className="inline-flex rounded-lg border border-[var(--line)] overflow-hidden text-xs"
          >
            {(
              [
                ['profit', 'Most Profit'],
                ['sales', 'Top Sales'],
              ] as const
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMetricFocus(m);
                  setHoveredIdx(null);
                }}
                className={`px-2.5 py-1.5 cursor-pointer transition-colors ${
                  metricFocus === m
                    ? 'bg-[var(--ink)] text-[var(--panel)] font-semibold'
                    : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {machineList.length > 1 && (
            <select
              value={machineFilter}
              onChange={(e) => onChangeMachineFilter(e.target.value)}
              aria-label="Filter hero chart by counter"
              className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
            >
              <option value="all">All Counters</option>
              {machineList.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Empty State */}
      {!kpis.hasSales || scopedSubs.length === 0 ? (
        <div className="p-8 text-center space-y-2">
          <TrendingUp className="w-7 h-7 text-[var(--muted)] mx-auto opacity-60" />
          <div className="text-sm font-semibold">
            No POS category sales data in {periodLabel}
          </div>
          <p className="text-xs text-[var(--muted)] max-w-md mx-auto">
            Import POS sales exports (.xlsx / .csv) or adjust your period filter to visualize which store departments and product categories generate the highest profit.
          </p>
          {canResetPeriod && (
            <button
              type="button"
              onClick={onResetPeriod}
              className="mt-2 px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
            >
              Show all dates
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[1.45fr_1fr] divide-y lg:divide-y-0 lg:divide-x divide-[var(--line)]">
          {/* Left: Interactive Graph Canvas */}
          <div className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap rounded-lg border border-[var(--line)] overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setGroupScope('all');
                    setHoveredIdx(null);
                  }}
                  className={`px-2.5 py-1 cursor-pointer ${
                    groupScope === 'all'
                      ? 'bg-[var(--accent)]/15 text-[var(--accent)] font-semibold'
                      : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  All Departments
                </button>
                {activeDepartments.map((d) => (
                  <button
                    key={d.group}
                    type="button"
                    onClick={() => {
                      setGroupScope(d.group);
                      setHoveredIdx(null);
                    }}
                    className={`px-2.5 py-1 border-l border-[var(--line)] cursor-pointer ${
                      groupScope === d.group
                        ? 'bg-[var(--accent)]/15 text-[var(--accent)] font-semibold'
                        : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {d.group}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-3 text-[11px] text-[var(--muted)]">
                {chartType !== 'pie' && (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[var(--accent)] inline-block" />
                      Net Sales
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[var(--ok)] inline-block" />
                      Gross Profit
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* 1. BAR CHART */}
            {chartType === 'bar' && (() => {
              const rows = scopedSubs.slice(0, 12);
              const maxVal = Math.max(
                1,
                ...rows.map((r) => Math.max(r.revenue, Math.abs(r.grossProfit))),
              );
              const svgW = 640;
              const labelW = 148;
              const plotL = labelW + 10;
              const plotR = svgW - 118;
              const plotW = plotR - plotL;
              const rowH = 26;
              const padT = 8;
              const padB = 24;
              const svgH = padT + rows.length * rowH + padB;
              const ticks = [0, 0.25, 0.5, 0.75, 1];
              const hoveredRow = hoveredIdx != null ? rows[hoveredIdx] || null : null;

              return (
                <div className="space-y-2">
                  <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto block">
                    {ticks.map((t) => {
                      const gx = plotL + plotW * t;
                      const tickVal = round2(maxVal * t);
                      return (
                        <g key={t}>
                          <line
                            x1={gx}
                            y1={padT}
                            x2={gx}
                            y2={svgH - padB}
                            stroke="var(--line)"
                            strokeDasharray={t === 0 ? undefined : '2 3'}
                          />
                          <text
                            x={gx}
                            y={svgH - 7}
                            textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'}
                            fontSize={9}
                            fill="var(--muted)"
                          >
                            {t === 0 ? '0' : `${currency} ${tickVal >= 1000 ? `${(tickVal / 1000).toFixed(1)}k` : fmtMoney(tickVal)}`}
                          </text>
                        </g>
                      );
                    })}

                    {rows.map((sc, idx) => {
                      const y0 = padT + idx * rowH;
                      const revW = sc.revenue > 0 ? Math.max(2, (sc.revenue / maxVal) * plotW) : 0;
                      const profW =
                        Math.abs(sc.grossProfit) > 0
                          ? Math.max(2, (Math.abs(sc.grossProfit) / maxVal) * plotW)
                          : 0;
                      const isNeg = sc.grossProfit < 0;
                      const isHovered = hoveredIdx === idx;
                      const shortCat =
                        sc.subCategory.length > 22
                          ? `${sc.subCategory.slice(0, 20)}…`
                          : sc.subCategory;
                      const tipX = plotL + Math.max(revW, profW) + 6;

                      return (
                        <g
                          key={sc.subCategory}
                          onMouseEnter={() => setHoveredIdx(idx)}
                          onMouseLeave={() => setHoveredIdx(null)}
                          className="cursor-pointer"
                        >
                          {isHovered && (
                            <rect
                              x={0}
                              y={y0}
                              width={svgW}
                              height={rowH - 2}
                              rx={4}
                              fill="var(--field)"
                            />
                          )}
                          <text
                            x={labelW}
                            y={y0 + 15}
                            textAnchor="end"
                            fontSize={10.5}
                            fontWeight={isHovered ? 'bold' : 'normal'}
                            fill={isHovered ? 'var(--ink)' : 'var(--muted)'}
                          >
                            {shortCat}
                          </text>

                          <rect
                            x={plotL}
                            y={y0 + 4}
                            width={revW}
                            height={7.5}
                            rx={2}
                            fill="var(--accent)"
                            opacity={hoveredIdx == null || isHovered ? 0.88 : 0.5}
                          >
                            <title>
                              {sc.subCategory} · Sales: {currency} {fmtMoney(sc.revenue)}
                            </title>
                          </rect>

                          <rect
                            x={plotL}
                            y={y0 + 13}
                            width={profW}
                            height={7.5}
                            rx={2}
                            fill={isNeg ? 'var(--bad)' : 'var(--ok)'}
                            opacity={hoveredIdx == null || isHovered ? 0.95 : 0.55}
                          >
                            <title>
                              {sc.subCategory} · Gross Profit: {currency} {fmtMoney(sc.grossProfit)} ({sc.grossMarginPct.toFixed(1)}% margin)
                            </title>
                          </rect>

                          <text
                            x={Math.min(tipX, svgW - 112)}
                            y={y0 + 15}
                            fontSize={9.5}
                            fontWeight="600"
                            fill={isNeg ? 'var(--bad)' : 'var(--ink)'}
                          >
                            {fmtMoney(sc.grossProfit)} ({sc.grossMarginPct.toFixed(0)}%)
                          </text>
                        </g>
                      );
                    })}
                  </svg>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-num text-[var(--muted)] pt-1 border-t border-[var(--line)]/70">
                    {hoveredRow ? (
                      <>
                        <span className="font-sans font-semibold text-[var(--ink)]">
                          {hoveredRow.subCategory} ({hoveredRow.group})
                        </span>
                        <span>
                          {hoveredRow.unitsSold}u · Sales {currency} {fmtMoney(hoveredRow.revenue)} · Profit{' '}
                          <span className={hoveredRow.grossProfit >= 0 ? 'text-[var(--ok)] font-semibold' : 'text-[var(--bad)] font-semibold'}>
                            {currency} {fmtMoney(hoveredRow.grossProfit)}
                          </span>{' '}
                          ({hoveredRow.grossMarginPct.toFixed(1)}%)
                        </span>
                      </>
                    ) : (
                      <>
                        <span>Hover any bar for unit count, exact sales, and margin</span>
                        <span>Labels show Gross Profit ({currency}) &amp; Margin %</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* 2. PIE / DONUT CHART */}
            {chartType === 'pie' && (
              <div className="grid grid-cols-1 sm:grid-cols-[220px_1fr] gap-5 items-center py-2">
                <div className="relative mx-auto w-[210px] h-[210px]">
                  <svg viewBox="0 0 220 220" className="w-full h-full block">
                    {pieSlices.length === 0 ? (
                      <circle
                        cx={110}
                        cy={110}
                        r={82}
                        fill="none"
                        stroke="var(--line)"
                        strokeWidth={28}
                      />
                    ) : (
                      pieSlices.map((sl, idx) => {
                        const isActive = hoveredIdx === idx;
                        const rOuter = isActive ? 98 : 92;
                        const rInner = 56;
                        const d = describeDonutArc(
                          110,
                          110,
                          rOuter,
                          rInner,
                          sl.startAngle,
                          sl.endAngle,
                        );
                        return (
                          <path
                            key={sl.label}
                            d={d}
                            fill={sl.color}
                            stroke="var(--panel)"
                            strokeWidth={2}
                            opacity={hoveredIdx == null || isActive ? 1 : 0.45}
                            onMouseEnter={() => setHoveredIdx(idx)}
                            onMouseLeave={() => setHoveredIdx(null)}
                            className="cursor-pointer transition-opacity"
                          >
                            <title>
                              {sl.label} ({sl.group}): {currency}{' '}
                              {fmtMoney(metricFocus === 'profit' ? sl.grossProfit : sl.revenue)} (
                              {sl.sharePct.toFixed(1)}%) · Margin {sl.grossMarginPct.toFixed(1)}%
                            </title>
                          </path>
                        );
                      })
                    )}
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-6">
                    <span className="text-[10px] text-[var(--muted)] uppercase tracking-wide truncate max-w-[100px]">
                      {activeSlice
                        ? activeSlice.label
                        : metricFocus === 'profit'
                          ? 'Total Profit'
                          : 'Total Sales'}
                    </span>
                    <span className="text-sm font-bold font-mono-num mt-0.5">
                      {currency}{' '}
                      {fmtMoney(
                        activeSlice
                          ? metricFocus === 'profit'
                            ? activeSlice.grossProfit
                            : activeSlice.revenue
                          : metricFocus === 'profit'
                            ? totalScopedProfit
                            : totalScopedRevenue,
                      )}
                    </span>
                    <span className="text-[11px] font-mono-num text-[var(--ok)]">
                      {activeSlice
                        ? `${activeSlice.sharePct.toFixed(1)}% share`
                        : `${scopedMarginPct.toFixed(1)}% margin`}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {pieSlices.length === 0 ? (
                    <div className="text-xs text-[var(--muted)]">
                      No positive {metricFocus === 'profit' ? 'profit' : 'sales'} slices to display.
                    </div>
                  ) : (
                    pieSlices.map((sl, idx) => {
                      const isActive = hoveredIdx === idx;
                      return (
                        <div
                          key={sl.label}
                          onMouseEnter={() => setHoveredIdx(idx)}
                          onMouseLeave={() => setHoveredIdx(null)}
                          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
                            isActive ? 'bg-[var(--field)]' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              style={{ backgroundColor: sl.color }}
                              className="w-2.5 h-2.5 rounded-sm shrink-0"
                            />
                            <span className="font-medium truncate">{sl.label}</span>
                          </div>
                          <div className="flex items-center gap-2.5 font-mono-num shrink-0">
                            <span className="font-semibold">
                              {currency} {fmtMoney(metricFocus === 'profit' ? sl.grossProfit : sl.revenue)}
                            </span>
                            <span className="text-[var(--muted)] w-11 text-right">
                              {sl.sharePct.toFixed(1)}%
                            </span>
                            <span className="text-[11px] text-[var(--ok)] w-11 text-right">
                              {sl.grossMarginPct.toFixed(0)}%m
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* 3. RADAR CHART */}
            {chartType === 'radar' && (() => {
              const { axes, maxAxisVal } = radarData;
              if (axes.length < 3) {
                return (
                  <div className="py-10 text-center space-y-2">
                    <p className="text-xs text-[var(--muted)]">
                      Radar view needs at least 3 active product sub-categories ({axes.length} currently in scope). Switch to <strong>Bar</strong> or <strong>Pie / Donut</strong> view.
                    </p>
                  </div>
                );
              }

              const cx = 230;
              const cy = 152;
              const radius = 104;
              const n = axes.length;
              const rings = [0.25, 0.5, 0.75, 1];

              const pointFor = (idx: number, val: number) => {
                const ratio = Math.max(0, Math.min(1, val / maxAxisVal));
                const angle = (360 / n) * idx;
                return polarToCartesian(cx, cy, radius * ratio, angle);
              };

              const salesPoly = axes
                .map((a, i) => {
                  const p = pointFor(i, a.revenue);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(' ');

              const profitPoly = axes
                .map((a, i) => {
                  const p = pointFor(i, Math.max(0, a.grossProfit));
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(' ');

              return (
                <div className="space-y-2">
                  <svg viewBox="0 0 460 310" className="w-full max-w-[520px] mx-auto h-auto block">
                    {rings.map((r) => {
                      const ringPts = axes
                        .map((_, i) => {
                          const p = polarToCartesian(cx, cy, radius * r, (360 / n) * i);
                          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                        })
                        .join(' ');
                      return (
                        <polygon
                          key={r}
                          points={ringPts}
                          fill="none"
                          stroke="var(--line)"
                          strokeWidth={1}
                          strokeDasharray={r < 1 ? '3 3' : undefined}
                        />
                      );
                    })}

                    {axes.map((a, i) => {
                      const angle = (360 / n) * i;
                      const outer = polarToCartesian(cx, cy, radius, angle);
                      const labelPos = polarToCartesian(cx, cy, radius + 24, angle);
                      const anchor =
                        Math.abs(labelPos.x - cx) < 12
                          ? 'middle'
                          : labelPos.x > cx
                            ? 'start'
                            : 'end';
                      const shortName =
                        a.subCategory.length > 18
                          ? `${a.subCategory.slice(0, 16)}…`
                          : a.subCategory;
                      return (
                        <g key={a.subCategory}>
                          <line
                            x1={cx}
                            y1={cy}
                            x2={outer.x}
                            y2={outer.y}
                            stroke="var(--line)"
                            strokeWidth={1}
                          />
                          <text
                            x={labelPos.x}
                            y={labelPos.y - 2}
                            textAnchor={anchor}
                            fontSize={10}
                            fontWeight={hoveredIdx === i ? 'bold' : 'normal'}
                            fill={hoveredIdx === i ? 'var(--ink)' : 'var(--muted)'}
                          >
                            {shortName}
                          </text>
                          <text
                            x={labelPos.x}
                            y={labelPos.y + 9}
                            textAnchor={anchor}
                            fontSize={9}
                            fill="var(--ok)"
                          >
                            +{currency} {fmtMoney(a.grossProfit)}
                          </text>
                        </g>
                      );
                    })}

                    <polygon
                      points={salesPoly}
                      fill="var(--accent)"
                      fillOpacity={0.14}
                      stroke="var(--accent)"
                      strokeWidth={2.25}
                    />
                    <polygon
                      points={profitPoly}
                      fill="var(--ok)"
                      fillOpacity={0.28}
                      stroke="var(--ok)"
                      strokeWidth={2.25}
                    />

                    {axes.map((a, i) => {
                      const ps = pointFor(i, a.revenue);
                      const pp = pointFor(i, Math.max(0, a.grossProfit));
                      return (
                        <g
                          key={`pts-${a.subCategory}`}
                          onMouseEnter={() => setHoveredIdx(i)}
                          onMouseLeave={() => setHoveredIdx(null)}
                          className="cursor-pointer"
                        >
                          <circle cx={ps.x} cy={ps.y} r={3.5} fill="var(--accent)">
                            <title>
                              {a.subCategory} · Sales: {currency} {fmtMoney(a.revenue)}
                            </title>
                          </circle>
                          <circle cx={pp.x} cy={pp.y} r={4} fill="var(--ok)">
                            <title>
                              {a.subCategory} · Gross Profit: {currency} {fmtMoney(a.grossProfit)} ({a.grossMarginPct.toFixed(1)}% margin)
                            </title>
                          </circle>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              );
            })()}
          </div>

          {/* Right: Profit Spotlight & Department Mix Summary */}
          <div className="p-5 flex flex-col justify-between gap-5 bg-[var(--field)]/25">
            <div className="space-y-4">
              <div className="space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  #1 Profit-Generating Category
                </div>
                {topProfitCat ? (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-display text-base font-bold">
                        {topProfitCat.subCategory}
                      </span>
                      <span className="font-mono-num text-base font-bold text-[var(--ok)]">
                        {currency} {fmtMoney(topProfitCat.grossProfit)}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted)] font-mono-num">
                      {topProfitCat.group} · {topProfitCat.unitsSold} units ·{' '}
                      {topProfitCat.grossMarginPct.toFixed(1)}% margin ·{' '}
                      {totalScopedProfit > 0
                        ? `${round2((topProfitCat.grossProfit / totalScopedProfit) * 100).toFixed(1)}% of total profit`
                        : '0% share'}
                    </div>
                    {topSkuInWinner && (
                      <div className="text-xs text-[var(--ink)] pt-1">
                        Top SKU:{' '}
                        <span className="font-medium">{topSkuInWinner.product}</span>{' '}
                        <span className="font-mono-num text-[var(--ok)]">
                          ({currency} {fmtMoney(topSkuInWinner.grossProfit)} profit)
                        </span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="text-xs text-[var(--muted)]">—</div>
                )}
              </div>

              <div className="border-t border-[var(--line)] pt-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Highest Margin Efficiency
                </div>
                {highestMarginCat ? (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold text-sm">{highestMarginCat.subCategory}</span>
                      <span className="font-mono-num text-sm font-bold text-[var(--accent)]">
                        {highestMarginCat.grossMarginPct.toFixed(1)}% margin
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted)] font-mono-num">
                      Avg price {currency} {fmtMoney(highestMarginCat.avgPrice)} · Profit{' '}
                      {currency} {fmtMoney(highestMarginCat.grossProfit)}
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-[var(--muted)]">—</div>
                )}
              </div>

              <div className="border-t border-[var(--line)] pt-3.5 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  <span>Department Gross Profit Mix</span>
                  <span className="font-mono-num">
                    {currency} {fmtMoney(kpis.grossProfit)}
                  </span>
                </div>
                <div className="h-2.5 rounded-full overflow-hidden flex bg-[var(--line)]">
                  {deptProfitMix.map((d) =>
                    d.sharePct > 0 ? (
                      <div
                        key={d.group}
                        style={{ width: `${d.sharePct}%`, backgroundColor: d.color }}
                        title={`${d.group} profit: ${currency} ${fmtMoney(d.grossProfit)}`}
                      />
                    ) : null,
                  )}
                </div>
                <div className="space-y-1 text-xs font-mono-num">
                  {deptProfitMix.length === 0 ? (
                    <div className="text-[11px] text-[var(--muted)]">
                      No department profit recorded yet.
                    </div>
                  ) : (
                    deptProfitMix.map((d) => (
                      <div key={d.group} className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 font-sans">
                          <span
                            style={{ backgroundColor: d.color }}
                            className="w-2 h-2 rounded-sm"
                          />
                          {d.group}
                        </span>
                        <span>
                          {currency} {fmtMoney(d.grossProfit)} ({d.grossMarginPct.toFixed(1)}%)
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className="border-t border-[var(--line)] pt-3 flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--muted)]">
                {kpis.uncategorizedProductCount > 0
                  ? `${kpis.uncategorizedProductCount} item(s) uncategorized`
                  : `${REPORT_CATEGORY_GROUPS.length} retail departments · ${subCategories.length} categories`}
              </span>
              <button
                type="button"
                onClick={onOpenCategoryModal}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                <Tags className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Adjust Categories</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
