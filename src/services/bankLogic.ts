import * as pdfjsLib from 'pdfjs-dist';
import type {
  BankStatementMeta,
  BankStatementResult,
  BankTxn,
  CategoryRule,
} from '../types/app';
import {
  buildCsv,
  buildXlsx,
  fmtD,
  idbGetAll,
  idbReplaceAll,
  longDateTime,
  lsGet,
  lsSet,
  round2,
  triggerDownload,
  type ExcelSheetSpec,
  type SheetCell,
} from './storage';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export const BANK_DB = 'bank_statements_session';
export const BANK_STORE = 'statements';

export const RULES_DEFAULT: CategoryRule[] = [
  { k: 'profit, hibah', c: 'Profit / Hibah' },
  { k: '[QR]', c: 'QR payment' },
  { k: 'sewa, rent', c: 'Rent' },
  { k: 'inter-bank, ibg', c: 'Inter-bank / IBG' },
];

export function loadBranches(): string[] {
  try {
    const a = JSON.parse(lsGet('bs_branches') || 'null');
    if (
      Array.isArray(a) &&
      a.length &&
      a.every((x) => typeof x === 'string' && x.trim())
    ) {
      return a.map((x) => x.toUpperCase()).sort((x, y) => y.length - x.length);
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveBranches(branches: string[]): void {
  lsSet('bs_branches', JSON.stringify(branches));
}

export function loadRules(): CategoryRule[] {
  try {
    const a = JSON.parse(lsGet('bs_rules') || 'null');
    if (
      Array.isArray(a) &&
      a.length &&
      a.every((x) => x && typeof x.k === 'string' && typeof x.c === 'string')
    ) {
      return a;
    }
  } catch {
    // ignore
  }
  return RULES_DEFAULT.map((x) => ({ ...x }));
}

export function saveRules(rules: CategoryRule[]): void {
  lsSet('bs_rules', JSON.stringify(rules));
}

export function categorizeTxn(t: BankTxn, rules: CategoryRule[]): string {
  const text = (t.details.join(' ') + ' ' + t.mnemonic).toLowerCase();
  for (const r of rules) {
    if (!r.c.trim()) continue;
    const keys = r.k
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (keys.some((k) => (k === '[qr]' ? t.isQR : text.includes(k)))) {
      return r.c.trim();
    }
  }
  return t.credit > 0 ? 'Transfer in' : 'Transfer out';
}

export function recategorizeStatement(
  r: BankStatementResult,
  rules: CategoryRule[],
): BankStatementResult {
  return {
    ...r,
    txns: r.txns.map((t) => ({ ...t, category: categorizeTxn(t, rules) })),
  };
}

function computeStatementValidation(
  txns: BankTxn[],
  footer: {
    creditAmt?: number;
    creditCnt?: number;
    debitAmt?: number;
    debitCnt?: number;
    endBal?: number;
  },
  unparsed: string[],
  begBal: number | null | undefined,
  rules: CategoryRule[] | null,
) {
  let balanceErrors = 0;
  txns.forEach((t, i) => {
    if (rules) {
      t.category = categorizeTxn(t, rules);
    } else if (!t.category) {
      t.category = t.credit > 0 ? 'Transfer in' : 'Transfer out';
    }
    const prev =
      i > 0
        ? txns[i - 1].balance
        : begBal === null || begBal === undefined
          ? null
          : begBal;
    if (prev === null) {
      t.check = 'First row';
      return;
    }
    const exp = round2(prev + t.credit - t.debit);
    if (Math.abs(exp - t.balance) > 0.005) {
      t.check = `Balance mismatch (expected ${exp.toFixed(2)})`;
      balanceErrors++;
    } else {
      t.check = 'OK';
    }
  });
  const sumCredit = round2(txns.reduce((a, t) => a + t.credit, 0));
  const sumDebit = round2(txns.reduce((a, t) => a + t.debit, 0));
  const nCredit = txns.filter((t) => t.credit > 0).length;
  const nDebit = txns.filter((t) => t.debit > 0).length;
  const opening =
    begBal !== null && begBal !== undefined
      ? begBal
      : txns.length
        ? round2(txns[0].balance - txns[0].credit + txns[0].debit)
        : 0;
  const closing = txns.length ? txns[txns.length - 1].balance : 0;
  const cmp = (a: number | undefined, b: number) =>
    a === undefined ? null : Math.abs(a - b) < 0.005;

  return {
    count: txns.length,
    sumCredit,
    sumDebit,
    nCredit,
    nDebit,
    opening,
    closing,
    balanceErrors,
    unparsed,
    footer,
    creditAmtOK: cmp(footer.creditAmt, sumCredit),
    creditCntOK: footer.creditCnt === undefined ? null : footer.creditCnt === nCredit,
    debitAmtOK: cmp(footer.debitAmt, sumDebit),
    debitCntOK: footer.debitCnt === undefined ? null : footer.debitCnt === nDebit,
    endBalOK: cmp(footer.endBal, closing),
    begBalKnown: begBal !== null && begBal !== undefined,
  };
}

function finalizeStatement(
  meta: BankStatementMeta,
  txns: BankTxn[],
  footer: {
    creditAmt?: number;
    creditCnt?: number;
    debitAmt?: number;
    debitCnt?: number;
    endBal?: number;
  },
  unparsed: string[],
  begBal: number | null | undefined,
  rules: CategoryRule[],
): Omit<BankStatementResult, 'sig' | 'bank' | 'name' | 'created' | 'createdSource' | 'carry'> {
  return {
    meta,
    txns,
    validation: computeStatementValidation(txns, footer, unparsed, begBal, rules),
  };
}

export function recomputeStatement(r: BankStatementResult): BankStatementResult {
  const clonedTxns = r.txns.map((t) => ({
    ...t,
    date: new Date(t.date),
    details: [...(t.details || [])],
  }));
  const begBal = r.validation.begBalKnown ? r.validation.opening : null;
  const validation = computeStatementValidation(
    clonedTxns,
    r.validation.footer || {},
    r.validation.unparsed || [],
    begBal,
    null,
  );
  return {
    ...r,
    txns: clonedTxns,
    validation,
  };
}

function groupLines(items: any[]): string[] {
  const rows: { y: number; parts: { x: number; w: number; s: string }[] }[] = [];
  items.forEach((it) => {
    if (!it.str || !it.str.trim()) return;
    const x = it.transform[4];
    const y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push({ x, w: it.width || 0, s: it.str });
  });
  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((r) => {
      r.parts.sort((a, b) => a.x - b.x);
      let out = '';
      let prevEnd: number | null = null;
      r.parts.forEach((p) => {
        if (prevEnd !== null && p.x - prevEnd > 1) out += ' ';
        out += p.s;
        prevEnd = p.x + p.w;
      });
      return out.replace(/\s+/g, ' ').trim();
    })
    .filter(Boolean);
}

const numVal = (s: string): number => parseFloat(String(s).replace(/,/g, ''));

const BRI_AMT = '(-?[\\d,]+\\.\\d{2})';
const BRI_MAIN = new RegExp(
  `^(\\d{2}/\\d{2}/\\d{4})\\s+(\\d{3})\\s*-\\s*(.+?)\\s+${BRI_AMT}\\s+${BRI_AMT}\\s+${BRI_AMT}$`,
);
const BRI_MNEMONIC =
  /(DUITNOW\s+\S+\s+GL|(?:CREDIT|DEBIT)\s+PROFIT\/HIBAH|IBG\s+\S+(?:\s+GL)?|CHEQUE\s+\S+|CASH\s+\S+)$/i;

function briSplit(mid: string, branches: string[]): [string, string] {
  const m = mid.match(BRI_MNEMONIC);
  if (m && m.index != null) return [mid.slice(0, m.index).trim(), m[1].trim()];
  for (const b of branches) {
    if (mid.toUpperCase().startsWith(b)) return [b, mid.slice(b.length).trim()];
  }
  return [mid, ''];
}

function parseDateTimeDMY(s: string): Date | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/.exec(s || '');
  return m ? new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]) : null;
}

