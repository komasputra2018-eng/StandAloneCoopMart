import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BankStatementResult, BankTxn, CategoryRule } from '../types/app';
import { aiSample } from '../services/ai';
import {
  BANKS,
  BANK_SCAN_PROMPT,
  RULES_DEFAULT,
  bankDisplayName,
  detectBank,
  exportBankFile,
  loadBranches,
  loadRules,
  parseBankRakyat,
  parseMaybank,
  parseScannedPages,
  readBankPdfFile,
  recategorizeStatement,
  recomputeStatement,
  renderPdfPageBlob,
  saveBranches,
  saveRules,
  sortAndChainStatements,
} from '../services/bankLogic';
import {
  fmtD,
  fmtMoney,
  longDate,
  longDateTime,
  lsGet,
  lsSet,
  round2,
} from '../services/storage';
import {
  SortTh,
  cmpDate,
  cmpNum,
  cmpText,
  sortByState,
  toggleSortState,
  type SortState,
} from './TableSort';

interface StatementsTabProps {
  statements: BankStatementResult[];
  setStatements: React.Dispatch<React.SetStateAction<BankStatementResult[]>>;
  aiReady: boolean;
  currency: string;
  logoSrc: string;
  canEdit: boolean;
  canExport: boolean;
  canDelete: boolean;
  onGuardExport: () => boolean;
  onGuardDelete: (detail: string) => boolean;
  onLogData: (action: string, detail: string, status?: 'SUCCESS' | 'WARNING') => void;
  onLogExport: (action: string, detail: string) => void;
  settingsEpoch: number;
}

