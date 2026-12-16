import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

export type SortDir = 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K;
  dir: SortDir;
}

export function toggleSortState<K extends string>(
  current: SortState<K> | null,
  key: K,
  defaultDir: SortDir = 'asc',
  allowClear = true,
): SortState<K> | null {
  if (!current || current.key !== key) {
    return { key, dir: defaultDir };
  }
  if (current.dir === defaultDir) {
    return { key, dir: defaultDir === 'asc' ? 'desc' : 'asc' };
  }
  return allowClear ? null : { key, dir: defaultDir };
}

export function cmpText(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function cmpNum(
  a: number | null | undefined,
  b: number | null | undefined,
): number {
  const na = a == null || !Number.isFinite(a) ? -Infinity : a;
  const nb = b == null || !Number.isFinite(b) ? -Infinity : b;
  return na - nb;
}

export function cmpDate(
  a: Date | string | number | null | undefined,
  b: Date | string | number | null | undefined,
): number {
  const ta =
    a == null
      ? -Infinity
      : typeof a === 'number'
        ? a
        : new Date(a).getTime();
  const tb =
    b == null
      ? -Infinity
      : typeof b === 'number'
        ? b
        : new Date(b).getTime();
  const va = Number.isFinite(ta) ? ta : -Infinity;
  const vb = Number.isFinite(tb) ? tb : -Infinity;
  return va - vb;
}

export function sortByState<T, K extends string>(
  rows: readonly T[],
  sort: SortState<K> | null,
  comparators: Record<K, (a: T, b: T) => number>,
): T[] {
  if (!sort) return [...rows];
  const fn = comparators[sort.key];
  if (!fn) return [...rows];
  const mult = sort.dir === 'asc' ? 1 : -1;
  return rows
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const c = fn(a.item, b.item);
      return c !== 0 ? c * mult : a.idx - b.idx;
    })
    .map((x) => x.item);
}

interface SortThProps<K extends string> {
  label: React.ReactNode;
  colKey: K;
  sort: SortState<K> | null;
  onSort: (key: K, defaultDir?: SortDir) => void;
  defaultDir?: SortDir;
  align?: 'left' | 'right' | 'center';
  variant?: 'dark' | 'light';
  className?: string;
}

export function SortTh<K extends string>({
  label,
  colKey,
  sort,
  onSort,
  defaultDir = 'asc',
  align = 'left',
  variant = 'dark',
  className = 'py-2 px-3',
}: SortThProps<K>) {
  const active = sort?.key === colKey;
  const ariaSort = active
    ? sort.dir === 'asc'
      ? 'ascending'
      : 'descending'
    : 'none';

  return (
    <th
      aria-sort={ariaSort}
      className={`${className} ${
        align === 'right'
          ? 'text-right'
          : align === 'center'
            ? 'text-center'
            : 'text-left'
      }`}
    >
      <button
        type="button"
        onClick={() => onSort(colKey, defaultDir)}
        title={`Sort by ${typeof label === 'string' ? label : colKey}`}
        className={`inline-flex items-center gap-1 font-semibold cursor-pointer whitespace-nowrap select-none transition-colors ${
          align === 'right'
            ? 'justify-end w-full'
            : align === 'center'
              ? 'justify-center w-full'
              : ''
        } ${
          variant === 'dark'
            ? active
              ? 'text-white underline decoration-white/60 underline-offset-4'
              : 'text-white/90 hover:text-white'
            : active
              ? 'text-[var(--ink)]'
              : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        <span>{label}</span>
        {active ? (
          sort.dir === 'asc' ? (
            <ArrowUp
              className={`w-3 h-3 shrink-0 ${
                variant === 'dark' ? 'text-white' : 'text-[var(--accent)]'
              }`}
            />
          ) : (
            <ArrowDown
              className={`w-3 h-3 shrink-0 ${
                variant === 'dark' ? 'text-white' : 'text-[var(--accent)]'
              }`}
            />
          )
        ) : (
          <ArrowUpDown
            className={`w-3 h-3 shrink-0 ${
              variant === 'dark' ? 'opacity-45' : 'opacity-40'
            }`}
          />
        )}
      </button>
    </th>
  );
}