export function parseBankRakyat(
  pages: string[][],
  rules: CategoryRule[],
  branches: string[],
) {
  const meta: BankStatementMeta = {
    bank: 'Bank Rakyat',
    accountNo: '',
    currency: '',
    product: '',
    accountName: '',
    printed: '',
    printedDate: null,
    dateLabel: 'Statement printed by bank',
    notes: [],
  };
  const footer: {
    creditAmt?: number;
    creditCnt?: number;
    debitAmt?: number;
    debitCnt?: number;
  } = {};
  const txns: BankTxn[] = [];
  const unparsed: string[] = [];
  let cur: BankTxn | null = null;
  let ended = false;

  pages.forEach((lines, pi) => {
    let bodyStart = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/DATE\s+BRANCH\s+DESCRIPTION/i.test(lines[i])) {
        bodyStart = i + 1;
        break;
      }
    }
    const head = bodyStart > 0 ? lines.slice(0, bodyStart) : lines.slice(0, 14);
    head.forEach((l, i) => {
      let m: RegExpMatchArray | null;
      if ((m = l.match(/Account No\s*:\s*(\d+)\s*(\w+)?/i))) {
        meta.accountNo = meta.accountNo || m[1];
        meta.currency = meta.currency || m[2] || '';
      }
      if ((m = l.match(/Product Code\s*:\s*(.+)$/i))) {
        meta.product = meta.product || m[1];
        if (!meta.accountName && head[i + 1]) meta.accountName = head[i + 1];
      }
      if ((m = l.match(/DATE PRINTED:\s*(\S+\s+\S+)/i))) {
        meta.printed = meta.printed || m[1];
      }
    });
    if (bodyStart < 0) {
      unparsed.push(`Page ${pi + 1}: header not found`);
      return;
    }
    let i = bodyStart;
    if (lines[i] && /^-{10,}$/.test(lines[i])) i++;
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (/^-{10,}$/.test(l)) continue;
      let m: RegExpMatchArray | null;
      if ((m = l.match(/^Total Debit Amount\s*:\s*([\d,.]+)/i))) {
        footer.debitAmt = numVal(m[1]);
        ended = true;
        continue;
      }
      if ((m = l.match(/^Total Debit Count\s*:\s*(\d+)/i))) {
        footer.debitCnt = +m[1];
        continue;
      }
      if ((m = l.match(/^Total Credit Amount\s*:\s*([\d,.]+)/i))) {
        footer.creditAmt = numVal(m[1]);
        continue;
      }
      if ((m = l.match(/^Total Credit Count\s*:\s*(\d+)/i))) {
        footer.creditCnt = +m[1];
        continue;
      }
      if (/End Of Report/i.test(l)) continue;
      if ((m = l.match(BRI_MAIN))) {
        const [bn, mn] = briSplit(m[3], branches);
        const [d, mo, y] = m[1].split('/').map(Number);
        cur = {
          page: pi + 1,
          dateStr: m[1],
          date: new Date(Date.UTC(y, mo - 1, d)),
          branchCode: m[2],
          branch: bn,
          mnemonic: mn,
          isQR: /QRPAY/i.test(mn),
          debit: numVal(m[4]),
          credit: numVal(m[5]),
          balance: numVal(m[6]),
          details: [],
        };
        txns.push(cur);
      } else if (cur && !ended) {
        if (l === '-') continue;
        cur.details.push(l);
      } else if (!ended) {
        unparsed.push(`Page ${pi + 1}: ${l}`);
      }
    }
  });

  meta.printedDate = parseDateTimeDMY(meta.printed);
  const bn = (pages[0] || [])
    .join(' ')
    .match(/BANK KERJASAMA RAKYAT MALAYSIA(?: BERHAD)?/i);
  meta.bankPrinted = bn
    ? bn[0].replace(/\b(\w)(\w*)/g, (_, a, b) => a.toUpperCase() + b.toLowerCase())
    : 'Bank Rakyat';

  return finalizeStatement(meta, txns, footer, unparsed, null, rules);
}

