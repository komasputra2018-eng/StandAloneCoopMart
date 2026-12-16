import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  Check,
  CreditCard,
  DollarSign,
  Edit3,
  FileText,
  HelpCircle,
  KeyRound,
  Minus,
  Package,
  Plus,
  Printer,
  QrCode,
  Receipt as ReceiptIcon,
  RotateCcw,
  ScanBarcode,
  Search,
  Settings,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  Usb,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  CatalogProduct,
  CatalogProductInput,
  DailyZReadSettlement,
  ProductCategoryGroup,
  ReceiptRecord,
  StockAdjustmentReason,
  VendingSaleRow,
  VendingStockEdit,
  VendingWorkspaceData,
} from '../types/app';
import {
  connectCashDrawerSerial,
  disconnectCashDrawerSerial,
  getPreviouslyAuthorizedSerialCount,
  isCashDrawerSerialConnected,
  isWebSerialSupported,
  kickCashDrawerSerial,
  playPosBeep,
} from '../services/cashDrawer';
import { readAsDataURL } from '../services/receiptLogic';
import { RETAIL_DEPARTMENTS, STOCK_ADJUSTMENT_REASONS } from '../services/retailTaxonomy';
import {
  catalogSkuKey,
  computeStockReconciliation,
  normCatalogBarcode,
  normCatalogSkuCode,
  normCatalogText,
} from '../services/stockCore';
import { fmtMoney, round2 } from '../services/storage';
import { mergeDailySettlements } from '../services/vendingLogic';

interface PosTabProps {
  config: AppConfig;
  logoSrc: string;
  products: CatalogProduct[];
  receipts: ReceiptRecord[];
  vendingData: VendingWorkspaceData;
  setVendingData: React.Dispatch<React.SetStateAction<VendingWorkspaceData>>;
  dailySettlements: DailyZReadSettlement[];
  onSaveSettlements: (next: DailyZReadSettlement[], detail?: string) => Promise<void>;
  onCreateCatalogProduct: (input: CatalogProductInput) => Promise<CatalogProduct>;
  onUpdateConfig: (next: AppConfig, detail: string) => void;
  canEdit: boolean;
  canManageProducts: boolean;
  canManageConfig: boolean;
  canDelete: boolean;
  onLogData: (action: string, detail: string, status?: 'SUCCESS' | 'DENIED' | 'WARNING') => void;
  onNotify: (msg: string, tone?: 'ok' | 'bad') => void;
  onOpenPosSalesTab?: () => void;
}

type PaymentMethod = 'Cash' | 'DuitNow QR' | 'Card';

interface CartLine {
  key: string;
  product: CatalogProduct;
  qty: number;
  unitPrice: number;
}

interface CompletedReceipt {
  receiptRef: string;
  dateIso: string;
  timeLabel: string;
  counter: string;
  payment: PaymentMethod;
  isReturnSlip?: boolean;
  reasonNote?: string;
  lines: Array<{
    name: string;
    sizeLabel: string;
    barcode: string;
    qty: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  subtotal: number;
  discount: number;
  total: number;
  cashTendered: number | null;
  changeDue: number | null;
}

interface LogTxGroup {
  ref: string;
  dateIso: string;
  counter: string;
  payment: string;
  total: number;
  units: number;
  isVoid: boolean;
  isReturn: boolean;
  items: VendingSaleRow[];
}

interface ReturnModalState {
  tx: LogTxGroup;
  qtys: number[];
  refundMethod: PaymentMethod;
  restockMode: 'restock' | 'damaged';
  refundAmountInput: string;
  reason: string;
}

interface EditLineDraft {
  productId: number | null;
  productName: string;
  barcode: string;
  skuCode: string;
  posCategory: string;
  qty: string;
  unitPrice: string;
  lineSales: string;
  unitCost: number;
}

interface EditModalState {
  tx: LogTxGroup;
  payment: PaymentMethod;
  lines: EditLineDraft[];
}

interface StockAdjustModalState {
  productId: number;
  mode: 'count' | 'delta';
  value: string;
  reason: StockAdjustmentReason;
  note: string;
}

function localDateIso(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function compressQrDataUrl(dataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 480;
      let w = img.naturalWidth || maxDim;
      let h = img.naturalHeight || maxDim;
      if (w > maxDim || h > maxDim) {
        const scale = Math.min(maxDim / w, maxDim / h);
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Could not load QR image.'));
    img.src = dataUrl;
  });
}

export const PosTab: React.FC<PosTabProps> = ({
  config,
  logoSrc,
  products,
  receipts,
  vendingData,
  setVendingData,
  dailySettlements,
  onSaveSettlements,
  onCreateCatalogProduct,
  onUpdateConfig,
  canEdit,
  canManageProducts,
  canManageConfig,
  canDelete,
  onLogData,
  onNotify,
  onOpenPosSalesTab,
}) => {
  const currency = config.currency || 'RM';
  const counterName = config.posCounterName?.trim() || 'Counter 1';
  const autoKickDrawer = config.posAutoKickDrawer !== false;
  const baudRate = config.posBaudRate || 9600;
  const todayIso = localDateIso();

  // Scanner & Product Search state
  const scanInputRef = useRef<HTMLInputElement>(null);
  const [scanCode, setScanCode] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [catFilter, setCatFilter] = useState<'ALL' | ProductCategoryGroup>('ALL');
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null);
  const [lastScannedMsg, setLastScannedMsg] = useState<string>('');

  // Quick-add unknown product modal
  const [quickAddName, setQuickAddName] = useState('');
  const [quickAddPrice, setQuickAddPrice] = useState('');
  const [quickAddSaving, setQuickAddSaving] = useState(false);

  // Camera QR & Barcode Scanner state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const qrInstanceRef = useRef<Html5Qrcode | null>(null);
  const lastCamHitRef = useRef<{ code: string; ts: number }>({ code: '', ts: 0 });
  const scannerRegionId = 'pos-camera-scanner-region';

