import jsPDF, { GState } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { toCanvas } from 'html-to-image';
import type {
  ProductCategoryGroup,
  ProductSubCategory,
  ReportVendingPrefs,
} from '../types/app';
import {
  sumMonthlyCapex,
  sumMonthlyExpense,
  type ReportProductKpiRow,
  type ReportSubCategoryRow,
  type ReportVendingAnalytics,
} from './reportKpiLogic';
import { fmtMoney, round2, triggerDownload } from './storage';

export type PdfPageMode = 'auto' | 'a4' | 'a3';
export type PdfRenderMode = 'selected' | 'screen';

const DEFAULT_LOGO_PATH = '/assets/aistudio/KomasPutra-300_db39d4ae.png';

const SLICE_PALETTE_RGB: Array<[number, number, number]> = [
  [0, 87, 168], // Komas Royal Blue
  [0, 168, 63], // Komas Green
  [212, 155, 26], // Komas Gold
  [225, 29, 72], // Crimson
  [124, 58, 237], // Violet
  [8, 145, 178], // Cyan
  [234, 88, 12], // Orange
  [71, 85, 105], // Slate
];

export interface PdfActiveViewState {
  heroChartType: 'bar' | 'pie' | 'radar';
  heroMetricFocus: 'profit' | 'sales';
  heroGroupScope: 'all' | ProductCategoryGroup;
  analyticsGroupFilter: 'all' | ProductCategoryGroup;
  analyticsSubFilter: ProductSubCategory | 'all';
  analyticsSearch: string;
  analyticsDrillView:
    | 'products'
    | 'top_sellers'
    | 'highest_margin'
    | 'dead_stock'
    | 'stock_risk'
    | 'price_inflation'
    | 'slow_movers';
  timeChartMode: 'hour' | 'dow';
  detailView: 'receipts' | 'bank' | 'sales' | 'batches';
  filteredProducts: ReportProductKpiRow[];
  filteredSubCategories: ReportSubCategoryRow[];
  detailReceipts: Array<{
    date: string;
    batch: string;
    supplier: string;
    receiptNo: string;
    total: number;
    name: string;
  }>;
  detailBank: Array<{
    dateIso: string;
    batch: string;
    statement: string;
    category: string;
    description: string;
    debit: number;
    credit: number;
    balance: number;
  }>;
  detailSales: Array<{
    dateIso: string;
    batch: string;
    machine: string;
    product: string;
    qty: number;
    sales: number;
    payment: string;
    status: string;
    refunded: boolean;
  }>;
  detailArchives: Array<{
    label: string;
    periodStart: string;
    periodEnd: string;
    receiptsCount: number;
    statementsCount: number;
    salesCount: number;
    archivedByEmail: string;
    archivedAt: string;
  }>;
}

export interface PdfExportPayload {
  pageMode: PdfPageMode;
  reportTitle: string;
  reportStamp: string;
  periodLabel: string;
  scopeLabel: string;
  machineFilter: string;
  currency: string;
  logoPath?: string;
  totals: {
    receiptsCount: number;
    receiptsTotal: number;
    bankCount: number;
    bankCredit: number;
    bankDebit: number;
    bankNet: number;
    salesCount: number;
    salesUnits: number;
    salesTotal: number;
    netOperating: number;
  };
  monthlySummary: Array<{
    month: string;
    receiptCount: number;
    receiptsTotal: number;
    bankCredits: number;
    bankDebits: number;
    salesTotal: number;
    salesUnits: number;
  }>;
  analytics: ReportVendingAnalytics;
  reportPrefs: ReportVendingPrefs;
  viewState?: PdfActiveViewState;
}

async function loadLogoPngDataUrl(src: string): Promise<string | null> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const w = img.naturalWidth || 300;
          const h = img.naturalHeight || 300;
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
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

export function resolvePdfPageFormat(
  pageMode: PdfPageMode,
  analytics: ReportVendingAnalytics,
  monthlyCount: number,
): 'a4' | 'a3' {
  if (pageMode === 'a4' || pageMode === 'a3') return pageMode;
  const isDense =
    analytics.products.length > 30 ||
    analytics.machines.length > 5 ||
    analytics.subCategories.length > 10 ||
    monthlyCount > 12;
  return isDense ? 'a3' : 'a4';
}

function polarPt(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function drawPolygon(
  doc: jsPDF,
  pts: Array<{ x: number; y: number }>,
  style: 'F' | 'S' | 'FD',
) {
  if (pts.length < 3) return;
  const deltas: Array<[number, number]> = [];
  for (let i = 1; i < pts.length; i++) {
    deltas.push([pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y]);
  }
  doc.lines(deltas, pts[0].x, pts[0].y, [1, 1], style, true);
}

function drawDonutSlice(
  doc: jsPDF,
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  startDeg: number,
  endDeg: number,
  rgb: [number, number, number],
) {
  const sweep = endDeg - startDeg;
  if (sweep <= 0.1) return;
  const steps = Math.max(4, Math.ceil(sweep / 4));
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const a = startDeg + (sweep * i) / steps;
    pts.push(polarPt(cx, cy, rOuter, a));
  }
  for (let i = steps; i >= 0; i--) {
    const a = startDeg + (sweep * i) / steps;
    pts.push(polarPt(cx, cy, rInner, a));
  }
  doc.setFillColor(rgb[0], rgb[1], rgb[2]);
  doc.setDrawColor(255, 255, 255);
  doc.setLineWidth(0.35);
  drawPolygon(doc, pts, 'FD');
}