const MBB_MAIN =
  /^(\d{2}\/\d{2})(?:\s+(\d{2}\/\d{2}))?\s+(.+?)\s+([\d,]*\.\d{2})([+-])\s+([\d,]*\.\d{2})(DR)?$/;

export function parseMaybank(pages: string[][], rules: CategoryRule[]) {
  const meta: BankStatementMeta = {
    bank: 'Maybank',
    accountNo: '',
    currency: 'MYR',
    product: '',
    accountName: '',
    printed: '',
    printedDate: null,
    dateLabel: 'Statement date',
    branch: '',
    notes: ['Maybank cuts customer names at about 20 characters (shown with a * at the end).'],
  };
  const footer: { creditAmt?: number; debitAmt?: number; endBal?: number } = {};
  const txns: BankTxn[] = [];
  const unparsed: string[] = [];
  let cur: BankTxn | null = null;
  let ended = false;
  let begBal: number | null = null;
  let stY = 0;
  let stM = 0;

  pages.forEach((lines, pi) => {
    let bodyStart = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/ENTRY DATE\s+VALUE DATE/i.test(lines[i])) {
        bodyStart = i + 1;
        break;
      }
    }
    if (bodyStart < 0) {
      unparsed.push(`Page ${pi + 1}: header not found`);
      return;
    }
    if (!meta.accountNo) {
      lines.slice(0, bodyStart).forEach((l, i, a) => {
        let m: RegExpMatchArray | null;
        if ((m = l.match(/:\s*(\d{2})\/(\d{2})\/(\d{2})$/))) {
          stY = 2000 + +m[3];
          stM = +m[2];
          meta.printedDate = new Date(stY, stM - 1, +m[1]);
          meta.printed = l.slice(-8);
        }
        if (/^\d{9,16}$/.test(l)) meta.accountNo = l;
        if (/^STATEMENT DATE$/i.test(l) && i > 0) meta.accountName = a[i - 1];
        if (/^IBS\s/.test(l)) meta.branch = l;
        if ((m = l.match(/(CURRENT ACCOUNT\S*|SAVINGS ACCOUNT\S*)\s*$/))) {
          meta.product = meta.product || m[1];
        }
      });
    }
    for (let i = bodyStart; i < lines.length; i++) {
      const l = lines[i];
      if (/^BAKI LEGAR/i.test(l)) break;
      let m: RegExpMatchArray | null;
      if ((m = l.match(/^BEGINNING BALANCE\s+([\d,]*\.\d{2})(DR)?$/i))) {
        begBal = numVal(m[1]) * (m[2] ? -1 : 1);
        continue;
      }
      if ((m = l.match(/^ENDING BALANCE\s*:\s*([\d,]*\.\d{2})(DR)?/i))) {
        footer.endBal = numVal(m[1]) * (m[2] ? -1 : 1);
        ended = true;
        continue;
      }
      if ((m = l.match(/^TOTAL DEBIT\s*:\s*([\d,]*\.\d{2})/i))) {
        footer.debitAmt = numVal(m[1]);
        continue;
      }
      if ((m = l.match(/^TOTAL CREDIT\s*:\s*([\d,]*\.\d{2})/i))) {
        footer.creditAmt = numVal(m[1]);
        continue;
      }
      if (ended) continue;
      if ((m = l.match(MBB_MAIN))) {
        const [d, mo] = m[1].split('/').map(Number);
        const y = stM && mo > stM ? stY - 1 : stY || new Date().getFullYear();
        const amt = numVal(m[4]);
        const isCredit = m[5] === '+';
        const bal = numVal(m[6]) * (m[7] ? -1 : 1);
        cur = {
          page: pi + 1,
          dateStr: `${m[1]}/${y}`,
          date: new Date(Date.UTC(y, mo - 1, d)),
          branchCode: '',
          branch: '',
          mnemonic: m[3],
          isQR: false,
          debit: isCredit ? 0 : amt,
          credit: isCredit ? amt : 0,
          balance: bal,
          details: [],
        };
        txns.push(cur);
      } else if (cur) {
        if (l === '.' || l === '=') continue;
        cur.details.push(l);
      } else {
        unparsed.push(`Page ${pi + 1}: ${l}`);
      }
    }
  });

  const mb = (pages[0] || [])
    .map((l) => l.match(/^(Maybank[A-Za-z ]*?Berhad)/i))
    .find(Boolean);
  meta.bankPrinted = mb ? mb[1] : 'Maybank';

  txns.forEach((t) => {
    if (t.details.length && /\*$/.test(t.details[0])) {
      t.details[0] = t.details[0].replace(/\s*\*$/, '').trim();
    }
    t.isQR = /DUITNOW QR/i.test(t.details.join(' '));
  });

  if (
    txns.some(
      (t) =>
        !t.isQR &&
        t.credit > 0 &&
        !t.details[0] &&
        !/IBG|INTER-BANK/i.test(t.mnemonic + ' ' + t.details.join(' ')),
    )
  ) {
    meta.notes.push(
      'Rows with no customer name, only a reference number, are labelled “Transfer in” because the statement does not say whether they were QR payments.',
    );
  }

  return finalizeStatement(meta, txns, footer, unparsed, begBal, rules);
}

