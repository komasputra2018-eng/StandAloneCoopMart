import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Upload,
  Plus,
  Trash2,
  ZoomIn,
  X,
  RotateCcw,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  GitBranch,
  ChevronDown,
  ChevronRight,
  Search,
} from 'lucide-react';
import type {
  BrandRule,
  CatalogProduct,
  CatalogProductInput,
  MemoryItem,
  ProductSubCategory,
  ReceiptHeader,
  ReceiptItem,
  ReceiptItemBreakdown,
  ReceiptRecord,
  UomUnit,
} from '../types/app';
import { CatalogProductPicker } from './CatalogProductPicker';
import { ItemBreakdownModal } from './ItemBreakdownModal';
import {
  ALL_SUBCATEGORIES_BY_GROUP,
  RETAIL_DEPARTMENTS,
  UOM_OPTIONS,
  groupForSubCategory,
  normalizeUom,
} from '../services/retailTaxonomy';
import {
  computeStockReconciliation,
  formatCatalogProductLabel,
} from '../services/stockCore';
import { aiSample } from '../services/ai';
import {
  AI_ERR_TEXT,
  RECEIPT_FIELDS,
  RECEIPT_PROMPT,
  applyMem,
  blankReceipt,
  breakdownAllocatedUnits,
  breakdownTargetUnits,
  costPerUnit,
  dedupeRedundantBrands,
  deriveBrandRuleFromItem,
  exportReceiptsFile,
  findRedundantBrandIndices,
  fmtCost,
  fmtUnits,
  formatBreakdownProductName,
  guessBrand,
  guessPack,
  guessSizeWeight,
  hasBreakdown,
  hasItem,
  isReceiptEmpty,
  loadBrands,
  loadDismissedBrands,
  loadMemory,
  memRemember,
  mergeBrandsFromReceipts,
  missingPacks,
  newReceiptItem,
  normBrandText,
  normalizeAiReceipt,
  packCandidates,
  packOK,
  prepareImageFile,
  preparePdfFile,
  runReceiptChecks,
  saveBrands,
  saveDismissedBrands,
  saveMemory,
  sortedUsableReceipts,
  stitchDisplayUrls,
  totalUnits,
} from '../services/receiptLogic';
import {
  fmtMoney,
  longDate,
  lsGet,
  lsSet,
} from '../services/storage';

interface ReceiptsTabProps {
  receipts: ReceiptRecord[];
  setReceipts: React.Dispatch<React.SetStateAction<ReceiptRecord[]>>;
  aiReady: boolean;
  onRefreshAiStatus?: () => Promise<boolean> | void;
  currency: string;
  logoSrc: string;
  restoredCount: number;
  canEdit: boolean;
  canExport: boolean;
  canDelete: boolean;
  onGuardExport: () => boolean;
  onGuardDelete: (detail: string) => boolean;
  onLogData: (action: string, detail: string, status?: 'SUCCESS' | 'WARNING') => void;
  onLogExport: (action: string, detail: string) => void;
  settingsEpoch: number;
  syncInfo?: {
    status: 'idle' | 'pending' | 'syncing' | 'synced' | 'error';
    count: number;
    detail: string;
    updatedAt?: string;
  };
  onRetrySync?: () => void;
  products?: CatalogProduct[];
  canManageProducts?: boolean;
  onCreateCatalogProduct?: (input: CatalogProductInput) => Promise<CatalogProduct>;
  onOpenProductsTab?: () => void;
}