  // Cart & Checkout state
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discountInput, setDiscountInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [cashTenderInput, setCashTenderInput] = useState('');
  const [lastReceipt, setLastReceipt] = useState<CompletedReceipt | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);

  // Cash Drawer Hardware & Settings Modal
  const [hardwareModalOpen, setHardwareModalOpen] = useState(false);
  const [serialConnected, setSerialConnected] = useState(() => isCashDrawerSerialConnected());
  const [serialDeviceLabel, setSerialDeviceLabel] = useState<string>('');
  const [authorizedPortsCount, setAuthorizedPortsCount] = useState(0);
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [draftCounterName, setDraftCounterName] = useState(counterName);
  const [draftReceiptFooter, setDraftReceiptFooter] = useState(
    config.posReceiptFooter || 'Thank you for shopping at Co-op Mart!',
  );
  const [draftAutoKick, setDraftAutoKick] = useState(autoKickDrawer);
  const [draftBaud, setDraftBaud] = useState(baudRate);
  const qrUploadRef = useRef<HTMLInputElement>(null);

  // Shift Transactions & Z-Read view toggle
  const [showTodayLog, setShowTodayLog] = useState(false);
  const [logDateFilter, setLogDateFilter] = useState<string>(todayIso);
  const [logSearch, setLogSearch] = useState('');
  const [zSyncBusy, setZSyncBusy] = useState(false);

  // Post-sale adjustment modals (Return/Refund, Edit/Wrong Product, Void, Stock Adjust)
  const [returnModal, setReturnModal] = useState<ReturnModalState | null>(null);
  const [editModal, setEditModal] = useState<EditModalState | null>(null);
  const [voidTarget, setVoidTarget] = useState<LogTxGroup | null>(null);
  const [stockAdjustModal, setStockAdjustModal] = useState<StockAdjustModalState | null>(null);

  useEffect(() => {
    setDraftCounterName(counterName);
    setDraftReceiptFooter(config.posReceiptFooter || 'Thank you for shopping at Co-op Mart!');
    setDraftAutoKick(autoKickDrawer);
    setDraftBaud(baudRate);
  }, [counterName, config.posReceiptFooter, autoKickDrawer, baudRate]);

  useEffect(() => {
    void getPreviouslyAuthorizedSerialCount().then(setAuthorizedPortsCount);
  }, [serialConnected]);

  // Compute live available stock per catalogProductId
  const stockByProductId = useMemo(() => {
    const recon = computeStockReconciliation({
      receipts,
      filePurchases: vendingData.filePurchases || [],
      sales: vendingData.sales || [],
      mappings: vendingData.mappings || {},
      stockEdits: vendingData.stockEdits || {},
      products,
    });
    const map = new Map<number, { remaining: number; bought: number; sold: number; status: string }>();
    recon.skus.forEach((r) => {
      if (r.catalogProductId != null) {
        const cur = map.get(r.catalogProductId);
        map.set(r.catalogProductId, {
          remaining: cur ? cur.remaining + r.inStock : r.inStock,
          bought: cur ? cur.bought + r.bought : r.bought,
          sold: cur ? cur.sold + r.sold : r.sold,
          status: r.status,
        });
      }
    });
    return map;
  }, [receipts, vendingData, products]);

  // Active sellable catalog products
  const activeProducts = useMemo(
    () => products.filter((p) => p.active !== false),
    [products],
  );

  // Lookup index for fast Barcode / QR / SKU scans
  const lookupProductByCode = useCallback(
    (rawInput: string): CatalogProduct | null => {
      const trimmed = rawInput.trim();
      if (!trimmed) return null;

      // Support store QR prefixes like "SKU:123", "COOP:123", or URL query ?barcode=...
      let candidate = trimmed;
      const prefixMatch = /^(?:COOP|SKU|PROD|ID)\s*:\s*(\d+)$/i.exec(trimmed);
      if (prefixMatch) {
        const pid = Number(prefixMatch[1]);
        const byId = activeProducts.find((p) => p.id === pid);
        if (byId) return byId;
      }
      try {
        if (/^https?:\/\//i.test(trimmed)) {
          const url = new URL(trimmed);
          const qCode = url.searchParams.get('barcode') || url.searchParams.get('sku');
          if (qCode) candidate = qCode.trim();
        }
      } catch {
        // ignore URL parse error
      }

      const normBc = normCatalogBarcode(candidate);
      const normSku = normCatalogSkuCode(candidate);
      const normText = normCatalogText(candidate);

      if (normBc) {
        const bcHit = activeProducts.find(
          (p) => normCatalogBarcode(p.barcode || '') === normBc,
        );
        if (bcHit) return bcHit;
      }
      if (normSku) {
        const skuHit = activeProducts.find(
          (p) => normCatalogSkuCode(p.skuCode || '') === normSku,
        );
        if (skuHit) return skuHit;
      }
      if (normText) {
        const nameHit = activeProducts.find(
          (p) =>
            normCatalogText(p.name) === normText ||
            p.vendingAliases.some((a) => normCatalogText(a) === normText) ||
            p.supplierAliases.some((a) => normCatalogText(a) === normText),
        );
        if (nameHit) return nameHit;
      }
      return null;
    },
    [activeProducts],
  );

  const addProductToCart = useCallback(
    (product: CatalogProduct) => {
      const unitPrice = round2(product.sellingPrice ?? 0);
      setCart((prev) => {
        const idx = prev.findIndex((line) => line.product.id === product.id);
        if (idx >= 0) {
          return prev.map((line, i) =>
            i === idx ? { ...line, qty: line.qty + 1 } : line,
          );
        }
        return [
          ...prev,
          {
            key: `p_${product.id}`,
            product,
            qty: 1,
            unitPrice,
          },
        ];
      });
      setUnknownBarcode(null);
      setLastScannedMsg(
        `Added ${product.name}${product.sizeLabel && product.sizeLabel !== 'Standard' ? ` (${product.sizeLabel})` : ''}`,
      );
      playPosBeep('scan');
    },
    [],
  );

  const handleScanCode = useCallback(
    (rawCode: string, fromCamera = false) => {
      const code = rawCode.trim();
      if (!code) return;
      const found = lookupProductByCode(code);
      if (found) {
        addProductToCart(found);
        if (!fromCamera) setScanCode('');
      } else {
        playPosBeep('error');
        setUnknownBarcode(code);
        setQuickAddName('');
        setQuickAddPrice('');
        setLastScannedMsg('');
        if (!fromCamera) setScanCode('');
      }
    },
    [lookupProductByCode, addProductToCart],
  );

  // Camera Scanner lifecycle (html5-qrcode)
  const stopCameraScanner = useCallback(async () => {
    const inst = qrInstanceRef.current;
    qrInstanceRef.current = null;
    if (inst) {
      try {
        await inst.stop();
      } catch {
        // ignore if already stopped
      }
      try {
        inst.clear();
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    if (!cameraOpen) {
      void stopCameraScanner();
      return;
    }

    let cancelled = false;
    setCameraError('');

    const start = async () => {
      try {
        const list = await Html5Qrcode.getCameras().catch(() => []);
        if (cancelled) return;
        const mapped = (list || []).map((c, idx) => ({
          id: c.id,
          label: c.label || `Camera ${idx + 1}`,
        }));
        setCameras(mapped);

        const scanner = new Html5Qrcode(scannerRegionId, {
          verbose: false,
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.ITF,
          ],
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        });
        qrInstanceRef.current = scanner;

        const targetCamera: string | MediaTrackConstraints =
          selectedCameraId || (mapped.length > 0 ? mapped[mapped.length - 1].id : { facingMode: 'environment' });

        await scanner.start(
          targetCamera,
          { fps: 10, qrbox: { width: 250, height: 150 } },
          (decodedText) => {
            if (cancelled) return;
            const now = Date.now();
            if (
              decodedText === lastCamHitRef.current.code &&
              now - lastCamHitRef.current.ts < 1500
            ) {
              return;
            }
            lastCamHitRef.current = { code: decodedText, ts: now };
            handleScanCode(decodedText, true);
          },
          () => {
            // ignore per-frame decode misses
          },
        );
      } catch (err: unknown) {
        if (!cancelled) {
          setCameraError(
            err instanceof Error
              ? err.message
              : 'Could not start camera. Check browser camera permission or use a USB scanner.',
          );
        }
      }
    };

    void start();
    return () => {
      cancelled = true;
      void stopCameraScanner();
    };
  }, [cameraOpen, selectedCameraId, handleScanCode, stopCameraScanner]);

  // Filtered catalog grid
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeProducts
      .filter((p) => {
        if (catFilter !== 'ALL' && p.categoryGroup !== catFilter) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          p.skuCode.toLowerCase().includes(q) ||
          p.sizeLabel.toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [activeProducts, catFilter, searchQuery]);

  // Totals
  const cartSubtotal = useMemo(
    () => round2(cart.reduce((sum, l) => sum + l.qty * l.unitPrice, 0)),
    [cart],
  );
  const parsedDiscount = Math.max(0, Math.min(cartSubtotal, round2(Number(discountInput) || 0)));
  const cartTotal = round2(Math.max(0, cartSubtotal - parsedDiscount));
  const parsedCashTender = round2(Number(cashTenderInput) || 0);
  const cashChange =
    paymentMethod === 'Cash' && cashTenderInput.trim() !== ''
      ? round2(parsedCashTender - cartTotal)
      : null;

  const triggerThermalPrint = useCallback((receipt: CompletedReceipt) => {
    setLastReceipt(receipt);
    window.setTimeout(() => {
      document.body.classList.add('pos-printing');
      try {
        window.print();
      } finally {
        window.setTimeout(() => {
          document.body.classList.remove('pos-printing');
        }, 400);
      }
    }, 80);
  }, []);

  const handleCompleteSale = async (andPrint: boolean) => {
    if (!canEdit) {
      onNotify('Your role is view-only and cannot ring up sales.', 'bad');
      return;
    }
    if (cart.length === 0) return;

    const zeroPriced = cart.find((l) => l.unitPrice <= 0);
    if (zeroPriced) {
      onNotify(
        `Set a selling price above 0 for "${zeroPriced.product.name}" before completing checkout.`,
        'bad',
      );
      return;
    }

    if (paymentMethod === 'Cash' && cashTenderInput.trim() !== '' && parsedCashTender < cartTotal) {
      onNotify('Cash tendered is less than the total due.', 'bad');
      return;
    }

    setCheckoutBusy(true);
    try {
      const now = new Date();
      const dateIso = localDateIso(now);
      const timeLabel = now.toTimeString().slice(0, 8);
      const hour = now.getHours();
      const dow = now.getDay();
      const receiptRef = `POS-${dateIso.replace(/-/g, '')}-${String(now.getHours()).padStart(2, '0')}${String(
        now.getMinutes(),
      ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}-${Math.random()
        .toString(36)
        .slice(2, 5)
        .toUpperCase()}`;

      // Pro-rate bill discount cleanly across lines so net sales totals match cash/QR drawer exactly
      const factor = cartSubtotal > 0 ? cartTotal / cartSubtotal : 1;
      let allocatedNet = 0;

      const newSalesRows: VendingSaleRow[] = cart.map((line, idx) => {
        const gross = round2(line.qty * line.unitPrice);
        const net =
          idx === cart.length - 1
            ? round2(Math.max(0, cartTotal - allocatedNet))
            : round2(gross * factor);
        allocatedNet = round2(allocatedNet + net);
        const lineDisc = round2(Math.max(0, gross - net));
        const unitCost = line.product.costPrice ?? 0;

        return {
          machine: counterName,
          productRaw: line.product.name,
          productClean: line.product.name,
          barcode: line.product.barcode || '',
          skuCode: line.product.skuCode || '',
          posCategory: line.product.subCategory || line.product.categoryGroup,
          dateIso,
          timeStr: timeLabel,
          hour,
          dow,
          qty: line.qty,
          price: line.unitPrice,
          grossAmount: gross,
          discount: lineDisc,
          sales: net,
          machineCost: round2(unitCost * line.qty),
          payment: paymentMethod,
          status: 'Completed',
          refunded: false,
          priceSource: line.product.sellingPrice === line.unitPrice ? 'catalog' : 'manual',
          sourceType: 'pos_counter',
          importBatchId: receiptRef,
          rowHash: `${receiptRef}:${line.product.id}:${idx}`,
        };
      });

      // Ensure catalog mappings link directly so Shelf Stock & Reports reflect exact SKU immediately
      const nextMappings = { ...(vendingData.mappings || {}) };
      cart.forEach((line) => {
        const key = `${normCatalogText(line.product.name)}`;
        if (key && !nextMappings[key]) {
          nextMappings[key] = `__cat__:${line.product.id}`;
        }
      });

      setVendingData((prev) => ({
        ...prev,
        sales: [...(prev.sales || []), ...newSalesRows],
        mappings: nextMappings,
      }));

      const completedReceipt: CompletedReceipt = {
        receiptRef,
        dateIso,
        timeLabel,
        counter: counterName,
        payment: paymentMethod,
        lines: cart.map((l) => ({
          name: l.product.name,
          sizeLabel: l.product.sizeLabel,
          barcode: l.product.barcode || l.product.skuCode || '',
          qty: l.qty,
          unitPrice: l.unitPrice,
          lineTotal: round2(l.qty * l.unitPrice),
        })),
        subtotal: cartSubtotal,
        discount: parsedDiscount,
        total: cartTotal,
        cashTendered:
          paymentMethod === 'Cash'
            ? cashTenderInput.trim() !== ''
              ? parsedCashTender
              : cartTotal
            : null,
        changeDue:
          paymentMethod === 'Cash'
            ? cashTenderInput.trim() !== ''
              ? round2(parsedCashTender - cartTotal)
              : 0
            : null,
      };

      setLastReceipt(completedReceipt);
      setCart([]);
      setDiscountInput('');
      setCashTenderInput('');
      setLastScannedMsg('');
      playPosBeep('checkout');

      // Kick cash drawer on Cash checkout if connected over USB Serial
      if (paymentMethod === 'Cash' && autoKickDrawer && (serialConnected || authorizedPortsCount > 0)) {
        kickCashDrawerSerial(baudRate).catch(() => {
          // silently fall back to print-to-kick / manual if unplugged
        });
      }

      if (andPrint) {
        triggerThermalPrint(completedReceipt);
      }

      onLogData(
        'POS counter checkout',
        `${receiptRef} · ${counterName} · ${paymentMethod} · ${currency} ${fmtMoney(cartTotal)} (${newSalesRows.length} SKU)`,
        'SUCCESS',
      );
      onNotify(
        `Sale completed: ${currency} ${fmtMoney(cartTotal)}${
          completedReceipt.changeDue && completedReceipt.changeDue > 0
            ? ` · Change ${currency} ${fmtMoney(completedReceipt.changeDue)}`
            : ''
        }`,
        'ok',
      );

      window.setTimeout(() => scanInputRef.current?.focus(), 60);
    } finally {
      setCheckoutBusy(false);
    }
  };

  // Today's net counter sales summary (includes negative isReturn refund rows so drawer cash/QR/card stays exact)
  const summarizeSalesRows = useCallback(
    (rows: VendingSaleRow[]) => {
      let total = 0;
      let cash = 0;
      let qr = 0;
      let card = 0;
      let other = 0;
      let units = 0;
      const txRefs = new Set<string>();
      const grouped = new Map<string, LogTxGroup>();

      rows.forEach((s, idx) => {
        const isVoidRow = Boolean(s.isVoid);
        const isReturnRow = Boolean(s.isReturn) || s.qty < 0 || s.sales < 0;
        const amt = isVoidRow ? 0 : round2(s.sales || 0);
        const qtyVal = isVoidRow ? 0 : s.qty || 0;

        if (!isVoidRow) {
          total = round2(total + amt);
          units = round2(units + qtyVal);
          const p = String(s.payment || '').toLowerCase();
          if (p.includes('cash')) cash = round2(cash + amt);
          else if (p.includes('qr') || p.includes('duitnow') || p.includes('ewallet'))
            qr = round2(qr + amt);
          else if (p.includes('card') || p.includes('visa') || p.includes('master'))
            card = round2(card + amt);
          else other = round2(other + amt);
        }

        const ref = s.importBatchId || `ROW-${idx}`;
        if (!isVoidRow && !isReturnRow && s.importBatchId?.startsWith('POS-')) {
          txRefs.add(s.importBatchId);
        }
        const cur = grouped.get(ref) || {
          ref,
          dateIso: s.dateIso || todayIso,
          counter: s.machine || counterName,
          payment: s.payment || 'Cash',
          total: 0,
          units: 0,
          isVoid: isVoidRow,
          isReturn: isReturnRow,
          items: [],
        };
        cur.total = round2(cur.total + amt);
        cur.units = round2(cur.units + qtyVal);
        if (!isVoidRow) cur.isVoid = false;
        if (isReturnRow) cur.isReturn = true;
        cur.items.push(s);
        grouped.set(ref, cur);
      });

      return {
        total,
        cash,
        qr,
        card,
        other,
        units,
        txCount: txRefs.size || Array.from(grouped.values()).filter((g) => !g.isVoid && !g.isReturn).length,
        transactions: Array.from(grouped.values()).reverse(),
      };
    },
    [counterName, todayIso],
  );

  const todayStats = useMemo(() => {
    const todayRows = (vendingData.sales || []).filter((s) => s.dateIso === todayIso);
    return summarizeSalesRows(todayRows);
  }, [vendingData.sales, todayIso, summarizeSalesRows]);

  const logStats = useMemo(() => {
    const baseRows = (vendingData.sales || []).filter((s) =>
      logDateFilter === 'ALL' ? true : s.dateIso === logDateFilter,
    );
    const summary = summarizeSalesRows(baseRows);
    const q = logSearch.trim().toLowerCase();
    const filtered = q
      ? summary.transactions.filter(
          (tx) =>
            tx.ref.toLowerCase().includes(q) ||
            tx.counter.toLowerCase().includes(q) ||
            tx.payment.toLowerCase().includes(q) ||
            tx.items.some(
              (it) =>
                it.productClean.toLowerCase().includes(q) ||
                String(it.barcode || '').toLowerCase().includes(q),
            ),
        )
      : summary.transactions;
    return { ...summary, transactions: filtered };
  }, [vendingData.sales, logDateFilter, logSearch, summarizeSalesRows]);

  const handleSyncTodayZRead = async () => {
    if (!canEdit) return;
    if (todayStats.txCount === 0 && todayStats.total === 0) {
      onNotify('No completed sales recorded today yet.', 'bad');
      return;
    }
    setZSyncBusy(true);
    try {
      const existing = dailySettlements.find(
        (d) => d.dateIso === todayIso && d.counter.toLowerCase() === counterName.toLowerCase(),
      );
      const entry: DailyZReadSettlement = {
        id: existing?.id || `z_${todayIso}_${counterName.replace(/[^a-zA-Z0-9]/g, '_')}`,
        dateIso: todayIso,
        counter: counterName,
        openingFloat: existing?.openingFloat ?? 0,
        posCashSales: Math.max(0, todayStats.cash),
        posQrSales: Math.max(0, todayStats.qr),
        posCardSales: Math.max(0, todayStats.card),
        posOtherSales: Math.max(0, todayStats.other),
        cashBankedIn: existing?.cashBankedIn ?? 0,
        txnCount: todayStats.txCount,
        notes: existing?.notes || `Synced from POS Counter (${todayStats.txCount} txns)`,
        recordedBy: existing?.recordedBy || 'POS Counter',
        updatedAt: new Date().toISOString(),
      };
      const merged = mergeDailySettlements(dailySettlements, [entry], true);
      await onSaveSettlements(
        merged,
        `Synced ${todayIso} POS Counter totals (${currency} ${fmtMoney(todayStats.total)}) to Daily Z-Read`,
      );
    } finally {
      setZSyncBusy(false);
    }
  };

  const normalizePaymentMethod = (raw: string): PaymentMethod => {
    const low = raw.toLowerCase();
    if (low.includes('qr') || low.includes('duitnow')) return 'DuitNow QR';
    if (low.includes('card')) return 'Card';
    return 'Cash';
  };

  const openReturnModal = (tx: LogTxGroup) => {
    if (!canEdit) {
      onNotify('Your role is view-only and cannot process returns/refunds.', 'bad');
      return;
    }
    const qtys = tx.items.map((it) => Math.max(0, it.qty || 0));
    setReturnModal({
      tx,
      qtys,
      refundMethod: normalizePaymentMethod(tx.payment),
      restockMode: 'restock',
      refundAmountInput: '',
      reason: 'Customer return / wrong item',
    });
  };

  const returnComputedDefaultAmount = useMemo(() => {
    if (!returnModal) return 0;
    return round2(
      returnModal.tx.items.reduce((sum, it, idx) => {
        const retQty = Math.max(0, Math.min(it.qty || 0, returnModal.qtys[idx] || 0));
        if (!retQty || !it.qty) return sum;
        const unitNet = it.qty > 0 ? (it.sales || 0) / it.qty : it.price || 0;
        return sum + retQty * unitNet;
      }, 0),
    );
  }, [returnModal]);

  const handleConfirmReturn = (andPrint: boolean) => {
    if (!canEdit || !returnModal) return;
    const { tx, qtys, refundMethod, restockMode, refundAmountInput, reason } = returnModal;
    const activeLines = tx.items
      .map((it, idx) => ({
        it,
        idx,
        retQty: round2(Math.max(0, Math.min(it.qty || 0, qtys[idx] || 0))),
      }))
      .filter((x) => x.retQty > 0);

    if (activeLines.length === 0) {
      onNotify('Set a return quantity above 0 on at least one item.', 'bad');
      return;
    }

    const defaultTotal = returnComputedDefaultAmount;
    const parsedOverride =
      refundAmountInput.trim() !== '' ? round2(Math.max(0, Number(refundAmountInput) || 0)) : defaultTotal;
    const scale = defaultTotal > 0 ? parsedOverride / defaultTotal : 1;

    const now = new Date();
    const dateIso = localDateIso(now);
    const timeLabel = now.toTimeString().slice(0, 8);
    const hour = now.getHours();
    const dow = now.getDay();
    const retRef = `RET-${tx.ref.replace(/^POS-/, '')}-${String(now.getHours()).padStart(2, '0')}${String(
      now.getMinutes(),
    ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

    let allocatedRefund = 0;
    const returnRows: VendingSaleRow[] = activeLines.map(({ it, retQty }, lineIdx) => {
      const unitNet = it.qty > 0 ? (it.sales || 0) / it.qty : it.price || 0;
      const baseLineAmt = round2(retQty * unitNet);
      const lineRefund =
        lineIdx === activeLines.length - 1
          ? round2(Math.max(0, parsedOverride - allocatedRefund))
          : round2(baseLineAmt * scale);
      allocatedRefund = round2(allocatedRefund + lineRefund);
      const unitCost = it.qty > 0 ? (it.machineCost || 0) / it.qty : 0;

      return {
        machine: counterName,
        productRaw: it.productRaw,
        productClean: it.productClean,
        barcode: it.barcode || '',
        skuCode: it.skuCode || '',
        posCategory: it.posCategory || '',
        dateIso,
        timeStr: timeLabel,
        hour,
        dow,
        qty: -retQty,
        price: it.price || unitNet,
        grossAmount: -lineRefund,
        discount: 0,
        sales: -lineRefund,
        machineCost: -round2(unitCost * retQty),
        payment: refundMethod,
        status: restockMode === 'damaged' ? 'Return (Damaged)' : 'Return',
        refunded: true,
        isVoid: false,
        isReturn: true,
        priceSource: it.priceSource || 'catalog',
        sourceType: 'pos_counter',
        importBatchId: retRef,
        rowHash: `${retRef}:${tx.ref}:${lineIdx}`,
      };
    });

    // If damaged/expired (not resalable), also log negative stock wastage adjustment so shelf stock does NOT rise
    const nextStockEdits: Record<string, VendingStockEdit> = {
      ...(vendingData.stockEdits || {}),
    };
    if (restockMode === 'damaged') {
      activeLines.forEach(({ it, retQty }) => {
        const matchedProd =
          (it.barcode
            ? products.find((p) => normCatalogBarcode(p.barcode) === normCatalogBarcode(it.barcode || ''))
            : undefined) ||
          products.find((p) => normCatalogText(p.name) === normCatalogText(it.productClean));
        if (!matchedProd) return;
        const skuKey = catalogSkuKey(matchedProd.id);
        const curEdit = nextStockEdits[skuKey] || {};
        const prevAdj = Number.isFinite(curEdit.adjustment as number) ? Number(curEdit.adjustment) : 0;
        const prevLogs = Array.isArray(curEdit.adjustmentLogs) ? curEdit.adjustmentLogs : [];
        nextStockEdits[skuKey] = {
          ...curEdit,
          catalogProductId: matchedProd.id,
          productName: matchedProd.name,
          sizeLabel: matchedProd.sizeLabel,
          adjustment: round2(prevAdj - retQty),
          adjustmentReason: 'Damaged',
          adjustNote: `${retRef}: ${reason.trim() || 'Damaged customer return'}`,
          adjustmentLogs: [
            {
              id: `${retRef}_${matchedProd.id}`,
              ts: now.toISOString(),
              delta: -retQty,
              reason: 'Damaged' as const,
              note: `Damaged return from ${tx.ref}${reason.trim() ? ` (${reason.trim()})` : ''}`,
            },
            ...prevLogs,
          ].slice(0, 50),
        };
      });
    }

    setVendingData((prev) => ({
      ...prev,
      sales: [...(prev.sales || []), ...returnRows],
      stockEdits: nextStockEdits,
    }));

    const slip: CompletedReceipt = {
      receiptRef: retRef,
      dateIso,
      timeLabel,
      counter: counterName,
      payment: refundMethod,
      isReturnSlip: true,
      reasonNote: `${reason.trim() || 'Return'} · Ref ${tx.ref} (${restockMode === 'damaged' ? 'Damaged / Write-off' : 'Restocked'})`,
      lines: activeLines.map(({ it, retQty }, i) => {
        const amt = Math.abs(returnRows[i].sales);
        return {
          name: it.productClean,
          sizeLabel: '',
          barcode: it.barcode || it.skuCode || '',
          qty: retQty,
          unitPrice: round2(amt / retQty),
          lineTotal: amt,
        };
      }),
      subtotal: parsedOverride,
      discount: 0,
      total: parsedOverride,
      cashTendered: null,
      changeDue: null,
    };

    if (refundMethod === 'Cash' && autoKickDrawer && (serialConnected || authorizedPortsCount > 0)) {
      kickCashDrawerSerial(baudRate).catch(() => {});
    }
    if (andPrint) {
      triggerThermalPrint(slip);
    }

    onLogData(
      'POS return & refund',
      `${retRef} (orig ${tx.ref}) · ${refundMethod} -${currency} ${fmtMoney(parsedOverride)} · ${restockMode === 'damaged' ? 'Damaged write-off' : 'Restocked to shelf'}`,
      'WARNING',
    );
    onNotify(
      `Refund recorded: -${currency} ${fmtMoney(parsedOverride)} (${restockMode === 'damaged' ? 'written off as Damaged' : 'restocked to Shelf Stock'}).`,
      'ok',
    );
    setReturnModal(null);
  };

  const openEditModal = (tx: LogTxGroup) => {
    if (!canDelete) {
      onNotify(
        'Only Managers/Admins with edit-override permission can amend a completed receipt. Cashiers can use Return / Refund instead.',
        'bad',
      );
      return;
    }
    const lines: EditLineDraft[] = tx.items.map((it) => {
      const matchedProd =
        (it.barcode
          ? products.find((p) => normCatalogBarcode(p.barcode) === normCatalogBarcode(it.barcode || ''))
          : undefined) ||
        products.find((p) => normCatalogText(p.name) === normCatalogText(it.productClean));
      const qtyNum = Math.abs(it.qty || 1);
      const lineAmt = round2(Math.abs(it.sales || 0));
      const unitP = it.price != null ? it.price : qtyNum > 0 ? round2(lineAmt / qtyNum) : 0;
      const unitCost = matchedProd?.costPrice ?? (qtyNum > 0 ? round2(Math.abs(it.machineCost || 0) / qtyNum) : 0);
      return {
        productId: matchedProd?.id ?? null,
        productName: it.productClean,
        barcode: it.barcode || '',
        skuCode: it.skuCode || '',
        posCategory: it.posCategory || matchedProd?.subCategory || matchedProd?.categoryGroup || '',
        qty: String(qtyNum),
        unitPrice: String(unitP),
        lineSales: String(lineAmt),
        unitCost,
      };
    });
    setEditModal({
      tx,
      payment: normalizePaymentMethod(tx.payment),
      lines,
    });
  };

  const handleSaveEditedReceipt = () => {
    if (!canDelete || !editModal) return;
    const { tx, payment, lines } = editModal;
    const cleanLines = lines.filter((l) => l.productName.trim() && (Number(l.qty) || 0) > 0);
    if (cleanLines.length === 0) {
      onNotify('Keep at least one valid product line with quantity above 0 (or Void the receipt).', 'bad');
      return;
    }

    const templateRow = tx.items[0];
    const nextMappings = { ...(vendingData.mappings || {}) };

    const rebuiltRows: VendingSaleRow[] = cleanLines.map((l, idx) => {
      const qtyNum = round2(Math.max(0.01, Number(l.qty) || 1));
      const unitP = round2(Math.max(0, Number(l.unitPrice) || 0));
      const salesNum = round2(Math.max(0, Number(l.lineSales) || round2(qtyNum * unitP)));
      const grossNum = round2(Math.max(salesNum, qtyNum * unitP));
      const discNum = round2(Math.max(0, grossNum - salesNum));
      if (l.productId != null) {
        const k = normCatalogText(l.productName);
        if (k) nextMappings[k] = `__cat__:${l.productId}`;
      }
      return {
        machine: tx.counter || templateRow?.machine || counterName,
        productRaw: l.productName,
        productClean: l.productName,
        barcode: l.barcode,
        skuCode: l.skuCode,
        posCategory: l.posCategory,
        dateIso: tx.dateIso,
        timeStr: templateRow?.timeStr,
        hour: templateRow?.hour ?? new Date().getHours(),
        dow: templateRow?.dow ?? new Date().getDay(),
        qty: tx.isReturn ? -qtyNum : qtyNum,
        price: unitP,
        grossAmount: tx.isReturn ? -grossNum : grossNum,
        discount: discNum,
        sales: tx.isReturn ? -salesNum : salesNum,
        machineCost: round2((l.unitCost || 0) * qtyNum) * (tx.isReturn ? -1 : 1),
        payment,
        status: tx.isReturn ? 'Return (Edited)' : 'Completed (Amended)',
        refunded: tx.isReturn,
        isVoid: false,
        isReturn: tx.isReturn,
        priceSource: 'manual',
        sourceType: templateRow?.sourceType || 'pos_counter',
        importBatchId: tx.ref,
        rowHash: `${tx.ref}:${l.productId ?? 'custom'}:${idx}`,
      };
    });

    const newTotal = round2(rebuiltRows.reduce((s, r) => s + (r.sales || 0), 0));

    setVendingData((prev) => {
      const firstIdx = (prev.sales || []).findIndex((s) => s.importBatchId === tx.ref);
      const remaining = (prev.sales || []).filter((s) => s.importBatchId !== tx.ref);
      const insertAt = firstIdx >= 0 && firstIdx <= remaining.length ? firstIdx : remaining.length;
      const merged = [
        ...remaining.slice(0, insertAt),
        ...rebuiltRows,
        ...remaining.slice(insertAt),
      ];
      return { ...prev, sales: merged, mappings: nextMappings };
    });

    onLogData(
      'Amended POS receipt',
      `Updated ${tx.ref}: ${payment} · New total ${currency} ${fmtMoney(newTotal)} (${rebuiltRows.length} line(s))`,
      'WARNING',
    );
    onNotify(`Updated receipt ${tx.ref} (${currency} ${fmtMoney(newTotal)}).`, 'ok');
    setEditModal(null);
  };

  const handleConfirmVoidAction = (mode: 'mark_void' | 'delete_rows') => {
    if (!canDelete || !voidTarget) return;
    const { ref, total } = voidTarget;
    if (mode === 'mark_void') {
      setVendingData((prev) => ({
        ...prev,
        sales: (prev.sales || []).map((s) =>
          s.importBatchId === ref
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
      onLogData('Voided POS receipt', `Marked ${ref} (${currency} ${fmtMoney(total)}) as Void`, 'WARNING');
      onNotify(`Marked ${ref} as Void (stock restored, sales set to ${currency} 0.00).`, 'ok');
    } else {
      setVendingData((prev) => ({
        ...prev,
        sales: (prev.sales || []).filter((s) => s.importBatchId !== ref),
      }));
      onLogData('Deleted POS receipt', `Permanently removed ${ref} (${currency} ${fmtMoney(total)})`, 'WARNING');
      onNotify(`Removed receipt ${ref} from sales history.`, 'ok');
    }
    setVoidTarget(null);
  };

  const handleSaveQuickStockAdjustment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !stockAdjustModal) return;
    const prod = products.find((p) => p.id === stockAdjustModal.productId);
    if (!prod) {
      onNotify('Select a product to adjust.', 'bad');
      return;
    }
    const rawNum = Number(stockAdjustModal.value);
    if (!Number.isFinite(rawNum)) {
      onNotify('Enter a valid number.', 'bad');
      return;
    }
    const skuKey = catalogSkuKey(prod.id);
    const curRemaining = stockByProductId.get(prod.id)?.remaining ?? 0;
    const delta =
      stockAdjustModal.mode === 'count'
        ? round2(rawNum - curRemaining)
        : round2(rawNum);

    if (delta === 0) {
      onNotify('Stock count already matches current Shelf Stock (no change needed).', 'ok');
      setStockAdjustModal(null);
      return;
    }

    const now = new Date();
    setVendingData((prev) => {
      const nextEdits: Record<string, VendingStockEdit> = { ...(prev.stockEdits || {}) };
      const curEdit = nextEdits[skuKey] || {};
      const prevAdj = Number.isFinite(curEdit.adjustment as number) ? Number(curEdit.adjustment) : 0;
      const prevLogs = Array.isArray(curEdit.adjustmentLogs) ? curEdit.adjustmentLogs : [];
      const nextAdj = round2(prevAdj + delta);

      nextEdits[skuKey] = {
        ...curEdit,
        catalogProductId: prod.id,
        productName: prod.name,
        sizeLabel: prod.sizeLabel,
        adjustment: nextAdj,
        adjustmentReason: stockAdjustModal.reason,
        adjustNote: stockAdjustModal.note.trim() || `Adjusted from POS Counter (${stockAdjustModal.reason})`,
        ...(stockAdjustModal.mode === 'count' ? { counted: round2(Math.max(0, rawNum)) } : {}),
        adjustmentLogs: [
          {
            id: `pos_adj_${now.getTime()}_${prod.id}`,
            ts: now.toISOString(),
            delta,
            reason: stockAdjustModal.reason,
            note: stockAdjustModal.note.trim() || 'POS Counter adjustment',
          },
          ...prevLogs,
        ].slice(0, 50),
      };
      return { ...prev, stockEdits: nextEdits };
    });

    onLogData(
      'POS stock adjustment',
      `${prod.name}: ${delta > 0 ? `+${delta}` : delta} (${stockAdjustModal.reason})`,
      delta < 0 ? 'WARNING' : 'SUCCESS',
    );
    onNotify(
      `Adjusted stock for "${prod.name}" by ${delta > 0 ? `+${delta}` : delta} units (${stockAdjustModal.reason}).`,
      'ok',
    );
    setStockAdjustModal(null);
  };

  const buildCompletedSlipFromTx = (tx: LogTxGroup): CompletedReceipt => {
    const subtotal = round2(
      tx.items.reduce((s, it) => s + Math.abs(it.grossAmount ?? it.sales ?? 0), 0),
    );
    const total = round2(Math.abs(tx.total));
    const discount = round2(Math.max(0, subtotal - total));
    return {
      receiptRef: tx.ref,
      dateIso: tx.dateIso,
      timeLabel: '',
      counter: tx.counter,
      payment: normalizePaymentMethod(tx.payment),
      isReturnSlip: tx.isReturn,
      lines: tx.items.map((it) => ({
        name: it.productClean,
        sizeLabel: '',
        barcode: it.barcode || it.skuCode || '',
        qty: Math.abs(it.qty || 0),
        unitPrice: Math.abs(it.price || 0),
        lineTotal: round2(Math.abs(it.sales || 0)),
      })),
      subtotal: subtotal || total,
      discount,
      total,
      cashTendered: null,
      changeDue: null,
    };
  };

  const handleQuickCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unknownBarcode || !quickAddName.trim()) return;
    const priceNum = Number(quickAddPrice);
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      onNotify('Enter a valid selling price.', 'bad');
      return;
    }
    setQuickAddSaving(true);
    try {
      const created = await onCreateCatalogProduct({
        name: quickAddName.trim(),
        barcode: unknownBarcode,
        sellingPrice: round2(priceNum),
        categoryGroup: 'Other',
        subCategory: 'Uncategorized',
        uom: 'pcs',
        active: true,
      });
      addProductToCart(created);
      setUnknownBarcode(null);
      setQuickAddName('');
      setQuickAddPrice('');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to create catalog product.', 'bad');
    } finally {
      setQuickAddSaving(false);
    }
  };

  const handleConnectSerial = async () => {
    setDrawerBusy(true);
    try {
      const res = await connectCashDrawerSerial(draftBaud);
      setSerialConnected(res.connected);
      setSerialDeviceLabel(res.label);
      onNotify(`Connected ${res.label}. Click "Test Open Cash Slot" to verify.`, 'ok');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to connect USB Serial port.', 'bad');
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleTestKickDrawer = async () => {
    setDrawerBusy(true);
    try {
      await kickCashDrawerSerial(draftBaud);
      setSerialConnected(true);
      onNotify('Cash slot kick signal sent!', 'ok');
    } catch (err: unknown) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Could not pulse USB Serial drawer. Check connection or use Print Receipt mode.',
        'bad',
      );
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleSaveTerminalSettings = () => {
    onUpdateConfig(
      {
        ...config,
        posCounterName: draftCounterName.trim() || 'Counter 1',
        posReceiptFooter: draftReceiptFooter.trim(),
        posAutoKickDrawer: draftAutoKick,
        posBaudRate: draftBaud,
      },
      'Updated POS Counter & Cash Drawer settings',
    );
    onNotify('POS counter & cash drawer settings saved.', 'ok');
  };

  const handleUploadDuitNowQr = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const rawUrl = await readAsDataURL(f);
      const compressed = await compressQrDataUrl(rawUrl);
      onUpdateConfig(
        { ...config, posDuitNowQr: compressed },
        'Updated Store DuitNow QR image for POS Checkout',
      );
      onNotify('Store DuitNow QR image saved.', 'ok');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Could not read QR image.', 'bad');
    }
  };

  return (
    <section className="max-w-[1400px] mx-auto px-4 py-5 pb-16 space-y-4">
      {/* Top Counter Toolbar */}
      <div className="oh-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-lg font-bold tracking-tight flex items-center gap-2">
              <ShoppingCart className="w-5 h-5 text-[var(--accent)]" />
              <span>POS Counter</span>
            </h1>
            <span className="text-xs text-[var(--muted)]">
              {counterName} · {todayIso}
            </span>
          </div>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            Scan barcodes or QR codes, process Cash / DuitNow QR / Card, deduct shelf stock live, and sync Z-Read totals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenPosSalesTab && (
            <button
              type="button"
              onClick={onOpenPosSalesTab}
              className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>POS Sales Ledger</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowTodayLog((v) => !v)}
            className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ReceiptIcon className="w-3.5 h-3.5" />
            <span>
              Shift Log &amp; Returns ({todayStats.txCount} · {currency} {fmtMoney(todayStats.total)})
            </span>
          </button>

          {canEdit && activeProducts.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setStockAdjustModal({
                  productId: activeProducts[0].id,
                  mode: 'count',
                  value: String(stockByProductId.get(activeProducts[0].id)?.remaining ?? 0),
                  reason: 'Stock Take Variance',
                  note: '',
                })
              }
              className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Adjust Stock</span>
            </button>
          )}

          <button
            type="button"
            disabled={drawerBusy}
            onClick={() => {
              if (serialConnected || authorizedPortsCount > 0) {
                void handleTestKickDrawer();
              } else {
                setHardwareModalOpen(true);
              }
            }}
            className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>
              {serialConnected ? 'Pop Cash Slot' : 'Cash Slot Hardware'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setHardwareModalOpen(true)}
            className="px-3 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
            title="Cash Drawer, DuitNow QR & Thermal Receipt Setup"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>POS Setup</span>
          </button>
        </div>
      </div>

      {/* Main Split Grid: Left (Scanner + Catalog) | Right (Cart + Checkout) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT: Barcode/QR Scanner & Product Picker */}
        <div className="lg:col-span-7 xl:col-span-8 space-y-4">
          {/* Scan Input + Camera Toggle */}
          <div className="oh-panel rounded-xl p-4 space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleScanCode(scanCode);
              }}
              className="flex flex-wrap sm:flex-nowrap gap-2"
            >
              <div className="relative flex-1 min-w-[220px]">
                <ScanBarcode className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={scanInputRef}
                  type="text"
                  autoFocus
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  placeholder="Scan barcode / QR with USB scanner or type SKU + Enter…"
                  className="w-full pl-9 pr-3 py-2.5 rounded-lg oh-field text-sm font-mono-num"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2.5 rounded-lg oh-btn-primary text-sm cursor-pointer shrink-0"
              >
                Add Scan
              </button>
              <button
                type="button"
                onClick={() => setCameraOpen((v) => !v)}
                className={`px-3.5 py-2.5 rounded-lg text-sm inline-flex items-center gap-2 cursor-pointer shrink-0 ${
                  cameraOpen ? 'oh-btn-danger' : 'oh-btn-alt'
                }`}
              >
                {cameraOpen ? (
                  <>
                    <CameraOff className="w-4 h-4" />
                    <span>Close Camera</span>
                  </>
                ) : (
                  <>
                    <Camera className="w-4 h-4" />
                    <span>Scan Camera</span>
                  </>
                )}
              </button>
            </form>

            {lastScannedMsg && (
              <div className="text-xs text-[var(--ok)] font-medium flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" />
                <span>{lastScannedMsg}</span>
              </div>
            )}

            {/* Camera Barcode/QR Scanner View */}
            {cameraOpen && (
              <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--ink)]">
                    Live Barcode &amp; QR Camera Reader (Offline)
                  </span>
                  {cameras.length > 1 && (
                    <select
                      value={selectedCameraId}
                      onChange={(e) => setSelectedCameraId(e.target.value)}
                      className="px-2 py-1 rounded oh-field text-xs"
                    >
                      <option value="">Default Rear / Main Camera</option>
                      {cameras.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {cameraError ? (
                  <p className="text-xs text-[var(--bad)]">{cameraError}</p>
                ) : (
                  <div
                    id={scannerRegionId}
                    className="w-full max-w-[420px] mx-auto overflow-hidden rounded-lg bg-black/90"
                  />
                )}
                <p className="text-[11px] text-[var(--muted)] text-center">
                  Point any retail product barcode (EAN-13, UPC, Code-128) or QR code inside the frame.
                </p>
              </div>
            )}

            {/* Unknown Barcode Quick-Add Banner */}
            {unknownBarcode && (
              <div className="rounded-xl border border-[var(--warn)] bg-[var(--warnbg)] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--warn)]">
                    Code &ldquo;{unknownBarcode}&rdquo; was not found in the Master Product Catalog.
                  </span>
                  <button
                    type="button"
                    onClick={() => setUnknownBarcode(null)}
                    className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {canManageProducts ? (
                  <form onSubmit={handleQuickCreateProduct} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={quickAddName}
                      onChange={(e) => setQuickAddName(e.target.value)}
                      placeholder="New product name…"
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded oh-field text-xs"
                      required
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={quickAddPrice}
                      onChange={(e) => setQuickAddPrice(e.target.value)}
                      placeholder={`Selling Price (${currency})`}
                      className="w-32 px-2.5 py-1.5 rounded oh-field text-xs font-mono-num"
                      required
                    />
                    <button
                      type="submit"
                      disabled={quickAddSaving}
                      className="px-3 py-1.5 rounded oh-btn-primary text-xs cursor-pointer"
                    >
                      {quickAddSaving ? 'Saving…' : 'Quick Add & Ring Up'}
                    </button>
                  </form>
                ) : (
                  <p className="text-[var(--muted)]">
                    Ask a Manager or Admin to add this barcode in the Products tab, or pick the item manually below.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Search & Category Product Grid */}
          <div className="oh-panel rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search product name, brand, barcode, or SKU…"
                  className="w-full pl-9 pr-3 py-2 rounded-lg oh-field text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(['ALL', ...RETAIL_DEPARTMENTS] as const).map(
                  (c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setCatFilter(c)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                        catFilter === c
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-[var(--accent)] font-semibold'
                          : 'bg-[var(--field)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {c === 'ALL' ? 'All Items' : c}
                    </button>
                  ),
                )}
              </div>
            </div>

            {filteredProducts.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--muted)] space-y-2">
                <Package className="w-7 h-7 mx-auto opacity-50" />
                <p>No matching products in your Master Product Catalog.</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 max-h-[520px] overflow-y-auto pr-1">
                {filteredProducts.map((p) => {
                  const stockInfo = stockByProductId.get(p.id);
                  const remaining = stockInfo?.remaining;
                  const outOfStock = remaining !== undefined && remaining <= 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToCart(p)}
                      className="text-left rounded-xl border border-[var(--line)] bg-[var(--field)] hover:border-[var(--accent)] p-3 transition-colors cursor-pointer flex flex-col justify-between gap-2 min-h-[104px]"
                    >
                      <div>
                        <div className="font-medium text-xs text-[var(--ink)] line-clamp-2 leading-snug">
                          {p.name}
                        </div>
                        <div className="text-[11px] text-[var(--muted)] mt-0.5 truncate">
                          {p.sizeLabel !== 'Standard' ? p.sizeLabel : p.subCategory}
                          {p.barcode ? ` · ${p.barcode}` : ''}
                        </div>
                      </div>
                      <div className="flex items-end justify-between gap-1 pt-1 border-t border-[var(--line)]/70">
                        <span className="font-mono-num font-bold text-xs text-[var(--accent)]">
                          {p.sellingPrice != null
                            ? `${currency} ${fmtMoney(p.sellingPrice)}`
                            : 'Set Price'}
                        </span>
                        <span
                          className={`text-[10px] font-mono-num ${
                            outOfStock
                              ? 'text-[var(--bad)] font-semibold'
                              : 'text-[var(--muted)]'
                          }`}
                        >
                          {remaining !== undefined ? `Stock: ${remaining}` : 'New'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Current Basket & Checkout */}
        <div className="lg:col-span-5 xl:col-span-4 space-y-4">
          <div className="oh-panel rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
              <h2 className="font-display text-base font-semibold">
                Current Basket ({cart.reduce((s, l) => s + l.qty, 0)} items)
              </h2>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-xs text-[var(--bad)] hover:underline cursor-pointer"
                >
                  Clear Basket
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--muted)] space-y-2">
                <ScanBarcode className="w-7 h-7 mx-auto opacity-50" />
                <p>Scan a barcode/QR or tap an item on the left to ring up a sale.</p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
                {cart.map((line) => (
                  <div
                    key={line.key}
                    className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-2.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--ink)] truncate">
                          {line.product.name}
                        </div>
                        <div className="text-[11px] text-[var(--muted)]">
                          {line.product.sizeLabel !== 'Standard' ? `${line.product.sizeLabel} · ` : ''}
                          {line.product.barcode || line.product.skuCode || `#${line.product.id}`}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) => prev.filter((c) => c.key !== line.key))
                        }
                        className="text-[var(--muted)] hover:text-[var(--bad)] p-1 cursor-pointer"
                        title="Remove item"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev
                                .map((c) =>
                                  c.key === line.key ? { ...c, qty: c.qty - 1 } : c,
                                )
                                .filter((c) => c.qty > 0),
                            )
                          }
                          className="w-8 h-8 rounded-lg border border-[var(--line)] bg-[var(--panel)] flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          aria-label={`Quantity for ${line.product.name}`}
                          value={line.qty}
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw === '') return;
                            const nextQty = Number(raw);
                            if (!Number.isFinite(nextQty)) return;
                            if (nextQty <= 0) {
                              setCart((prev) => prev.filter((c) => c.key !== line.key));
                            } else {
                              setCart((prev) =>
                                prev.map((c) =>
                                  c.key === line.key ? { ...c, qty: round2(nextQty) } : c,
                                ),
                              );
                            }
                          }}
                          className="w-12 px-1 py-1 rounded oh-field text-center font-mono-num text-xs font-semibold"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.key === line.key ? { ...c, qty: round2(c.qty + 1) } : c,
                              ),
                            )
                          }
                          className="w-8 h-8 rounded-lg border border-[var(--line)] bg-[var(--panel)] flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-[var(--muted)]">@</span>
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={line.unitPrice}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setCart((prev) =>
                              prev.map((c) =>
                                c.key === line.key ? { ...c, unitPrice: val } : c,
                              ),
                            );
                          }}
                          className="w-20 px-2 py-1 rounded oh-field text-xs text-right font-mono-num"
                        />
                      </div>

                      <div className="font-mono-num font-bold text-xs text-right min-w-[68px]">
                        {currency} {fmtMoney(line.qty * line.unitPrice)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Totals & Discount */}
            <div className="pt-3 border-t border-[var(--line)] space-y-2 text-xs">
              <div className="flex items-center justify-between text-[var(--muted)]">
                <span>Subtotal</span>
                <span className="font-mono-num">
                  {currency} {fmtMoney(cartSubtotal)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[var(--muted)]">
                <span>Bill Discount ({currency})</span>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  placeholder="0.00"
                  className="w-24 px-2 py-1 rounded oh-field text-xs text-right font-mono-num"
                />
              </div>
              <div className="flex items-center justify-between text-base font-bold pt-1">
                <span>Total Due</span>
                <span className="font-mono-num text-[var(--accent)]">
                  {currency} {fmtMoney(cartTotal)}
                </span>
              </div>
            </div>

            {/* Payment Method */}
            <div className="space-y-2.5 pt-2 border-t border-[var(--line)]">
              <div className="text-xs font-semibold">Payment Method</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(['Cash', 'DuitNow QR', 'Card'] as PaymentMethod[]).map((method) => (
                  <button
                    key={method}
                    type="button"
                    onClick={() => setPaymentMethod(method)}
                    className={`py-2.5 px-2 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      paymentMethod === method
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-[var(--accent)] font-semibold'
                        : 'bg-[var(--field)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {method === 'Cash' && <DollarSign className="w-3.5 h-3.5" />}
                    {method === 'DuitNow QR' && <QrCode className="w-3.5 h-3.5" />}
                    {method === 'Card' && <CreditCard className="w-3.5 h-3.5" />}
                    <span>{method}</span>
                  </button>
                ))}
              </div>

              {paymentMethod === 'Cash' && (
                <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">Cash Received ({currency})</span>
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      value={cashTenderInput}
                      onChange={(e) => setCashTenderInput(e.target.value)}
                      placeholder={fmtMoney(cartTotal)}
                      className="w-28 px-2.5 py-1.5 rounded oh-field text-xs text-right font-mono-num font-semibold"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCashTenderInput(fmtMoney(cartTotal))}
                      className="px-2 py-1 rounded oh-btn-alt text-[11px] cursor-pointer"
                    >
                      Exact
                    </button>
                    {[5, 10, 20, 50, 100].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setCashTenderInput(String(amt))}
                        className="px-2 py-1 rounded oh-btn-alt text-[11px] font-mono-num cursor-pointer"
                      >
                        {currency} {amt}
                      </button>
                    ))}
                  </div>
                  {cashChange !== null && (
                    <div className="flex items-center justify-between pt-1 border-t border-[var(--line)] font-semibold">
                      <span>Change Due</span>
                      <span
                        className={`font-mono-num text-sm ${
                          cashChange < 0 ? 'text-[var(--bad)]' : 'text-[var(--ok)]'
                        }`}
                      >
                        {currency} {fmtMoney(cashChange)}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {paymentMethod === 'DuitNow QR' && (
                <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3 text-center space-y-2 text-xs">
                  {config.posDuitNowQr ? (
                    <>
                      <img
                        src={config.posDuitNowQr}
                        alt="Store DuitNow QR"
                        className="w-40 h-40 object-contain mx-auto rounded-lg bg-white p-1 border border-[var(--line)]"
                      />
                      <div className="font-semibold text-[var(--ink)]">
                        Scan to Pay {currency} {fmtMoney(cartTotal)}
                      </div>
                    </>
                  ) : (
                    <div className="space-y-1.5 py-2 text-[var(--muted)]">
                      <QrCode className="w-7 h-7 mx-auto opacity-60" />
                      <p>No Store DuitNow QR uploaded yet.</p>
                      <button
                        type="button"
                        onClick={() => setHardwareModalOpen(true)}
                        className="text-[var(--accent)] underline cursor-pointer"
                      >
                        Upload Store DuitNow QR in POS Setup
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Complete Sale CTAs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={cart.length === 0 || checkoutBusy || !canEdit}
                onClick={() => void handleCompleteSale(false)}
                className="py-3 px-4 rounded-xl oh-btn-primary text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-4 h-4" />
                <span>Complete Sale</span>
              </button>
              <button
                type="button"
                disabled={cart.length === 0 || checkoutBusy || !canEdit}
                onClick={() => void handleCompleteSale(true)}
                className="py-3 px-4 rounded-xl oh-btn-alt text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Printer className="w-4 h-4" />
                <span>Pay &amp; Print Slip</span>
              </button>
            </div>

            {lastReceipt && (
              <div className="rounded-xl border border-[var(--ok)] bg-[var(--okbg)] p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[var(--ok)]">
                    Last Sale Saved · {lastReceipt.receiptRef}
                  </strong>
                  <button
                    type="button"
                    onClick={() => triggerThermalPrint(lastReceipt)}
                    className="px-2.5 py-1 rounded oh-btn-alt text-[11px] inline-flex items-center gap-1 cursor-pointer bg-[var(--panel)]"
                  >
                    <Printer className="w-3 h-3" />
                    <span>Reprint</span>
                  </button>
                </div>
                <div className="text-[var(--ink)] font-mono-num">
                  {lastReceipt.payment} · Total {currency} {fmtMoney(lastReceipt.total)}
                  {lastReceipt.changeDue != null && lastReceipt.changeDue > 0
                    ? ` · Change ${currency} ${fmtMoney(lastReceipt.changeDue)}`
                    : ''}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sales Log, Returns, Refunds & Receipt Corrections Drawer */}
      {showTodayLog && (
        <div className="oh-panel rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold">
                Counter Sales Log, Returns &amp; Adjustments ({logDateFilter === 'ALL' ? 'All Dates' : logDateFilter})
              </h3>
              <p className="text-xs text-[var(--muted)] mt-0.5 font-mono-num">
                Net: {currency} {fmtMoney(logStats.total)} · Cash: {currency} {fmtMoney(logStats.cash)} · DuitNow QR: {currency} {fmtMoney(logStats.qr)} · Card: {currency} {fmtMoney(logStats.card)} · Net Units: {logStats.units}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={logDateFilter === 'ALL' ? '' : logDateFilter}
                onChange={(e) => setLogDateFilter(e.target.value || 'ALL')}
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                title="Filter by date"
              />
              <button
                type="button"
                onClick={() => setLogDateFilter(logDateFilter === 'ALL' ? todayIso : 'ALL')}
                className="px-2.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                {logDateFilter === 'ALL' ? 'Today Only' : 'All Dates'}
              </button>
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search receipt # or item…"
                className="px-2.5 py-1.5 rounded-lg oh-field text-xs w-44"
              />
              <button
                type="button"
                disabled={zSyncBusy || !canEdit || (todayStats.txCount === 0 && todayStats.total === 0)}
                onClick={() => void handleSyncTodayZRead()}
                className="px-3.5 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
              >
                {zSyncBusy ? 'Syncing…' : 'Sync Today Z-Read'}
              </button>
            </div>
          </div>

          {logStats.transactions.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">No matching transactions recorded for this view.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--line)] text-left text-[var(--muted)]">
                    <th className="py-2 pr-3">Receipt / Batch</th>
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Payment</th>
                    <th className="py-2 pr-3">Items</th>
                    <th className="py-2 pr-3 text-right">Net Total</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {logStats.transactions.slice(0, 80).map((tx) => (
                    <tr key={tx.ref} className={tx.isVoid ? 'opacity-55' : ''}>
                      <td className="py-2 pr-3 font-mono-num">
                        <div>{tx.ref}</div>
                        {tx.isVoid && (
                          <span className="text-[10px] font-semibold text-[var(--bad)]">VOIDED</span>
                        )}
                        {tx.isReturn && (
                          <span className="text-[10px] font-semibold text-[var(--warn)]">
                            {tx.items[0]?.status || 'RETURN / REFUND'}
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 font-mono-num text-[var(--muted)]">{tx.dateIso}</td>
                      <td className="py-2 pr-3">{tx.payment}</td>
                      <td className="py-2 pr-3 text-[var(--muted)]">
                        {tx.items
                          .map((it) => `${it.qty}x ${it.productClean}`)
                          .join(', ')}
                      </td>
                      <td
                        className={`py-2 pr-3 text-right font-mono-num font-semibold ${
                          tx.total < 0 ? 'text-[var(--warn)]' : ''
                        }`}
                      >
                        {currency} {fmtMoney(tx.total)}
                      </td>
                      <td className="py-2 text-right whitespace-nowrap space-x-2">
                        {!tx.isVoid && (
                          <button
                            type="button"
                            onClick={() => triggerThermalPrint(buildCompletedSlipFromTx(tx))}
                            className="text-[var(--muted)] hover:text-[var(--ink)] hover:underline cursor-pointer"
                            title="Reprint thermal slip"
                          >
                            Print
                          </button>
                        )}
                        {canEdit && !tx.isVoid && !tx.isReturn && (
                          <button
                            type="button"
                            onClick={() => openReturnModal(tx)}
                            className="text-[var(--warn)] hover:underline cursor-pointer font-medium"
                          >
                            Return / Refund
                          </button>
                        )}
                        {canDelete && !tx.isVoid && (
                          <button
                            type="button"
                            onClick={() => openEditModal(tx)}
                            className="text-[var(--accent)] hover:underline cursor-pointer font-medium"
                          >
                            Edit
                          </button>
                        )}
                        {canDelete && !tx.isVoid && (
                          <button
                            type="button"
                            onClick={() => setVoidTarget(tx)}
                            className="text-[var(--bad)] hover:underline cursor-pointer font-medium"
                          >
                            Void
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Hardware & POS Terminal Setup Modal (Explains how to connect the Cash Slot!) */}
      {hardwareModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setHardwareModalOpen(false)}
        >
          <div
            className="oh-panel rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] pb-3">
              <div>
                <h2 className="font-display text-base font-bold flex items-center gap-2">
                  <Usb className="w-4 h-4 text-[var(--accent)]" />
                  <span>Cash Drawer Hardware, Thermal Printer &amp; DuitNow QR Setup</span>
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  How to connect your physical cash drawer slot and checkout hardware to this browser POS.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHardwareModalOpen(false)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 3 Ways to Connect the Cash Slot */}
            <div className="space-y-3 text-xs leading-relaxed">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
                <div className="font-semibold text-sm text-[var(--ink)]">
                  Option A (Most Common): Cash Drawer Connected to Receipt Printer (RJ11)
                </div>
                <ol className="list-decimal pl-4 space-y-1 text-[var(--muted)]">
                  <li>
                    Plug the cash drawer&apos;s phone-style cable (<strong>RJ11 / RJ12</strong>) into the port labeled{' '}
                    <code className="font-mono-num">DK</code> / <code className="font-mono-num">Cash Drawer</code> on the back of your <strong>58mm or 80mm USB Thermal Receipt Printer</strong> (never into a LAN/network port).
                  </li>
                  <li>
                    In Windows <strong>Printers &amp; Scanners → Thermal Printer Preferences → Device Settings → Cash Drawer</strong>, enable{' '}
                    <strong>Open Cash Drawer Before/After Printing</strong>.
                  </li>
                  <li>
                    When ringing up a Cash sale, click <strong>Pay &amp; Print Slip</strong>—the printer prints the 80mm receipt and pops the cash drawer automatically with zero extra driver setup.
                  </li>
                </ol>
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2.5">
                <div className="font-semibold text-sm text-[var(--ink)]">
                  Option B: Direct USB Cash Drawer Trigger or Serial Thermal Printer (No-Paper Kick)
                </div>
                <p className="text-[var(--muted)]">
                  If your cash drawer uses a <strong>USB-to-RJ11 Trigger Box</strong> (or Serial COM thermal printer), plug it into USB and pair it once in Chrome/Edge below. Once paired, Cash checkouts and <strong>Pop Cash Slot</strong> open the drawer immediately without printing paper.
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <select
                    value={draftBaud}
                    onChange={(e) => setDraftBaud(Number(e.target.value))}
                    className="px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                    title="Serial Baud Rate"
                  >
                    <option value={9600}>9600 baud (Standard)</option>
                    <option value={19200}>19200 baud</option>
                    <option value={38400}>38400 baud</option>
                    <option value={115200}>115200 baud</option>
                  </select>

                  <button
                    type="button"
                    disabled={drawerBusy || !isWebSerialSupported()}
                    onClick={() => void handleConnectSerial()}
                    className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer disabled:opacity-50"
                  >
                    {serialConnected ? 'Switch USB Serial Port' : 'Connect USB Serial Drawer'}
                  </button>

                  <button
                    type="button"
                    disabled={drawerBusy || (!serialConnected && authorizedPortsCount === 0)}
                    onClick={() => void handleTestKickDrawer()}
                    className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
                  >
                    Test Open Cash Slot
                  </button>

                  {serialConnected && (
                    <button
                      type="button"
                      onClick={() => {
                        void disconnectCashDrawerSerial().then(() => {
                          setSerialConnected(false);
                          setSerialDeviceLabel('');
                        });
                      }}
                      className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                    >
                      Disconnect
                    </button>
                  )}
                </div>

                {!isWebSerialSupported() && (
                  <p className="text-[11px] text-[var(--warn)] flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Direct USB Serial requires desktop Google Chrome or Microsoft Edge. Option A (Printer Print-to-Kick) works in every browser.
                    </span>
                  </p>
                )}

                {(serialDeviceLabel || authorizedPortsCount > 0) && (
                  <p className="text-[11px] text-[var(--ok)]">
                    Paired device: {serialDeviceLabel || `${authorizedPortsCount} authorized serial port(s) ready`}.
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-1">
                <div className="font-semibold text-sm text-[var(--ink)] flex items-center gap-1.5">
                  <HelpCircle className="w-4 h-4 text-[var(--accent)]" />
                  <span>Option C: Manual Cash Box or Handheld USB Barcode Scanner</span>
                </div>
                <p className="text-[var(--muted)]">
                  For a key-opened manual cash box, simply uncheck auto-kick below. Any USB or Bluetooth 1D/2D barcode scanner works automatically—just plug it in and scan while the scan bar is focused.
                </p>
              </div>
            </div>

            {/* Store DuitNow QR & Terminal Settings */}
            <div className="pt-3 border-t border-[var(--line)] space-y-3 text-xs">
              <div className="font-semibold text-sm">Terminal, Receipt &amp; DuitNow QR Settings</div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[var(--muted)]">Counter / Machine Label</span>
                  <input
                    type="text"
                    value={draftCounterName}
                    onChange={(e) => setDraftCounterName(e.target.value)}
                    disabled={!canManageConfig}
                    className="w-full px-3 py-2 rounded-lg oh-field text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[var(--muted)]">Thermal Receipt Footer Text</span>
                  <input
                    type="text"
                    value={draftReceiptFooter}
                    onChange={(e) => setDraftReceiptFooter(e.target.value)}
                    disabled={!canManageConfig}
                    className="w-full px-3 py-2 rounded-lg oh-field text-xs"
                  />
                </label>
              </div>

              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={draftAutoKick}
                  disabled={!canManageConfig}
                  onChange={(e) => setDraftAutoKick(e.target.checked)}
                />
                <span>Auto-open connected USB Serial cash drawer when Cash sale completes</span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--line)] bg-[var(--field)] p-3">
                <div>
                  <div className="font-medium text-[var(--ink)]">Customer DuitNow QR Image</div>
                  <div className="text-[11px] text-[var(--muted)]">
                    Shown automatically during checkout when DuitNow QR payment is selected.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {config.posDuitNowQr && canManageConfig && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateConfig(
                          { ...config, posDuitNowQr: '' },
                          'Removed Store DuitNow QR image',
                        )
                      }
                      className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
                    >
                      Remove QR
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canManageConfig}
                    onClick={() => qrUploadRef.current?.click()}
                    className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer disabled:opacity-50"
                  >
                    {config.posDuitNowQr ? 'Replace DuitNow QR…' : 'Upload DuitNow QR…'}
                  </button>
                  <input
                    ref={qrUploadRef}
                    type="file"
                    accept="image/*"
                    onChange={handleUploadDuitNowQr}
                    hidden
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setHardwareModalOpen(false)}
                  className="px-4 py-2 rounded-lg oh-btn-alt text-xs cursor-pointer"
                >
                  Close
                </button>
                {canManageConfig && (
                  <button
                    type="button"
                    onClick={() => {
                      handleSaveTerminalSettings();
                      setHardwareModalOpen(false);
                    }}
                    className="px-4 py-2 rounded-lg oh-btn-primary text-xs cursor-pointer"
                  >
                    Save POS Settings
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Return & Refund Modal */}
      {returnModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setReturnModal(null)}
        >
          <div
            className="oh-panel rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] pb-3">
              <div>
                <h2 className="font-display text-base font-bold flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-[var(--warn)]" />
                  <span>Return &amp; Refund · {returnModal.tx.ref}</span>
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Select item quantities to refund and choose whether returned goods go back onto the shelf or into Damaged write-off.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReturnModal(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              {returnModal.tx.items.map((it, idx) => {
                const maxQty = Math.max(0, it.qty || 0);
                const retQty = returnModal.qtys[idx] ?? 0;
                const unitNet = maxQty > 0 ? round2((it.sales || 0) / maxQty) : it.price || 0;
                return (
                  <div
                    key={idx}
                    className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-[var(--ink)] truncate">
                        {it.productClean}
                      </div>
                      <div className="text-[11px] text-[var(--muted)] font-mono-num">
                        Sold: {maxQty} × {currency} {fmtMoney(unitNet)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[var(--muted)]">Return Qty:</span>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        max={maxQty}
                        value={retQty}
                        onChange={(e) => {
                          const val = Math.max(0, Math.min(maxQty, Number(e.target.value) || 0));
                          setReturnModal((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  qtys: cur.qtys.map((q, qIdx) => (qIdx === idx ? val : q)),
                                }
                              : cur,
                          );
                        }}
                        className="w-20 px-2 py-1 rounded oh-field text-right font-mono-num text-xs"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="text-[var(--muted)]">Refund Method</span>
                <select
                  value={returnModal.refundMethod}
                  onChange={(e) =>
                    setReturnModal((cur) =>
                      cur ? { ...cur, refundMethod: e.target.value as PaymentMethod } : cur,
                    )
                  }
                  className="w-full px-2.5 py-2 rounded-lg oh-field text-xs"
                >
                  <option value="Cash">Cash</option>
                  <option value="DuitNow QR">DuitNow QR</option>
                  <option value="Card">Card</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[var(--muted)]">
                  Refund Amount ({currency}) · Auto: {fmtMoney(returnComputedDefaultAmount)}
                </span>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={returnModal.refundAmountInput}
                  onChange={(e) =>
                    setReturnModal((cur) =>
                      cur ? { ...cur, refundAmountInput: e.target.value } : cur,
                    )
                  }
                  placeholder={fmtMoney(returnComputedDefaultAmount)}
                  className="w-full px-2.5 py-2 rounded-lg oh-field text-xs font-mono-num"
                />
              </label>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-[var(--ink)]">Shelf Stock Handling</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setReturnModal((cur) => (cur ? { ...cur, restockMode: 'restock' } : cur))
                  }
                  className={`p-2.5 rounded-lg border text-left cursor-pointer ${
                    returnModal.restockMode === 'restock'
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--ink)] font-semibold'
                      : 'border-[var(--line)] bg-[var(--field)] text-[var(--muted)]'
                  }`}
                >
                  <div>Return to Shelf Stock</div>
                  <div className="text-[11px] font-normal opacity-80">
                    Adds returned units back to sellable inventory.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setReturnModal((cur) => (cur ? { ...cur, restockMode: 'damaged' } : cur))
                  }
                  className={`p-2.5 rounded-lg border text-left cursor-pointer ${
                    returnModal.restockMode === 'damaged'
                      ? 'border-[var(--warn)] bg-[var(--warnbg)] text-[var(--ink)] font-semibold'
                      : 'border-[var(--line)] bg-[var(--field)] text-[var(--muted)]'
                  }`}
                >
                  <div>Damaged / Expired (Write-off)</div>
                  <div className="text-[11px] font-normal opacity-80">
                    Refunds cash but logs wastage instead of restocking.
                  </div>
                </button>
              </div>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-[var(--muted)]">Reason / Note</span>
              <input
                type="text"
                value={returnModal.reason}
                onChange={(e) =>
                  setReturnModal((cur) => (cur ? { ...cur, reason: e.target.value } : cur))
                }
                placeholder="e.g. Wrong product bought, expired, customer changed mind"
                className="w-full px-3 py-2 rounded-lg oh-field text-xs"
              />
            </label>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={() => setReturnModal(null)}
                className="px-4 py-2 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleConfirmReturn(false)}
                className="px-4 py-2 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                Confirm Refund
              </button>
              <button
                type="button"
                onClick={() => handleConfirmReturn(true)}
                className="px-4 py-2 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Refund &amp; Print Slip</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit / Amend Receipt Modal (Fix Wrong Product, Qty, Sales Amount, or Payment) */}
      {editModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setEditModal(null)}
        >
          <div
            className="oh-panel rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] pb-3">
              <div>
                <h2 className="font-display text-base font-bold flex items-center gap-2">
                  <Edit3 className="w-4 h-4 text-[var(--accent)]" />
                  <span>Edit Receipt · {editModal.tx.ref}</span>
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Swap a wrongly scanned product, fix quantity or sales amount, or correct the payment method. Shelf Stock and Z-Read totals update automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <label className="flex items-center gap-2">
                <span className="text-[var(--muted)]">Payment Method:</span>
                <select
                  value={editModal.payment}
                  onChange={(e) =>
                    setEditModal((cur) =>
                      cur ? { ...cur, payment: e.target.value as PaymentMethod } : cur,
                    )
                  }
                  className="px-2.5 py-1.5 rounded-lg oh-field text-xs"
                >
                  <option value="Cash">Cash</option>
                  <option value="DuitNow QR">DuitNow QR</option>
                  <option value="Card">Card</option>
                </select>
              </label>

              {activeProducts.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const p = activeProducts[0];
                    setEditModal((cur) =>
                      cur
                        ? {
                            ...cur,
                            lines: [
                              ...cur.lines,
                              {
                                productId: p.id,
                                productName: p.name,
                                barcode: p.barcode || '',
                                skuCode: p.skuCode || '',
                                posCategory: p.subCategory || p.categoryGroup,
                                qty: '1',
                                unitPrice: String(p.sellingPrice ?? 0),
                                lineSales: String(p.sellingPrice ?? 0),
                                unitCost: p.costPrice ?? 0,
                              },
                            ],
                          }
                        : cur,
                    );
                  }}
                  className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Product Line</span>
                </button>
              )}
            </div>

            <div className="space-y-2.5 text-xs">
              {editModal.lines.map((l, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={l.productId ?? ''}
                      onChange={(e) => {
                        const pid = Number(e.target.value);
                        const prod = products.find((p) => p.id === pid);
                        if (!prod) return;
                        const q = Number(l.qty) || 1;
                        const up = prod.sellingPrice ?? (Number(l.unitPrice) || 0);
                        setEditModal((cur) =>
                          cur
                            ? {
                                ...cur,
                                lines: cur.lines.map((row, rIdx) =>
                                  rIdx === idx
                                    ? {
                                        ...row,
                                        productId: prod.id,
                                        productName: prod.name,
                                        barcode: prod.barcode || '',
                                        skuCode: prod.skuCode || '',
                                        posCategory: prod.subCategory || prod.categoryGroup,
                                        unitPrice: String(up),
                                        lineSales: String(round2(q * up)),
                                        unitCost: prod.costPrice ?? 0,
                                      }
                                    : row,
                                ),
                              }
                            : cur,
                        );
                      }}
                      className="flex-1 px-2.5 py-1.5 rounded-lg oh-field text-xs"
                    >
                      {l.productId == null && (
                        <option value="">{l.productName} (Unlinked)</option>
                      )}
                      {activeProducts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.sizeLabel !== 'Standard' ? ` (${p.sizeLabel})` : ''}
                          {p.barcode ? ` · ${p.barcode}` : ''}
                        </option>
                      ))}
                    </select>

                    {editModal.lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditModal((cur) =>
                            cur
                              ? { ...cur, lines: cur.lines.filter((_, rIdx) => rIdx !== idx) }
                              : cur,
                          )
                        }
                        className="p-1.5 text-[var(--bad)] hover:underline cursor-pointer"
                        title="Remove line"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <label className="block space-y-0.5">
                      <span className="text-[11px] text-[var(--muted)]">Qty</span>
                      <input
                        type="number"
                        step="any"
                        min="0.01"
                        value={l.qty}
                        onChange={(e) => {
                          const qStr = e.target.value;
                          const qNum = Number(qStr) || 0;
                          const upNum = Number(l.unitPrice) || 0;
                          setEditModal((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  lines: cur.lines.map((row, rIdx) =>
                                    rIdx === idx
                                      ? {
                                          ...row,
                                          qty: qStr,
                                          lineSales: String(round2(qNum * upNum)),
                                        }
                                      : row,
                                  ),
                                }
                              : cur,
                          );
                        }}
                        className="w-full px-2 py-1 rounded oh-field text-right font-mono-num text-xs"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[11px] text-[var(--muted)]">Unit Price ({currency})</span>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        value={l.unitPrice}
                        onChange={(e) => {
                          const upStr = e.target.value;
                          const qNum = Number(l.qty) || 0;
                          const upNum = Number(upStr) || 0;
                          setEditModal((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  lines: cur.lines.map((row, rIdx) =>
                                    rIdx === idx
                                      ? {
                                          ...row,
                                          unitPrice: upStr,
                                          lineSales: String(round2(qNum * upNum)),
                                        }
                                      : row,
                                  ),
                                }
                              : cur,
                          );
                        }}
                        className="w-full px-2 py-1 rounded oh-field text-right font-mono-num text-xs"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-[11px] text-[var(--muted)]">Line Sales ({currency})</span>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        value={l.lineSales}
                        onChange={(e) => {
                          const sStr = e.target.value;
                          setEditModal((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  lines: cur.lines.map((row, rIdx) =>
                                    rIdx === idx ? { ...row, lineSales: sStr } : row,
                                  ),
                                }
                              : cur,
                          );
                        }}
                        className="w-full px-2 py-1 rounded oh-field text-right font-mono-num text-xs font-semibold"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[var(--line)] text-xs">
              <span className="font-mono-num font-bold">
                New Receipt Total: {currency}{' '}
                {fmtMoney(
                  editModal.lines.reduce((s, l) => s + (Number(l.lineSales) || 0), 0),
                )}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditModal(null)}
                  className="px-4 py-2 rounded-lg oh-btn-alt text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveEditedReceipt}
                  className="px-4 py-2 rounded-lg oh-btn-primary text-xs cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2-Step Void / Delete Confirmation Modal */}
      {voidTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setVoidTarget(null)}
        >
          <div
            className="oh-panel rounded-2xl max-w-md w-full p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <h2 className="font-display text-base font-bold text-[var(--bad)]">
                Void Receipt {voidTarget.ref}?
              </h2>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--muted)] leading-relaxed">
              This receipt ({currency} {fmtMoney(voidTarget.total)} · {voidTarget.payment}) will be cancelled, restoring sold stock and excluding the amount from sales &amp; Daily Z-Read totals.
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="px-3.5 py-2 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Keep Receipt
              </button>
              <button
                type="button"
                onClick={() => handleConfirmVoidAction('mark_void')}
                className="px-3.5 py-2 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                Mark Void (Keep Record)
              </button>
              <button
                type="button"
                onClick={() => handleConfirmVoidAction('delete_rows')}
                className="px-3.5 py-2 rounded-lg oh-btn-danger text-xs cursor-pointer"
              >
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Shelf Stock Adjustment Modal */}
      {stockAdjustModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setStockAdjustModal(null)}
        >
          <form
            onSubmit={handleSaveQuickStockAdjustment}
            className="oh-panel rounded-2xl max-w-md w-full p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] pb-3">
              <div>
                <h2 className="font-display text-base font-bold flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-[var(--accent)]" />
                  <span>Quick Shelf Stock Adjustment</span>
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Fix shelf count or log damaged/expired units directly from the POS counter.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStockAdjustModal(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-[var(--muted)]">Product</span>
                <select
                  value={stockAdjustModal.productId}
                  onChange={(e) => {
                    const pid = Number(e.target.value);
                    const curStock = stockByProductId.get(pid)?.remaining ?? 0;
                    setStockAdjustModal((cur) =>
                      cur
                        ? {
                            ...cur,
                            productId: pid,
                            value: cur.mode === 'count' ? String(curStock) : '0',
                          }
                        : cur,
                    );
                  }}
                  className="w-full px-2.5 py-2 rounded-lg oh-field text-xs"
                >
                  {activeProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.sizeLabel !== 'Standard' ? ` (${p.sizeLabel})` : ''} · Stock:{' '}
                      {stockByProductId.get(p.id)?.remaining ?? 0}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const curStock = stockByProductId.get(stockAdjustModal.productId)?.remaining ?? 0;
                    setStockAdjustModal((cur) =>
                      cur ? { ...cur, mode: 'count', value: String(curStock) } : cur,
                    );
                  }}
                  className={`py-2 px-2.5 rounded-lg border cursor-pointer ${
                    stockAdjustModal.mode === 'count'
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 font-semibold'
                      : 'border-[var(--line)] bg-[var(--field)] text-[var(--muted)]'
                  }`}
                >
                  Set Physical Count
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setStockAdjustModal((cur) => (cur ? { ...cur, mode: 'delta', value: '-1' } : cur))
                  }
                  className={`py-2 px-2.5 rounded-lg border cursor-pointer ${
                    stockAdjustModal.mode === 'delta'
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 font-semibold'
                      : 'border-[var(--line)] bg-[var(--field)] text-[var(--muted)]'
                  }`}
                >
                  Add / Subtract (+/-)
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[var(--muted)]">
                    {stockAdjustModal.mode === 'count' ? 'Actual Count on Shelf' : 'Change (+/- units)'}
                  </span>
                  <input
                    type="number"
                    step="any"
                    value={stockAdjustModal.value}
                    onChange={(e) =>
                      setStockAdjustModal((cur) => (cur ? { ...cur, value: e.target.value } : cur))
                    }
                    className="w-full px-2.5 py-2 rounded-lg oh-field text-xs font-mono-num"
                    required
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[var(--muted)]">Reason</span>
                  <select
                    value={stockAdjustModal.reason}
                    onChange={(e) =>
                      setStockAdjustModal((cur) =>
                        cur
                          ? { ...cur, reason: e.target.value as StockAdjustmentReason }
                          : cur,
                      )
                    }
                    className="w-full px-2.5 py-2 rounded-lg oh-field text-xs"
                  >
                    {STOCK_ADJUSTMENT_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[var(--muted)]">Note (optional)</span>
                <input
                  type="text"
                  value={stockAdjustModal.note}
                  onChange={(e) =>
                    setStockAdjustModal((cur) => (cur ? { ...cur, note: e.target.value } : cur))
                  }
                  placeholder="e.g. Bottle leaked, miscounted at shelf"
                  className="w-full px-2.5 py-2 rounded-lg oh-field text-xs"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
              <button
                type="button"
                onClick={() => setStockAdjustModal(null)}
                className="px-4 py-2 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg oh-btn-primary text-xs cursor-pointer">
                Save Stock Adjustment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Hidden Thermal 80mm Printable Receipt Block */}
      {lastReceipt && (
        <div id="pos-thermal-receipt" className="hidden">
          <div style={{ textAlign: 'center', marginBottom: '6px' }}>
            {logoSrc && (
              <img
                src={logoSrc}
                alt=""
                style={{ height: '32px', margin: '0 auto 4px auto', objectFit: 'contain' }}
              />
            )}
            <div style={{ fontWeight: 'bold', fontSize: '13px' }}>{config.appName}</div>
            {lastReceipt.isReturnSlip && (
              <div style={{ fontWeight: 'bold', marginTop: '2px' }}>
                *** RETURN / REFUND SLIP ***
              </div>
            )}
            <div>{lastReceipt.counter}</div>
            <div>
              {lastReceipt.dateIso} {lastReceipt.timeLabel}
            </div>
            <div>Ref: {lastReceipt.receiptRef}</div>
            {lastReceipt.reasonNote && <div>{lastReceipt.reasonNote}</div>}
          </div>
          <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
          <div>
            {lastReceipt.lines.map((l, i) => (
              <div key={i} style={{ marginBottom: '4px' }}>
                <div style={{ fontWeight: 600 }}>
                  {l.name}
                  {l.sizeLabel && l.sizeLabel !== 'Standard' ? ` (${l.sizeLabel})` : ''}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>
                    {l.qty} x {fmtMoney(l.unitPrice)}
                  </span>
                  <span>
                    {lastReceipt.isReturnSlip ? '-' : ''}
                    {fmtMoney(l.lineTotal)}
                  </span>
                </div>
              </div>
            ))}
          </div>
          <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>Subtotal</span>
            <span>
              {lastReceipt.isReturnSlip ? '-' : ''}
              {currency} {fmtMoney(lastReceipt.subtotal)}
            </span>
          </div>
          {lastReceipt.discount > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Discount</span>
              <span>
                -{currency} {fmtMoney(lastReceipt.discount)}
              </span>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '12px', marginTop: '2px' }}>
            <span>{lastReceipt.isReturnSlip ? 'REFUND TOTAL' : 'TOTAL'}</span>
            <span>
              {lastReceipt.isReturnSlip ? '-' : ''}
              {currency} {fmtMoney(lastReceipt.total)}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '3px' }}>
            <span>
              {lastReceipt.isReturnSlip ? 'Refunded' : 'Paid'} ({lastReceipt.payment})
            </span>
            <span>
              {lastReceipt.isReturnSlip ? '-' : ''}
              {currency}{' '}
              {fmtMoney(lastReceipt.cashTendered != null ? lastReceipt.cashTendered : lastReceipt.total)}
            </span>
          </div>
          {lastReceipt.changeDue != null && (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Change</span>
              <span>
                {currency} {fmtMoney(lastReceipt.changeDue)}
              </span>
            </div>
          )}
          <div style={{ borderTop: '1px dashed #000', margin: '8px 0 4px 0' }} />
          <div style={{ textAlign: 'center', fontSize: '10px' }}>
            {config.posReceiptFooter || 'Thank you for shopping at Co-op Mart!'}
          </div>
        </div>
      )}
    </section>
  );
};