export const BANKS = [
  {
    id: 'bri',
    name: 'Bank Rakyat',
    short: 'BankRakyat',
    detect: (p: string[][]) =>
      p.slice(0, 2).some((pg) => pg.some((l) => /BANK KERJASAMA RAKYAT/i.test(l))),
  },
  {
    id: 'maybank',
    name: 'Maybank / Maybank Islamic',
    short: 'Maybank',
    detect: (p: string[][]) =>
      p.slice(0, 2).some((pg) => pg.some((l) => /maybank/i.test(l))) &&
      p.slice(0, 2).some((pg) => pg.some((l) => /ENTRY DATE\s+VALUE DATE/i.test(l))),
  },
];

export function detectBank(pages: string[][]): string | null {
  const b = BANKS.find((x) => x.detect(pages));
  return b ? b.id : null;
}

export const BANK_SCAN_PROMPT = `You are reading ONE page (a picture) of a monthly bank statement from a bank in Malaysia (Malay and English). It may be a scan or a photo. Read it carefully.

Reply with ONLY one JSON object, nothing else, in exactly this shape:
{"bank": string|null, "account_no": string|null, "account_name": string|null, "statement_date": "YYYY-MM-DD"|null, "opening_balance": number|null, "ending_balance": number|null, "total_debit": number|null, "total_credit": number|null, "debit_count": number|null, "credit_count": number|null, "rows": [{"date": "YYYY-MM-DD", "description": [string], "debit": number|null, "credit": number|null, "balance": number|null}]}

Rules:
- rows has one entry per transaction line on THIS page, in printed order. Do not include headings, page totals, or "brought forward" lines as rows.
- description is the list of printed text lines for that transaction: the transaction type or code first, then every following detail line exactly as printed. Do not translate or shorten.
- Dates are day-month-year. Return them as YYYY-MM-DD. If the year is not printed on a row, take it from the statement date.
- debit is money out, credit is money in. The other one is null. Numbers are plain JSON numbers with no "RM" and no commas.
- balance is the running balance printed after that transaction. A balance marked DR or shown with a minus sign is negative.
- opening_balance is the "beginning balance" or "baki permulaan", only if printed on this page. ending_balance, total_debit, total_credit, debit_count and credit_count are filled only if printed on this page.
- Use null for anything not printed or unreadable. Never guess and never calculate a value that is not printed.
- If the picture is not a bank statement page, reply {"error":"not a statement"}.`;

