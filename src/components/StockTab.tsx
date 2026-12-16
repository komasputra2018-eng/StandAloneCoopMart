import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  GitBranch,
  Layers,
  PackageCheck,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CatalogProduct,
  PurchaseLine,
  ReceiptItemBreakdown,
  ReceiptRecord,
  StockAdjustmentLogEntry,
  StockAdjustmentReason,
  VendingSaleRow,
  VendingStockEdit,
  VendingWorkspaceData,
  WorkspaceArchiveRecord,
} from '../types/app';
import { CatalogProductPicker } from './CatalogProductPicker';
import { ItemBreakdownModal } from './ItemBreakdownModal';
import { aiSample } from '../services/ai';
import { STOCK_ADJUSTMENT_REASONS } from '../services/retailTaxonomy';
import {
  IGNORE_SKU_VALUE,
  RAW_OVERRIDE_PREFIX,
  SKU_MAP_PREFIX,
  STOCK_AI_PROMPT,
  buildCarryForwardVendingState,
  buildManualSkuKey,
  catalogSkuKey,
  computeStockReconciliation,
  exportStockExcel,
  mergeStockEditsForAllScope,
  normalizeCatalogSizeLabel,
  parseCatalogIdFromRef,
  skuDisplayLabel,
  type StockSkuRow,
  type StockStatus,
} from '../services/stockLogic';
import { saveVendingMappings, saveVendingStockEdits } from '../services/vendingLogic';
import { fmtMoney } from '../services/storage';
import {
  SortTh,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface StockTabProps {
  receipts: ReceiptRecord[];
  setReceipts?: React.Dispatch<React.SetStateAction<ReceiptRecord[]>>;
  products?: CatalogProduct[];
  vendingData: VendingWorkspaceData;
  setVendingData: React.Dispatch<React.SetStateAction<VendingWorkspaceData>>;
  archives: WorkspaceArchiveRecord[];
  aiReady: boolean;
  currency: string;
  canEdit: boolean;
  canManageProducts?: boolean;
  canExport: boolean;
  onLearnCatalogAliases?: (
    updates: Array<{
      catalogProductId: number;
      supplierAliases?: string[];
      vendingAliases?: string[];
    }>,
  ) => Promise<void> | void;
  onGuardExport: () => boolean;
  onLogData: (action: string, detail: string, status?: 'SUCCESS' | 'WARNING') => void;
  onLogExport: (action: string, detail: string) => void;
}

type ScopeMode = 'active' | 'all';
type StatusFilter = 'all' | 'reorder' | StockStatus;
type SkuSortKey =
  | 'product'
  | 'size'
  | 'opening'
  | 'adjustment'
  | 'bought'
  | 'sold'
  | 'inStock'
  | 'status'
  | 'counted'
  | 'diff'
  | 'value';
type SortMode = 'name' | 'stock_asc' | 'stock_desc' | 'bought_desc' | 'sold_desc' | 'custom';

const STATUS_META: Record<
  StockStatus,
  { label: string; badgeClass: string; textClass: string }
> = {
  in_stock: {
    label: 'In Stock',
    badgeClass: 'bg-[var(--okbg)] text-[var(--ok)]',
    textClass: 'text-[var(--ok)]',
  },
  low: {
    label: 'Low Stock',
    badgeClass: 'bg-[var(--warnbg)] text-[var(--warn)]',
    textClass: 'text-[var(--warn)]',
  },
  sold_out: {
    label: 'Sold Out',
    badgeClass: 'bg-[var(--bad)]/15 text-[var(--bad)]',
    textClass: 'text-[var(--bad)]',
  },
  oversold: {
    label: 'Sold + Old Stock',
    badgeClass: 'bg-[var(--warnbg)] text-[var(--warn)]',
    textClass: 'text-[var(--muted)]',
  },
};

export const StockTab: React.FC<StockTabProps> = ({
  receipts,
  setReceipts,
  products = [],
  vendingData,
  setVendingData,
  archives,
  aiReady,
  currency,
  canEdit,
  canManageProducts = false,
  canExport,
  onLearnCatalogAliases,
  onGuardExport,
  onLogData,
  onLogExport,
}) => {
  const [scope, setScope] = useState<ScopeMode>('active');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [skuSort, setSkuSort] = useState<SortState<SkuSortKey> | null>({
    key: 'product',
    dir: 'asc',
  });
  const [plSort, setPlSort] = useState<
    SortState<'date' | 'supplier' | 'rawName' | 'qtyPack' | 'units' | 'amount'> | null
  >(null);
  const [slSort, setSlSort] = useState<
    SortState<'product' | 'match' | 'units' | 'sales'> | null
  >(null);
  const [matchSort, setMatchSort] = useState<
    SortState<'product' | 'units' | 'sales' | 'status' | 'target' | 'inStock'> | null
  >(null);
  const [lowThreshold, setLowThreshold] = useState(5);
  const [expandedSku, setExpandedSku] = useState<string | null>(null);
  const [editingSku, setEditingSku] = useState<{
    sku: StockSkuRow;
    catalogProductId: number | null;
    productName: string;
    sizeLabel: string;
  } | null>(null);
  const [adjustModal, setAdjustModal] = useState<{
    existingSkuKey: string | null;
    catalogProductId: number | null;
    productName: string;
    sizeLabel: string;
    opening: string;
    adjustment: string;
    prevAdjustment: number;
    adjustmentReason: StockAdjustmentReason;
    unitCost: string;
    adjustNote: string;
    logs: StockAdjustmentLogEntry[];
    isManualOnly: boolean;
  } | null>(null);
  const [breakdownTarget, setBreakdownTarget] = useState<{
    receiptId: number;
    itemIdx: number;
  } | null>(null);
  const [aiMsg, setAiMsg] = useState('');
  const [aiRunning, setAiRunning] = useState(false);
  const [selectedArchiveId, setSelectedArchiveId] = useState<string>('');
  const [carryMsg, setCarryMsg] = useState('');

  const sortDropdownValue: SortMode = useMemo(() => {
    if (!skuSort) return 'name';
    if (skuSort.key === 'product' && skuSort.dir === 'asc') return 'name';
    if (skuSort.key === 'inStock' && skuSort.dir === 'asc') return 'stock_asc';
    if (skuSort.key === 'inStock' && skuSort.dir === 'desc') return 'stock_desc';
    if (skuSort.key === 'bought' && skuSort.dir === 'desc') return 'bought_desc';
    if (skuSort.key === 'sold' && skuSort.dir === 'desc') return 'sold_desc';
    return 'custom';
  }, [skuSort]);

  const handleSortDropdown = (mode: SortMode) => {
    if (mode === 'name') setSkuSort({ key: 'product', dir: 'asc' });
    else if (mode === 'stock_asc') setSkuSort({ key: 'inStock', dir: 'asc' });
    else if (mode === 'stock_desc') setSkuSort({ key: 'inStock', dir: 'desc' });
    else if (mode === 'bought_desc') setSkuSort({ key: 'bought', dir: 'desc' });
    else if (mode === 'sold_desc') setSkuSort({ key: 'sold', dir: 'desc' });
  };

  const { mappings, stockEdits } = vendingData;

  const scopedInputs = useMemo(() => {
    if (scope === 'active' || archives.length === 0) {
      return {
        receipts: receipts as Array<Omit<ReceiptRecord, 'blobs' | 'full'>>,
        filePurchases: vendingData.filePurchases || [],
        sales: vendingData.sales || [],
      };
    }

    const allReceipts: Array<Omit<ReceiptRecord, 'blobs' | 'full'>> = [...receipts];
    const allFilePurchases: PurchaseLine[] = [...(vendingData.filePurchases || [])];
    const allSales: VendingSaleRow[] = [...(vendingData.sales || [])];

    archives.forEach((a) => {
      if (Array.isArray(a.receipts)) allReceipts.push(...a.receipts);
      if (Array.isArray(a.vending?.filePurchases)) {
        allFilePurchases.push(...a.vending.filePurchases);
      }
      if (Array.isArray(a.vending?.sales)) {
        allSales.push(...a.vending.sales);
      }
    });

    return {
      receipts: allReceipts,
      filePurchases: allFilePurchases,
      sales: allSales,
    };
  }, [scope, receipts, vendingData.filePurchases, vendingData.sales, archives]);

  const effectiveMappings = useMemo(() => {
    if (scope === 'active' || archives.length === 0) return mappings || {};
    const merged: Record<string, string> = {};
    archives
      .slice()
      .reverse()
      .forEach((a) => {
        Object.assign(merged, a.vending?.mappings || {});
      });
    Object.assign(merged, mappings || {});
    return merged;
  }, [scope, archives, mappings]);

  const effectiveStockEdits = useMemo(() => {
    if (scope === 'active' || archives.length === 0) return stockEdits || {};
    const orderedArchives = archives.slice().reverse();
    return mergeStockEditsForAllScope(
      orderedArchives.map((a) => a.vending?.stockEdits),
      stockEdits,
    );
  }, [scope, archives, stockEdits]);

  const targetArchive = useMemo(() => {
    if (!archives.length) return null;
    return archives.find((a) => String(a.id) === selectedArchiveId) || archives[0];
  }, [archives, selectedArchiveId]);

  const archiveCarryPreview = useMemo(() => {
    if (!targetArchive) return null;
    return buildCarryForwardVendingState({
      receipts: targetArchive.receipts || [],
      filePurchases: targetArchive.vending?.filePurchases || [],
      sales: targetArchive.vending?.sales || [],
      mappings: targetArchive.vending?.mappings || {},
      stockEdits: targetArchive.vending?.stockEdits || {},
      products,
    });
  }, [targetArchive, products]);

  const result = useMemo(
    () =>
      computeStockReconciliation({
        receipts: scopedInputs.receipts,
        filePurchases: scopedInputs.filePurchases,
        sales: scopedInputs.sales,
        mappings: effectiveMappings,
        stockEdits: effectiveStockEdits,
        lowThreshold,
        products,
      }),
    [scopedInputs, effectiveMappings, effectiveStockEdits, lowThreshold, products],
  );

  const filteredSkus = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = result.skus.filter((s) => {
      if (statusFilter === 'reorder') {
        if (s.suggestedReorderQty <= 0) return false;
      } else if (statusFilter !== 'all' && s.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      const hay = [
        s.productName,
        s.sizeLabel,
        s.skuCode,
        s.uom,
        s.brands.join(' '),
        s.codes.join(' '),
        s.suppliers.join(' '),
        ...s.purchaseLines.map((p) => `${p.rawName} ${p.desc}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    return sortByState(list, skuSort || { key: 'product', dir: 'asc' }, {
      product: (a, b) =>
        cmpText(a.productName, b.productName) || cmpText(a.sizeLabel, b.sizeLabel),
      size: (a, b) =>
        cmpText(a.sizeLabel, b.sizeLabel) || cmpText(a.productName, b.productName),
      opening: (a, b) => cmpNum(a.opening, b.opening),
      adjustment: (a, b) => cmpNum(a.adjustment, b.adjustment),
      bought: (a, b) => cmpNum(a.bought, b.bought),
      sold: (a, b) => cmpNum(a.sold, b.sold),
      inStock: (a, b) => cmpNum(a.inStock, b.inStock),
      status: (a, b) => cmpText(STATUS_META[a.status].label, STATUS_META[b.status].label),
      counted: (a, b) =>
        cmpNum(a.counted === '' ? null : a.counted, b.counted === '' ? null : b.counted),
      diff: (a, b) =>
        cmpNum(a.diff === '' ? null : a.diff, b.diff === '' ? null : b.diff),
      value: (a, b) => cmpNum(a.stockValue, b.stockValue),
    });
  }, [result.skus, search, statusFilter, skuSort]);

  const skuOptions = useMemo(
    () =>
      result.skus.map((s) => ({
        skuKey: s.skuKey,
        label: skuDisplayLabel(s.productName, s.sizeLabel),
        inStock: s.inStock,
      })),
    [result.skus],
  );

  const skuLabelMap = useMemo(
    () => new Map(skuOptions.map((o) => [o.skuKey, o.label])),
    [skuOptions],
  );

  const sortedSaleMatches = useMemo(
    () =>
      sortByState(result.saleMatches, matchSort, {
        product: (a, b) => cmpText(a.productClean, b.productClean),
        units: (a, b) => cmpNum(a.unitsSold, b.unitsSold),
        sales: (a, b) => cmpNum(a.salesAmount, b.salesAmount),
        status: (a, b) => cmpText(a.matchSource, b.matchSource),
        target: (a, b) =>
          cmpText(
            a.matchSource === 'ignored'
              ? 'Old stock'
              : skuLabelMap.get(a.matchedSkuKey) || '',
            b.matchSource === 'ignored'
              ? 'Old stock'
              : skuLabelMap.get(b.matchedSkuKey) || '',
          ),
        inStock: (a, b) => cmpNum(a.skuInStock, b.skuInStock),
      }),
    [result.saleMatches, matchSort, skuLabelMap],
  );

  const updateStockEdits = (updater: (prev: Record<string, VendingStockEdit>) => Record<string, VendingStockEdit>) => {
    setVendingData((prev) => {
      const nextEdits = updater(prev.stockEdits || {});
      saveVendingStockEdits(nextEdits);
      return { ...prev, stockEdits: nextEdits };
    });
  };

  const updateMappings = (updater: (prev: Record<string, string>) => Record<string, string>) => {
    setVendingData((prev) => {
      const nextMaps = updater(prev.mappings || {});
      saveVendingMappings(nextMaps);
      return { ...prev, mappings: nextMaps };
    });
  };

  const resolveCatalogIdForSkuKey = (skuKey: string): number | null => {
    const found = result.skus.find((s) => s.skuKey === skuKey);
    return found?.catalogProductId ?? parseCatalogIdFromRef(skuKey);
  };

  const handleSaveSkuEdit = () => {
    if (!canEdit || !editingSku) return;
    const selectedCatalog =
      editingSku.catalogProductId != null
        ? products.find((p) => p.id === editingSku.catalogProductId) || null
        : null;

    if (selectedCatalog) {
      const targetSkuKey = catalogSkuKey(selectedCatalog.id);
      const targetSize = normalizeCatalogSizeLabel(selectedCatalog.sizeLabel).sizeLabel;
      const oldSku = editingSku.sku;
      const rawKeySet = new Set(oldSku.rawNormKeys);

      // 1. Link matching active receipt items & breakdown variants to this Master Catalog product
      if (setReceipts) {
        const purchaseLocations = new Set<string>();
        oldSku.purchaseLines.forEach((pl) => {
          if (pl.receiptId != null && pl.receiptItemIdx != null) {
            purchaseLocations.add(
              `${pl.receiptId}:${pl.receiptItemIdx}:${pl.isBreakdown ? 'b' : 'i'}:${pl.explicitProduct || ''}`,
            );
          }
        });

        setReceipts((prev) =>
          prev.map((r) => {
            let rChanged = false;
            const nextItems = (r.items || []).map((it, idx) => {
              const directHit = purchaseLocations.has(`${r.id}:${idx}:i:`);
              let nextIt = it;
              if (directHit) {
                rChanged = true;
                nextIt = { ...nextIt, catalogProductId: selectedCatalog.id };
              }
              if (Array.isArray(nextIt.breakdown) && nextIt.breakdown.length > 0) {
                let bChanged = false;
                const nextBreakdown = nextIt.breakdown.map((b) => {
                  const bName = b.variant?.trim()
                    ? b.name.toLowerCase().includes(b.variant.trim().toLowerCase())
                      ? b.name.trim()
                      : `${b.name.trim()} - ${b.variant.trim()}`
                    : b.name.trim();
                  if (purchaseLocations.has(`${r.id}:${idx}:b:${bName}`)) {
                    bChanged = true;
                    return { ...b, catalogProductId: selectedCatalog.id };
                  }
                  return b;
                });
                if (bChanged) {
                  rChanged = true;
                  nextIt = { ...nextIt, breakdown: nextBreakdown };
                }
              }
              return nextIt;
            });
            return rChanged ? { ...r, items: nextItems } : r;
          }),
        );
      }

      // 2. Remove blocking __raw__ overrides & migrate legacy stock edits / mappings onto cat:<id>
      setVendingData((prev) => {
        const nextEdits: Record<string, VendingStockEdit> = { ...(prev.stockEdits || {}) };
        rawKeySet.forEach((rk) => {
          delete nextEdits[`${RAW_OVERRIDE_PREFIX}${rk}`];
        });

        const oldEdit = nextEdits[oldSku.skuKey];
        if (oldSku.skuKey !== targetSkuKey && oldEdit) {
          const curTarget = nextEdits[targetSkuKey] || {};
          nextEdits[targetSkuKey] = {
            ...oldEdit,
            ...curTarget,
            catalogProductId: selectedCatalog.id,
            productName: selectedCatalog.name,
            sizeLabel: targetSize,
            opening: (curTarget.opening || 0) + (oldEdit.opening || 0),
            adjustment: (curTarget.adjustment || 0) + (oldEdit.adjustment || 0),
          };
          delete nextEdits[oldSku.skuKey];
        } else if (nextEdits[targetSkuKey]) {
          nextEdits[targetSkuKey] = {
            ...nextEdits[targetSkuKey],
            catalogProductId: selectedCatalog.id,
            productName: selectedCatalog.name,
            sizeLabel: targetSize,
          };
        }

        const nextMaps: Record<string, string> = { ...(prev.mappings || {}) };
        Object.entries(nextMaps).forEach(([mk, mv]) => {
          if (mv === oldSku.skuKey) {
            nextMaps[mk] = targetSkuKey;
          }
        });

        saveVendingStockEdits(nextEdits);
        saveVendingMappings(nextMaps);
        return { ...prev, stockEdits: nextEdits, mappings: nextMaps };
      });

      // 3. Teach supplier aliases to Master Catalog so future / archived purchases auto-bind
      if (canManageProducts) {
        const supplierAliases = [
          ...new Set(
            oldSku.purchaseLines
              .map((pl) =>
                (pl.isBreakdown ? pl.explicitProduct || pl.rawName : pl.rawName).trim(),
              )
              .filter(Boolean),
          ),
        ];
        if (supplierAliases.length > 0) {
          void onLearnCatalogAliases?.([
            { catalogProductId: selectedCatalog.id, supplierAliases },
          ]);
        }
      }

      onLogData(
        'Stock SKU linked to catalog',
        `Linked "${oldSku.productName}" to "${selectedCatalog.name} (${targetSize})"`,
      );
      setEditingSku(null);
      return;
    }

    const cleanProd = editingSku.productName.trim();
    const cleanSize = editingSku.sizeLabel.trim() || 'Standard';
    if (!cleanProd) return;

    updateStockEdits((prev) => {
      const next = { ...prev };
      editingSku.sku.rawNormKeys.forEach((rk) => {
        next[`${RAW_OVERRIDE_PREFIX}${rk}`] = {
          productOverride: cleanProd,
          sizeOverride: cleanSize,
        };
      });
      return next;
    });
    onLogData(
      'Stock SKU updated',
      `Set ${editingSku.sku.rawNormKeys.length} item rule(s) to "${cleanProd} (${cleanSize})"`,
    );
    setEditingSku(null);
  };

  const openNewAdjustmentModal = () => {
    setAdjustModal({
      existingSkuKey: null,
      catalogProductId: null,
      productName: '',
      sizeLabel: '',
      opening: '0',
      adjustment: '0',
      prevAdjustment: 0,
      adjustmentReason: 'Stock Take Variance',
      unitCost: '',
      adjustNote: '',
      logs: [],
      isManualOnly: true,
    });
  };

  const openSkuAdjustmentModal = (sku: StockSkuRow) => {
    const curEdit = stockEdits[sku.skuKey];
    setAdjustModal({
      existingSkuKey: sku.skuKey,
      catalogProductId: sku.catalogProductId ?? curEdit?.catalogProductId ?? null,
      productName: sku.productName,
      sizeLabel: sku.sizeLabel,
      opening: String(sku.opening || 0),
      adjustment: String(sku.adjustment || 0),
      prevAdjustment: sku.adjustment || 0,
      adjustmentReason:
        sku.adjustmentReason || curEdit?.adjustmentReason || 'Stock Take Variance',
      unitCost:
        curEdit?.unitCost != null
          ? String(curEdit.unitCost)
          : sku.avgUnitCost != null
            ? String(sku.avgUnitCost)
            : '',
      adjustNote: sku.adjustNote || '',
      logs: sku.adjustmentLogs || curEdit?.adjustmentLogs || [],
      isManualOnly: sku.isManualOnly,
    });
  };

  const handleSaveAdjustment = () => {
    if (!canEdit || !adjustModal) return;
    const prod = adjustModal.productName.trim();
    if (!prod) return;

    const openingVal = parseFloat(adjustModal.opening);
    const adjustValRaw = parseFloat(adjustModal.adjustment);
    const adjustVal = Number.isFinite(adjustValRaw) ? adjustValRaw : 0;
    const costVal = parseFloat(adjustModal.unitCost);
    const delta = Math.round((adjustVal - adjustModal.prevAdjustment) * 100) / 100;

    const linkedCatalog =
      adjustModal.catalogProductId != null
        ? products.find((p) => p.id === adjustModal.catalogProductId) || null
        : null;

    const target =
      linkedCatalog && (!adjustModal.existingSkuKey || adjustModal.isManualOnly)
        ? {
            skuKey: catalogSkuKey(linkedCatalog.id),
            productName: linkedCatalog.name,
            sizeLabel: normalizeCatalogSizeLabel(linkedCatalog.sizeLabel).sizeLabel,
          }
        : adjustModal.existingSkuKey
          ? {
              skuKey: adjustModal.existingSkuKey,
              productName: prod,
              sizeLabel: adjustModal.sizeLabel.trim() || 'Standard',
            }
          : buildManualSkuKey(prod, adjustModal.sizeLabel);

    updateStockEdits((prev) => {
      const next = { ...prev };
      if (
        adjustModal.existingSkuKey &&
        adjustModal.isManualOnly &&
        adjustModal.existingSkuKey !== target.skuKey
      ) {
        delete next[adjustModal.existingSkuKey];
      }
      const existing = next[target.skuKey] || {};
      const existingLogs = Array.isArray(existing.adjustmentLogs)
        ? existing.adjustmentLogs
        : [];
      const shouldAppendLog =
        delta !== 0 ||
        (!adjustModal.existingSkuKey && adjustVal !== 0) ||
        Boolean(
          adjustModal.adjustNote.trim() &&
            adjustModal.adjustNote.trim() !== (existing.adjustNote || '').trim(),
        );
      const nextLogs: StockAdjustmentLogEntry[] = shouldAppendLog
        ? [
            {
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              ts: new Date().toISOString(),
              delta: delta !== 0 ? delta : adjustVal,
              reason: adjustModal.adjustmentReason,
              note: adjustModal.adjustNote.trim(),
            },
            ...existingLogs,
          ].slice(0, 50)
        : existingLogs;

      next[target.skuKey] = {
        ...existing,
        catalogProductId:
          adjustModal.catalogProductId ?? existing.catalogProductId ?? undefined,
        productName: target.productName,
        sizeLabel: target.sizeLabel,
        opening: Number.isFinite(openingVal) ? openingVal : 0,
        adjustment: adjustVal,
        adjustmentReason: adjustModal.adjustmentReason,
        adjustNote: adjustModal.adjustNote.trim() || undefined,
        adjustmentLogs: nextLogs,
        unitCost:
          adjustModal.unitCost.trim() !== '' && Number.isFinite(costVal) && costVal >= 0
            ? costVal
            : existing.unitCost,
      };
      return next;
    });

    onLogData(
      `Stock adjustment (${adjustModal.adjustmentReason})`,
      `${skuDisplayLabel(target.productName, target.sizeLabel)} · opening ${Number.isFinite(openingVal) ? openingVal : 0}, adjust ${adjustVal}${adjustModal.adjustNote.trim() ? ` · ${adjustModal.adjustNote.trim()}` : ''}`,
    );
    setAdjustModal(null);
  };

  const handleDeleteManualAdjustment = () => {
    if (!canEdit || !adjustModal?.existingSkuKey || !adjustModal.isManualOnly) return;
    const targetKey = adjustModal.existingSkuKey;
    updateStockEdits((prev) => {
      const next = { ...prev };
      delete next[targetKey];
      return next;
    });
    onLogData(
      'Manual stock entry removed',
      skuDisplayLabel(adjustModal.productName, adjustModal.sizeLabel),
      'WARNING',
    );
    setAdjustModal(null);
  };

  const handleConfirmAutoMatches = () => {
    if (!canEdit) return;
    const autoList = result.saleMatches.filter((m) => m.matchSource === 'auto' && m.matchedSkuKey);
    if (!autoList.length) return;
    const learned: Array<{ catalogProductId: number; vendingAliases: string[] }> = [];
    updateMappings((prev) => {
      const next = { ...prev };
      autoList.forEach((m) => {
        next[`${SKU_MAP_PREFIX}${m.productClean}`] = m.matchedSkuKey;
        const catId = resolveCatalogIdForSkuKey(m.matchedSkuKey);
        if (catId) learned.push({ catalogProductId: catId, vendingAliases: [m.productClean] });
      });
      return next;
    });
    if (canManageProducts && learned.length > 0) {
      void onLearnCatalogAliases?.(learned);
    }
    onLogData('Stock sales matches confirmed', `Confirmed ${autoList.length} auto-matched product(s)`);
  };

  const handleAiMatch = async () => {
    if (!canEdit || aiRunning) return;
    if (!aiReady) {
      setAiMsg('AI is not configured yet (check Admin & Settings > AI Setup).');
      return;
    }
    const unmatched = result.saleMatches
      .filter((m) => m.matchSource === 'unmatched')
      .map((m) => m.productClean);
    if (!unmatched.length || !skuOptions.length) {
      setAiMsg('No unmatched sales products left to match.');
      return;
    }
    setAiRunning(true);
    setAiMsg(`Asking AI to match ${unmatched.length} sold product(s) to stock SKUs…`);
    try {
      const res = await aiSample.json(
        STOCK_AI_PROMPT(
          unmatched,
          skuOptions.map((o) => ({ skuKey: o.skuKey, label: o.label })),
        ),
      );
      const validKeys = new Set(skuOptions.map((o) => o.skuKey));
      const matches = res?.matches || {};
      const learned: Array<{ catalogProductId: number; vendingAliases: string[] }> = [];
      let hits = 0;
      updateMappings((prev) => {
        const next = { ...prev };
        Object.entries(matches).forEach(([prod, skuKey]) => {
          if (typeof skuKey === 'string' && validKeys.has(skuKey)) {
            next[`${SKU_MAP_PREFIX}${prod}`] = skuKey;
            const catId = resolveCatalogIdForSkuKey(skuKey);
            if (catId) learned.push({ catalogProductId: catId, vendingAliases: [prod] });
            hits += 1;
          }
        });
        return next;
      });
      if (canManageProducts && learned.length > 0) {
        void onLearnCatalogAliases?.(learned);
      }
      setAiMsg(`AI matched ${hits} sold product(s) to stock SKUs.`);
      if (hits > 0) {
        onLogData('AI stock sales match', `Matched ${hits} sold product(s)`);
      }
    } catch {
      setAiMsg('AI matching failed. Try again or pick from the dropdown manually.');
    } finally {
      setAiRunning(false);
    }
  };

  const handleCarryForwardFromArchive = () => {
    if (!canEdit || !targetArchive || !archiveCarryPreview) return;
    const srcVend = archiveCarryPreview.vending;
    const nextEdits: Record<string, VendingStockEdit> = { ...(vendingData.stockEdits || {}) };
    const nextMappings: Record<string, string> = { ...(vendingData.mappings || {}) };
    let addedSkus = 0;
    let addedUnits = 0;
    let addedMappings = 0;

    for (const [k, v] of Object.entries(srcVend.stockEdits || {})) {
      if (k.startsWith(RAW_OVERRIDE_PREFIX)) {
        if (!nextEdits[k]) nextEdits[k] = v;
        continue;
      }
      const cur = nextEdits[k];
      const curHasBalance =
        cur &&
        ((typeof cur.opening === 'number' && cur.opening !== 0) ||
          (typeof cur.adjustment === 'number' && cur.adjustment !== 0));
      if (!curHasBalance) {
        nextEdits[k] = v;
        addedSkus += 1;
        addedUnits = Math.round((addedUnits + (v.opening || 0)) * 100) / 100;
      }
    }

    for (const [k, v] of Object.entries(srcVend.mappings || {})) {
      if (!nextMappings[k]) {
        nextMappings[k] = v;
        addedMappings += 1;
      }
    }

    if (addedSkus === 0 && addedMappings === 0) {
      setCarryMsg(
        `Active workspace already includes all in-stock items and mappings from "${targetArchive.label}".`,
      );
      return;
    }

    saveVendingStockEdits(nextEdits);
    saveVendingMappings(nextMappings);
    setVendingData((prev) => ({
      ...prev,
      stockEdits: nextEdits,
      mappings: nextMappings,
    }));

    const msg = `Carried forward ${addedSkus} SKU(s) (${addedUnits} units) as opening stock${
      addedMappings > 0 ? ` and ${addedMappings} product mapping(s)` : ''
    } from "${targetArchive.label}".`;
    setCarryMsg(msg);
    onLogData('Carried forward archive stock', msg);
  };

  const handleExport = async () => {
    if (!onGuardExport()) return;
    const fn = await exportStockExcel(result, currency, scope);
    onLogExport('Exported stock inventory (XLSX)', fn);
  };

  const autoMatchCount = result.saleMatches.filter((m) => m.matchSource === 'auto').length;
  const showEmptyArchiveRecovery = Boolean(
    canEdit &&
      scope === 'active' &&
      targetArchive &&
      archiveCarryPreview &&
      archiveCarryPreview.carriedSkuCount > 0 &&
      result.skus.length === 0 &&
      Object.keys(stockEdits || {}).length === 0,
  );

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1140px] mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-5 items-center">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">
              Shelf Stock Ledger &amp; Reorder Alerts
            </h1>
            <p className="text-sm text-white/90 mt-1 max-w-2xl">
              Sums all supplier purchases &amp; credit notes by SKU, deducts imported POS sales, logs shrinkage/wastage adjustments, and flags low-stock items for reorder.
            </p>
          </div>
          <dl className="grid grid-cols-2 md:grid-cols-1 gap-2 min-w-[200px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Unique Retail SKUs</dt>
              <dd className="text-sm font-semibold tabular-nums">{result.totals.uniqueSkus}</dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Total units in stock</dt>
              <dd className="text-sm font-semibold tabular-nums">{result.totals.totalInStockUnits}</dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1140px] mx-auto px-4 py-6 pb-16 space-y-5">
        {/* Global Controls Toolbar */}
        <div className="oh-panel rounded-xl p-3.5 flex flex-wrap items-center gap-3">
          {archives.length > 0 && (
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as ScopeMode)}
              aria-label="Stock data scope"
              className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
            >
              <option value="active">Active workspace only</option>
              <option value="all">Active + Archived batches ({archives.length})</option>
            </select>
          )}

          <label className="text-xs text-[var(--muted)] flex items-center gap-1.5">
            <span>Low stock ≤</span>
            <input
              type="number"
              min={0}
              max={999}
              value={lowThreshold}
              onChange={(e) => setLowThreshold(Math.max(0, Number(e.target.value) || 0))}
              className="w-14 px-2 py-1 rounded-lg oh-field text-xs text-right tabular-nums"
            />
          </label>

          {canEdit && (
            <button
              type="button"
              onClick={openNewAdjustmentModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Stock adjustment</span>
            </button>
          )}

          {canEdit && targetArchive && archiveCarryPreview && archiveCarryPreview.carriedSkuCount > 0 && (
            <div className="inline-flex items-center gap-1.5">
              {archives.length > 1 && (
                <select
                  value={String(targetArchive.id)}
                  onChange={(e) => {
                    setSelectedArchiveId(e.target.value);
                    setCarryMsg('');
                  }}
                  aria-label="Select archived batch to carry forward stock from"
                  className="px-2 py-1.5 rounded-lg oh-field text-xs max-w-[180px]"
                >
                  {archives.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={handleCarryForwardFromArchive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                title={`Carry forward ${archiveCarryPreview.carriedSkuCount} SKU(s) (${archiveCarryPreview.carriedTotalUnits} units) from ${targetArchive.label}`}
              >
                <RotateCcw className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>
                  Restore stock from archive ({archiveCarryPreview.carriedSkuCount})
                </span>
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={!canExport || result.skus.length === 0}
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50 ml-auto"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Excel (.xlsx)</span>
          </button>
        </div>

        {carryMsg && (
          <div className="rounded-xl border border-[var(--ok)] bg-[var(--okbg)] px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-[var(--ok)] font-medium">
            <span>{carryMsg}</span>
            <button
              type="button"
              onClick={() => setCarryMsg('')}
              aria-label="Dismiss notice"
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {showEmptyArchiveRecovery && targetArchive && archiveCarryPreview && (
          <div className="oh-panel rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/5 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 max-w-2xl">
              <div className="text-sm font-semibold text-[var(--ink)] flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-[var(--accent)]" />
                <span>Restore closing stock from archived batch “{targetArchive.label}”</span>
              </div>
              <p className="text-xs text-[var(--muted)]">
                Your active stock is currently empty after resetting, while{' '}
                <strong>{targetArchive.label}</strong> has{' '}
                <strong>
                  {archiveCarryPreview.carriedSkuCount} SKU(s) ({archiveCarryPreview.carriedTotalUnits} units)
                </strong>{' '}
                in closing stock plus your saved SKU mappings. Click below to carry those remaining units into this new month as Opening Stock.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {archives.length > 1 && (
                <select
                  value={String(targetArchive.id)}
                  onChange={(e) => {
                    setSelectedArchiveId(e.target.value);
                    setCarryMsg('');
                  }}
                  aria-label="Archive batch to restore"
                  className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
                >
                  {archives.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={handleCarryForwardFromArchive}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg oh-btn-primary text-xs cursor-pointer font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>
                  Carry forward {archiveCarryPreview.carriedSkuCount} SKU(s) as Opening Stock
                </span>
              </button>
            </div>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Unique Products (by Size)</div>
            <div className="text-xl font-bold tabular-nums mt-1">{result.totals.uniqueSkus}</div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              From {result.totals.purchaseLineCount} purchase line(s)
            </div>
          </div>

          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Total Stock Purchased</div>
            <div className="text-xl font-bold tabular-nums mt-1">
              {result.totals.totalPurchasedUnits} units
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              + {result.totals.totalOpeningUnits} opening
              {result.totals.totalAdjustmentUnits !== 0
                ? ` · ${result.totals.totalAdjustmentUnits > 0 ? '+' : ''}${result.totals.totalAdjustmentUnits} adj`
                : ''}
              {result.totals.totalWastageUnits > 0
                ? ` · −${result.totals.totalWastageUnits} wastage`
                : ''}
            </div>
          </div>

          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Reconciled POS Sales Deducted</div>
            <div className="text-xl font-bold tabular-nums mt-1 text-[var(--accent)]">
              {result.totals.totalSoldUnits} units
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              {result.totals.totalOldStockSold > 0
                ? `${result.totals.totalOldStockSold} from old stock`
                : 'Within receipt stock'}
              {result.totals.unmatchedSaleProducts > 0
                ? ` · ${result.totals.unmatchedSaleProducts} unmatched (${result.totals.unmatchedSoldUnits})`
                : ''}
            </div>
          </div>

          <div className="oh-panel rounded-xl p-4">
            <div className="text-xs text-[var(--muted)]">Shelf Stock &amp; Reorder</div>
            <div className="text-xl font-bold tabular-nums mt-1 text-[var(--ok)]">
              {result.totals.totalInStockUnits} units
            </div>
            <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
              Val {currency} {fmtMoney(result.totals.totalStockValue)}
              {result.totals.reorderAlertCount > 0
                ? ` · ${result.totals.reorderAlertCount} to reorder`
                : ` · ${result.totals.soldOutCount} sold out`}
              {result.totals.totalWastageCost > 0
                ? ` · Waste ${currency} ${fmtMoney(result.totals.totalWastageCost)}`
                : ''}
            </div>
          </div>
        </div>

        {/* Low Stock & Reorder Alerts Drawer */}
        {result.totals.reorderAlertCount > 0 && (
          <details className="oh-panel rounded-xl border border-[var(--warn)]/50 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold flex flex-wrap items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[var(--warn)] shrink-0" />
              <span>Low Stock &amp; Reorder Alerts ({result.totals.reorderAlertCount} SKU{result.totals.reorderAlertCount === 1 ? '' : 's'})</span>
              <span className="text-xs font-normal text-[var(--muted)]">
                · Items at or below Min Stock threshold with suggested reorder quantities &amp; last supplier cost
              </span>
            </summary>
            <div className="mt-3 overflow-x-auto border border-[var(--line)] rounded-lg">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <th className="p-2">Product</th>
                    <th className="p-2 text-right">In Stock</th>
                    <th className="p-2 text-right">Min Stock</th>
                    <th className="p-2 text-right">Suggested Reorder</th>
                    <th className="p-2">Last Supplier</th>
                    <th className="p-2 text-right">Last Unit Cost</th>
                    <th className="p-2 text-right">Est. Order Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {result.skus
                    .filter((s) => s.suggestedReorderQty > 0)
                    .sort((a, b) => a.inStock - b.inStock)
                    .slice(0, 25)
                    .map((s) => (
                      <tr key={s.skuKey} className="border-t border-[var(--line)]">
                        <td className="p-2 font-medium">
                          {s.productName}{' '}
                          <span className="text-[11px] text-[var(--muted)]">
                            ({s.sizeLabel} · {s.uom})
                          </span>
                        </td>
                        <td
                          className={`p-2 text-right font-bold ${
                            s.inStock <= 0 ? 'text-[var(--bad)]' : 'text-[var(--warn)]'
                          }`}
                        >
                          {s.inStock}
                        </td>
                        <td className="p-2 text-right text-[var(--muted)]">{s.minStock}</td>
                        <td className="p-2 text-right font-bold text-[var(--accent)]">
                          +{s.suggestedReorderQty} {s.uom}
                        </td>
                        <td className="p-2 text-[var(--muted)]">{s.lastSupplier || '—'}</td>
                        <td className="p-2 text-right">
                          {s.latestUnitCost != null ? `${currency} ${fmtMoney(s.latestUnitCost)}` : '—'}
                        </td>
                        <td className="p-2 text-right font-semibold">
                          {s.latestUnitCost != null
                            ? `${currency} ${fmtMoney(s.latestUnitCost * s.suggestedReorderQty)}`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        )}

        {/* Unmatched Sales Warning Banner */}
        {result.totals.unmatchedSaleProducts > 0 && (
          <div className="rounded-xl border border-[var(--warn)] bg-[var(--warnbg)] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--warn)]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                <strong>{result.totals.unmatchedSaleProducts}</strong> sold POS item(s) ({result.totals.unmatchedSoldUnits} units) are not yet linked to a stock SKU. Link them in the <strong>POS Sales Reconciliation</strong> table below to deduct them from stock.
              </span>
            </div>
          </div>
        )}

        {/* Main Unique Product + Size/Weight Stock Table */}
        <div className="oh-panel rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[var(--line)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[var(--accent)]" />
                  <span>Stock by Unique Product &amp; Size / Weight</span>
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Opening + Adjustment + Purchased − Sold = In Stock. You can type Opening or Adjust (+/-) right in the table or click <strong>+ Stock adjustment</strong> to add leftover/initial stock before uploading new receipts.
                </p>
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={openNewAdjustmentModal}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add pre-receipt adjustment</span>
                </button>
              )}
            </div>

            {/* Search, Sort & Status Filters placed directly above the stock table */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Search stock table"
                  placeholder="Search product, size/weight (e.g. 60g, 240ml), brand, or barcode…"
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg oh-field text-xs"
                />
              </div>

              <select
                value={sortDropdownValue}
                onChange={(e) => handleSortDropdown(e.target.value as SortMode)}
                aria-label="Sort stock rows"
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
              >
                <option value="name">Sort: Product (A–Z)</option>
                <option value="stock_asc">Sort: In Stock (Low → High)</option>
                <option value="stock_desc">Sort: In Stock (High → Low)</option>
                <option value="bought_desc">Sort: Most Purchased</option>
                <option value="sold_desc">Sort: Most Sold</option>
                {sortDropdownValue === 'custom' && (
                  <option value="custom">Sort: Column header</option>
                )}
              </select>

              <span className="text-xs text-[var(--muted)] tabular-nums whitespace-nowrap">
                Showing {filteredSkus.length} of {result.skus.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', `All SKUs (${result.skus.length})`],
                  ['reorder', `Reorder Alerts (${result.totals.reorderAlertCount})`],
                  ['in_stock', `In Stock (${result.skus.filter((s) => s.status === 'in_stock').length})`],
                  ['low', `Low Stock (${result.totals.lowStockCount})`],
                  ['sold_out', `Sold Out (${result.totals.soldOutCount})`],
                  ['oversold', `Sold + Old Stock (${result.totals.oversoldCount})`],
                ] as [StatusFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    statusFilter === key
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-[var(--accent)] font-semibold'
                      : 'bg-[var(--field)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
              {(search.trim() || statusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Reset filter
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead className="bg-[var(--accent2)] text-white text-left">
                <tr>
                  <SortTh label="Product" colKey="product" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                  <SortTh label="Size / Weight" colKey="size" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                  <SortTh label="Opening" colKey="opening" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label="Adjust (+/-)" colKey="adjustment" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label="Purchased" colKey="bought" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label="Sold" colKey="sold" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label="In Stock" colKey="inStock" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label="Status" colKey="status" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} className="py-2.5 px-3" />
                  <SortTh label="Counted" colKey="counted" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label="Diff" colKey="diff" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  <SortTh label={`Value (${currency})`} colKey="value" sort={skuSort} onSort={(k, d) => setSkuSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2.5 px-3" />
                  {canEdit && <th className="py-2.5 px-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {filteredSkus.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 12 : 11} className="py-8 text-center text-[var(--muted)]">
                      {result.skus.length === 0
                        ? 'No stock items yet. Click "+ Stock adjustment" above to add opening stock or adjustments before adding new receipts, or upload supplier receipts to populate automatically.'
                        : 'No stock items match your current filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredSkus.map((sku) => {
                    const isExpanded = expandedSku === sku.skuKey;
                    const meta = STATUS_META[sku.status];
                    return (
                      <React.Fragment key={sku.skuKey}>
                        <tr
                          onClick={() => setExpandedSku(isExpanded ? null : sku.skuKey)}
                          className="border-b border-[var(--line)] hover:bg-[var(--field)]/60 cursor-pointer"
                        >
                          <td className="py-2 px-3">
                            <div className="flex items-start gap-1.5">
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-[var(--muted)] shrink-0 mt-0.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-[var(--muted)] shrink-0 mt-0.5" />
                              )}
                              <div>
                                <div className="font-semibold text-[var(--ink)] flex flex-wrap items-center gap-1.5">
                                  <span>{sku.productName}</span>
                                  {sku.priceIncreaseAlert && sku.costChangePct != null && (
                                    <span
                                      title={`Supplier unit cost changed from ${currency} ${fmtMoney(sku.prevUnitCost || 0)} to ${currency} ${fmtMoney(sku.latestUnitCost || 0)}`}
                                      className="px-1.5 py-0.5 rounded bg-[var(--badbg)] text-[var(--bad)] text-[10px] font-semibold"
                                    >
                                      Cost +{sku.costChangePct.toFixed(0)}%
                                    </span>
                                  )}
                                  {sku.suggestedReorderQty > 0 && (
                                    <span className="px-1.5 py-0.5 rounded bg-[var(--warnbg)] text-[var(--warn)] text-[10px] font-semibold">
                                      Reorder +{sku.suggestedReorderQty}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--muted)] flex flex-wrap items-center gap-x-1">
                                  <span
                                    className={
                                      sku.catalogProductId != null
                                        ? 'text-[var(--ok)] font-medium'
                                        : 'text-[var(--warn)] font-medium'
                                    }
                                  >
                                    {sku.catalogProductId != null ? 'Catalog' : 'Unlinked'}
                                  </span>
                                  {[
                                    sku.skuCode || '',
                                    sku.isManualOnly ? 'Pre-receipt adjustment' : '',
                                    sku.brands.join(', '),
                                    sku.codes.slice(0, 2).join(', '),
                                  ]
                                    .filter(Boolean)
                                    .map((part, idx) => (
                                      <React.Fragment key={idx}>
                                        <span aria-hidden="true">·</span>
                                        <span>{part}</span>
                                      </React.Fragment>
                                    ))}
                                </div>
                                {(sku.adjustmentReason || sku.adjustNote) && (
                                  <div className="text-[10px] text-[var(--accent)]">
                                    {[sku.adjustmentReason, sku.adjustNote].filter(Boolean).join(': ')}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <span className="inline-block px-2 py-0.5 rounded bg-[var(--field)] border border-[var(--line)] font-mono-num font-semibold text-[11px]">
                              {sku.sizeLabel} · {sku.uom}
                            </span>
                          </td>
                          <td className="py-1.5 px-2 text-right" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="number"
                              readOnly={!canEdit}
                              value={sku.opening || ''}
                              placeholder="0"
                              aria-label={`Opening stock for ${sku.productName} ${sku.sizeLabel}`}
                              onChange={(e) => {
                                if (!canEdit) return;
                                const val = parseFloat(e.target.value);
                                updateStockEdits((prev) => ({
                                  ...prev,
                                  [sku.skuKey]: {
                                    ...prev[sku.skuKey],
                                    opening: Number.isFinite(val) ? val : 0,
                                  },
                                }));
                              }}
                              className="w-16 px-1.5 py-1 rounded oh-field text-xs text-right"
                            />
                          </td>
                          <td className="py-1.5 px-2 text-right" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="number"
                              readOnly={!canEdit}
                              value={sku.adjustment || ''}
                              placeholder="0"
                              title={sku.adjustNote || 'Positive (+) or negative (-) stock adjustment'}
                              aria-label={`Adjustment for ${sku.productName} ${sku.sizeLabel}`}
                              onChange={(e) => {
                                if (!canEdit) return;
                                const val = parseFloat(e.target.value);
                                updateStockEdits((prev) => ({
                                  ...prev,
                                  [sku.skuKey]: {
                                    ...prev[sku.skuKey],
                                    adjustment: Number.isFinite(val) ? val : 0,
                                  },
                                }));
                              }}
                              className={`w-16 px-1.5 py-1 rounded oh-field text-xs text-right ${
                                sku.adjustment > 0
                                  ? 'text-[var(--ok)] font-semibold'
                                  : sku.adjustment < 0
                                    ? 'text-[var(--bad)] font-semibold'
                                    : ''
                              }`}
                            />
                          </td>
                          <td className="py-2 px-3 text-right">
                            <div className="font-medium">{sku.bought}</div>
                            <div className="text-[10px] text-[var(--muted)]">
                              {sku.purchaseCount} buy{sku.purchaseCount === 1 ? '' : 's'}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right">
                            {sku.sold > 0 ? (
                              <div>
                                <span className="font-medium text-[var(--accent)]">−{sku.sold}</span>
                                {sku.oldStockSold > 0 && (
                                  <div className="text-[10px] text-[var(--warn)]">
                                    incl. {sku.oldStockSold} old stock
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[var(--muted)]">0</span>
                            )}
                          </td>
                          <td className={`py-2 px-3 text-right text-sm font-bold ${meta.textClass}`}>
                            {sku.inStock}
                          </td>
                          <td className="py-2 px-3">
                            <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${meta.badgeClass}`}>
                              {meta.label}
                            </span>
                          </td>
                          <td className="py-1.5 px-2 text-right" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="number"
                              readOnly={!canEdit}
                              value={sku.counted === '' ? '' : sku.counted}
                              placeholder="–"
                              aria-label={`Counted stock for ${sku.productName} ${sku.sizeLabel}`}
                              onChange={(e) => {
                                if (!canEdit) return;
                                const raw = e.target.value;
                                const val = parseFloat(raw);
                                updateStockEdits((prev) => ({
                                  ...prev,
                                  [sku.skuKey]: {
                                    ...prev[sku.skuKey],
                                    counted: raw === '' || !Number.isFinite(val) ? undefined : val,
                                  },
                                }));
                              }}
                              className="w-16 px-1.5 py-1 rounded oh-field text-xs text-right"
                            />
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-semibold ${
                              typeof sku.diff === 'number' && sku.diff < 0
                                ? 'text-[var(--bad)]'
                                : typeof sku.diff === 'number' && sku.diff > 0
                                  ? 'text-[var(--ok)]'
                                  : 'text-[var(--muted)]'
                            }`}
                          >
                            {sku.diff === '' ? '–' : sku.diff > 0 ? `+${sku.diff}` : sku.diff}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {sku.stockValue != null ? fmtMoney(sku.stockValue) : '—'}
                          </td>
                          {canEdit && (
                            <td className="py-2 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openSkuAdjustmentModal(sku)}
                                  title="Adjust opening stock, +/- quantity, or note"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded oh-btn-alt text-[11px] cursor-pointer"
                                >
                                  <span>Adjust</span>
                                </button>
                                {!sku.isManualOnly && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditingSku({
                                        sku,
                                        catalogProductId: sku.catalogProductId ?? null,
                                        productName: sku.productName,
                                        sizeLabel: sku.sizeLabel,
                                      })
                                    }
                                    title="Link to Master Catalog or edit product name / size"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded oh-btn-alt text-[11px] cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[var(--field)]/70 border-b border-[var(--line)]">
                            <td colSpan={canEdit ? 12 : 11} className="p-4">
                              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                <div>
                                  <div className="text-xs font-semibold mb-2">
                                    Purchase Receipts Summed ({sku.purchaseLines.length})
                                  </div>
                                  <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] overflow-auto max-h-56">
                                    <table className="w-full text-[11px] border-collapse tabular-nums">
                                        <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                                          <tr>
                                            <SortTh label="Date" colKey="date" sort={plSort} onSort={(k, d) => setPlSort((c) => toggleSortState(c, k, d))} variant="light" className="py-1.5 px-2.5" />
                                            <SortTh label="Supplier" colKey="supplier" sort={plSort} onSort={(k, d) => setPlSort((c) => toggleSortState(c, k, d))} variant="light" className="py-1.5 px-2.5" />
                                            <SortTh label="Receipt Item" colKey="rawName" sort={plSort} onSort={(k, d) => setPlSort((c) => toggleSortState(c, k, d))} variant="light" className="py-1.5 px-2.5" />
                                            <SortTh label="Qty×Pack" colKey="qtyPack" sort={plSort} onSort={(k, d) => setPlSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" className="py-1.5 px-2.5" />
                                            <SortTh label="Units" colKey="units" sort={plSort} onSort={(k, d) => setPlSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" className="py-1.5 px-2.5" />
                                            <SortTh label="Amt" colKey="amount" sort={plSort} onSort={(k, d) => setPlSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" className="py-1.5 px-2.5" />
                                            {canEdit && setReceipts && <th className="py-1.5 px-2 text-right">Split</th>}
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {sortByState(sku.purchaseLines, plSort, {
                                            date: (a, b) => cmpText(a.dateIso, b.dateIso),
                                            supplier: (a, b) => cmpText(a.supplier || a.source, b.supplier || b.source),
                                            rawName: (a, b) => cmpText(a.rawName, b.rawName),
                                            qtyPack: (a, b) => cmpNum((a.qty ?? 0) * (a.pack ?? 1), (b.qty ?? 0) * (b.pack ?? 1)),
                                            units: (a, b) => cmpNum(a.units, b.units),
                                            amount: (a, b) => cmpNum(a.amount, b.amount),
                                          }).map((pl, idx) => {
                                            const activeReceipt =
                                              pl.receiptId != null && pl.receiptItemIdx != null
                                                ? receipts.find((r) => r.id === pl.receiptId)
                                                : undefined;
                                            const canSplitLine = Boolean(
                                              canEdit &&
                                                setReceipts &&
                                                activeReceipt &&
                                                pl.receiptItemIdx != null &&
                                                activeReceipt.items[pl.receiptItemIdx],
                                            );
                                            return (
                                              <tr key={idx} className="border-t border-[var(--line)]">
                                                <td className="py-1.5 px-2.5 font-mono-num">{pl.dateIso || '—'}</td>
                                                <td className="py-1.5 px-2.5 truncate max-w-[130px]">{pl.supplier || pl.source}</td>
                                                <td className="py-1.5 px-2.5">
                                                  <div>{pl.rawName}</div>
                                                  {pl.isBreakdown && pl.parentRawName && (
                                                    <div className="text-[10px] text-[var(--accent)]">
                                                      Split from: {pl.parentRawName}
                                                    </div>
                                                  )}
                                                  {pl.desc && <div className="text-[10px] text-[var(--muted)]">{pl.desc}</div>}
                                                </td>
                                                <td className="py-1.5 px-2.5 text-right">
                                                  {pl.qty ?? '—'}×{pl.pack ?? 1}
                                                </td>
                                                <td className="py-1.5 px-2.5 text-right font-semibold">{pl.units}</td>
                                                <td className="py-1.5 px-2.5 text-right">
                                                  {pl.amount != null ? fmtMoney(pl.amount) : '—'}
                                                </td>
                                                {canEdit && setReceipts && (
                                                  <td className="py-1.5 px-2 text-right">
                                                    {canSplitLine ? (
                                                      <button
                                                        type="button"
                                                        onClick={() =>
                                                          setBreakdownTarget({
                                                            receiptId: pl.receiptId!,
                                                            itemIdx: pl.receiptItemIdx!,
                                                          })
                                                        }
                                                        title={
                                                          pl.isBreakdown
                                                            ? 'Edit receipt item breakdown'
                                                            : 'Split this receipt item into variants / flavours'
                                                        }
                                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded oh-btn-alt text-[10px] cursor-pointer"
                                                      >
                                                        <GitBranch className="w-2.5 h-2.5" />
                                                        <span>{pl.isBreakdown ? 'Edit' : 'Split'}</span>
                                                      </button>
                                                    ) : (
                                                      <span className="text-[var(--muted)]">—</span>
                                                    )}
                                                  </td>
                                                )}
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>

                                  <div>
                                    <div className="text-xs font-semibold mb-2">
                                      Reconciled POS Sales Deducted ({sku.salesLinks.length})
                                    </div>
                                    <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] overflow-auto max-h-56">
                                      {sku.salesLinks.length === 0 ? (
                                        <div className="p-4 text-[11px] text-[var(--muted)]">
                                          No POS sales matched to this SKU yet. Map a POS sold item below if this product has been sold.
                                        </div>
                                      ) : (
                                        <table className="w-full text-[11px] border-collapse tabular-nums">
                                          <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                                            <tr>
                                              <SortTh label="POS Item" colKey="product" sort={slSort} onSort={(k, d) => setSlSort((c) => toggleSortState(c, k, d))} variant="light" className="py-1.5 px-2.5" />
                                              <SortTh label="Match" colKey="match" sort={slSort} onSort={(k, d) => setSlSort((c) => toggleSortState(c, k, d))} variant="light" className="py-1.5 px-2.5" />
                                              <SortTh label="Units Sold" colKey="units" sort={slSort} onSort={(k, d) => setSlSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" className="py-1.5 px-2.5" />
                                              <SortTh label={`Sales (${currency})`} colKey="sales" sort={slSort} onSort={(k, d) => setSlSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" variant="light" className="py-1.5 px-2.5" />
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {sortByState(sku.salesLinks, slSort, {
                                              product: (a, b) => cmpText(a.productClean, b.productClean),
                                              match: (a, b) => cmpText(a.matchSource, b.matchSource),
                                              units: (a, b) => cmpNum(a.unitsSold, b.unitsSold),
                                              sales: (a, b) => cmpNum(a.salesTotal, b.salesTotal),
                                            }).map((sl) => (
                                              <tr key={sl.productClean} className="border-t border-[var(--line)]">
                                                <td className="py-1.5 px-2.5 font-medium">{sl.productClean}</td>
                                                <td className="py-1.5 px-2.5 text-[var(--muted)]">
                                                  {sl.matchSource === 'confirmed'
                                                    ? 'Confirmed'
                                                    : sl.matchSource === 'vending_map'
                                                      ? 'POS map'
                                                      : 'Auto'}
                                                </td>
                                                <td className="py-1.5 px-2.5 text-right font-semibold text-[var(--accent)]">
                                                  −{sl.unitsSold}
                                                </td>
                                                <td className="py-1.5 px-2.5 text-right">{fmtMoney(sl.salesTotal)}</td>
                                              </tr>
                                            ))}
                                          </tbody>
                                      </table>
                                    )}
                                  </div>
                                  {sku.adjustmentLogs.length > 0 && (
                                    <div className="mt-3">
                                      <div className="text-xs font-semibold mb-1.5">
                                        Adjustment &amp; Wastage History ({sku.adjustmentLogs.length})
                                      </div>
                                      <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] overflow-auto max-h-36 divide-y divide-[var(--line)] text-[11px]">
                                        {sku.adjustmentLogs.map((log) => (
                                          <div key={log.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                                            <div className="min-w-0">
                                              <span className="font-semibold">{log.reason}</span>
                                              {log.note && (
                                                <span className="text-[var(--muted)]"> · {log.note}</span>
                                              )}
                                              <div className="text-[10px] text-[var(--muted)] font-mono-num">
                                                {log.ts.slice(0, 16).replace('T', ' ')}
                                              </div>
                                            </div>
                                            <span
                                              className={`font-semibold tabular-nums shrink-0 ${
                                                log.delta >= 0 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                                              }`}
                                            >
                                              {log.delta >= 0 ? `+${log.delta}` : log.delta}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* POS Sales Reconciliation Panel */}
        <div className="oh-panel rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <PackageCheck className="w-4 h-4 text-[var(--accent)]" />
                <span>POS Sales Reconciliation (Deduct Sold Products from Shelf Stock)</span>
              </h2>
              <p className="text-xs text-[var(--muted)] mt-0.5">
                Links each item sold in POS Sales (by Barcode first, then SKU alias or AI match; voids excluded and returns credited) to its Shelf Stock SKU so sold units are deducted automatically.
              </p>
            </div>

            {canEdit && result.saleMatches.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {autoMatchCount > 0 && (
                  <button
                    type="button"
                    onClick={handleConfirmAutoMatches}
                    className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                  >
                    Confirm {autoMatchCount} auto-match{autoMatchCount === 1 ? '' : 'es'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={aiRunning}
                  onClick={handleAiMatch}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{aiRunning ? 'Matching…' : 'Ask AI to match remaining'}</span>
                </button>
                {result.totals.unmatchedSaleProducts > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      updateMappings((prev) => {
                        const next = { ...prev };
                        result.saleMatches
                          .filter((m) => m.matchSource === 'unmatched')
                          .forEach((m) => {
                            next[`${SKU_MAP_PREFIX}${m.productClean}`] = IGNORE_SKU_VALUE;
                          });
                        return next;
                      });
                      onLogData(
                        'Marked unmatched sales as old stock',
                        `${result.totals.unmatchedSaleProducts} product(s) marked as old stock / not in receipt`,
                      );
                    }}
                    className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                  >
                    Mark unmatched as old stock
                  </button>
                )}
              </div>
            )}
          </div>

          {aiMsg && (
            <div className="px-4 py-2 text-xs text-[var(--muted)] border-b border-[var(--line)] bg-[var(--field)]/50">
              {aiMsg}
            </div>
          )}

          <div className="overflow-auto max-h-[420px]">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead className="sticky top-0 bg-[var(--accent2)] text-white text-left">
                <tr>
                  <SortTh label="Sold Item (POS)" colKey="product" sort={matchSort} onSort={(k, d) => setMatchSort((c) => toggleSortState(c, k, d))} />
                  <SortTh label="Units Sold" colKey="units" sort={matchSort} onSort={(k, d) => setMatchSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label={`Sales (${currency})`} colKey="sales" sort={matchSort} onSort={(k, d) => setMatchSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                  <SortTh label="Status" colKey="status" sort={matchSort} onSort={(k, d) => setMatchSort((c) => toggleSortState(c, k, d))} />
                  <SortTh label="Deduct From Stock SKU (Product · Size)" colKey="target" sort={matchSort} onSort={(k, d) => setMatchSort((c) => toggleSortState(c, k, d))} />
                  <SortTh label="SKU In Stock" colKey="inStock" sort={matchSort} onSort={(k, d) => setMatchSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" />
                </tr>
              </thead>
              <tbody>
                {sortedSaleMatches.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[var(--muted)]">
                      No POS sales loaded yet. Import a POS sales file (.xlsx or .csv) on the POS Sales Import tab to deduct sold items from stock.
                    </td>
                  </tr>
                ) : (
                  sortedSaleMatches.map((m) => (
                    <tr key={m.productClean} className="border-b border-[var(--line)]">
                      <td className="py-2 px-3">
                        <div className="font-medium">{m.productClean}</div>
                        {(m.barcode || m.skuCode || m.sampleRaw !== m.productClean) && (
                          <div className="text-[10px] text-[var(--muted)] font-mono-num">
                            {[m.barcode, m.skuCode, m.sampleRaw !== m.productClean ? m.sampleRaw : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold">{m.unitsSold}</td>
                      <td className="py-2 px-3 text-right">{fmtMoney(m.salesAmount)}</td>
                      <td className="py-2 px-3">
                        {m.matchSource === 'confirmed' ? (
                          <span className="text-[var(--ok)] font-semibold">Confirmed</span>
                        ) : m.matchSource === 'vending_map' ? (
                          <span className="text-[var(--ok)] font-medium">POS Map</span>
                        ) : m.matchSource === 'auto' ? (
                          <span className="text-[var(--accent)] font-medium">Auto-matched</span>
                        ) : m.matchSource === 'ignored' ? (
                          <span className="text-[var(--muted)] font-medium">Old stock / Ignored</span>
                        ) : (
                          <span className="text-[var(--bad)] font-semibold">Unmatched</span>
                        )}
                      </td>
                      <td className="py-1.5 px-3">
                        <select
                          disabled={!canEdit}
                          value={
                            m.matchSource === 'ignored'
                              ? IGNORE_SKU_VALUE
                              : m.matchedSkuKey || ''
                          }
                          aria-label={`Assign stock SKU for ${m.productClean}`}
                          onChange={(e) => {
                            if (!canEdit) return;
                            const val = e.target.value;
                            updateMappings((prev) => {
                              const next = { ...prev };
                              if (!val) {
                                delete next[`${SKU_MAP_PREFIX}${m.productClean}`];
                              } else {
                                next[`${SKU_MAP_PREFIX}${m.productClean}`] = val;
                              }
                              return next;
                            });
                            if (val && val !== IGNORE_SKU_VALUE && canManageProducts) {
                              const catId = resolveCatalogIdForSkuKey(val);
                              if (catId) {
                                void onLearnCatalogAliases?.([
                                  { catalogProductId: catId, vendingAliases: [m.productClean] },
                                ]);
                              }
                            }
                          }}
                          className="w-full min-w-[220px] px-2 py-1 rounded oh-field text-xs"
                        >
                          <option value="">— Unmatched (choose Stock SKU) —</option>
                          <option value={IGNORE_SKU_VALUE}>Old stock / Not in receipt (do not deduct)</option>
                          {skuOptions.map((opt) => (
                            <option key={opt.skuKey} value={opt.skuKey}>
                              {opt.label} (In stock: {opt.inStock})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          m.skuInStock == null
                            ? 'text-[var(--muted)]'
                            : m.skuInStock <= 0
                              ? 'text-[var(--bad)]'
                              : m.skuInStock <= lowThreshold
                                ? 'text-[var(--warn)]'
                                : 'text-[var(--ok)]'
                        }`}
                      >
                        {m.skuInStock == null
                          ? '—'
                          : m.skuInStock === 0
                            ? '0 (Sold Out)'
                            : m.skuInStock}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Edit / Merge SKU Modal */}
      {editingSku && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit Product & Size / Weight"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setEditingSku(null)}
        >
          <div
            className="oh-panel rounded-2xl w-full max-w-md p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-semibold">
                  Edit Stock Product &amp; Size / Weight
                </h3>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  If you give two rows the exact same Product Name and Size/Weight, their purchased quantities will sum together automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSku(null)}
                aria-label="Close modal"
                className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              {products.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Master Catalog Product (recommended)
                  </label>
                  <CatalogProductPicker
                    products={products}
                    selectedId={editingSku.catalogProductId}
                    queryHint={editingSku.productName}
                    placeholder="Bind this stock row to a registered Master Product…"
                    allowClear
                    onSelect={(prodObj) => {
                      setEditingSku((cur) => {
                        if (!cur) return null;
                        if (prodObj) {
                          return {
                            ...cur,
                            catalogProductId: prodObj.id,
                            productName: prodObj.name,
                            sizeLabel: prodObj.sizeLabel || 'Standard',
                          };
                        }
                        return { ...cur, catalogProductId: null };
                      });
                    }}
                  />
                  {editingSku.catalogProductId != null && (
                    <div className="text-[11px] text-[var(--ok)] mt-1">
                      Saving will bind matching receipt lines, stock balances, and supplier aliases to this catalog product.
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                  Product Name
                </label>
                <input
                  type="text"
                  readOnly={editingSku.catalogProductId != null}
                  value={editingSku.productName}
                  onChange={(e) =>
                    setEditingSku((cur) =>
                      cur ? { ...cur, productName: e.target.value } : null,
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                  Size / Weight (e.g. 240ml, 60g, 18g, Standard)
                </label>
                <input
                  type="text"
                  readOnly={editingSku.catalogProductId != null}
                  value={editingSku.sizeLabel}
                  onChange={(e) =>
                    setEditingSku((cur) =>
                      cur ? { ...cur, sizeLabel: e.target.value } : null,
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                />
              </div>
              <div className="text-[11px] text-[var(--muted)] bg-[var(--field)] rounded-lg p-2.5">
                Applies to {editingSku.sku.rawNormKeys.length} purchase item name(s):{' '}
                {editingSku.sku.purchaseLines
                  .map((p) => p.rawName)
                  .filter((v, i, a) => a.indexOf(v) === i)
                  .slice(0, 3)
                  .join(', ')}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingSku(null)}
                className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveSkuEdit}
                className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                {editingSku.catalogProductId != null
                  ? 'Bind & Save Stock'
                  : 'Save & Regroup Stock'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-receipt / Manual Stock Adjustment Modal */}
      {adjustModal && (() => {
        const openingNum = Number.isFinite(parseFloat(adjustModal.opening))
          ? parseFloat(adjustModal.opening)
          : 0;
        const adjustNum = Number.isFinite(parseFloat(adjustModal.adjustment))
          ? parseFloat(adjustModal.adjustment)
          : 0;
        const startingTotal = Math.max(0, Math.round((openingNum + adjustNum) * 100) / 100);
        const existingRow = adjustModal.existingSkuKey
          ? result.skus.find((s) => s.skuKey === adjustModal.existingSkuKey)
          : undefined;
        const projectedInStock = existingRow
          ? Math.max(0, Math.round((startingTotal + existingRow.bought - existingRow.sold) * 100) / 100)
          : startingTotal;

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Stock Adjustment"
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setAdjustModal(null)}
          >
            <div
              className="oh-panel rounded-2xl w-full max-w-md p-5 space-y-4 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-semibold">
                    {adjustModal.existingSkuKey
                      ? 'Stock Adjustment'
                      : 'Stock Adjustment (Before New Receipt)'}
                  </h3>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Record opening stock levels or manual corrections (+/-) before reconciling with new receipts. Matching Product + Size/Weight merges automatically when receipts arrive.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAdjustModal(null)}
                  aria-label="Close modal"
                  className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <datalist id="stock-adjust-product-suggestions">
                {[...new Set(result.skus.map((s) => s.productName))].sort().map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>

              <div className="space-y-3">
                {(!adjustModal.existingSkuKey || adjustModal.isManualOnly) && products.length > 0 && (
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Master Catalog Product (recommended)
                    </label>
                    <CatalogProductPicker
                      products={products}
                      selectedId={adjustModal.catalogProductId}
                      queryHint={adjustModal.productName}
                      placeholder="Search registered product or leave blank for custom…"
                      allowClear
                      onSelect={(prodObj) => {
                        setAdjustModal((cur) => {
                          if (!cur) return null;
                          if (prodObj) {
                            return {
                              ...cur,
                              catalogProductId: prodObj.id,
                              productName: prodObj.name,
                              sizeLabel: prodObj.sizeLabel,
                            };
                          }
                          return { ...cur, catalogProductId: null };
                        });
                      }}
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Product Name
                  </label>
                  <input
                    type="text"
                    list="stock-adjust-product-suggestions"
                    readOnly={Boolean(
                      (adjustModal.existingSkuKey && !adjustModal.isManualOnly) ||
                        adjustModal.catalogProductId != null,
                    )}
                    value={adjustModal.productName}
                    placeholder="e.g. F&N Orange, Mi-Mi, Tam Tam"
                    onChange={(e) =>
                      setAdjustModal((cur) =>
                        cur ? { ...cur, productName: e.target.value } : null,
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Size / Weight
                    </label>
                    <input
                      type="text"
                      readOnly={Boolean(
                        (adjustModal.existingSkuKey && !adjustModal.isManualOnly) ||
                          adjustModal.catalogProductId != null,
                      )}
                      value={adjustModal.sizeLabel}
                      placeholder="e.g. 325ml, 18g, Standard"
                      onChange={(e) =>
                        setAdjustModal((cur) =>
                          cur ? { ...cur, sizeLabel: e.target.value } : null,
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Unit Cost ({currency}, opt.)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={adjustModal.unitCost}
                      placeholder="e.g. 1.50"
                      onChange={(e) =>
                        setAdjustModal((cur) =>
                          cur ? { ...cur, unitCost: e.target.value } : null,
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Opening Stock (units)
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={adjustModal.opening}
                      onChange={(e) =>
                        setAdjustModal((cur) =>
                          cur ? { ...cur, opening: e.target.value } : null,
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Adjustment (+/- units)
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={adjustModal.adjustment}
                      placeholder="e.g. 12 or -2"
                      onChange={(e) =>
                        setAdjustModal((cur) =>
                          cur ? { ...cur, adjustment: e.target.value } : null,
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Adjustment Category / Reason
                    </label>
                    <select
                      value={adjustModal.adjustmentReason}
                      onChange={(e) =>
                        setAdjustModal((cur) =>
                          cur
                            ? {
                                ...cur,
                                adjustmentReason: e.target.value as StockAdjustmentReason,
                              }
                            : null,
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    >
                      {STOCK_ADJUSTMENT_REASONS.map((reason) => (
                        <option key={reason} value={reason}>
                          {reason}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Note / Remarks (opt.)
                    </label>
                    <input
                      type="text"
                      value={adjustModal.adjustNote}
                      placeholder="e.g. Expired batch, monthly stock take"
                      onChange={(e) =>
                        setAdjustModal((cur) =>
                          cur ? { ...cur, adjustNote: e.target.value } : null,
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>
                </div>

                {adjustModal.logs.length > 0 && (
                  <div className="rounded-xl border border-[var(--line)] bg-[var(--field)]/50 p-2.5 text-[11px] max-h-28 overflow-auto space-y-1">
                    <div className="font-semibold text-[var(--muted)]">Recent Adjustment Logs</div>
                    {adjustModal.logs.slice(0, 5).map((log) => (
                      <div key={log.id} className="flex items-center justify-between gap-2">
                        <span className="truncate">
                          <strong>{log.reason}</strong>
                          {log.note ? ` · ${log.note}` : ''}
                        </span>
                        <span
                          className={`font-semibold tabular-nums shrink-0 ${
                            log.delta < 0 ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
                          }`}
                        >
                          {log.delta > 0 ? `+${log.delta}` : log.delta}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rounded-xl border border-[var(--line)] bg-[var(--field)]/70 p-3 text-xs space-y-1 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted)]">Starting Count (Opening + Adjust):</span>
                    <span className="font-bold text-[var(--ink)]">{startingTotal} units</span>
                  </div>
                  {existingRow && (
                    <>
                      <div className="flex items-center justify-between text-[var(--muted)]">
                        <span>+ Receipt Purchases / − POS Sold:</span>
                        <span>
                          +{existingRow.bought} / −{existingRow.sold}
                        </span>
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-[var(--line)]">
                        <span className="font-semibold text-[var(--muted)]">Projected In Stock:</span>
                        <span className="font-bold text-[var(--accent)]">
                          {projectedInStock} units
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div>
                  {adjustModal.existingSkuKey && adjustModal.isManualOnly && (
                    <button
                      type="button"
                      onClick={handleDeleteManualAdjustment}
                      className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjustModal(null)}
                    className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!adjustModal.productName.trim()}
                    onClick={handleSaveAdjustment}
                    className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
                  >
                    Save Adjustment
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Receipt Item Breakdown Modal */}
      {breakdownTarget && setReceipts && (() => {
        const targetReceipt = receipts.find((r) => r.id === breakdownTarget.receiptId);
        const targetItem = targetReceipt?.items[breakdownTarget.itemIdx];
        if (!targetReceipt || !targetItem) return null;
        return (
          <ItemBreakdownModal
            receipt={targetReceipt}
            item={targetItem}
            itemIdx={breakdownTarget.itemIdx}
            allReceipts={receipts}
            products={products}
            currency={currency}
            onClose={() => setBreakdownTarget(null)}
            onSave={(nextBreakdown: ReceiptItemBreakdown[] | undefined) => {
              setReceipts((prev) =>
                prev.map((r) =>
                  r.id === targetReceipt.id
                    ? {
                        ...r,
                        items: r.items.map((it, idx) =>
                          idx === breakdownTarget.itemIdx
                            ? { ...it, breakdown: nextBreakdown }
                            : it,
                        ),
                      }
                    : r,
                ),
              );
              onLogData(
                nextBreakdown ? 'Receipt item breakdown saved' : 'Receipt item breakdown cleared',
                `${targetItem.name}${
                  nextBreakdown ? ` → ${nextBreakdown.length} product(s)` : ''
                }`,
              );
              setBreakdownTarget(null);
            }}
          />
        );
      })()}
    </section>
  );
};
