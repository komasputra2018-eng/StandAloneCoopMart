import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Layers, Scale, Sparkles, Trash2, Upload, X } from 'lucide-react';
import type {
  CatalogProduct,
  DailyZReadSettlement,
  PosColumnMap,
  PosFormatType,
  PosImportBatch,
  PosTemplate,
  PurchaseLine,
  ReceiptRecord,
  VendingSaleRow,
  VendingStockEdit,
  VendingWorkspaceData,
} from '../types/app';
import { aiSample } from '../services/ai';
import { prepareImageFile, preparePdfFile } from '../services/receiptLogic';
import {
  DAILY_REPORT_AI_PROMPT,
  OLD_STOCK_MAPPING,
  POS_ITEM_SUMMARY_AI_PROMPT,
  VENDING_AI_PROMPT,
  applyManualUnitPricesToSales,
  applyPosColumnMapping,
  backfillPosPricesFromCatalog,
  buildAiPosDocumentPreview,
  buildPosRowHash,
  computeDailySalesTally,
  convertBatchPriceToLineTotal,
  dedupPurchases,
  exportVendingExcel,
  isFailedSale,
  isReturnSale,
  mergeDailySettlements,
  normKey,
  parsePurchaseFileWithMeta,
  parseTabularDailyReportFile,
  parseTabularPosFile,
  purchasesFromReceipts,
  saveStoredPurchaseFiles,
  saveVendingMappings,
  saveVendingStockEdits,
  settlementEffectiveNet,
  sha256File,
  suggestPurchaseMatch,
  type ParsedDailyReportPreview,
  type ParsedTabularPosPreview,
  type ProductSummary,
} from '../services/vendingLogic';
import {
  CAT_MAP_PREFIX,
  buildCatalogIndex,
  formatCatalogProductLabel,
  matchCatalogProductForReceiptItem,
  matchCatalogProductForVendingName,
  parseCatalogIdFromRef,
} from '../services/stockCore';
import { CatalogProductPicker } from './CatalogProductPicker';
import { DailyReportImportModal } from './DailyReportImportModal';
import { fmtMoney, round2 } from '../services/storage';
import {
  SortTh,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface VendingTabProps {
  receipts: ReceiptRecord[];
  products?: CatalogProduct[];
  vendingData: VendingWorkspaceData;
  setVendingData: React.Dispatch<React.SetStateAction<VendingWorkspaceData>>;
  posTemplates?: PosTemplate[];
  onSavePosTemplates?: (next: PosTemplate[], detail?: string) => Promise<void> | void;
  dailySettlements?: DailyZReadSettlement[];
  onSaveSettlements?: (next: DailyZReadSettlement[], detail?: string) => Promise<void> | void;
  aiReady: boolean;
  currency: string;
  canEdit: boolean;
  canManageProducts?: boolean;
  canExport: boolean;
  canDelete: boolean;
  onLearnCatalogAliases?: (
    updates: Array<{
      catalogProductId: number;
      supplierAliases?: string[];
      vendingAliases?: string[];
    }>,
  ) => Promise<void> | void;
  onGuardExport: () => boolean;
  onGuardDelete: (detail: string) => boolean;
  onLogData: (action: string, detail: string, status?: 'SUCCESS' | 'WARNING') => void;
  onLogExport: (action: string, detail: string) => void;
  onOpenPosSalesTab?: () => void;
}

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const BarChartSvg: React.FC<{
  data: { label: string; value: number }[];
  currency: string;
}> = ({ data, currency }) => {
  if (!data.length) {
    return (
      <div className="h-36 flex items-center justify-center text-xs text-[var(--muted)]">
        No data
      </div>
    );
  }
  const maxVal = Math.max(1, ...data.map((d) => d.value));
  const w = 420;
  const h = 150;
  const padB = 22;
  const barW = Math.max(4, (w - 16) / data.length - 3);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto block">
      <line x1={8} y1={h - padB} x2={w - 8} y2={h - padB} stroke="var(--line)" />
      {data.map((d, i) => {
        const bh = Math.max(2, ((h - padB - 14) * d.value) / maxVal);
        const x = 8 + i * ((w - 16) / data.length);
        const y = h - padB - bh;
        const isPeak = d.value === maxVal && d.value > 0;
        const showLabel =
          data.length <= 12 || i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 6) === 0;
        return (
          <g key={i}>
            <title>
              {d.label}: {currency} {fmtMoney(d.value)}
            </title>
            <rect
              x={x}
              y={y}
              width={barW}
              height={bh}
              rx={2}
              fill="var(--accent)"
              opacity={isPeak ? 1 : 0.7}
            />
            {showLabel && (
              <text
                x={x + barW / 2}
                y={h - 6}
                textAnchor="middle"
                fontSize={9}
                fill="var(--muted)"
              >
                {d.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};

export const VendingTab: React.FC<VendingTabProps> = ({
  receipts,
  products = [],
  vendingData,
  setVendingData,
  posTemplates = [],
  onSavePosTemplates,
  dailySettlements = [],
  onSaveSettlements,
  aiReady,
  currency,
  canEdit,
  canManageProducts = false,
  canExport,
  canDelete,
  onLearnCatalogAliases,
  onGuardExport,
  onGuardDelete,
  onLogData,
  onLogExport,
  onOpenPosSalesTab,
}) => {
  const { sales, filePurchases, mappings, stockEdits } = vendingData;
  const posImportBatches = vendingData.posImportBatches || [];

  const setSales = (
    updater: VendingSaleRow[] | ((prev: VendingSaleRow[]) => VendingSaleRow[]),
  ) => {
    setVendingData((prev) => ({
      ...prev,
      sales: typeof updater === 'function' ? updater(prev.sales) : updater,
    }));
  };

  const setFilePurchases = (next: PurchaseLine[]) => {
    setVendingData((prev) => ({ ...prev, filePurchases: next }));
    saveStoredPurchaseFiles(next);
  };

  const setMappings = (next: Record<string, string>) => {
    setVendingData((prev) => ({ ...prev, mappings: next }));
    saveVendingMappings(next);
  };

  const setStockEdits = (next: Record<string, VendingStockEdit>) => {
    setVendingData((prev) => ({ ...prev, stockEdits: next }));
    saveVendingStockEdits(next);
  };

  const [pFrom, setPFrom] = useState('');
  const [pTo, setPTo] = useState('');
  const [pMsg, setPMsg] = useState('');
  const [status, setStatus] = useState<{
    text: string;
    tone: 'ok' | 'bad' | 'info';
  } | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Interactive POS Import & Column Mapping Wizard state
  const [posWizardQueue, setPosWizardQueue] = useState<ParsedTabularPosPreview[]>([]);
  const [wizMap, setWizMap] = useState<PosColumnMap | null>(null);
  const [wizFormat, setWizFormat] = useState<PosFormatType>('auto');
  const [wizCounter, setWizCounter] = useState('Counter 1');
  const [wizSelectedTemplateId, setWizSelectedTemplateId] = useState('');
  const [wizTemplateName, setWizTemplateName] = useState('');
  const [wizSkipDuplicates, setWizSkipDuplicates] = useState(true);
  const [wizFillCatalogPrice, setWizFillCatalogPrice] = useState(true);
  const [wizSavingTemplate, setWizSavingTemplate] = useState(false);
  const [posFileBusy, setPosFileBusy] = useState(false);

  // Separate Daily Sales Report Import & Tally state
  const [dailyReportPreview, setDailyReportPreview] = useState<ParsedDailyReportPreview | null>(null);
  const [dailyReportBusy, setDailyReportBusy] = useState(false);
  const [dailyReportMsg, setDailyReportMsg] = useState<{
    text: string;
    tone: 'ok' | 'bad' | 'info';
  } | null>(null);
  const [showManualPricePanel, setShowManualPricePanel] = useState(false);
  const [showAllUnpriced, setShowAllUnpriced] = useState(false);
  const [manualPriceDrafts, setManualPriceDrafts] = useState<Record<string, string>>({});

  const [machineFilter, setMachineFilter] = useState('__ALL__');
  const [salesMonthFilter, setSalesMonthFilter] = useState('__ALL__');
  const [rankBasis, setRankBasis] = useState<'sales' | 'profit'>('sales');
  const [costBasis, setCostBasis] = useState<'receipt' | 'machine'>('receipt');
  const [aiMsg, setAiMsg] = useState('');
  const [salesSearch, setSalesSearch] = useState('');
  const [editingSalesRows, setEditingSalesRows] = useState(false);
  const [showAllSalesRows, setShowAllSalesRows] = useState(false);
  const [clearSalesModalOpen, setClearSalesModalOpen] = useState(false);

  const [prodSort, setProdSort] = useState<SortState<'abc' | 'name' | 'units' | 'sales' | 'cost' | 'profit' | 'margin' | 'share'> | null>(null);
  const [stockSort, setStockSort] = useState<SortState<'item' | 'opening' | 'bought' | 'sold' | 'expected' | 'counted' | 'diff'> | null>(null);
  const [mapSort, setMapSort] = useState<SortState<'clean' | 'units' | 'target' | 'status'> | null>(null);
  const [saleRowSort, setSaleRowSort] = useState<SortState<'date' | 'machine' | 'product' | 'qty' | 'price' | 'sales' | 'cost' | 'payment' | 'status'> | null>(null);
  const [paySort, setPaySort] = useState<SortState<'method' | 'count' | 'total'> | null>(null);
  const [failSort, setFailSort] = useState<SortState<'date' | 'product' | 'sales' | 'status'> | null>(null);

  const pFileRef = useRef<HTMLInputElement>(null);
  const sFileRef = useRef<HTMLInputElement>(null);
  const dailyFileRef = useRef<HTMLInputElement>(null);
  const mapRef = useRef<HTMLDetailsElement>(null);

  const recPurchases = useMemo(() => purchasesFromReceipts(receipts), [receipts]);
  const allPurchases = useMemo(
    () => dedupPurchases([...recPurchases, ...filePurchases]),
    [recPurchases, filePurchases],
  );

  const availableMonths = useMemo(() => {
    const counts = new Map<string, number>();
    sales.forEach((s) => {
      const m = (s.dateIso || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(m)) {
        counts.set(m, (counts.get(m) || 0) + 1);
      }
    });
    return [...counts.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([month, count]) => ({ month, count }));
  }, [sales]);

  const activeMonthFilter = useMemo(
    () =>
      salesMonthFilter === '__ALL__' ||
      availableMonths.some((m) => m.month === salesMonthFilter)
        ? salesMonthFilter
        : '__ALL__',
    [salesMonthFilter, availableMonths],
  );

  const machines = useMemo(
    () => [...new Set(sales.map((s) => s.machine))].sort(),
    [sales],
  );

  const scopedSalesWithIdx = useMemo(
    () =>
      sales
        .map((row, idx) => ({ row, idx }))
        .filter(({ row }) => {
          if (machineFilter !== '__ALL__' && row.machine !== machineFilter) return false;
          if (activeMonthFilter !== '__ALL__' && !row.dateIso.startsWith(activeMonthFilter)) {
            return false;
          }
          return true;
        }),
    [sales, machineFilter, activeMonthFilter],
  );

  const scopedSales = useMemo(
    () => scopedSalesWithIdx.map((x) => x.row),
    [scopedSalesWithIdx],
  );

  const salesPeriod = useMemo(() => {
    const src = scopedSales.length > 0 ? scopedSales : sales;
    const dates = src.map((s) => s.dateIso).filter(Boolean).sort();
    return {
      min: dates[0] || '',
      max: dates[dates.length - 1] || '',
    };
  }, [scopedSales, sales]);

  const filteredPurchases = useMemo(() => {
    const toLimit = pTo || salesPeriod.max;
    return allPurchases.filter((p) => {
      if (pFrom && p.dateIso && p.dateIso < pFrom) return false;
      if (toLimit && p.dateIso && p.dateIso > toLimit) return false;
      return true;
    });
  }, [allPurchases, pFrom, pTo, salesPeriod.max]);

  const catalogIndex = useMemo(() => buildCatalogIndex(products), [products]);
  const catalogById = catalogIndex.byId;

  const catalogPurchaseAgg = useMemo(() => {
    const map = new Map<
      number,
      { label: string; units: number; totalCost: number; costUnits: number }
    >();
    if (!products.length) return map;
    const toLimit = pTo || salesPeriod.max;
    const addEntry = (
      prod: CatalogProduct,
      units: number,
      cpu: number | null,
      amt: number | null,
    ) => {
      const cur = map.get(prod.id) || {
        label: formatCatalogProductLabel(prod),
        units: 0,
        totalCost: 0,
        costUnits: 0,
      };
      cur.units += units;
      if (cpu != null && units > 0) {
        cur.totalCost += cpu * units;
        cur.costUnits += units;
      } else if (amt != null && units > 0) {
        cur.totalCost += amt;
        cur.costUnits += units;
      }
      map.set(prod.id, cur);
    };

    receipts
      .filter((r) => r.status !== 'reading' && r.status !== 'queued')
      .forEach((r) => {
        const d = r.d?.date || '';
        if (pFrom && d && d < pFrom) return;
        if (toLimit && d && d > toLimit) return;
        (r.items || []).forEach((it) => {
          if (!it.name?.trim()) return;
          const u =
            it.qty != null && it.pack != null && it.pack > 0
              ? it.qty * it.pack
              : (it.qty ?? 0);
          const amt =
            it.amount != null
              ? it.amount
              : it.unit != null && it.qty != null
                ? round2(it.qty * it.unit)
                : null;
          const cpu = u > 0 && amt != null ? amt / u : it.unit ?? null;

          if (
            Array.isArray(it.breakdown) &&
            it.breakdown.some((b) => b.name.trim() && b.units > 0)
          ) {
            const valid = it.breakdown.filter((b) => b.name.trim() && b.units > 0);
            const targetU = u > 0 ? u : valid.reduce((a, b) => a + b.units, 0);
            valid.forEach((b) => {
              const cat = matchCatalogProductForReceiptItem(
                {
                  catalogProductId: b.catalogProductId,
                  code: '',
                  name: b.name,
                  size: b.size,
                },
                products,
              );
              if (!cat) return;
              const bAmt =
                amt != null && targetU > 0
                  ? round2((amt * b.units) / targetU)
                  : cpu != null
                    ? round2(cpu * b.units)
                    : null;
              addEntry(cat, b.units, cpu, bAmt);
            });
            return;
          }

          const cat = matchCatalogProductForReceiptItem(
            {
              catalogProductId: it.catalogProductId,
              code: it.code,
              name: it.name,
              size: it.size,
              desc: it.desc,
            },
            products,
          );
          if (cat) addEntry(cat, u, cpu, amt);
        });
      });

    return map;
  }, [receipts, products, pFrom, pTo, salesPeriod.max]);

  const purchaseAgg = useMemo(() => {
    const map = new Map<
      string,
      { name: string; units: number; totalCost: number; costUnits: number }
    >();
    filteredPurchases.forEach((p) => {
      const k = normKey(p.item);
      const cur = map.get(k) || {
        name: p.item,
        units: 0,
        totalCost: 0,
        costUnits: 0,
      };
      cur.units += p.units || 0;
      if (p.costPerUnit != null && p.units > 0) {
        cur.totalCost += p.costPerUnit * p.units;
        cur.costUnits += p.units;
      } else if (p.amount != null && p.units > 0) {
        cur.totalCost += p.amount;
        cur.costUnits += p.units;
      }
      map.set(k, cur);
    });
    return map;
  }, [filteredPurchases]);

  const purchaseNames = useMemo(
    () => [...purchaseAgg.values()].map((x) => x.name).sort(),
    [purchaseAgg],
  );

  const filteredSaleEntries = useMemo(() => {
    const q = salesSearch.trim().toLowerCase();
    if (!q) return scopedSalesWithIdx;
    return scopedSalesWithIdx.filter(({ row }) =>
      `${row.dateIso} ${row.machine} ${row.productRaw} ${row.productClean} ${row.payment} ${row.status}`
        .toLowerCase()
        .includes(q),
    );
  }, [scopedSalesWithIdx, salesSearch]);

  const okSales = useMemo(
    () => scopedSales.filter((s) => !isFailedSale(s)),
    [scopedSales],
  );
  const failedSales = useMemo(
    () => scopedSales.filter((s) => isFailedSale(s)),
    [scopedSales],
  );
  const returnSales = useMemo(
    () => scopedSales.filter((s) => isReturnSale(s)),
    [scopedSales],
  );

  const updateSaleRow = (idx: number, patch: Partial<VendingSaleRow>) => {
    if (!canEdit) return;
    setSales((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const merged = { ...row, ...patch };
        if (patch.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(patch.dateIso)) {
          const [y, m, d] = patch.dateIso.split('-').map(Number);
          merged.dow = new Date(y, m - 1, d).getDay();
        }
        if (patch.status !== undefined) {
          merged.isVoid = /\b(?:void|voided|cancel(?:led)?|fail(?:ed)?|error)\b/i.test(patch.status);
          merged.isReturn = !merged.isVoid && /\b(?:return|returned|refund|refunded|credit)\b/i.test(patch.status);
          merged.refunded = Boolean(merged.isReturn);
        }
        return merged;
      }),
    );
  };

  const deleteSaleRow = (idx: number) => {
    if (!canEdit || !onGuardDelete('delete a POS sale row')) return;
    setSales((prev) => prev.filter((_, i) => i !== idx));
    onLogData('POS sale row deleted', `Removed sale row #${idx + 1}`, 'WARNING');
  };

  const addSaleRow = () => {
    if (!canEdit) return;
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
      today.getDate(),
    ).padStart(2, '0')}`;
    const blank: VendingSaleRow = {
      machine: machineFilter !== '__ALL__' ? machineFilter : machines[0] || 'Counter 1',
      productRaw: 'New Item',
      productClean: 'New Item',
      dateIso: iso,
      hour: 12,
      dow: today.getDay(),
      qty: 1,
      price: 0,
      sales: 0,
      machineCost: 0,
      payment: 'Cash',
      status: 'Success',
      refunded: false,
    };
    setSales((prev) => [blank, ...prev]);
    setEditingSalesRows(true);
    onLogData('POS sale row added', `Added manual POS row (${blank.machine})`);
  };

  // Distinct POS items (preserving barcode & SKU code hints for barcode-first catalog resolution)
  const machineProducts = useMemo(() => {
    const map = new Map<
      string,
      {
        clean: string;
        barcode: string;
        skuCode: string;
        units: number;
        machineCostSum: number;
        costCnt: number;
      }
    >();
    okSales.forEach((s) => {
      const cur = map.get(s.productClean) || {
        clean: s.productClean,
        barcode: (s.barcode || '').trim(),
        skuCode: (s.skuCode || '').trim(),
        units: 0,
        machineCostSum: 0,
        costCnt: 0,
      };
      if (!cur.barcode && s.barcode) cur.barcode = s.barcode.trim();
      if (!cur.skuCode && s.skuCode) cur.skuCode = s.skuCode.trim();
      cur.units += s.qty;
      if (s.machineCost > 0) {
        cur.machineCostSum += s.machineCost * Math.abs(s.qty);
        cur.costCnt += Math.abs(s.qty);
      }
      map.set(s.productClean, cur);
    });
    return [...map.values()].sort((a, b) => b.units - a.units);
  }, [okSales]);

  // Resolved mapping per POS item name (Barcode-first + Alias + Manual map)
  const resolvedMaps = useMemo(() => {
    const out = new Map<
      string,
      {
        target: string;
        catId: number | null;
        displayLabel: string;
        matchVia?: string;
        status: 'Confirmed' | 'Old stock' | 'Suggested' | 'Unmatched';
      }
    >();
    machineProducts.forEach((mp) => {
      const hasSaved = Object.prototype.hasOwnProperty.call(mappings, mp.clean);
      const saved = hasSaved ? mappings[mp.clean] : undefined;
      if (saved === OLD_STOCK_MAPPING) {
        out.set(mp.clean, {
          target: '',
          catId: null,
          displayLabel: 'Old stock',
          status: 'Old stock',
        });
      } else if (saved && saved.trim()) {
        const trimmed = saved.trim();
        const catId = parseCatalogIdFromRef(trimmed);
        const catProd = catId ? catalogById.get(catId) : undefined;
        out.set(mp.clean, {
          target: trimmed,
          catId: catProd ? catProd.id : null,
          displayLabel: catProd ? formatCatalogProductLabel(catProd) : trimmed,
          status: 'Confirmed',
        });
      } else if (hasSaved) {
        out.set(mp.clean, {
          target: '',
          catId: null,
          displayLabel: '',
          status: 'Unmatched',
        });
      } else {
        const catMatch =
          products.length > 0
            ? matchCatalogProductForVendingName(
                mp.clean,
                mappings,
                products,
                catalogIndex,
                { barcode: mp.barcode, skuCode: mp.skuCode },
              )
            : null;
        if (catMatch) {
          out.set(mp.clean, {
            target: `${CAT_MAP_PREFIX}${catMatch.product.id}`,
            catId: catMatch.product.id,
            displayLabel: formatCatalogProductLabel(catMatch.product),
            matchVia: catMatch.source,
            status:
              catMatch.source === 'barcode' ||
              catMatch.source === 'alias' ||
              catMatch.source === 'mapped'
                ? 'Confirmed'
                : 'Suggested',
          });
        } else {
          const sug = suggestPurchaseMatch(mp.clean, purchaseNames);
          if (sug) {
            out.set(mp.clean, {
              target: sug,
              catId: null,
              displayLabel: sug,
              status: 'Suggested',
            });
          } else {
            out.set(mp.clean, {
              target: '',
              catId: null,
              displayLabel: '',
              status: 'Unmatched',
            });
          }
        }
      }
    });
    return out;
  }, [machineProducts, mappings, purchaseNames, products, catalogIndex, catalogById]);

  // Product Summary & ABC
  const productSummaries = useMemo<ProductSummary[]>(() => {
    const byKey = new Map<
      string,
      {
        displayName: string;
        purchaseName: string;
        catId: number | null;
        units: number;
        sales: number;
        machineCostTotal: number;
      }
    >();

    okSales.forEach((s) => {
      const mp = resolvedMaps.get(s.productClean);
      const groupName = mp?.catId
        ? `${CAT_MAP_PREFIX}${mp.catId}`
        : mp?.target || s.productClean;
      const cur = byKey.get(groupName) || {
        displayName: mp?.displayLabel || mp?.target || s.productClean,
        purchaseName: mp?.displayLabel || mp?.target || '',
        catId: mp?.catId ?? null,
        units: 0,
        sales: 0,
        machineCostTotal: 0,
      };
      cur.units += s.qty;
      cur.sales = round2(cur.sales + s.sales);
      cur.machineCostTotal = round2(cur.machineCostTotal + s.machineCost * s.qty);
      byKey.set(groupName, cur);
    });

    const list = [...byKey.entries()].map(([k, v]) => {
      const catCost = v.catId ? catalogPurchaseAgg.get(v.catId) : null;
      const pa = v.purchaseName ? purchaseAgg.get(normKey(v.purchaseName)) : null;
      const receiptCpu =
        catCost && catCost.costUnits > 0
          ? catCost.totalCost / catCost.costUnits
          : pa && pa.costUnits > 0
            ? pa.totalCost / pa.costUnits
            : null;
      const cost =
        costBasis === 'receipt' && receiptCpu != null
          ? round2(receiptCpu * v.units)
          : round2(v.machineCostTotal);
      const profit = round2(v.sales - cost);
      const marginPct = v.sales > 0 ? (profit / v.sales) * 100 : 0;
      return {
        key: k,
        displayName: v.displayName,
        purchaseName: v.purchaseName,
        units: v.units,
        sales: v.sales,
        cost,
        profit,
        marginPct,
        abc: 'C' as 'A' | 'B' | 'C',
        sharePct: 0,
        cumPct: 0,
      };
    });

    list.sort((a, b) =>
      rankBasis === 'profit' ? b.profit - a.profit : b.sales - a.sales,
    );
    const totalVal = list.reduce(
      (a, p) => a + Math.max(0, rankBasis === 'profit' ? p.profit : p.sales),
      0,
    );
    let cum = 0;
    list.forEach((p) => {
      const val = Math.max(0, rankBasis === 'profit' ? p.profit : p.sales);
      const share = totalVal > 0 ? (val / totalVal) * 100 : 0;
      cum += share;
      p.sharePct = share;
      p.cumPct = cum;
      p.abc = cum <= 80.01 ? 'A' : cum <= 95.01 ? 'B' : 'C';
    });
    return list;
  }, [okSales, resolvedMaps, purchaseAgg, catalogPurchaseAgg, costBasis, rankBasis]);

  // Stock Movement
  const stockRows = useMemo(() => {
    const items = new Set<string>();
    const labelToCatId = new Map<string, number>();
    catalogPurchaseAgg.forEach((v, id) => {
      items.add(v.label);
      labelToCatId.set(normKey(v.label), id);
    });
    purchaseAgg.forEach((v) => {
      if (!labelToCatId.has(normKey(v.name))) items.add(v.name);
    });
    productSummaries.forEach((p) => {
      if (p.purchaseName) {
        items.add(p.purchaseName);
        const cid = parseCatalogIdFromRef(p.key);
        if (cid) labelToCatId.set(normKey(p.purchaseName), cid);
      }
    });

    return [...items]
      .sort()
      .map((item) => {
        const cid = labelToCatId.get(normKey(item));
        const catPa = cid ? catalogPurchaseAgg.get(cid) : undefined;
        const pa = purchaseAgg.get(normKey(item));
        const bought = catPa ? round2(catPa.units) : pa ? round2(pa.units) : 0;
        const sold = productSummaries
          .filter((p) => normKey(p.purchaseName) === normKey(item))
          .reduce((a, p) => a + p.units, 0);
        const edit = stockEdits[item] || {};
        const opening = edit.opening ?? 0;
        const rawExpected = round2(opening + bought - sold);
        const expected = Math.max(0, rawExpected);
        const oldStockUsed = rawExpected < 0 ? round2(-rawExpected) : 0;
        const counted: number | '' = edit.counted ?? '';
        const diff: number | '' =
          counted === '' ? '' : round2(counted - expected);
        return { item, opening, bought, sold, expected, oldStockUsed, counted, diff };
      });
  }, [purchaseAgg, catalogPurchaseAgg, productSummaries, stockEdits]);

  // Charts data
  const chartDay = useMemo(() => {
    const m = new Map<string, number>();
    okSales.forEach((s) => m.set(s.dateIso, round2((m.get(s.dateIso) || 0) + s.sales)));
    return [...m.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([d, v]) => ({ label: d.slice(5), value: v }));
  }, [okSales]);

  const chartHour = useMemo(() => {
    const arr = Array.from({ length: 24 }, (_, h) => ({
      label: String(h).padStart(2, '0'),
      value: 0,
    }));
    okSales.forEach((s) => {
      if (s.hour >= 0 && s.hour < 24) arr[s.hour].value = round2(arr[s.hour].value + s.sales);
    });
    return arr;
  }, [okSales]);

  const chartDow = useMemo(() => {
    const sums = new Array(7).fill(0);
    const daySets = Array.from({ length: 7 }, () => new Set<string>());
    okSales.forEach((s) => {
      sums[s.dow] += s.sales;
      daySets[s.dow].add(s.dateIso);
    });
    return DOW_LABELS.map((label, i) => ({
      label,
      value: daySets[i].size ? round2(sums[i] / daySets[i].size) : 0,
    }));
  }, [okSales]);

  // Payments breakdown
  const payments = useMemo(() => {
    const m = new Map<string, { count: number; total: number }>();
    okSales.forEach((s) => {
      const cur = m.get(s.payment) || { count: 0, total: 0 };
      cur.count += 1;
      cur.total = round2(cur.total + s.sales);
      m.set(s.payment, cur);
    });
    return [...m.entries()]
      .map(([method, v]) => ({ method, ...v }))
      .sort((a, b) => b.total - a.total);
  }, [okSales]);

  const totals = useMemo(() => {
    const totSales = round2(productSummaries.reduce((a, p) => a + p.sales, 0));
    const totCost = round2(productSummaries.reduce((a, p) => a + p.cost, 0));
    const totProfit = round2(totSales - totCost);
    const totUnits = productSummaries.reduce((a, p) => a + p.units, 0);
    const margin = totSales > 0 ? (totProfit / totSales) * 100 : 0;
    return { totSales, totCost, totProfit, totUnits, margin };
  }, [productSummaries]);

  const unpricedSalesInfo = useMemo(() => {
    const byItem = new Map<
      string,
      { clean: string; rows: number; units: number; catalogPrice: number | null; barcode: string }
    >();
    let unpricedRowCount = 0;
    let catalogReadyRows = 0;

    okSales.forEach((row) => {
      if (row.qty === 0 || (row.sales || 0) !== 0) return;
      unpricedRowCount += 1;
      const cur = byItem.get(row.productClean) || {
        clean: row.productClean,
        rows: 0,
        units: 0,
        catalogPrice: null,
        barcode: row.barcode || '',
      };
      cur.rows += 1;
      cur.units = round2(cur.units + row.qty);
      if (cur.catalogPrice == null && products.length > 0) {
        const m = matchCatalogProductForVendingName(
          row.productClean,
          mappings,
          products,
          catalogIndex,
          { barcode: row.barcode, skuCode: row.skuCode },
        );
        if (m?.product.sellingPrice != null && m.product.sellingPrice > 0) {
          cur.catalogPrice = m.product.sellingPrice;
        }
      }
      if (cur.catalogPrice != null) catalogReadyRows += 1;
      byItem.set(row.productClean, cur);
    });

    return {
      unpricedRowCount,
      catalogReadyRows,
      distinctItems: [...byItem.values()].sort((a, b) => b.units - a.units),
    };
  }, [okSales, products, mappings, catalogIndex]);

  const scopedSettlements = useMemo(
    () =>
      dailySettlements.filter((st) => {
        if (
          machineFilter !== '__ALL__' &&
          st.counter !== machineFilter &&
          st.counter !== 'All Counters'
        ) {
          return false;
        }
        if (activeMonthFilter !== '__ALL__' && !st.dateIso.startsWith(activeMonthFilter)) {
          return false;
        }
        return true;
      }),
    [dailySettlements, machineFilter, activeMonthFilter],
  );

  const dailyTallyRows = useMemo(
    () => computeDailySalesTally(scopedSales, scopedSettlements, machineFilter),
    [scopedSales, scopedSettlements, machineFilter],
  );

  const dailyTallySummary = useMemo(() => {
    const itemTotal = round2(dailyTallyRows.reduce((a, r) => a + r.itemNetSales, 0));
    const reportTotal = round2(dailyTallyRows.reduce((a, r) => a + r.reportNetSales, 0));
    const salesDiff = round2(itemTotal - reportTotal);
    const cashSales = round2(dailyTallyRows.reduce((a, r) => a + r.reportCash, 0));
    const cashBanked = round2(dailyTallyRows.reduce((a, r) => a + r.reportBankedIn, 0));
    const cashDiff = round2(cashBanked - cashSales);
    const tallyDays = dailyTallyRows.filter((r) => r.tallyStatus === 'TALLY').length;
    const mismatchDays = dailyTallyRows.filter((r) => r.tallyStatus === 'VARIANCE').length;
    const unpricedDays = dailyTallyRows.filter((r) => r.tallyStatus === 'UNPRICED').length;
    const missingReportDays = dailyTallyRows.filter((r) => r.tallyStatus === 'NO_REPORT').length;
    return {
      itemTotal,
      reportTotal,
      salesDiff,
      cashSales,
      cashBanked,
      cashDiff,
      tallyDays,
      mismatchDays,
      unpricedDays,
      missingReportDays,
      reportRowsCount: scopedSettlements.length,
    };
  }, [dailyTallyRows, scopedSettlements.length]);

  const sortedProductSummaries = useMemo(
    () =>
      sortByState(productSummaries, prodSort, {
        abc: (a, b) => cmpText(a.abc, b.abc),
        name: (a, b) => cmpText(a.displayName, b.displayName),
        units: (a, b) => cmpNum(a.units, b.units),
        sales: (a, b) => cmpNum(a.sales, b.sales),
        cost: (a, b) => cmpNum(a.cost, b.cost),
        profit: (a, b) => cmpNum(a.profit, b.profit),
        margin: (a, b) => cmpNum(a.marginPct, b.marginPct),
        share: (a, b) => cmpNum(a.sharePct, b.sharePct),
      }),
    [productSummaries, prodSort],
  );

  const sortedStockRows = useMemo(
    () =>
      sortByState(stockRows, stockSort, {
        item: (a, b) => cmpText(a.item, b.item),
        opening: (a, b) => cmpNum(a.opening, b.opening),
        bought: (a, b) => cmpNum(a.bought, b.bought),
        sold: (a, b) => cmpNum(a.sold, b.sold),
        expected: (a, b) => cmpNum(a.expected, b.expected),
        counted: (a, b) =>
          cmpNum(a.counted === '' ? null : a.counted, b.counted === '' ? null : b.counted),
        diff: (a, b) =>
          cmpNum(a.diff === '' ? null : a.diff, b.diff === '' ? null : b.diff),
      }),
    [stockRows, stockSort],
  );

  const sortedMachineProducts = useMemo(
    () =>
      sortByState(machineProducts, mapSort, {
        clean: (a, b) => cmpText(a.clean, b.clean),
        units: (a, b) => cmpNum(a.units, b.units),
        target: (a, b) => {
          const ta = resolvedMaps.get(a.clean)?.displayLabel || '';
          const tb = resolvedMaps.get(b.clean)?.displayLabel || '';
          return cmpText(ta, tb);
        },
        status: (a, b) =>
          cmpText(resolvedMaps.get(a.clean)?.status, resolvedMaps.get(b.clean)?.status),
      }),
    [machineProducts, mapSort, mappings, resolvedMaps],
  );

  const sortedSaleEntries = useMemo(
    () =>
      sortByState(filteredSaleEntries, saleRowSort, {
        date: (a, b) => cmpText(a.row.dateIso, b.row.dateIso),
        machine: (a, b) => cmpText(a.row.machine, b.row.machine),
        product: (a, b) => cmpText(a.row.productClean, b.row.productClean),
        qty: (a, b) => cmpNum(a.row.qty, b.row.qty),
        price: (a, b) => cmpNum(a.row.price, b.row.price),
        sales: (a, b) => cmpNum(a.row.sales, b.row.sales),
        cost: (a, b) => cmpNum(a.row.machineCost, b.row.machineCost),
        payment: (a, b) => cmpText(a.row.payment, b.row.payment),
        status: (a, b) => cmpText(a.row.status, b.row.status),
      }),
    [filteredSaleEntries, saleRowSort],
  );

  const sortedPayments = useMemo(
    () =>
      sortByState(payments, paySort, {
        method: (a, b) => cmpText(a.method, b.method),
        count: (a, b) => cmpNum(a.count, b.count),
        total: (a, b) => cmpNum(a.total, b.total),
      }),
    [payments, paySort],
  );

  const sortedFailedSales = useMemo(
    () =>
      sortByState(failedSales, failSort, {
        date: (a, b) => cmpText(a.dateIso, b.dateIso),
        product: (a, b) => cmpText(a.productRaw, b.productRaw),
        sales: (a, b) => cmpNum(a.sales, b.sales),
        status: (a, b) => cmpText(a.status, b.status),
      }),
    [failedSales, failSort],
  );

  const handleLoadPurchases = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canEdit) return;
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    const loaded: PurchaseLine[] = [];
    const warnings: string[] = [];
    const failedFiles: string[] = [];
    let skippedRows = 0;

    for (const f of files) {
      try {
        const res = await parsePurchaseFileWithMeta(f);
        loaded.push(...res.lines);
        skippedRows += res.skippedRows;
        if (res.warnings.length > 0) warnings.push(...res.warnings);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to parse file';
        failedFiles.push(`${f.name} (${msg})`);
      }
    }

    const merged = dedupPurchases([...filePurchases, ...loaded]);
    if (loaded.length > 0) {
      setFilePurchases(merged);
    }

    if (failedFiles.length > 0 || warnings.length > 0) {
      const detailParts = [
        `Loaded ${loaded.length} purchase line(s).`,
        skippedRows > 0 ? `${skippedRows} empty/zero row(s) skipped.` : '',
        warnings.length > 0 ? warnings.join(' · ') : '',
        failedFiles.length > 0 ? `Failed: ${failedFiles.join('; ')}` : '',
      ].filter(Boolean);
      const msg = detailParts.join(' ');
      setPMsg(msg);
      setStatus({
        text: msg,
        tone: loaded.length > 0 ? 'info' : 'bad',
      });
      onLogData(
        'Vending purchase files loaded',
        `${loaded.length} lines${warnings.length ? ` · ${warnings.join('; ')}` : ''}`,
        loaded.length > 0 ? 'WARNING' : 'WARNING',
      );
      return;
    }

    setPMsg(`Loaded ${loaded.length} purchase line(s).`);
    onLogData('Vending purchase files loaded', `${loaded.length} lines`);
  };

  const initWizardForPreview = (preview: ParsedTabularPosPreview) => {
    setWizMap(preview.suggestedMap);
    setWizFormat(preview.suggestedFormat);
    setWizSelectedTemplateId('');
    setWizTemplateName('');
    setWizSkipDuplicates(true);
  };

  const handleSalesFiles = async (files: File[]) => {
    if (!canEdit || !files.length) return;
    const validFiles = files.filter((f) => /\.(?:xlsx|csv|pdf|png|jpe?g|webp)$/i.test(f.name));
    if (!validFiles.length) {
      setStatus({
        text: 'Please choose .xlsx, .csv, .pdf, or image POS sales report files.',
        tone: 'bad',
      });
      return;
    }
    setPosFileBusy(true);
    try {
      const previews: ParsedTabularPosPreview[] = [];
      for (const f of validFiles) {
        if (/\.(?:xlsx|csv)$/i.test(f.name)) {
          const p = await parseTabularPosFile(f);
          if (p.headers.length > 0 && p.matrix.length > p.headerRowIndex + 1) {
            previews.push(p);
          }
        } else {
          if (!aiReady) {
            setStatus({
              text: `AI reading is not configured yet for PDF/image POS file "${f.name}". Upload .xlsx/.csv or configure Gemini in Admin & Settings.`,
              tone: 'bad',
            });
            return;
          }
          setStatus({
            text: `Reading POS item summary document "${f.name}" with AI…`,
            tone: 'info',
          });
          const fileHash = await sha256File(f);
          const images = /\.pdf$/i.test(f.name)
            ? (await preparePdfFile(f)).map((p) => p.blob)
            : [(await prepareImageFile(f)).blob];
          const aiJson = await aiSample.json(POS_ITEM_SUMMARY_AI_PROMPT, { images });
          const p = buildAiPosDocumentPreview({
            fileName: f.name,
            fileHash,
            aiJson,
          });
          if (p.matrix.length > 1) {
            previews.push(p);
          }
        }
      }
      if (!previews.length) {
        setStatus({
          text: 'No item sales rows found in the selected POS file(s). Check headers/contents or try uploading as a Daily Sales Summary under Step 3.',
          tone: 'bad',
        });
        return;
      }
      initWizardForPreview(previews[0]);
      setPosWizardQueue(previews);
      setStatus(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to read POS file.';
      setStatus({ text: `Could not parse POS export: ${msg}`, tone: 'bad' });
    } finally {
      setPosFileBusy(false);
    }
  };

  const advanceWizardQueue = () => {
    setPosWizardQueue((prev) => {
      const next = prev.slice(1);
      if (next.length > 0) {
        initWizardForPreview(next[0]);
      } else {
        setWizMap(null);
      }
      return next;
    });
  };

  const handleSaveWizTemplate = async () => {
    if (!onSavePosTemplates || !wizMap || !wizTemplateName.trim() || wizSavingTemplate) return;
    setWizSavingTemplate(true);
    try {
      const tpl: PosTemplate = {
        id: `tpl_${Date.now()}`,
        name: wizTemplateName.trim(),
        format: wizFormat,
        defaultCounter: wizCounter.trim() || 'Counter 1',
        columnMap: wizMap,
        updatedAt: new Date().toISOString(),
      };
      const next = [tpl, ...posTemplates.filter((t) => t.name.toLowerCase() !== tpl.name.toLowerCase())];
      await onSavePosTemplates(next, `Saved POS template "${tpl.name}"`);
      setWizSelectedTemplateId(tpl.id);
      setWizTemplateName('');
      setStatus({ text: `Saved POS template "${tpl.name}".`, tone: 'ok' });
    } finally {
      setWizSavingTemplate(false);
    }
  };

  const handleDeleteWizTemplate = async (id: string) => {
    if (!onSavePosTemplates || wizSavingTemplate) return;
    const target = posTemplates.find((t) => t.id === id);
    if (!target) return;
    setWizSavingTemplate(true);
    try {
      const next = posTemplates.filter((t) => t.id !== id);
      await onSavePosTemplates(next, `Removed POS template "${target.name}"`);
      if (wizSelectedTemplateId === id) setWizSelectedTemplateId('');
    } finally {
      setWizSavingTemplate(false);
    }
  };

  const handleConfirmPosImport = () => {
    const activePreview = posWizardQueue[0];
    if (!activePreview || !wizMap) return;
    if (!wizMap.itemNameCol && !wizMap.barcodeCol && !wizMap.skuCodeCol) {
      setStatus({
        text: 'Please map at least Item Name, Barcode, or SKU Code before importing.',
        tone: 'bad',
      });
      return;
    }

    const existingRowHashes = new Set<string>();
    sales.forEach((r) => {
      existingRowHashes.add(r.rowHash || buildPosRowHash(r));
    });

    const batchId = `pos_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const tplObj = posTemplates.find((t) => t.id === wizSelectedTemplateId);
    const result = applyPosColumnMapping({
      fileName: activePreview.fileName,
      fileHash: activePreview.fileHash,
      templateName: tplObj?.name || 'Custom Mapping',
      headers: activePreview.headers,
      headerRowIndex: activePreview.headerRowIndex,
      matrix: activePreview.matrix,
      columnMap: wizMap,
      format: wizFormat,
      defaultCounter: wizCounter.trim() || 'Counter 1',
      batchId,
      existingRowHashes,
      skipDuplicateRows: wizSkipDuplicates,
      products,
      mappings,
      fillMissingPriceFromCatalog: wizFillCatalogPrice,
    });

    setVendingData((prev) => ({
      ...prev,
      sales: [...prev.sales, ...result.rows],
      posImportBatches: [result.batch, ...(prev.posImportBatches || [])],
    }));

    const okCount = result.rows.filter((r) => !isFailedSale(r) && !isReturnSale(r)).length;
    const retCount = result.rows.filter((r) => isReturnSale(r)).length;
    const voidCount = result.rows.filter((r) => isFailedSale(r)).length;
    const priceNote =
      result.catalogPricedRows > 0 || result.missingPriceRows > 0
        ? ` · ${result.catalogPricedRows} priced from Catalog${
            result.missingPriceRows > 0 ? `, ${result.missingPriceRows} still RM 0.00` : ''
          }`
        : '';
    setStatus({
      text: `Imported ${result.rows.length} POS row(s) from "${activePreview.fileName}" (${okCount} sales, ${retCount} returns, ${voidCount} voided${
        result.skippedDuplicateRows > 0 ? `, ${result.skippedDuplicateRows} duplicate rows skipped` : ''
      }${priceNote}).`,
      tone: result.rows.length > 0 ? 'ok' : 'info',
    });
    onLogData(
      'POS sales imported',
      `${activePreview.fileName}: +${result.rows.length} rows (${result.skippedDuplicateRows} dupes skipped${priceNote})`,
    );
    advanceWizardQueue();
  };

  const handleBackfillFromCatalog = () => {
    if (!canEdit) return;
    const res = backfillPosPricesFromCatalog(sales, products, mappings);
    if (res.updatedCount === 0) {
      setStatus({
        text:
          res.stillMissingCount > 0
            ? `0 rows updated — add Selling Prices on matching products in Master Catalog (or enter unit prices below) for the ${res.stillMissingCount} unpriced row(s).`
            : 'All imported POS rows already have prices and sales amounts.',
        tone: 'info',
      });
      if (res.stillMissingCount > 0) setShowManualPricePanel(true);
      return;
    }
    setSales(res.nextSales);
    setStatus({
      text: `Calculated sales amounts from Catalog Selling Prices for ${res.updatedCount} POS row(s)${
        res.stillMissingCount > 0 ? ` (${res.stillMissingCount} row(s) still need a unit price).` : '.'
      }`,
      tone: 'ok',
    });
    onLogData(
      'POS sales auto-priced from Catalog',
      `Updated ${res.updatedCount} row(s), ${res.stillMissingCount} remaining`,
    );
  };

  const handleApplyManualPrices = () => {
    if (!canEdit) return;
    const priceMap: Record<string, number> = {};
    Object.entries(manualPriceDrafts).forEach(([clean, raw]) => {
      const n = parseFloat(raw);
      if (Number.isFinite(n) && n > 0) priceMap[clean] = round2(n);
    });
    const keys = Object.keys(priceMap);
    if (!keys.length) {
      setStatus({ text: 'Enter at least one unit selling price (> 0) to apply.', tone: 'bad' });
      return;
    }
    const res = applyManualUnitPricesToSales(sales, priceMap);
    if (res.updatedCount > 0) {
      setSales(res.nextSales);
      setStatus({
        text: `Applied unit selling prices to ${res.updatedCount} unpriced POS row(s).`,
        tone: 'ok',
      });
      onLogData('Applied manual POS unit prices', `${res.updatedCount} rows updated`);
    }
  };

  const handleDailyReportFiles = async (files: File[]) => {
    if (!canEdit || !files.length) return;
    const file = files[0];
    setDailyReportMsg(null);

    if (/\.(?:xlsx|csv)$/i.test(file.name)) {
      setDailyReportBusy(true);
      try {
        const preview = await parseTabularDailyReportFile(file);
        if (preview.headers.length === 0 || preview.matrix.length <= preview.headerRowIndex + 1) {
          setDailyReportMsg({
            text: `No daily summary rows found inside "${file.name}".`,
            tone: 'bad',
          });
          return;
        }
        setDailyReportPreview(preview);
      } catch (err: unknown) {
        setDailyReportMsg({
          text: err instanceof Error ? err.message : 'Unable to parse Daily Sales Report file.',
          tone: 'bad',
        });
      } finally {
        setDailyReportBusy(false);
      }
      return;
    }

    if (/\.(?:pdf|png|jpe?g|webp)$/i.test(file.name)) {
      if (!aiReady) {
        setDailyReportMsg({
          text: 'AI reading is not configured yet for PDF/Image Daily Sales Reports. Upload .xlsx/.csv or configure Gemini in Admin & Settings.',
          tone: 'bad',
        });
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
          setDailyReportMsg({
            text: `AI could not find dated Daily Sales summary figures in "${file.name}".`,
            tone: 'bad',
          });
          return;
        }
        const merged = mergeDailySettlements(dailySettlements, parsed, true);
        await onSaveSettlements(
          merged,
          `Imported Daily Sales Report from ${file.name} (${parsed.length} day(s))`,
        );
        setDailyReportMsg({
          text: `Imported ${parsed.length} daily summary record(s) from "${file.name}" and checked tally.`,
          tone: 'ok',
        });
      } catch (err: unknown) {
        setDailyReportMsg({
          text: err instanceof Error ? err.message : 'Failed to extract Daily Sales Report.',
          tone: 'bad',
        });
      } finally {
        setDailyReportBusy(false);
      }
      return;
    }

    setDailyReportMsg({
      text: 'Supported Daily Sales Report formats: .xlsx, .csv, .pdf, .jpg, .png.',
      tone: 'bad',
    });
  };

  const handleRemoveImportBatch = (batch: PosImportBatch) => {
    if (!canDelete || !onGuardDelete(`remove POS import batch ${batch.fileName}`)) return;
    setVendingData((prev) => ({
      ...prev,
      sales: prev.sales.filter((s) => s.importBatchId !== batch.id),
      posImportBatches: (prev.posImportBatches || []).filter((b) => b.id !== batch.id),
    }));
    setStatus({
      text: `Removed POS batch "${batch.fileName}" and its ${batch.rowCount} row(s).`,
      tone: 'info',
    });
    onLogData('Removed POS import batch', `${batch.fileName} (${batch.rowCount} rows)`, 'WARNING');
  };

  const handleConvertBatchToLineTotal = (batch: PosImportBatch) => {
    if (!canEdit) return;
    const res = convertBatchPriceToLineTotal(sales, batch.id);
    if (res.convertedCount === 0) {
      setStatus({
        text: `No multi-quantity POS rows in "${batch.fileName}" needed Price → Total Sales conversion.`,
        tone: 'info',
      });
      return;
    }
    setSales(res.nextSales);
    setStatus({
      text: `Converted ${res.convertedCount} row(s) in "${batch.fileName}" so printed Price = Total Sales and Unit Price = Total ÷ Qty (${currency} ${fmtMoney(res.oldTotal)} → ${currency} ${fmtMoney(res.newTotal)}).`,
      tone: 'ok',
    });
    onLogData(
      'Converted POS batch Price to Line Total',
      `${batch.fileName}: ${res.convertedCount} rows (${fmtMoney(res.oldTotal)} -> ${fmtMoney(res.newTotal)})`,
    );
  };

  const handleAiMatch = async () => {
    if (!canEdit) return;
    if (!aiReady) {
      setAiMsg('AI is not configured yet (check Admin & Settings > AI Setup or Settings > Secrets).');
      return;
    }
    const unmatched = machineProducts
      .filter((mp) => resolvedMaps.get(mp.clean)?.status === 'Unmatched')
      .map((mp) => mp.clean);
    const catalogChoices = products
      .filter((p) => p.active !== false)
      .map((p) => ({
        label: formatCatalogProductLabel(p),
        ref: `${CAT_MAP_PREFIX}${p.id}`,
      }));
    const choiceList = catalogChoices.length > 0
      ? catalogChoices.map((c) => c.label)
      : purchaseNames;
    if (!unmatched.length || !choiceList.length) {
      setAiMsg('Nothing left to match (or no catalog/purchase items loaded).');
      return;
    }
    const labelToCatRef = new Map(catalogChoices.map((c) => [c.label, c.ref]));
    setAiMsg(`Asking AI to match ${unmatched.length} product(s)…`);
    try {
      const res = await aiSample.json(VENDING_AI_PROMPT(unmatched, choiceList));
      const m = res?.matches || {};
      const next = { ...mappings };
      const learned: Array<{ catalogProductId: number; vendingAliases: string[] }> = [];
      let hits = 0;
      Object.entries(m).forEach(([k, v]) => {
        if (typeof v === 'string' && v.trim()) {
          const trimmed = v.trim();
          const catRef = labelToCatRef.get(trimmed);
          next[k] = catRef || trimmed;
          const catId = parseCatalogIdFromRef(next[k]);
          if (catId) learned.push({ catalogProductId: catId, vendingAliases: [k] });
          hits++;
        }
      });
      setMappings(next);
      if (canManageProducts && learned.length > 0) {
        void onLearnCatalogAliases?.(learned);
      }
      setAiMsg(`AI matched ${hits} product(s).`);
    } catch {
      setAiMsg('AI matching failed. Try again or pick manually.');
    }
  };

  const unmatchedOnlyCount = [...resolvedMaps.values()].filter(
    (v) => v.status === 'Unmatched',
  ).length;
  const suggestedOnlyCount = [...resolvedMaps.values()].filter(
    (v) => v.status === 'Suggested',
  ).length;
  const unconfirmedCount = unmatchedOnlyCount + suggestedOnlyCount;

  const wizardFullCheck = useMemo(() => {
    const cur = posWizardQueue[0];
    if (!cur || !wizMap) return null;
    if (!wizMap.itemNameCol && !wizMap.barcodeCol && !wizMap.skuCodeCol) return null;
    const existingRowHashes = new Set<string>();
    sales.forEach((r) => {
      existingRowHashes.add(r.rowHash || buildPosRowHash(r));
    });
    return applyPosColumnMapping({
      fileName: cur.fileName,
      fileHash: cur.fileHash,
      templateName: 'PreviewCheck',
      headers: cur.headers,
      headerRowIndex: cur.headerRowIndex,
      matrix: cur.matrix,
      columnMap: wizMap,
      format: wizFormat,
      defaultCounter: wizCounter.trim() || 'Counter 1',
      batchId: 'preview_check',
      existingRowHashes,
      skipDuplicateRows: wizSkipDuplicates,
      products,
      mappings,
      fillMissingPriceFromCatalog: wizFillCatalogPrice,
    });
  }, [
    posWizardQueue,
    wizMap,
    wizFormat,
    wizCounter,
    wizSkipDuplicates,
    wizFillCatalogPrice,
    sales,
    products,
    mappings,
  ]);

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1100px] mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-5 items-center">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">
              POS Sales Import
            </h1>
            <p className="text-sm text-white/90 mt-1">
              Import Excel (.xlsx) or CSV exports from any POS terminal — map columns once, deduplicate repeats, and link sales to Catalog SKUs.
            </p>
          </div>
          <dl className="grid grid-cols-2 md:grid-cols-1 gap-2 min-w-[180px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Period</dt>
              <dd className="text-xs font-semibold tabular-nums">
                {salesPeriod.min
                  ? `${salesPeriod.min} → ${salesPeriod.max}`
                  : '–'}
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Products sold</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {productSummaries.length}
              </dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto px-4 py-6 pb-16">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <p className="text-sm text-[var(--muted)] max-w-3xl">
            Import aggregated item summaries or transaction-level POS logs (.xlsx or .csv). Barcodes and saved POS aliases match directly against your Master Product Catalog and supplier invoices for COGS and shelf stock deductions.
          </p>
          {onOpenPosSalesTab && (
            <button
              type="button"
              onClick={onOpenPosSalesTab}
              className="px-3.5 py-2 rounded-lg oh-btn-primary text-xs font-semibold shrink-0 cursor-pointer"
            >
              Open POS Sales Ledger (CRUD &amp; PDF/Excel) →
            </button>
          )}
        </div>

        {/* Step 1: Purchases */}
        <div className="oh-panel rounded-xl p-4 mb-4">
          <div className="text-sm font-semibold">
            Step 1 · Supplier Purchases{' '}
            <span className="font-normal text-xs text-[var(--muted)]">
              (costing baseline)
            </span>
          </div>
          <p className="text-xs text-[var(--muted)] mt-1 mb-3">
            All supplier invoices &amp; credit notes on the Supplier Receipts tab are included automatically{canEdit ? ', or load an exported Excel (.xlsx) / Items .csv file.' : '.'}
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            {canEdit && (
              <button
                type="button"
                onClick={() => pFileRef.current?.click()}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Load purchases file(s)
              </button>
            )}
            {canEdit && filePurchases.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFilePurchases([]);
                  saveStoredPurchaseFiles([]);
                  setPMsg('Forgot loaded purchase files.');
                }}
                className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
              >
                Forget loaded files
              </button>
            )}
            <label className="text-xs text-[var(--muted)] flex items-center gap-1.5">
              Bought from
              <input
                type="date"
                value={pFrom}
                onChange={(e) => setPFrom(e.target.value)}
                className="px-2 py-1 rounded oh-field text-xs"
              />
            </label>
            <label className="text-xs text-[var(--muted)] flex items-center gap-1.5">
              up to
              <input
                type="date"
                value={pTo}
                onChange={(e) => setPTo(e.target.value)}
                className="px-2 py-1 rounded oh-field text-xs"
              />
            </label>
          </div>
          <input
            ref={pFileRef}
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            multiple
            onChange={handleLoadPurchases}
            hidden
          />
          <p className="text-xs text-[var(--muted)] mt-2">
            {filteredPurchases.length} purchase line(s) active ({recPurchases.length} from receipts tab, {filePurchases.length} from loaded files).
            {pMsg ? ` ${pMsg}` : ''}
          </p>
        </div>

        {/* Step 2: POS Export (.xlsx / .csv) */}
        {canEdit && (
          <>
            <div className="text-sm font-semibold mb-1.5">Step 2 · Import POS Sales Export (.xlsx or .csv)</div>
            <div
              onClick={() => sFileRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  sFileRef.current?.click();
                }
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleSalesFiles([...e.dataTransfer.files]);
              }}
              tabIndex={0}
              role="button"
              className={`oh-panel rounded-2xl border-2 border-dashed p-7 text-center cursor-pointer transition-colors ${
                dragOver
                  ? 'border-[var(--accent)] bg-[var(--field)]'
                  : 'border-[var(--line)] hover:border-[var(--accent)]'
              }`}
            >
              <Upload className="w-6 h-6 mx-auto mb-2 text-[var(--accent)]" />
              <div className="font-semibold text-base">
                {posFileBusy
                  ? 'Reading POS sales document…'
                  : 'Drop POS sales report (.xlsx, .csv, .pdf, or photo) here'}
              </div>
              <div className="text-xs text-[var(--muted)] mt-1">
                Supports item × qty summaries (including exports where &ldquo;Price&rdquo; is total sales = Qty × Unit Price) and itemised transaction logs
              </div>
              <div className="text-[11px] text-[var(--muted)] mt-1.5">
                SHA-256 &amp; row-hash deduplication prevents accidental double-counting across uploads.
              </div>
              <input
                ref={sFileRef}
                type="file"
                accept=".xlsx,.csv,.pdf,.png,.jpg,.jpeg,.webp,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                multiple
                onChange={(e) => {
                  void handleSalesFiles([...(e.target.files || [])]);
                  e.target.value = '';
                }}
                hidden
              />
            </div>
          </>
        )}
        {status && (
          <div
            role={status.tone === 'bad' ? 'alert' : 'status'}
            className={`mt-3 rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
              status.tone === 'bad'
                ? 'bg-[var(--badbg)] border-[var(--bad)] text-[var(--bad)]'
                : status.tone === 'ok'
                  ? 'oh-panel border-[var(--ok)] text-[var(--ok)]'
                  : 'oh-panel text-[var(--muted)]'
            }`}
          >
            {status.text}
          </div>
        )}

        {/* Controls */}
        <div className="oh-panel rounded-xl p-3.5 mt-4 flex flex-wrap items-center gap-3">
          {availableMonths.length > 0 && (
            <label className="text-xs font-semibold flex items-center gap-1.5">
              Month
              <select
                value={activeMonthFilter}
                onChange={(e) => setSalesMonthFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs tabular-nums"
              >
                <option value="__ALL__">All months ({sales.length} rows)</option>
                {availableMonths.map((m) => (
                  <option key={m.month} value={m.month}>
                    {m.month} ({m.count})
                  </option>
                ))}
              </select>
            </label>
          )}
          {machines.length > 1 && (
            <label className="text-xs font-semibold flex items-center gap-1.5">
              Counter / Outlet
              <select
                value={machineFilter}
                onChange={(e) => setMachineFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
              >
                <option value="__ALL__">All counters ({machines.length})</option>
                {machines.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="text-xs font-semibold flex items-center gap-1.5">
            Rank products by
            <select
              value={rankBasis}
              onChange={(e) => setRankBasis(e.target.value as 'sales' | 'profit')}
              className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
            >
              <option value="sales">Net Sales ({currency})</option>
              <option value="profit">Gross Profit ({currency})</option>
            </select>
          </label>
          <label className="text-xs font-semibold flex items-center gap-1.5">
            Cost basis
            <select
              value={costBasis}
              onChange={(e) => setCostBasis(e.target.value as 'receipt' | 'machine')}
              className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
            >
              <option value="receipt">Supplier / Catalog cost when known, else POS cost</option>
              <option value="machine">POS reported cost only</option>
            </select>
          </label>

          {sales.length > 0 && (
            <div className="flex gap-2 ml-auto">
              <button
                type="button"
                disabled={!canExport}
                onClick={async () => {
                  if (!onGuardExport()) return;
                  const fn = await exportVendingExcel(
                    productSummaries,
                    payments,
                    stockRows,
                    [...failedSales, ...returnSales],
                    activeMonthFilter !== '__ALL__'
                      ? activeMonthFilter
                      : salesPeriod.max || 'report',
                    dailyTallyRows,
                  );
                  onLogExport('Exported POS sales report (XLSX)', fn);
                }}
                className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                Download Excel (.xlsx)
              </button>
              <button
                type="button"
                disabled={!canDelete}
                onClick={() => {
                  if (!onGuardDelete('clear loaded POS sales')) return;
                  setClearSalesModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Clear loaded sales
              </button>
            </div>
          )}
        </div>

        {/* Imported POS Batches history */}
        {posImportBatches.length > 0 && (
          <details className="oh-panel rounded-xl px-4 py-3 mt-4">
            <summary className="cursor-pointer text-xs font-semibold flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Imported POS File Batches ({posImportBatches.length})</span>
              </span>
              <span className="font-normal text-[var(--muted)]">
                Click to inspect or remove an individual upload
              </span>
            </summary>
            <div className="mt-3 overflow-x-auto border border-[var(--line)] rounded-lg">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-[var(--field)] text-left text-[var(--muted)]">
                  <tr>
                    <th className="py-1.5 px-2.5">File</th>
                    <th className="py-1.5 px-2.5">Template</th>
                    <th className="py-1.5 px-2.5">Date Span</th>
                    <th className="py-1.5 px-2.5 text-right">Imported Rows</th>
                    <th className="py-1.5 px-2.5 text-right">Dupes Skipped</th>
                    <th className="py-1.5 px-2.5 text-right">Net Sales ({currency})</th>
                    <th className="py-1.5 px-2.5">Printed Total Check</th>
                    <th className="py-1.5 px-2.5">Uploaded</th>
                    {(canEdit || canDelete) && <th className="py-1.5 px-2.5 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {posImportBatches.map((b) => {
                    const hasPrinted = b.printedTotalSales != null;
                    const diff = b.printedTotalDiff ?? 0;
                    const isMatch = hasPrinted && Math.abs(diff) <= 0.1;
                    return (
                    <tr key={b.id} className="border-t border-[var(--line)]">
                      <td className="py-1.5 px-2.5 font-medium">{b.fileName}</td>
                      <td className="py-1.5 px-2.5 text-[var(--muted)]">{b.templateName}</td>
                      <td className="py-1.5 px-2.5 font-mono-num">
                        {b.dateMin ? `${b.dateMin} → ${b.dateMax}` : '—'}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-semibold">{b.rowCount}</td>
                      <td className="py-1.5 px-2.5 text-right text-[var(--muted)]">
                        {b.skippedDuplicateRows}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-semibold">
                        {b.importedNetSales != null ? fmtMoney(b.importedNetSales) : '—'}
                      </td>
                      <td className="py-1.5 px-2.5">
                        {hasPrinted ? (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              isMatch
                                ? 'bg-[var(--okbg)] text-[var(--ok)]'
                                : 'bg-[var(--warnbg)] text-[var(--warn)]'
                            }`}
                            title={`Printed footer total: ${currency} ${fmtMoney(b.printedTotalSales || 0)}`}
                          >
                            {isMatch
                              ? `Match ✓ (${fmtMoney(b.printedTotalSales || 0)})`
                              : `Diff ${diff > 0 ? '+' : ''}${fmtMoney(diff)} (Printed ${fmtMoney(b.printedTotalSales || 0)})`}
                          </span>
                        ) : (
                          <span className="text-[11px] text-[var(--muted)]">No footer total</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 text-[var(--muted)]">
                        {b.importedAt.slice(0, 10)}
                      </td>
                      {(canEdit || canDelete) && (
                        <td className="py-1.5 px-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => handleConvertBatchToLineTotal(b)}
                                title="Use if this file's Price column was Total Sales (Qty × Unit Price) rather than Per-Unit Price"
                                className="px-2 py-0.5 rounded oh-btn-alt text-[11px] cursor-pointer"
                              >
                                Price = Total (÷Qty)
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => handleRemoveImportBatch(b)}
                                className="px-2 py-0.5 rounded oh-btn-danger text-[11px] cursor-pointer"
                              >
                                Remove batch
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        )}

        {/* Step 3: Separate Daily Sales Report & Tally Verification */}
        <div className="oh-panel rounded-xl p-4 mt-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-sm font-semibold flex items-center gap-2">
                <Scale className="w-4 h-4 text-[var(--accent)]" />
                <span>
                  Step 3 · Separate Daily Sales Report &amp; Tally Verification{' '}
                  <span className="font-normal text-xs text-[var(--muted)]">
                    (verify item sales vs daily total &amp; cash balance)
                  </span>
                </span>
              </div>
              <p className="text-xs text-[var(--muted)] mt-1">
                Upload the separate Daily Sales / Z-Read summary file (.xlsx, .csv, .pdf, or photo) to verify that itemised POS sales (or Catalog-priced quantities) tally and balance day by day.
              </p>
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={dailyReportBusy}
                  onClick={() => dailyFileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{dailyReportBusy ? 'Reading report…' : 'Upload Daily Sales Report'}</span>
                </button>
                <input
                  ref={dailyFileRef}
                  type="file"
                  accept=".xlsx,.csv,.pdf,.png,.jpg,.jpeg,.webp"
                  onChange={(e) => {
                    void handleDailyReportFiles([...(e.target.files || [])]);
                    e.target.value = '';
                  }}
                  hidden
                />
              </div>
            )}
          </div>

          {dailyReportMsg && (
            <div
              role={dailyReportMsg.tone === 'bad' ? 'alert' : 'status'}
              className={`rounded-lg px-3 py-2 text-xs font-medium border ${
                dailyReportMsg.tone === 'bad'
                  ? 'bg-[var(--badbg)] border-[var(--bad)] text-[var(--bad)]'
                  : dailyReportMsg.tone === 'ok'
                    ? 'bg-[var(--okbg)]/30 border-[var(--ok)] text-[var(--ok)]'
                    : 'border-[var(--line)] text-[var(--muted)]'
              }`}
            >
              {dailyReportMsg.text}
            </div>
          )}

          {dailyTallyRows.length > 0 && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-[var(--line)] bg-[var(--field)]/35 p-3">
                  <div className="text-[11px] text-[var(--muted)]">Imported Item Sales</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {currency} {fmtMoney(dailyTallySummary.itemTotal)}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-0.5">
                    {unpricedSalesInfo.unpricedRowCount > 0
                      ? `${unpricedSalesInfo.unpricedRowCount} row(s) unpriced (RM 0)`
                      : 'All item rows priced'}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--line)] bg-[var(--field)]/35 p-3">
                  <div className="text-[11px] text-[var(--muted)]">Separate Daily Report Total</div>
                  <div className="text-base font-bold tabular-nums mt-0.5 text-[var(--accent)]">
                    {currency} {fmtMoney(dailyTallySummary.reportTotal)}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-0.5">
                    {dailyTallySummary.reportRowsCount} daily report row(s)
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--line)] bg-[var(--field)]/35 p-3">
                  <div className="text-[11px] text-[var(--muted)]">Tally Variance (Items − Report)</div>
                  <div
                    className={`text-base font-bold tabular-nums mt-0.5 ${
                      dailyTallySummary.reportRowsCount === 0
                        ? 'text-[var(--muted)]'
                        : Math.abs(dailyTallySummary.salesDiff) <= 0.1
                          ? 'text-[var(--ok)]'
                          : 'text-[var(--bad)]'
                    }`}
                  >
                    {dailyTallySummary.salesDiff >= 0 ? '+' : ''}
                    {currency} {fmtMoney(dailyTallySummary.salesDiff)}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-0.5">
                    {dailyTallySummary.tallyDays} tally · {dailyTallySummary.mismatchDays} variance
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--line)] bg-[var(--field)]/35 p-3">
                  <div className="text-[11px] text-[var(--muted)]">Cash Banked-In vs Report Cash</div>
                  <div
                    className={`text-base font-bold tabular-nums mt-0.5 ${
                      dailyTallySummary.cashBanked === 0 && dailyTallySummary.cashSales === 0
                        ? 'text-[var(--muted)]'
                        : Math.abs(dailyTallySummary.cashDiff) <= 0.5
                          ? 'text-[var(--ok)]'
                          : 'text-[var(--warn)]'
                    }`}
                  >
                    {dailyTallySummary.cashDiff >= 0 ? '+' : ''}
                    {currency} {fmtMoney(dailyTallySummary.cashDiff)}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-0.5">
                    Banked {fmtMoney(dailyTallySummary.cashBanked)} / Cash {fmtMoney(dailyTallySummary.cashSales)}
                  </div>
                </div>
              </div>

              <div className="border border-[var(--line)] rounded-xl overflow-x-auto max-h-[300px]">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                    <tr>
                      <th className="py-1.5 px-2.5">Date</th>
                      <th className="py-1.5 px-2.5">Counter(s)</th>
                      <th className="py-1.5 px-2.5 text-right">Item Qty</th>
                      <th className="py-1.5 px-2.5 text-right">Item Sales ({currency})</th>
                      <th className="py-1.5 px-2.5 text-right">Daily Report ({currency})</th>
                      <th className="py-1.5 px-2.5 text-right">Variance</th>
                      <th className="py-1.5 px-2.5 text-right">Cash / QR / Card</th>
                      <th className="py-1.5 px-2.5 text-right">Banked-In Diff</th>
                      <th className="py-1.5 px-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyTallyRows.map((row) => (
                      <tr key={row.dateIso} className="border-t border-[var(--line)] hover:bg-[var(--field)]/45">
                        <td className="py-1.5 px-2.5 font-mono-num font-semibold">{row.dateIso}</td>
                        <td className="py-1.5 px-2.5 text-[var(--muted)]">
                          {row.counters.join(', ') || '—'}
                        </td>
                        <td className="py-1.5 px-2.5 text-right">
                          {row.itemUnits}
                          {row.unpricedRowCount > 0 && (
                            <span className="ml-1 text-[10px] text-[var(--warn)] font-semibold">
                              ({row.unpricedRowCount} RM0)
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-semibold">
                          {fmtMoney(row.itemNetSales)}
                        </td>
                        <td className="py-1.5 px-2.5 text-right font-semibold text-[var(--accent)]">
                          {row.reportCount > 0 ? fmtMoney(row.reportNetSales) : '—'}
                        </td>
                        <td
                          className={`py-1.5 px-2.5 text-right font-semibold ${
                            row.reportCount === 0 || row.itemRowCount === 0
                              ? 'text-[var(--muted)]'
                              : Math.abs(row.salesDiff) <= 0.1
                                ? 'text-[var(--ok)]'
                                : 'text-[var(--bad)]'
                          }`}
                        >
                          {row.reportCount > 0
                            ? `${row.salesDiff >= 0 ? '+' : ''}${fmtMoney(row.salesDiff)}`
                            : '—'}
                        </td>
                        <td className="py-1.5 px-2.5 text-right text-[11px] text-[var(--muted)]">
                          {row.reportTenderSum > 0
                            ? `${fmtMoney(row.reportCash)} / ${fmtMoney(row.reportQr)} / ${fmtMoney(row.reportCard)}`
                            : '—'}
                        </td>
                        <td
                          className={`py-1.5 px-2.5 text-right font-medium ${
                            row.reportBankedIn === 0 && row.reportCash === 0
                              ? 'text-[var(--muted)]'
                              : Math.abs(row.cashDiff) <= 0.5
                                ? 'text-[var(--ok)]'
                                : 'text-[var(--warn)]'
                          }`}
                        >
                          {row.reportBankedIn > 0 || row.reportCash > 0
                            ? `${row.cashDiff >= 0 ? '+' : ''}${fmtMoney(row.cashDiff)}`
                            : '—'}
                        </td>
                        <td className="py-1.5 px-2.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                              row.tallyStatus === 'TALLY'
                                ? 'bg-[var(--ok)]/15 text-[var(--ok)]'
                                : row.tallyStatus === 'VARIANCE'
                                  ? 'bg-[var(--bad)]/15 text-[var(--bad)]'
                                  : row.tallyStatus === 'UNPRICED'
                                    ? 'bg-[var(--warn)]/15 text-[var(--warn)]'
                                    : 'bg-[var(--field)] text-[var(--muted)]'
                            }`}
                          >
                            {row.tallyStatus === 'TALLY'
                              ? 'TALLY ✓'
                              : row.tallyStatus === 'UNPRICED'
                                ? 'NEEDS PRICES'
                                : row.tallyStatus === 'VARIANCE'
                                  ? 'VARIANCE'
                                  : row.tallyStatus === 'NO_REPORT'
                                    ? 'NO DAILY FILE'
                                    : 'NO ITEM LOG'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Unpriced POS Sales Banner */}
        {unpricedSalesInfo.unpricedRowCount > 0 && (
          <div className="mt-4 rounded-xl border border-[var(--warn)] bg-[var(--warnbg)] p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-sm text-[var(--ink)]">
                  {unpricedSalesInfo.unpricedRowCount} POS sale row(s) across{' '}
                  {unpricedSalesInfo.distinctItems.length} item(s) have quantity but {currency} 0.00 sales amount
                </div>
                <p className="text-[var(--muted)] mt-0.5">
                  When the POS item export omits price/sales total, calculate line totals from your Master Catalog Selling Price or enter unit selling prices below so item sales can tally against your Daily Sales Report.
                </p>
              </div>
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleBackfillFromCatalog}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      Auto-fill from Catalog Prices
                      {unpricedSalesInfo.catalogReadyRows > 0
                        ? ` (${unpricedSalesInfo.catalogReadyRows} ready)`
                        : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowManualPricePanel((v) => !v)}
                    className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs font-medium cursor-pointer"
                  >
                    {showManualPricePanel ? 'Hide Price Entry' : 'Enter Unit Prices'}
                  </button>
                </div>
              )}
            </div>

            {showManualPricePanel && canEdit && (
              <div className="rounded-lg bg-[var(--panel)] border border-[var(--line)] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    Quick Unit Selling Price Entry ({unpricedSalesInfo.distinctItems.length} unpriced items)
                  </span>
                  <button
                    type="button"
                    onClick={handleApplyManualPrices}
                    className="px-3 py-1 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer"
                  >
                    Apply Prices to Rows
                  </button>
                </div>
                <div className="max-h-56 overflow-y-auto border border-[var(--line)] rounded-lg">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-[var(--field)] text-left text-[var(--muted)] sticky top-0">
                      <tr>
                        <th className="py-1.5 px-2.5">POS Item</th>
                        <th className="py-1.5 px-2.5 text-right">Rows</th>
                        <th className="py-1.5 px-2.5 text-right">Units Sold</th>
                        <th className="py-1.5 px-2.5 text-right">Unit Selling Price ({currency})</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(showAllUnpriced
                        ? unpricedSalesInfo.distinctItems
                        : unpricedSalesInfo.distinctItems.slice(0, 80)
                      ).map((it) => (
                        <tr key={it.clean} className="border-t border-[var(--line)]">
                          <td className="py-1 px-2.5 font-medium">
                            {it.clean}
                            {it.barcode ? (
                              <span className="ml-1.5 text-[10px] font-mono-num text-[var(--muted)]">
                                {it.barcode}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-1 px-2.5 text-right text-[var(--muted)]">{it.rows}</td>
                          <td className="py-1 px-2.5 text-right">{it.units}</td>
                          <td className="py-1 px-2.5 text-right">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={
                                manualPriceDrafts[it.clean] ??
                                (it.catalogPrice != null ? String(it.catalogPrice) : '')
                              }
                              onChange={(e) =>
                                setManualPriceDrafts((prev) => ({
                                  ...prev,
                                  [it.clean]: e.target.value,
                                }))
                              }
                              placeholder="0.00"
                              className="w-24 px-2 py-0.5 rounded oh-field text-right font-mono-num"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {unpricedSalesInfo.distinctItems.length > 80 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted)] pt-1">
                    <span>
                      {showAllUnpriced
                        ? `Showing all ${unpricedSalesInfo.distinctItems.length} unpriced items`
                        : `Showing 80 of ${unpricedSalesInfo.distinctItems.length} unpriced items`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllUnpriced((v) => !v)}
                      className="px-2.5 py-0.5 rounded oh-btn-ghost font-medium cursor-pointer"
                    >
                      {showAllUnpriced
                        ? 'Show first 80'
                        : `Show all ${unpricedSalesInfo.distinctItems.length}`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Report Body */}
        {sales.length > 0 && (
          <div className="space-y-6 mt-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Net POS Sales</div>
                <div className="text-xl font-bold tabular-nums mt-0.5">
                  {currency} {fmtMoney(totals.totSales)}
                </div>
                <div className="text-xs text-[var(--muted)] tabular-nums">
                  {round2(totals.totUnits)} net units sold
                </div>
              </div>
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Estimated COGS</div>
                <div className="text-xl font-bold tabular-nums mt-0.5">
                  {currency} {fmtMoney(totals.totCost)}
                </div>
                <div className="text-xs text-[var(--muted)]">
                  {costBasis === 'receipt' ? 'Supplier + fallback cost' : 'POS reported cost'}
                </div>
              </div>
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Gross Profit</div>
                <div className="text-xl font-bold tabular-nums text-[var(--ok)] mt-0.5">
                  {currency} {fmtMoney(totals.totProfit)}
                </div>
                <div className="text-xs text-[var(--muted)] tabular-nums">
                  {totals.margin.toFixed(1)}% margin
                </div>
              </div>
              <div className="oh-panel rounded-xl p-3.5">
                <div className="text-xs text-[var(--muted)]">Voids &amp; Customer Returns</div>
                <div className="text-xl font-bold tabular-nums text-[var(--warn)] mt-0.5">
                  {failedSales.length + returnSales.length}
                </div>
                <div className="text-xs text-[var(--muted)]">
                  {failedSales.length} voided · {returnSales.length} returned
                </div>
              </div>
            </div>

            {unconfirmedCount > 0 && (
              <div
                className={`rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs border ${
                  unmatchedOnlyCount > 0
                    ? 'bg-[var(--badbg)] border-[var(--bad)]'
                    : 'bg-[var(--warnbg)] border-[var(--warn)]'
                }`}
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      unmatchedOnlyCount > 0 ? 'text-[var(--bad)]' : 'text-[var(--warn)]'
                    }`}
                  />
                  <div>
                    {unmatchedOnlyCount > 0 && (
                      <div className="font-semibold text-[var(--bad)]">
                        {unmatchedOnlyCount} POS item(s) have no match — shelf stock will NOT be deducted and COGS cannot be computed until linked to a Catalog SKU or marked as Old stock.
                      </div>
                    )}
                    {suggestedOnlyCount > 0 && (
                      <div className={unmatchedOnlyCount > 0 ? 'text-[var(--muted)] mt-0.5' : 'font-semibold text-[var(--warn)]'}>
                        {suggestedOnlyCount} suggested match(es) awaiting your confirmation.
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (mapRef.current) {
                      mapRef.current.open = true;
                      mapRef.current.scrollIntoView({ behavior: 'smooth' });
                    }
                  }}
                  className="px-3 py-1 rounded-lg oh-btn-alt text-xs font-semibold cursor-pointer shrink-0"
                >
                  Review name matching ({unconfirmedCount})
                </button>
              </div>
            )}

            {/* Charts */}
            <div>
              <h2 className="font-display text-base font-semibold mb-2">
                Sales over time
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <figure className="oh-panel rounded-xl p-3">
                  <figcaption className="text-xs font-semibold mb-2">
                    Sales per day ({currency})
                  </figcaption>
                  <BarChartSvg data={chartDay} currency={currency} />
                </figure>
                <figure className="oh-panel rounded-xl p-3">
                  <figcaption className="text-xs font-semibold mb-2">
                    Sales by hour of day ({currency})
                  </figcaption>
                  <BarChartSvg data={chartHour} currency={currency} />
                </figure>
                <figure className="oh-panel rounded-xl p-3">
                  <figcaption className="text-xs font-semibold mb-2">
                    Average sales by weekday ({currency})
                  </figcaption>
                  <BarChartSvg data={chartDow} currency={currency} />
                </figure>
              </div>
            </div>

            {/* Products & ABC */}
            <div>
              <h2 className="font-display text-base font-semibold">
                Products and ABC groups
              </h2>
              <p className="text-xs text-[var(--muted)] mb-2">
                A = first 80% of total, B = next 15%, C = last 5%.
              </p>
              <div className="oh-panel rounded-xl overflow-hidden">
                <div className="overflow-auto max-h-[420px]">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                      <tr>
                        <SortTh label="ABC" colKey="abc" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} />
                        <SortTh label="Product" colKey="name" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} />
                        <SortTh label="Units" colKey="units" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label={`Sales (${currency})`} colKey="sales" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label={`Cost (${currency})`} colKey="cost" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label={`Profit (${currency})`} colKey="profit" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Margin %" colKey="margin" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Share %" colKey="share" sort={prodSort} onSort={(k, d) => setProdSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                      </tr>
                    </thead>
                    <tbody>
                      {sortedProductSummaries.map((p) => (
                        <tr key={p.key} className="border-b border-[var(--line)]">
                          <td className="py-1.5 px-3 font-bold">
                            <span
                              className={
                                p.abc === 'A'
                                  ? 'text-[var(--ok)]'
                                  : p.abc === 'B'
                                    ? 'text-[var(--warn)]'
                                    : 'text-[var(--muted)]'
                              }
                            >
                              {p.abc}
                            </span>
                          </td>
                          <td className="py-1.5 px-3 font-medium">{p.displayName}</td>
                          <td className="py-1.5 px-3 text-right">{p.units}</td>
                          <td className="py-1.5 px-3 text-right">{fmtMoney(p.sales)}</td>
                          <td className="py-1.5 px-3 text-right">{fmtMoney(p.cost)}</td>
                          <td className="py-1.5 px-3 text-right font-semibold">
                            {fmtMoney(p.profit)}
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            {p.marginPct.toFixed(1)}%
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            {p.sharePct.toFixed(1)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Stock Movement */}
            <div>
              <h2 className="font-display text-base font-semibold">
                Stock movement
              </h2>
              <p className="text-xs text-[var(--muted)] mb-2">
                Expected left = opening stock + bought − sold. Type opening or counted stock to save automatically.
              </p>
              <div className="oh-panel rounded-xl overflow-hidden">
                <div className="overflow-auto max-h-[380px]">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                      <tr>
                        <SortTh label="Item" colKey="item" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} />
                        <SortTh label="Opening" colKey="opening" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Bought" colKey="bought" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Sold" colKey="sold" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Expected left" colKey="expected" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Counted" colKey="counted" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Difference" colKey="diff" sort={stockSort} onSort={(k, d) => setStockSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                      </tr>
                    </thead>
                    <tbody>
                      {sortedStockRows.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-5 text-center text-[var(--muted)]">
                            Load purchases or match machine names to see stock movement.
                          </td>
                        </tr>
                      ) : (
                        sortedStockRows.map((s) => (
                          <tr key={s.item} className="border-b border-[var(--line)]">
                            <td className="py-1.5 px-3 font-medium">{s.item}</td>
                            <td className="py-1 px-2 text-right">
                              <input
                                type="number"
                                readOnly={!canEdit}
                                value={s.opening || ''}
                                placeholder="0"
                                onChange={(e) => {
                                  if (!canEdit) return;
                                  const v = parseFloat(e.target.value);
                                  const next = {
                                    ...stockEdits,
                                    [s.item]: {
                                      ...stockEdits[s.item],
                                      opening: Number.isFinite(v) ? v : 0,
                                    },
                                  };
                                  setStockEdits(next);
                                  saveVendingStockEdits(next);
                                }}
                                className="w-16 px-1.5 py-1 rounded oh-field text-xs text-right"
                              />
                            </td>
                            <td className="py-1.5 px-3 text-right">{s.bought}</td>
                            <td className="py-1.5 px-3 text-right">{s.sold}</td>
                            <td className="py-1.5 px-3 text-right font-semibold">
                              <div>{s.expected}</div>
                              {s.oldStockUsed > 0 && (
                                <div className="text-[10px] font-normal text-[var(--warn)]">
                                  +{s.oldStockUsed} old stock
                                </div>
                              )}
                            </td>
                            <td className="py-1 px-2 text-right">
                              <input
                                type="number"
                                readOnly={!canEdit}
                                value={s.counted === '' ? '' : s.counted}
                                placeholder="–"
                                onChange={(e) => {
                                  if (!canEdit) return;
                                  const v = parseFloat(e.target.value);
                                  const next = {
                                    ...stockEdits,
                                    [s.item]: {
                                      ...stockEdits[s.item],
                                      counted:
                                        e.target.value === '' || !Number.isFinite(v)
                                          ? undefined
                                          : v,
                                    },
                                  };
                                  setStockEdits(next);
                                  saveVendingStockEdits(next);
                                }}
                                className="w-16 px-1.5 py-1 rounded oh-field text-xs text-right"
                              />
                            </td>
                            <td
                              className={`py-1.5 px-3 text-right font-semibold ${
                                typeof s.diff === 'number' && s.diff < 0
                                  ? 'text-[var(--bad)]'
                                  : ''
                              }`}
                            >
                              {s.diff === '' ? '–' : s.diff}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Name Matching */}
            <details ref={mapRef} className="oh-panel rounded-xl px-4 py-3">
              <summary className="cursor-pointer text-sm font-semibold">
                Match POS items to Catalog &amp; Purchases{' '}
                <span className="font-normal text-xs text-[var(--muted)]">
                  · {machineProducts.length} POS items · {unconfirmedCount} unconfirmed
                </span>
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-xs text-[var(--muted)]">
                  Barcodes &amp; POS aliases match automatically. Link any remaining POS item to a Master Product or supplier item, or click <b>Old stock</b> for carried-over inventory.
                </p>
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...mappings };
                        const learned: Array<{ catalogProductId: number; vendingAliases: string[] }> = [];
                        resolvedMaps.forEach((v, k) => {
                          if (v.status === 'Suggested' && v.target) {
                            next[k] = v.target;
                            if (v.catId) {
                              learned.push({ catalogProductId: v.catId, vendingAliases: [k] });
                            }
                          }
                        });
                        setMappings(next);
                        if (canManageProducts && learned.length > 0) {
                          void onLearnCatalogAliases?.(learned);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                    >
                      Confirm all suggestions
                    </button>
                    <button
                      type="button"
                      onClick={handleAiMatch}
                      className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      Ask AI to match the rest
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...mappings };
                        resolvedMaps.forEach((v, k) => {
                          if (v.status === 'Unmatched') next[k] = OLD_STOCK_MAPPING;
                        });
                        setMappings(next);
                      }}
                      className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      Mark unmatched as old stock
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMappings({});
                      }}
                      className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                    >
                      Forget all matches
                    </button>
                  </div>
                )}
                {aiMsg && <p className="text-xs text-[var(--muted)]">{aiMsg}</p>}
                <datalist id="v-purchase-dl">
                  {purchaseNames.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
                <div className="max-h-80 overflow-auto border border-[var(--line)] rounded-lg">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                      <tr>
                        <SortTh label="POS Item / Barcode" colKey="clean" sort={mapSort} onSort={(k, d) => setMapSort((c) => toggleSortState(c, k, d))} />
                        <SortTh label="Net Units" colKey="units" sort={mapSort} onSort={(k, d) => setMapSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label="Catalog / Purchase Item" colKey="target" sort={mapSort} onSort={(k, d) => setMapSort((c) => toggleSortState(c, k, d))} />
                        <SortTh label="Status" colKey="status" sort={mapSort} onSort={(k, d) => setMapSort((c) => toggleSortState(c, k, d))} />
                      </tr>
                    </thead>
                    <tbody>
                      {sortedMachineProducts.map((mp) => {
                        const res = resolvedMaps.get(mp.clean)!;
                        const isRawConfirmed =
                          res.status !== 'Old stock' &&
                          res.catId == null &&
                          Boolean(mappings[mp.clean]?.trim());
                        const rawInputValue =
                          mappings[mp.clean] === OLD_STOCK_MAPPING || res.catId != null
                            ? ''
                            : mappings[mp.clean] ?? res.target;
                        return (
                          <tr key={mp.clean} className="border-b border-[var(--line)]">
                            <td className="py-1.5 px-3 font-medium">
                              <div>{mp.clean}</div>
                              {(mp.barcode || mp.skuCode) && (
                                <div className="text-[10px] font-mono-num text-[var(--muted)]">
                                  {mp.barcode ? `BC: ${mp.barcode}` : ''}
                                  {mp.barcode && mp.skuCode ? ' · ' : ''}
                                  {mp.skuCode ? `SKU: ${mp.skuCode}` : ''}
                                </div>
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-right">{mp.units}</td>
                            <td className="py-1 px-2">
                              <div className="space-y-1 min-w-[260px]">
                                <div className="flex items-center gap-1.5">
                                  <div className="flex-1 min-w-0">
                                    <CatalogProductPicker
                                      products={products}
                                      selectedId={res.catId}
                                      queryHint={mp.barcode || mp.clean}
                                      placeholder={
                                        res.status === 'Old stock'
                                          ? 'Old stock (not in catalog/receipt)'
                                          : isRawConfirmed
                                            ? `Receipt match: ${mappings[mp.clean]}`
                                            : 'Pick catalog product…'
                                      }
                                      compact
                                      disabled={!canEdit}
                                      onSelect={(p) => {
                                        if (!canEdit) return;
                                        const next = { ...mappings };
                                        if (p) {
                                          next[mp.clean] = `${CAT_MAP_PREFIX}${p.id}`;
                                          if (canManageProducts) {
                                            void onLearnCatalogAliases?.([
                                              { catalogProductId: p.id, vendingAliases: [mp.clean] },
                                            ]);
                                          }
                                        } else {
                                          delete next[mp.clean];
                                        }
                                        setMappings(next);
                                      }}
                                    />
                                  </div>
                                  {canEdit && res.status !== 'Old stock' && (
                                    <button
                                      type="button"
                                      title="Mark as previous-month / old stock (not in receipt)"
                                      onClick={() => {
                                        setMappings({
                                          ...mappings,
                                          [mp.clean]: OLD_STOCK_MAPPING,
                                        });
                                      }}
                                      className="px-2 py-1 rounded oh-btn-alt text-[11px] whitespace-nowrap cursor-pointer"
                                    >
                                      Old stock
                                    </button>
                                  )}
                                </div>
                                {res.catId == null && res.status !== 'Old stock' && (
                                  <input
                                    list="v-purchase-dl"
                                    readOnly={!canEdit}
                                    value={rawInputValue}
                                    placeholder="Or type/pick raw receipt item name…"
                                    onChange={(e) => {
                                      if (!canEdit) return;
                                      const next = {
                                        ...mappings,
                                        [mp.clean]: e.target.value,
                                      };
                                      setMappings(next);
                                    }}
                                    className="w-full px-2 py-1 rounded oh-field text-[11px] text-[var(--muted)]"
                                  />
                                )}
                              </div>
                            </td>
                            <td className="py-1.5 px-3">
                              <div className="flex items-center justify-between gap-2 whitespace-nowrap">
                                <span
                                  className={
                                    res.status === 'Confirmed'
                                      ? 'text-[var(--ok)] font-semibold'
                                      : res.status === 'Old stock'
                                        ? 'text-[var(--accent)] font-semibold'
                                        : res.status === 'Suggested'
                                          ? 'text-[var(--warn)] font-semibold'
                                          : 'text-[var(--muted)]'
                                  }
                                >
                                  {res.status}
                                  {res.matchVia === 'barcode' ? ' (Barcode)' : ''}
                                </span>
                                {canEdit &&
                                  (res.status === 'Suggested' ||
                                    res.status === 'Unmatched') && (
                                    <button
                                      type="button"
                                      title={
                                        res.status === 'Suggested' && res.target
                                          ? `Confirm link to "${res.displayLabel || res.target}"`
                                          : 'Confirm as old stock (not in current receipts)'
                                      }
                                      onClick={() => {
                                        const nextVal =
                                          res.status === 'Suggested' && res.target
                                            ? res.target
                                            : OLD_STOCK_MAPPING;
                                        setMappings({
                                          ...mappings,
                                          [mp.clean]: nextVal,
                                        });
                                        if (
                                          canManageProducts &&
                                          res.status === 'Suggested' &&
                                          res.catId
                                        ) {
                                          void onLearnCatalogAliases?.([
                                            { catalogProductId: res.catId, vendingAliases: [mp.clean] },
                                          ]);
                                        }
                                      }}
                                      className="px-2 py-0.5 rounded oh-btn-primary text-[11px] font-medium cursor-pointer"
                                    >
                                      Confirm
                                    </button>
                                  )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>

            {/* Sales Rows Verification & Amendment */}
            <details className="oh-panel rounded-xl px-4 py-3">
              <summary className="cursor-pointer text-sm font-semibold">
                Loaded POS sales rows — verify &amp; amend ({filteredSaleEntries.length}
                {filteredSaleEntries.length !== scopedSales.length
                  ? ` of ${scopedSales.length}`
                  : ''}
                )
                <span className="font-normal text-xs text-[var(--muted)] ml-2">
                  Saved in Cloud · supports negative returns, discounts, voids &amp; counter edits
                </span>
              </summary>
              <div className="mt-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={salesSearch}
                    onChange={(e) => setSalesSearch(e.target.value)}
                    placeholder="Filter by product, barcode, counter, payment, status, date…"
                    className="flex-1 min-w-[210px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  />
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setEditingSalesRows((v) => !v)}
                      className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                        editingSalesRows ? 'oh-btn-primary' : 'oh-btn-alt'
                      }`}
                    >
                      {editingSalesRows ? 'Done editing' : 'Edit rows'}
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={addSaleRow}
                      className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      + Add sale row
                    </button>
                  )}
                  {filteredSaleEntries.length > 200 && (
                    <button
                      type="button"
                      onClick={() => setShowAllSalesRows((v) => !v)}
                      className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      {showAllSalesRows
                        ? 'Show first 200'
                        : `Show all ${filteredSaleEntries.length}`}
                    </button>
                  )}
                  {onOpenPosSalesTab && (
                    <button
                      type="button"
                      onClick={onOpenPosSalesTab}
                      className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                    >
                      Open Full CRUD &amp; Paginated Ledger →
                    </button>
                  )}
                </div>

                <div className="max-h-[420px] overflow-auto border border-[var(--line)] rounded-lg">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="sticky top-0 z-10 bg-[var(--accent2)] text-white text-left">
                      <tr>
                        <SortTh label="Date" colKey="date" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                        <SortTh label="Counter" colKey="machine" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                        <SortTh label="Product" colKey="product" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                        <SortTh label="Qty" colKey="qty" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                        <SortTh label="Unit Price" colKey="price" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                        <SortTh label={`Net Sales (${currency})`} colKey="sales" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                        <SortTh label="POS Cost" colKey="cost" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                        <SortTh label="Payment" colKey="payment" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                        <SortTh label="Status" colKey="status" sort={saleRowSort} onSort={(k, d) => setSaleRowSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                        {editingSalesRows && canEdit && <th className="py-2 px-2" />}
                      </tr>
                    </thead>
                    <tbody>
                      {(showAllSalesRows
                        ? sortedSaleEntries
                        : sortedSaleEntries.slice(0, 200)
                      ).map(({ row, idx }) => (
                        <tr
                          key={idx}
                          className={`border-b border-[var(--line)] ${
                            isFailedSale(row) && !row.refunded ? 'bg-[var(--badbg)]' : ''
                          }`}
                        >
                          <td className="py-1.5 px-2.5 font-mono-num whitespace-nowrap">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="date"
                                value={row.dateIso}
                                onChange={(e) =>
                                  updateSaleRow(idx, { dateIso: e.target.value })
                                }
                                className="px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              row.dateIso
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="text"
                                value={row.machine}
                                onChange={(e) =>
                                  updateSaleRow(idx, { machine: e.target.value })
                                }
                                className="w-28 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              row.machine
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 font-medium">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="text"
                                value={row.productClean}
                                onChange={(e) =>
                                  updateSaleRow(idx, {
                                    productClean: e.target.value,
                                    productRaw: e.target.value,
                                  })
                                }
                                className="w-44 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              row.productClean
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="number"
                                step="1"
                                value={row.qty}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateSaleRow(idx, {
                                    qty: Number.isFinite(v) ? v : 0,
                                  });
                                }}
                                className="w-16 px-1.5 py-0.5 rounded oh-field text-xs text-right"
                              />
                            ) : (
                              row.qty
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="number"
                                step="0.01"
                                value={row.price}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateSaleRow(idx, {
                                    price: Number.isFinite(v) ? round2(v) : 0,
                                  });
                                }}
                                className="w-20 px-1.5 py-0.5 rounded oh-field text-xs text-right"
                              />
                            ) : (
                              fmtMoney(row.price)
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-semibold">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="number"
                                step="0.01"
                                value={row.sales}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateSaleRow(idx, {
                                    sales: Number.isFinite(v) ? round2(v) : 0,
                                  });
                                }}
                                className="w-20 px-1.5 py-0.5 rounded oh-field text-xs text-right font-semibold"
                              />
                            ) : (
                              fmtMoney(row.sales)
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="number"
                                step="0.01"
                                value={row.machineCost}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateSaleRow(idx, {
                                    machineCost: Number.isFinite(v) ? round2(v) : 0,
                                  });
                                }}
                                className="w-20 px-1.5 py-0.5 rounded oh-field text-xs text-right"
                              />
                            ) : (
                              fmtMoney(row.machineCost)
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="text"
                                value={row.payment}
                                onChange={(e) =>
                                  updateSaleRow(idx, { payment: e.target.value })
                                }
                                className="w-24 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              row.payment
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {editingSalesRows && canEdit ? (
                              <input
                                type="text"
                                value={row.status}
                                onChange={(e) =>
                                  updateSaleRow(idx, { status: e.target.value })
                                }
                                className="w-24 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              row.status
                            )}
                          </td>
                          {editingSalesRows && canEdit && (
                            <td className="py-1.5 px-2 text-right">
                              <button
                                type="button"
                                disabled={!canDelete}
                                onClick={() => deleteSaleRow(idx)}
                                className="px-1.5 py-0.5 rounded oh-btn-danger text-[11px] cursor-pointer"
                                title="Delete sale row"
                              >
                                ×
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>

            {/* Payments & Failed */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div>
                <h2 className="font-display text-base font-semibold mb-2">
                  Payments
                </h2>
                <div className="oh-panel rounded-xl overflow-hidden">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead className="bg-[var(--accent2)] text-white text-left">
                      <tr>
                        <SortTh label="Method" colKey="method" sort={paySort} onSort={(k, d) => setPaySort((c) => toggleSortState(c, k, d))} />
                        <SortTh label="Transactions" colKey="count" sort={paySort} onSort={(k, d) => setPaySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                        <SortTh label={`Total (${currency})`} colKey="total" sort={paySort} onSort={(k, d) => setPaySort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                      </tr>
                    </thead>
                    <tbody>
                      {sortedPayments.map((p) => (
                        <tr key={p.method} className="border-b border-[var(--line)]">
                          <td className="py-1.5 px-3 font-medium">{p.method}</td>
                          <td className="py-1.5 px-3 text-right">{p.count}</td>
                          <td className="py-1.5 px-3 text-right font-semibold">
                            {fmtMoney(p.total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h2 className="font-display text-base font-semibold mb-2">
                  Voids &amp; Returns ({failedSales.length + returnSales.length})
                </h2>
                <div className="oh-panel rounded-xl overflow-hidden">
                  <div className="overflow-auto max-h-[280px]">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                        <tr>
                          <SortTh label="Date" colKey="date" sort={failSort} onSort={(k, d) => setFailSort((c) => toggleSortState(c, k, d))} />
                          <SortTh label="Product" colKey="product" sort={failSort} onSort={(k, d) => setFailSort((c) => toggleSortState(c, k, d))} />
                          <SortTh label="Amount" colKey="sales" sort={failSort} onSort={(k, d) => setFailSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                          <SortTh label="Status" colKey="status" sort={failSort} onSort={(k, d) => setFailSort((c) => toggleSortState(c, k, d))} />
                        </tr>
                      </thead>
                      <tbody>
                        {sortedFailedSales.length === 0 && returnSales.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-5 text-center text-[var(--muted)]">
                              No voided transactions or customer returns.
                            </td>
                          </tr>
                        ) : (
                          [...sortedFailedSales, ...returnSales].map((f, i) => (
                            <tr
                              key={i}
                              className={`border-b border-[var(--line)] ${
                                isFailedSale(f) ? 'bg-[var(--badbg)]' : 'bg-[var(--warnbg)]'
                              }`}
                            >
                              <td className="py-1.5 px-3 font-mono-num">{f.dateIso}</td>
                              <td className="py-1.5 px-3">{f.productRaw}</td>
                              <td className="py-1.5 px-3 text-right">
                                {fmtMoney(f.sales)}
                              </td>
                              <td className="py-1.5 px-3">
                                {isReturnSale(f) ? `${f.status} (Return)` : f.status}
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

      {/* Interactive POS Column Mapping & Saved Template Modal */}
      {posWizardQueue.length > 0 && wizMap && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="POS column mapping and template importer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="oh-panel rounded-2xl w-[min(96vw,1040px)] max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
          >
            {(() => {
              const cur = posWizardQueue[0];
              const existingBatch = posImportBatches.find((b) => b.fileHash === cur.fileHash);
              const colOpts = (
                <>
                  <option value="">— Not in file —</option>
                  {cur.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </>
              );
              const fieldDefs: Array<{
                key: Exclude<keyof PosColumnMap, 'priceIsLineTotal'>;
                label: string;
              }> = [
                { key: 'dateCol', label: 'Date / Time' },
                { key: 'counterCol', label: 'Counter / Outlet' },
                { key: 'barcodeCol', label: 'Barcode (EAN/UPC)' },
                { key: 'skuCodeCol', label: 'SKU / Item Code' },
                { key: 'itemNameCol', label: 'Item / Product Name *' },
                { key: 'posCategoryCol', label: 'POS Category' },
                { key: 'qtyCol', label: 'Qty Sold' },
                { key: 'unitPriceCol', label: 'Unit Selling Price' },
                { key: 'discountCol', label: 'Discount' },
                { key: 'grossAmountCol', label: 'Gross Amount' },
                { key: 'netSalesCol', label: 'Net Sales Total' },
                { key: 'paymentCol', label: 'Payment Method' },
                { key: 'statusCol', label: 'Void / Return Status' },
              ];
              return (
                <>
                  <div className="px-5 py-4 border-b border-[var(--line)] flex items-start justify-between gap-3 shrink-0">
                    <div>
                      <h2 className="font-display text-base font-semibold flex items-center gap-2">
                        <FileSpreadsheet className="w-4 h-4 text-[var(--accent)]" />
                        <span>
                          Map POS Columns — {cur.fileName}
                          {posWizardQueue.length > 1 ? ` (1 of ${posWizardQueue.length} files)` : ''}
                        </span>
                      </h2>
                      <p className="text-xs text-[var(--muted)] mt-0.5">
                        {cur.matrix.length - cur.headerRowIndex - 1} data row(s) detected · Suggested mode:{' '}
                        <b>{cur.suggestedFormat === 'aggregated' ? 'Aggregated Summary' : 'Transaction Log'}</b>.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => advanceWizardQueue()}
                      aria-label="Skip or close POS mapper"
                      className="text-[var(--muted)] hover:text-[var(--ink)] p-1 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1 min-h-0">
                    {existingBatch && (
                      <div className="rounded-xl border border-[var(--warn)] bg-[var(--warnbg)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[var(--ink)]">
                          <strong>Duplicate file warning:</strong> Exact file hash matches previously imported{' '}
                          <b>{existingBatch.fileName}</b> ({existingBatch.importedAt.slice(0, 10)}, {existingBatch.rowCount} rows). Keep row-hash deduplication checked or click Skip File.
                        </span>
                        <button
                          type="button"
                          onClick={() => advanceWizardQueue()}
                          className="px-3 py-1 rounded-lg oh-btn-alt font-semibold cursor-pointer"
                        >
                          Skip File
                        </button>
                      </div>
                    )}

                    {/* Saved Templates Bar */}
                    <div className="rounded-xl border border-[var(--line)] bg-[var(--field)]/40 p-3 flex flex-wrap items-end gap-3">
                      <div className="min-w-[200px]">
                        <label className="block font-semibold mb-1">Load Saved POS Template</label>
                        <div className="flex items-center gap-1.5">
                          <select
                            value={wizSelectedTemplateId}
                            onChange={(e) => {
                              const id = e.target.value;
                              setWizSelectedTemplateId(id);
                              const found = posTemplates.find((t) => t.id === id);
                              if (found) {
                                setWizMap({ ...found.columnMap });
                                setWizFormat(found.format);
                                setWizCounter(found.defaultCounter || 'Counter 1');
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-lg oh-field text-xs flex-1"
                          >
                            <option value="">Auto-detected mapping</option>
                            {posTemplates.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                          {wizSelectedTemplateId && onSavePosTemplates && (
                            <button
                              type="button"
                              disabled={wizSavingTemplate}
                              onClick={() => void handleDeleteWizTemplate(wizSelectedTemplateId)}
                              title="Delete selected template"
                              className="p-1.5 rounded-lg oh-btn-danger cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">Export Format</label>
                        <select
                          value={wizFormat}
                          onChange={(e) => setWizFormat(e.target.value as PosFormatType)}
                          className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
                        >
                          <option value="auto">Auto-detect</option>
                          <option value="aggregated">Aggregated SKU Summary</option>
                          <option value="transaction">Itemised Transaction Log</option>
                        </select>
                      </div>

                      <div>
                        <label className="block font-semibold mb-1">Default Counter</label>
                        <input
                          value={wizCounter}
                          onChange={(e) => setWizCounter(e.target.value)}
                          placeholder="Counter 1"
                          className="w-32 px-2.5 py-1.5 rounded-lg oh-field text-xs"
                        />
                      </div>

                      {onSavePosTemplates && (
                        <div className="flex items-end gap-1.5 ml-auto">
                          <div>
                            <label className="block font-semibold mb-1">Save As Template</label>
                            <input
                              value={wizTemplateName}
                              onChange={(e) => setWizTemplateName(e.target.value)}
                              placeholder="e.g. StoreHub Daily Export"
                              className="w-44 px-2.5 py-1.5 rounded-lg oh-field text-xs"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={!wizTemplateName.trim() || wizSavingTemplate}
                            onClick={() => void handleSaveWizTemplate()}
                            className="px-3 py-1.5 rounded-lg oh-btn-alt font-medium cursor-pointer disabled:opacity-50"
                          >
                            {wizSavingTemplate ? 'Saving…' : 'Save Preset'}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* 13 Column Select Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                      {fieldDefs.map((fd) => (
                        <div key={fd.key}>
                          <label className="block text-[11px] font-semibold text-[var(--muted)] mb-1">
                            {fd.label}
                          </label>
                          <select
                            value={wizMap[fd.key] || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setWizMap((prev) =>
                                prev ? { ...prev, [fd.key]: val } : prev,
                              );
                            }}
                            className="w-full px-2 py-1.5 rounded-lg oh-field text-xs"
                          >
                            {colOpts}
                          </select>
                        </div>
                      ))}
                    </div>

                    {/* Price Column Interpretation Switch (Line Total vs Per-Unit) */}
                    <div className="rounded-xl border border-[var(--line)] bg-[var(--field)]/45 p-3 space-y-2">
                      <div className="font-semibold text-xs">
                        How does this POS file store &ldquo;Price&rdquo;?
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setWizMap((prev) => {
                              if (!prev) return prev;
                              const nextNet =
                                prev.netSalesCol || prev.unitPriceCol || '';
                              const nextUnit =
                                prev.unitPriceCol === nextNet
                                  ? ''
                                  : prev.unitPriceCol && !prev.netSalesCol
                                    ? ''
                                    : prev.unitPriceCol;
                              return {
                                ...prev,
                                netSalesCol: nextNet,
                                unitPriceCol: nextUnit,
                                priceIsLineTotal: true,
                              };
                            });
                          }}
                          className={`px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            wizMap.priceIsLineTotal ||
                            (Boolean(wizMap.netSalesCol) && !wizMap.unitPriceCol)
                              ? 'border-[var(--accent)] bg-[var(--accent)]/15 font-semibold text-[var(--ink)]'
                              : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          Price = Total Sales (Qty × Unit Price, e.g. Qty 2 &amp; Price 3.00 → Unit 1.50, Total 3.00)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setWizMap((prev) => {
                              if (!prev) return prev;
                              const nextUnit =
                                prev.unitPriceCol || prev.netSalesCol || '';
                              const nextNet =
                                prev.netSalesCol === nextUnit && prev.priceIsLineTotal
                                  ? ''
                                  : prev.priceIsLineTotal && !prev.unitPriceCol
                                    ? ''
                                    : prev.netSalesCol;
                              return {
                                ...prev,
                                unitPriceCol: nextUnit,
                                netSalesCol: nextNet,
                                priceIsLineTotal: false,
                              };
                            });
                          }}
                          className={`px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            !wizMap.priceIsLineTotal &&
                            !(Boolean(wizMap.netSalesCol) && !wizMap.unitPriceCol)
                              ? 'border-[var(--accent)] bg-[var(--accent)]/15 font-semibold text-[var(--ink)]'
                              : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]'
                          }`}
                        >
                          Price = Per-Unit Price (1 item price × Qty, e.g. Qty 2 &amp; Price 1.50 → Total 3.00)
                        </button>
                      </div>
                    </div>

                    {!wizMap.netSalesCol && !wizMap.grossAmountCol && !wizMap.unitPriceCol && (
                      <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--field)]/60 px-4 py-2.5 text-xs">
                        <strong>Quantity-only POS export detected:</strong> No Unit Price, Gross Amount, or Net Sales column is mapped. Enable the Catalog Selling Price option below to auto-calculate line amounts, then verify daily totals against your separate Daily Sales Report file.
                      </div>
                    )}

                    {/* 5-row Sample Preview + Live Calculation Check */}
                    <div>
                      <div className="text-[11px] font-semibold text-[var(--muted)] mb-1.5">
                        Sample Rows &amp; Calculated Check ({Math.min(5, cur.sampleRows.length)} of{' '}
                        {cur.matrix.length - cur.headerRowIndex - 1})
                      </div>
                      <div className="border border-[var(--line)] rounded-xl overflow-x-auto">
                        <table className="w-full text-[11px] border-collapse tabular-nums">
                          <thead className="bg-[var(--accent2)] text-white text-left">
                            <tr>
                              {cur.headers.map((h) => (
                                <th key={h} className="py-1.5 px-2 whitespace-nowrap">
                                  {h}
                                </th>
                              ))}
                              <th className="py-1.5 px-2 whitespace-nowrap text-right bg-black/20">
                                → Qty
                              </th>
                              <th className="py-1.5 px-2 whitespace-nowrap text-right bg-black/20">
                                → Unit Price
                              </th>
                              <th className="py-1.5 px-2 whitespace-nowrap text-right bg-black/20">
                                → Total Sales
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {cur.sampleRows.slice(0, 5).map((sr, ri) => {
                              const calc = applyPosColumnMapping({
                                fileName: cur.fileName,
                                fileHash: cur.fileHash,
                                templateName: 'Preview',
                                headers: cur.headers,
                                headerRowIndex: 0,
                                matrix: [cur.headers, sr],
                                columnMap: wizMap,
                                format: wizFormat,
                                defaultCounter: wizCounter.trim() || 'Counter 1',
                                batchId: 'preview',
                                skipDuplicateRows: false,
                                products,
                                mappings,
                                fillMissingPriceFromCatalog: wizFillCatalogPrice,
                              }).rows[0];
                              return (
                                <tr key={ri} className="border-t border-[var(--line)]">
                                  {cur.headers.map((_, ci) => (
                                    <td key={ci} className="py-1 px-2 whitespace-nowrap">
                                      {sr[ci] ?? ''}
                                    </td>
                                  ))}
                                  <td className="py-1 px-2 text-right font-semibold bg-[var(--field)]/45 whitespace-nowrap">
                                    {calc ? calc.qty : '—'}
                                  </td>
                                  <td className="py-1 px-2 text-right bg-[var(--field)]/45 whitespace-nowrap">
                                    {calc ? fmtMoney(calc.price) : '—'}
                                  </td>
                                  <td className="py-1 px-2 text-right font-bold text-[var(--accent)] bg-[var(--field)]/45 whitespace-nowrap">
                                    {calc ? fmtMoney(calc.sales) : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {wizardFullCheck && (
                        <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--field)]/45 p-3 text-xs flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="font-semibold">
                              File Total Verification ({wizardFullCheck.batch.rowCount} row(s) to import
                              {wizardFullCheck.skippedDuplicateRows > 0
                                ? `, ${wizardFullCheck.skippedDuplicateRows} duplicate skipped`
                                : ''}
                              )
                            </div>
                            <div className="text-[var(--muted)] tabular-nums">
                              Imported Net Qty: <strong>{wizardFullCheck.batch.importedTotalQty ?? 0}</strong> ·{' '}
                              Imported Net Sales: <strong>{currency} {fmtMoney(wizardFullCheck.batch.importedNetSales ?? 0)}</strong>
                              {wizardFullCheck.batch.printedTotalSales != null && (
                                <>
                                  {' · '}Printed Footer Total:{' '}
                                  <strong>
                                    {currency} {fmtMoney(wizardFullCheck.batch.printedTotalSales)}
                                  </strong>
                                  {wizardFullCheck.batch.printedTotalQty != null &&
                                    ` (${wizardFullCheck.batch.printedTotalQty} qty)`}
                                </>
                              )}
                            </div>
                          </div>
                          {wizardFullCheck.batch.printedTotalSales != null ? (
                            (() => {
                              const d = wizardFullCheck.batch.printedTotalDiff ?? 0;
                              const ok = Math.abs(d) <= 0.1;
                              return (
                                <span
                                  className={`px-2.5 py-1 rounded-full font-semibold tabular-nums ${
                                    ok
                                      ? 'bg-[var(--okbg)] text-[var(--ok)]'
                                      : 'bg-[var(--badbg)] text-[var(--bad)]'
                                  }`}
                                >
                                  {ok
                                    ? 'Matches Printed Total ✓'
                                    : `Difference: ${d > 0 ? '+' : ''}${currency} ${fmtMoney(d)} ⚠️`}
                                </span>
                              );
                            })()
                          ) : (
                            <span className="text-[var(--muted)]">
                              No summary/footer total row detected in file
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="px-5 py-3.5 border-t border-[var(--line)] bg-[var(--field)]/40 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={wizSkipDuplicates}
                          onChange={(e) => setWizSkipDuplicates(e.target.checked)}
                        />
                        <span>Skip duplicate POS rows already in workspace</span>
                      </label>
                      <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={wizFillCatalogPrice}
                          onChange={(e) => setWizFillCatalogPrice(e.target.checked)}
                        />
                        <span>Auto-price missing amounts from Catalog Selling Price</span>
                      </label>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => advanceWizardQueue()}
                        className="px-3.5 py-1.5 rounded-lg oh-btn-alt cursor-pointer"
                      >
                        {posWizardQueue.length > 1 ? 'Skip File' : 'Cancel'}
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmPosImport}
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg oh-btn-primary font-semibold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Confirm &amp; Import POS Rows</span>
                      </button>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {dailyReportPreview && (
        <DailyReportImportModal
          preview={dailyReportPreview}
          currency={currency}
          saving={dailyReportBusy}
          onClose={() => setDailyReportPreview(null)}
          onImport={async (rows, replaceSame) => {
            if (!onSaveSettlements) return;
            setDailyReportBusy(true);
            try {
              const merged = mergeDailySettlements(dailySettlements, rows, replaceSame);
              await onSaveSettlements(
                merged,
                `Imported Daily Sales Report from ${dailyReportPreview.fileName} (${rows.length} day(s))`,
              );
              const netSum = round2(rows.reduce((a, r) => a + settlementEffectiveNet(r), 0));
              setDailyReportMsg({
                text: `Imported ${rows.length} daily summary row(s) (${currency} ${fmtMoney(netSum)}) from "${dailyReportPreview.fileName}".`,
                tone: 'ok',
              });
              setDailyReportPreview(null);
            } finally {
              setDailyReportBusy(false);
            }
          }}
        />
      )}

      {clearSalesModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-sales-modal-title"
          onClick={() => setClearSalesModalOpen(false)}
        >
          <div
            className="oh-panel rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl border border-[var(--bad)]/40"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[var(--bad)]">
                <div className="w-9 h-9 rounded-xl bg-[var(--bad)]/12 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="clear-sales-modal-title" className="font-display text-base font-semibold text-[var(--ink)]">
                    Clear saved POS sales?
                  </h3>
                  <p className="text-xs text-[var(--muted)]">
                    This removes active POS sales and import batch history from Cloud too.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setClearSalesModalOpen(false)}
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--field)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-3.5 text-xs space-y-1.5 text-[var(--muted)]">
              <p className="text-[var(--ink)] font-medium">
                To add next month&apos;s POS sales without losing previous months:
              </p>
              <ul className="list-disc pl-4 space-y-1">
                <li>
                  Upload new .xlsx or .csv POS exports directly and use the <strong>Month</strong> filter — no need to clear old months.
                </li>
                <li>
                  Or go to <strong>Retail Reports → Monthly Archive</strong> to snapshot this month into history and carry forward Closing Stock.
                </li>
              </ul>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              {activeMonthFilter !== '__ALL__' && scopedSales.length < sales.length && (
                <button
                  type="button"
                  onClick={() => {
                    const removed = sales.filter((r) => r.dateIso.startsWith(activeMonthFilter)).length;
                    setSales((prev) => prev.filter((r) => !r.dateIso.startsWith(activeMonthFilter)));
                    setSalesMonthFilter('__ALL__');
                    setClearSalesModalOpen(false);
                    setStatus({
                      text: `Cleared ${removed} POS sale row(s) from ${activeMonthFilter}.`,
                      tone: 'info',
                    });
                    onLogData('Cleared POS sales month', `${removed} rows cleared (${activeMonthFilter})`, 'WARNING');
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg oh-btn-danger text-sm cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>
                    Clear only {activeMonthFilter} ({sales.filter((r) => r.dateIso.startsWith(activeMonthFilter)).length} rows)
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const n = sales.length;
                  setVendingData((prev) => ({
                    ...prev,
                    sales: [],
                    posImportBatches: [],
                  }));
                  setSalesMonthFilter('__ALL__');
                  setClearSalesModalOpen(false);
                  setStatus({ text: `Cleared all ${n} loaded POS sale row(s) from workspace & Cloud.`, tone: 'info' });
                  onLogData('Cleared POS sales', `${n} sale rows cleared`, 'WARNING');
                }}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[var(--bad)] text-white text-sm font-medium hover:opacity-90 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>Clear all loaded POS sales ({sales.length} rows)</span>
              </button>
              <button
                type="button"
                onClick={() => setClearSalesModalOpen(false)}
                className="w-full px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