const isoToUTC = (s: unknown): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
};

const numOrNull = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = parseFloat(String(v).replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

export function parseScannedPages(pageResults: any[], rules: CategoryRule[]) {
  const meta: BankStatementMeta = {
    bank: 'Scanned statement',
    bankPrinted: 'Scanned statement',
    accountNo: '',
    currency: '',
    product: '',
    accountName: '',
    printed: '',
    printedDate: null,
    dateLabel: 'Statement date',
    notes: [
      'Read from page pictures by AI. The totals, counts and running balance were checked in code.',
    ],
  };
  const footer: {
    creditAmt?: number;
    creditCnt?: number;
    debitAmt?: number;
    debitCnt?: number;
    endBal?: number;
  } = {};
  const txns: BankTxn[] = [];
  const unparsed: string[] = [];
  let begBal: number | null = null;

  pageResults.forEach((raw, pi) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.error) {
      unparsed.push(
        `Page ${pi + 1}: ${raw && raw.error ? raw.error : 'nothing was read'}`,
      );
      return;
    }
    if (!Array.isArray(raw.rows)) {
      unparsed.push(`Page ${pi + 1}: the answer had no list of rows`);
    }
    if (raw.bank && meta.bank === 'Scanned statement') {
      meta.bank = String(raw.bank);
      meta.bankPrinted = String(raw.bank);
    }
    if (raw.account_no && !meta.accountNo) meta.accountNo = String(raw.account_no);
    if (raw.account_name && !meta.accountName) meta.accountName = String(raw.account_name);
    const sd = isoToUTC(raw.statement_date);
    if (sd && !meta.printedDate) {
      meta.printedDate = new Date(
        sd.getUTCFullYear(),
        sd.getUTCMonth(),
        sd.getUTCDate(),
      );
      meta.printed = String(raw.statement_date);
    }
    const ob = numOrNull(raw.opening_balance);
    if (ob != null && begBal === null) begBal = ob;
    const set = (k: keyof typeof footer, v: number | null) => {
      if (v != null && footer[k] === undefined) footer[k] = v;
    };
    set('endBal', numOrNull(raw.ending_balance));
    set('debitAmt', numOrNull(raw.total_debit));
    set('creditAmt', numOrNull(raw.total_credit));
    set('debitCnt', numOrNull(raw.debit_count));
    set('creditCnt', numOrNull(raw.credit_count));

    (Array.isArray(raw.rows) ? raw.rows : []).forEach((row: any) => {
      const dt = isoToUTC(row?.date);
      const debit = numOrNull(row?.debit);
      const credit = numOrNull(row?.credit);
      const bal = numOrNull(row?.balance);
      const desc = (
        Array.isArray(row?.description) ? row.description : [row?.description]
      )
        .map((x: unknown) => String(x == null ? '' : x).trim())
        .filter(Boolean);
      if (!dt || (debit == null && credit == null) || bal == null) {
        unparsed.push(
          `Page ${pi + 1}: row not complete (${row?.date || 'no date'} ${desc.join(' ')})`,
        );
        return;
      }
      txns.push({
        page: pi + 1,
        dateStr: String(row.date),
        date: dt,
        branchCode: '',
        branch: '',
        mnemonic: desc[0] || '',
        isQR: /QR/i.test(desc.join(' ')),
        debit: debit || 0,
        credit: credit || 0,
        balance: bal,
        details: desc.slice(1),
      });
    });
  });

  return finalizeStatement(meta, txns, footer, unparsed, begBal, rules);
}