function getLastTableY(doc: jsPDF, fallback: number): number {
  return (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || fallback;
}

export async function buildAndDownloadReportPdf(payload: PdfExportPayload): Promise<{
  filename: string;
  formatUsed: 'a4' | 'a3';
}> {
  const {
    pageMode,
    reportTitle,
    reportStamp,
    periodLabel,
    scopeLabel,
    machineFilter,
    currency,
    logoPath = DEFAULT_LOGO_PATH,
    totals,
    monthlySummary,
    analytics,
    reportPrefs,
    viewState,
  } = payload;

  const [logoDataUrl] = await Promise.all([loadLogoPngDataUrl(logoPath)]);

  const heroChartType = viewState?.heroChartType ?? 'bar';
  const heroMetricFocus = viewState?.heroMetricFocus ?? 'profit';
  const heroGroupScope = viewState?.heroGroupScope ?? 'all';
  const analyticsGroupFilter = viewState?.analyticsGroupFilter ?? 'all';
  const analyticsSubFilter = viewState?.analyticsSubFilter ?? 'all';
  const analyticsSearch = viewState?.analyticsSearch ?? '';
  const analyticsDrillView = viewState?.analyticsDrillView ?? 'products';
  const timeChartMode = viewState?.timeChartMode ?? 'hour';
  const detailView = viewState?.detailView ?? 'receipts';

  const formatUsed = resolvePdfPageFormat(pageMode, analytics, monthlySummary.length);
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: formatUsed,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentW = pageW - margin * 2;
  const isA3 = formatUsed === 'a3';
  const baseFont = isA3 ? 8.5 : 7.5;

  const {
    kpis,
    subCategories,
    categoryGroups,
    machines,
    products,
    topBestSellers,
    highestMarginSkus,
    stockAlerts,
    slowMovers,
    deadStockSkus,
    supplierInflation,
    hourly,
    weekday,
  } = analytics;

  const activeProducts = viewState?.filteredProducts ?? products;
  const activeSubCategories = viewState?.filteredSubCategories ?? subCategories;

  // Scope hero sub-categories matching hero buttons
  const heroSubs = (
    heroGroupScope === 'all'
      ? subCategories
      : subCategories.filter((s) => s.group === heroGroupScope)
  )
    .slice()
    .sort((a, b) =>
      heroMetricFocus === 'profit'
        ? b.grossProfit - a.grossProfit || b.revenue - a.revenue
        : b.revenue - a.revenue || b.grossProfit - a.grossProfit,
    );

  // --- Top Header Banner (Komas Putra Royal Blue + Kelly Green Rule + Logo) ---
  doc.setFillColor(0, 87, 168);
  doc.rect(0, 0, pageW, 21, 'F');
  doc.setFillColor(0, 168, 63);
  doc.rect(0, 21, pageW, 1.3, 'F');

  let textStartX = margin;
  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, 2.75, 15.5, 15.5, 2, 2, 'F');
    doc.addImage(logoDataUrl, 'PNG', margin + 1, 3.75, 13.5, 13.5);
    textStartX = margin + 19;
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA3 ? 14 : 12);
  doc.text(reportTitle, textStartX, 9.6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(isA3 ? 8.8 : 7.8);
  const heroModeLbl =
    heroChartType === 'radar' ? 'Radar' : heroChartType === 'pie' ? 'Pie / Donut' : 'Horizontal Bar';
  const focusLbl = heroMetricFocus === 'profit' ? 'Most Profit' : 'Top Sales';
  const metaLine = `Period: ${periodLabel}  |  Scope: ${scopeLabel}  |  Counter: ${
    machineFilter === 'all' ? 'All Counters' : machineFilter
  }  |  View: ${heroModeLbl} (${focusLbl}${heroGroupScope !== 'all' ? ` · ${heroGroupScope}` : ''})`;
  doc.text(metaLine, textStartX, 16.0);

  const generatedStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  doc.text(`Generated ${generatedStr}`, pageW - margin, 16.0, { align: 'right' });

  let y = 27.5;

  // --- Executive KPI Cards Row ---
  const kpiCards = [
    {
      title: 'Net POS Sales & Velocity',
      value: `${currency} ${fmtMoney(kpis.totalSalesRevenue)}`,
      sub: `${kpis.totalUnitsSold} units · Disc ${currency} ${fmtMoney(kpis.discountsTotal)} · ${currency} ${fmtMoney(kpis.dailyAvgRevenue)}/day`,
    },
    {
      title: 'Gross Profit & COGS',
      value: `${currency} ${fmtMoney(kpis.grossProfit)} (${kpis.grossMarginPct.toFixed(1)}%)`,
      sub: `COGS ${currency} ${fmtMoney(kpis.reconciledCogs)} (${kpis.cogsReceiptMatchedPct.toFixed(0)}% receipt)`,
    },
    {
      title: 'Net Profit, OPEX & CAPEX',
      value: `${currency} ${fmtMoney(kpis.netProfit)} (${kpis.netMarginPct.toFixed(1)}%)`,
      sub: `OPEX ${currency} ${fmtMoney(kpis.operatingExpensesTotal)}${kpis.capexTotal > 0 ? ` · CAPEX ${currency} ${fmtMoney(kpis.capexTotal)}` : ''} · Shrink ${currency} ${fmtMoney(kpis.wastageShrinkageCost)}`,
    },
    {
      title: 'Inventory & QR/Card Match',
      value: `${currency} ${fmtMoney(kpis.netInventoryValue)}`,
      sub: `Cashless ${kpis.cashlessMixPct.toFixed(0)}% · Bank Diff ${currency} ${fmtMoney(kpis.cashlessBankVariance)}`,
    },
  ];

  const cardGap = 4;
  const cardW = (contentW - cardGap * 3) / 4;
  const cardH = 16.5;
  kpiCards.forEach((c, idx) => {
    const cx = margin + idx * (cardW + cardGap);
    doc.setDrawColor(214, 222, 220);
    doc.setFillColor(246, 249, 253);
    doc.roundedRect(cx, y, cardW, cardH, 2, 2, 'FD');

    doc.setTextColor(75, 95, 118);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.text(c.title.toUpperCase(), cx + 3, y + 4.6);

    doc.setTextColor(18, 35, 58);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA3 ? 10.5 : 9.5);
    doc.text(c.value, cx + 3, y + 10.0);

    doc.setTextColor(85, 102, 120);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.text(c.sub, cx + 3, y + 14.2, { maxWidth: cardW - 6 });
  });

  y += cardH + 5.5;

  // --- Hero Chart Section (Mirrors Selected Chart: Radar / Pie / Horizontal Bar + Spotlight) ---
  const heroTitle =
    heroChartType === 'radar'
      ? `Category Sales & Profit Radar (${heroGroupScope === 'all' ? 'All Categories' : heroGroupScope} · Ranked by ${focusLbl})`
      : heroChartType === 'pie'
        ? `Category ${heroMetricFocus === 'profit' ? 'Profit' : 'Sales'} Share (${heroGroupScope === 'all' ? 'All Categories' : heroGroupScope})`
        : `Sales & Gross Profit by Category (${heroGroupScope === 'all' ? 'All Categories' : heroGroupScope} · Ranked by ${focusLbl})`;

  doc.setTextColor(18, 35, 58);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA3 ? 11 : 10);
  doc.text(heroTitle, margin, y);

  if (heroChartType !== 'pie') {
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'normal');
    doc.setFillColor(0, 87, 168);
    doc.rect(pageW - margin - 62, y - 3, 3.5, 2.5, 'F');
    doc.text('Sales Revenue', pageW - margin - 57, y - 0.8);
    doc.setFillColor(0, 168, 63);
    doc.rect(pageW - margin - 30, y - 3, 3.5, 2.5, 'F');
    doc.text('Gross Profit', pageW - margin - 25, y - 0.8);
  }

  y += 2.8;

  if (heroSubs.length > 0) {
    const heroBoxH = isA3 ? 90 : 72;
    const spotlightW = isA3 ? 94 : 76;
    const chartBoxW = contentW - spotlightW - 3.5;

    // Outer container card
    doc.setDrawColor(214, 222, 228);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, y, chartBoxW, heroBoxH, 2, 2, 'FD');

    doc.setFillColor(246, 249, 253);
    doc.roundedRect(margin + chartBoxW + 3.5, y, spotlightW, heroBoxH, 2, 2, 'FD');

    // Draw selected chart inside chartBoxW
    const radarAxes = heroSubs.slice(0, 8);
    if (heroChartType === 'radar' && radarAxes.length >= 3) {
      const cx = margin + chartBoxW / 2;
      const cy = y + heroBoxH / 2 + 1;
      const radius = isA3 ? 30 : 23;
      const n = radarAxes.length;
      const maxAxisVal = Math.max(
        1,
        ...radarAxes.map((a) => Math.max(a.revenue, Math.max(0, a.grossProfit))),
      );

      // Grid polygons
      [0.25, 0.5, 0.75, 1].forEach((ring) => {
        const ringPts = radarAxes.map((_, i) => polarPt(cx, cy, radius * ring, (360 / n) * i));
        doc.setDrawColor(210, 220, 232);
        doc.setLineWidth(ring === 1 ? 0.35 : 0.2);
        drawPolygon(doc, ringPts, 'S');
      });

      // Radial spokes + axis labels
      radarAxes.forEach((a, i) => {
        const angle = (360 / n) * i;
        const outer = polarPt(cx, cy, radius, angle);
        doc.setDrawColor(215, 224, 234);
        doc.setLineWidth(0.2);
        doc.line(cx, cy, outer.x, outer.y);

        const lblPos = polarPt(cx, cy, radius + (isA3 ? 7 : 5.5), angle);
        const align: 'left' | 'center' | 'right' =
          Math.abs(lblPos.x - cx) < 4 ? 'center' : lblPos.x > cx ? 'left' : 'right';
        const shortName =
          a.subCategory.length > 18 ? `${a.subCategory.slice(0, 16)}..` : a.subCategory;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(isA3 ? 7.5 : 6.6);
        doc.setTextColor(21, 37, 58);
        doc.text(shortName, lblPos.x, lblPos.y - 0.4, { align });

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(isA3 ? 7 : 6.1);
        doc.setTextColor(0, 153, 58);
        doc.text(`+${currency} ${fmtMoney(a.grossProfit)}`, lblPos.x, lblPos.y + 2.6, { align });
      });

      const ptFor = (idx: number, val: number) => {
        const ratio = Math.max(0, Math.min(1, val / maxAxisVal));
        return polarPt(cx, cy, radius * ratio, (360 / n) * idx);
      };

      const salesPts = radarAxes.map((a, i) => ptFor(i, a.revenue));
      const profitPts = radarAxes.map((a, i) => ptFor(i, Math.max(0, a.grossProfit)));

      // Sales area polygon
      doc.setGState(new GState({ opacity: 0.16 }));
      doc.setFillColor(0, 87, 168);
      drawPolygon(doc, salesPts, 'F');
      doc.setGState(new GState({ opacity: 1 }));
      doc.setDrawColor(0, 87, 168);
      doc.setLineWidth(0.6);
      drawPolygon(doc, salesPts, 'S');

      // Profit area polygon
      doc.setGState(new GState({ opacity: 0.28 }));
      doc.setFillColor(0, 168, 63);
      drawPolygon(doc, profitPts, 'F');
      doc.setGState(new GState({ opacity: 1 }));
      doc.setDrawColor(0, 168, 63);
      doc.setLineWidth(0.6);
      drawPolygon(doc, profitPts, 'S');

      // Vertex dots
      radarAxes.forEach((a, i) => {
        const ps = ptFor(i, a.revenue);
        const pp = ptFor(i, Math.max(0, a.grossProfit));
        doc.setFillColor(0, 87, 168);
        doc.circle(ps.x, ps.y, 0.9, 'F');
        doc.setFillColor(0, 168, 63);
        doc.circle(pp.x, pp.y, 1.0, 'F');
      });
    } else if (heroChartType === 'pie') {
      const positive: Array<{
        label: string;
        revenue: number;
        grossProfit: number;
        grossMarginPct: number;
        val: number;
      }> = heroSubs
        .map((s) => ({
          label: String(s.subCategory),
          revenue: s.revenue,
          grossProfit: s.grossProfit,
          grossMarginPct: s.grossMarginPct,
          val: Math.max(0, heroMetricFocus === 'profit' ? s.grossProfit : s.revenue),
        }))
        .filter((x) => x.val > 0);
      const topSlices = positive.slice(0, 7);
      const restSlices = positive.slice(7);
      if (restSlices.length > 0) {
        const restRev = round2(restSlices.reduce((a, r) => a + r.revenue, 0));
        const restProf = round2(restSlices.reduce((a, r) => a + r.grossProfit, 0));
        const restVal = round2(restSlices.reduce((a, r) => a + r.val, 0));
        topSlices.push({
          label: `Other (${restSlices.length})`,
          revenue: restRev,
          grossProfit: restProf,
          grossMarginPct: restRev > 0 ? round2((restProf / restRev) * 100) : 0,
          val: restVal,
        });
      }

      const sumVal = topSlices.reduce((a, s) => a + s.val, 0);
      const pieCx = margin + (isA3 ? 44 : 36);
      const pieCy = y + heroBoxH / 2;
      const rOuter = isA3 ? 28 : 23;
      const rInner = isA3 ? 16 : 13;

      if (sumVal > 0) {
        let angleCursor = 0;
        topSlices.forEach((sl, idx) => {
          const sweep = (sl.val / sumVal) * 360;
          const rgb = SLICE_PALETTE_RGB[idx % SLICE_PALETTE_RGB.length];
          drawDonutSlice(doc, pieCx, pieCy, rOuter, rInner, angleCursor, angleCursor + sweep, rgb);
          angleCursor += sweep;
        });

        doc.setFillColor(255, 255, 255);
        doc.circle(pieCx, pieCy, rInner - 0.5, 'F');
        doc.setTextColor(85, 102, 120);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.text(heroMetricFocus === 'profit' ? 'TOTAL PROFIT' : 'TOTAL SALES', pieCx, pieCy - 2.2, {
          align: 'center',
        });
        doc.setTextColor(18, 35, 58);
        doc.setFontSize(isA3 ? 8.5 : 7.5);
        doc.text(`${currency} ${fmtMoney(sumVal)}`, pieCx, pieCy + 2.4, { align: 'center' });

        // Legend beside donut
        const legX = margin + (isA3 ? 82 : 67);
        const legW = chartBoxW - (legX - margin) - 5;
        let ly = y + 8;
        topSlices.forEach((sl, idx) => {
          const rgb = SLICE_PALETTE_RGB[idx % SLICE_PALETTE_RGB.length];
          doc.setFillColor(rgb[0], rgb[1], rgb[2]);
          doc.rect(legX, ly - 2.4, 2.6, 2.6, 'F');
          doc.setTextColor(18, 35, 58);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(isA3 ? 7.6 : 6.8);
          const lbl = sl.label.length > 22 ? `${sl.label.slice(0, 20)}..` : sl.label;
          doc.text(lbl, legX + 4.2, ly - 0.2);

          const share = sumVal > 0 ? (sl.val / sumVal) * 100 : 0;
          doc.setFont('helvetica', 'normal');
          doc.text(
            `${currency} ${fmtMoney(sl.val)} (${share.toFixed(1)}% · ${sl.grossMarginPct.toFixed(0)}%m)`,
            legX + legW,
            ly - 0.2,
            { align: 'right' },
          );
          ly += isA3 ? 9.2 : 7.5;
        });
      } else {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(85, 102, 120);
        doc.text('No positive values for Pie/Donut slices.', margin + 8, y + 14);
      }
    } else {
      // Horizontal Bar Chart
      const chartSubs = heroSubs.slice(0, isA3 ? 12 : 10);
      const labelColW = isA3 ? 44 : 38;
      const valColW = isA3 ? 48 : 42;
      const barPlotX = margin + labelColW + 3;
      const barPlotW = chartBoxW - labelColW - valColW - 6;
      const rowStep = (heroBoxH - 7) / Math.max(1, chartSubs.length);
      const maxBarVal = Math.max(
        1,
        ...chartSubs.map((s) => Math.max(s.revenue, Math.abs(s.grossProfit))),
      );

      [0.25, 0.5, 0.75, 1].forEach((pct) => {
        const gx = barPlotX + barPlotW * pct;
        doc.setDrawColor(232, 238, 245);
        doc.setLineWidth(0.2);
        doc.line(gx, y + 2, gx, y + heroBoxH - 4);
      });

      chartSubs.forEach((sc, idx) => {
        const ry = y + 3.5 + idx * rowStep;
        doc.setTextColor(21, 37, 58);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(isA3 ? 7.6 : 6.7);
        const lbl = sc.subCategory.length > 20 ? `${sc.subCategory.slice(0, 18)}..` : sc.subCategory;
        doc.text(lbl, margin + labelColW, ry + 3.2, { align: 'right' });

        const revW = sc.revenue > 0 ? Math.max(1, (sc.revenue / maxBarVal) * barPlotW) : 0;
        const profW =
          Math.abs(sc.grossProfit) > 0
            ? Math.max(1, (Math.abs(sc.grossProfit) / maxBarVal) * barPlotW)
            : 0;

        doc.setFillColor(0, 87, 168);
        doc.rect(barPlotX, ry + 0.5, revW, 2.0, 'F');

        if (sc.grossProfit < 0) doc.setFillColor(220, 38, 38);
        else doc.setFillColor(0, 168, 63);
        doc.rect(barPlotX, ry + 2.8, profW, 2.0, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(isA3 ? 7.2 : 6.3);
        if (sc.grossProfit < 0) doc.setTextColor(200, 30, 30);
        else doc.setTextColor(0, 138, 52);
        doc.text(
          `${fmtMoney(sc.grossProfit)} (${sc.grossMarginPct.toFixed(0)}%) | ${fmtMoney(sc.revenue)}`,
          margin + chartBoxW - 2.5,
          ry + 3.3,
          { align: 'right' },
        );
      });
    }

    // Right Spotlight Card (mirrors screen right column)
    const sx = margin + chartBoxW + 6.5;
    let sy = y + 6;
    const topProfit = heroSubs.slice().sort((a, b) => b.grossProfit - a.grossProfit)[0];
    const bestMargin = heroSubs
      .filter((s) => s.revenue > 0)
      .slice()
      .sort((a, b) => b.grossMarginPct - a.grossMarginPct)[0];
    const topDepts = categoryGroups
      .filter((g) => g.unitsSold !== 0 || g.revenue !== 0)
      .slice()
      .sort((a, b) => b.grossProfit - a.grossProfit);
    const dept1 = topDepts[0];
    const dept2 = topDepts[1];

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(85, 102, 120);
    doc.text('#1 PROFIT GENERATOR', sx, sy);
    sy += 4.2;
    if (topProfit) {
      doc.setFontSize(isA3 ? 9.5 : 8.5);
      doc.setTextColor(18, 35, 58);
      doc.text(topProfit.subCategory, sx, sy, { maxWidth: spotlightW - 6 });
      sy += 4.2;
      doc.setTextColor(0, 153, 58);
      doc.text(`${currency} ${fmtMoney(topProfit.grossProfit)} (${topProfit.grossMarginPct.toFixed(1)}%)`, sx, sy);
      sy += 3.8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(85, 102, 120);
      doc.text(`${topProfit.unitsSold} units · Sales ${currency} ${fmtMoney(topProfit.revenue)}`, sx, sy);
    }

    sy += 6;
    doc.setDrawColor(214, 222, 228);
    doc.line(sx, sy, sx + spotlightW - 6, sy);
    sy += 4.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(85, 102, 120);
    doc.text('HIGHEST MARGIN EFFICIENCY', sx, sy);
    sy += 4;
    if (bestMargin) {
      doc.setFontSize(isA3 ? 8.5 : 7.8);
      doc.setTextColor(18, 35, 58);
      doc.text(bestMargin.subCategory, sx, sy, { maxWidth: spotlightW - 6 });
      sy += 4;
      doc.setTextColor(0, 87, 168);
      doc.text(`${bestMargin.grossMarginPct.toFixed(1)}% margin`, sx, sy);
    }

    sy += 6;
    doc.setDrawColor(214, 222, 228);
    doc.line(sx, sy, sx + spotlightW - 6, sy);
    sy += 4.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(85, 102, 120);
    doc.text('TOP RETAIL DEPARTMENTS', sx, sy);
    sy += 4.2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(0, 87, 168);
    if (dept1) {
      doc.text(`${dept1.group}: ${currency} ${fmtMoney(dept1.grossProfit)} (${dept1.grossMarginPct.toFixed(1)}%)`, sx, sy);
    } else {
      doc.text('No department sales yet', sx, sy);
    }
    sy += 4;
    doc.setTextColor(0, 153, 58);
    if (dept2) {
      doc.text(`${dept2.group}: ${currency} ${fmtMoney(dept2.grossProfit)} (${dept2.grossMarginPct.toFixed(1)}%)`, sx, sy);
    }

    y += heroBoxH + 5;
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(85, 102, 120);
    doc.text('No retail department sales recorded in this period.', margin, y + 5);
    y += 10;
  }

  // --- Retail Department & Sub-Categories Table ---
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    styles: { fontSize: baseFont, cellPadding: 1.7, lineColor: [214, 222, 228], lineWidth: 0.1 },
    headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [246, 249, 253] },
    head: [[
      'Department',
      `Sub-Category${analyticsGroupFilter !== 'all' ? ` (${analyticsGroupFilter})` : ''}`,
      'SKUs',
      'Units',
      'Avg Price',
      `Revenue (${currency})`,
      'Share %',
      `COGS (${currency})`,
      `Gross Profit (${currency})`,
      'Margin %',
    ]],
    body: [
      ...categoryGroups
        .filter((g) => (g.unitsSold > 0 || g.revenue > 0) && (analyticsGroupFilter === 'all' || g.group === analyticsGroupFilter))
        .map((g) => [
          g.group,
          'GROUP TOTAL',
          String(g.skuCount),
          String(g.unitsSold),
          g.unitsSold > 0 ? fmtMoney(g.revenue / g.unitsSold) : '0.00',
          fmtMoney(g.revenue),
          `${g.revenueSharePct.toFixed(1)}%`,
          fmtMoney(g.cogs),
          fmtMoney(g.grossProfit),
          `${g.grossMarginPct.toFixed(1)}%`,
        ]),
      ...activeSubCategories.map((sc) => [
        sc.group,
        sc.subCategory,
        String(sc.skuCount),
        String(sc.unitsSold),
        fmtMoney(sc.avgPrice),
        fmtMoney(sc.revenue),
        `${sc.revenueSharePct.toFixed(1)}%`,
        fmtMoney(sc.cogs),
        fmtMoney(sc.grossProfit),
        `${sc.grossMarginPct.toFixed(1)}%`,
      ]),
    ],
    columnStyles: {
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right' },
    },
    didParseCell(hookData) {
      if (
        hookData.section === 'body' &&
        hookData.row.raw &&
        Array.isArray(hookData.row.raw) &&
        hookData.row.raw[1] === 'GROUP TOTAL'
      ) {
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.fillColor = [230, 242, 255];
        hookData.cell.styles.textColor = [0, 59, 117];
      }
    },
  });

  // --- Page 2: Counter Performance, Active Sales Timing Chart & Monthly Summary ---
  doc.addPage(formatUsed, 'landscape');
  let y2 = 14;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA3 ? 11 : 10);
  doc.setTextColor(18, 35, 58);
  doc.text('Counter / Outlet Performance', margin, y2);

  autoTable(doc, {
    startY: y2 + 2.5,
    margin: { left: margin, right: margin },
    styles: { fontSize: baseFont, cellPadding: 1.7, lineColor: [214, 222, 228], lineWidth: 0.1 },
    headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [246, 249, 253] },
    head: [[
      'Counter / Outlet',
      'Valid Rows',
      'Voided',
      'OK %',
      'Units',
      `Revenue (${currency})`,
      'Share %',
      'Daily Avg',
      'QR/Card %',
      'Gross Profit',
      'Margin %',
    ]],
    body: machines.map((m) => [
      m.machine,
      String(m.validOrders),
      String(m.failedOrders),
      `${m.successRatePct.toFixed(1)}%`,
      String(m.unitsSold),
      fmtMoney(m.revenue),
      `${m.revenueSharePct.toFixed(1)}%`,
      fmtMoney(m.dailyAvgRevenue),
      `${m.cashlessPct.toFixed(0)}%`,
      fmtMoney(m.grossProfit),
      `${m.grossMarginPct.toFixed(1)}%`,
    ]),
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right' },
      10: { halign: 'right' },
    },
  });

  y2 = getLastTableY(doc, y2 + 20) + 6;

  // Render active Sales Timing Chart (By Hour OR By Weekday) matching toggle
  const timeSeries = timeChartMode === 'hour' ? hourly : weekday;
  if (timeSeries.length > 0) {
    if (y2 > pageH - 55) {
      doc.addPage(formatUsed, 'landscape');
      y2 = 14;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA3 ? 11 : 10);
    doc.setTextColor(18, 35, 58);
    doc.text(
      `Sales Timing & Restock Window (${timeChartMode === 'hour' ? 'By Hour (00–23)' : 'By Day of Week'})`,
      margin,
      y2,
    );
    y2 += 2.8;

    const chartH = isA3 ? 38 : 30;
    doc.setDrawColor(214, 222, 228);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, y2, contentW, chartH, 2, 2, 'FD');

    const maxRev = Math.max(1, ...timeSeries.map((t) => t.revenue));
    const padL = 6;
    const padR = 6;
    const padT = 4;
    const padB = 7;
    const plotW = contentW - padL - padR;
    const plotH = chartH - padT - padB;
    const slotW = plotW / timeSeries.length;
    const barW = Math.max(2.5, Math.min(14, slotW - 1.5));
    const peakKey = timeChartMode === 'hour' ? kpis.peakHour?.key : kpis.bestDow?.key;

    doc.setDrawColor(214, 222, 228);
    doc.line(margin + padL, y2 + chartH - padB, margin + contentW - padR, y2 + chartH - padB);

    timeSeries.forEach((b, idx) => {
      const bh = b.revenue > 0 ? Math.max(1, (plotH * b.revenue) / maxRev) : 0;
      const bx = margin + padL + idx * slotW + (slotW - barW) / 2;
      const by = y2 + chartH - padB - bh;
      const isPeak = peakKey === b.key && b.revenue > 0;
      if (isPeak) doc.setFillColor(0, 168, 63);
      else doc.setFillColor(0, 87, 168);
      if (bh > 0) doc.rect(bx, by, barW, bh, 'F');

      if (timeChartMode === 'dow' || idx % 2 === 0 || isPeak) {
        doc.setFont('helvetica', isPeak ? 'bold' : 'normal');
        doc.setFontSize(6.5);
        if (isPeak) doc.setTextColor(0, 138, 52);
        else doc.setTextColor(85, 102, 120);
        const lbl = timeChartMode === 'hour' ? String(b.key).padStart(2, '0') : b.label;
        doc.text(lbl, margin + padL + idx * slotW + slotW / 2, y2 + chartH - 2, {
          align: 'center',
        });
      }
    });

    y2 += chartH + 6;
  }

  if (y2 > pageH - 42) {
    doc.addPage(formatUsed, 'landscape');
    y2 = 14;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isA3 ? 11 : 10);
  doc.setTextColor(18, 35, 58);
  doc.text('Monthly Financial Summary', margin, y2);

  autoTable(doc, {
    startY: y2 + 2.5,
    margin: { left: margin, right: margin },
    styles: { fontSize: baseFont, cellPadding: 1.7, lineColor: [214, 222, 228], lineWidth: 0.1 },
    headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [246, 249, 253] },
    head: [[
      'Month',
      'Receipts',
      `Purchases (${currency})`,
      'Units',
      `POS Sales (${currency})`,
      `Bank In (${currency})`,
      `Bank Out (${currency})`,
      `Bank Net (${currency})`,
      `OPEX (${currency})`,
      `CAPEX (${currency})`,
      'Net (Sales-Rec)',
    ]],
    body: monthlySummary.map((m) => {
      const ex = reportPrefs.monthlyExpenses[m.month];
      const opex = sumMonthlyExpense(ex);
      const capex = sumMonthlyCapex(ex);
      return [
        m.month,
        String(m.receiptCount),
        fmtMoney(m.receiptsTotal),
        String(m.salesUnits),
        fmtMoney(m.salesTotal),
        fmtMoney(m.bankCredits),
        fmtMoney(m.bankDebits),
        fmtMoney(round2(m.bankCredits - m.bankDebits)),
        fmtMoney(opex),
        fmtMoney(capex),
        fmtMoney(round2(m.salesTotal - m.receiptsTotal)),
      ];
    }),
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right' },
      10: { halign: 'right' },
    },
  });

  // --- Page 3+: Active Drilldown Table (Products / Stockout Risk / Slow Movers) ---
  const filterBits = [
    analyticsGroupFilter !== 'all' ? analyticsGroupFilter : '',
    analyticsSubFilter !== 'all' ? analyticsSubFilter : '',
    analyticsSearch.trim() ? `Search "${analyticsSearch.trim()}"` : '',
  ].filter(Boolean);
  const filterNote = filterBits.length ? ` · Filter: ${filterBits.join(' / ')}` : '';

  if ((analyticsDrillView === 'products' || analyticsDrillView === 'top_sellers' || analyticsDrillView === 'highest_margin') && activeProducts.length > 0) {
    const drillRows =
      analyticsDrillView === 'top_sellers'
        ? topBestSellers
        : analyticsDrillView === 'highest_margin'
          ? highestMarginSkus
          : activeProducts;
    const drillTitle =
      analyticsDrillView === 'top_sellers'
        ? `Top ${drillRows.length} Best Sellers`
        : analyticsDrillView === 'highest_margin'
          ? `Highest Margin SKUs (${drillRows.length})`
          : `Product Profitability Breakdown (${drillRows.length} Products${filterNote})`;

    doc.addPage(formatUsed, 'landscape');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA3 ? 11 : 10);
    doc.setTextColor(18, 35, 58);
    doc.text(drillTitle, margin, 14);

    autoTable(doc, {
      startY: 16.5,
      margin: { left: margin, right: margin },
      styles: { fontSize: isA3 ? 8 : 7, cellPadding: 1.6, lineColor: [214, 222, 228], lineWidth: 0.1 },
      headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [246, 249, 253] },
      head: [[
        'Product',
        'Department',
        'Category',
        'Units',
        'Price',
        `Revenue (${currency})`,
        'Unit Cost',
        `COGS (${currency})`,
        `Profit (${currency})`,
        'Margin %',
        'In Stock',
        'Days Left',
      ]],
      body: drillRows.map((p) => [
        p.product,
        p.group,
        p.subCategory,
        String(p.unitsSold),
        fmtMoney(p.avgPrice),
        fmtMoney(p.revenue),
        p.unitCost != null ? fmtMoney(p.unitCost) : '—',
        fmtMoney(p.cogs),
        fmtMoney(p.grossProfit),
        p.grossMarginPct != null ? `${p.grossMarginPct.toFixed(1)}%` : '—',
        p.inStock != null ? String(p.inStock) : '—',
        p.daysRemaining != null ? `${p.daysRemaining.toFixed(1)}d` : p.stockRisk,
      ]),
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right' },
        9: { halign: 'right' },
        10: { halign: 'right' },
        11: { halign: 'right' },
      },
    });
  } else if ((analyticsDrillView === 'slow_movers' || analyticsDrillView === 'dead_stock') && (deadStockSkus.length > 0 || slowMovers.length > 0)) {
    const deadRows = analyticsDrillView === 'dead_stock' ? deadStockSkus : slowMovers;
    doc.addPage(formatUsed, 'landscape');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA3 ? 11 : 10);
    doc.setTextColor(18, 35, 58);
    doc.text(`Slow-Moving & Dead Stock (${deadRows.length} SKUs)`, margin, 14);

    autoTable(doc, {
      startY: 16.5,
      margin: { left: margin, right: margin },
      styles: { fontSize: baseFont, cellPadding: 1.6, lineColor: [214, 222, 228], lineWidth: 0.1 },
      headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [246, 249, 253] },
      head: [['SKU', 'Size', 'Department / Category', 'Bought', 'In Stock', 'Days Idle', `Tied Capital (${currency})`]],
      body: deadRows.map((s) => [
        s.productName,
        s.sizeLabel,
        `${s.group} · ${s.subCategory}`,
        String(s.bought),
        String(s.inStock),
        s.daysSinceLastSale != null ? `${s.daysSinceLastSale}d` : 'No sales',
        s.stockValue != null ? fmtMoney(s.stockValue) : '—',
      ]),
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
      },
    });
  } else if (analyticsDrillView === 'price_inflation' && supplierInflation.length > 0) {
    doc.addPage(formatUsed, 'landscape');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA3 ? 11 : 10);
    doc.setTextColor(18, 35, 58);
    doc.text(`Supplier Unit Cost Changes (${supplierInflation.length} SKUs)`, margin, 14);

    autoTable(doc, {
      startY: 16.5,
      margin: { left: margin, right: margin },
      styles: { fontSize: baseFont, cellPadding: 1.6, lineColor: [214, 222, 228], lineWidth: 0.1 },
      headStyles: { fillColor: [138, 90, 0], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [246, 249, 253] },
      head: [['SKU', 'Size', 'Supplier', `Prev Cost (${currency})`, `Latest Cost (${currency})`, 'Change %', `POS Price (${currency})`, 'Last Invoice']],
      body: supplierInflation.map((r) => [
        r.productName,
        r.sizeLabel,
        r.supplier,
        fmtMoney(r.prevCost),
        fmtMoney(r.latestCost),
        `${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(1)}%`,
        r.sellingPrice != null ? fmtMoney(r.sellingPrice) : '—',
        r.lastPurchaseDate || '—',
      ]),
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
      },
    });
  }

  if (stockAlerts.length > 0 && (analyticsDrillView === 'stock_risk' || analyticsDrillView === 'products')) {
    const curY = getLastTableY(doc, 14) + 8;
    const needsNewPage = analyticsDrillView === 'stock_risk' || curY > pageH - 42;
    if (needsNewPage) {
      doc.addPage(formatUsed, 'landscape');
    }
    const alertStartY = needsNewPage ? 14 : curY;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isA3 ? 11 : 10);
    doc.setTextColor(18, 35, 58);
    doc.text(`Stockout Risk Alerts (${stockAlerts.length} SKUs)`, margin, alertStartY);

    autoTable(doc, {
      startY: alertStartY + 2.5,
      margin: { left: margin, right: margin },
      styles: { fontSize: baseFont, cellPadding: 1.6, lineColor: [214, 222, 220], lineWidth: 0.1 },
      headStyles: { fillColor: [138, 90, 0], textColor: 255, fontStyle: 'bold' },
      head: [['SKU', 'Size', 'Category', 'In Stock', 'Daily Velocity', 'Days Left', 'Status']],
      body: stockAlerts.map((s) => [
        s.productName,
        s.sizeLabel,
        `${s.group} · ${s.subCategory}`,
        String(s.inStock),
        `${s.dailyVelocity.toFixed(2)}/d`,
        s.daysRemaining != null ? `${s.daysRemaining.toFixed(1)}d` : '—',
        s.risk.toUpperCase(),
      ]),
      columnStyles: {
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
      },
    });
  }

  // --- Active Bottom Detail Tab (Receipts / Bank / Sales / Saved Archives) ---
  if (viewState) {
    const addDetailSection = (
      title: string,
      head: string[],
      body: string[][],
      rightCols: number[],
    ) => {
      if (!body.length) return;
      doc.addPage(formatUsed, 'landscape');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(isA3 ? 11 : 10);
      doc.setTextColor(18, 35, 58);
      doc.text(title, margin, 14);
      const columnStyles: Record<number, { halign: 'right' }> = {};
      rightCols.forEach((c) => {
        columnStyles[c] = { halign: 'right' };
      });
      autoTable(doc, {
        startY: 16.5,
        margin: { left: margin, right: margin },
        styles: { fontSize: isA3 ? 7.8 : 6.9, cellPadding: 1.5, lineColor: [214, 222, 228], lineWidth: 0.1 },
        headStyles: { fillColor: [0, 59, 117], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [246, 249, 253] },
        head: [head],
        body,
        columnStyles,
      });
    };

    if (detailView === 'receipts') {
      const rows = viewState.detailReceipts.slice(0, 300);
      addDetailSection(
        `Supplier Receipts Detail (${viewState.detailReceipts.length}${viewState.detailReceipts.length > 300 ? ', showing first 300' : ''})`,
        ['Date', 'Batch', 'Supplier', 'Receipt No', 'Source File', `Total (${currency})`],
        rows.map((r) => [
          r.date || '—',
          r.batch,
          r.supplier,
          r.receiptNo || '—',
          r.name,
          fmtMoney(r.total),
        ]),
        [5],
      );
    } else if (detailView === 'bank') {
      const rows = viewState.detailBank.slice(0, 300);
      addDetailSection(
        `Bank Transactions Detail (${viewState.detailBank.length}${viewState.detailBank.length > 300 ? ', showing first 300' : ''})`,
        ['Date', 'Batch', 'Category', 'Description', `Debit (${currency})`, `Credit (${currency})`, `Balance (${currency})`],
        rows.map((b) => [
          b.dateIso || '—',
          b.batch,
          b.category || '—',
          b.description || b.statement,
          b.debit ? fmtMoney(b.debit) : '',
          b.credit ? fmtMoney(b.credit) : '',
          fmtMoney(b.balance),
        ]),
        [4, 5, 6],
      );
    } else if (detailView === 'sales') {
      const rows = viewState.detailSales.slice(0, 300);
      addDetailSection(
        `POS Sales Detail (${viewState.detailSales.length}${viewState.detailSales.length > 300 ? ', showing first 300' : ''})`,
        ['Date', 'Batch', 'Counter / Outlet', 'Product', 'Qty', `Sales (${currency})`, 'Payment', 'Status'],
        rows.map((s) => [
          s.dateIso || '—',
          s.batch,
          s.machine,
          s.product,
          String(s.qty),
          fmtMoney(s.sales),
          s.payment,
          s.refunded ? 'Return' : s.status || 'OK',
        ]),
        [4, 5],
      );
    } else if (detailView === 'batches') {
      addDetailSection(
        `Saved Cloud Archives (${viewState.detailArchives.length})`,
        ['Label', 'Period', 'Receipts', 'Statements', 'POS Rows', 'Archived By', 'Archived At'],
        viewState.detailArchives.map((a) => [
          a.label,
          a.periodStart && a.periodEnd ? `${a.periodStart} -> ${a.periodEnd}` : '—',
          String(a.receiptsCount),
          String(a.statementsCount),
          String(a.salesCount),
          a.archivedByEmail,
          a.archivedAt.slice(0, 16).replace('T', ' '),
        ]),
        [2, 3, 4],
      );
    }
  }

  // --- Footer Page Numbers on Every Page ---
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(85, 102, 120);
    doc.text(
      `${reportTitle} · ${formatUsed.toUpperCase()} Landscape (Selected View)`,
      margin,
      pageH - 5,
    );
    doc.text(`Page ${p} of ${totalPages}`, pageW - margin, pageH - 5, { align: 'right' });
  }

  const safeStamp =
    (reportStamp || periodLabel).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') ||
    'report';
  const filename = `Co-op-Mart_Report_${safeStamp}_${formatUsed.toUpperCase()}-Landscape.pdf`;
  const pdfBlob = doc.output('blob');
  triggerDownload(filename, pdfBlob);

  return { filename, formatUsed };
}

