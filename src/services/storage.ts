import ExcelJS from 'exceljs';

export const lsGet = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

export const lsSet = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v);
  } catch {
    // ignore storage quota errors
  }
};

export const lsDel = (k: string): void => {
  try {
    localStorage.removeItem(k);
  } catch {
    // ignore
  }
};

export const lsJson = <T,>(k: string, fallback: T): T => {
  try {
    const raw = lsGet(k);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

export const fmtD = (d: Date): string =>
  String(d.getUTCDate()).padStart(2, '0') +
  '/' +
  String(d.getUTCMonth() + 1).padStart(2, '0') +
  '/' +
  d.getUTCFullYear();

export const longDate = (d: Date): string =>
  d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

export const longDateTime = (d: Date): string =>
  longDate(d) +
  ', ' +
  d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export const fmtMoney = (n: number | null | undefined): string =>
  n == null
    ? '–'
    : n.toLocaleString('en-MY', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });

export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0051;

export type FormulaCell = { f: string; v: string | number | null };
export type SheetCell = string | number | Date | null | undefined | FormulaCell;

export interface ExcelSheetSpec {
  name: string;
  rows: SheetCell[][];
  widths?: number[];
  fmts?: Record<number, string>;
  fmtFrom?: number;
  wrap?: number[];
  freeze?: number;
  filter?: number;
  totalRow?: boolean;
  boldCol0?: boolean;
  bold?: number[];
  title?: number[];
  head?: number[];
  merges?: [number, number, number, number][];
}

function neutralizeCsvCell(s: string): string {
  if (/^[=+\-@\t\r]/.test(s) && !/^-\d+(?:\.\d+)?$/.test(s)) {
    return `'${s}`;
  }
  return s;
}

export function buildCsv(rows: SheetCell[][]): string {
  return (
    '\uFEFF' +
    rows
      .map((r) =>
        r
          .map((c) => {
            let val: unknown = c;
            if (val && typeof val === 'object' && !(val instanceof Date) && 'f' in val) {
              val = (val as FormulaCell).v;
            }
            if (val instanceof Date) val = fmtD(val);
            if (val == null) val = '';
            const s = neutralizeCsvCell(String(val));
            return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
          })
          .join(','),
      )
      .join('\r\n')
  );
}

function toExcelCell(v: SheetCell): ExcelJS.CellValue {
  if (v == null || v === '') return null;
  if (typeof v === 'object' && !(v instanceof Date) && 'f' in v) {
    return { formula: v.f, result: v.v == null ? '' : v.v };
  }
  return v as ExcelJS.CellValue;
}

export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function buildXlsx(sheets: ExcelSheetSpec[]): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Co-op Mart Back-Office';
  wb.created = new Date();

  for (const sp of sheets) {
    const ws = wb.addWorksheet(sp.name, {
      views: sp.freeze ? [{ state: 'frozen', ySplit: sp.freeze }] : [],
    });
    const ncol = sp.rows.reduce((a, r) => Math.max(a, r.length), 1);
    sp.rows.forEach((r) => ws.addRow(r.map(toExcelCell)));
    (sp.widths || []).forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });
    const fmts = sp.fmts || {};
    Object.keys(fmts).forEach((c) => {
      ws.eachRow((row, rn) => {
        if (rn > (sp.fmtFrom || 1)) row.getCell(+c + 1).numFmt = fmts[+c];
      });
    });
    (sp.wrap || []).forEach((c) => {
      ws.eachRow((row, rn) => {
        if (rn > 1) row.getCell(c + 1).alignment = { wrapText: true, vertical: 'top' };
      });
    });
    if (sp.boldCol0) {
      ws.eachRow((row) => {
        row.getCell(1).font = { bold: true };
      });
    }
    (sp.bold || []).forEach((i) => {
      ws.getRow(i + 1).font = { bold: true };
    });
    if (sp.totalRow) {
      const row = ws.getRow(ws.rowCount);
      row.font = { bold: true };
      row.eachCell((c) => {
        c.border = { top: { style: 'thin' } };
      });
    }
    (sp.title || []).forEach((i) => {
      ws.getRow(i + 1).getCell(1).font = {
        bold: true,
        size: 14,
        color: { argb: 'FF0A4F44' },
      };
    });
    (sp.head || [0]).forEach((i) => {
      const row = ws.getRow(i + 1);
      row.eachCell((c) => {
        c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF0A4F44' },
        };
        c.alignment = { vertical: 'middle', wrapText: true };
      });
      row.height = 22;
    });
    if (sp.filter) {
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: sp.filter, column: ncol },
      };
    }
    (sp.merges || []).forEach((m) =>
      ws.mergeCells(m[0] + 1, m[1] + 1, m[2] + 1, m[3] + 1),
    );
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: XLSX_MIME });
}

export function triggerDownload(filename: string, data: Blob | string): void {
  const blob =
    data instanceof Blob
      ? data
      : new Blob([data], {
          type: /\.csv$/i.test(filename)
            ? 'text/csv;charset=utf-8'
            : 'application/json;charset=utf-8',
        });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
}

// Generic IndexedDB helper
export function openStoreDb(dbName: string, storeName: string): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    try {
      const rq = indexedDB.open(dbName, 1);
      rq.onupgradeneeded = () => {
        if (!rq.result.objectStoreNames.contains(storeName)) {
          rq.result.createObjectStore(storeName, { keyPath: 'id' });
        }
      };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    } catch (e) {
      rej(e);
    }
  });
}

export async function idbGetAll<T>(dbName: string, storeName: string): Promise<T[]> {
  const db = await openStoreDb(dbName, storeName);
  return new Promise((res, rej) => {
    const tx = db.transaction(storeName, 'readonly');
    const rq = tx.objectStore(storeName).getAll();
    tx.oncomplete = () => res((rq.result || []) as T[]);
    tx.onerror = () => rej(tx.error);
  });
}

export async function idbReplaceAll<T>(
  dbName: string,
  storeName: string,
  items: T[],
): Promise<void> {
  const db = await openStoreDb(dbName, storeName);
  return new Promise((res, rej) => {
    const tx = db.transaction(storeName, 'readwrite');
    const st = tx.objectStore(storeName);
    st.clear();
    items.forEach((item) => st.put(item));
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