function parsePdfDate(s: string): Date | null {
  const m = /^D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/.exec(s || '');
  return m
    ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0))
    : null;
}

export async function readBankPdfFile(
  file: File,
  onProgress: (p: number, n: number) => void,
) {
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  const pages: string[][] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    pages.push(groupLines(tc.items));
    onProgress(p, pdf.numPages);
  }
  let created: Date | null = null;
  let createdSource = '';
  try {
    const md: any = await pdf.getMetadata();
    created = parsePdfDate(md?.info?.CreationDate);
    if (created) createdSource = 'From the PDF file properties';
  } catch {
    // ignore
  }
  if (!created && file.lastModified) {
    created = new Date(file.lastModified);
    createdSource = 'From the file’s last-modified time';
  }
  const chars = pages.reduce((a, l) => a + l.join('').length, 0);
  return {
    pages,
    created,
    createdSource,
    pdf,
    scanned: chars < 120 * Math.max(1, pages.length),
  };
}

export async function renderPdfPageBlob(pdf: any, pageNum: number): Promise<Blob> {
  const page = await pdf.getPage(pageNum);
  const vp = page.getViewport({ scale: 2 });
  const c = document.createElement('canvas');
  c.width = vp.width;
  c.height = vp.height;
  const ctx = c.getContext('2d');
  if (ctx) await page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
  const k = Math.min(1, 1800 / Math.max(c.width, c.height));
  const s = document.createElement('canvas');
  s.width = Math.max(1, Math.round(c.width * k));
  s.height = Math.max(1, Math.round(c.height * k));
  const sctx = s.getContext('2d');
  if (sctx) sctx.drawImage(c, 0, 0, s.width, s.height);
  return new Promise((res, rej) =>
    s.toBlob((b) => (b ? res(b) : rej(new Error('blob'))), 'image/jpeg', 0.9),
  );
}

