import React, { useMemo, useRef, useState } from 'react';
import { Archive, BarChart3, Calendar, Database, Download, FileText, RotateCcw, Trash2, Wallet } from 'lucide-react';
import type {
  BankStatementResult,
  CatalogProduct,
  ProductCategoryGroup,
  ProductSubCategory,
  PurchaseLine,
  ReceiptRecord,
  ReportVendingPrefs,
  VendingSaleRow,
  VendingWorkspaceData,
  WorkspaceArchiveRecord,
} from '../types/app';
import {
  buildXlsx,
  fmtMoney,
  round2,
  triggerDownload,
  type ExcelSheetSpec,
  type SheetCell,
} from '../services/storage';
import {
  classifyReportProductWithCatalog,
  computeReportVendingAnalytics,
  sumMonthlyCapex,
  sumMonthlyExpense,
} from '../services/reportKpiLogic';
import {
  buildCatalogIndex,
  formatCatalogProductLabel,
  matchCatalogProductForVendingName,
  mergeStockEditsForAllScope,
} from '../services/stockCore';
import {
  buildAndDownloadReportPdf,
  buildScreenCaptureReportPdf,
  type PdfPageMode,
  type PdfRenderMode,
} from '../services/reportPdfExport';
import {
  ReportCategoryHero,
  type HeroChartType,
  type HeroMetricFocus,
} from './ReportCategoryHero';
import {
  ReportVendingAnalyticsSection,
  type DrillView,
  type TimeChartMode,
} from './ReportVendingAnalyticsSection';
import {
  CategoryOverridesModal,
  MonthlyExpensesModal,
} from './ReportVendingModals';
import {
  SortTh,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface ReportsTabProps {
  appName?: string;
  receipts: ReceiptRecord[];
  statements: BankStatementResult[];
  vendingData: VendingWorkspaceData;
  products?: CatalogProduct[];
  archives: WorkspaceArchiveRecord[];
  reportPrefs: ReportVendingPrefs;
  currency: string;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
  onGuardExport: () => boolean;
  onUpdateReportPrefs: (nextPrefs: ReportVendingPrefs, detail: string) => Promise<void>;
  onArchiveWorkspace: (
    label: string,
    resetActive: boolean,
    carryForwardStock?: boolean,
  ) => Promise<void>;
  onDeleteArchive: (id: number, label: string) => Promise<void>;
  onLogExport: (action: string, detail: string) => void;
}

type ScopeMode = 'all' | 'active' | 'archived';
type PeriodMode = 'all' | 'month' | 'range';
type DetailView = 'receipts' | 'bank' | 'sales' | 'batches';

interface CombinedReceipt {
  batch: string;
  id: number;
  date: string;
  supplier: string;
  receiptNo: string;
  total: number;
  status: string;
  name: string;
}

interface CombinedBankTxn {
  batch: string;
  statement: string;
  dateIso: string;
  description: string;
  category: string;
  isQR?: boolean;
  debit: number;
  credit: number;
  balance: number;
}

interface CombinedSale {
  batch: string;
  dateIso: string;
  hour: number;
  dow: number;
  machine: string;
  product: string;
  qty: number;
  sales: number;
  machineCost: number;
  payment: string;
  status: string;
  refunded: boolean;
}

function toIsoDate(val: Date | string | null | undefined): string {
  if (!val) return '';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) {
    return val.slice(0, 10);
  }
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function formatMonthTitle(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const ReportsTab: React.FC<ReportsTabProps> = ({
  appName = 'Co-op Mart Back-Office',
  receipts,
  statements,
  vendingData,
  products = [],
  archives,
  reportPrefs,
  currency,
  canEdit,
  canDelete,
  canExport,
  onGuardExport,
  onUpdateReportPrefs,
  onArchiveWorkspace,
  onDeleteArchive,
  onLogExport,
}) => {
  const [scope, setScope] = useState<ScopeMode>('all');
  const [archiveIdFilter, setArchiveIdFilter] = useState<string>('all');
  const [periodMode, setPeriodMode] = useState<PeriodMode>('all');
  const [monthVal, setMonthVal] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [detailView, setDetailView] = useState<DetailView>('receipts');
  const [showAllDetailRows, setShowAllDetailRows] = useState(false);

  const [batchLabel, setBatchLabel] = useState('');
  const [carryForwardStock, setCarryForwardStock] = useState(true);
  const [archiving, setArchiving] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  const [deleteArchiveArmedId, setDeleteArchiveArmedId] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const reportSectionRef = useRef<HTMLElement | null>(null);
  const [machineFilter, setMachineFilter] = useState<string>('all');
  const [pdfRenderMode, setPdfRenderMode] = useState<PdfRenderMode>('selected');
  const [pdfPageMode, setPdfPageMode] = useState<PdfPageMode>('auto');
  const [exportingPdf, setExportingPdf] = useState(false);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [showExpenseModal, setShowExpenseModal] = useState(false);

  const [heroChartType, setHeroChartType] = useState<HeroChartType>('bar');
  const [heroMetricFocus, setHeroMetricFocus] = useState<HeroMetricFocus>('profit');
  const [heroGroupScope, setHeroGroupScope] = useState<'all' | ProductCategoryGroup>('all');
  const [analyticsGroupFilter, setAnalyticsGroupFilter] = useState<'all' | ProductCategoryGroup>('all');
  const [analyticsSubFilter, setAnalyticsSubFilter] = useState<ProductSubCategory | 'all'>('all');
  const [analyticsSearch, setAnalyticsSearch] = useState('');
  const [analyticsDrillView, setAnalyticsDrillView] = useState<DrillView>('products');
  const [timeChartMode, setTimeChartMode] = useState<'hour' | 'dow'>('hour');
  const [deadStockDays, setDeadStockDays] = useState(30);

  const [monthlySort, setMonthlySort] = useState<
    SortState<
      'month' | 'receipts' | 'purchases' | 'inflow' | 'outflow' | 'bankNet' | 'units' | 'sales' | 'opex' | 'capex' | 'net'
    > | null
  >(null);
  const [recSort, setRecSort] = useState<
    SortState<'date' | 'batch' | 'supplier' | 'receiptNo' | 'name' | 'total'> | null
  >(null);
  const [bankSort, setBankSort] = useState<
    SortState<'date' | 'batch' | 'category' | 'desc' | 'debit' | 'credit' | 'balance'> | null
  >(null);
  const [salesSort, setSalesSort] = useState<
    SortState<'date' | 'batch' | 'machine' | 'product' | 'qty' | 'sales' | 'payment' | 'status'> | null
  >(null);
  const [batchSort, setBatchSort] = useState<
    SortState<'label' | 'period' | 'receipts' | 'statements' | 'sales' | 'by' | 'at'> | null
  >(null);

  const activeTotalCount =
    receipts.length + statements.length + (vendingData.sales?.length || 0);

  // Combine selected scope records
  const scopedData = useMemo(() => {
    const outReceipts: CombinedReceipt[] = [];
    const outBank: CombinedBankTxn[] = [];
    const outSales: CombinedSale[] = [];
    const rawReceipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>> = [];
    const rawFilePurchases: PurchaseLine[] = [];
    const rawSales: VendingSaleRow[] = [];
    const mergedMappings: Record<string, string> = {};

    const pushBatch = (
      batchName: string,
      recList: Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
      stmtList: BankStatementResult[],
      vend: VendingWorkspaceData,
    ) => {
      recList.forEach((r) => {
        if (r.status === 'reading' || r.status === 'queued') return;
        rawReceipts.push(r);
        outReceipts.push({
          batch: batchName,
          id: r.id,
          date: r.d?.date || '',
          supplier: r.d?.supplier || r.name || '(Unknown supplier)',
          receiptNo: r.d?.receiptNo || '',
          total: r.d?.total || 0,
          status: r.status,
          name: r.name,
        });
      });

      stmtList.forEach((s) => {
        (s.txns || []).forEach((t) => {
          outBank.push({
            batch: batchName,
            statement: s.name,
            dateIso: toIsoDate(t.date),
            description: `${t.mnemonic || ''} ${(t.details || []).join(' ')}`.trim(),
            category: t.category || '',
            isQR: Boolean(t.isQR),
            debit: t.debit || 0,
            credit: t.credit || 0,
            balance: t.balance || 0,
          });
        });
      });

      (vend?.filePurchases || []).forEach((fp) => rawFilePurchases.push(fp));
      Object.assign(mergedMappings, vend?.mappings || {});

      (vend?.sales || []).forEach((s) => {
        rawSales.push(s);
        outSales.push({
          batch: batchName,
          dateIso: s.dateIso || '',
          hour: typeof s.hour === 'number' ? s.hour : 12,
          dow: typeof s.dow === 'number' ? s.dow : 0,
          machine: s.machine || '',
          product: s.productClean || s.productRaw || '',
          qty: s.qty || 0,
          sales: s.sales || 0,
          machineCost: s.machineCost || 0,
          payment: s.payment || '',
          status: s.status || '',
          refunded: Boolean(s.refunded),
        });
      });
    };

    const selectedArchives =
      scope === 'all' || scope === 'archived'
        ? archives
            .slice()
            .reverse()
            .filter(
              (a) =>
                !(
                  scope === 'archived' &&
                  archiveIdFilter !== 'all' &&
                  String(a.id) !== archiveIdFilter
                ),
            )
        : [];

    selectedArchives.forEach((a) => {
      pushBatch(a.label, a.receipts || [], a.statements || [], a.vending);
    });

    if (scope === 'all' || scope === 'active') {
      pushBatch('Active workspace', receipts, statements, vendingData);
    }

    const finalStockEdits =
      scope === 'active'
        ? { ...(vendingData?.stockEdits || {}) }
        : scope === 'archived' && archiveIdFilter !== 'all' && selectedArchives.length === 1
          ? { ...(selectedArchives[0].vending?.stockEdits || {}) }
          : mergeStockEditsForAllScope(
              selectedArchives.map((a) => a.vending?.stockEdits),
              scope === 'all' ? vendingData?.stockEdits : undefined,
            );

    return {
      receipts: outReceipts,
      bank: outBank,
      sales: outSales,
      rawReceipts,
      rawFilePurchases,
      rawSales,
      mergedMappings,
      mergedStockEdits: finalStockEdits,
    };
  }, [scope, archiveIdFilter, receipts, statements, vendingData, archives]);

  const availableMonths = useMemo(() => {
    const months = new Set<string>();
    scopedData.receipts.forEach((r) => {
      if (/^\d{4}-\d{2}/.test(r.date)) months.add(r.date.slice(0, 7));
    });
    scopedData.bank.forEach((b) => {
      if (/^\d{4}-\d{2}/.test(b.dateIso)) months.add(b.dateIso.slice(0, 7));
    });
    scopedData.sales.forEach((s) => {
      if (/^\d{4}-\d{2}/.test(s.dateIso)) months.add(s.dateIso.slice(0, 7));
    });
    return [...months].sort().reverse();
  }, [scopedData]);

  const matchesPeriod = (dateIso: string): boolean => {
    if (periodMode === 'all') return true;
    if (!dateIso) return false;
    if (periodMode === 'month') {
      return monthVal ? dateIso.startsWith(monthVal) : true;
    }
    if (fromDate && dateIso < fromDate) return false;
    if (toDate && dateIso > toDate) return false;
    return true;
  };

  const filtered = useMemo(() => {
    const rec = scopedData.receipts
      .filter((r) => matchesPeriod(r.date))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const bank = scopedData.bank
      .filter((b) => matchesPeriod(b.dateIso))
      .sort((a, b) => (b.dateIso || '').localeCompare(a.dateIso || ''));
    const sales = scopedData.sales
      .filter((s) => matchesPeriod(s.dateIso))
      .sort((a, b) => (b.dateIso || '').localeCompare(a.dateIso || ''));
    return { receipts: rec, bank, sales };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopedData, periodMode, monthVal, fromDate, toDate]);

  const totals = useMemo(() => {
    const receiptsTotal = round2(filtered.receipts.reduce((a, r) => a + (r.total || 0), 0));
    const bankCredit = round2(filtered.bank.reduce((a, b) => a + (b.credit || 0), 0));
    const bankDebit = round2(filtered.bank.reduce((a, b) => a + (b.debit || 0), 0));
    const validSales = filtered.sales.filter((s) => !s.refunded);
    const salesTotal = round2(validSales.reduce((a, s) => a + (s.sales || 0), 0));
    const salesUnits = validSales.reduce((a, s) => a + (s.qty || 0), 0);
    return {
      receiptsCount: filtered.receipts.length,
      receiptsTotal,
      bankCount: filtered.bank.length,
      bankCredit,
      bankDebit,
      bankNet: round2(bankCredit - bankDebit),
      salesCount: validSales.length,
      salesUnits,
      salesTotal,
      netOperating: round2(salesTotal - receiptsTotal),
    };
  }, [filtered]);

  const machineList = useMemo(() => {
    const set = new Set<string>();
    filtered.sales.forEach((s) => {
      const m = (s.machine || 'Counter 1').trim() || 'Counter 1';
      set.add(m);
    });
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [filtered.sales]);

  const activeMachineFilter =
    machineFilter !== 'all' && machineList.includes(machineFilter) ? machineFilter : 'all';

  const catalogIndex = useMemo(
    () => (products.length ? buildCatalogIndex(products) : null),
    [products],
  );

  const vendingAnalytics = useMemo(() => {
    const machineScopedSales =
      activeMachineFilter === 'all'
        ? filtered.sales
        : filtered.sales.filter(
            (s) => ((s.machine || 'Counter 1').trim() || 'Counter 1') === activeMachineFilter,
          );
    const explicitMonths =
      periodMode === 'month' && /^\d{4}-\d{2}$/.test(monthVal) ? [monthVal] : undefined;

    return computeReportVendingAnalytics({
      filteredSales: machineScopedSales,
      filteredBank: filtered.bank,
      scopedReceipts: scopedData.rawReceipts,
      scopedFilePurchases: scopedData.rawFilePurchases,
      scopedAllSales: scopedData.rawSales,
      scopedMappings: scopedData.mergedMappings,
      scopedStockEdits: scopedData.mergedStockEdits,
      reportPrefs,
      catalogProducts: products,
      explicitMonthKeys: explicitMonths,
      deadStockDays,
    });
  }, [
    filtered.sales,
    filtered.bank,
    activeMachineFilter,
    periodMode,
    monthVal,
    scopedData,
    reportPrefs,
    products,
    deadStockDays,
  ]);

  // Monthly breakdown across scoped data
  const monthlySummary = useMemo(() => {
    const map = new Map<
      string,
      {
        month: string;
        receiptCount: number;
        receiptsTotal: number;
        bankCredits: number;
        bankDebits: number;
        salesTotal: number;
        salesUnits: number;
        opex: number;
        capex: number;
      }
    >();
    const ensure = (m: string) => {
      const key = m || '(No date)';
      let row = map.get(key);
      if (!row) {
        const ex = /^\d{4}-\d{2}$/.test(key) ? reportPrefs.monthlyExpenses[key] : undefined;
        row = {
          month: key,
          receiptCount: 0,
          receiptsTotal: 0,
          bankCredits: 0,
          bankDebits: 0,
          salesTotal: 0,
          salesUnits: 0,
          opex: sumMonthlyExpense(ex),
          capex: sumMonthlyCapex(ex),
        };
        map.set(key, row);
      }
      return row;
    };
    scopedData.receipts.forEach((r) => {
      const m = /^\d{4}-\d{2}/.test(r.date) ? r.date.slice(0, 7) : '(No date)';
      const row = ensure(m);
      row.receiptCount += 1;
      row.receiptsTotal = round2(row.receiptsTotal + (r.total || 0));
    });
    scopedData.bank.forEach((b) => {
      const m = /^\d{4}-\d{2}/.test(b.dateIso) ? b.dateIso.slice(0, 7) : '(No date)';
      const row = ensure(m);
      row.bankCredits = round2(row.bankCredits + (b.credit || 0));
      row.bankDebits = round2(row.bankDebits + (b.debit || 0));
    });
    scopedData.sales.forEach((s) => {
      if (s.refunded) return;
      const m = /^\d{4}-\d{2}/.test(s.dateIso) ? s.dateIso.slice(0, 7) : '(No date)';
      const row = ensure(m);
      row.salesTotal = round2(row.salesTotal + (s.sales || 0));
      row.salesUnits += s.qty || 0;
    });
    // Also surface months that only have OPEX / CAPEX entries when in 'all' or matching scope
    Object.entries(reportPrefs.monthlyExpenses || {}).forEach(([mk, ex]) => {
      if (!/^\d{4}-\d{2}$/.test(mk)) return;
      if (sumMonthlyExpense(ex) > 0 || sumMonthlyCapex(ex) > 0) {
        ensure(mk);
      }
    });
    return [...map.values()].sort((a, b) => b.month.localeCompare(a.month));
  }, [scopedData, reportPrefs.monthlyExpenses]);

  const sortedMonthly = useMemo(
    () =>
      sortByState(monthlySummary, monthlySort, {
        month: (a, b) => cmpText(a.month, b.month),
        receipts: (a, b) => cmpNum(a.receiptCount, b.receiptCount),
        purchases: (a, b) => cmpNum(a.receiptsTotal, b.receiptsTotal),
        inflow: (a, b) => cmpNum(a.bankCredits, b.bankCredits),
        outflow: (a, b) => cmpNum(a.bankDebits, b.bankDebits),
        bankNet: (a, b) => cmpNum(a.bankCredits - a.bankDebits, b.bankCredits - b.bankDebits),
        units: (a, b) => cmpNum(a.salesUnits, b.salesUnits),
        sales: (a, b) => cmpNum(a.salesTotal, b.salesTotal),
        opex: (a, b) => cmpNum(a.opex, b.opex),
        capex: (a, b) => cmpNum(a.capex, b.capex),
        net: (a, b) => cmpNum(a.salesTotal - a.receiptsTotal, b.salesTotal - b.receiptsTotal),
      }),
    [monthlySummary, monthlySort],
  );

  const monthlyTotals = useMemo(() => {
    const receiptCount = monthlySummary.reduce((a, m) => a + m.receiptCount, 0);
    const receiptsTotal = round2(monthlySummary.reduce((a, m) => a + m.receiptsTotal, 0));
    const bankCredits = round2(monthlySummary.reduce((a, m) => a + m.bankCredits, 0));
    const bankDebits = round2(monthlySummary.reduce((a, m) => a + m.bankDebits, 0));
    const salesUnits = monthlySummary.reduce((a, m) => a + m.salesUnits, 0);
    const salesTotal = round2(monthlySummary.reduce((a, m) => a + m.salesTotal, 0));
    const opexTotal = round2(monthlySummary.reduce((a, m) => a + m.opex, 0));
    const capexTotal = round2(monthlySummary.reduce((a, m) => a + m.capex, 0));
    return {
      receiptCount,
      receiptsTotal,
      bankCredits,
      bankDebits,
      bankNet: round2(bankCredits - bankDebits),
      salesUnits,
      salesTotal,
      opexTotal,
      capexTotal,
      netOperating: round2(salesTotal - receiptsTotal),
    };
  }, [monthlySummary]);

  const chartMonthly = useMemo(
    () =>
      monthlySummary
        .filter((m) => /^\d{4}-\d{2}$/.test(m.month))
        .slice()
        .sort((a, b) => a.month.localeCompare(b.month)),
    [monthlySummary],
  );

  const sortedReceipts = useMemo(
    () =>
      sortByState(filtered.receipts, recSort, {
        date: (a, b) => cmpText(a.date, b.date),
        batch: (a, b) => cmpText(a.batch, b.batch),
        supplier: (a, b) => cmpText(a.supplier, b.supplier),
        receiptNo: (a, b) => cmpText(a.receiptNo, b.receiptNo),
        name: (a, b) => cmpText(a.name, b.name),
        total: (a, b) => cmpNum(a.total, b.total),
      }),
    [filtered.receipts, recSort],
  );

  const sortedBank = useMemo(
    () =>
      sortByState(filtered.bank, bankSort, {
        date: (a, b) => cmpText(a.dateIso, b.dateIso),
        batch: (a, b) => cmpText(a.batch, b.batch),
        category: (a, b) => cmpText(a.category, b.category),
        desc: (a, b) => cmpText(a.description || a.statement, b.description || b.statement),
        debit: (a, b) => cmpNum(a.debit, b.debit),
        credit: (a, b) => cmpNum(a.credit, b.credit),
        balance: (a, b) => cmpNum(a.balance, b.balance),
      }),
    [filtered.bank, bankSort],
  );

  const sortedSales = useMemo(
    () =>
      sortByState(filtered.sales, salesSort, {
        date: (a, b) => cmpText(a.dateIso, b.dateIso),
        batch: (a, b) => cmpText(a.batch, b.batch),
        machine: (a, b) => cmpText(a.machine, b.machine),
        product: (a, b) => cmpText(a.product, b.product),
        qty: (a, b) => cmpNum(a.qty, b.qty),
        sales: (a, b) => cmpNum(a.sales, b.sales),
        payment: (a, b) => cmpText(a.payment, b.payment),
        status: (a, b) =>
          cmpText(a.refunded ? 'Refunded' : a.status || 'OK', b.refunded ? 'Refunded' : b.status || 'OK'),
      }),
    [filtered.sales, salesSort],
  );

  const sortedArchives = useMemo(
    () =>
      sortByState(archives, batchSort, {
        label: (a, b) => cmpText(a.label, b.label),
        period: (a, b) => cmpText(a.periodStart, b.periodStart),
        receipts: (a, b) => cmpNum(a.receiptsCount, b.receiptsCount),
        statements: (a, b) => cmpNum(a.statementsCount, b.statementsCount),
        sales: (a, b) => cmpNum(a.salesCount, b.salesCount),
        by: (a, b) => cmpText(a.archivedByEmail, b.archivedByEmail),
        at: (a, b) => cmpText(a.archivedAt, b.archivedAt),
      }),
    [archives, batchSort],
  );

  const pdfFilteredSubCategories = useMemo(
    () =>
      analyticsGroupFilter === 'all'
        ? vendingAnalytics.subCategories
        : vendingAnalytics.subCategories.filter((s) => s.group === analyticsGroupFilter),
    [vendingAnalytics.subCategories, analyticsGroupFilter],
  );

  const pdfFilteredProducts = useMemo(() => {
    const q = analyticsSearch.trim().toLowerCase();
    return vendingAnalytics.products.filter((p) => {
      if (analyticsGroupFilter !== 'all' && p.group !== analyticsGroupFilter) return false;
      if (analyticsSubFilter !== 'all' && p.subCategory !== analyticsSubFilter) return false;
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
  }, [vendingAnalytics.products, analyticsGroupFilter, analyticsSubFilter, analyticsSearch]);

  const selectedMonthTitle = useMemo(() => {
    if (periodMode !== 'month' || !monthVal) return '';
    return formatMonthTitle(monthVal);
  }, [periodMode, monthVal]);

  const periodLabel = useMemo(() => {
    if (periodMode === 'all') return 'All saved dates';
    if (periodMode === 'month') return selectedMonthTitle || (monthVal ? `Month ${monthVal}` : 'Selected month');
    if (fromDate && toDate) return fromDate === toDate ? `Date ${fromDate}` : `${fromDate} to ${toDate}`;
    if (fromDate) return `From ${fromDate}`;
    if (toDate) return `Up to ${toDate}`;
    return 'Selected date range';
  }, [periodMode, monthVal, selectedMonthTitle, fromDate, toDate]);

  const reportTitle = useMemo(() => {
    const brand = (appName || '').trim() || 'Co-op Mart Back-Office';
    if (periodMode === 'month' && selectedMonthTitle) {
      return `${brand} — Monthly Retail Report (${selectedMonthTitle})`;
    }
    if (periodMode === 'range') {
      return `${brand} — Retail Report (${periodLabel})`;
    }
    return `${brand} — Retail & Financial Report`;
  }, [appName, periodMode, selectedMonthTitle, periodLabel]);

  const reportStamp = useMemo(() => {
    if (periodMode === 'month' && monthVal) {
      return selectedMonthTitle
        ? `${monthVal}_${selectedMonthTitle.replace(/\s+/g, '-')}`
        : monthVal;
    }
    if (periodMode === 'range' && (fromDate || toDate)) {
      return `${fromDate || 'start'}_to_${toDate || 'end'}`;
    }
    return 'all-dates';
  }, [periodMode, monthVal, selectedMonthTitle, fromDate, toDate]);

  const handleArchive = async (resetActive: boolean) => {
    if (!canEdit) return;
    if (resetActive && !canDelete) return;
    if (activeTotalCount === 0) {
      setStatusMsg('Active workspace is empty — upload or enter receipts, statements, or sales first.');
      return;
    }
    setArchiving(true);
    setStatusMsg('');
    try {
      await onArchiveWorkspace(batchLabel.trim(), resetActive, carryForwardStock);
      setBatchLabel('');
      setResetArmed(false);
      setStatusMsg(
        resetActive
          ? carryForwardStock
            ? 'Batch archived to Cloud SQL and workspace reset — remaining In Stock quantities & SKU mappings retained as Opening Stock for the new period.'
            : 'Batch archived permanently to Cloud SQL and active workspace cleared completely.'
          : 'Snapshot saved to Cloud SQL archive history (active workspace kept).',
      );
    } catch (err: unknown) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to archive workspace.');
    } finally {
      setArchiving(false);
    }
  };

  const handleExportReport = async () => {
    if (!onGuardExport()) return;
    const summaryRows: SheetCell[][] = [
      [reportTitle, ''],
      ['Period', periodLabel],
      ['Scope', scope === 'all' ? 'Active + Archived History' : scope === 'active' ? 'Active Workspace' : 'Archived History'],
      ['Generated', new Date().toISOString().slice(0, 19).replace('T', ' ')],
      ['', ''],
      ['Metric', 'Value'],
      ['Supplier Receipts Count', totals.receiptsCount],
      [`Net Supplier Purchases (${currency})`, totals.receiptsTotal],
      ['Bank Transactions Count', totals.bankCount],
      [`Bank Credits / Inflow (${currency})`, totals.bankCredit],
      [`Bank Debits / Outflow (${currency})`, totals.bankDebit],
      [`Bank Net Cash Flow (${currency})`, totals.bankNet],
      ['POS Sales Units', totals.salesUnits],
      [`Net POS Sales Revenue (${currency})`, totals.salesTotal],
      [`Net (POS Sales − Supplier Purchases) (${currency})`, totals.netOperating],
      [`Monthly OPEX in Period (${currency})`, vendingAnalytics.kpis.operatingExpensesTotal],
      [`Net Operating Profit (After OPEX & Shrink) (${currency})`, vendingAnalytics.kpis.netProfit],
      [`Monthly CAPEX in Period (${currency})`, vendingAnalytics.kpis.capexTotal],
      [`Net Cash After CAPEX (${currency})`, vendingAnalytics.kpis.netCashAfterCapex],
    ];

    const monthlyHead: SheetCell[] = [
      'Month',
      'Receipts (#)',
      `Supplier Purchases (${currency})`,
      'POS Units',
      `POS Net Sales (${currency})`,
      `Bank Inflow (${currency})`,
      `Bank Outflow (${currency})`,
      `Bank Net (${currency})`,
      `OPEX (${currency})`,
      `CAPEX (${currency})`,
      `Net (Sales − Purchases) (${currency})`,
    ];
    const monthlyRows: SheetCell[][] = monthlySummary.map((m) => [
      m.month,
      m.receiptCount,
      m.receiptsTotal,
      m.salesUnits,
      m.salesTotal,
      m.bankCredits,
      m.bankDebits,
      round2(m.bankCredits - m.bankDebits),
      m.opex,
      m.capex,
      round2(m.salesTotal - m.receiptsTotal),
    ]);

    const recHead: SheetCell[] = ['Date', 'Batch', 'Supplier', 'Receipt No', `Total (${currency})`, 'Source File'];
    const recRows: SheetCell[][] = filtered.receipts.map((r) => [
      r.date,
      r.batch,
      r.supplier,
      r.receiptNo,
      r.total,
      r.name,
    ]);

    const bankHead: SheetCell[] = [
      'Date',
      'Batch',
      'Statement',
      'Category',
      'Description',
      `Debit (${currency})`,
      `Credit (${currency})`,
      `Balance (${currency})`,
    ];
    const bankRows: SheetCell[][] = filtered.bank.map((b) => [
      b.dateIso,
      b.batch,
      b.statement,
      b.category,
      b.description,
      b.debit,
      b.credit,
      b.balance,
    ]);

    const salesHead: SheetCell[] = [
      'Date',
      'Batch',
      'Counter / Outlet',
      'Product',
      'Department',
      'Category',
      'Qty',
      `Sales (${currency})`,
      'Payment',
      'Status',
    ];
    const salesRows: SheetCell[][] = filtered.sales.map((s) => {
      const catProd = catalogIndex
        ? matchCatalogProductForVendingName(
            s.product,
            scopedData.mergedMappings,
            products,
            catalogIndex,
          )?.product ?? null
        : null;
      const canonicalName = catProd ? formatCatalogProductLabel(catProd) : s.product;
      const cls = classifyReportProductWithCatalog(canonicalName, catProd, reportPrefs);
      return [
        s.dateIso,
        s.batch,
        s.machine,
        canonicalName,
        cls.group,
        cls.subCategory,
        s.qty,
        s.sales,
        s.payment,
        s.status,
      ];
    });

    const vk = vendingAnalytics.kpis;
    const retailKpiRows: SheetCell[][] = [
      ['Co-op Mart Retail KPI Summary', ''],
      ['Period', periodLabel],
      ['Counter Filter', activeMachineFilter === 'all' ? 'All Counters' : activeMachineFilter],
      ['', ''],
      ['KPI Metric', 'Value'],
      ['Active Selling Days', vk.activeDays],
      [`Gross POS Sales (${currency})`, vk.grossSalesRevenue],
      [`Discounts Given (${currency})`, vk.discountsTotal],
      ['Returns Count (#)', vk.returnsCount],
      [`Returns Amount (${currency})`, vk.returnsAmount],
      [`Net POS Sales Revenue (${currency})`, vk.totalSalesRevenue],
      ['Total Units Sold', vk.totalUnitsSold],
      ['Valid POS Lines / Orders', vk.validOrderCount],
      [`Daily Average Revenue (${currency})`, vk.dailyAvgRevenue],
      ['Daily Average Units', vk.dailyAvgUnits],
      [`Average Transaction Value (${currency})`, vk.avgTransactionValue],
      ['Voided Lines (#)', vk.failedOrderCount],
      ['Cashless Mix (QR + Card) (%)', vk.cashlessMixPct],
      [`QR / E-Wallet Sales (${currency})`, vk.qrRevenue],
      [`Card Sales (${currency})`, vk.cardRevenue],
      [`Cash Sales (${currency})`, vk.cashRevenue],
      [`Reconciled COGS (${currency})`, vk.reconciledCogs],
      ['COGS Matched via Supplier Invoices (%)', vk.cogsReceiptMatchedPct],
      [`Gross Profit (${currency})`, vk.grossProfit],
      ['Gross Margin (%)', vk.grossMarginPct],
      ['Wastage & Shrinkage Units', vk.wastageShrinkageUnits],
      [`Wastage & Shrinkage Cost (${currency})`, vk.wastageShrinkageCost],
      [`Net Closing Inventory Value (${currency})`, vk.netInventoryValue],
      [`Bank Cashless / QR Credits (${currency})`, vk.bankCashlessCredits],
      [`Cashless Bank Payout Diff (${currency})`, vk.cashlessBankVariance],
      [`Monthly OPEX in Period (${currency})`, vk.operatingExpensesTotal],
      [`Net Operating Profit (${currency})`, vk.netProfit],
      ['Net Margin (%)', vk.netMarginPct],
      [`Monthly CAPEX in Period (${currency})`, vk.capexTotal],
      [`Net Cash After CAPEX (${currency})`, vk.netCashAfterCapex],
      ['Peak Hour', vk.peakHour ? `${vk.peakHour.label} (${currency} ${fmtMoney(vk.peakHour.revenue)})` : '—'],
      ['Best Day of Week', vk.bestDow ? `${vk.bestDow.label} (${currency} ${fmtMoney(vk.bestDow.revenue)})` : '—'],
      ['Reorder Alert SKUs', vk.reorderAlertCount],
      ['Supplier Cost Change SKUs', vk.priceInflationCount],
      ['Out-of-Stock SKUs', vk.outOfStockCount],
      ['Critical / Low-Stock SKUs', vk.criticalStockCount + vk.lowStockCount],
      ['Physical Count Variance (Units)', vk.countedSkusCount > 0 ? vk.totalVarianceUnits : 'No counts'],
    ];

    const catHead: SheetCell[] = [
      'Level',
      'Department',
      'Sub-Category',
      'SKUs',
      'Units Sold',
      `Avg Price (${currency})`,
      `Revenue (${currency})`,
      'Share (%)',
      `COGS (${currency})`,
      `Gross Profit (${currency})`,
      'Margin (%)',
    ];
    const catRows: SheetCell[][] = [
      ...vendingAnalytics.categoryGroups.map((g): SheetCell[] => [
        'Department Total',
        g.group,
        'All Sub-Categories',
        g.skuCount,
        g.unitsSold,
        g.unitsSold !== 0 ? round2(g.revenue / g.unitsSold) : 0,
        g.revenue,
        g.revenueSharePct,
        g.cogs,
        g.grossProfit,
        g.grossMarginPct,
      ]),
      ...vendingAnalytics.subCategories.map((sc): SheetCell[] => [
        'Sub-Category',
        sc.group,
        sc.subCategory,
        sc.skuCount,
        sc.unitsSold,
        sc.avgPrice,
        sc.revenue,
        sc.revenueSharePct,
        sc.cogs,
        sc.grossProfit,
        sc.grossMarginPct,
      ]),
    ];

    const prodHead: SheetCell[] = [
      'Product',
      'Department',
      'Category',
      'Source',
      'Units Sold',
      `Avg Price (${currency})`,
      `Revenue (${currency})`,
      `Unit Cost (${currency})`,
      'Cost Source',
      `COGS (${currency})`,
      `Gross Profit (${currency})`,
      'Margin (%)',
      'In Stock',
      'Est. Days Left',
      'Stock Risk',
    ];
    const toProdRow = (p: (typeof vendingAnalytics.products)[number]): SheetCell[] => [
      p.product,
      p.group,
      p.subCategory,
      p.categorySource,
      p.unitsSold,
      p.avgPrice,
      p.revenue,
      p.unitCost ?? '',
      p.costSource,
      p.cogs,
      p.grossProfit,
      p.grossMarginPct ?? '',
      p.inStock ?? '',
      p.daysRemaining ?? '',
      p.stockRisk,
    ];
    const prodRows: SheetCell[][] = vendingAnalytics.products.map(toProdRow);
    const bestRows: SheetCell[][] = vendingAnalytics.topBestSellers.map(toProdRow);
    const marginRows: SheetCell[][] = vendingAnalytics.highestMarginSkus.map(toProdRow);

    const counterHead: SheetCell[] = [
      'Counter / Outlet',
      'Valid Txns',
      'Voided',
      'Valid (%)',
      'Units Sold',
      `Revenue (${currency})`,
      'Share (%)',
      `Daily Avg (${currency})`,
      'Cashless (%)',
      `COGS (${currency})`,
      `Gross Profit (${currency})`,
      'Margin (%)',
    ];
    const counterRows: SheetCell[][] = vendingAnalytics.machines.map((m) => [
      m.machine,
      m.validOrders,
      m.failedOrders,
      m.successRatePct,
      m.unitsSold,
      m.revenue,
      m.revenueSharePct,
      m.dailyAvgRevenue,
      m.cashlessPct,
      m.cogs,
      m.grossProfit,
      m.grossMarginPct,
    ]);

    const payHead: SheetCell[] = ['Payment Channel', 'Orders / Lines', `Revenue (${currency})`, 'Share (%)'];
    const payRows: SheetCell[][] = vendingAnalytics.paymentBreakdown.map((pm) => [
      pm.bucket,
      pm.orders,
      pm.revenue,
      pm.sharePct,
    ]);

    const deadHead: SheetCell[] = ['SKU', 'Size', 'Department', 'Category', 'Purchased', 'In Stock', 'Last Sale', 'Days Idle', `Tied Capital (${currency})`];
    const deadRows: SheetCell[][] = vendingAnalytics.deadStockSkus.map((s) => [
      s.productName,
      s.sizeLabel,
      s.group,
      s.subCategory,
      s.bought,
      s.inStock,
      s.lastSaleDate || 'Never',
      s.daysSinceLastSale ?? '',
      s.stockValue ?? '',
    ]);

    const infHead: SheetCell[] = ['SKU', 'Size', 'Supplier', `Prev Cost (${currency})`, `Latest Cost (${currency})`, 'Change (%)', `POS Price (${currency})`, 'Last Invoice'];
    const infRows: SheetCell[][] = vendingAnalytics.supplierInflation.map((r) => [
      r.productName,
      r.sizeLabel,
      r.supplier,
      r.prevCost,
      r.latestCost,
      r.changePct,
      r.sellingPrice ?? '',
      r.lastPurchaseDate,
    ]);

    const expHead: SheetCell[] = [
      'Month',
      `Store Rent (${currency})`,
      `Staff Cost (${currency})`,
      `Electricity (${currency})`,
      `Marketing Cost (${currency})`,
      `POS / Internet (${currency})`,
      `Restock Delivery (${currency})`,
      `Other OPEX (${currency})`,
      `Total OPEX (${currency})`,
      'OPEX Notes',
      `CAPEX (${currency})`,
      'CAPEX Notes',
    ];
    const expRows: SheetCell[][] = vk.scopedMonthKeys.map((mk) => {
      const ex = reportPrefs.monthlyExpenses[mk];
      return [
        mk,
        ex?.rent || 0,
        ex?.staffCost || 0,
        ex?.electricity || 0,
        ex?.marketingCost || 0,
        ex?.telemetry || 0,
        ex?.restockTransport || 0,
        ex?.other || 0,
        sumMonthlyExpense(ex),
        ex?.note || '',
        sumMonthlyCapex(ex),
        ex?.capexNote || '',
      ];
    });

    const riskHead: SheetCell[] = ['SKU', 'Size', 'Department', 'Category', 'In Stock', 'Min Stock', 'Reorder Qty', 'Days Left', 'Risk'];
    const riskRows: SheetCell[][] = vendingAnalytics.stockAlerts.map((s) => [
      s.productName,
      s.sizeLabel,
      s.group,
      s.subCategory,
      s.inStock,
      s.minStock,
      s.suggestedReorderQty,
      s.daysRemaining ?? '',
      s.risk,
    ]);

    const specs: ExcelSheetSpec[] = [
      { name: 'Summary', rows: summaryRows, widths: [46, 24], title: [0], head: [5], boldCol0: true },
      { name: 'Retail KPIs', rows: retailKpiRows, widths: [44, 26], title: [0], head: [4], boldCol0: true },
      { name: 'Department Breakdown', rows: [catHead, ...catRows], widths: [16, 18, 26, 10, 12, 14, 16, 10, 14, 16, 12], freeze: 1 },
      { name: 'Product Profitability', rows: [prodHead, ...prodRows], widths: [32, 16, 24, 14, 12, 12, 15, 13, 12, 14, 15, 11, 11, 13, 12], freeze: 1 },
      { name: 'Top 20 Best Sellers', rows: [prodHead, ...bestRows], widths: [32, 16, 24, 14, 12, 12, 15, 13, 12, 14, 15, 11, 11, 13, 12], freeze: 1 },
      { name: 'Highest Margin SKUs', rows: [prodHead, ...marginRows], widths: [32, 16, 24, 14, 12, 12, 15, 13, 12, 14, 15, 11, 11, 13, 12], freeze: 1 },
      { name: 'Slow & Dead Stock', rows: [deadHead, ...deadRows], widths: [32, 14, 16, 24, 12, 12, 14, 12, 18], freeze: 1 },
      { name: 'Counters & Payments', rows: [counterHead, ...counterRows, [], payHead, ...payRows], widths: [24, 13, 13, 12, 12, 15, 10, 15, 12, 14, 15, 11], freeze: 1 },
      { name: 'Supplier Inflation', rows: [infHead, ...infRows], widths: [32, 14, 28, 15, 15, 12, 15, 14], freeze: 1 },
      { name: 'Monthly Breakdown', rows: [monthlyHead, ...monthlyRows], widths: [14, 14, 22, 15, 20, 18, 18, 18, 16, 16, 20], freeze: 1 },
      { name: 'OPEX, CAPEX & Reorder', rows: [expHead, ...expRows, [], riskHead, ...riskRows], widths: [14, 15, 15, 15, 16, 16, 17, 15, 16, 26, 15, 26], freeze: 1 },
      { name: 'Receipts', rows: [recHead, ...recRows], widths: [14, 22, 32, 20, 16, 28], freeze: 1 },
      { name: 'Bank Transactions', rows: [bankHead, ...bankRows], widths: [14, 22, 26, 18, 40, 14, 14, 16], freeze: 1 },
      { name: 'POS Sales', rows: [salesHead, ...salesRows], widths: [14, 22, 18, 30, 16, 24, 10, 14, 14, 14], freeze: 1 },
    ];

    const fn = `Co-op-Mart_Report_${reportStamp}.xlsx`;
    triggerDownload(fn, await buildXlsx(specs));
    onLogExport('Exported retail report (XLSX)', `${fn} · ${periodLabel}`);
  };

  const handleExportPdf = async () => {
    if (!onGuardExport() || exportingPdf) return;
    setExportingPdf(true);
    try {
      const scopeLabel =
        scope === 'all'
          ? 'Active + Archived History'
          : scope === 'active'
            ? 'Active Workspace'
            : 'Archived History';

      if (pdfRenderMode === 'screen' && reportSectionRef.current) {
        const res = await buildScreenCaptureReportPdf({
          reportEl: reportSectionRef.current,
          pageMode: pdfPageMode,
          reportTitle,
          reportStamp,
          periodLabel,
          analytics: vendingAnalytics,
          monthlyCount: monthlySummary.length,
        });
        onLogExport(
          `Exported 1:1 Screen PDF (${res.formatUsed.toUpperCase()} Landscape)`,
          `${res.filename} · ${periodLabel}`,
        );
      } else {
        const res = await buildAndDownloadReportPdf({
          pageMode: pdfPageMode,
          reportTitle,
          reportStamp,
          periodLabel,
          scopeLabel,
          machineFilter: activeMachineFilter,
          currency,
          logoPath: '/assets/aistudio/KomasPutra-300_db39d4ae.png',
          totals,
          monthlySummary,
          analytics: vendingAnalytics,
          reportPrefs,
          viewState: {
            heroChartType,
            heroMetricFocus,
            heroGroupScope,
            analyticsGroupFilter,
            analyticsSubFilter,
            analyticsSearch,
            analyticsDrillView,
            timeChartMode,
            detailView,
            filteredProducts: pdfFilteredProducts,
            filteredSubCategories: pdfFilteredSubCategories,
            detailReceipts: sortedReceipts,
            detailBank: sortedBank,
            detailSales: sortedSales,
            detailArchives: sortedArchives,
          },
        });
        onLogExport(
          `Exported Selected-View PDF (${res.formatUsed.toUpperCase()} Landscape)`,
          `${res.filename} · ${periodLabel}`,
        );
      }
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <section ref={reportSectionRef}>
      <header data-pdf-block="report-header" className="oh-header-grad px-4 py-7">
        <div className="max-w-[1100px] mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-5 items-center">
          <div className="flex items-center gap-4">
            <div className="bg-white rounded-xl p-1.5 shadow-sm shrink-0">
              <img
                src="/assets/aistudio/KomasPutra-300_db39d4ae.png"
                alt="Komas Putra logo"
                className="w-12 h-12 sm:w-14 sm:h-14 object-contain"
              />
            </div>
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight">
                {reportTitle}
              </h1>
              <p className="text-sm text-white/90 mt-1 max-w-2xl">
                Combined Co-op Mart reporting across Supplier Receipts, Bank Statements, and Imported POS Sales saved in Cloud SQL—including archived monthly periods.
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-2 md:grid-cols-1 gap-2 min-w-[230px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Active in Cloud SQL</dt>
              <dd className="text-xs font-semibold tabular-nums">
                {receipts.length} receipts · {statements.length} stmts · {vendingData.sales?.length || 0} sales
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Archived batches in DB</dt>
              <dd className="text-sm font-semibold tabular-nums">{archives.length}</dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto px-4 py-6 pb-16 space-y-5">
        {/* Cloud SQL Archive & Reset for Fresh Data */}
        <div className="oh-panel rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <Database className="w-4 h-4 text-[var(--accent)]" />
                <span>Cloud SQL Storage &amp; Fresh Workspace Reset</span>
              </h2>
              <p className="text-xs text-[var(--muted)] mt-0.5 max-w-3xl">
                Before clicking <b>Clear</b> on any tab to start a fresh month, archive your current batch here so all supplier invoices, bank statements, and POS sales remain saved in Cloud SQL.
              </p>
            </div>
            <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-[var(--okbg)] text-[var(--ok)] tabular-nums">
              {receipts.length} receipts · {statements.length} statements · {vendingData.sales?.length || 0} sales in active DB
            </span>
          </div>

          {canEdit && (
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="text"
                  value={batchLabel}
                  onChange={(e) => setBatchLabel(e.target.value)}
                  placeholder="Optional batch label (e.g. Nov 2026)"
                  className="flex-1 min-w-[220px] max-w-xs px-3 py-1.5 rounded-lg oh-field text-xs"
                />
                <button
                  type="button"
                  disabled={archiving || activeTotalCount === 0}
                  onClick={() => handleArchive(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Save snapshot to DB</span>
                </button>
                {canDelete && (
                  <button
                    type="button"
                    disabled={archiving || activeTotalCount === 0}
                    onClick={() => {
                      if (!resetArmed) {
                        setResetArmed(true);
                        setTimeout(() => setResetArmed(false), 5000);
                        return;
                      }
                      handleArchive(true);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-50 ${
                      resetArmed ? 'oh-btn-danger' : 'oh-btn-primary'
                    }`}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>
                      {resetArmed
                        ? carryForwardStock
                          ? 'Click again to archive & reset (keep opening stock)'
                          : 'Click again to archive & wipe active workspace'
                        : 'Archive to DB & Reset workspace for fresh data'}
                    </span>
                  </button>
                )}
              </div>

              {canDelete && (
                <label className="inline-flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={carryForwardStock}
                    onChange={(e) => setCarryForwardStock(e.target.checked)}
                    className="rounded border-[var(--line)] accent-[var(--accent)]"
                  />
                  <span>
                    Carry forward closing <strong className="text-[var(--ink)]">In Stock</strong> quantities &amp; SKU mappings as Opening Stock for the new month
                  </span>
                </label>
              )}
            </div>
          )}

          {statusMsg && (
            <p className="text-xs text-[var(--ok)] font-medium">{statusMsg}</p>
          )}
        </div>

        {/* Date / Month & Scope Filter Bar */}
        <div className="oh-panel rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--muted)]">
              <Calendar className="w-4 h-4 text-[var(--accent)]" />
              <span>Filter period:</span>
            </div>

            <div className="inline-flex rounded-lg border border-[var(--line)] overflow-hidden text-xs">
              {(
                [
                  ['all', 'All dates'],
                  ['month', 'By month'],
                  ['range', 'Selected date / range'],
                ] as [PeriodMode, string][]
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setPeriodMode(m)}
                  className={`px-3 py-1.5 cursor-pointer ${
                    periodMode === m
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                      : 'bg-[var(--panel)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {periodMode === 'month' && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="month"
                  value={monthVal}
                  onChange={(e) => setMonthVal(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
                {availableMonths.slice(0, 6).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMonthVal(m)}
                    className={`px-2 py-1 rounded-md text-xs font-mono-num border cursor-pointer ${
                      monthVal === m
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)] font-semibold'
                        : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}

            {periodMode === 'range' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5 text-[var(--muted)]">
                  <span>From</span>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-[var(--muted)]">
                  <span>To</span>
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                  />
                </label>
                {fromDate && (
                  <button
                    type="button"
                    onClick={() => setToDate(fromDate)}
                    className="px-2 py-1 rounded-md border border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    Single day ({fromDate})
                  </button>
                )}
              </div>
            )}

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as ScopeMode)}
                aria-label="Report data scope"
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
              >
                <option value="all">All Cloud SQL data (Active + Archives)</option>
                <option value="active">Active workspace only</option>
                <option value="archived">Archived batches only</option>
              </select>

              {scope === 'archived' && archives.length > 0 && (
                <select
                  value={archiveIdFilter}
                  onChange={(e) => setArchiveIdFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
                >
                  <option value="all">All archived batches</option>
                  {archives.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.label} ({a.receiptsCount}R / {a.statementsCount}B / {a.salesCount}S)
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setShowExpenseModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                title="Enter or edit monthly OPEX (rent, staff, electricity, marketing) and CAPEX"
              >
                <Wallet className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>
                  OPEX &amp; CAPEX
                  {vendingAnalytics.kpis.operatingExpensesTotal > 0 || vendingAnalytics.kpis.capexTotal > 0
                    ? ` (${fmtMoney(vendingAnalytics.kpis.operatingExpensesTotal + vendingAnalytics.kpis.capexTotal)})`
                    : ''}
                </span>
              </button>

              <div className="inline-flex flex-wrap items-center rounded-lg border border-[var(--line)] overflow-hidden bg-[var(--panel)]">
                <select
                  value={pdfRenderMode}
                  onChange={(e) => setPdfRenderMode(e.target.value as PdfRenderMode)}
                  aria-label="PDF export mode"
                  title="Selected-View PDF uses crisp vector charts & tables matched to active toggles; 1:1 Page Capture PDF captures the exact screen layout"
                  className="px-2 py-1.5 text-xs bg-transparent text-[var(--ink)] outline-none cursor-pointer border-r border-[var(--line)]"
                >
                  <option value="selected">Selected-View PDF</option>
                  <option value="screen">1:1 Page Capture PDF</option>
                </select>
                <select
                  value={pdfPageMode}
                  onChange={(e) => setPdfPageMode(e.target.value as PdfPageMode)}
                  aria-label="PDF paper size"
                  title="Choose Auto (A4 normal / A3 large), A4 Landscape, or A3 Landscape"
                  className="px-2 py-1.5 text-xs bg-transparent text-[var(--ink)] outline-none cursor-pointer border-r border-[var(--line)]"
                >
                  <option value="auto">Auto (A4 / A3)</option>
                  <option value="a4">A4 Landscape</option>
                  <option value="a3">A3 Landscape</option>
                </select>
                <button
                  type="button"
                  onClick={handleExportPdf}
                  disabled={!canExport || exportingPdf}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 oh-btn-alt text-xs cursor-pointer disabled:opacity-50 border-0 rounded-none"
                >
                  <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{exportingPdf ? 'Exporting PDF…' : 'Export PDF'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleExportReport}
                disabled={!canExport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Excel</span>
              </button>
            </div>
          </div>
        </div>

        {/* Hero Section: Sales & Profit Category Graph (Bar / Pie / Radar) */}
        <ReportCategoryHero
          analytics={vendingAnalytics}
          machineList={machineList}
          machineFilter={activeMachineFilter}
          onChangeMachineFilter={setMachineFilter}
          periodLabel={periodLabel}
          currency={currency}
          canResetPeriod={periodMode !== 'all'}
          onResetPeriod={() => setPeriodMode('all')}
          onOpenCategoryModal={() => setShowCategoryModal(true)}
          chartType={heroChartType}
          onChangeChartType={setHeroChartType}
          metricFocus={heroMetricFocus}
          onChangeMetricFocus={setHeroMetricFocus}
          groupScope={heroGroupScope}
          onChangeGroupScope={setHeroGroupScope}
        />

        {/* Summary KPI Cards */}
        <div data-pdf-block="summary-cards" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Supplier Receipts ({periodLabel})</div>
            <div className="text-xl font-bold tabular-nums mt-1">
              {currency} {fmtMoney(totals.receiptsTotal)}
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              {totals.receiptsCount} receipt(s)
            </div>
          </div>
          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">POS Sales</div>
            <div className="text-xl font-bold tabular-nums mt-1 text-[var(--ok)]">
              {currency} {fmtMoney(totals.salesTotal)}
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              {totals.salesCount} txn(s) · {totals.salesUnits} units
            </div>
          </div>
          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Bank Inflow / Outflow</div>
            <div className="text-xl font-bold tabular-nums mt-1">
              {currency} {fmtMoney(totals.bankNet)}
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              In: {fmtMoney(totals.bankCredit)} · Out: {fmtMoney(totals.bankDebit)}
            </div>
          </div>
          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Net (POS Sales − Purchases)</div>
            <div
              className={`text-xl font-bold tabular-nums mt-1 ${
                totals.netOperating >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
              }`}
            >
              {currency} {fmtMoney(totals.netOperating)}
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5">
              {totals.bankCount} bank txn(s) in range
            </div>
          </div>
        </div>

        {/* Retail KPIs & Department Intelligence */}
        <ReportVendingAnalyticsSection
          analytics={vendingAnalytics}
          machineList={machineList}
          machineFilter={activeMachineFilter}
          onChangeMachineFilter={setMachineFilter}
          periodLabel={periodLabel}
          currency={currency}
          reportPrefs={reportPrefs}
          deadStockDays={deadStockDays}
          onChangeDeadStockDays={setDeadStockDays}
          onOpenCategoryModal={() => setShowCategoryModal(true)}
          onOpenExpenseModal={() => setShowExpenseModal(true)}
          groupFilter={analyticsGroupFilter}
          onChangeGroupFilter={setAnalyticsGroupFilter}
          subCategoryFilter={analyticsSubFilter}
          onChangeSubCategoryFilter={setAnalyticsSubFilter}
          productSearch={analyticsSearch}
          onChangeProductSearch={setAnalyticsSearch}
          drillView={analyticsDrillView}
          onChangeDrillView={setAnalyticsDrillView}
          timeChartMode={timeChartMode}
          onChangeTimeChartMode={setTimeChartMode}
        />

        {/* Monthly Financial Performance */}
        <div data-pdf-block="monthly" className="oh-panel rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[var(--accent)]" />
                <span>Monthly Financial Performance</span>
              </h2>
              <p className="text-xs text-[var(--muted)] mt-0.5">
                Aggregates supplier receipts, POS sales, and bank statement cash flow by month. Click any month to focus the detailed tables below.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowExpenseModal(true)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                <Wallet className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Edit OPEX &amp; CAPEX</span>
              </button>
              {periodMode === 'month' && (
                <button
                  type="button"
                  onClick={() => setPeriodMode('all')}
                  className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                >
                  Show all months
                </button>
              )}
            </div>
          </div>

          {chartMonthly.length > 0 && (
            <div className="px-4 py-4 border-b border-[var(--line)] bg-[var(--field)]/35">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px] text-[var(--muted)]">
                <span className="font-semibold text-[var(--ink)]">
                  Monthly Comparison ({currency})
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[var(--ok)] inline-block" />
                    POS Sales
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[var(--warn)] inline-block" />
                    Supplier Receipts
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[var(--accent)] inline-block" />
                    Bank Inflow
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[var(--bad)] inline-block" />
                    Bank Outflow
                  </span>
                </div>
              </div>
              {(() => {
                const maxVal = Math.max(
                  1,
                  ...chartMonthly.flatMap((m) => [
                    m.salesTotal,
                    m.receiptsTotal,
                    m.bankCredits,
                    m.bankDebits,
                  ]),
                );
                const w = Math.max(520, chartMonthly.length * 104);
                const h = 156;
                const padB = 24;
                const padT = 12;
                const plotH = h - padB - padT;
                const groupW = (w - 24) / chartMonthly.length;
                const barW = Math.min(18, Math.max(6, (groupW - 18) / 4));
                const barsTotalW = barW * 4 + 6;
                return (
                  <div className="overflow-x-auto">
                    <svg
                      viewBox={`0 0 ${w} ${h}`}
                      className="w-full min-w-[460px] h-auto max-h-[180px] block"
                    >
                      <line
                        x1={12}
                        y1={h - padB}
                        x2={w - 12}
                        y2={h - padB}
                        stroke="var(--line)"
                      />
                      {chartMonthly.map((m, idx) => {
                        const gx = 12 + idx * groupW + (groupW - barsTotalW) / 2;
                        const active = periodMode === 'month' && monthVal === m.month;
                        const series = [
                          { label: 'POS Sales', val: m.salesTotal, color: 'var(--ok)' },
                          { label: 'Supplier Receipts', val: m.receiptsTotal, color: 'var(--warn)' },
                          { label: 'Bank Inflow', val: m.bankCredits, color: 'var(--accent)' },
                          { label: 'Bank Outflow', val: m.bankDebits, color: 'var(--bad)' },
                        ];
                        return (
                          <g
                            key={m.month}
                            onClick={() => {
                              setPeriodMode('month');
                              setMonthVal(m.month);
                            }}
                            className="cursor-pointer"
                          >
                            {active && (
                              <rect
                                x={12 + idx * groupW + 3}
                                y={4}
                                width={groupW - 6}
                                height={h - 6}
                                rx={6}
                                fill="var(--accent)"
                                opacity={0.08}
                              />
                            )}
                            {series.map((s, si) => {
                              const bh = s.val > 0 ? Math.max(2, (plotH * s.val) / maxVal) : 0;
                              const bx = gx + si * (barW + 2);
                              const by = h - padB - bh;
                              return (
                                <rect
                                  key={s.label}
                                  x={bx}
                                  y={by}
                                  width={barW}
                                  height={bh}
                                  rx={2}
                                  fill={s.color}
                                  opacity={active ? 1 : 0.85}
                                >
                                  <title>
                                    {m.month} · {s.label}: {currency} {fmtMoney(s.val)}
                                  </title>
                                </rect>
                              );
                            })}
                            <text
                              x={12 + idx * groupW + groupW / 2}
                              y={h - 7}
                              textAnchor="middle"
                              fontSize={10}
                              fontWeight={active ? 'bold' : 'normal'}
                              fill={active ? 'var(--accent)' : 'var(--muted)'}
                            >
                              {m.month}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                );
              })()}
            </div>
          )}

          <div className="overflow-auto">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead className="bg-[var(--accent2)] text-white text-left">
                <tr>
                  <SortTh label="Month" colKey="month" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} />
                  <SortTh label="Receipts" colKey="receipts" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`Purchases (${currency})`} colKey="purchases" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label="POS Units" colKey="units" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`POS Sales (${currency})`} colKey="sales" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`Bank In (${currency})`} colKey="inflow" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`Bank Out (${currency})`} colKey="outflow" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`Bank Net (${currency})`} colKey="bankNet" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`OPEX (${currency})`} colKey="opex" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`CAPEX (${currency})`} colKey="capex" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`Net Operating (${currency})`} colKey="net" sort={monthlySort} onSort={(k, d) => setMonthlySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                </tr>
              </thead>
              <tbody>
                {sortedMonthly.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-6 text-center text-[var(--muted)]">
                      No records found in this scope.
                    </td>
                  </tr>
                ) : (
                  sortedMonthly.map((m) => {
                    const net = round2(m.salesTotal - m.receiptsTotal);
                    const bankNet = round2(m.bankCredits - m.bankDebits);
                    const isMonthSelectable = /^\d{4}-\d{2}$/.test(m.month);
                    const isActiveMonth = periodMode === 'month' && monthVal === m.month;
                    return (
                      <tr
                        key={m.month}
                        onClick={() => {
                          if (!isMonthSelectable) return;
                          setPeriodMode('month');
                          setMonthVal(m.month);
                        }}
                        className={`border-b border-[var(--line)] ${
                          isActiveMonth
                            ? 'bg-[var(--accent)]/10'
                            : isMonthSelectable
                              ? 'cursor-pointer hover:bg-[var(--field)]'
                              : ''
                        }`}
                      >
                        <td className="py-2 px-3 font-mono-num font-semibold">
                          <span>{m.month}</span>
                          {isActiveMonth && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-ink)] text-[10px]">
                              Filtered
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right">{m.receiptCount}</td>
                        <td className="py-2 px-3 text-right">{fmtMoney(m.receiptsTotal)}</td>
                        <td className="py-2 px-3 text-right">{m.salesUnits}</td>
                        <td className="py-2 px-3 text-right font-semibold">{fmtMoney(m.salesTotal)}</td>
                        <td className="py-2 px-3 text-right text-[var(--ok)]">{fmtMoney(m.bankCredits)}</td>
                        <td className="py-2 px-3 text-right text-[var(--bad)]">{fmtMoney(m.bankDebits)}</td>
                        <td
                          className={`py-2 px-3 text-right font-medium ${
                            bankNet >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                          }`}
                        >
                          {fmtMoney(bankNet)}
                        </td>
                        <td className="py-2 px-3 text-right text-[var(--muted)]">
                          {fmtMoney(m.opex)}
                        </td>
                        <td className="py-2 px-3 text-right text-[var(--warn)]">
                          {fmtMoney(m.capex)}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-semibold ${
                            net >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                          }`}
                        >
                          {fmtMoney(net)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {sortedMonthly.length > 0 && (
                <tfoot className="bg-[var(--field)] font-semibold border-t-2 border-[var(--line)]">
                  <tr>
                    <td className="py-2 px-3">Total ({sortedMonthly.length} mo)</td>
                    <td className="py-2 px-3 text-right">{monthlyTotals.receiptCount}</td>
                    <td className="py-2 px-3 text-right">{fmtMoney(monthlyTotals.receiptsTotal)}</td>
                    <td className="py-2 px-3 text-right">{monthlyTotals.salesUnits}</td>
                    <td className="py-2 px-3 text-right">{fmtMoney(monthlyTotals.salesTotal)}</td>
                    <td className="py-2 px-3 text-right text-[var(--ok)]">
                      {fmtMoney(monthlyTotals.bankCredits)}
                    </td>
                    <td className="py-2 px-3 text-right text-[var(--bad)]">
                      {fmtMoney(monthlyTotals.bankDebits)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right ${
                        monthlyTotals.bankNet >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                      }`}
                    >
                      {fmtMoney(monthlyTotals.bankNet)}
                    </td>
                    <td className="py-2 px-3 text-right text-[var(--muted)]">
                      {fmtMoney(monthlyTotals.opexTotal)}
                    </td>
                    <td className="py-2 px-3 text-right text-[var(--warn)]">
                      {fmtMoney(monthlyTotals.capexTotal)}
                    </td>
                    <td
                      className={`py-2 px-3 text-right ${
                        monthlyTotals.netOperating >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                      }`}
                    >
                      {fmtMoney(monthlyTotals.netOperating)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        {/* Detailed Records Tabs */}
        <div data-pdf-block="details" className="oh-panel rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[var(--line)] flex flex-wrap items-center gap-2">
            {(
              [
                ['receipts', `Supplier Receipts (${filtered.receipts.length})`],
                ['bank', `Bank Transactions (${filtered.bank.length})`],
                ['sales', `POS Sales (${filtered.sales.length})`],
                ['batches', `Saved Archives (${archives.length})`],
              ] as [DetailView, string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setDetailView(k);
                  setShowAllDetailRows(false);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                  detailView === k
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="overflow-auto max-h-[420px] pdf-unscroll">
            {detailView === 'receipts' && (
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <SortTh label="Date" colKey="date" sort={recSort} onSort={(k, d) => setRecSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Batch" colKey="batch" sort={recSort} onSort={(k, d) => setRecSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Supplier" colKey="supplier" sort={recSort} onSort={(k, d) => setRecSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Receipt No" colKey="receiptNo" sort={recSort} onSort={(k, d) => setRecSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Source File" colKey="name" sort={recSort} onSort={(k, d) => setRecSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label={`Total (${currency})`} colKey="total" sort={recSort} onSort={(k, d) => setRecSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                  </tr>
                </thead>
                <tbody>
                  {sortedReceipts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-[var(--muted)]">
                        No receipts for {periodLabel}.
                      </td>
                    </tr>
                  ) : (
                    sortedReceipts.map((r, i) => (
                      <tr key={`${r.batch}-${r.id}-${i}`} className="border-t border-[var(--line)]">
                        <td className="py-2 px-3 font-mono-num">{r.date || '—'}</td>
                        <td className="py-2 px-3 text-[var(--muted)]">{r.batch}</td>
                        <td className="py-2 px-3 font-medium">{r.supplier}</td>
                        <td className="py-2 px-3 font-mono-num">{r.receiptNo || '—'}</td>
                        <td className="py-2 px-3 text-[var(--muted)]">{r.name}</td>
                        <td className="py-2 px-3 text-right font-semibold">{fmtMoney(r.total)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {detailView === 'bank' && (
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <SortTh label="Date" colKey="date" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Batch" colKey="batch" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Category" colKey="category" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Description" colKey="desc" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label={`Debit (${currency})`} colKey="debit" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label={`Credit (${currency})`} colKey="credit" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label={`Balance (${currency})`} colKey="balance" sort={bankSort} onSort={(k, d) => setBankSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                  </tr>
                </thead>
                <tbody>
                  {sortedBank.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-[var(--muted)]">
                        No bank transactions for {periodLabel}.
                      </td>
                    </tr>
                  ) : (
                    (showAllDetailRows ? sortedBank : sortedBank.slice(0, 500)).map((b, i) => (
                      <tr key={i} className="border-t border-[var(--line)]">
                        <td className="py-2 px-3 font-mono-num">{b.dateIso || '—'}</td>
                        <td className="py-2 px-3 text-[var(--muted)]">{b.batch}</td>
                        <td className="py-2 px-3">{b.category || '—'}</td>
                        <td className="py-2 px-3">{b.description || b.statement}</td>
                        <td className="py-2 px-3 text-right text-[var(--bad)]">
                          {b.debit ? fmtMoney(b.debit) : ''}
                        </td>
                        <td className="py-2 px-3 text-right text-[var(--ok)]">
                          {b.credit ? fmtMoney(b.credit) : ''}
                        </td>
                        <td className="py-2 px-3 text-right font-semibold">{fmtMoney(b.balance)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {detailView === 'sales' && (
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <SortTh label="Date" colKey="date" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Batch" colKey="batch" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Counter" colKey="machine" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Product" colKey="product" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <th className="py-2 px-3">Department · Category</th>
                    <SortTh label="Qty" colKey="qty" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label={`Sales (${currency})`} colKey="sales" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label="Payment" colKey="payment" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Status" colKey="status" sort={salesSort} onSort={(k, d) => setSalesSort((c) => toggleSortState(c, k, d))} variant="light" />
                  </tr>
                </thead>
                <tbody>
                  {sortedSales.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center text-[var(--muted)]">
                        No POS sales for {periodLabel}.
                      </td>
                    </tr>
                  ) : (
                    (showAllDetailRows ? sortedSales : sortedSales.slice(0, 500)).map((s, i) => {
                      const catProd = catalogIndex
                        ? matchCatalogProductForVendingName(
                            s.product,
                            scopedData.mergedMappings,
                            products,
                            catalogIndex,
                          )?.product ?? null
                        : null;
                      const canonicalName = catProd ? formatCatalogProductLabel(catProd) : s.product;
                      const cls = classifyReportProductWithCatalog(canonicalName, catProd, reportPrefs);
                      return (
                        <tr key={i} className="border-t border-[var(--line)]">
                          <td className="py-2 px-3 font-mono-num">{s.dateIso || '—'}</td>
                          <td className="py-2 px-3 text-[var(--muted)]">{s.batch}</td>
                          <td className="py-2 px-3">{s.machine}</td>
                          <td className="py-2 px-3">
                            <div className="font-medium">{canonicalName}</div>
                            {canonicalName !== s.product && (
                              <div className="text-[11px] text-[var(--muted)]">
                                POS: {s.product}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 text-[var(--muted)]">
                            {cls.group} · {cls.subCategory}
                          </td>
                          <td className="py-2 px-3 text-right">{s.qty}</td>
                          <td className="py-2 px-3 text-right font-semibold">{fmtMoney(s.sales)}</td>
                          <td className="py-2 px-3">{s.payment}</td>
                          <td className="py-2 px-3">{s.refunded ? 'Refunded' : s.status || 'OK'}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}

            {detailView === 'batches' && (
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <SortTh label="Label" colKey="label" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Period" colKey="period" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Receipts" colKey="receipts" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label="Statements" colKey="statements" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label="Sales" colKey="sales" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" />
                    <SortTh label="Archived By" colKey="by" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <SortTh label="Archived At" colKey="at" sort={batchSort} onSort={(k, d) => setBatchSort((c) => toggleSortState(c, k, d))} variant="light" />
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedArchives.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-[var(--muted)]">
                        No archived batches yet. Use “Archive to DB &amp; Reset workspace” above whenever you want to store a completed batch and start fresh.
                      </td>
                    </tr>
                  ) : (
                    sortedArchives.map((a) => (
                      <tr key={a.id} className="border-t border-[var(--line)]">
                        <td className="py-2 px-3 font-semibold">{a.label}</td>
                        <td className="py-2 px-3 font-mono-num">
                          {a.periodStart && a.periodEnd
                            ? `${a.periodStart} → ${a.periodEnd}`
                            : '—'}
                        </td>
                        <td className="py-2 px-3 text-right">{a.receiptsCount}</td>
                        <td className="py-2 px-3 text-right">{a.statementsCount}</td>
                        <td className="py-2 px-3 text-right">{a.salesCount}</td>
                        <td className="py-2 px-3 text-[var(--muted)]">{a.archivedByEmail}</td>
                        <td className="py-2 px-3 font-mono-num text-[var(--muted)]">
                          {a.archivedAt.slice(0, 16).replace('T', ' ')}
                        </td>
                        <td className="py-2 px-3 text-right">
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => {
                                if (deleteArchiveArmedId === a.id) {
                                  setDeleteArchiveArmedId(null);
                                  onDeleteArchive(a.id, a.label);
                                } else {
                                  setDeleteArchiveArmedId(a.id);
                                  setTimeout(
                                    () => setDeleteArchiveArmedId((cur) => (cur === a.id ? null : cur)),
                                    4000,
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded oh-btn-danger text-xs cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{deleteArchiveArmedId === a.id ? 'Confirm delete' : 'Delete'}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
          {((detailView === 'bank' && sortedBank.length > 500) ||
            (detailView === 'sales' && sortedSales.length > 500)) && (
            <div className="px-4 py-2 border-t border-[var(--line)] bg-[var(--field)]/40 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[var(--muted)]">
                {(() => {
                  const total = detailView === 'bank' ? sortedBank.length : sortedSales.length;
                  return showAllDetailRows
                    ? `Showing all ${total.toLocaleString()} rows`
                    : `Showing 500 of ${total.toLocaleString()} rows`;
                })()}
              </span>
              <button
                type="button"
                onClick={() => setShowAllDetailRows((v) => !v)}
                className="px-2.5 py-1 rounded oh-btn-ghost text-xs font-medium cursor-pointer"
              >
                {showAllDetailRows
                  ? 'Show first 500'
                  : `Show all ${(detailView === 'bank' ? sortedBank.length : sortedSales.length).toLocaleString()} rows`}
              </button>
            </div>
          )}
        </div>
      </div>

      <CategoryOverridesModal
        open={showCategoryModal}
        products={vendingAnalytics.allKnownProducts}
        prefs={reportPrefs}
        canEdit={canEdit}
        onClose={() => setShowCategoryModal(false)}
        onSave={onUpdateReportPrefs}
      />

      <MonthlyExpensesModal
        open={showExpenseModal}
        defaultMonth={periodMode === 'month' ? monthVal : availableMonths[0] || monthVal}
        availableMonths={availableMonths}
        prefs={reportPrefs}
        currency={currency}
        canEdit={canEdit}
        onClose={() => setShowExpenseModal(false)}
        onSave={onUpdateReportPrefs}
      />
    </section>
  );
};