export const StatementsTab: React.FC<StatementsTabProps> = ({
  statements,
  setStatements,
  aiReady,
  currency,
  logoSrc,
  canEdit,
  canExport,
  canDelete,
  onGuardExport,
  onGuardDelete,
  onLogData,
  onLogExport,
  settingsEpoch,
}) => {
  const [company, setCompany] = useState(() => lsGet('bs_company') || '');
  const [companyTouched, setCompanyTouched] = useState(() => !!lsGet('bs_company'));
  const [reportTitle, setReportTitle] = useState(
    () => lsGet('bs_title') || 'Bank Statement Conversion',
  );
  const [bankChoice, setBankChoice] = useState(() => lsGet('bs_bank') || 'auto');

  const [rules, setRules] = useState<CategoryRule[]>(() => loadRules());
  const [newRK, setNewRK] = useState('');
  const [newRC, setNewRC] = useState('');
  const [ruleMsg, setRuleMsg] = useState('');
  const [resetRulesArmed, setResetRulesArmed] = useState(false);

  const [branchText, setBranchText] = useState(() => loadBranches().join('\n'));
  const [branchMsg, setBranchMsg] = useState('');

  const [status, setStatus] = useState('');
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [balanceView, setBalanceView] = useState<'daily' | 'statement'>('daily');
  const [editingTxns, setEditingTxns] = useState(false);
  const [txnFilter, setTxnFilter] = useState('');
  const [stmtFilter, setStmtFilter] = useState('__ALL__');
  const [showAllRows, setShowAllRows] = useState(false);

  const [ruleSort, setRuleSort] = useState<SortState<'orig' | 'k' | 'c'> | null>(null);
  const [txnSort, setTxnSort] = useState<
    SortState<
      | 'orig'
      | 'date'
      | 'br'
      | 'branch'
      | 'type'
      | 'd1'
      | 'd2'
      | 'debit'
      | 'credit'
      | 'balance'
      | 'category'
      | 'check'
    > | null
  >(null);

  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRules(loadRules());
    setBranchText(loadBranches().join('\n'));
    setCompany(lsGet('bs_company') || '');
    setReportTitle(lsGet('bs_title') || 'Bank Statement Conversion');
    setBankChoice(lsGet('bs_bank') || 'auto');
  }, [settingsEpoch]);

  const applyNewRules = (next: CategoryRule[]) => {
    setRules(next);
    saveRules(next);
    setStatements((prev) => prev.map((r) => recategorizeStatement(r, next)));
  };

  const toIsoDateUtc = (d: Date | string) => {
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return '';
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
      dt.getUTCDate(),
    ).padStart(2, '0')}`;
  };

  const mutateStatement = (
    stmtSig: string,
    mutator: (txns: BankTxn[]) => BankTxn[],
  ) => {
    if (!canEdit) return;
    setStatements((prev) =>
      sortAndChainStatements(
        prev.map((stmt) => {
          if (stmt.sig !== stmtSig) return stmt;
          const nextTxns = mutator(stmt.txns);
          return recomputeStatement({ ...stmt, txns: nextTxns });
        }),
      ),
    );
  };

  const updateTxnField = (
    stmtSig: string,
    txnIdx: number,
    patch: Partial<BankTxn>,
  ) => {
    mutateStatement(stmtSig, (txns) =>
      txns.map((t, i) => (i === txnIdx ? { ...t, ...patch } : t)),
    );
  };

  const deleteTxnRow = (stmtSig: string, txnIdx: number) => {
    if (!canEdit || !onGuardDelete('delete a bank statement transaction row')) return;
    mutateStatement(stmtSig, (txns) => txns.filter((_, i) => i !== txnIdx));
    onLogData('Bank statement row deleted', `Removed transaction row #${txnIdx + 1}`, 'WARNING');
  };

  const addTxnRow = () => {
    if (!canEdit || !statements.length) return;
    const targetSig =
      stmtFilter !== '__ALL__' ? stmtFilter : statements[statements.length - 1].sig;
    const targetStmt = statements.find((s) => s.sig === targetSig) || statements[statements.length - 1];
    const lastTxn = targetStmt.txns[targetStmt.txns.length - 1];
    const baseDate = lastTxn ? new Date(lastTxn.date) : new Date();
    const blank: BankTxn = {
      page: lastTxn?.page || 1,
      dateStr: fmtD(baseDate),
      date: baseDate,
      branchCode: lastTxn?.branchCode || '',
      branch: lastTxn?.branch || '',
      mnemonic: 'MANUAL ENTRY',
      isQR: false,
      debit: 0,
      credit: 0,
      balance: lastTxn ? lastTxn.balance : targetStmt.validation.closing || 0,
      details: ['', ''],
      category: 'Other',
      check: 'OK',
    };
    mutateStatement(targetStmt.sig, (txns) => [...txns, blank]);
    setEditingTxns(true);
    onLogData('Bank statement row added', `Added row to ${targetStmt.name}`);
  };

  const fixExpectedBalance = (stmtSig: string, txnIdx: number) => {
    if (!canEdit) return;
    mutateStatement(stmtSig, (txns) => {
      const target = txns[txnIdx];
      if (!target) return txns;
      const stmt = statements.find((s) => s.sig === stmtSig);
      const prevBal =
        txnIdx > 0
          ? txns[txnIdx - 1].balance
          : stmt?.validation.begBalKnown
            ? stmt.validation.opening
            : null;
      if (prevBal === null) return txns;
      const expected = round2(prevBal + target.credit - target.debit);
      return txns.map((t, i) => (i === txnIdx ? { ...t, balance: expected } : t));
    });
  };

  const handleFiles = async (files: File[]) => {
    const pdfs = files.filter(
      (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf',
    );
    if (!pdfs.length) {
      setStatus('Please choose a PDF file.');
      return;
    }
    setNotice(null);
    const branches = branchText
      .split(/\r?\n/)
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean);

    const added: BankStatementResult[] = [];
    const skipped: string[] = [];

    try {
      for (const f of pdfs) {
        const sig = `${f.name}|${f.size}|${f.lastModified}`;
        if (
          statements.some((x) => x.sig === sig) ||
          added.some((x) => x.sig === sig)
        ) {
          skipped.push(f.name);
          continue;
        }
        const rd = await readBankPdfFile(f, (p, n) =>
          setStatus(`Reading ${f.name} — page ${p} of ${n}…`),
        );
        const detected = detectBank(rd.pages);

        if (
          rd.scanned ||
          bankChoice === 'ai' ||
          (bankChoice === 'auto' && !detected && aiReady)
        ) {
          if (!aiReady) {
            throw new Error(
              `“${f.name}” is a scanned PDF with no text, and AI reading requires GEMINI_API_KEY in Settings > Secrets or a provider on the Setup tab.`,
            );
          }
          setNotice({
            text: `“${f.name}” is being read by AI from page pictures. Check the match cards below before trusting the numbers.`,
            warn: true,
          });
          const pageResults = [];
          for (let p = 1; p <= rd.pdf.numPages; p++) {
            setStatus(
              `AI is reading ${f.name} — page ${p} of ${rd.pdf.numPages}…`,
            );
            const blob = await renderPdfPageBlob(rd.pdf, p);
            pageResults.push(
              await aiSample.json(BANK_SCAN_PROMPT, {
                images: blob,
                modelTier: 'complex',
              }),
            );
          }
          const parsed = parseScannedPages(pageResults, rules);
          if (!parsed.txns.length) {
            throw new Error(`No transactions could be read from “${f.name}”.`);
          }
          const res: BankStatementResult = {
            sig,
            bank: 'scan',
            name: f.name,
            created: rd.created,
            createdSource: rd.createdSource,
            carry: null,
            ...parsed,
          };
          added.push(res);
          onLogData('Statement loaded (AI scan)', `${f.name} · ${res.txns.length} txns`);
          continue;
        }

        let use = bankChoice;
        if (use === 'auto') {
          if (!detected) {
            throw new Error(
              `Could not tell which bank “${f.name}” is from. Choose the bank in the dropdown above and drop the file again.`,
            );
          }
          use = detected;
          setNotice({ text: `Detected: ${bankDisplayName(use)}.` });
        } else if (detected && detected !== use) {
          setNotice({
            text: `This file looks like a ${bankDisplayName(detected)} statement, so it was read as ${bankDisplayName(detected)}.`,
            warn: true,
          });
          use = detected;
        }

        const parsed =
          use === 'bri'
            ? parseBankRakyat(rd.pages, rules, branches)
            : parseMaybank(rd.pages, rules);

        if (!parsed.txns.length) {
          throw new Error(
            `No transactions found in “${f.name}” using the ${bankDisplayName(use)} rules.`,
          );
        }
        const res: BankStatementResult = {
          sig,
          bank: use,
          name: f.name,
          created: rd.created,
          createdSource: rd.createdSource,
          carry: null,
          ...parsed,
        };
        added.push(res);
        onLogData(
          'Statement loaded',
          `${f.name} (${bankDisplayName(use)}) · ${res.txns.length} txns`,
        );
      }

      if (added.length) {
        const merged = sortAndChainStatements([...statements, ...added]);
        setStatements(merged);
        const last = merged[merged.length - 1];
        if (!companyTouched && last?.meta.accountName) {
          setCompany(
            last.meta.accountName
              .replace(/\bBERHA$/i, 'BERHAD')
              .toLowerCase()
              .replace(/(^|[\s(@\/-])([a-z])/g, (_, a, b) => a + b.toUpperCase()),
          );
        }
      }
      setStatus(
        skipped.length ? `Already loaded, skipped: ${skipped.join(', ')}.` : '',
      );
    } catch (e: any) {
      setStatus(e?.message || 'Could not read the PDF.');
    }
  };

  const allTxns = useMemo(
    () =>
      statements.flatMap((r, stmtIdx) =>
        r.txns.map((t, txnIdx) => ({
          ...t,
          source: r.name,
          stmtSig: r.sig,
          stmtIdx,
          txnIdx,
        })),
      ),
    [statements],
  );
  const filteredTxns = useMemo(() => {
    const q = txnFilter.trim().toLowerCase();
    return allTxns.filter((t) => {
      if (stmtFilter !== '__ALL__' && t.stmtSig !== stmtFilter) return false;
      if (!q) return true;
      const hay = `${fmtD(new Date(t.date))} ${t.branchCode} ${t.branch} ${t.mnemonic} ${t.details.join(' ')} ${t.category || ''} ${t.source}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allTxns, stmtFilter, txnFilter]);
  const sortedRules = useMemo(
    () =>
      sortByState(
        rules.map((r, ix) => ({ r, ix })),
        ruleSort,
        {
          orig: (a, b) => a.ix - b.ix,
          k: (a, b) => cmpText(a.r.k, b.r.k),
          c: (a, b) => cmpText(a.r.c, b.r.c),
        },
      ),
    [rules, ruleSort],
  );

  const sortedTxns = useMemo(
    () =>
      sortByState(
        filteredTxns.map((t, origIdx) => ({ t, origIdx })),
        txnSort,
        {
          orig: (a, b) => a.origIdx - b.origIdx,
          date: (a, b) => cmpDate(a.t.date, b.t.date),
          br: (a, b) => cmpText(a.t.branchCode, b.t.branchCode),
          branch: (a, b) => cmpText(a.t.branch, b.t.branch),
          type: (a, b) => cmpText(a.t.mnemonic, b.t.mnemonic),
          d1: (a, b) => cmpText(a.t.details[0], b.t.details[0]),
          d2: (a, b) => cmpText(a.t.details[1], b.t.details[1]),
          debit: (a, b) => cmpNum(a.t.debit, b.t.debit),
          credit: (a, b) => cmpNum(a.t.credit, b.t.credit),
          balance: (a, b) => cmpNum(a.t.balance, b.t.balance),
          category: (a, b) => cmpText(a.t.category, b.t.category),
          check: (a, b) => cmpText(a.t.check, b.t.check),
        },
      ),
    [filteredTxns, txnSort],
  );

  const visibleTxns = useMemo(
    () => (showAllRows ? sortedTxns : sortedTxns.slice(0, 300)),
    [sortedTxns, showAllRows],
  );
  const categoryOptions = useMemo(() => {
    const set = new Set<string>(['Transfer in', 'Transfer out', 'Other']);
    rules.forEach((r) => {
      if (r.c.trim()) set.add(r.c.trim());
    });
    allTxns.forEach((t) => {
      if (t.category?.trim()) set.add(t.category.trim());
    });
    return [...set].sort();
  }, [rules, allTxns]);
  const hasBr = useMemo(
    () => allTxns.some((t) => t.branchCode || t.branch),
    [allTxns],
  );
  const lastStmt = statements[statements.length - 1];

  const balanceChart = useMemo(() => {
    const acctLabel = (r: BankStatementResult) =>
      r.meta.accountNo
        ? `${r.meta.bankPrinted || bankDisplayName(r.bank)} · ${r.meta.accountNo}`
        : r.meta.bankPrinted || bankDisplayName(r.bank);

    const accounts = [...new Set(statements.map(acctLabel))];

    if (balanceView === 'statement') {
      const ordered = [...statements].sort((a, b) => {
        const ta = a.txns.length ? new Date(a.txns[a.txns.length - 1].date).getTime() : 0;
        const tb = b.txns.length ? new Date(b.txns[b.txns.length - 1].date).getTime() : 0;
        return ta - tb;
      });
      const carried: Record<string, number> = {};
      const vals: number[] = [];
      const rows = ordered.map((r, idx) => {
        const key = acctLabel(r);
        carried[key] = r.validation.closing;
        const lastDt = r.txns.length
          ? new Date(r.txns[r.txns.length - 1].date)
          : null;
        const shortName = r.name.replace(/\.pdf$/i, '');
        const label = lastDt
          ? fmtD(lastDt)
          : shortName.slice(0, 16) || `Stmt ${idx + 1}`;
        const entry: Record<string, string | number> = {
          label,
          fullLabel: `${r.name} · ${lastDt ? fmtD(lastDt) : key}`,
          credit: r.validation.sumCredit,
          debit: r.validation.sumDebit,
        };
        let cumulativeTotal = 0;
        accounts.forEach((acc) => {
          if (carried[acc] !== undefined) {
            entry[acc] = Math.round(carried[acc] * 100) / 100;
            cumulativeTotal += carried[acc];
          }
        });
        const roundedTotal = Math.round(cumulativeTotal * 100) / 100;
        if (accounts.length > 1) {
          entry['Cumulative balance'] = roundedTotal;
        }
        vals.push(accounts.length > 1 ? roundedTotal : r.validation.closing);
        return entry;
      });
      const startVal = vals.length ? vals[0] : 0;
      const endVal = vals.length ? vals[vals.length - 1] : 0;
      return {
        accounts,
        seriesKeys:
          accounts.length > 1 ? ['Cumulative balance', ...accounts] : accounts,
        rows,
        min: vals.length ? Math.min(...vals) : 0,
        max: vals.length ? Math.max(...vals) : 0,
        opening: startVal,
        closing: endVal,
        netChange: Math.round((endVal - startVal) * 100) / 100,
        hasNegative: vals.some((v) => v < 0),
      };
    }

    const byDay = new Map<
      string,
      {
        iso: string;
        dateObj: Date;
        balances: Record<string, number>;
        credit: number;
        debit: number;
      }
    >();

    statements.forEach((r) => {
      const key = acctLabel(r);
      r.txns.forEach((t) => {
        const dt = new Date(t.date);
        const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
          dt.getUTCDate(),
        ).padStart(2, '0')}`;
        const cur = byDay.get(iso) || {
          iso,
          dateObj: dt,
          balances: {},
          credit: 0,
          debit: 0,
        };
        cur.balances[key] = t.balance;
        cur.credit += t.credit;
        cur.debit += t.debit;
        byDay.set(iso, cur);
      });
    });

    const sortedDays = [...byDay.values()].sort((a, b) =>
      a.iso.localeCompare(b.iso),
    );
    const carried: Record<string, number> = {};
    const vals: number[] = [];
    const rows = sortedDays.map((d) => {
      accounts.forEach((acc) => {
        if (d.balances[acc] !== undefined) {
          carried[acc] = d.balances[acc];
        }
      });
      const entry: Record<string, string | number> = {
        label: fmtD(d.dateObj).slice(0, 6) + String(d.dateObj.getUTCFullYear()).slice(-2),
        fullLabel: fmtD(d.dateObj),
        credit: Math.round(d.credit * 100) / 100,
        debit: Math.round(d.debit * 100) / 100,
      };
      let cumulativeTotal = 0;
      accounts.forEach((acc) => {
        if (carried[acc] !== undefined) {
          entry[acc] = Math.round(carried[acc] * 100) / 100;
          cumulativeTotal += carried[acc];
        }
      });
      const roundedTotal = Math.round(cumulativeTotal * 100) / 100;
      if (accounts.length > 1) {
        entry['Cumulative balance'] = roundedTotal;
      }
      vals.push(roundedTotal);
      return entry;
    });

    const firstVal = vals.length ? vals[0] : (statements[0]?.validation.opening ?? 0);
    const lastVal = vals.length ? vals[vals.length - 1] : 0;

    return {
      accounts,
      seriesKeys:
        accounts.length > 1 ? ['Cumulative balance', ...accounts] : accounts,
      rows,
      min: vals.length ? Math.min(...vals) : 0,
      max: vals.length ? Math.max(...vals) : 0,
      opening: firstVal,
      closing: lastVal,
      netChange: Math.round((lastVal - firstVal) * 100) / 100,
      hasNegative: vals.some((v) => v < 0),
    };
  }, [statements, balanceView]);

  const handleExport = async (kind: 'xlsx' | 'csv') => {
    if (!onGuardExport()) return;
    if (!statements.length) return;
    const fn = await exportBankFile(statements, kind, company, reportTitle);
    onLogExport(
      `Exported bank statements (${kind.toUpperCase()})`,
      `${fn} · ${allTxns.length} rows`,
    );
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
                setCompanyTouched(true);
                setCompany(e.target.value);
                lsSet('bs_company', e.target.value);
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
                lsSet('bs_title', e.target.value);
              }}
              placeholder="Report title"
              aria-label="Report title"
              className="w-full bg-transparent border-b border-transparent hover:border-white/50 focus:border-white text-white/90 placeholder-white/65 text-sm outline-none py-0.5 mt-0.5"
            />
            <div className="text-xs text-white/75 mt-1">
              {canEdit
                ? 'Click the name or title to edit. Workspace logo can only be changed in Admin & Settings.'
                : 'View-only mode · Uploading statements and editing rules require Admin approval.'}
            </div>
          </div>

          <dl className="grid grid-cols-3 md:grid-cols-1 gap-2 min-w-[210px]">
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">Today</dt>
              <dd className="text-xs font-semibold tabular-nums">
                {longDate(new Date())}
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">
                {lastStmt?.meta.dateLabel || 'Statement printed by bank'}
              </dt>
              <dd className="text-xs font-semibold tabular-nums">
                {lastStmt?.meta.printedDate
                  ? longDate(new Date(lastStmt.meta.printedDate))
                  : lastStmt?.meta.printed || '—'}
              </dd>
            </div>
            <div className="bg-white/15 rounded-lg px-3 py-1.5">
              <dt className="text-[11px] text-white/80">PDF file created</dt>
              <dd className="text-xs font-semibold tabular-nums">
                {lastStmt?.created
                  ? longDateTime(new Date(lastStmt.created))
                  : '—'}
              </dd>
            </div>
          </dl>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto px-4 py-6 pb-16">
        <p className="text-sm text-[var(--muted)] max-w-3xl mb-4">
          Drop the monthly statement PDF from Bank Rakyat or Maybank. Every transaction is read into proper columns, then checked against the totals printed on the statement and the running balance. Text PDFs are read locally inside your browser; scanned PDFs can be read via AI.
        </p>

        {canEdit && (
          <>
        <div className="oh-panel rounded-xl p-4 flex flex-wrap items-center gap-3 mb-4">
          <label htmlFor="b-bank" className="text-sm font-semibold">
            Which bank is the statement from?
          </label>
          <select
            id="b-bank"
            value={bankChoice}
            onChange={(e) => {
              setBankChoice(e.target.value);
              lsSet('bs_bank', e.target.value);
            }}
            className="px-3 py-2 rounded-lg oh-field text-sm min-w-[240px]"
          >
            <option value="auto">Auto-detect (recommended)</option>
            {BANKS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
            <option value="ai">Other bank: read with AI (checks still run)</option>
          </select>
          <span className="text-xs text-[var(--muted)] flex-1 min-w-[240px]">
            “Auto-detect” reads the PDF and picks the right bank automatically.
          </span>
        </div>

        {/* Category rules */}
        <details className="oh-panel rounded-xl px-4 py-3 mb-3">
          <summary className="cursor-pointer text-sm font-semibold">
            Category rules{' '}
            <span className="font-normal text-xs text-[var(--muted)]">
              · {rules.length} rules · decide the Category column
            </span>
          </summary>
          <div className="mt-3 space-y-3">
            <p className="text-xs text-[var(--muted)]">
              Rules are tried from the top. Separate keywords with commas. Write [QR] to match QR transactions (Bank Rakyat QRPAY / Maybank DuitNow QR).
            </p>
            <div className="max-h-60 overflow-auto border border-[var(--line)] rounded-lg">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-[var(--field)] text-[var(--muted)] text-left">
                  <tr>
                    <SortTh label="#" colKey="orig" sort={ruleSort} onSort={(k, d) => setRuleSort((c) => toggleSortState(c, k, d))} variant="light" className="p-2 w-10" />
                    <SortTh label="Keywords (comma between)" colKey="k" sort={ruleSort} onSort={(k, d) => setRuleSort((c) => toggleSortState(c, k, d))} variant="light" className="p-2" />
                    <SortTh label="Category" colKey="c" sort={ruleSort} onSort={(k, d) => setRuleSort((c) => toggleSortState(c, k, d))} variant="light" className="p-2" />
                    <th className="p-2 w-10"></th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRules.map(({ r, ix }) => (
                    <tr key={ix} className="border-t border-[var(--line)]">
                      <td className="p-2 text-[var(--muted)] tabular-nums">{ix + 1}</td>
                      <td className="p-1.5">
                        <input
                          value={r.k}
                          onChange={(e) =>
                            applyNewRules(
                              rules.map((x, i) =>
                                i === ix ? { ...x, k: e.target.value } : x,
                              ),
                            )
                          }
                          className="w-full px-2 py-1 rounded oh-field text-xs"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          value={r.c}
                          onChange={(e) =>
                            applyNewRules(
                              rules.map((x, i) =>
                                i === ix ? { ...x, c: e.target.value } : x,
                              ),
                            )
                          }
                          className="w-full px-2 py-1 rounded oh-field text-xs"
                        />
                      </td>
                      <td className="p-1.5 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            applyNewRules(rules.filter((_, i) => i !== ix))
                          }
                          className="px-2 py-0.5 rounded oh-btn-danger text-xs cursor-pointer"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              <input
                value={newRK}
                onChange={(e) => setNewRK(e.target.value)}
                placeholder="Keywords, e.g. sewa, rental"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
              <input
                value={newRC}
                onChange={(e) => setNewRC(e.target.value)}
                placeholder="Category name, e.g. Rent"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newRK.trim() || !newRC.trim()) {
                    setRuleMsg('Enter both keywords and category.');
                    return;
                  }
                  applyNewRules([
                    ...rules,
                    { k: newRK.trim(), c: newRC.trim() },
                  ]);
                  setNewRK('');
                  setNewRC('');
                  setRuleMsg('Rule added.');
                }}
                className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                Add rule
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!resetRulesArmed) {
                    setResetRulesArmed(true);
                    setTimeout(() => setResetRulesArmed(false), 4000);
                    return;
                  }
                  setResetRulesArmed(false);
                  applyNewRules(RULES_DEFAULT.map((x) => ({ ...x })));
                  setRuleMsg('Reset to starting rules.');
                }}
                className="px-3 py-1.5 rounded-lg oh-btn-danger text-xs cursor-pointer"
              >
                {resetRulesArmed ? 'Click again to confirm' : 'Reset to starting rules'}
              </button>
            </div>
            {ruleMsg && <p className="text-xs text-[var(--muted)]">{ruleMsg}</p>}
          </div>
        </details>

        {/* Bank Rakyat branches */}
        <details className="oh-panel rounded-xl px-4 py-3 mb-4">
          <summary className="cursor-pointer text-sm font-semibold">
            Bank Rakyat branch names{' '}
            <span className="font-normal text-xs text-[var(--muted)]">
              · used to split the branch from the transaction type
            </span>
          </summary>
          <div className="mt-3 space-y-2">
            <textarea
              value={branchText}
              onChange={(e) => setBranchText(e.target.value)}
              rows={3}
              placeholder="One branch name per line, in capitals as printed on the statement."
              className="w-full p-2.5 rounded-lg oh-field text-xs font-mono-num"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const arr = branchText
                    .split(/\r?\n/)
                    .map((x) => x.trim().toUpperCase())
                    .filter(Boolean);
                  saveBranches(arr);
                  setBranchMsg(`Saved ${arr.length} branch name(s).`);
                }}
                className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
              >
                Save branch names
              </button>
              <button
                type="button"
                onClick={() => {
                  setBranchText('');
                  saveBranches([]);
                  setBranchMsg('Cleared branch names.');
                }}
                className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
              >
                Clear
              </button>
            </div>
            {branchMsg && <p className="text-xs text-[var(--muted)]">{branchMsg}</p>}
          </div>
        </details>

        {/* Dropzone */}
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
          aria-label="Choose PDF statement files"
          className={`oh-panel rounded-2xl border-2 border-dashed p-7 text-center cursor-pointer transition-colors ${
            dragOver
              ? 'border-[var(--accent)] bg-[var(--field)]'
              : 'border-[var(--line)] hover:border-[var(--accent)]'
          }`}
        >
          <Upload className="w-6 h-6 mx-auto mb-2 text-[var(--accent)]" />
          <div className="font-semibold text-base">
            Drop PDF here, or click to choose
          </div>
          <div className="text-xs text-[var(--muted)] mt-1">
            You can select more than one PDF of the same bank (e.g. several months) and get one Excel file.
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            onChange={(e) => {
              handleFiles([...(e.target.files || [])]);
              e.target.value = '';
            }}
            hidden
          />
        </div>
          </>
        )}

        {status && <p className="text-sm text-[var(--muted)] mt-3">{status}</p>}
        {notice && (
          <div
            className={`mt-3 p-3 rounded-xl border text-sm ${
              notice.warn
                ? 'border-[var(--warn)] bg-[var(--warnbg)]'
                : 'border-[var(--ok)] bg-[var(--okbg)]'
            }`}
          >
            {notice.text}
          </div>
        )}

        {/* Results */}
        {statements.length > 0 && (
          <div className="mt-6 space-y-4">
            <ul className="text-sm text-[var(--muted)] space-y-1">
              {statements.map((r) => (
                <li key={r.sig}>
                  {r.name} — {r.meta.bankPrinted || bankDisplayName(r.bank)},{' '}
                  {r.txns.length} transactions
                  {r.meta.accountNo ? `, account ${r.meta.accountNo}` : ''}
                </li>
              ))}
            </ul>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {statements.map((r) => {
                const v = r.validation;
                const pre = statements.length > 1 ? `${r.name}: ` : '';
                const cards: {
                  title: string;
                  val: string;
                  state: 'ok' | 'bad' | 'warn';
                  note: string;
                }[] = [
                  {
                    title: `${pre}Credit total`,
                    val: `${currency} ${fmtMoney(v.sumCredit)}`,
                    state:
                      v.creditAmtOK === null
                        ? 'warn'
                        : v.creditAmtOK
                          ? 'ok'
                          : 'bad',
                    note:
                      v.creditAmtOK === null
                        ? 'statement total not found'
                        : `statement says ${currency} ${fmtMoney(v.footer.creditAmt)}`,
                  },
                  {
                    title: `${pre}Debit total`,
                    val: `${currency} ${fmtMoney(v.sumDebit)}`,
                    state:
                      v.debitAmtOK === null
                        ? 'warn'
                        : v.debitAmtOK
                          ? 'ok'
                          : 'bad',
                    note:
                      v.debitAmtOK === null
                        ? 'statement total not found'
                        : `statement says ${currency} ${fmtMoney(v.footer.debitAmt)} (${v.nDebit} rows)`,
                  },
                  {
                    title: `${pre}Running balance`,
                    val: `${currency} ${fmtMoney(v.opening)} → ${fmtMoney(v.closing)}`,
                    state: v.balanceErrors === 0 && v.count > 0 ? 'ok' : 'bad',
                    note:
                      v.balanceErrors === 0
                        ? 'every row = previous + credit − debit'
                        : `${v.balanceErrors} row(s) break the chain`,
                  },
                ];
                if (v.footer.endBal !== undefined) {
                  cards.push({
                    title: `${pre}Ending balance`,
                    val: `${currency} ${fmtMoney(v.closing)}`,
                    state: v.endBalOK ? 'ok' : 'bad',
                    note: `statement says ${currency} ${fmtMoney(v.footer.endBal)}`,
                  });
                }
                if (r.carry) {
                  cards.push({
                    title: `${pre}Opening balance`,
                    val: `${currency} ${fmtMoney(v.opening)}`,
                    state: r.carry.ok ? 'ok' : 'bad',
                    note: r.carry.ok
                      ? `matches closing of ${r.carry.prevName}`
                      : `previous closed at ${currency} ${fmtMoney(r.carry.prev)}`,
                  });
                }
                return cards.map((c, idx) => (
                  <div
                    key={`${r.sig}_${idx}`}
                    className={`oh-panel rounded-xl p-3.5 ${
                      c.state === 'bad'
                        ? 'border-[var(--bad)]'
                        : c.state === 'warn'
                          ? 'border-[var(--warn)]'
                          : ''
                    }`}
                  >
                    <div className="text-xs text-[var(--muted)]">{c.title}</div>
                    <div className="text-base font-semibold tabular-nums mt-0.5">
                      {c.val}
                    </div>
                    <div className="text-xs text-[var(--muted)] mt-1">
                      <span
                        className={`font-semibold ${
                          c.state === 'ok'
                            ? 'text-[var(--ok)]'
                            : c.state === 'bad'
                              ? 'text-[var(--bad)]'
                              : 'text-[var(--warn)]'
                        }`}
                      >
                        {c.state === 'ok'
                          ? 'Matches'
                          : c.state === 'bad'
                            ? 'Does not match'
                            : 'Check'}
                      </span>{' '}
                      · {c.note}
                    </div>
                  </div>
                ));
              })}
            </div>

            {balanceChart.rows.length > 0 && (
              <div className="oh-panel rounded-xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                  <div>
                    <h2 className="font-display text-base font-semibold">
                      Cumulative account balance over time
                    </h2>
                    <div className="text-xs text-[var(--muted)] tabular-nums mt-0.5">
                      Latest {currency} {fmtMoney(balanceChart.closing)} · Net{' '}
                      <span
                        className={
                          balanceChart.netChange >= 0
                            ? 'text-[var(--ok)] font-medium'
                            : 'text-[var(--bad)] font-medium'
                        }
                      >
                        {balanceChart.netChange >= 0 ? '+' : ''}
                        {currency} {fmtMoney(balanceChart.netChange)}
                      </span>{' '}
                      · Low {currency} {fmtMoney(balanceChart.min)} · Peak{' '}
                      {currency} {fmtMoney(balanceChart.max)} ·{' '}
                      {balanceChart.rows.length}{' '}
                      {balanceView === 'daily' ? 'transaction date(s)' : 'statement closing(s)'}
                    </div>
                  </div>
                  <div className="inline-flex border border-[var(--line)] rounded-lg overflow-hidden bg-[var(--field)]">
                    <button
                      type="button"
                      onClick={() => setBalanceView('daily')}
                      className={`px-3 py-1 text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                        balanceView === 'daily'
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      Transaction dates
                    </button>
                    <button
                      type="button"
                      onClick={() => setBalanceView('statement')}
                      className={`px-3 py-1 text-xs font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                        balanceView === 'statement'
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      Closing balances
                    </button>
                  </div>
                </div>

                <div className="w-full h-[270px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={balanceChart.rows}
                      margin={{ top: 8, right: 16, left: 8, bottom: 4 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--line)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: 'var(--muted)', fontSize: 11 }}
                        stroke="var(--line)"
                        minTickGap={24}
                      />
                      <YAxis
                        domain={['auto', 'auto']}
                        tick={{ fill: 'var(--muted)', fontSize: 11 }}
                        stroke="var(--line)"
                        width={76}
                        tickFormatter={(v: number) =>
                          Math.abs(v) >= 1000
                            ? `${(v / 1000).toFixed(1)}k`
                            : String(v)
                        }
                      />
                      {balanceChart.hasNegative && (
                        <ReferenceLine y={0} stroke="var(--bad)" strokeDasharray="4 4" />
                      )}
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || !payload.length) return null;
                          const row = payload[0].payload as Record<string, string | number>;
                          return (
                            <div className="oh-panel rounded-lg p-2.5 text-xs shadow-lg space-y-1">
                              <div className="font-semibold text-[var(--ink)]">
                                {row.fullLabel}
                              </div>
                              {payload.map((entry) => (
                                <div
                                  key={String(entry.dataKey)}
                                  className="flex items-center justify-between gap-4 tabular-nums"
                                >
                                  <span style={{ color: entry.color }}>
                                    {balanceChart.seriesKeys.length > 1
                                      ? String(entry.name)
                                      : 'Closing balance'}
                                  </span>
                                  <span className="font-semibold">
                                    {currency} {fmtMoney(Number(entry.value))}
                                  </span>
                                </div>
                              ))}
                              <div className="pt-1 border-t border-[var(--line)] text-[11px] text-[var(--muted)] tabular-nums flex gap-3">
                                <span>
                                  In: {currency} {fmtMoney(Number(row.credit || 0))}
                                </span>
                                <span>
                                  Out: {currency} {fmtMoney(Number(row.debit || 0))}
                                </span>
                              </div>
                            </div>
                          );
                        }}
                      />
                      {balanceChart.seriesKeys.length > 1 && (
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                      )}
                      {balanceChart.seriesKeys.map((seriesKey, idx) => {
                        const palette = [
                          'var(--accent)',
                          '#d97706',
                          '#2563eb',
                          '#9333ea',
                          '#059669',
                        ];
                        const isTotal = seriesKey === 'Cumulative balance';
                        return (
                          <Line
                            key={seriesKey}
                            type="monotone"
                            dataKey={seriesKey}
                            name={seriesKey}
                            stroke={palette[idx % palette.length]}
                            strokeWidth={isTotal || balanceChart.seriesKeys.length === 1 ? 2.5 : 1.75}
                            strokeDasharray={
                              balanceChart.seriesKeys.length > 1 && !isTotal
                                ? '4 2'
                                : undefined
                            }
                            dot={balanceChart.rows.length <= 35 ? { r: 3 } : false}
                            activeDot={{ r: 5 }}
                            connectNulls
                          />
                        );
                      })}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="button"
                disabled={!canExport}
                onClick={() => handleExport('xlsx')}
                className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer"
              >
                Download Excel (.xlsx)
              </button>
              <button
                type="button"
                disabled={!canExport}
                onClick={() => handleExport('csv')}
                className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
              >
                Download CSV
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setEditingTxns((v) => !v)}
                  className={`px-3.5 py-2 rounded-lg text-sm cursor-pointer ${
                    editingTxns ? 'oh-btn-primary' : 'oh-btn-alt'
                  }`}
                >
                  {editingTxns ? 'Done editing' : 'Edit & verify rows'}
                </button>
              )}
              {editingTxns && canEdit && (
                <button
                  type="button"
                  onClick={addTxnRow}
                  className="px-3 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
                >
                  + Add row
                </button>
              )}
              <button
                type="button"
                disabled={!canDelete}
                onClick={() => {
                  if (!onGuardDelete('clear bank statements')) return;
                  const n = statements.length;
                  setStatements([]);
                  setStatus('');
                  onLogData(
                    'Cleared bank statements',
                    `${n} statement(s) cleared`,
                    'WARNING',
                  );
                }}
                className="px-3 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
              >
                Clear loaded statements
              </button>
              <span className="text-xs text-[var(--muted)] ml-auto tabular-nums">
                {filteredTxns.length === allTxns.length
                  ? `${allTxns.length} rows`
                  : `${filteredTxns.length} of ${allTxns.length} rows`}
              </span>
            </div>

            <div className="oh-panel rounded-xl p-3 flex flex-wrap items-center gap-2.5 text-xs">
              <input
                type="search"
                value={txnFilter}
                onChange={(e) => setTxnFilter(e.target.value)}
                placeholder="Search description, branch, category, date…"
                className="flex-1 min-w-[210px] px-2.5 py-1.5 rounded-lg oh-field text-xs"
              />
              {statements.length > 1 && (
                <select
                  value={stmtFilter}
                  onChange={(e) => setStmtFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg oh-field text-xs max-w-[240px]"
                >
                  <option value="__ALL__">All statements ({statements.length})</option>
                  {statements.map((s) => (
                    <option key={s.sig} value={s.sig}>
                      {s.name} ({s.txns.length})
                    </option>
                  ))}
                </select>
              )}
              {filteredTxns.length > 300 && (
                <button
                  type="button"
                  onClick={() => setShowAllRows((v) => !v)}
                  className="px-2.5 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                >
                  {showAllRows
                    ? 'Show first 300'
                    : `Show all ${filteredTxns.length}`}
                </button>
              )}
              {editingTxns && canEdit && (
                <span className="text-[var(--muted)]">
                  Changes recalculate totals, running balance checks, the cumulative chart, and save to Cloud.
                </span>
              )}
            </div>

            <datalist id="bs-cat-list">
              {categoryOptions.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>

            <div className="oh-panel rounded-xl overflow-hidden">
              <div className="overflow-auto max-h-[560px]">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 z-10 bg-[var(--accent2)] text-white text-left">
                    <tr>
                      <SortTh label="No" colKey="orig" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      <SortTh label="Date" colKey="date" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      {hasBr && (
                        <>
                          <SortTh label="Br." colKey="br" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                          <SortTh label="Branch" colKey="branch" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                        </>
                      )}
                      <SortTh label="Type" colKey="type" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      <SortTh label="Detail 1" colKey="d1" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      <SortTh label="Detail 2" colKey="d2" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      <SortTh label="Debit" colKey="debit" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                      <SortTh label="Credit" colKey="credit" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                      <SortTh label="Balance" colKey="balance" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} defaultDir="desc" align="right" className="py-2 px-2.5" />
                      <SortTh label="Category" colKey="category" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      <SortTh label="Check" colKey="check" sort={txnSort} onSort={(k, d) => setTxnSort((c) => toggleSortState(c, k, d))} className="py-2 px-2.5" />
                      {editingTxns && canEdit && <th className="py-2 px-2" />}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTxns.map(({ t, origIdx }) => {
                      const isMismatch = /mismatch/.test(t.check || '');
                      return (
                        <tr
                          key={`${t.stmtSig}_${t.txnIdx}`}
                          className={`border-b border-[var(--line)] ${
                            isMismatch ? 'bg-[var(--badbg)]' : ''
                          }`}
                        >
                          <td className="py-1.5 px-2.5 text-[var(--muted)]">{origIdx + 1}</td>
                          <td className="py-1.5 px-2.5 font-mono-num whitespace-nowrap">
                            {editingTxns && canEdit ? (
                              <input
                                type="date"
                                value={toIsoDateUtc(t.date)}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (!v) return;
                                  const [y, m, d] = v.split('-').map(Number);
                                  const dt = new Date(Date.UTC(y, m - 1, d));
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    date: dt,
                                    dateStr: fmtD(dt),
                                  });
                                }}
                                className="px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              fmtD(new Date(t.date))
                            )}
                          </td>
                          {hasBr && (
                            <>
                              <td className="py-1.5 px-2.5">
                                {editingTxns && canEdit ? (
                                  <input
                                    type="text"
                                    value={t.branchCode}
                                    onChange={(e) =>
                                      updateTxnField(t.stmtSig, t.txnIdx, {
                                        branchCode: e.target.value,
                                      })
                                    }
                                    className="w-14 px-1.5 py-0.5 rounded oh-field text-xs"
                                  />
                                ) : (
                                  t.branchCode
                                )}
                              </td>
                              <td className="py-1.5 px-2.5">
                                {editingTxns && canEdit ? (
                                  <input
                                    type="text"
                                    value={t.branch}
                                    onChange={(e) =>
                                      updateTxnField(t.stmtSig, t.txnIdx, {
                                        branch: e.target.value,
                                      })
                                    }
                                    className="w-28 px-1.5 py-0.5 rounded oh-field text-xs"
                                  />
                                ) : (
                                  t.branch
                                )}
                              </td>
                            </>
                          )}
                          <td className="py-1.5 px-2.5">
                            {editingTxns && canEdit ? (
                              <input
                                type="text"
                                value={t.mnemonic}
                                onChange={(e) =>
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    mnemonic: e.target.value,
                                  })
                                }
                                className="w-32 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              t.mnemonic
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {editingTxns && canEdit ? (
                              <input
                                type="text"
                                value={t.details[0] || ''}
                                onChange={(e) => {
                                  const nextDetails = [...(t.details || [])];
                                  nextDetails[0] = e.target.value;
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    details: nextDetails,
                                    isQR: /QR/i.test(
                                      `${t.mnemonic} ${nextDetails.join(' ')}`,
                                    ),
                                  });
                                }}
                                className="w-36 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              t.details[0] || ''
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {editingTxns && canEdit ? (
                              <input
                                type="text"
                                value={t.details[1] || ''}
                                onChange={(e) => {
                                  const nextDetails = [...(t.details || [])];
                                  if (nextDetails.length === 0) nextDetails.push('');
                                  nextDetails[1] = e.target.value;
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    details: nextDetails,
                                    isQR: /QR/i.test(
                                      `${t.mnemonic} ${nextDetails.join(' ')}`,
                                    ),
                                  });
                                }}
                                className="w-36 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              t.details[1] || ''
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right">
                            {editingTxns && canEdit ? (
                              <input
                                type="number"
                                step="0.01"
                                value={t.debit}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    debit: Number.isFinite(v) ? round2(v) : 0,
                                  });
                                }}
                                className="w-24 px-1.5 py-0.5 rounded oh-field text-xs text-right"
                              />
                            ) : (
                              fmtMoney(t.debit)
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right">
                            {editingTxns && canEdit ? (
                              <input
                                type="number"
                                step="0.01"
                                value={t.credit}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    credit: Number.isFinite(v) ? round2(v) : 0,
                                  });
                                }}
                                className="w-24 px-1.5 py-0.5 rounded oh-field text-xs text-right"
                              />
                            ) : (
                              fmtMoney(t.credit)
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-semibold">
                            {editingTxns && canEdit ? (
                              <input
                                type="number"
                                step="0.01"
                                value={t.balance}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    balance: Number.isFinite(v) ? round2(v) : 0,
                                  });
                                }}
                                className="w-24 px-1.5 py-0.5 rounded oh-field text-xs text-right font-semibold"
                              />
                            ) : (
                              fmtMoney(t.balance)
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {editingTxns && canEdit ? (
                              <input
                                type="text"
                                list="bs-cat-list"
                                value={t.category || ''}
                                onChange={(e) =>
                                  updateTxnField(t.stmtSig, t.txnIdx, {
                                    category: e.target.value,
                                  })
                                }
                                className="w-28 px-1.5 py-0.5 rounded oh-field text-xs"
                              />
                            ) : (
                              t.category
                            )}
                          </td>
                          <td className="py-1.5 px-2.5">
                            <div className="flex items-center gap-1.5">
                              <span>{t.check}</span>
                              {editingTxns && canEdit && isMismatch && (
                                <button
                                  type="button"
                                  onClick={() => fixExpectedBalance(t.stmtSig, t.txnIdx)}
                                  className="px-1.5 py-0.5 rounded oh-btn-alt text-[10px] cursor-pointer whitespace-nowrap"
                                  title="Set balance to expected running balance"
                                >
                                  Fix bal
                                </button>
                              )}
                            </div>
                          </td>
                          {editingTxns && canEdit && (
                            <td className="py-1.5 px-2 text-right">
                              <button
                                type="button"
                                disabled={!canDelete}
                                onClick={() => deleteTxnRow(t.stmtSig, t.txnIdx)}
                                className="px-1.5 py-0.5 rounded oh-btn-danger text-[11px] cursor-pointer"
                                title="Delete row"
                              >
                                ×
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