export function sortAndChainStatements(
  list: BankStatementResult[],
): BankStatementResult[] {
  const sorted = list
    .slice()
    .sort(
      (a, b) =>
        (a.txns[0] ? new Date(a.txns[0].date).getTime() : 0) -
        (b.txns[0] ? new Date(b.txns[0].date).getTime() : 0),
    );
  return sorted.map((r, i) => {
    let carry: BankStatementResult['carry'] = null;
    if (
      i > 0 &&
      r.meta.accountNo &&
      sorted[i - 1].meta.accountNo === r.meta.accountNo
    ) {
      const p = sorted[i - 1];
      carry = {
        ok: Math.abs(p.validation.closing - r.validation.opening) < 0.005,
        prev: p.validation.closing,
        prevName: p.name,
      };
    }
    return { ...r, carry };
  });
}

export async function loadSavedStatements(): Promise<BankStatementResult[]> {
  const rows = await idbGetAll<any>(BANK_DB, BANK_STORE);
  const parsed: BankStatementResult[] = rows.map((r) => ({
    ...r,
    created: r.created ? new Date(r.created) : null,
    meta: {
      ...r.meta,
      printedDate: r.meta?.printedDate ? new Date(r.meta.printedDate) : null,
    },
    txns: (r.txns || []).map((t: any) => ({ ...t, date: new Date(t.date) })),
  }));
  return sortAndChainStatements(parsed);
}

export async function persistStatements(
  list: BankStatementResult[],
): Promise<void> {
  const packed = list.map((r, idx) => ({
    id: idx + 1,
    ...r,
  }));
  await idbReplaceAll(BANK_DB, BANK_STORE, packed);
}

export const bankDisplayName = (id: string): string =>
  id === 'scan'
    ? 'Scanned PDF (read by AI)'
    : BANKS.find((b) => b.id === id)?.name || id;

export const bankShortName = (id: string): string =>
  id === 'scan' ? 'Scanned' : BANKS.find((b) => b.id === id)?.short || 'Bank';

