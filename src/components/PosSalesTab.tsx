import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  Link2,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CatalogProduct,
  PosImportBatch,
  ReceiptRecord,
  VendingSaleRow,
  VendingWorkspaceData,
} from '../types/app';
import { fmtMoney, round2 } from '../services/storage';
import {
  exportPosSalesExcel,
  exportPosSalesPdf,
  isOwnPosSaleRow,
  resolveSaleBatchLabel,
  resolveSaleRowTime,
  resolveSaleSortTimestamp,
} from '../services/posSalesExport';
import {
  buildCatalogIndex,
  matchCatalogProductForVendingName,
  normCatalogText,
} from '../services/stockCore';
import { isFailedSale, isReturnSale, purchasesFromReceipts } from '../services/vendingLogic';
import { CatalogProductPicker } from './CatalogProductPicker';
import {
  SortTh,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface PosSalesTabProps {
  appName?: string;
  logoSrc?: string;
  currency: string;
  counterNameDefault?: string;
  vendingData: VendingWorkspaceData;
  setVendingData: React.Dispatch<React.SetStateAction<VendingWorkspaceData>>;
  products: CatalogProduct[];
  receipts: ReceiptRecord[];
  canEdit: boolean;
  canExport: boolean;
  canDelete: boolean;
  onGuardExport: () => boolean;
  onGuardDelete: (detail: string) => boolean;
  onLogData: (action: string, detail: string, status?: 'SUCCESS' | 'WARNING') => void;
  onLogExport: (action: string, detail: string) => void;
  onNotify: (msg: string, tone?: 'ok' | 'bad') => void;
  onOpenPosTab?: () => void;
  onOpenVendingTab?: () => void;
}

type SourceScope = 'all' | 'own' | 'imported';
type DatePreset = 'all' | 'today' | 'yesterday' | 'last7' | 'thisMonth' | 'lastMonth' | 'custom';
type StatusFilter = 'all' | 'completed' | 'return' | 'void' | 'timed' | 'no_time';
type LedgerSortKey =
  | 'datetime'
  | 'source'
  | 'counter'
  | 'product'
  | 'qty'
  | 'price'
  | 'sales'
  | 'payment'
  | 'status';

interface SaleFormDraft {
  editIndex: number | null;
  productId: number | null;
  productName: string;
  barcode: string;
  skuCode: string;
  posCategory: string;
  dateIso: string;
  timeStr: string;
  machine: string;
  qty: string;
  price: string;
  discount: string;
  sales: string;
  machineCost: string;
  payment: string;
  status: string;
  isReturn: boolean;
  isVoid: boolean;
  sourceType: 'pos_counter' | 'imported';
  importBatchId: string;
  notes: string;
}

function localDateIso(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function shiftDaysIso(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return localDateIso(dt);
}

function prevMonthRange(baseIso: string): { from: string; to: string } {
  const [y, m] = baseIso.split('-').map(Number);
  const start = new Date(y, (m || 1) - 2, 1);
  const end = new Date(y, (m || 1) - 1, 0);
  return { from: localDateIso(start), to: localDateIso(end) };
}

function dowFromIso(dateIso: string): number {
  const m = dateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date().getDay();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
}

function hourFromTimeStr(timeStr: string, fallback = 12): number {
  const m = timeStr.match(/^(\d{1,2}):/);
  if (!m) return fallback;
  const h = Number(m[1]);
  return Number.isFinite(h) && h >= 0 && h <= 23 ? h : fallback;
}

export const PosSalesTab: React.FC<PosSalesTabProps> = ({
  appName = 'Co-op Mart Back-Office',
  logoSrc,
  currency,
  counterNameDefault = 'Counter 1',
  vendingData,
  setVendingData,
  products,
  receipts,
  canEdit,
  canExport,
  canDelete,
  onGuardExport,
  onGuardDelete,
  onLogData,
  onLogExport,
  onNotify,
  onOpenPosTab,
  onOpenVendingTab,
}) => {
  const sales = vendingData.sales || [];
  const posImportBatches = vendingData.posImportBatches || [];

  const batchById = useMemo(() => {
    const map = new Map<string, PosImportBatch>();
    posImportBatches.forEach((b) => map.set(b.id, b));
    return map;
  }, [posImportBatches]);

  const ownRowsTotal = useMemo(
    () => sales.filter((r) => isOwnPosSaleRow(r)).length,
    [sales],
  );
  const importedRowsTotal = sales.length - ownRowsTotal;

  // Filters & Pagination state
  const [sourceScope, setSourceScope] = useState<SourceScope>(() =>
    ownRowsTotal > 0 ? 'own' : 'all',
  );
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [exactDate, setExactDate] = useState('');
  const [counterFilter, setCounterFilter] = useState('__ALL__');
  const [paymentFilter, setPaymentFilter] = useState('__ALL__');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [batchFilter, setBatchFilter] = useState('__ALL__');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<SortState<LedgerSortKey> | null>({
    key: 'datetime',
    dir: 'desc',
  });

  const [pageSize, setPageSize] = useState<number>(25);
  const [page, setPage] = useState<number>(1);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());

  // Modals & Busy state
  const [viewTarget, setViewTarget] = useState<{ row: VendingSaleRow; idx: number } | null>(null);
  const [formModal, setFormModal] = useState<SaleFormDraft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    indices: number[];
    label: string;
  } | null>(null);
  const [exportBusy, setExportBusy] = useState<'pdf' | 'excel' | null>(null);

  const todayIso = localDateIso();

  // Dynamic dropdown options from existing sales rows
  const counters = useMemo(
    () => [...new Set(sales.map((s) => s.machine).filter(Boolean))].sort(),
    [sales],
  );
  const paymentMethods = useMemo(
    () => [...new Set(sales.map((s) => s.payment).filter(Boolean))].sort(),
    [sales],
  );

  const catalogIndex = useMemo(() => buildCatalogIndex(products), [products]);

  const effectiveDateBounds = useMemo(() => {
    if (exactDate) return { from: exactDate, to: exactDate };
    if (datePreset === 'today') return { from: todayIso, to: todayIso };
    if (datePreset === 'yesterday') {
      const yIso = shiftDaysIso(todayIso, -1);
      return { from: yIso, to: yIso };
    }
    if (datePreset === 'last7') {
      return { from: shiftDaysIso(todayIso, -6), to: todayIso };
    }
    if (datePreset === 'thisMonth') {
      return { from: `${todayIso.slice(0, 7)}-01`, to: todayIso };
    }
    if (datePreset === 'lastMonth') {
      return prevMonthRange(todayIso);
    }
    if (datePreset === 'custom') {
      return { from: dateFrom, to: dateTo };
    }
    return { from: dateFrom, to: dateTo };
  }, [exactDate, datePreset, dateFrom, dateTo, todayIso]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const { from, to } = effectiveDateBounds;

    return sales
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => {
        const isOwn = isOwnPosSaleRow(row);
        if (sourceScope === 'own' && !isOwn) return false;
        if (sourceScope === 'imported' && isOwn) return false;

        if (from && (!row.dateIso || row.dateIso < from)) return false;
        if (to && (!row.dateIso || row.dateIso > to)) return false;

        if (counterFilter !== '__ALL__' && row.machine !== counterFilter) return false;
        if (paymentFilter !== '__ALL__' && row.payment !== paymentFilter) return false;

        if (batchFilter === '__OWN_POS__') {
          if (!isOwn) return false;
        } else if (batchFilter !== '__ALL__') {
          if (row.importBatchId !== batchFilter) return false;
        }

        const voided = isFailedSale(row) && !row.refunded;
        const ret = isReturnSale(row);
        const resolvedTime = resolveSaleRowTime(row);

        if (statusFilter === 'completed' && (voided || ret)) return false;
        if (statusFilter === 'return' && !ret) return false;
        if (statusFilter === 'void' && !voided) return false;
        if (statusFilter === 'timed' && resolvedTime.source === 'none') return false;
        if (statusFilter === 'no_time' && resolvedTime.source !== 'none') return false;

        if (q) {
          const batchLabel = resolveSaleBatchLabel(row, batchById).toLowerCase();
          const hay = [
            row.dateIso,
            resolvedTime.time,
            row.machine,
            row.productClean,
            row.productRaw,
            row.barcode || '',
            row.skuCode || '',
            row.posCategory || '',
            row.payment,
            row.status,
            row.importBatchId || '',
            batchLabel,
            row.notes || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [
    sales,
    sourceScope,
    effectiveDateBounds,
    counterFilter,
    paymentFilter,
    batchFilter,
    statusFilter,
    searchQuery,
    batchById,
  ]);

  const sortedEntries = useMemo(() => {
    const def = [...filteredEntries].sort((a, b) =>
      resolveSaleSortTimestamp(b.row).localeCompare(resolveSaleSortTimestamp(a.row)),
    );
    return sortByState(def, sortState, {
      datetime: (a, b) => cmpText(resolveSaleSortTimestamp(a.row), resolveSaleSortTimestamp(b.row)),
      source: (a, b) =>
        cmpText(
          `${isOwnPosSaleRow(a.row) ? 'Own' : 'Imp'} ${resolveSaleBatchLabel(a.row, batchById)}`,
          `${isOwnPosSaleRow(b.row) ? 'Own' : 'Imp'} ${resolveSaleBatchLabel(b.row, batchById)}`,
        ),
      counter: (a, b) => cmpText(a.row.machine, b.row.machine),
      product: (a, b) =>
        cmpText(a.row.productClean || a.row.productRaw, b.row.productClean || b.row.productRaw),
      qty: (a, b) => cmpNum(a.row.qty, b.row.qty),
      price: (a, b) => cmpNum(a.row.price, b.row.price),
      sales: (a, b) =>
        cmpNum(
          isFailedSale(a.row) && !a.row.refunded ? 0 : a.row.sales,
          isFailedSale(b.row) && !b.row.refunded ? 0 : b.row.sales,
        ),
      payment: (a, b) => cmpText(a.row.payment, b.row.payment),
      status: (a, b) =>
        cmpText(
          a.row.isVoid ? 'Void' : isReturnSale(a.row) ? 'Return' : a.row.status || 'Completed',
          b.row.isVoid ? 'Void' : isReturnSale(b.row) ? 'Return' : b.row.status || 'Completed',
        ),
    });
  }, [filteredEntries, sortState, batchById]);

  const totalRows = sortedEntries.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    setPage(1);
    setSelectedIndices(new Set());
  }, [
    sourceScope,
    effectiveDateBounds.from,
    effectiveDateBounds.to,
    counterFilter,
    paymentFilter,
    batchFilter,
    statusFilter,
    searchQuery,
    pageSize,
  ]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageEntries = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedEntries.slice(start, start + pageSize);
  }, [sortedEntries, safePage, pageSize]);

  // Filtered KPI metrics
  const kpiStats = useMemo(() => {
    let ownCount = 0;
    let importedCount = 0;
    let netUnits = 0;
    let netSales = 0;
    let netCost = 0;
    let cashSales = 0;
    let cashlessSales = 0;
    let returnCount = 0;
    let returnAmt = 0;
    let voidCount = 0;

    filteredEntries.forEach(({ row }) => {
      if (isOwnPosSaleRow(row)) ownCount++;
      else importedCount++;

      const voided = isFailedSale(row) && !row.refunded;
      if (voided) {
        voidCount++;
        return;
      }
      const s = round2(row.sales || 0);
      netUnits = round2(netUnits + (row.qty || 0));
      netSales = round2(netSales + s);
      netCost = round2(netCost + (row.machineCost || 0));
      if (isReturnSale(row)) {
        returnCount++;
        returnAmt = round2(returnAmt + Math.abs(s));
      }
      const lowPay = (row.payment || '').toLowerCase();
      if (lowPay.includes('cash') && !lowPay.includes('cashless')) {
        cashSales = round2(cashSales + s);
      } else {
        cashlessSales = round2(cashlessSales + s);
      }
    });

    return {
      totalCount: filteredEntries.length,
      ownCount,
      importedCount,
      netUnits,
      netSales,
      grossProfit: round2(netSales - netCost),
      cashSales,
      cashlessSales,
      returnCount,
      returnAmt,
      voidCount,
    };
  }, [filteredEntries]);

  const filterDescription = useMemo(() => {
    const parts: string[] = [];
    if (sourceScope === 'own') parts.push('Source: Own POS (Timed)');
    else if (sourceScope === 'imported') parts.push('Source: Imported External POS');
    else parts.push('Source: All POS Sales');

    if (effectiveDateBounds.from || effectiveDateBounds.to) {
      parts.push(
        `Date: ${effectiveDateBounds.from || 'Start'} to ${effectiveDateBounds.to || 'Latest'}`,
      );
    } else {
      parts.push('Date: All Dates');
    }
    if (counterFilter !== '__ALL__') parts.push(`Counter: ${counterFilter}`);
    if (paymentFilter !== '__ALL__') parts.push(`Payment: ${paymentFilter}`);
    if (statusFilter !== 'all') parts.push(`Status: ${statusFilter}`);
    if (batchFilter !== '__ALL__') {
      const b = batchById.get(batchFilter);
      parts.push(`Batch: ${b ? b.fileName : batchFilter}`);
    }
    if (searchQuery.trim()) parts.push(`Search: "${searchQuery.trim()}"`);
    return parts.join(' | ');
  }, [
    sourceScope,
    effectiveDateBounds,
    counterFilter,
    paymentFilter,
    statusFilter,
    batchFilter,
    searchQuery,
    batchById,
  ]);

  const fileStamp = useMemo(() => {
    if (effectiveDateBounds.from && effectiveDateBounds.to) {
      return effectiveDateBounds.from === effectiveDateBounds.to
        ? `${sourceScope}_${effectiveDateBounds.from}`
        : `${sourceScope}_${effectiveDateBounds.from}_to_${effectiveDateBounds.to}`;
    }
    return `${sourceScope}_${todayIso}`;
  }, [sourceScope, effectiveDateBounds, todayIso]);

  const handleResetFilters = () => {
    setSourceScope('all');
    setDatePreset('all');
    setDateFrom('');
    setDateTo('');
    setExactDate('');
    setCounterFilter('__ALL__');
    setPaymentFilter('__ALL__');
    setStatusFilter('all');
    setBatchFilter('__ALL__');
    setSearchQuery('');
  };

  // --- CRUD Handlers ---
  const openCreateModal = () => {
    if (!canEdit) return;
    const now = new Date();
    const dIso = localDateIso(now);
    const tStr = now.toTimeString().slice(0, 8);
    const ref = `POS-${dIso.replace(/-/g, '')}-${tStr.replace(/:/g, '')}-MAN`;
    setFormModal({
      editIndex: null,
      productId: null,
      productName: '',
      barcode: '',
      skuCode: '',
      posCategory: '',
      dateIso: dIso,
      timeStr: tStr,
      machine: counterNameDefault || counters[0] || 'Counter 1',
      qty: '1',
      price: '',
      discount: '0',
      sales: '',
      machineCost: '0',
      payment: 'Cash',
      status: 'Completed',
      isReturn: false,
      isVoid: false,
      sourceType: 'pos_counter',
      importBatchId: ref,
      notes: '',
    });
  };

  const openEditModal = (row: VendingSaleRow, idx: number) => {
    if (!canEdit) return;
    const matched = matchCatalogProductForVendingName(
      row.productClean || row.productRaw,
      vendingData.mappings || {},
      products,
      catalogIndex,
      { barcode: row.barcode, skuCode: row.skuCode },
    )?.product;
    const resolvedTime = resolveSaleRowTime(row);
    setFormModal({
      editIndex: idx,
      productId: matched?.id ?? null,
      productName: row.productClean || row.productRaw || '',
      barcode: row.barcode || matched?.barcode || '',
      skuCode: row.skuCode || matched?.skuCode || '',
      posCategory: row.posCategory || matched?.subCategory || '',
      dateIso: row.dateIso || todayIso,
      timeStr: resolvedTime.source === 'none' ? '' : resolvedTime.time,
      machine: row.machine || counterNameDefault,
      qty: String(row.qty ?? 1),
      price: String(row.price ?? 0),
      discount: String(row.discount ?? 0),
      sales: String(row.sales ?? 0),
      machineCost: String(row.machineCost ?? 0),
      payment: row.payment || 'Cash',
      status: row.status || 'Completed',
      isReturn: Boolean(row.isReturn),
      isVoid: Boolean(row.isVoid),
      sourceType: isOwnPosSaleRow(row) ? 'pos_counter' : 'imported',
      importBatchId: row.importBatchId || '',
      notes: row.notes || '',
    });
  };

  const handleSelectCatalogProductInForm = (prod: CatalogProduct | null) => {
    if (!formModal || !prod) return;
    const qtyNum = Number(formModal.qty) || 1;
    const unitP = prod.sellingPrice ?? (Number(formModal.price) || 0);
    const discNum = Number(formModal.discount) || 0;
    const sign = formModal.isReturn && qtyNum > 0 ? -1 : 1;
    const effQty = formModal.isReturn ? -Math.abs(qtyNum) : Math.abs(qtyNum);
    const calcSales = formModal.isVoid
      ? 0
      : round2(effQty * unitP - sign * Math.abs(discNum));
    const unitCost = prod.costPrice ?? 0;

    setFormModal({
      ...formModal,
      productId: prod.id,
      productName: prod.name,
      barcode: prod.barcode || '',
      skuCode: prod.skuCode || '',
      posCategory: prod.subCategory || prod.categoryGroup,
      qty: String(effQty),
      price: String(round2(unitP)),
      sales: String(calcSales),
      machineCost: String(round2(unitCost * effQty)),
    });
  };

  const recalcFormSales = (
    draft: SaleFormDraft,
    overrides: Partial<SaleFormDraft> = {},
  ): SaleFormDraft => {
    const next = { ...draft, ...overrides };
    const qtyNum = Number(next.qty);
    const unitP = Number(next.price);
    const discNum = Number(next.discount) || 0;
    if (next.isVoid) {
      next.sales = '0';
      return next;
    }
    if (Number.isFinite(qtyNum) && Number.isFinite(unitP)) {
      const sign = qtyNum < 0 || next.isReturn ? -1 : 1;
      const absQty = Math.abs(qtyNum);
      next.sales = String(round2(sign * Math.max(0, round2(absQty * unitP - discNum))));
      if (next.productId != null) {
        const prod = catalogIndex.byId.get(next.productId);
        if (prod?.costPrice != null) {
          next.machineCost = String(round2(sign * prod.costPrice * absQty));
        }
      }
    }
    return next;
  };

  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !formModal) return;
    const prodName = formModal.productName.trim();
    if (!prodName) {
      onNotify('Enter or select a product name.', 'bad');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(formModal.dateIso)) {
      onNotify('Enter a valid date (YYYY-MM-DD).', 'bad');
      return;
    }

    const rawQty = Number(formModal.qty);
    const qtyNum = Number.isFinite(rawQty) ? round2(rawQty) : 0;
    const priceNum = round2(Math.max(0, Number(formModal.price) || 0));
    const discNum = round2(Math.max(0, Number(formModal.discount) || 0));
    const salesNum = formModal.isVoid
      ? 0
      : round2(Number.isFinite(Number(formModal.sales)) ? Number(formModal.sales) : qtyNum * priceNum - discNum);
    const costNum = formModal.isVoid
      ? 0
      : round2(Number.isFinite(Number(formModal.machineCost)) ? Number(formModal.machineCost) : 0);
    const grossNum = formModal.isVoid
      ? 0
      : round2(qtyNum < 0 ? salesNum - discNum : salesNum + discNum);

    const cleanTime = formModal.timeStr.trim();
    const hourVal = cleanTime
      ? hourFromTimeStr(cleanTime, 12)
      : formModal.sourceType === 'pos_counter'
        ? new Date().getHours()
        : 12;

    const batchId =
      formModal.importBatchId.trim() ||
      `POS-${formModal.dateIso.replace(/-/g, '')}-${(cleanTime || '000000').replace(/:/g, '')}-MAN`;

    const builtRow: VendingSaleRow = {
      machine: formModal.machine.trim() || counterNameDefault || 'Counter 1',
      productRaw: prodName,
      productClean: prodName,
      barcode: formModal.barcode.trim(),
      skuCode: formModal.skuCode.trim(),
      posCategory: formModal.posCategory.trim(),
      dateIso: formModal.dateIso,
      ...(cleanTime ? { timeStr: cleanTime.length === 5 ? `${cleanTime}:00` : cleanTime } : {}),
      hour: hourVal,
      dow: dowFromIso(formModal.dateIso),
      qty: formModal.isReturn && qtyNum > 0 ? -qtyNum : qtyNum,
      price: priceNum,
      grossAmount: grossNum,
      discount: discNum,
      sales: formModal.isReturn && salesNum > 0 ? -salesNum : salesNum,
      machineCost: costNum,
      payment: formModal.payment.trim() || 'Cash',
      status: formModal.isVoid
        ? 'Void'
        : formModal.isReturn
          ? formModal.status.trim() || 'Return'
          : formModal.status.trim() || 'Completed',
      refunded: formModal.isReturn,
      isVoid: formModal.isVoid,
      isReturn: formModal.isReturn,
      priceSource: formModal.productId != null ? 'catalog' : 'manual',
      sourceType: formModal.sourceType,
      notes: formModal.notes.trim() || undefined,
      importBatchId: batchId,
      rowHash: `${batchId}:${formModal.barcode || normCatalogText(prodName)}:${formModal.editIndex ?? Date.now()}`,
    };

    setVendingData((prev) => {
      const nextSales = [...(prev.sales || [])];
      const nextMappings = { ...(prev.mappings || {}) };
      if (formModal.productId != null) {
        const key = normCatalogText(prodName);
        if (key) nextMappings[key] = `__cat__:${formModal.productId}`;
      }
      if (formModal.editIndex !== null && nextSales[formModal.editIndex]) {
        const existing = nextSales[formModal.editIndex];
        nextSales[formModal.editIndex] = {
          ...existing,
          ...builtRow,
          rowHash: existing.rowHash || builtRow.rowHash,
        };
      } else {
        nextSales.push(builtRow);
      }
      return { ...prev, sales: nextSales, mappings: nextMappings };
    });

    if (formModal.editIndex !== null) {
      onLogData(
        'Updated POS sale row',
        `${builtRow.dateIso}${builtRow.timeStr ? ` ${builtRow.timeStr}` : ''} · ${builtRow.productClean} x${builtRow.qty} (${currency} ${fmtMoney(builtRow.sales)})`,
      );
      onNotify('POS sale record updated.', 'ok');
    } else {
      onLogData(
        'Created POS sale row',
        `${builtRow.dateIso}${builtRow.timeStr ? ` ${builtRow.timeStr}` : ''} · ${builtRow.productClean} x${builtRow.qty} (${currency} ${fmtMoney(builtRow.sales)})`,
      );
      onNotify('New POS sale record added.', 'ok');
    }
    setFormModal(null);
  };

  const handleConfirmDeleteAction = (mode: 'void' | 'delete') => {
    if (!canDelete || !deleteTarget) return;
    const idxSet = new Set(deleteTarget.indices);
    if (!idxSet.size) return;

    if (mode === 'void') {
      setVendingData((prev) => ({
        ...prev,
        sales: (prev.sales || []).map((s, idx) =>
          idxSet.has(idx)
            ? {
                ...s,
                status: 'Void',
                isVoid: true,
                refunded: false,
                sales: 0,
                grossAmount: 0,
                discount: 0,
                machineCost: 0,
              }
            : s,
        ),
      }));
      onLogData('Voided POS sale row(s)', `${idxSet.size} row(s): ${deleteTarget.label}`, 'WARNING');
      onNotify(`Marked ${idxSet.size} row(s) as Void.`, 'ok');
    } else {
      setVendingData((prev) => ({
        ...prev,
        sales: (prev.sales || []).filter((_, idx) => !idxSet.has(idx)),
      }));
      onLogData('Deleted POS sale row(s)', `${idxSet.size} row(s): ${deleteTarget.label}`, 'WARNING');
      onNotify(`Deleted ${idxSet.size} POS sale row(s).`, 'ok');
    }
    setSelectedIndices(new Set());
    setDeleteTarget(null);
  };

  // Sync & Link with POS Sales Import / Master Product Catalog
  const handleSyncWithCatalogAndImport = () => {
    if (!canEdit) return;
    if (!sales.length) {
      onNotify('No POS sales rows to sync yet.', 'bad');
      return;
    }

    // Build latest receipt costs by catalogProductId as fallback when product.costPrice is empty
    const receiptUnitCostByProdId = new Map<number, number>();
    const recPurchases = purchasesFromReceipts(receipts);
    recPurchases.forEach((p) => {
      if (p.costPerUnit != null && p.costPerUnit > 0) {
        const matched = matchCatalogProductForVendingName(
          p.item,
          vendingData.mappings || {},
          products,
          catalogIndex,
          { barcode: p.barcode },
        )?.product;
        if (matched && !receiptUnitCostByProdId.has(matched.id)) {
          receiptUnitCostByProdId.set(matched.id, p.costPerUnit);
        }
      }
    });

    let linkedCount = 0;
    let enrichedCount = 0;
    const nextMappings = { ...(vendingData.mappings || {}) };

    const updatedSales = sales.map((row) => {
      const matched = matchCatalogProductForVendingName(
        row.productClean || row.productRaw,
        nextMappings,
        products,
        catalogIndex,
        { barcode: row.barcode, skuCode: row.skuCode },
      )?.product;
      if (!matched) return row;

      const mapKey = normCatalogText(row.productClean || row.productRaw);
      const targetMapVal = `__cat__:${matched.id}`;
      if (mapKey && nextMappings[mapKey] !== targetMapVal) {
        nextMappings[mapKey] = targetMapVal;
        linkedCount++;
      }

      const nextBarcode = row.barcode || matched.barcode || '';
      const nextSku = row.skuCode || matched.skuCode || '';
      const nextCat = row.posCategory || matched.subCategory || matched.categoryGroup || '';
      const unitCost = matched.costPrice ?? receiptUnitCostByProdId.get(matched.id) ?? 0;
      const shouldFillPrice =
        (!row.price || row.price <= 0) &&
        (!row.sales || row.sales === 0) &&
        !isFailedSale(row) &&
        matched.sellingPrice != null &&
        matched.sellingPrice > 0;
      const nextPrice = shouldFillPrice ? round2(matched.sellingPrice!) : row.price;
      const nextSales = shouldFillPrice ? round2((row.qty || 0) * nextPrice) : row.sales;
      const nextCost =
        (!row.machineCost || row.machineCost === 0) && unitCost > 0 && !isFailedSale(row)
          ? round2(unitCost * (row.qty || 0))
          : row.machineCost;

      const changed =
        nextBarcode !== (row.barcode || '') ||
        nextSku !== (row.skuCode || '') ||
        nextCat !== (row.posCategory || '') ||
        nextPrice !== row.price ||
        nextSales !== row.sales ||
        nextCost !== row.machineCost;

      if (changed) enrichedCount++;

      return {
        ...row,
        barcode: nextBarcode,
        skuCode: nextSku,
        posCategory: nextCat,
        price: nextPrice,
        sales: nextSales,
        priceSource: shouldFillPrice ? ('catalog' as const) : row.priceSource,
        machineCost: nextCost,
      };
    });

    setVendingData((prev) => ({
      ...prev,
      sales: updatedSales,
      mappings: nextMappings,
    }));

    const detail = `Synced ${sales.length} POS rows (${linkedCount} new catalog links, ${enrichedCount} enriched with barcode/category/price/cost)`;
    onLogData('Synced POS Sales Ledger with POS Import & Catalog', detail);
    onNotify(detail, 'ok');
  };

  const handleExportExcel = async () => {
    if (!onGuardExport()) return;
    if (!sortedEntries.length) {
      onNotify('No rows match your current filter to export.', 'bad');
      return;
    }
    setExportBusy('excel');
    try {
      const fn = await exportPosSalesExcel({
        rows: sortedEntries.map((e) => e.row),
        batchById,
        currency,
        filterSummary: filterDescription,
        fileStamp,
      });
      onLogExport('Exported POS Sales Ledger (Excel)', `${fn} · ${sortedEntries.length} rows`);
      onNotify(`Downloaded ${fn}`, 'ok');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Excel export failed.', 'bad');
    } finally {
      setExportBusy(null);
    }
  };

  const handleExportPdf = async () => {
    if (!onGuardExport()) return;
    if (!sortedEntries.length) {
      onNotify('No rows match your current filter to export.', 'bad');
      return;
    }
    setExportBusy('pdf');
    try {
      const fn = await exportPosSalesPdf({
        appName,
        logoSrc,
        rows: sortedEntries.map((e) => e.row),
        batchById,
        currency,
        filterSummary: filterDescription,
        fileStamp,
      });
      onLogExport('Exported POS Sales Ledger (PDF)', `${fn} · ${sortedEntries.length} rows`);
      onNotify(`Downloaded ${fn}`, 'ok');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'PDF export failed.', 'bad');
    } finally {
      setExportBusy(null);
    }
  };

  const toggleRowSelected = (idx: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const allOnPageSelected =
    pageEntries.length > 0 && pageEntries.every((e) => selectedIndices.has(e.idx));

  const toggleSelectAllPage = () => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        pageEntries.forEach((e) => next.delete(e.idx));
      } else {
        pageEntries.forEach((e) => next.add(e.idx));
      }
      return next;
    });
  };

  const pageNumbers = useMemo(() => {
    const pages: Array<number | 'ellipsis'> = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (safePage > 3) pages.push('ellipsis');
    for (let p = Math.max(2, safePage - 1); p <= Math.min(totalPages - 1, safePage + 1); p++) {
      pages.push(p);
    }
    if (safePage < totalPages - 2) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [totalPages, safePage]);

  return (
    <section className="max-w-[1400px] mx-auto px-4 py-5 pb-16 space-y-4">
      {/* Header & Sync/Link Bar */}
      <div className="oh-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-lg font-bold tracking-tight flex items-center gap-2">
              <FileText className="w-5 h-5 text-[var(--accent)]" />
              <span>POS Sales Ledger (CRUD &amp; Exports)</span>
            </h1>
            <span className="text-xs text-[var(--muted)]">
              Live-synced with POS Counter &amp; POS Sales Import ({sales.length} total rows)
            </span>
          </div>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            Manage timed Own POS Counter records alongside external POS imports (which have no time of sales), filter by date, paginate, and export to PDF or Excel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenPosTab && (
            <button
              type="button"
              onClick={onOpenPosTab}
              className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ScanBarcode className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>POS Counter</span>
            </button>
          )}
          {onOpenVendingTab && (
            <button
              type="button"
              onClick={onOpenVendingTab}
              className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
              title="Open POS Sales Import & Batch Setup"
            >
              <Store className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>POS Sales Import ({posImportBatches.length} batches)</span>
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={handleSyncWithCatalogAndImport}
              className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
              title="Sync & link POS sales rows with Master Catalog & POS Import mappings"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Sync Catalog &amp; Import</span>
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={openCreateModal}
              className="px-3.5 py-2 rounded-lg oh-btn-primary text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ New POS Sale</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="oh-panel rounded-xl p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
            Filtered Records
          </div>
          <div className="text-xl font-bold mt-0.5 tabular-nums">{kpiStats.totalCount}</div>
          <div className="text-[11px] text-[var(--muted)] mt-0.5">
            Own POS (Timed): <strong>{kpiStats.ownCount}</strong> · Imported: <strong>{kpiStats.importedCount}</strong>
          </div>
        </div>
        <div className="oh-panel rounded-xl p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
            Net Units Sold
          </div>
          <div className="text-xl font-bold mt-0.5 tabular-nums">{kpiStats.netUnits}</div>
          <div className="text-[11px] text-[var(--muted)] mt-0.5">
            Returns: <strong>{kpiStats.returnCount}</strong> · Voids: <strong>{kpiStats.voidCount}</strong>
          </div>
        </div>
        <div className="oh-panel rounded-xl p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
            Net Sales Revenue
          </div>
          <div className="text-xl font-bold text-[var(--accent)] mt-0.5 tabular-nums">
            {currency} {fmtMoney(kpiStats.netSales)}
          </div>
          <div className="text-[11px] text-[var(--muted)] mt-0.5">
            Est. Gross Profit: <strong>{currency} {fmtMoney(kpiStats.grossProfit)}</strong>
          </div>
        </div>
        <div className="oh-panel rounded-xl p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
            Payment Split
          </div>
          <div className="text-sm font-bold mt-1 tabular-nums">
            Cash: {currency} {fmtMoney(kpiStats.cashSales)}
          </div>
          <div className="text-[11px] text-[var(--muted)] mt-0.5 tabular-nums">
            QR / Card / Other: <strong>{currency} {fmtMoney(kpiStats.cashlessSales)}</strong>
          </div>
        </div>
      </div>

      {/* Filters, Date Select & Export Bar */}
      <div className="oh-panel rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Source Scope Segmented Switch */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-[var(--muted)] mr-1 inline-flex items-center gap-1">
              <Filter className="w-3.5 h-3.5" /> Source:
            </span>
            {(
              [
                { id: 'own', label: `Own POS (Timed) (${ownRowsTotal})` },
                { id: 'imported', label: `Imported Other POS (${importedRowsTotal})` },
                { id: 'all', label: `All POS Sales (${sales.length})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSourceScope(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  sourceScope === opt.id ? 'oh-btn-primary' : 'oh-btn-alt'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Export PDF & Excel */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canExport || exportBusy !== null || sortedEntries.length === 0}
              onClick={() => void handleExportExcel()}
              className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--ok)]" />
              <span>{exportBusy === 'excel' ? 'Exporting…' : 'Export Excel (.xlsx)'}</span>
            </button>
            <button
              type="button"
              disabled={!canExport || exportBusy !== null || sortedEntries.length === 0}
              onClick={() => void handleExportPdf()}
              className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportBusy === 'pdf' ? 'Generating PDF…' : 'Export PDF (.pdf)'}</span>
            </button>
          </div>
        </div>

        {/* Date Selector & Quick Presets */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--line)]">
          <span className="text-xs font-semibold text-[var(--muted)] inline-flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" /> Date:
          </span>
          {(
            [
              { id: 'all', label: 'All Dates' },
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: 'last7', label: 'Last 7 Days' },
              { id: 'thisMonth', label: 'This Month' },
              { id: 'lastMonth', label: 'Last Month' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setExactDate('');
                setDatePreset(p.id);
                setDateFrom('');
                setDateTo('');
              }}
              className={`px-2.5 py-1 rounded-md text-xs cursor-pointer ${
                !exactDate && datePreset === p.id ? 'oh-btn-primary' : 'oh-btn-alt'
              }`}
            >
              {p.label}
            </button>
          ))}

          <div className="flex flex-wrap items-center gap-1.5 ml-auto">
            <label className="text-xs text-[var(--muted)] flex items-center gap-1">
              Single Date
              <input
                type="date"
                value={exactDate}
                onChange={(e) => {
                  setExactDate(e.target.value);
                  if (e.target.value) setDatePreset('custom');
                }}
                className="px-2 py-1 rounded-md oh-field text-xs"
              />
            </label>
            <label className="text-xs text-[var(--muted)] flex items-center gap-1">
              From
              <input
                type="date"
                value={exactDate ? '' : dateFrom}
                onChange={(e) => {
                  setExactDate('');
                  setDatePreset('custom');
                  setDateFrom(e.target.value);
                }}
                className="px-2 py-1 rounded-md oh-field text-xs"
              />
            </label>
            <label className="text-xs text-[var(--muted)] flex items-center gap-1">
              To
              <input
                type="date"
                value={exactDate ? '' : dateTo}
                onChange={(e) => {
                  setExactDate('');
                  setDatePreset('custom');
                  setDateTo(e.target.value);
                }}
                className="px-2 py-1 rounded-md oh-field text-xs"
              />
            </label>
          </div>
        </div>

        {/* Attribute Filters & Search */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 pt-2 border-t border-[var(--line)]">
          <div className="lg:col-span-2 relative">
            <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search product, barcode, ref, counter, notes…"
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg oh-field text-xs"
            />
          </div>

          <select
            value={counterFilter}
            onChange={(e) => setCounterFilter(e.target.value)}
            aria-label="Filter by counter"
            className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
          >
            <option value="__ALL__">All Counters ({counters.length})</option>
            {counters.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
            aria-label="Filter by payment method"
            className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
          >
            <option value="__ALL__">All Payments ({paymentMethods.length})</option>
            {paymentMethods.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            aria-label="Filter by status or timestamp"
            className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
          >
            <option value="all">All Status &amp; Time</option>
            <option value="completed">Completed Sales Only</option>
            <option value="return">Returns / Refunds Only</option>
            <option value="void">Voided Only</option>
            <option value="timed">Has Time Recorded</option>
            <option value="no_time">No Time (External POS)</option>
          </select>

          <div className="flex gap-1.5">
            <select
              value={batchFilter}
              onChange={(e) => setBatchFilter(e.target.value)}
              aria-label="Filter by POS Import Batch"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg oh-field text-xs"
            >
              <option value="__ALL__">All Batches / Refs</option>
              <option value="__OWN_POS__">Own POS Counter Receipts</option>
              {posImportBatches.map((b) => (
                <option key={b.id} value={b.id}>
                  Import: {b.fileName} ({b.rowCount})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleResetFilters}
              title="Reset all filters"
              className="px-2.5 py-1.5 rounded-lg oh-btn-alt text-xs shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Sync Banner when selected rows exist */}
      {canDelete && selectedIndices.size > 0 && (
        <div className="oh-panel rounded-xl px-4 py-2.5 bg-[var(--warnbg)] border-[var(--warn)]/40 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold">
            {selectedIndices.size} row(s) selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIndices(new Set())}
              className="px-2.5 py-1 rounded-md oh-btn-alt text-xs cursor-pointer"
            >
              Clear selection
            </button>
            <button
              type="button"
              onClick={() => {
                if (!onGuardDelete(`void or delete ${selectedIndices.size} POS sale row(s)`)) return;
                setDeleteTarget({
                  indices: Array.from(selectedIndices),
                  label: `${selectedIndices.size} selected POS sale row(s)`,
                });
              }}
              className="px-3 py-1 rounded-md oh-btn-danger text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Void / Delete Selected</span>
            </button>
          </div>
        </div>
      )}

      {/* Main CRUD Table */}
      <div className="oh-panel rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse tabular-nums">
            <thead className="bg-[var(--accent2)] text-white text-left">
              <tr>
                {canDelete && (
                  <th className="py-2.5 px-3 w-8">
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllPage}
                      aria-label="Select all rows on page"
                      className="cursor-pointer"
                    />
                  </th>
                )}
                <SortTh
                  label="Date & Time"
                  colKey="datetime"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  className="py-2.5 px-3"
                />
                <SortTh
                  label="Source / Ref"
                  colKey="source"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  className="py-2.5 px-3"
                />
                <SortTh
                  label="Counter"
                  colKey="counter"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  className="py-2.5 px-3"
                />
                <SortTh
                  label="Product"
                  colKey="product"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  className="py-2.5 px-3"
                />
                <SortTh
                  label="Qty"
                  colKey="qty"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  defaultDir="desc"
                  align="right"
                  className="py-2.5 px-3"
                />
                <SortTh
                  label={`Unit Price (${currency})`}
                  colKey="price"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  defaultDir="desc"
                  align="right"
                  className="py-2.5 px-3"
                />
                <SortTh
                  label={`Net Sales (${currency})`}
                  colKey="sales"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  defaultDir="desc"
                  align="right"
                  className="py-2.5 px-3"
                />
                <SortTh
                  label="Payment"
                  colKey="payment"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  className="py-2.5 px-3"
                />
                <SortTh
                  label="Status"
                  colKey="status"
                  sort={sortState}
                  onSort={(k, d) => setSortState((c) => toggleSortState(c, k, d))}
                  className="py-2.5 px-3"
                />
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {pageEntries.length === 0 ? (
                <tr>
                  <td
                    colSpan={canDelete ? 11 : 10}
                    className="py-12 px-4 text-center text-[var(--muted)]"
                  >
                    <div className="space-y-2 max-w-md mx-auto">
                      <p className="font-semibold text-[var(--ink)]">
                        {sales.length === 0
                          ? 'No POS sales recorded yet.'
                          : sourceScope === 'own' && ownRowsTotal === 0 && importedRowsTotal > 0
                            ? 'No Own POS Counter sales recorded yet.'
                            : 'No POS sales match your current filters.'}
                      </p>
                      <p className="text-xs">
                        {sourceScope === 'own' && ownRowsTotal === 0 && importedRowsTotal > 0
                          ? `You have ${importedRowsTotal} imported external POS row(s). Switch Source to "Imported Other POS" or "All POS Sales", or create a new Own POS sale.`
                          : 'Try clearing filters, or ring up sales in POS Counter / import files in POS Sales Import.'}
                      </p>
                      <div className="flex flex-wrap justify-center gap-2 pt-1">
                        {sourceScope === 'own' && importedRowsTotal > 0 && (
                          <button
                            type="button"
                            onClick={() => setSourceScope('all')}
                            className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                          >
                            Show All POS Sales ({sales.length})
                          </button>
                        )}
                        {onOpenVendingTab && (
                          <button
                            type="button"
                            onClick={onOpenVendingTab}
                            className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                          >
                            Go to POS Sales Import
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={openCreateModal}
                            className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                          >
                            + New POS Sale
                          </button>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                pageEntries.map(({ row, idx }) => {
                  const t = resolveSaleRowTime(row);
                  const own = isOwnPosSaleRow(row);
                  const voided = isFailedSale(row) && !row.refunded;
                  const ret = isReturnSale(row);
                  const net = voided ? 0 : round2(row.sales || 0);
                  const batchLabel = resolveSaleBatchLabel(row, batchById);
                  const catalogMatch = matchCatalogProductForVendingName(
                    row.productClean || row.productRaw,
                    vendingData.mappings || {},
                    products,
                    catalogIndex,
                    { barcode: row.barcode, skuCode: row.skuCode },
                  )?.product;

                  return (
                    <tr
                      key={`${row.rowHash || idx}-${idx}`}
                      className={`border-b border-[var(--line)] hover:bg-[var(--field)]/60 ${
                        voided
                          ? 'bg-[var(--badbg)]/45 opacity-80'
                          : ret
                            ? 'bg-[var(--warnbg)]/45'
                            : ''
                      }`}
                    >
                      {canDelete && (
                        <td className="py-2 px-3">
                          <input
                            type="checkbox"
                            checked={selectedIndices.has(idx)}
                            onChange={() => toggleRowSelected(idx)}
                            aria-label={`Select row ${idx + 1}`}
                            className="cursor-pointer"
                          />
                        </td>
                      )}
                      <td className="py-2 px-3 whitespace-nowrap">
                        <div className="font-mono-num font-semibold">{row.dateIso || '—'}</div>
                        {t.source !== 'none' ? (
                          <div className="text-[11px] text-[var(--ok)] font-mono-num inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            <span>{t.time}</span>
                          </div>
                        ) : (
                          <span className="inline-block text-[10px] px-1.5 py-0.5 rounded bg-[var(--field)] text-[var(--muted)] border border-[var(--line)]">
                            No time (Other POS)
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 max-w-[180px]">
                        <div className="flex items-center gap-1">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              own
                                ? 'bg-[var(--okbg)] text-[var(--ok)]'
                                : 'bg-[var(--field)] text-[var(--muted)] border border-[var(--line)]'
                            }`}
                          >
                            {own ? 'Own POS' : 'Imported'}
                          </span>
                        </div>
                        <div
                          className="text-[11px] text-[var(--muted)] truncate mt-0.5"
                          title={batchLabel}
                        >
                          {batchLabel}
                        </div>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">{row.machine || '—'}</td>
                      <td className="py-2 px-3 max-w-[260px]">
                        <div className="font-semibold text-[var(--ink)] truncate" title={row.productClean || row.productRaw}>
                          {row.productClean || row.productRaw}
                        </div>
                        <div className="text-[11px] text-[var(--muted)] flex flex-wrap items-center gap-1.5 mt-0.5">
                          {(row.barcode || catalogMatch?.barcode) && (
                            <span className="font-mono-num">
                              {row.barcode || catalogMatch?.barcode}
                            </span>
                          )}
                          {(row.posCategory || catalogMatch?.subCategory) && (
                            <span>· {row.posCategory || catalogMatch?.subCategory}</span>
                          )}
                          {catalogMatch ? (
                            <span
                              className="inline-flex items-center gap-0.5 text-[var(--ok)]"
                              title={`Linked to catalog SKU #${catalogMatch.id}: ${catalogMatch.name}`}
                            >
                              <Link2 className="w-3 h-3" /> Linked
                            </span>
                          ) : (
                            <span className="text-[var(--warn)]">Unlinked</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-semibold">{row.qty}</td>
                      <td className="py-2 px-3 text-right">{fmtMoney(row.price || 0)}</td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          voided
                            ? 'line-through text-[var(--muted)]'
                            : net < 0
                              ? 'text-[var(--bad)]'
                              : 'text-[var(--ink)]'
                        }`}
                      >
                        {fmtMoney(net)}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">{row.payment || '—'}</td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            voided
                              ? 'bg-[var(--badbg)] text-[var(--bad)]'
                              : ret
                                ? 'bg-[var(--warnbg)] text-[var(--warn)]'
                                : 'bg-[var(--okbg)] text-[var(--ok)]'
                          }`}
                        >
                          {row.isVoid ? 'Void' : ret ? 'Return' : row.status || 'Completed'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setViewTarget({ row, idx })}
                            title="Inspect details"
                            className="p-1.5 rounded-md oh-btn-alt cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => openEditModal(row, idx)}
                              title="Edit row (including date & time)"
                              className="p-1.5 rounded-md oh-btn-alt cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => {
                                if (
                                  !onGuardDelete(
                                    `void or delete ${row.productClean || row.productRaw} (${row.dateIso})`,
                                  )
                                )
                                  return;
                                setDeleteTarget({
                                  indices: [idx],
                                  label: `${row.productClean || row.productRaw} (${row.dateIso})`,
                                });
                              }}
                              title="Void or delete row"
                              className="p-1.5 rounded-md oh-btn-danger cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-[var(--line)] bg-[var(--field)]/40 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
            <span>
              Showing{' '}
              <strong>
                {totalRows === 0 ? 0 : (safePage - 1) * pageSize + 1}–
                {Math.min(safePage * pageSize, totalRows)}
              </strong>{' '}
              of <strong>{totalRows}</strong> row(s)
            </span>
            <label className="inline-flex items-center gap-1.5 ml-2">
              Rows/page
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value) || 25)}
                className="px-2 py-1 rounded-md oh-field text-xs"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage(1)}
              className="px-2 py-1 rounded-md oh-btn-alt text-xs cursor-pointer disabled:opacity-40"
            >
              First
            </button>
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded-md oh-btn-alt text-xs cursor-pointer disabled:opacity-40"
            >
              Prev
            </button>
            {pageNumbers.map((pn, i) =>
              pn === 'ellipsis' ? (
                <span key={`el-${i}`} className="px-1.5 text-[var(--muted)]">
                  …
                </span>
              ) : (
                <button
                  key={pn}
                  type="button"
                  onClick={() => setPage(pn)}
                  className={`min-w-[28px] px-2 py-1 rounded-md text-xs cursor-pointer ${
                    pn === safePage ? 'oh-btn-primary font-semibold' : 'oh-btn-alt'
                  }`}
                >
                  {pn}
                </button>
              ),
            )}
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded-md oh-btn-alt text-xs cursor-pointer disabled:opacity-40"
            >
              Next
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage(totalPages)}
              className="px-2 py-1 rounded-md oh-btn-alt text-xs cursor-pointer disabled:opacity-40"
            >
              Last
            </button>
          </div>
        </div>
      </div>

      {/* Inspect Details Modal */}
      {viewTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="oh-panel rounded-2xl max-w-lg w-full p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold">POS Sale Record Details</h2>
              <button
                type="button"
                onClick={() => setViewTarget(null)}
                className="p-1.5 rounded-lg oh-btn-alt cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {(() => {
              const r = viewTarget.row;
              const t = resolveSaleRowTime(r);
              const own = isOwnPosSaleRow(r);
              const batchLabel = resolveSaleBatchLabel(r, batchById);
              return (
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-lg bg-[var(--field)]">
                    <div className="text-[var(--muted)]">Date &amp; Time</div>
                    <div className="font-semibold mt-0.5">
                      {r.dateIso} · {t.source === 'none' ? 'No time (External POS)' : t.time}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--field)]">
                    <div className="text-[var(--muted)]">Source &amp; Ref / Batch</div>
                    <div className="font-semibold mt-0.5 break-all">
                      {own ? 'Own POS' : 'Imported POS'} · {batchLabel}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--field)] col-span-2">
                    <div className="text-[var(--muted)]">Product &amp; Identifiers</div>
                    <div className="font-semibold mt-0.5">{r.productClean || r.productRaw}</div>
                    <div className="text-[var(--muted)] mt-0.5">
                      Barcode: {r.barcode || '—'} · SKU: {r.skuCode || '—'} · Category: {r.posCategory || '—'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--field)]">
                    <div className="text-[var(--muted)]">Quantity &amp; Unit Price</div>
                    <div className="font-semibold mt-0.5">
                      {r.qty} × {currency} {fmtMoney(r.price || 0)}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--field)]">
                    <div className="text-[var(--muted)]">Net Sales / Cost</div>
                    <div className="font-semibold mt-0.5">
                      {currency} {fmtMoney(r.sales || 0)} (Cost {currency} {fmtMoney(r.machineCost || 0)})
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--field)]">
                    <div className="text-[var(--muted)]">Counter &amp; Payment</div>
                    <div className="font-semibold mt-0.5">
                      {r.machine || '—'} · {r.payment || '—'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--field)]">
                    <div className="text-[var(--muted)]">Status &amp; Price Source</div>
                    <div className="font-semibold mt-0.5">
                      {r.isVoid ? 'Void' : isReturnSale(r) ? 'Return' : r.status || 'Completed'} ({r.priceSource || 'pos'})
                    </div>
                  </div>
                  {r.notes && (
                    <div className="p-2.5 rounded-lg bg-[var(--field)] col-span-2">
                      <div className="text-[var(--muted)]">Notes</div>
                      <div className="mt-0.5">{r.notes}</div>
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="flex justify-end gap-2 pt-2">
              {onOpenVendingTab && !isOwnPosSaleRow(viewTarget.row) && (
                <button
                  type="button"
                  onClick={() => {
                    setViewTarget(null);
                    onOpenVendingTab();
                  }}
                  className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer inline-flex items-center gap-1"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  <span>Open POS Sales Import</span>
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  onClick={() => {
                    const target = viewTarget;
                    setViewTarget(null);
                    openEditModal(target.row, target.idx);
                  }}
                  className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                >
                  Edit Record
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewTarget(null)}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Modal */}
      {formModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSaveForm}
            className="oh-panel rounded-2xl max-w-2xl w-full p-5 space-y-3.5 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold">
                {formModal.editIndex !== null ? 'Edit POS Sale Record' : 'New Own POS Sale Record'}
              </h2>
              <button
                type="button"
                onClick={() => setFormModal(null)}
                className="p-1.5 rounded-lg oh-btn-alt cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Catalog Link Picker */}
            <div>
              <label className="block text-xs font-semibold mb-1">
                Link Master Catalog Product (optional — auto-fills price, barcode &amp; cost)
              </label>
              <CatalogProductPicker
                products={products}
                selectedId={formModal.productId}
                queryHint={formModal.productName}
                onSelect={(prod) => {
                  if (prod) handleSelectCatalogProductInForm(prod);
                  else setFormModal({ ...formModal, productId: null });
                }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block sm:col-span-2">
                <span className="font-semibold">Product Name *</span>
                <input
                  type="text"
                  required
                  value={formModal.productName}
                  onChange={(e) => setFormModal({ ...formModal, productName: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  placeholder="e.g. Mineral Water 600ml"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Date *</span>
                <input
                  type="date"
                  required
                  value={formModal.dateIso}
                  onChange={(e) => setFormModal({ ...formModal, dateIso: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Time of Sale (HH:MM:SS)</span>
                <div className="mt-1 flex gap-1.5">
                  <input
                    type="time"
                    step={1}
                    value={formModal.timeStr}
                    onChange={(e) => setFormModal({ ...formModal, timeStr: e.target.value })}
                    className="flex-1 px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setFormModal({
                        ...formModal,
                        timeStr: new Date().toTimeString().slice(0, 8),
                      })
                    }
                    className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                  >
                    Now
                  </button>
                </div>
              </label>

              <label className="block">
                <span className="font-semibold">Counter / Outlet</span>
                <input
                  type="text"
                  value={formModal.machine}
                  onChange={(e) => setFormModal({ ...formModal, machine: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Payment Method</span>
                <select
                  value={formModal.payment}
                  onChange={(e) => setFormModal({ ...formModal, payment: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                >
                  <option value="Cash">Cash</option>
                  <option value="DuitNow QR">DuitNow QR</option>
                  <option value="Card">Card</option>
                  <option value="Touch 'n Go eWallet">Touch 'n Go eWallet</option>
                  <option value="Other">Other</option>
                </select>
              </label>

              <label className="block">
                <span className="font-semibold">Quantity *</span>
                <input
                  type="number"
                  step="any"
                  required
                  value={formModal.qty}
                  onChange={(e) =>
                    setFormModal(recalcFormSales(formModal, { qty: e.target.value }))
                  }
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Unit Price ({currency})</span>
                <input
                  type="number"
                  step="0.01"
                  value={formModal.price}
                  onChange={(e) =>
                    setFormModal(recalcFormSales(formModal, { price: e.target.value }))
                  }
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Discount ({currency})</span>
                <input
                  type="number"
                  step="0.01"
                  value={formModal.discount}
                  onChange={(e) =>
                    setFormModal(recalcFormSales(formModal, { discount: e.target.value }))
                  }
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Net Sales Amount ({currency}) *</span>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={formModal.sales}
                  onChange={(e) => setFormModal({ ...formModal, sales: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs font-semibold"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Total Cost ({currency})</span>
                <input
                  type="number"
                  step="0.01"
                  value={formModal.machineCost}
                  onChange={(e) => setFormModal({ ...formModal, machineCost: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Source Type</span>
                <select
                  value={formModal.sourceType}
                  onChange={(e) =>
                    setFormModal({
                      ...formModal,
                      sourceType: e.target.value as 'pos_counter' | 'imported',
                    })
                  }
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                >
                  <option value="pos_counter">Own POS Counter</option>
                  <option value="imported">Imported POS (External)</option>
                </select>
              </label>

              <label className="block">
                <span className="font-semibold">Barcode</span>
                <input
                  type="text"
                  value={formModal.barcode}
                  onChange={(e) => setFormModal({ ...formModal, barcode: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </label>

              <label className="block">
                <span className="font-semibold">Receipt / Batch Ref</span>
                <input
                  type="text"
                  value={formModal.importBatchId}
                  onChange={(e) => setFormModal({ ...formModal, importBatchId: e.target.value })}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                />
              </label>

              <div className="sm:col-span-2 flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formModal.isReturn}
                    onChange={(e) => {
                      const isRet = e.target.checked;
                      const qtyAbs = Math.abs(Number(formModal.qty) || 1);
                      setFormModal(
                        recalcFormSales(formModal, {
                          isReturn: isRet,
                          isVoid: isRet ? false : formModal.isVoid,
                          qty: String(isRet ? -qtyAbs : qtyAbs),
                          status: isRet ? 'Return' : 'Completed',
                        }),
                      );
                    }}
                  />
                  <span>Customer Return / Refund</span>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formModal.isVoid}
                    onChange={(e) => {
                      const isV = e.target.checked;
                      setFormModal(
                        recalcFormSales(formModal, {
                          isVoid: isV,
                          isReturn: isV ? false : formModal.isReturn,
                          status: isV ? 'Void' : 'Completed',
                        }),
                      );
                    }}
                  />
                  <span>Mark Void (Zero Sales &amp; Keep Stock)</span>
                </label>
              </div>

              <label className="block sm:col-span-2">
                <span className="font-semibold">Notes</span>
                <input
                  type="text"
                  value={formModal.notes}
                  onChange={(e) => setFormModal({ ...formModal, notes: e.target.value })}
                  placeholder="Optional reason, cashier remark, or adjustment note"
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={() => setFormModal(null)}
                className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg oh-btn-primary text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{formModal.editIndex !== null ? 'Save Changes' : 'Save POS Sale'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Void / Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="oh-panel rounded-2xl max-w-md w-full p-5 space-y-3 shadow-2xl">
            <h2 className="font-display text-base font-bold">Void or Delete POS Sale?</h2>
            <p className="text-xs text-[var(--muted)]">
              Selected: <strong>{deleteTarget.label}</strong>
            </p>
            <p className="text-xs text-[var(--muted)]">
              Choose <strong>Mark Void</strong> to set sales to {currency} 0.00 and restore Shelf Stock while keeping an audit record, or <strong>Delete Permanently</strong> to remove the row(s).
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDeleteAction('void')}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs font-semibold cursor-pointer"
              >
                Mark Void (Keep Record)
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDeleteAction('delete')}
                className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs font-semibold cursor-pointer"
              >
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