export const ReceiptsTab: React.FC<ReceiptsTabProps> = ({
  receipts,
  setReceipts,
  aiReady,
  onRefreshAiStatus,
  currency,
  logoSrc,
  restoredCount,
  canEdit,
  canExport,
  canDelete,
  onGuardExport,
  onGuardDelete,
  onLogData,
  onLogExport,
  settingsEpoch,
  syncInfo,
  onRetrySync,
  products = [],
  canManageProducts = false,
  onCreateCatalogProduct,
  onOpenProductsTab,
}) => {
  const [company, setCompany] = useState(() => lsGet('rc_company') || '');
  const [reportTitle, setReportTitle] = useState(
    () => lsGet('rc_title') || 'Supplier Receipts',
  );
  const [brands, setBrands] = useState<BrandRule[]>(() => loadBrands());
  const [memory, setMemory] = useState<Record<string, MemoryItem>>(() =>
    loadMemory(),
  );

  const [joinDrop, setJoinDrop] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [status, setStatus] = useState('');
  const [showRestored, setShowRestored] = useState(restoredCount > 0);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [breakdownTarget, setBreakdownTarget] = useState<{
    receiptId: number;
    itemIdx: number;
  } | null>(null);
  const [missingGateKind, setMissingGateKind] = useState<'xlsx' | 'csv' | null>(
    null,
  );
  const [clearArmed, setClearArmed] = useState(false);
  const [clearMonthArmed, setClearMonthArmed] = useState(false);

  // Brand manager state
  const [dismissedBrands, setDismissedBrands] = useState<Set<string>>(() =>
    loadDismissedBrands(),
  );
  const [brandFilter, setBrandFilter] = useState('');
  const [newBrandK, setNewBrandK] = useState('');
  const [newBrandN, setNewBrandN] = useState('');
  const [brandPaste, setBrandPaste] = useState('');
  const [brandMsg, setBrandMsg] = useState('');
  const [resetBrandsArmed, setResetBrandsArmed] = useState(false);

  // Quick-create catalog product modal state
  const [quickCreateModal, setQuickCreateModal] = useState<{
    receiptId: number;
    itemIdx: number;
    name: string;
    sizeLabel: string;
    brand: string;
    subCategory: ProductSubCategory;
    uom: UomUnit;
    defaultPack: string;
    sellingPrice: string;
    barcode: string;
    supplierAlias: string;
    saving: boolean;
    error: string;
  } | null>(null);

  // Join confirmation per card id
  const [joinArmedId, setJoinArmedId] = useState<number | null>(null);

  // Sorting state for receipt cards and all tables
  type SortDir = 'asc' | 'desc';
  type ReceiptSortMode =
    | 'added'
    | 'date_desc'
    | 'date_asc'
    | 'supplier_asc'
    | 'total_desc'
    | 'total_asc'
    | 'review';
  type BrandSortKey = 'orig' | 'k' | 'n';
  type ItemSortKey =
    | 'orig'
    | 'catalog'
    | 'code'
    | 'name'
    | 'size'
    | 'brand'
    | 'desc'
    | 'uom'
    | 'qty'
    | 'unit'
    | 'pack'
    | 'totalUnits'
    | 'costPerUnit'
    | 'amount';

  const [receiptSort, setReceiptSort] = useState<ReceiptSortMode>('added');
  const [receiptMonthFilter, setReceiptMonthFilter] = useState<string>('ALL');
  const [receiptSearch, setReceiptSearch] = useState<string>('');
  const [collapsedIds, setCollapsedIds] = useState<Record<number, boolean>>({});
  const [brandSort, setBrandSort] = useState<{ key: BrandSortKey; dir: SortDir }>({
    key: 'orig',
    dir: 'asc',
  });
  const [itemSorts, setItemSorts] = useState<
    Record<number, { key: ItemSortKey; dir: SortDir }>
  >({});

  const cmpText = (a: string | null | undefined, b: string | null | undefined) =>
    String(a || '').localeCompare(String(b || ''), undefined, {
      numeric: true,
      sensitivity: 'base',
    });

  const cmpNum = (a: number | null | undefined, b: number | null | undefined) => {
    const na = a == null || !Number.isFinite(a) ? -Infinity : a;
    const nb = b == null || !Number.isFinite(b) ? -Infinity : b;
    return na - nb;
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const nextIdRef = useRef<number>(
    Math.max(1, ...receipts.map((r) => r.id + 1)),
  );
  const abortMapRef = useRef<Map<number, AbortController>>(new Map());
  const queueRef = useRef<{ id: number; deep: boolean; record?: ReceiptRecord }[]>([]);
  const runningRef = useRef(0);

  useEffect(() => {
    if (restoredCount > 0) setShowRestored(true);
  }, [restoredCount]);

  useEffect(() => {
    setBrands(loadBrands());
    setDismissedBrands(loadDismissedBrands());
    setMemory(loadMemory());
    setCompany(lsGet('rc_company') || '');
    setReportTitle(lsGet('rc_title') || 'Supplier Receipts');
  }, [settingsEpoch]);

  useEffect(() => {
    nextIdRef.current = Math.max(
      nextIdRef.current,
      ...receipts.map((r) => r.id + 1),
    );
  }, [receipts]);

  // Queue processing for AI reading
  const receiptsRef = useRef(receipts);
  receiptsRef.current = receipts;
  const brandsRef = useRef(brands);
  brandsRef.current = brands;
  const dismissedBrandsRef = useRef(dismissedBrands);
  dismissedBrandsRef.current = dismissedBrands;
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  const productsRef = useRef(products);
  productsRef.current = products;
  const focusedReceiptBrandRef = useRef(false);
  const editingBrandRuleRef = useRef<{ origIx: number; k: string; n: string } | null>(null);

  // Automatically load brands from receipts into Brand list live (respecting dismissed rules)
  useEffect(() => {
    if (focusedReceiptBrandRef.current) return;
    const { next, addedCount } = mergeBrandsFromReceipts(
      receipts,
      brandsRef.current,
      dismissedBrandsRef.current,
    );
    if (addedCount > 0) {
      setBrands(next);
      saveBrands(next);
      reapplyBrandsToReceipts(next);
    }
  }, [receipts]);

  const resolveRecordBlobs = async (target: ReceiptRecord): Promise<Blob[]> => {
    if (target.blobs && target.blobs.length > 0) return target.blobs;
    const dataUrl = [target.full, target.thumb].find(
      (u) => typeof u === 'string' && u.startsWith('data:image/'),
    );
    if (!dataUrl) return [];
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      return blob.size > 0 ? [blob] : [];
    } catch {
      return [];
    }
  };

  const runRead = async (
    id: number,
    deep: boolean,
    snapshot?: ReceiptRecord,
  ) => {
    const target =
      snapshot || receiptsRef.current.find((x) => x.id === id);
    const blobs = target ? await resolveRecordBlobs(target) : [];
    if (!target || !blobs.length) {
      setReceipts((prev) =>
        prev.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'error',
                error: 'No receipt image was found to read. Try uploading the file again.',
              }
            : r,
        ),
      );
      return;
    }
    const ctl = new AbortController();
    abortMapRef.current.set(id, ctl);

    setReceipts((prev) =>
      prev.map((r) =>
        r.id === id ? { ...r, status: 'reading', error: '' } : r,
      ),
    );

    try {
      if (blobs.length > 10) throw { code: 'too_many_parts' };
      const raw = await aiSample.json(RECEIPT_PROMPT, {
        images: blobs,
        signal: ctl.signal,
        modelTier: deep ? 'complex' : 'default',
      });
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw { code: 'invalid_json' };
      }
      if (raw.error) {
        setReceipts((prev) =>
          prev.map((r) =>
            r.id === id
              ? {
                  ...r,
                  status: 'error',
                  error: `This does not look like a receipt (${String(raw.error)}).`,
                }
              : r,
          ),
        );
      } else {
        const norm = normalizeAiReceipt(
          raw,
          brandsRef.current,
          memoryRef.current,
          productsRef.current,
        );
        setReceipts((prev) =>
          prev.map((r) => {
            if (r.id !== id) return r;
            const keep = r.items.filter(
              (o) =>
                o.catalogProductId != null ||
                o.desc ||
                hasBreakdown(o) ||
                (o.pack != null && !o.packAuto) ||
                (o.brand && !o.brandAuto),
            );
            const mergedItems = norm.items.map((it) => {
              const o = keep.find(
                (k) =>
                  (k.catalogProductId != null &&
                    k.catalogProductId === it.catalogProductId) ||
                  (k.code && k.code === it.code) ||
                  (k.name && k.name.toLowerCase() === it.name.toLowerCase()),
              );
              if (!o) return it;
              return {
                ...it,
                catalogProductId: o.catalogProductId ?? it.catalogProductId,
                desc: o.desc || it.desc,
                size: o.size && !o.sizeAuto ? o.size : it.size,
                sizeAuto: o.size && !o.sizeAuto ? false : it.sizeAuto,
                pack: o.pack != null && !o.packAuto ? o.pack : it.pack,
                packAuto: o.pack != null && !o.packAuto ? false : it.packAuto,
                brand: o.brand && !o.brandAuto ? o.brand : it.brand,
                brandAuto: o.brand && !o.brandAuto ? false : it.brandAuto,
                breakdown: o.breakdown,
              };
            });
            return {
              ...r,
              d: norm.d,
              items: mergedItems.length ? mergedItems : [newReceiptItem()],
              status: 'done',
              error: '',
            };
          }),
        );
        onLogData(
          'Receipt read by AI',
          `${target.name}${norm.d.supplier ? ` (${norm.d.supplier})` : ''}`,
        );
      }
    } catch (e: any) {
      if (abortMapRef.current.get(id) !== ctl) return;
      const msg =
        e?.code === 'cancelled'
          ? 'Stopped. Press Retry to try again.'
          : AI_ERR_TEXT[e?.code] ||
            `Could not read this receipt${e?.message ? ` (${e.message})` : ''}. Press Retry.`;
      setReceipts((prev) =>
        prev.map((r) =>
          r.id === id ? { ...r, status: 'error', error: msg } : r,
        ),
      );
    } finally {
      if (abortMapRef.current.get(id) === ctl) {
        abortMapRef.current.delete(id);
      }
    }
  };

  const pumpQueue = () => {
    while (runningRef.current < 2 && queueRef.current.length > 0) {
      const job = queueRef.current.shift()!;
      runningRef.current++;
      runRead(job.id, job.deep, job.record).finally(() => {
        runningRef.current--;
        pumpQueue();
      });
    }
  };

  const enqueueRead = (
    id: number,
    deep = false,
    record?: ReceiptRecord,
  ) => {
    if (queueRef.current.some((x) => x.id === id) || abortMapRef.current.has(id)) {
      return;
    }
    queueRef.current.push({ id, deep, record });
    setReceipts((prev) =>
      prev.map((r) =>
        r.id === id ? { ...r, status: 'reading', error: '' } : r,
      ),
    );
    pumpQueue();
  };

  const handleRetryReceipt = async (r: ReceiptRecord) => {
    if (!canEdit) return;
    // Clear any stale queued job or stalled controller for this record
    queueRef.current = queueRef.current.filter((x) => x.id !== r.id);
    const prevCtl = abortMapRef.current.get(r.id);
    if (prevCtl) {
      prevCtl.abort();
      abortMapRef.current.delete(r.id);
    }

    // Clear existing AI error immediately and mark as reading
    const clearedRecord: ReceiptRecord = { ...r, status: 'reading', error: '' };
    setReceipts((prev) =>
      prev.map((x) => (x.id === r.id ? { ...x, status: 'reading', error: '' } : x)),
    );

    let ready = aiReady || aiSample.hasKey();
    if (!ready) {
      ready = (await onRefreshAiStatus?.()) ?? (await aiSample.refreshServerStatus());
    } else if (!aiReady) {
      void onRefreshAiStatus?.();
    }
    if (!ready) {
      setReceipts((prev) =>
        prev.map((x) =>
          x.id === r.id
            ? {
                ...x,
                status: 'error',
                error: AI_ERR_TEXT.no_key,
              }
            : x,
        ),
      );
      return;
    }

    enqueueRead(r.id, true, clearedRecord);
  };

  const isReadingAny = receipts.some(
    (r) => r.status === 'reading' || r.status === 'queued',
  );

  const handleStopAll = () => {
    queueRef.current = [];
    abortMapRef.current.forEach((ctl) => ctl.abort());
    setReceipts((prev) =>
      prev.map((r) =>
        r.status === 'reading' || r.status === 'queued'
          ? {
              ...r,
              status: 'error',
              error: 'Stopped. Press Read to try again.',
            }
          : r,
      ),
    );
  };

  const handleFiles = async (files: File[]) => {
    const accepted = files.filter(
      (f) =>
        /^image\/(jpeg|png|webp)$/.test(f.type) ||
        /\.(jpe?g|png|webp)$/i.test(f.name) ||
        f.type === 'application/pdf' ||
        /\.pdf$/i.test(f.name),
    );
    if (!accepted.length) {
      setStatus('Please choose JPG, PNG, WebP or PDF files.');
      return;
    }
    setShowRestored(false);
    const join = joinDrop;
    setJoinDrop(false);
    if (join) {
      accepted.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
    }

    const msgs: string[] = [];
    const batch: {
      name: string;
      sig: string;
      p: { blob: Blob; thumb: string; full: string };
    }[] = [];

    const addGroup = async (
      g: {
        name: string;
        sig: string;
        p: { blob: Blob; thumb: string; full: string };
      }[],
    ) => {
      const id = nextIdRef.current++;
      const r = blankReceipt(
        id,
        g.length > 1 ? g.map((x) => x.name).join(' + ') : g[0].name,
      );
      r.sig = g.map((x) => x.sig).join('~~');
      r.blobs = g.map((x) => x.p.blob);
      if (g.length > 1) {
        const st = await stitchDisplayUrls(g.map((x) => x.p.full));
        r.thumb = st.thumb;
        r.full = st.full;
      } else {
        r.thumb = g[0].p.thumb;
        r.full = g[0].p.full;
      }
      const liveAiReady =
        aiReady ||
        aiSample.hasKey() ||
        Boolean((await onRefreshAiStatus?.()) ?? (await aiSample.refreshServerStatus()));
      if (liveAiReady) {
        r.status = 'reading';
        r.items = [];
        setReceipts((prev) => [...prev, r]);
        enqueueRead(id, false, r);
      } else {
        r.status = 'error';
        r.error =
          'AI reading is unavailable (check Setup tab or Settings > Secrets). Fill the fields by hand.';
        r.items = [newReceiptItem()];
        setReceipts((prev) => [...prev, r]);
      }
    };

    for (const f of accepted) {
      try {
        const sig = `${f.name}|${f.size}|${f.lastModified}`;
        if (
          receiptsRef.current.some(
            (r) =>
              r.sig &&
              r.sig.split('~~').some((x) => x.split('#')[0] === sig),
          )
        ) {
          msgs.push(`${f.name} is already loaded, so it was skipped.`);
          continue;
        }
        setStatus(`Preparing ${f.name}…`);
        const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
        const preps = isPdf
          ? await preparePdfFile(f)
          : [await prepareImageFile(f)];
        const items = preps.map((p, ix) => ({
          name:
            isPdf && preps.length > 1
              ? `${f.name} (page ${ix + 1})`
              : f.name,
          sig: `${sig}#${ix}`,
          p,
        }));
        if (join) batch.push(...items);
        else for (const x of items) await addGroup([x]);
      } catch {
        msgs.push(`${f.name}: could not be opened. Try JPG, PNG or PDF.`);
      }
    }

    if (batch.length) {
      await addGroup(batch);
    }
    setStatus(msgs.join(' '));
  };

  const handleAddBlank = () => {
    setShowRestored(false);
    const id = nextIdRef.current++;
    const r = blankReceipt(id, 'Typed by hand');
    setReceipts((prev) => [...prev, r]);
    onLogData('Manual receipt added', 'Blank receipt created');
  };

  const handleJoinNext = async (r: ReceiptRecord) => {
    const ix = displayedReceipts.findIndex((x) => x.id === r.id);
    const n = ix >= 0 ? displayedReceipts[ix + 1] : null;
    if (!n) {
      setStatus('There is no receipt below this one to join.');
      return;
    }
    if (!n.blobs.length) {
      setStatus('The receipt below was typed by hand and has no picture to join.');
      return;
    }
    if (
      ['reading', 'queued'].includes(n.status) ||
      ['reading', 'queued'].includes(r.status)
    ) {
      setStatus('Wait until reading has finished, then join.');
      return;
    }
    setStatus('Joining pictures…');
    try {
      const st = await stitchDisplayUrls([r.full, n.full]);
      const merged: ReceiptRecord = {
        ...r,
        blobs: r.blobs.concat(n.blobs),
        thumb: st.thumb,
        full: st.full,
        name: `${r.name} + ${n.name}`,
        sig: [r.sig, n.sig].filter(Boolean).join('~~'),
        d: blankReceipt(r.id, '').d,
        items: aiReady ? [] : [newReceiptItem()],
        error: aiReady
          ? ''
          : 'AI reading is unavailable (check Setup tab or Settings > Secrets). Fill the fields by hand.',
        status: aiReady ? 'queued' : 'error',
      };
      setReceipts((prev) =>
        prev.filter((x) => x.id !== n.id).map((x) => (x.id === r.id ? merged : x)),
      );
      if (aiReady) {
        enqueueRead(r.id, false, merged);
        setStatus('Joined. AI is reading both pictures as one receipt.');
      }
    } catch {
      setStatus('The pictures could not be joined.');
    }
  };

  // Updating receipt fields & items
  const updateHeaderField = (
    id: number,
    key: keyof ReceiptHeader,
    val: string,
    isNum: boolean,
  ) => {
    setReceipts((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const parsed = isNum
          ? val.trim() === ''
            ? null
            : parseFloat(val.replace(/[^\d.\-]/g, ''))
          : val;
        return {
          ...r,
          d: {
            ...r.d,
            [key]: isNum && Number.isNaN(parsed as number) ? null : parsed,
          },
        };
      }),
    );
  };

  const updateItemField = (
    id: number,
    ix: number,
    key: keyof ReceiptItem,
    rawVal: string,
  ) => {
    setReceipts((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const items = r.items.map((it, idx) => {
          if (idx !== ix) return it;
          let next = { ...it };
          if (key === 'pack') {
            const p = parseFloat(rawVal.replace(/[^\d.\-]/g, ''));
            next.pack = Number.isFinite(p) ? p : null;
            next.packAuto = false;
          } else if (key === 'brand') {
            next.brand = rawVal;
            next.brandAuto = false;
          } else if (key === 'size') {
            next.size = rawVal;
            next.sizeAuto = false;
          } else if (key === 'uom') {
            next.uom = normalizeUom(rawVal);
          } else if (key === 'qty' || key === 'unit' || key === 'amount') {
            const n = parseFloat(rawVal.replace(/[^\d.\-]/g, ''));
            next[key] = rawVal.trim() === '' || !Number.isFinite(n) ? null : n;
          } else {
            (next[key] as string) = rawVal;
          }

          if (key === 'name') {
            if (next.packAuto || next.pack == null) {
              const g = guessPack(next.name);
              next.pack = g;
              next.packAuto = g != null;
            }
            if (next.brandAuto || !next.brand) {
              const gb = guessBrand(next.name, brands);
              next.brand = gb;
              next.brandAuto = !!gb;
            }
          }
          if (key === 'name' || key === 'desc') {
            if (next.sizeAuto || next.size === undefined || next.size === '') {
              const gs = guessSizeWeight(next.name, next.desc);
              next.size = gs;
              next.sizeAuto = Boolean(gs);
            }
          }
          if (key === 'name' || key === 'code') {
            next = applyMem(next, memory);
          }
          return next;
        });
        return { ...r, items };
      }),
    );
  };

  const learnItemFromRow = (it: ReceiptItem) => {
    if (it.catalogProductId != null) return;
    const nextMem = memRemember(it, memory);
    if (!nextMem) return;
    setMemory(nextMem);
    saveMemory(nextMem);
    // Propagate to other lines
    let count = 0;
    setReceipts((prev) =>
      prev.map((r) => ({
        ...r,
        items: r.items.map((other) => {
          if (other === it || other.catalogProductId != null) return other;
          const upd = applyMem(other, nextMem);
          if (
            upd.pack !== other.pack ||
            upd.brand !== other.brand ||
            upd.size !== other.size ||
            upd.desc !== other.desc
          ) {
            count++;
          }
          return upd;
        }),
      })),
    );
    if (count > 0) {
      setStatus(
        `Remembered “${it.name}”. Filled ${count} other matching item line(s).`,
      );
    }
  };

  const syncBrandRuleFromItem = (it: ReceiptItem) => {
    const candidate = deriveBrandRuleFromItem(it);
    if (!candidate) return;
    const nk = normBrandText(candidate.k).trim();
    if (!nk) return;

    let nextDismissed = dismissedBrandsRef.current;
    if (nextDismissed.has(nk)) {
      nextDismissed = new Set(nextDismissed);
      nextDismissed.delete(nk);
      setDismissedBrands(nextDismissed);
      saveDismissedBrands(nextDismissed);
    }

    const cur = brandsRef.current;
    const existingIdx = cur.findIndex((b) => normBrandText(b.k).trim() === nk);
    if (existingIdx >= 0) {
      if (cur[existingIdx].n === candidate.n) return;
      const next = cur.map((b, i) => (i === existingIdx ? { ...b, n: candidate.n } : b));
      setBrands(next);
      saveBrands(next);
      reapplyBrandsToReceipts(next);
      return;
    }

    const alreadyMatched = guessBrand(it.name, cur);
    if (
      alreadyMatched &&
      normBrandText(alreadyMatched).trim() === normBrandText(candidate.n).trim()
    ) {
      return;
    }

    const next = [...cur, candidate];
    setBrands(next);
    saveBrands(next);
    reapplyBrandsToReceipts(next);
  };

  // Brand Manager helpers
  const reapplyBrandsToReceipts = (
    nextBrands: BrandRule[],
    renameMatch?: { oldName: string; newName: string; keyword: string },
  ) => {
    const oldNorm = renameMatch?.oldName ? normBrandText(renameMatch.oldName).trim() : '';
    const kwNorm = renameMatch?.keyword ? normBrandText(renameMatch.keyword) : '';

    let changed = 0;
    receiptsRef.current.forEach((r) => {
      r.items.forEach((i) => {
        if (
          renameMatch &&
          oldNorm &&
          normBrandText(i.brand).trim() === oldNorm &&
          (!kwNorm.trim() || normBrandText(i.name).includes(kwNorm))
        ) {
          if (i.brand !== renameMatch.newName) changed++;
          return;
        }
        if (i.brandAuto || !i.brand) {
          const g = guessBrand(i.name, nextBrands);
          if (g !== i.brand) changed++;
        }
      });
    });

    if (changed === 0) return 0;

    setReceipts((prev) =>
      prev.map((r) => ({
        ...r,
        items: r.items.map((i) => {
          if (
            renameMatch &&
            oldNorm &&
            normBrandText(i.brand).trim() === oldNorm &&
            (!kwNorm.trim() || normBrandText(i.name).includes(kwNorm))
          ) {
            if (i.brand !== renameMatch.newName) {
              return { ...i, brand: renameMatch.newName, brandAuto: true };
            }
          }
          if (i.brandAuto || !i.brand) {
            const g = guessBrand(i.name, nextBrands);
            if (g !== i.brand) {
              return { ...i, brand: g, brandAuto: !!g };
            }
          }
          return i;
        }),
      })),
    );
    return changed;
  };

  const handleAddBrand = () => {
    const k = newBrandK.trim();
    if (!k) {
      setBrandMsg('Type the keyword first.');
      return;
    }
    const n = newBrandN.trim() || k.toUpperCase();
    const nk = normBrandText(k).trim();
    if (dismissedBrands.has(nk)) {
      const nextDismissed = new Set(dismissedBrands);
      nextDismissed.delete(nk);
      setDismissedBrands(nextDismissed);
      saveDismissedBrands(nextDismissed);
    }
    const exists = brands.some((b) => normBrandText(b.k).trim() === nk);
    const next = exists
      ? brands.map((b) => (normBrandText(b.k).trim() === nk ? { ...b, n } : b))
      : [...brands, { k, n }];
    setBrands(next);
    saveBrands(next);
    const c = reapplyBrandsToReceipts(next);
    setBrandMsg(
      `“${k}” ${exists ? 'updated' : 'added'}.${c ? ` ${c} line(s) updated.` : ''}`,
    );
    setNewBrandK('');
    setNewBrandN('');
  };

  const handlePasteBrands = () => {
    let a = 0;
    let u = 0;
    const next = brands.slice();
    const nextDismissed = new Set(dismissedBrands);
    brandPaste.split(/\r?\n/).forEach((line) => {
      if (!line.trim()) return;
      const parts = line.includes('\t') ? line.split('\t') : line.split(',');
      const k = (parts[0] || '').trim();
      const n = (parts.slice(1).join(',') || '').trim() || k.toUpperCase();
      if (!k || /^(brand\s*)?keywords?$/i.test(k)) return;
      const nk = normBrandText(k).trim();
      nextDismissed.delete(nk);
      const ix = next.findIndex((b) => normBrandText(b.k).trim() === nk);
      if (ix >= 0) {
        next[ix] = { ...next[ix], n };
        u++;
      } else {
        next.push({ k, n });
        a++;
      }
    });
    setDismissedBrands(nextDismissed);
    saveDismissedBrands(nextDismissed);
    setBrands(next);
    saveBrands(next);
    const c = reapplyBrandsToReceipts(next);
    setBrandMsg(`${a} added, ${u} updated.${c ? ` ${c} line(s) updated.` : ''}`);
    setBrandPaste('');
  };

  const handleSyncBrandsFromReceipts = () => {
    const emptySet = new Set<string>();
    setDismissedBrands(emptySet);
    saveDismissedBrands(emptySet);
    const { next, addedCount } = mergeBrandsFromReceipts(receipts, brands, emptySet);
    setBrands(next);
    saveBrands(next);
    const applied = reapplyBrandsToReceipts(next);
    if (addedCount === 0 && applied === 0) {
      setBrandMsg('Brand list is already up to date with your receipts.');
    } else {
      setBrandMsg(
        `Synced ${addedCount} new brand rule(s) from receipts.${applied ? ` ${applied} item line(s) updated.` : ''}`,
      );
    }
  };

  const handleRemoveRedundantBrands = () => {
    const { next, removedCount } = dedupeRedundantBrands(brands);
    if (removedCount === 0) {
      setBrandMsg('No redundant brand rules found.');
      return;
    }
    const nextDismissed = new Set(dismissedBrands);
    const keptNorms = new Set(next.map((b) => normBrandText(b.k).trim()));
    brands.forEach((b) => {
      const nk = normBrandText(b.k).trim();
      if (nk && !keptNorms.has(nk)) nextDismissed.add(nk);
    });
    setDismissedBrands(nextDismissed);
    saveDismissedBrands(nextDismissed);
    setBrands(next);
    saveBrands(next);
    const c = reapplyBrandsToReceipts(next);
    setBrandMsg(
      `Removed ${removedCount} redundant brand rule(s).${c ? ` ${c} item line(s) updated.` : ''}`,
    );
  };

  // Summary metrics (credit notes deduct from net supplier spend)
  const stats = useMemo(() => {
    const done = receipts.filter(
      (r) => r.status !== 'reading' && r.status !== 'queued',
    );
    const review = done.filter(
      (r) => !runReceiptChecks(r, receipts).ok || missingPacks(r).length > 0,
    ).length;
    const total = done.reduce((a, r) => {
      const sign = r.d.docType === 'credit_note' ? -1 : 1;
      return a + sign * Math.abs(r.d.total || 0);
    }, 0);
    const creditNoteCount = done.filter((r) => r.d.docType === 'credit_note').length;
    const missing = done
      .filter((r) => !isReceiptEmpty(r))
      .reduce((a, r) => a + missingPacks(r).length, 0);
    return { count: receipts.length, review, total, missing, creditNoteCount };
  }, [receipts]);

  // Supplier Price Inflation / Cost Change alerts across receipts & catalog
  const priceChangeAlerts = useMemo(() => {
    if (!receipts.length) return [];
    const recon = computeStockReconciliation({
      receipts,
      filePurchases: [],
      sales: [],
      mappings: {},
      stockEdits: {},
      products,
    });
    return recon.skus
      .filter(
        (s) =>
          s.latestUnitCost != null &&
          s.prevUnitCost != null &&
          s.costChangePct != null &&
          Math.abs(s.costChangePct) >= 1,
      )
      .sort((a, b) => (b.costChangePct || 0) - (a.costChangePct || 0));
  }, [receipts, products]);

  const doExport = async (kind: 'xlsx' | 'csv') => {
    if (!onGuardExport()) return;
    const list = sortedUsableReceipts(receipts);
    if (!list.length) {
      setStatus('Nothing to export yet: no receipt has been read or filled in.');
      return;
    }
    const fn = await exportReceiptsFile(
      list,
      receipts,
      kind,
      company,
      reportTitle,
      products,
    );
    onLogExport(
      `Exported receipts (${kind.toUpperCase()})`,
      `${fn} · ${list.length} receipt(s)`,
    );
  };

  const tryExport = (kind: 'xlsx' | 'csv') => {
    if (!onGuardExport()) return;
    if (stats.missing > 0) {
      setMissingGateKind(kind);
    } else {
      setMissingGateKind(null);
      doExport(kind);
    }
  };

  const redundantBrandIndices = useMemo(
    () => findRedundantBrandIndices(brands),
    [brands],
  );

  const sortedBrands = useMemo(() => {
    const q = brandFilter.trim().toUpperCase();
    const list = brands
      .map((b, origIx) => ({
        b,
        origIx,
        isRedundant: redundantBrandIndices.has(origIx),
      }))
      .filter(
        ({ b }) =>
          !q || b.k.toUpperCase().includes(q) || b.n.toUpperCase().includes(q),
      );
    if (brandSort.key === 'orig') {
      return brandSort.dir === 'desc' ? list.reverse() : list;
    }
    const mult = brandSort.dir === 'asc' ? 1 : -1;
    return [...list].sort((x, y) => {
      const val =
        brandSort.key === 'k'
          ? cmpText(x.b.k, y.b.k)
          : cmpText(x.b.n, y.b.n);
      return val !== 0 ? val * mult : x.origIx - y.origIx;
    });
  }, [brands, brandSort, brandFilter, redundantBrandIndices]);

  const liveBrandOptions = useMemo(() => {
    const set = new Set<string>();
    brands.forEach((b) => {
      if (b.n.trim()) set.add(b.n.trim());
    });
    receipts.forEach((r) => {
      (r.items || []).forEach((it) => {
        if (it.brand?.trim()) set.add(it.brand.trim());
      });
    });
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [brands, receipts]);

  const catalogById = useMemo(() => {
    const m = new Map<number, CatalogProduct>();
    products.forEach((p) => m.set(p.id, p));
    return m;
  }, [products]);

  const selectCatalogProductForItem = (
    receiptId: number,
    ix: number,
    prod: CatalogProduct | null,
  ) => {
    if (!canEdit) return;
    setReceipts((prev) =>
      prev.map((rec) => {
        if (rec.id !== receiptId) return rec;
        const items = rec.items.map((item, idx) => {
          if (idx !== ix) return item;
          if (!prod) {
            return { ...item, catalogProductId: undefined };
          }
          const nextSize =
            prod.sizeLabel && prod.sizeLabel !== 'Standard'
              ? prod.sizeLabel
              : '';
          const shouldFillPack =
            prod.defaultPack != null &&
            (item.pack == null || Boolean(item.packAuto));
          return {
            ...item,
            catalogProductId: prod.id,
            name: prod.name,
            size: nextSize,
            sizeAuto: false,
            brand: prod.brand || item.brand,
            brandAuto: false,
            code: item.code || prod.barcode || prod.skuCode || '',
            uom: prod.uom || item.uom || 'pcs',
            pack: shouldFillPack ? prod.defaultPack : item.pack,
            packAuto: shouldFillPack ? false : item.packAuto,
          };
        });
        return { ...rec, items };
      }),
    );
  };

  const handleQuickCreateCatalogProduct = async () => {
    if (!quickCreateModal || !onCreateCatalogProduct || quickCreateModal.saving) return;
    const name = quickCreateModal.name.trim();
    if (!name) {
      setQuickCreateModal((cur) => (cur ? { ...cur, error: 'Product name is required.' } : null));
      return;
    }
    const packNum = parseFloat(quickCreateModal.defaultPack);
    const defaultPack =
      quickCreateModal.defaultPack.trim() !== '' && Number.isFinite(packNum) && packNum > 0
        ? Math.round(packNum)
        : null;
    const sellNum = parseFloat(quickCreateModal.sellingPrice);
    const sellingPrice =
      quickCreateModal.sellingPrice.trim() !== '' && Number.isFinite(sellNum) && sellNum >= 0
        ? sellNum
        : null;
    setQuickCreateModal((cur) => (cur ? { ...cur, saving: true, error: '' } : null));
    try {
      const created = await onCreateCatalogProduct({
        name,
        sizeLabel: quickCreateModal.sizeLabel.trim() || 'Standard',
        brand: quickCreateModal.brand.trim(),
        categoryGroup: groupForSubCategory(quickCreateModal.subCategory),
        subCategory: quickCreateModal.subCategory,
        uom: quickCreateModal.uom,
        defaultPack,
        sellingPrice,
        barcode: quickCreateModal.barcode.trim(),
        supplierAliases: quickCreateModal.supplierAlias.trim()
          ? [quickCreateModal.supplierAlias.trim()]
          : [],
        vendingAliases: [],
        active: true,
        notes: '',
      });
      selectCatalogProductForItem(quickCreateModal.receiptId, quickCreateModal.itemIdx, created);
      setQuickCreateModal(null);
      setStatus(`Added “${formatCatalogProductLabel(created)}” to Master Catalog and linked line.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create catalog product.';
      setQuickCreateModal((cur) => (cur ? { ...cur, saving: false, error: msg } : null));
    }
  };

  const availableReceiptMonths = useMemo(() => {
    const months = new Set<string>();
    let hasUndated = false;
    receipts.forEach((r) => {
      const m = r.d.date && /^\d{4}-\d{2}/.test(r.d.date) ? r.d.date.slice(0, 7) : '';
      if (m) months.add(m);
      else hasUndated = true;
    });
    return {
      months: [...months].sort((a, b) => b.localeCompare(a)),
      hasUndated,
    };
  }, [receipts]);

  const displayedReceipts = useMemo(() => {
    const q = receiptSearch.trim().toLowerCase();
    const filtered = receipts.filter((r) => {
      if (receiptMonthFilter !== 'ALL') {
        const m = r.d.date && /^\d{4}-\d{2}/.test(r.d.date) ? r.d.date.slice(0, 7) : '';
        if (receiptMonthFilter === 'UNDATED') {
          if (m) return false;
        } else if (m !== receiptMonthFilter) {
          return false;
        }
      }
      if (q) {
        const hay = [
          r.name,
          r.d.supplier,
          r.d.receiptNo,
          r.d.date,
          ...r.items.map((i) => `${i.name} ${i.size || ''} ${i.brand} ${i.code} ${i.desc}`),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (receiptSort === 'added') return filtered;
    const copy = [...filtered];
    copy.sort((a, b) => {
      if (receiptSort === 'date_desc') {
        return cmpText(b.d.date || '', a.d.date || '') || cmpText(a.d.supplier, b.d.supplier);
      }
      if (receiptSort === 'date_asc') {
        return cmpText(a.d.date || '9999-99-99', b.d.date || '9999-99-99') || cmpText(a.d.supplier, b.d.supplier);
      }
      if (receiptSort === 'supplier_asc') {
        return cmpText(a.d.supplier || a.name, b.d.supplier || b.name) || cmpText(b.d.date, a.d.date);
      }
      if (receiptSort === 'total_desc') {
        return cmpNum(b.d.total, a.d.total);
      }
      if (receiptSort === 'total_asc') {
        return cmpNum(a.d.total, b.d.total);
      }
      // review first
      const aBad =
        a.status === 'error' || !runReceiptChecks(a, receipts).ok || missingPacks(a).length > 0
          ? 0
          : 1;
      const bBad =
        b.status === 'error' || !runReceiptChecks(b, receipts).ok || missingPacks(b).length > 0
          ? 0
          : 1;
      return aBad - bBad || cmpText(b.d.date, a.d.date);
    });
    return copy;
  }, [receipts, receiptSort, receiptMonthFilter, receiptSearch]);

  const allDisplayedCollapsed =
    displayedReceipts.length > 0 && displayedReceipts.every((r) => Boolean(collapsedIds[r.id]));

  const toggleAllDisplayedCollapsed = () => {
    setCollapsedIds((prev) => {
      const next = { ...prev };
      const target = !allDisplayedCollapsed;
      displayedReceipts.forEach((r) => {
        next[r.id] = target;
      });
      return next;
    });
  };

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1100px] mx-auto grid grid-cols-1 md:grid-cols-[auto_1fr_auto] gap-5 items-center">
          <div
            aria-label="Workspace logo"
            className={`relative w-24 h-24 rounded-xl flex items-center justify-center overflow-hidden text-center text-xs p-1.5 ${
              logoSrc
                ? 'bg-white border-2 border-white/90'
                : 'bg-white/10 border border-white/30 text-white/75'
            }`}
          >
            {logoSrc ? (
              <img
                src={logoSrc}
                alt="Company logo"
                referrerPolicy="no-referrer"
                className="max-w-full max-h-full object-contain"
              />
            ) : (
              <span>Logo set in Admin</span>
            )}
          </div>

          <div className="min-w-0">
            <input
              value={company}
              readOnly={!canEdit}
              onChange={(e) => {
                if (!canEdit) return;
                setCompany(e.target.value);
                lsSet('rc_company', e.target.value);
              }}
              placeholder="Company name"
              aria-label="Company name"
              className="w-full bg-transparent border-b border-transparent hover:border-white/50 focus:border-white text-white placeholder-white/65 text-2xl font-display font-semibold outline-none py-0.5"
            />
            <input
              value={reportTitle}
              readOnly={!canEdit}
              onChange={(e) => {
                if (!canEdit) return;
                setReportTitle(e.target.value);
                lsSet('rc_title', e.target.value);
              }}
              placeholder="Report title"
              aria-label="Report title"
              className="w-full bg-transparent border-b border-transparent hover:border-white/50 focus:border-white text-white/90 placeholder-white/65 text-sm outline-none py-0.5 mt-0.5"
            />
            <div className="text-xs text-white/75 mt-1">
              {canEdit
                ? 'Click the name or title to edit. Workspace logo can only be changed in Admin & Settings.'
                : 'View-only mode · Editing and uploads require Admin approval.'}
            </div>
          </div>

          <dl className="grid grid-cols-3 md:grid-cols-1 gap-2 min-w-[200px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Today</dt>
              <dd className="text-xs font-semibold tabular-nums">
                {longDate(new Date())}
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Receipts loaded</dt>
              <dd className="text-sm font-semibold tabular-nums">{stats.count}</dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Need your review</dt>
              <dd className="text-sm font-semibold tabular-nums">{stats.review}</dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto px-4 py-6 pb-16">
        <p className="text-sm text-[var(--muted)] max-w-3xl mb-4">
          Drop photos, scans or PDFs of supplier invoices, receipts, or credit notes. AI extracts barcodes, supplier details, retail units (pcs/pack/box/kg/g/L), and totals. Verified purchases update Master Catalog costing and Shelf Stock automatically.
        </p>

        <div className="oh-panel rounded-xl px-4 py-3 mb-4 space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`font-semibold ${
                aiReady ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
              }`}
            >
              {aiReady ? 'AI reading is ready' : 'AI reading needs configuration'}
            </span>
            <span className="text-xs text-[var(--muted)] flex-1 min-w-[240px]">
              {aiReady
                ? 'Each receipt picture is read automatically by your configured AI provider (Setup tab).'
                : 'Configure GEMINI_API_KEY in Settings > Secrets or check the Setup tab to enable automatic reading. You can still type receipts by hand below.'}
            </span>
            {!aiReady && onRefreshAiStatus && (
              <button
                type="button"
                onClick={() => void onRefreshAiStatus()}
                className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Recheck AI status
              </button>
            )}
            {syncInfo && (
              <div className="flex items-center gap-2 text-xs">
                <span
                  className={`font-semibold tabular-nums ${
                    syncInfo.status === 'error'
                      ? 'text-[var(--bad)]'
                      : syncInfo.status === 'pending' || syncInfo.status === 'syncing'
                        ? 'text-[var(--warn)]'
                        : 'text-[var(--ok)]'
                  }`}
                >
                  {syncInfo.status === 'pending' || syncInfo.status === 'syncing'
                    ? 'Cloud: Syncing…'
                    : syncInfo.status === 'error'
                      ? 'Cloud: Sync failed'
                      : `Cloud: ${receipts.length} stored${syncInfo.updatedAt ? ` · ${syncInfo.updatedAt}` : ''}`}
                </span>
                {syncInfo.status === 'error' && onRetrySync && (
                  <button
                    type="button"
                    onClick={onRetrySync}
                    className="px-2 py-0.5 rounded oh-btn-primary text-[11px] cursor-pointer"
                  >
                    Retry sync
                  </button>
                )}
              </div>
            )}
          </div>
          {syncInfo && (syncInfo.status === 'pending' || syncInfo.status === 'syncing') && (
            <div className="w-full h-1.5 rounded-full bg-[var(--line)] overflow-hidden">
              <div className="h-full w-1/2 rounded-full bg-[var(--accent)] animate-pulse" />
            </div>
          )}
        </div>

        {canEdit && (
          <>
            <div
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileRef.current?.click();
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
                handleFiles([...e.dataTransfer.files]);
              }}
              tabIndex={0}
              role="button"
              aria-label="Choose receipt photos or PDFs"
              className={`oh-panel rounded-2xl border-2 border-dashed p-7 text-center cursor-pointer transition-colors ${
                dragOver
                  ? 'border-[var(--accent)] bg-[var(--field)]'
                  : 'border-[var(--line)] hover:border-[var(--accent)]'
              }`}
            >
              <Upload className="w-6 h-6 mx-auto mb-2 text-[var(--accent)]" />
              <div className="font-semibold text-base">
                Drop receipts here, or click to choose
              </div>
              <div className="text-xs text-[var(--muted)] mt-1">
                JPG, PNG, WebP or PDF. You can choose many at once.
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf,.pdf"
                multiple
                onChange={(e) => {
                  handleFiles([...(e.target.files || [])]);
                  e.target.value = '';
                }}
                hidden
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 mt-3">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer flex-1 min-w-[260px]">
                <input
                  type="checkbox"
                  checked={joinDrop}
                  onChange={(e) => setJoinDrop(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>
                  The pictures I add next are parts of <b>one</b> receipt (top part first, in file-name order)
                </span>
              </label>

              <button
                type="button"
                onClick={handleAddBlank}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Type a receipt by hand</span>
              </button>

              {isReadingAny && (
                <button
                  type="button"
                  onClick={handleStopAll}
                  className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                >
                  Stop reading
                </button>
              )}
            </div>
          </>
        )}

        {status && <p className="text-sm text-[var(--muted)] mt-3">{status}</p>}

        {showRestored && (
          <div className="mt-3 p-3 rounded-xl border border-[var(--ok)] bg-[var(--okbg)] text-sm">
            Restored {restoredCount} receipt{restoredCount === 1 ? '' : 's'} from your last session on this device.
          </div>
        )}

        {/* Brand List & Product Memory */}
        {canEdit && (
          <>
            <details className="oh-panel rounded-xl px-4 py-3 mt-4">
          <summary className="cursor-pointer text-sm font-semibold">
            Brand list{' '}
            <span className="font-normal text-xs text-[var(--muted)]">
              · {brands.length} brand{brands.length === 1 ? '' : 's'}
              {redundantBrandIndices.size > 0
                ? ` · ${redundantBrandIndices.size} redundant`
                : ''}
              {' · syncs live from receipts & fills Brand automatically'}
            </span>
          </summary>
          <div className="mt-3 space-y-3">
            <p className="text-xs text-[var(--muted)]">
              Brands from receipts load here automatically. Edit any keyword or standard brand name to update matching receipt lines live, or remove redundant entries.
            </p>
            <div className="flex flex-wrap gap-2 items-center">
              <input
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                placeholder="Search keyword or brand…"
                className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
              <button
                type="button"
                onClick={handleSyncBrandsFromReceipts}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Sync from receipts
              </button>
              {redundantBrandIndices.size > 0 && (
                <button
                  type="button"
                  onClick={handleRemoveRedundantBrands}
                  className="px-3 py-1.5 rounded-lg bg-[var(--warnbg)] text-[var(--warn)] border border-[var(--warn)]/40 font-semibold text-xs cursor-pointer"
                >
                  Remove redundant ({redundantBrandIndices.size})
                </button>
              )}
            </div>
            <div className="max-h-60 overflow-auto border border-[var(--line)] rounded-lg">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    {(
                      [
                        ['k', 'Keyword in item name'],
                        ['n', 'Standard brand name'],
                      ] as [BrandSortKey, string][]
                    ).map(([k, label]) => {
                      const active = brandSort.key === k;
                      return (
                        <th key={k} className="p-2">
                          <button
                            type="button"
                            onClick={() =>
                              setBrandSort((cur) =>
                                cur.key !== k
                                  ? { key: k, dir: 'asc' }
                                  : cur.dir === 'asc'
                                    ? { key: k, dir: 'desc' }
                                    : { key: 'orig', dir: 'asc' },
                              )
                            }
                            className="inline-flex items-center gap-1 font-semibold hover:text-[var(--ink)] cursor-pointer"
                          >
                            <span>{label}</span>
                            {active ? (
                              brandSort.dir === 'asc' ? (
                                <ArrowUp className="w-3 h-3 text-[var(--accent)]" />
                              ) : (
                                <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-45" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                    <th className="p-2 w-24 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedBrands.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="p-4 text-center text-[var(--muted)]">
                        {brands.length === 0
                          ? 'No brand rules yet. Type a brand on any receipt item, read a receipt with AI, or click Sync from receipts.'
                          : 'No brand rules match your search.'}
                      </td>
                    </tr>
                  ) : (
                    sortedBrands.map(({ b, origIx, isRedundant }) => (
                      <tr
                        key={origIx}
                        className={`border-t border-[var(--line)] ${
                          isRedundant ? 'bg-[var(--warnbg)]/45' : ''
                        }`}
                      >
                        <td className="p-1.5">
                          <input
                            value={b.k}
                            onFocus={() => {
                              editingBrandRuleRef.current = { origIx, k: b.k, n: b.n };
                            }}
                            onChange={(e) => {
                              const next = brands.map((x, i) =>
                                i === origIx ? { ...x, k: e.target.value } : x,
                              );
                              setBrands(next);
                              saveBrands(next);
                            }}
                            onBlur={() => {
                              const snap = editingBrandRuleRef.current;
                              editingBrandRuleRef.current = null;
                              const cur = brandsRef.current[origIx];
                              if (!cur) return;
                              const nk = normBrandText(cur.k).trim();
                              if (nk && dismissedBrandsRef.current.has(nk)) {
                                const nd = new Set(dismissedBrandsRef.current);
                                nd.delete(nk);
                                setDismissedBrands(nd);
                                saveDismissedBrands(nd);
                              }
                              const c = reapplyBrandsToReceipts(brandsRef.current);
                              if (snap && snap.k !== cur.k && c > 0) {
                                setBrandMsg(`Updated ${c} receipt item line(s).`);
                              }
                            }}
                            className="w-full px-2 py-1 rounded oh-field text-xs"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            value={b.n}
                            onFocus={() => {
                              editingBrandRuleRef.current = { origIx, k: b.k, n: b.n };
                            }}
                            onChange={(e) => {
                              const next = brands.map((x, i) =>
                                i === origIx ? { ...x, n: e.target.value } : x,
                              );
                              setBrands(next);
                              saveBrands(next);
                            }}
                            onBlur={() => {
                              const snap = editingBrandRuleRef.current;
                              editingBrandRuleRef.current = null;
                              const cur = brandsRef.current[origIx];
                              if (!cur) return;
                              const renameMatch =
                                snap && snap.origIx === origIx && snap.n !== cur.n
                                  ? { oldName: snap.n, newName: cur.n, keyword: cur.k }
                                  : undefined;
                              const c = reapplyBrandsToReceipts(brandsRef.current, renameMatch);
                              if (c > 0) {
                                setBrandMsg(`Updated ${c} receipt item line(s) to “${cur.n}”.`);
                              }
                            }}
                            className="w-full px-2 py-1 rounded oh-field text-xs"
                          />
                        </td>
                        <td className="p-1.5 text-right whitespace-nowrap">
                          {isRedundant && (
                            <span
                              title="Duplicate keyword or covered by a shorter keyword with the same brand name"
                              className="inline-block mr-1.5 px-1.5 py-0.5 rounded bg-[var(--warnbg)] text-[var(--warn)] text-[10px] font-semibold"
                            >
                              Redundant
                            </span>
                          )}
                          <button
                            type="button"
                            title="Remove this brand rule"
                            onClick={() => {
                              const removed = brands[origIx];
                              const rk = removed ? normBrandText(removed.k).trim() : '';
                              if (rk) {
                                const nd = new Set(dismissedBrands);
                                nd.add(rk);
                                setDismissedBrands(nd);
                                saveDismissedBrands(nd);
                              }
                              const next = brands.filter((_, i) => i !== origIx);
                              setBrands(next);
                              saveBrands(next);
                              const c = reapplyBrandsToReceipts(next);
                              if (removed) {
                                setBrandMsg(
                                  `Removed “${removed.k} → ${removed.n}”.${c ? ` ${c} auto-filled line(s) updated.` : ''}`,
                                );
                              }
                            }}
                            className="px-2 py-0.5 rounded oh-btn-danger text-xs cursor-pointer"
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap gap-2 items-center">
              <input
                value={newBrandK}
                onChange={(e) => setNewBrandK(e.target.value)}
                placeholder="New keyword, e.g. MILO"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
              <input
                value={newBrandN}
                onChange={(e) => setNewBrandN(e.target.value)}
                placeholder="Brand name (empty = same as keyword)"
                className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
              <button
                type="button"
                onClick={handleAddBrand}
                className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                Add brand
              </button>
            </div>

            <details>
              <summary className="text-xs text-[var(--muted)] cursor-pointer">
                Add many at once (paste from Excel)
              </summary>
              <textarea
                value={brandPaste}
                onChange={(e) => setBrandPaste(e.target.value)}
                rows={4}
                placeholder="Keyword, then a TAB, then the standard brand name. One brand per line."
                className="w-full mt-2 p-2 rounded-lg oh-field text-xs"
              />
              <div className="flex flex-wrap gap-2 mt-2">
                <button type="button" onClick={handlePasteBrands} className="px-3 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer">
                  Add pasted list
                </button>
                <button
                  type="button"
                  onClick={() => setBrandPaste(brands.map((b) => `${b.k}\t${b.n}`).join('\n'))}
                  className="px-3 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                >
                  Show current list as text
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!resetBrandsArmed) {
                      setResetBrandsArmed(true);
                      setTimeout(() => setResetBrandsArmed(false), 4000);
                      return;
                    }
                    setResetBrandsArmed(false);
                    const nd = new Set(dismissedBrands);
                    brands.forEach((b) => {
                      const rk = normBrandText(b.k).trim();
                      if (rk) nd.add(rk);
                    });
                    setDismissedBrands(nd);
                    saveDismissedBrands(nd);
                    setBrands([]);
                    saveBrands([]);
                    reapplyBrandsToReceipts([]);
                    setBrandMsg('Cleared brand list. Click “Sync from receipts” anytime to reload.');
                  }}
                  className="px-3 py-1 rounded-lg oh-btn-danger text-xs cursor-pointer"
                >
                  {resetBrandsArmed ? 'Click again to confirm reset' : 'Clear brand list'}
                </button>
              </div>
            </details>
            {brandMsg && <p className="text-xs text-[var(--muted)]">{brandMsg}</p>}
          </div>
        </details>

        {/* Master Product Catalog Callout (replaces legacy Product Memory panel) */}
        <div className="oh-panel rounded-xl px-4 py-2.5 mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="text-[var(--muted)]">
            <span className="font-semibold text-[var(--ink)]">Master Product Catalog</span>
            {' · '}
            <span className="tabular-nums">{products.length}</span> registered product{products.length === 1 ? '' : 's'}
            {Object.keys(memory).length > 0 && (
              <>
                {' · '}
                <span className="text-[var(--warn)] tabular-nums">
                  {Object.keys(memory).length} legacy product memory item{Object.keys(memory).length === 1 ? '' : 's'} available to review &amp; import
                </span>
              </>
            )}
          </div>
          {onOpenProductsTab && (
            <button
              type="button"
              onClick={onOpenProductsTab}
              className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
            >
              Open Products catalog
            </button>
          )}
        </div>
          </>
        )}

        {/* Supplier Price Change / Inflation Alerts */}
        {priceChangeAlerts.length > 0 && (
          <details className="oh-panel rounded-xl px-4 py-3 mt-4 border border-[var(--warn)]/40">
            <summary className="cursor-pointer text-sm font-semibold flex flex-wrap items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[var(--warn)] shrink-0" />
              <span>Supplier Unit Cost Changes ({priceChangeAlerts.length} SKU{priceChangeAlerts.length === 1 ? '' : 's'})</span>
              <span className="font-normal text-xs text-[var(--muted)]">
                · Tracks cost increases &amp; drops across supplier invoices to help protect retail margins
              </span>
            </summary>
            <div className="mt-3 overflow-x-auto border border-[var(--line)] rounded-lg">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <th className="p-2">Product</th>
                    <th className="p-2">Latest Supplier</th>
                    <th className="p-2 text-right">Prev Cost</th>
                    <th className="p-2 text-right">Latest Cost</th>
                    <th className="p-2 text-right">Change</th>
                    <th className="p-2 text-right">POS Sell Price</th>
                    <th className="p-2 text-right">New Margin %</th>
                  </tr>
                </thead>
                <tbody>
                  {priceChangeAlerts.slice(0, 15).map((s) => {
                    const isUp = (s.costChangePct || 0) > 0;
                    const newMargin =
                      s.sellingPrice != null && s.sellingPrice > 0 && s.latestUnitCost != null
                        ? ((s.sellingPrice - s.latestUnitCost) / s.sellingPrice) * 100
                        : null;
                    return (
                      <tr key={s.skuKey} className="border-t border-[var(--line)]">
                        <td className="p-2 font-medium">
                          {s.productName}{' '}
                          <span className="text-[11px] text-[var(--muted)]">({s.sizeLabel})</span>
                        </td>
                        <td className="p-2 text-[var(--muted)]">{s.lastSupplier || '—'}</td>
                        <td className="p-2 text-right">
                          {s.prevUnitCost != null ? `${currency} ${fmtCost(s.prevUnitCost)}` : '—'}
                        </td>
                        <td className="p-2 text-right font-semibold">
                          {s.latestUnitCost != null ? `${currency} ${fmtCost(s.latestUnitCost)}` : '—'}
                        </td>
                        <td
                          className={`p-2 text-right font-semibold ${
                            isUp ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
                          }`}
                        >
                          {s.costChangePct != null
                            ? `${isUp ? '+' : ''}${s.costChangePct.toFixed(1)}%`
                            : '—'}
                        </td>
                        <td className="p-2 text-right">
                          {s.sellingPrice != null ? `${currency} ${fmtMoney(s.sellingPrice)}` : '—'}
                        </td>
                        <td
                          className={`p-2 text-right font-semibold ${
                            newMargin != null && newMargin < 10 ? 'text-[var(--warn)]' : ''
                          }`}
                        >
                          {newMargin != null ? `${newMargin.toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        )}

        {/* Action bar when receipts loaded */}
        {receipts.length > 0 && (
          <div className="mt-5">
            {missingGateKind && (
              <div className="mb-3 p-4 rounded-xl border border-[var(--warn)] bg-[var(--warnbg)] text-sm">
                <b>
                  {stats.missing} item line{stats.missing === 1 ? '' : 's'} still{' '}
                  {stats.missing === 1 ? 'has' : 'have'} no “Units / pack”.
                </b>{' '}
                Cost per unit will be empty in the export. Fill the highlighted boxes or save anyway.
                <div className="flex gap-2 mt-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMissingGateKind(null);
                      const el = document.querySelector<HTMLInputElement>('input[data-need-pack="1"]');
                      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      el?.focus();
                    }}
                    className="px-3 py-1 rounded-lg oh-btn-primary text-xs cursor-pointer"
                  >
                    Take me to the first one
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const k = missingGateKind;
                      setMissingGateKind(null);
                      doExport(k);
                    }}
                    className="px-3 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                  >
                    Save anyway
                  </button>
                </div>
              </div>
            )}

            <div className="sticky top-[50px] z-10 bg-[var(--bg)] py-3 border-b border-[var(--line)] space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="text-sm text-[var(--muted)] flex-1 min-w-[220px] tabular-nums">
                  <b className="text-[var(--ink)]">{stats.count}</b> doc{stats.count === 1 ? '' : 's'}
                  {stats.creditNoteCount > 0 && (
                    <>
                      {' '}
                      (<b className="text-[var(--bad)]">{stats.creditNoteCount} credit note</b>)
                    </>
                  )}
                  {displayedReceipts.length !== receipts.length && (
                    <>
                      {' '}
                      (<b className="text-[var(--accent)]">{displayedReceipts.length}</b> shown)
                    </>
                  )}{' '}
                  · net total{' '}
                  <b className="text-[var(--ink)]">
                    {currency} {fmtMoney(stats.total)}
                  </b>{' '}
                  · <b className="text-[var(--ink)]">{stats.review}</b> need review
                  {stats.missing > 0 && (
                    <>
                      {' '}
                      · <b className="text-[var(--ink)]">{stats.missing}</b> without units/pack
                    </>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => tryExport('xlsx')}
                  disabled={!canExport}
                  className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer"
                >
                  Download Excel (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() => tryExport('csv')}
                  disabled={!canExport}
                  className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
                >
                  Items as CSV
                </button>
                {receiptMonthFilter !== 'ALL' &&
                  receiptMonthFilter !== 'UNDATED' &&
                  displayedReceipts.length > 0 && (
                    <button
                      type="button"
                      disabled={!canDelete}
                      onClick={() => {
                        if (!onGuardDelete(`clear receipts for ${receiptMonthFilter}`)) return;
                        if (!clearMonthArmed) {
                          setClearMonthArmed(true);
                          setTimeout(() => setClearMonthArmed(false), 4000);
                          return;
                        }
                        setClearMonthArmed(false);
                        const toRemove = new Set(
                          receipts
                            .filter(
                              (r) => String(r.d?.date || '').trim().slice(0, 7) === receiptMonthFilter,
                            )
                            .map((r) => r.id),
                        );
                        queueRef.current = queueRef.current.filter((item) => !toRemove.has(item.id));
                        toRemove.forEach((id) => {
                          abortMapRef.current.get(id)?.abort();
                          abortMapRef.current.delete(id);
                        });
                        setReceipts((prev) => prev.filter((r) => !toRemove.has(r.id)));
                        setReceiptMonthFilter('ALL');
                        onLogData(
                          `Cleared ${receiptMonthFilter} receipts`,
                          `${toRemove.size} receipt(s) deleted`,
                          'WARNING',
                        );
                      }}
                      className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                    >
                      {clearMonthArmed
                        ? `Click again to delete ${
                            receipts.filter(
                              (r) => String(r.d?.date || '').trim().slice(0, 7) === receiptMonthFilter,
                            ).length
                          } in ${receiptMonthFilter}`
                        : `Clear ${receiptMonthFilter}`}
                    </button>
                  )}
                <button
                  type="button"
                  disabled={!canDelete}
                  onClick={() => {
                    if (!onGuardDelete('clear all receipts')) return;
                    if (!clearArmed) {
                      setClearArmed(true);
                      setTimeout(() => setClearArmed(false), 4000);
                      return;
                    }
                    setClearArmed(false);
                    const n = receipts.length;
                    queueRef.current = [];
                    abortMapRef.current.forEach((c) => c.abort());
                    setReceipts([]);
                    setShowRestored(false);
                    setStatus('');
                    onLogData('Cleared all receipts', `${n} receipt(s) deleted`, 'WARNING');
                  }}
                  className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                >
                  {clearArmed ? `Click again to delete all ${receipts.length}` : 'Clear all receipts'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={receiptSearch}
                    onChange={(e) => setReceiptSearch(e.target.value)}
                    placeholder="Filter by supplier, receipt no, date, or item…"
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-lg oh-field text-xs"
                  />
                </div>

                <label className="text-xs text-[var(--muted)] flex items-center gap-1.5">
                  <span>Month</span>
                  <select
                    value={receiptMonthFilter}
                    onChange={(e) => setReceiptMonthFilter(e.target.value)}
                    aria-label="Filter receipts by month"
                    className="px-2.5 py-1.5 rounded-lg oh-field text-xs text-[var(--ink)]"
                  >
                    <option value="ALL">All months ({receipts.length})</option>
                    {availableReceiptMonths.months.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    {availableReceiptMonths.hasUndated && (
                      <option value="UNDATED">No date yet</option>
                    )}
                  </select>
                </label>

                <label className="text-xs text-[var(--muted)] flex items-center gap-1.5">
                  <span>Sort</span>
                  <select
                    value={receiptSort}
                    onChange={(e) => setReceiptSort(e.target.value as ReceiptSortMode)}
                    aria-label="Sort receipts"
                    className="px-2.5 py-1.5 rounded-lg oh-field text-xs text-[var(--ink)]"
                  >
                    <option value="added">Upload order</option>
                    <option value="date_desc">Date (newest first)</option>
                    <option value="date_asc">Date (oldest first)</option>
                    <option value="supplier_asc">Supplier (A–Z)</option>
                    <option value="total_desc">Total (high → low)</option>
                    <option value="total_asc">Total (low → high)</option>
                    <option value="review">Needs review first</option>
                  </select>
                </label>

                <button
                  type="button"
                  onClick={toggleAllDisplayedCollapsed}
                  disabled={displayedReceipts.length === 0}
                  className="px-2.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
                >
                  {allDisplayedCollapsed ? 'Expand all' : 'Collapse all'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Receipt Cards */}
        <datalist id="brand-names-dl">
          {liveBrandOptions.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>

        <div className="space-y-4 mt-4">
          {receipts.length > 0 && displayedReceipts.length === 0 && (
            <div className="oh-panel rounded-xl p-6 text-center text-xs text-[var(--muted)]">
              No receipts match the selected month or search filter.{' '}
              <button
                type="button"
                onClick={() => {
                  setReceiptMonthFilter('ALL');
                  setReceiptSearch('');
                }}
                className="text-[var(--accent)] font-semibold underline cursor-pointer ml-1"
              >
                Show all receipts
              </button>
            </div>
          )}
          {displayedReceipts.map((r) => {
            const checks = runReceiptChecks(r, receipts);
            const badCount = checks.list.filter((x) => !x.ok).length;
            const miss = missingPacks(r);
            const isBusy = r.status === 'reading' || r.status === 'queued';
            const isCollapsed = Boolean(collapsedIds[r.id]);

            return (
              <div key={r.id} className="oh-panel rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedIds((prev) => ({ ...prev, [r.id]: !prev[r.id] }))
                    }
                    aria-label={isCollapsed ? `Expand ${r.name}` : `Collapse ${r.name}`}
                    className="inline-flex items-center gap-1.5 font-semibold text-sm flex-1 min-w-[180px] text-left cursor-pointer hover:text-[var(--accent)]"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-4 h-4 text-[var(--muted)] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[var(--muted)] shrink-0" />
                    )}
                    <span className="break-all">
                      {r.d.supplier ? `${r.d.supplier}` : r.name}
                    </span>
                    {r.d.docType === 'credit_note' && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--badbg)] text-[var(--bad)] text-[10px] font-bold uppercase tracking-wide shrink-0">
                        Credit Note / Return
                      </span>
                    )}
                    {(r.d.date || r.d.total != null) && (
                      <span className="text-xs font-normal text-[var(--muted)] tabular-nums ml-1">
                        {[
                          r.d.date || '',
                          r.d.total != null
                            ? `${r.d.docType === 'credit_note' ? '−' : ''}${currency} ${fmtMoney(Math.abs(r.d.total))}`
                            : '',
                          r.items.filter(hasItem).length
                            ? `${r.items.filter(hasItem).length} item(s)`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                  </button>

                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      isBusy
                        ? 'text-[var(--warn)]'
                        : r.status === 'error' && !r.d.supplier && !r.d.total
                          ? 'text-[var(--bad)]'
                          : !checks.ok
                            ? 'text-[var(--bad)]'
                            : miss.length
                              ? 'text-[var(--warn)]'
                              : 'text-[var(--ok)]'
                    }`}
                  >
                    {r.status === 'queued'
                      ? 'Queued'
                      : r.status === 'reading'
                        ? 'Reading…'
                        : r.status === 'error' && !r.d.supplier && !r.d.total
                          ? 'Not read'
                          : !checks.ok
                            ? `Needs review (${badCount})`
                            : miss.length
                              ? `Type units per pack (${miss.length})`
                              : 'All checks passed'}
                  </span>

                  {canEdit && (r.status === 'error' || r.status === 'queued') && (
                    <button
                      type="button"
                      onClick={() => handleRetryReceipt(r)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg oh-btn-primary text-xs cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Retry</span>
                    </button>
                  )}

                  {canEdit && r.blobs.length > 0 && aiReady && !isBusy && r.status !== 'error' && (
                    <button
                      type="button"
                      onClick={() => enqueueRead(r.id, true, r)}
                      className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      {r.d.supplier || r.d.total != null
                        ? 'Read again (careful)'
                        : 'Read'}
                    </button>
                  )}

                  {canEdit && r.blobs.length > 0 && !isBusy && (
                    <button
                      type="button"
                      onClick={() => {
                        if (joinArmedId === r.id) {
                          setJoinArmedId(null);
                          handleJoinNext(r);
                        } else {
                          setJoinArmedId(r.id);
                          setTimeout(
                            () => setJoinArmedId((cur) => (cur === r.id ? null : cur)),
                            4000,
                          );
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                    >
                      {joinArmedId === r.id ? 'Click again to join' : 'Join with receipt below'}
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!onGuardDelete(`remove ${r.name}`)) return;
                        abortMapRef.current.get(r.id)?.abort();
                        queueRef.current = queueRef.current.filter((x) => x.id !== r.id);
                        setReceipts((prev) => prev.filter((x) => x.id !== r.id));
                        onLogData('Receipt removed', r.name, 'WARNING');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg oh-btn-danger text-xs cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>

                {isCollapsed && !isBusy ? null : isBusy ? (
                  <div className="p-6 flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--muted)]">
                    <span>
                      {r.status === 'queued'
                        ? 'Queued for AI reading… click Retry if it appears stuck.'
                        : 'AI is reading this receipt… this can take up to a minute.'}
                    </span>
                    {canEdit && r.status === 'queued' && (
                      <button
                        type="button"
                        onClick={() => handleRetryReceipt(r)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Retry now</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div>
                    {r.error && (
                      <div className="m-4 mb-0 p-3 rounded-lg bg-[var(--badbg)] text-[var(--bad)] text-xs flex flex-wrap items-center justify-between gap-3">
                        <span>{r.error}</span>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => handleRetryReceipt(r)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg oh-btn-primary text-xs cursor-pointer shrink-0"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Retry</span>
                          </button>
                        )}
                      </div>
                    )}

                    <div className="p-4 grid grid-cols-1 md:grid-cols-[190px_minmax(0,1fr)] gap-5">
                      <div>
                        {r.thumb ? (
                          <button
                            type="button"
                            onClick={() => setLightboxSrc(r.full || r.thumb)}
                            className="relative group block w-full max-w-[220px] rounded-lg overflow-hidden border border-[var(--line)] bg-[var(--field)] cursor-zoom-in"
                          >
                            <img
                              src={r.thumb}
                              alt="Receipt picture"
                              className="w-full max-h-[320px] object-contain object-top"
                            />
                            <span className="absolute bottom-2 right-2 p-1 rounded bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                              <ZoomIn className="w-3.5 h-3.5" />
                            </span>
                          </button>
                        ) : (
                          <div className="w-full h-28 rounded-lg border border-dashed border-[var(--line)] flex items-center justify-center text-xs text-[var(--muted)]">
                            No picture
                          </div>
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                          <div>
                            <label className="block text-[11px] text-[var(--muted)] mb-0.5">
                              Document type
                            </label>
                            <select
                              disabled={!canEdit}
                              value={r.d.docType || 'invoice'}
                              onChange={(e) =>
                                canEdit &&
                                updateHeaderField(
                                  r.id,
                                  'docType',
                                  e.target.value === 'credit_note' ? 'credit_note' : 'invoice',
                                  false,
                                )
                              }
                              className={`w-full px-2.5 py-1.5 rounded-lg oh-field text-xs font-semibold ${
                                r.d.docType === 'credit_note'
                                  ? 'text-[var(--bad)] border-[var(--bad)]/50'
                                  : ''
                              }`}
                            >
                              <option value="invoice">Supplier Invoice / Receipt</option>
                              <option value="credit_note">Credit Note / Supplier Return (−)</option>
                            </select>
                          </div>
                          {RECEIPT_FIELDS.map((f) => {
                            const val = r.d[f.key];
                            const colSpan =
                              f.span === 3
                                ? 'col-span-2 sm:col-span-3'
                                : f.span === 2
                                  ? 'col-span-2'
                                  : '';
                            return (
                              <div key={f.key} className={colSpan}>
                                <label className="block text-[11px] text-[var(--muted)] mb-0.5">
                                  {f.label}
                                </label>
                                <input
                                  type={f.type === 'date' ? 'date' : 'text'}
                                  inputMode={f.type === 'num' ? 'decimal' : undefined}
                                  readOnly={!canEdit}
                                  value={val == null ? '' : String(val)}
                                  onChange={(e) => {
                                    if (!canEdit) return;
                                    updateHeaderField(
                                      r.id,
                                      f.key,
                                      e.target.value,
                                      f.type === 'num',
                                    );
                                  }}
                                  className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs tabular-nums"
                                />
                              </div>
                            );
                          })}
                        </div>

                        <div className="mt-4 border border-[var(--line)] rounded-lg overflow-x-auto">
                          {(() => {
                            const iSort = itemSorts[r.id] || {
                              key: 'orig' as ItemSortKey,
                              dir: 'asc' as SortDir,
                            };
                            const toggleItemSort = (k: ItemSortKey) => {
                              setItemSorts((prev) => {
                                const cur = prev[r.id] || { key: 'orig', dir: 'asc' };
                                if (k === 'orig') {
                                  return {
                                    ...prev,
                                    [r.id]: {
                                      key: 'orig',
                                      dir: cur.key === 'orig' && cur.dir === 'asc' ? 'desc' : 'asc',
                                    },
                                  };
                                }
                                if (cur.key !== k) {
                                  return { ...prev, [r.id]: { key: k, dir: 'asc' } };
                                }
                                if (cur.dir === 'asc') {
                                  return { ...prev, [r.id]: { key: k, dir: 'desc' } };
                                }
                                return { ...prev, [r.id]: { key: 'orig', dir: 'asc' } };
                              });
                            };
                            const sortedItemRows = r.items
                              .map((it, ix) => ({ it, ix }))
                              .sort((a, b) => {
                                if (iSort.key === 'orig') {
                                  return iSort.dir === 'asc' ? a.ix - b.ix : b.ix - a.ix;
                                }
                                const mult = iSort.dir === 'asc' ? 1 : -1;
                                let cmp = 0;
                                if (iSort.key === 'catalog') {
                                  const pa = a.it.catalogProductId ? catalogById.get(a.it.catalogProductId) : null;
                                  const pb = b.it.catalogProductId ? catalogById.get(b.it.catalogProductId) : null;
                                  cmp = cmpText(pa ? formatCatalogProductLabel(pa) : '', pb ? formatCatalogProductLabel(pb) : '');
                                } else if (iSort.key === 'code') cmp = cmpText(a.it.code, b.it.code);
                                else if (iSort.key === 'name') cmp = cmpText(a.it.name, b.it.name);
                                else if (iSort.key === 'size')
                                  cmp = cmpText(
                                    a.it.size ?? guessSizeWeight(a.it.name, a.it.desc),
                                    b.it.size ?? guessSizeWeight(b.it.name, b.it.desc),
                                  );
                                else if (iSort.key === 'brand') cmp = cmpText(a.it.brand, b.it.brand);
                                else if (iSort.key === 'desc') cmp = cmpText(a.it.desc, b.it.desc);
                                else if (iSort.key === 'uom') cmp = cmpText(a.it.uom || 'pcs', b.it.uom || 'pcs');
                                else if (iSort.key === 'qty') cmp = cmpNum(a.it.qty, b.it.qty);
                                else if (iSort.key === 'unit') cmp = cmpNum(a.it.unit, b.it.unit);
                                else if (iSort.key === 'pack') cmp = cmpNum(a.it.pack, b.it.pack);
                                else if (iSort.key === 'totalUnits')
                                  cmp = cmpNum(totalUnits(a.it), totalUnits(b.it));
                                else if (iSort.key === 'costPerUnit')
                                  cmp = cmpNum(costPerUnit(a.it), costPerUnit(b.it));
                                else if (iSort.key === 'amount') cmp = cmpNum(a.it.amount, b.it.amount);
                                return cmp !== 0 ? cmp * mult : a.ix - b.ix;
                              });

                            const itemCols: {
                              key: ItemSortKey;
                              label: string;
                              right?: boolean;
                            }[] = [
                              { key: 'orig', label: '#' },
                              { key: 'catalog', label: 'Catalog Product' },
                              { key: 'code', label: 'Barcode / Code' },
                              { key: 'name', label: 'Item' },
                              { key: 'size', label: 'Size / Weight' },
                              { key: 'brand', label: 'Brand' },
                              { key: 'desc', label: 'Description' },
                              { key: 'uom', label: 'UOM' },
                              { key: 'qty', label: 'Qty', right: true },
                              { key: 'unit', label: 'Price/pack', right: true },
                              { key: 'pack', label: 'Units/pack', right: true },
                              { key: 'totalUnits', label: 'Total units', right: true },
                              { key: 'costPerUnit', label: 'Cost/unit', right: true },
                              { key: 'amount', label: 'Amount', right: true },
                            ];

                            return (
                              <table className="w-full text-xs border-collapse">
                                <thead>
                                  <tr className="bg-[var(--field)] text-[var(--muted)] text-left">
                                    {itemCols.map((col) => {
                                      const active = iSort.key === col.key;
                                      return (
                                        <th
                                          key={col.key}
                                          className={`p-1.5 ${col.right ? 'text-right' : ''}`}
                                        >
                                          <button
                                            type="button"
                                            onClick={() => toggleItemSort(col.key)}
                                            className={`inline-flex items-center gap-0.5 font-semibold hover:text-[var(--ink)] cursor-pointer whitespace-nowrap ${
                                              col.right ? 'justify-end w-full' : ''
                                            }`}
                                          >
                                            <span>{col.label}</span>
                                            {active ? (
                                              iSort.dir === 'asc' ? (
                                                <ArrowUp className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                              ) : (
                                                <ArrowDown className="w-3 h-3 text-[var(--accent)] shrink-0" />
                                              )
                                            ) : (
                                              <ArrowUpDown className="w-2.5 h-2.5 opacity-40 shrink-0" />
                                            )}
                                          </button>
                                        </th>
                                      );
                                    })}
                                    <th className="p-1.5"></th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {sortedItemRows.map(({ it, ix }) => {
                                    const badLine = checks.badLines.has(ix);
                                    const needPk = miss.includes(ix);
                                    const cands = packCandidates(it.name);
                                    const hasBd = hasBreakdown(it);
                                    const bdAlloc = hasBd ? breakdownAllocatedUnits(it.breakdown) : 0;
                                    const bdTarget = breakdownTargetUnits(it);
                                    const bdMismatch =
                                      hasBd && bdTarget > 0 && Math.abs(bdAlloc - bdTarget) > 0.001;
                                    return (
                                      <React.Fragment key={ix}>
                                        <tr
                                          className={`border-t border-[var(--line)] ${
                                            badLine ? 'bg-[var(--badbg)]' : ''
                                          }`}
                                        >
                                          <td className="p-1.5 text-[var(--muted)] tabular-nums">
                                            {ix + 1}
                                          </td>
                                          <td className="p-1 min-w-[180px]">
                                            <CatalogProductPicker
                                              products={products}
                                              selectedId={it.catalogProductId ?? null}
                                              queryHint={it.name}
                                              placeholder="Pick catalog product…"
                                              compact
                                              disabled={!canEdit}
                                              onSelect={(p) =>
                                                selectCatalogProductForItem(r.id, ix, p)
                                              }
                                              onQuickCreate={
                                                canManageProducts && onCreateCatalogProduct
                                                  ? (seed) =>
                                                      setQuickCreateModal({
                                                        receiptId: r.id,
                                                        itemIdx: ix,
                                                        name: seed || it.name || '',
                                                        sizeLabel:
                                                          (it.size || '').trim() ||
                                                          guessSizeWeight(it.name, it.desc) ||
                                                          'Standard',
                                                        brand: it.brand || '',
                                                        subCategory:
                                                          ALL_SUBCATEGORIES_BY_GROUP.Beverages[0],
                                                        uom: normalizeUom(it.uom || 'pcs'),
                                                        defaultPack:
                                                          it.pack != null ? String(it.pack) : '',
                                                        sellingPrice: '',
                                                        barcode: it.code || '',
                                                        supplierAlias: it.name || '',
                                                        saving: false,
                                                        error: '',
                                                      })
                                                  : undefined
                                              }
                                            />
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              value={it.code}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'code', e.target.value)
                                              }
                                              className="w-20 px-1.5 py-1 rounded oh-field text-xs font-mono-num"
                                            />
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              value={it.name}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'name', e.target.value)
                                              }
                                              className="w-44 px-1.5 py-1 rounded oh-field text-xs"
                                            />
                                          </td>
                                          <td className="p-1">
                                            {(() => {
                                              const autoSz = guessSizeWeight(it.name, it.desc);
                                              const displaySz = it.size !== undefined ? it.size : autoSz;
                                              const isAutoStyled =
                                                (it.size === undefined && Boolean(autoSz)) ||
                                                (Boolean(it.sizeAuto) && Boolean(it.size));
                                              return (
                                                <input
                                                  readOnly={!canEdit}
                                                  value={displaySz}
                                                  placeholder="240ml, 60g…"
                                                  onChange={(e) =>
                                                    canEdit &&
                                                    updateItemField(r.id, ix, 'size', e.target.value)
                                                  }
                                                  onBlur={() =>
                                                    canEdit &&
                                                    learnItemFromRow({
                                                      ...it,
                                                      size: displaySz,
                                                      sizeAuto: isAutoStyled,
                                                    })
                                                  }
                                                  className={`w-24 px-1.5 py-1 rounded oh-field text-xs ${
                                                    isAutoStyled ? 'italic text-[var(--accent)]' : ''
                                                  }`}
                                                />
                                              );
                                            })()}
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              value={it.brand}
                                              list="brand-names-dl"
                                              placeholder="brand"
                                              onFocus={() => {
                                                focusedReceiptBrandRef.current = true;
                                              }}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'brand', e.target.value)
                                              }
                                              onBlur={() => {
                                                focusedReceiptBrandRef.current = false;
                                                if (!canEdit) return;
                                                learnItemFromRow(it);
                                                syncBrandRuleFromItem(it);
                                              }}
                                              className={`w-28 px-1.5 py-1 rounded oh-field text-xs ${
                                                it.brandAuto && it.brand
                                                  ? 'italic text-[var(--accent)]'
                                                  : ''
                                              }`}
                                            />
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              value={it.desc}
                                              placeholder="flavour, notes…"
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'desc', e.target.value)
                                              }
                                              onBlur={() => canEdit && learnItemFromRow(it)}
                                              className="w-40 px-1.5 py-1 rounded oh-field text-xs"
                                            />
                                          </td>
                                          <td className="p-1">
                                            <select
                                              disabled={!canEdit}
                                              value={normalizeUom(it.uom || 'pcs')}
                                              aria-label={`UOM for ${it.name || `line ${ix + 1}`}`}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'uom', e.target.value)
                                              }
                                              className="w-16 px-1 py-1 rounded oh-field text-xs"
                                            >
                                              {UOM_OPTIONS.map((u) => (
                                                <option key={u} value={u}>
                                                  {u}
                                                </option>
                                              ))}
                                            </select>
                                          </td>
                                          <td className="p-1">
                                            <input
                                              type="number"
                                              step="any"
                                              readOnly={!canEdit}
                                              inputMode="decimal"
                                              value={it.qty == null ? '' : String(it.qty)}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'qty', e.target.value)
                                              }
                                              className="w-16 px-1.5 py-1 rounded oh-field text-xs text-right tabular-nums"
                                            />
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              inputMode="decimal"
                                              value={it.unit == null ? '' : String(it.unit)}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'unit', e.target.value)
                                              }
                                              className="w-16 px-1.5 py-1 rounded oh-field text-xs text-right tabular-nums"
                                            />
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              inputMode="numeric"
                                              data-need-pack={needPk ? '1' : undefined}
                                              placeholder="type"
                                              value={it.pack == null ? '' : String(it.pack)}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'pack', e.target.value)
                                              }
                                              onBlur={() => canEdit && learnItemFromRow(it)}
                                              className={`w-16 px-1.5 py-1 rounded border text-xs text-right tabular-nums ${
                                                needPk
                                                  ? 'bg-[var(--warnbg)] border-[var(--warn)]'
                                                  : 'oh-field'
                                              } ${
                                                it.packAuto && it.pack != null
                                                  ? 'italic text-[var(--accent)]'
                                                  : ''
                                              }`}
                                            />
                                            {canEdit && cands.length >= 2 && (
                                              <div className="flex flex-wrap gap-1 justify-end mt-1">
                                                {cands.slice(0, 4).map((c) => (
                                                  <button
                                                    key={c.n}
                                                    type="button"
                                                    onClick={() => {
                                                      updateItemField(
                                                        r.id,
                                                        ix,
                                                        'pack',
                                                        String(c.n),
                                                      );
                                                      learnItemFromRow({
                                                        ...it,
                                                        pack: c.n,
                                                        packAuto: false,
                                                      });
                                                    }}
                                                    className={`px-1.5 py-0.5 rounded text-[11px] border cursor-pointer ${
                                                      it.pack === c.n
                                                        ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-[var(--accent)]'
                                                        : 'border-[var(--accent)] text-[var(--accent)]'
                                                    }`}
                                                  >
                                                    {c.n}
                                                  </button>
                                                ))}
                                              </div>
                                            )}
                                          </td>
                                          <td className="p-1.5 text-right tabular-nums text-[var(--muted)]">
                                            {fmtUnits(totalUnits(it))}
                                          </td>
                                          <td className="p-1.5 text-right tabular-nums text-[var(--muted)]">
                                            {fmtCost(costPerUnit(it))}
                                          </td>
                                          <td className="p-1">
                                            <input
                                              readOnly={!canEdit}
                                              inputMode="decimal"
                                              value={it.amount == null ? '' : String(it.amount)}
                                              onChange={(e) =>
                                                canEdit &&
                                                updateItemField(r.id, ix, 'amount', e.target.value)
                                              }
                                              className="w-20 px-1.5 py-1 rounded oh-field text-xs text-right tabular-nums"
                                            />
                                          </td>
                                          <td className="p-1 text-center whitespace-nowrap">
                                            <div className="inline-flex items-center gap-1">
                                              {canEdit && it.name.trim() && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setBreakdownTarget({ receiptId: r.id, itemIdx: ix })
                                                  }
                                                  title="Split bulk/assorted item into exact product, colour/flavour, and weight"
                                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] cursor-pointer ${
                                                    bdMismatch
                                                      ? 'bg-[var(--warnbg)] text-[var(--warn)] border border-[var(--warn)] font-semibold'
                                                      : hasBd
                                                        ? 'bg-[var(--okbg)] text-[var(--ok)] border border-[var(--ok)]/40 font-semibold'
                                                        : 'oh-btn-alt'
                                                  }`}
                                                >
                                                  <GitBranch className="w-3 h-3" />
                                                  <span>
                                                    {hasBd ? `Split (${it.breakdown!.length})` : 'Split'}
                                                  </span>
                                                </button>
                                              )}
                                              {canEdit && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setReceipts((prev) =>
                                                      prev.map((x) =>
                                                        x.id === r.id
                                                          ? {
                                                              ...x,
                                                              items: x.items.filter(
                                                                (_, idx) => idx !== ix,
                                                              ),
                                                            }
                                                          : x,
                                                      ),
                                                    )
                                                  }
                                                  className="px-2 py-0.5 rounded oh-btn-danger text-xs cursor-pointer"
                                                >
                                                  ×
                                                </button>
                                              )}
                                            </div>
                                          </td>
                                        </tr>
                                        {hasBd && (
                                          <tr className="bg-[var(--field)]/45">
                                            <td></td>
                                            <td colSpan={14} className="px-2 py-1 text-[11px]">
                                              <div className="flex flex-wrap items-center gap-1.5">
                                                <span
                                                  className={`font-semibold ${
                                                    bdMismatch
                                                      ? 'text-[var(--warn)]'
                                                      : 'text-[var(--accent)]'
                                                  }`}
                                                >
                                                  Breakdown ({fmtUnits(bdAlloc)}/{fmtUnits(bdTarget)}):
                                                </span>
                                                {(it.breakdown || [])
                                                  .filter((b) => b.name.trim() && b.units > 0)
                                                  .map((b, bi) => (
                                                    <span
                                                      key={bi}
                                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--panel)] border border-[var(--line)] text-[var(--ink)]"
                                                    >
                                                      <span>{formatBreakdownProductName(b)}</span>
                                                      {b.size && (
                                                        <span className="text-[var(--muted)]">
                                                          ({b.size})
                                                        </span>
                                                      )}
                                                      <span className="font-semibold text-[var(--accent)]">
                                                        ×{b.units}
                                                      </span>
                                                    </span>
                                                  ))}
                                                {bdMismatch && (
                                                  <span className="text-[var(--warn)]">
                                                    — Qty/pack changed; click Split to rebalance
                                                  </span>
                                                )}
                                              </div>
                                            </td>
                                          </tr>
                                        )}
                                      </React.Fragment>
                                    );
                                  })}
                                </tbody>
                              </table>
                            );
                          })()}
                        </div>

                        {canEdit && (
                          <div className="mt-2">
                            <button
                              type="button"
                              onClick={() =>
                                setReceipts((prev) =>
                                  prev.map((x) =>
                                    x.id === r.id
                                      ? { ...x, items: [...x.items, newReceiptItem()] }
                                      : x,
                                  ),
                                )
                              }
                              className="px-2.5 py-1 rounded-lg oh-btn-alt text-xs cursor-pointer"
                            >
                              + Add item line
                            </button>
                          </div>
                        )}

                        <ul className="mt-3 space-y-1 text-xs">
                          {checks.list.map((c, ci) => (
                            <li
                              key={ci}
                              className={`flex items-start gap-1.5 ${
                                c.ok ? 'text-[var(--ink)]' : 'text-[var(--bad)]'
                              }`}
                            >
                              {c.ok ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)] shrink-0 mt-0.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-[var(--bad)] shrink-0 mt-0.5" />
                              )}
                              <span>{c.text}</span>
                            </li>
                          ))}
                          <li
                            className={`flex items-start gap-1.5 ${
                              miss.length ? 'text-[var(--warn)]' : 'text-[var(--ink)]'
                            }`}
                          >
                            {miss.length ? (
                              <AlertTriangle className="w-3.5 h-3.5 text-[var(--warn)] shrink-0 mt-0.5" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ok)] shrink-0 mt-0.5" />
                            )}
                            <span>
                              {miss.length
                                ? `Units per pack still empty on line ${miss
                                    .map((x) => x + 1)
                                    .join(', ')}.`
                                : 'Units per pack filled in on every line'}
                            </span>
                          </li>
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Lightbox */}
      {lightboxSrc && (
        <div
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-5 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            aria-label="Close zoom"
            className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="Receipt enlarged"
            className="max-w-full max-h-full rounded-lg bg-white"
          />
        </div>
      )}

      {/* Quick-Create Master Product Modal */}
      {quickCreateModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add New Product to Master Catalog"
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !quickCreateModal.saving && setQuickCreateModal(null)}
        >
          <div
            className="oh-panel rounded-2xl w-full max-w-md p-5 space-y-3.5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-semibold">
                  Register Master Product
                </h3>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Save to Master Catalog and link this receipt line immediately.
                </p>
              </div>
              <button
                type="button"
                disabled={quickCreateModal.saving}
                onClick={() => setQuickCreateModal(null)}
                aria-label="Close modal"
                className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {quickCreateModal.error && (
              <div className="p-2.5 rounded-lg bg-[var(--badbg)] text-[var(--bad)] text-xs">
                {quickCreateModal.error}
              </div>
            )}

            <div className="space-y-2.5 text-xs">
              <div>
                <label className="block font-semibold text-[var(--muted)] mb-1">
                  Canonical Product Name *
                </label>
                <input
                  type="text"
                  value={quickCreateModal.name}
                  onChange={(e) =>
                    setQuickCreateModal((cur) =>
                      cur ? { ...cur, name: e.target.value } : null,
                    )
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Size / Weight
                  </label>
                  <input
                    type="text"
                    value={quickCreateModal.sizeLabel}
                    placeholder="e.g. 240ml, 60g, Standard"
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, sizeLabel: e.target.value } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Brand
                  </label>
                  <input
                    type="text"
                    value={quickCreateModal.brand}
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, brand: e.target.value } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Category
                  </label>
                  <select
                    value={quickCreateModal.subCategory}
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur
                          ? {
                              ...cur,
                              subCategory: e.target.value as ProductSubCategory,
                            }
                          : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  >
                    {RETAIL_DEPARTMENTS.map((dept) => (
                      <optgroup key={dept} label={dept}>
                        {ALL_SUBCATEGORIES_BY_GROUP[dept].map((sc) => (
                          <option key={sc} value={sc}>
                            {dept} · {sc}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Unit of Measure (UOM)
                  </label>
                  <select
                    value={quickCreateModal.uom}
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, uom: normalizeUom(e.target.value) } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  >
                    {UOM_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Default Units / Pack (opt.)
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={quickCreateModal.defaultPack}
                    placeholder="e.g. 24"
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, defaultPack: e.target.value } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    POS Selling Price ({currency}, opt.)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={quickCreateModal.sellingPrice}
                    placeholder="e.g. 2.50"
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, sellingPrice: e.target.value } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Barcode (opt.)
                  </label>
                  <input
                    type="text"
                    value={quickCreateModal.barcode}
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, barcode: e.target.value } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--muted)] mb-1">
                    Supplier Alias
                  </label>
                  <input
                    type="text"
                    value={quickCreateModal.supplierAlias}
                    onChange={(e) =>
                      setQuickCreateModal((cur) =>
                        cur ? { ...cur, supplierAlias: e.target.value } : null,
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg oh-field text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={quickCreateModal.saving}
                onClick={() => setQuickCreateModal(null)}
                className="px-3.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={quickCreateModal.saving || !quickCreateModal.name.trim()}
                onClick={handleQuickCreateCatalogProduct}
                className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
              >
                {quickCreateModal.saving ? 'Saving…' : 'Save & Link'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Item Breakdown Modal */}
      {breakdownTarget && (() => {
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