export async function exportBankFile(
  results: BankStatementResult[],
  kind: 'xlsx' | 'csv',
  companyName: string,
  reportTitle: string,
): Promise<string> {
  const allRows = results.flatMap((r) => r.txns);
  const hasBr = allRows.some((t) => t.branchCode || t.branch);
  const head: SheetCell[] = ['No', 'Date'].concat(
    hasBr ? ['Br.', 'Branch'] : [],
    [
      'Type',
      'Detail 1',
      'Detail 2',
      'Detail 3',
      'Debit (RM)',
      'Credit (RM)',
      'Balance (RM)',
      'Category',
      'Check',
    ],
  );
  const txRows: SheetCell[][] = allRows.map((t, i) =>
    ([i + 1, new Date(t.date)] as SheetCell[]).concat(
      hasBr ? [t.branchCode, t.branch] : [],
      [
        t.mnemonic,
        t.details[0] || '',
        t.details[1] || '',
        t.details[2] || '',
        t.debit,
        t.credit,
        t.balance,
        t.category || '',
        t.check || '',
      ],
    ),
  );
  const dCol = hasBr ? 8 : 6;
  const cCol = hasBr ? 9 : 7;
  const sumDeb = round2(allRows.reduce((a, t) => a + t.debit, 0));
  const sumCred = round2(allRows.reduce((a, t) => a + t.credit, 0));
  const colLet = (n: number) => String.fromCharCode(65 + n);
  const nTx = txRows.length + 1;
  const totalTx: SheetCell[] = new Array(head.length).fill('');
  totalTx[hasBr ? 4 : 2] = 'Total';
  totalTx[dCol] = { f: `SUM(${colLet(dCol)}2:${colLet(dCol)}${nTx})`, v: sumDeb };
  totalTx[cCol] = { f: `SUM(${colLet(cCol)}2:${colLet(cCol)}${nTx})`, v: sumCred };

  const last = results[results.length - 1];
  const lastDt = allRows.length
    ? allRows[allRows.length - 1].date
    : new Date();
  const stamp =
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
      new Date(lastDt).getUTCMonth()
    ] +
    '-' +
    new Date(lastDt).getUTCFullYear();
  const bShort = last ? bankShortName(last.bank) : 'Bank';

  if (kind === 'csv') {
    const fn = `${bShort}-Statements_${stamp}.csv`;
    triggerDownload(fn, buildCsv([head, ...txRows, totalTx]));
    return fn;
  }

  // Daily Summary sheet
  const byDay = new Map<string, { d: Date; deb: number; cred: number; cnt: number; end: number }>();
  allRows.forEach((t) => {
    const key = fmtD(new Date(t.date));
    const cur = byDay.get(key) || {
      d: new Date(t.date),
      deb: 0,
      cred: 0,
      cnt: 0,
      end: t.balance,
    };
    cur.deb = round2(cur.deb + t.debit);
    cur.cred = round2(cur.cred + t.credit);
    cur.cnt++;
    cur.end = t.balance;
    byDay.set(key, cur);
  });
  const dailyHead: SheetCell[] = ['Date', 'Transactions', 'Debit (RM)', 'Credit (RM)', 'Closing Balance (RM)'];
  const dailyRows: SheetCell[][] = [...byDay.values()].map((x) => [
    x.d,
    x.cnt,
    x.deb,
    x.cred,
    x.end,
  ]);
  const nDay = dailyRows.length + 1;
  const dailyTotal: SheetCell[] = [
    'Total',
    { f: `SUM(B2:B${nDay})`, v: allRows.length },
    { f: `SUM(C2:C${nDay})`, v: sumDeb },
    { f: `SUM(D2:D${nDay})`, v: sumCred },
    '',
  ];

  // Summary sheet
  const sumRows: SheetCell[][] = [
    [companyName || last?.meta.accountName || 'Company name', ''],
    [reportTitle || 'Bank Statement Conversion', ''],
    ['Report generated', longDateTime(new Date())],
    ['Statements loaded', results.length],
    ['Total transactions', allRows.length],
    ['Total credit (RM)', sumCred],
    ['Total debit (RM)', sumDeb],
    ['', ''],
    ['Category', 'Transactions', 'Debit (RM)', 'Credit (RM)'],
  ];
  const byCat = new Map<string, { n: number; d: number; c: number }>();
  allRows.forEach((t) => {
    const k = t.category || 'Other';
    const o = byCat.get(k) || { n: 0, d: 0, c: 0 };
    o.n++;
    o.d = round2(o.d + t.debit);
    o.c = round2(o.c + t.credit);
    byCat.set(k, o);
  });
  const catStart = sumRows.length + 1;
  [...byCat.entries()].forEach(([k, o]) => {
    sumRows.push([k, o.n, o.d, o.c]);
  });
  sumRows.push([
    'Total',
    { f: `SUM(B${catStart}:B${sumRows.length})`, v: allRows.length },
    { f: `SUM(C${catStart}:C${sumRows.length})`, v: sumDeb },
    { f: `SUM(D${catStart}:D${sumRows.length})`, v: sumCred },
  ]);

  const txWidths = [6, 12].concat(
    hasBr ? [6, 22] : [],
    [22, 26, 24, 24, 14, 14, 15, 18, 22],
  );
  const txFmts: Record<number, string> = {
    1: 'dd/mm/yyyy',
    [dCol]: '#,##0.00',
    [cCol]: '#,##0.00',
    [cCol + 1]: '#,##0.00',
  };

  const specs: ExcelSheetSpec[] = [
    {
      name: 'Transactions',
      rows: [head, ...txRows, totalTx],
      widths: txWidths,
      fmts: txFmts,
      freeze: 1,
      filter: nTx,
      totalRow: true,
    },
    {
      name: 'Daily Summary',
      rows: [dailyHead, ...dailyRows, dailyTotal],
      widths: [14, 14, 16, 16, 20],
      fmts: { 0: 'dd/mm/yyyy', 2: '#,##0.00', 3: '#,##0.00', 4: '#,##0.00' },
      freeze: 1,
      filter: nDay,
      totalRow: true,
    },
    {
      name: 'Summary',
      rows: sumRows,
      widths: [34, 24, 16, 16],
      fmts: { 2: '#,##0.00', 3: '#,##0.00' },
      fmtFrom: 9,
      merges: [
        [0, 0, 0, 1],
        [1, 0, 1, 1],
      ],
      title: [0],
      head: [8],
      boldCol0: true,
      totalRow: true,
    },
  ];

  const fn = `${bShort}-Statements_${stamp}.xlsx`;
  triggerDownload(fn, await buildXlsx(specs));
  return fn;
}
