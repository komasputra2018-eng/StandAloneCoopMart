import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react';
import type { CatalogProduct } from '../types/app';
import {
  formatCatalogProductLabel,
  normCatalogText,
} from '../services/productCatalogLogic';

interface CatalogProductPickerProps {
  products: CatalogProduct[];
  selectedId?: number | null;
  queryHint?: string;
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  includeInactive?: boolean;
  compact?: boolean;
  onSelect: (product: CatalogProduct | null) => void;
  onQuickCreate?: (seedQuery?: string) => void;
}

export const CatalogProductPicker: React.FC<CatalogProductPickerProps> = ({
  products,
  selectedId,
  queryHint = '',
  placeholder = 'Select catalog product…',
  disabled = false,
  allowClear = true,
  includeInactive = false,
  compact = false,
  onSelect,
  onQuickCreate,
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedProduct = useMemo(
    () =>
      selectedId != null
        ? products.find((p) => p.id === selectedId) || null
        : null,
    [products, selectedId],
  );

  const availableProducts = useMemo(
    () =>
      includeInactive ? products : products.filter((p) => p.active !== false),
    [products, includeInactive],
  );

  const filteredProducts = useMemo(() => {
    const q = normCatalogText(search);
    const hintTokens = normCatalogText(queryHint)
      .split(' ')
      .filter((t) => t.length >= 2);

    const scoreProduct = (p: CatalogProduct): number => {
      if (!q && hintTokens.length === 0) return 0;
      const hay = normCatalogText(
        [
          p.name,
          p.sizeLabel,
          p.brand,
          p.barcode,
          p.skuCode || '',
          ...(p.supplierAliases || []),
          ...(p.vendingAliases || []),
        ].join(' '),
      );
      if (q) {
        if (normCatalogText(p.name) === q) return 100;
        if (hay.includes(q)) return 60;
        const qTokens = q.split(' ').filter(Boolean);
        let hits = 0;
        for (const t of qTokens) {
          if (hay.includes(t)) hits++;
        }
        return hits === qTokens.length ? 30 + hits : -1;
      }
      // Rank likely matches against receipt/vending queryHint first when search is empty
      let hintScore = 0;
      for (const t of hintTokens) {
        if (hay.includes(t)) hintScore += 1;
      }
      return hintScore;
    };

    const scored: Array<{ p: CatalogProduct; score: number }> = [];
    for (const p of availableProducts) {
      const s = scoreProduct(p);
      if (q && s < 0) continue;
      scored.push({ p, score: s });
    }

    scored.sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.p.active) - Number(a.p.active) ||
        a.p.name.localeCompare(b.p.name) ||
        a.p.sizeLabel.localeCompare(b.p.sizeLabel),
    );

    return scored.slice(0, 120).map((x) => x.p);
  }, [availableProducts, search, queryHint]);

  const updateCoords = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = Math.max(rect.width, 300);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 290 && rect.top > 290;
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - menuWidth - 8),
    );
    setCoords({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left,
      width: menuWidth,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    updateCoords();
    const t = window.setTimeout(() => inputRef.current?.focus(), 10);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        menuRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onScrollOrResize = () => updateCoords();

    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    setOpen((prev) => {
      if (!prev) {
        setSearch('');
        updateCoords();
      }
      return !prev;
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        title={
          selectedProduct
            ? `${formatCatalogProductLabel(selectedProduct)}${selectedProduct.brand ? ` · ${selectedProduct.brand}` : ''}`
            : placeholder
        }
        className={`w-full flex items-center justify-between gap-1.5 rounded oh-field text-left transition-colors ${
          compact ? 'px-1.5 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'
        } ${
          disabled
            ? 'opacity-70 cursor-default'
            : 'cursor-pointer hover:border-[var(--accent)]'
        }`}
      >
        <span
          className={`truncate ${
            selectedProduct
              ? 'font-medium text-[var(--ink)]'
              : 'text-[var(--muted)]'
          }`}
        >
          {selectedProduct
            ? formatCatalogProductLabel(selectedProduct)
            : placeholder}
        </span>
        <ChevronDown className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              left: coords.left,
              width: coords.width,
              ...(coords.openUp
                ? { bottom: window.innerHeight - coords.top }
                : { top: coords.top }),
              zIndex: 80,
            }}
            className="oh-panel rounded-xl border border-[var(--line)] shadow-xl overflow-hidden flex flex-col max-h-80"
          >
            <div className="p-2 border-b border-[var(--line)] flex items-center gap-1.5 bg-[var(--field)]/60">
              <Search className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, size, brand, barcode, alias…"
                className="flex-1 min-w-0 bg-transparent text-xs text-[var(--ink)] focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer p-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {queryHint.trim() && !search && (
              <div className="px-2.5 py-1 border-b border-[var(--line)] bg-[var(--field)]/30 flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                <span className="truncate">Hint: {queryHint}</span>
                <button
                  type="button"
                  onClick={() => setSearch(queryHint.trim())}
                  className="text-[var(--accent)] font-medium hover:underline cursor-pointer shrink-0"
                >
                  Filter
                </button>
              </div>
            )}

            <div className="flex-1 overflow-y-auto divide-y divide-[var(--line)]/60">
              {allowClear && selectedId != null && (
                <button
                  type="button"
                  onClick={() => {
                    onSelect(null);
                    setOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[var(--warn)] hover:bg-[var(--field)] flex items-center gap-1.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span>Unlink catalog product</span>
                </button>
              )}

              {filteredProducts.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-[var(--muted)]">
                  {availableProducts.length === 0
                    ? 'No products registered in Master Catalog yet.'
                    : 'No matching catalog products found.'}
                </div>
              ) : (
                filteredProducts.map((p) => {
                  const isSelected = p.id === selectedId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        onSelect(p);
                        setOpen(false);
                      }}
                      className={`w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--field)] flex items-start justify-between gap-2 cursor-pointer ${
                        isSelected ? 'bg-[var(--accent)]/10' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-[var(--ink)] truncate">
                          {formatCatalogProductLabel(p)}
                          {!p.active && (
                            <span className="ml-1.5 text-[10px] text-[var(--muted)]">
                              (Archived)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--muted)] truncate">
                          {[
                            p.brand || null,
                            p.subCategory !== 'Uncategorized'
                              ? p.subCategory
                              : p.categoryGroup,
                            p.uom && p.uom !== 'pcs' ? `UOM ${p.uom}` : null,
                            p.defaultPack ? `Pack ${p.defaultPack}` : null,
                            p.barcode || p.skuCode || null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || 'No brand or category'}
                        </div>
                      </div>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {onQuickCreate && (
              <div className="p-1.5 border-t border-[var(--line)] bg-[var(--field)]/40">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onQuickCreate(search.trim() || queryHint.trim());
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-medium text-[var(--accent)] hover:bg-[var(--field)] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add new product to catalog</span>
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
};