/**
 * 1:1 Full-Page Visual Screen Capture PDF:
 * Captures the actual rendered Report page blocks (with active Radar/Pie/Bar,
 * active tabs, expanded scrollable tables, and Komas Putra colors) into crisp
 * Landscape A4 or A3 PDF pages.
 */
export async function buildScreenCaptureReportPdf(params: {
  reportEl: HTMLElement;
  pageMode: PdfPageMode;
  reportTitle: string;
  reportStamp: string;
  periodLabel: string;
  analytics: ReportVendingAnalytics;
  monthlyCount: number;
}): Promise<{
  filename: string;
  formatUsed: 'a4' | 'a3';
}> {
  const { reportEl, pageMode, reportTitle, reportStamp, periodLabel, analytics, monthlyCount } =
    params;

  const formatUsed = resolvePdfPageFormat(pageMode, analytics, monthlyCount);
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: formatUsed,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 8;
  const footerReserve = 7;
  const contentW = pageW - margin * 2;
  const usablePageH = pageH - margin - margin - footerReserve;

  const prevWidth = reportEl.style.width;
  const prevMinWidth = reportEl.style.minWidth;

  reportEl.classList.add('pdf-capture-active');
  if (reportEl.clientWidth < 1040) {
    reportEl.style.width = '1120px';
    reportEl.style.minWidth = '1120px';
  }

  try {
    // Allow browser to un-scroll tables and hide admin toolbars before capturing
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

    const cs = getComputedStyle(reportEl);
    const varNames = [
      '--bg',
      '--panel',
      '--ink',
      '--muted',
      '--line',
      '--accent',
      '--accent2',
      '--accent-ink',
      '--ok',
      '--okbg',
      '--bad',
      '--badbg',
      '--warn',
      '--warnbg',
      '--field',
    ];
    const resolvedVars: Record<string, string> = {};
    varNames.forEach((vn) => {
      const val = cs.getPropertyValue(vn).trim();
      if (val) resolvedVars[vn] = val;
    });
    const bgColor = resolvedVars['--bg'] || '#eef2f1';
    const inkColor = resolvedVars['--ink'] || '#15252a';

    const blocks = Array.from(reportEl.querySelectorAll<HTMLElement>('[data-pdf-block]')).filter(
      (el) => el.offsetWidth > 0 && el.offsetHeight > 0,
    );

    let curY = margin;
    let pageHasContent = false;

    for (const block of blocks) {
      const isHeader = block.dataset.pdfBlock === 'report-header';
      const canvas = await toCanvas(block, {
        pixelRatio: 2,
        backgroundColor: isHeader ? '#0057a8' : bgColor,
        skipFonts: true,
        style: {
          ...resolvedVars,
          color: isHeader ? '#ffffff' : inkColor,
          margin: '0',
        },
      });

      if (!canvas.width || !canvas.height) continue;

      const drawW = contentW;
      const drawH = (canvas.height * drawW) / canvas.width;

      if (drawH <= usablePageH) {
        if (pageHasContent && curY + drawH > pageH - margin - footerReserve) {
          doc.addPage(formatUsed, 'landscape');
          curY = margin;
          pageHasContent = false;
        }
        doc.addImage(
          canvas.toDataURL('image/png'),
          'PNG',
          margin,
          curY,
          drawW,
          drawH,
          undefined,
          'FAST',
        );
        curY += drawH + 3.5;
        pageHasContent = true;
      } else {
        if (pageHasContent) {
          doc.addPage(formatUsed, 'landscape');
          curY = margin;
          pageHasContent = false;
        }
        const pxPerMm = canvas.width / drawW;
        const maxSlicePx = Math.max(200, Math.floor(usablePageH * pxPerMm));
        let offsetPx = 0;
        while (offsetPx < canvas.height) {
          const takePx = Math.min(maxSlicePx, canvas.height - offsetPx);
          const sliceCanvas = document.createElement('canvas');
          sliceCanvas.width = canvas.width;
          sliceCanvas.height = takePx;
          const sCtx = sliceCanvas.getContext('2d');
          if (sCtx) {
            sCtx.drawImage(
              canvas,
              0,
              offsetPx,
              canvas.width,
              takePx,
              0,
              0,
              canvas.width,
              takePx,
            );
            const sliceH = takePx / pxPerMm;
            doc.addImage(
              sliceCanvas.toDataURL('image/png'),
              'PNG',
              margin,
              curY,
              drawW,
              sliceH,
              undefined,
              'FAST',
            );
            offsetPx += takePx;
            if (offsetPx < canvas.height) {
              doc.addPage(formatUsed, 'landscape');
              curY = margin;
              pageHasContent = false;
            } else {
              curY += sliceH + 3.5;
              pageHasContent = true;
            }
          } else {
            break;
          }
        }
      }
    }

    const totalPages = doc.getNumberOfPages();
    for (let p = 1; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(85, 102, 120);
      doc.text(
        `${reportTitle} · 1:1 Page Capture (${formatUsed.toUpperCase()} Landscape)`,
        margin,
        pageH - 4,
      );
      doc.text(`Page ${p} of ${totalPages}`, pageW - margin, pageH - 4, { align: 'right' });
    }

    const safeStamp =
      (reportStamp || periodLabel).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') ||
      'report';
    const filename = `Co-op-Mart_Report_${safeStamp}_${formatUsed.toUpperCase()}-Screen.pdf`;
    triggerDownload(filename, doc.output('blob'));
    return { filename, formatUsed };
  } finally {
    reportEl.classList.remove('pdf-capture-active');
    reportEl.style.width = prevWidth;
    reportEl.style.minWidth = prevMinWidth;
  }
}
