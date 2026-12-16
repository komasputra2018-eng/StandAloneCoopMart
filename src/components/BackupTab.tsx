import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  Database,
  Download,
  HardDrive,
  Loader2,
  Upload,
} from 'lucide-react';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  downloadLocalSqliteDbBlob,
  exportFullDatabaseBackup,
  importFullDatabaseBackup,
  pullCloudFirestoreToLocalSqlite,
  pushLocalSqliteToCloudFirestore,
  type AppMode,
} from '../services/api';
import { lsGet, lsSet, triggerDownload } from '../services/storage';

export interface BackupDbStats {
  products: number;
  receipts: number;
  statements: number;
  sales: number;
  archives: number;
}

interface BackupTabProps {
  embedded?: boolean;
  appMode?: AppMode;
  dbStats?: BackupDbStats;
  onSettingsRestored: () => void;
  onWorkspaceImported?: () => Promise<void> | void;
  onNotify?: (msg: string, tone?: 'ok' | 'bad') => void;
  onLog: (cat: 'EXPORT' | 'DATA', action: string, detail: string) => void;
}

const BACKUP_KEYS = [
  'oh_logo_v1',
  'rc_brands',
  'rc_brands_dismissed',
  'rc_memory',
  'rc_company',
  'rc_title',
  'rc_logo',
  'bs_rules',
  'bs_branches',
  'bs_company',
  'bs_title',
  'bs_logo',
  'bs_bank',
  'vm_map_v1',
];

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const BackupTab: React.FC<BackupTabProps> = ({
  embedded = false,
  appMode = 'online',
  dbStats,
  onSettingsRestored,
  onWorkspaceImported,
  onNotify,
  onLog,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const transferFileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState('');

  // Full Database Backup & Restore state (Online Cloud Firestore & Local SQLite)
  const [transferMsg, setTransferMsg] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [pendingReplacePkg, setPendingReplacePkg] = useState<{
    filename: string;
    payload: unknown;
    preview: BackupDbStats;
  } | null>(null);
  const [preReplaceBackup, setPreReplaceBackup] = useState(true);

  // Online Cloud Sync state (Local SQLite <-> Cloud Firestore)
  const [cloudUser, setCloudUser] = useState<User | null>(() => auth.currentUser);
  const [cloudSyncMode, setCloudSyncMode] = useState<'merge' | 'overwrite'>('merge');
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudMsg, setCloudMsg] = useState('');
  const [confirmCloudOp, setConfirmCloudOp] = useState<'push' | 'pull' | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setCloudUser(u));
    return () => unsub();
  }, []);

  const handleExportSettingsOnly = () => {
    const data: Record<string, string> = {};
    BACKUP_KEYS.forEach((k) => {
      const v = lsGet(k);
      if (v != null) data[k] = v;
    });
    const payload = {
      app: 'Co-op Mart Back-Office',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: data,
    };
    const fn = `Co-op-Mart-Browser-Settings_${new Date().toISOString().slice(0, 10)}.json`;
    triggerDownload(fn, JSON.stringify(payload, null, 2));
    setMsg(`Saved ${Object.keys(data).length} browser cache entries to ${fn}.`);
    onLog('EXPORT', 'Saved browser settings backup', fn);
  };

  const handleImportSettingsOnly = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      if (parsed?.format === 'coop-mart-workspace-transfer') {
        setMsg(
          'That is a Full Database Backup file — please use the "Restore Full Database (.json)" button in the top panel.',
        );
        return;
      }
      const settings = parsed?.settings;
      if (!settings || typeof settings !== 'object') {
        setMsg('This file does not look like a valid browser settings backup.');
        return;
      }
      let count = 0;
      BACKUP_KEYS.forEach((k) => {
        if (typeof settings[k] === 'string') {
          lsSet(k, settings[k]);
          count++;
        }
      });
      onSettingsRestored();
      setMsg(`Loaded ${count} browser cache entries from ${f.name}.`);
      onLog('DATA', 'Restored browser settings backup', `${f.name} (${count} keys)`);
    } catch {
      setMsg('Could not read that JSON file.');
    }
  };

  const handleExportFullDatabase = async () => {
    setTransferBusy(true);
    setTransferMsg('');
    try {
      const pkg = await exportFullDatabaseBackup();
      const prefix =
        appMode === 'local' ? 'Co-op-Mart-LocalDB-Backup' : 'Co-op-Mart-CloudDB-Backup';
      const fn = `${prefix}_${new Date().toISOString().slice(0, 10)}.json`;
      triggerDownload(fn, JSON.stringify(pkg, null, 2));
      const summary = `${pkg.products.length} products, ${pkg.receipts.length} receipts, ${pkg.statements.length} statements, ${pkg.vending.sales.length} POS sales, ${pkg.archives.length} archives`;
      setTransferMsg(`Exported full database backup (${summary}) to ${fn}.`);
      onNotify?.('Full database backup exported.', 'ok');
      if (appMode === 'local') {
        onLog('EXPORT', 'Exported full database backup', `${fn} (${summary})`);
      }
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Failed to export database backup.';
      setTransferMsg(m);
      onNotify?.(m, 'bad');
    } finally {
      setTransferBusy(false);
    }
  };

  const handleDownloadSqliteSnapshot = async () => {
    setTransferBusy(true);
    setTransferMsg('');
    try {
      const { blob, filename } = await downloadLocalSqliteDbBlob();
      downloadBlob(filename, blob);
      setTransferMsg(`Downloaded standalone SQLite snapshot: ${filename}.`);
      onNotify?.('SQLite database snapshot downloaded.', 'ok');
      onLog('EXPORT', 'Downloaded SQLite snapshot', filename);
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Failed to download SQLite snapshot.';
      setTransferMsg(m);
      onNotify?.(m, 'bad');
    } finally {
      setTransferBusy(false);
    }
  };

  const executeDatabaseRestore = async (
    payload: unknown,
    mode: 'merge' | 'replace',
    filename: string,
  ) => {
    setTransferBusy(true);
    setTransferMsg('');
    try {
      const res = await importFullDatabaseBackup(payload, mode);
      await onWorkspaceImported?.();
      const info = `${res.summary.products} products, ${res.summary.receipts} receipts, ${res.summary.statements} statements, ${res.summary.sales} POS sales, ${res.summary.archives} archives`;
      const targetLabel = appMode === 'local' ? 'Local SQLite database' : 'Cloud Firestore database';
      setTransferMsg(
        `${mode === 'replace' ? `Replaced ${targetLabel}` : `Merged into ${targetLabel}`} from ${filename} (${info}).`,
      );
      onNotify?.(`Database backup restored into ${targetLabel}.`, 'ok');
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Failed to restore database backup.';
      setTransferMsg(m);
      onNotify?.(m, 'bad');
    } finally {
      setTransferBusy(false);
    }
  };

  const handlePickDatabaseRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setTransferMsg('');
    try {
      const parsed = JSON.parse(await f.text());
      if (parsed?.format !== 'coop-mart-workspace-transfer') {
        if (parsed?.settings) {
          setTransferMsg(
            'This is a browser-settings-only JSON file. Use the "Browser Cache Settings" panel below, or select a Full Database Backup file.',
          );
          return;
        }
        setTransferMsg('This file is not a valid Co-op Mart full database backup.');
        return;
      }
      if (importMode === 'replace') {
        const preview: BackupDbStats = {
          products: Array.isArray(parsed?.products) ? parsed.products.length : 0,
          receipts: Array.isArray(parsed?.receipts) ? parsed.receipts.length : 0,
          statements: Array.isArray(parsed?.statements) ? parsed.statements.length : 0,
          sales: Array.isArray(parsed?.vending?.sales) ? parsed.vending.sales.length : 0,
          archives: Array.isArray(parsed?.archives) ? parsed.archives.length : 0,
        };
        setPreReplaceBackup(true);
        setPendingReplacePkg({ filename: f.name, payload: parsed, preview });
        return;
      }
      await executeDatabaseRestore(parsed, 'merge', f.name);
    } catch {
      setTransferMsg('Could not read that database backup JSON file.');
    }
  };

  const handleCloudGoogleSignIn = async () => {
    setCloudMsg('');
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Google Sign-In failed.';
      setCloudMsg(m);
    }
  };

  const executePushCloud = async () => {
    setCloudBusy(true);
    setCloudMsg('');
    try {
      const res = await pushLocalSqliteToCloudFirestore(cloudSyncMode);
      setCloudMsg(
        `Pushed to Cloud Firestore (${cloudSyncMode}): ${res.products} products, ${res.receipts} receipts, ${res.statements} statements, ${res.sales} POS sales.`,
      );
      onNotify?.('Local SQLite data pushed to Cloud Firestore.', 'ok');
      onLog(
        'DATA',
        `Cloud sync push (${cloudSyncMode})`,
        `Pushed ${res.receipts} receipts, ${res.sales} sales`,
      );
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Cloud push failed.';
      setCloudMsg(m);
      onNotify?.(m, 'bad');
    } finally {
      setCloudBusy(false);
      setConfirmCloudOp(null);
    }
  };

  const executePullCloud = async () => {
    setCloudBusy(true);
    setCloudMsg('');
    try {
      const targetMode = cloudSyncMode === 'overwrite' ? 'replace' : 'merge';
      const res = await pullCloudFirestoreToLocalSqlite(targetMode);
      await onWorkspaceImported?.();
      setCloudMsg(
        `Pulled from Cloud Firestore (${cloudSyncMode}): ${res.summary.products} products, ${res.summary.receipts} receipts, ${res.summary.statements} statements, ${res.summary.sales} POS sales.`,
      );
      onNotify?.('Cloud Firestore data pulled into local SQLite.', 'ok');
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Cloud pull failed.';
      setCloudMsg(m);
      onNotify?.(m, 'bad');
    } finally {
      setCloudBusy(false);
      setConfirmCloudOp(null);
    }
  };

  const activeDbLabel = appMode === 'local' ? 'Local PC SQLite' : 'Cloud Firestore';

  const body = (
    <div className={embedded ? 'space-y-5' : 'max-w-[1100px] mx-auto px-4 py-6 pb-16 space-y-5'}>
      {/* Full Database Backup & Restore (BOTH Online Cloud & Local PC SQLite) */}
      <div className="oh-panel rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              {appMode === 'local' ? (
                <HardDrive className="w-4 h-4 text-[var(--accent)]" />
              ) : (
                <Database className="w-4 h-4 text-[var(--accent)]" />
              )}
              <span>
                Full Database Backup &amp; Restore ({activeDbLabel})
              </span>
            </h2>
            <p className="text-xs text-[var(--muted)] mt-1 max-w-3xl">
              Exports and restores your entire {activeDbLabel} database: <strong>Master Products &amp; Stock Adjustments</strong>, <strong>Supplier Receipts</strong>, <strong>Bank Statements</strong>, <strong>POS Sales &amp; Z-Reads</strong>, <strong>Report Rules &amp; Monthly Expenses</strong>, <strong>Historical Archives</strong>, and <strong>Workspace Config</strong>. The exported <code>.json</code> file works interchangeably between Cloud Mode and Local PC SQLite Mode while keeping login credentials separate.
            </p>
          </div>
        </div>

        {dbStats && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] px-3 py-2">
              <div className="text-[11px] text-[var(--muted)]">Products &amp; Stock</div>
              <div className="font-mono font-semibold text-sm">{dbStats.products}</div>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] px-3 py-2">
              <div className="text-[11px] text-[var(--muted)]">Receipts</div>
              <div className="font-mono font-semibold text-sm">{dbStats.receipts}</div>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] px-3 py-2">
              <div className="text-[11px] text-[var(--muted)]">Bank Statements</div>
              <div className="font-mono font-semibold text-sm">{dbStats.statements}</div>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] px-3 py-2">
              <div className="text-[11px] text-[var(--muted)]">POS Sales Rows</div>
              <div className="font-mono font-semibold text-sm">{dbStats.sales}</div>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] px-3 py-2">
              <div className="text-[11px] text-[var(--muted)]">Report Archives</div>
              <div className="font-mono font-semibold text-sm">{dbStats.archives}</div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={transferBusy}
            onClick={handleExportFullDatabase}
            className="px-4 py-2 rounded-lg oh-btn-primary text-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {transferBusy ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>Export Full Database Backup (.json)</span>
          </button>

          {appMode === 'local' && (
            <button
              type="button"
              disabled={transferBusy}
              onClick={handleDownloadSqliteSnapshot}
              className="px-4 py-2 rounded-lg oh-btn-alt text-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Database className="w-4 h-4" />
              <span>Download Raw SQLite Snapshot (.db)</span>
            </button>
          )}
        </div>

        <div className="pt-3 border-t border-[var(--line)] space-y-3">
          <div className="text-xs font-semibold text-[var(--ink)]">
            Restore or Merge Full Database Backup (.json) into {activeDbLabel}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex border border-[var(--line)] rounded-lg overflow-hidden bg-[var(--field)]">
              <button
                type="button"
                onClick={() => setImportMode('merge')}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  importMode === 'merge'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Add &amp; Merge (Safe)
              </button>
              <button
                type="button"
                onClick={() => setImportMode('replace')}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  importMode === 'replace'
                    ? 'bg-[var(--bad)] text-white'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Replace Entire Database
              </button>
            </div>
            <button
              type="button"
              disabled={transferBusy}
              onClick={() => transferFileRef.current?.click()}
              className="px-4 py-2 rounded-lg oh-btn-alt text-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {transferBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              <span>Restore Full Database (.json)…</span>
            </button>
            <input
              ref={transferFileRef}
              type="file"
              accept="application/json,.json"
              onChange={handlePickDatabaseRestore}
              hidden
            />
          </div>
          <p className="text-[11px] text-[var(--muted)]">
            {importMode === 'merge'
              ? `Add & Merge safely adds new products, receipts, statements, POS sales, Z-reads, report rules, and archives into ${activeDbLabel} without deleting existing records.`
              : `Replace Entire Database overwrites all business records in ${activeDbLabel} (products, stock, receipts, bank statements, POS sales, report rules, and archives) with the backup file. User login accounts remain untouched.`}
          </p>

          {pendingReplacePkg && (
            <div className="rounded-xl border border-[var(--bad)] bg-[var(--badbg)] p-4 space-y-3 text-xs">
              <div className="font-semibold text-[var(--bad)] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Confirm Replace {activeDbLabel} Database ({pendingReplacePkg.filename})
                </span>
              </div>
              <p className="text-[var(--ink)] leading-relaxed">
                This will overwrite products, stock adjustments, receipts, bank statements, POS sales, daily Z-Reads, report rules, and archives in {activeDbLabel}. User login accounts and passwords remain untouched.
              </p>
              <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2 text-[11px] text-[var(--ink)]">
                <strong>Backup file preview:</strong> {pendingReplacePkg.preview.products} products •{' '}
                {pendingReplacePkg.preview.receipts} receipts • {pendingReplacePkg.preview.statements}{' '}
                statements • {pendingReplacePkg.preview.sales} POS sales •{' '}
                {pendingReplacePkg.preview.archives} archives
              </div>
              <label className="flex items-center gap-2 text-[var(--ink)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={preReplaceBackup}
                  onChange={(e) => setPreReplaceBackup(e.target.checked)}
                />
                <span>
                  Download a safety backup of the current {activeDbLabel} data before replacing (recommended)
                </span>
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={transferBusy}
                  onClick={async () => {
                    const pending = pendingReplacePkg;
                    const shouldSafetyBackup = preReplaceBackup;
                    setPendingReplacePkg(null);
                    if (shouldSafetyBackup) {
                      try {
                        setTransferBusy(true);
                        const cur = await exportFullDatabaseBackup();
                        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                        triggerDownload(
                          `Co-op-Mart-SafetyBackup-Before-Replace_${stamp}.json`,
                          JSON.stringify(cur, null, 2),
                        );
                      } catch (err: unknown) {
                        setTransferBusy(false);
                        const m =
                          err instanceof Error
                            ? err.message
                            : 'Safety backup failed — replace cancelled to protect your data.';
                        setTransferMsg(m);
                        onNotify?.(m, 'bad');
                        return;
                      }
                    }
                    await executeDatabaseRestore(pending.payload, 'replace', pending.filename);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[var(--bad)] text-white font-semibold cursor-pointer"
                >
                  Yes, Replace Database
                </button>
                <button
                  type="button"
                  onClick={() => setPendingReplacePkg(null)}
                  className="px-3 py-1.5 rounded-lg oh-btn-alt cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {transferMsg && <p className="text-xs text-[var(--ink)]">{transferMsg}</p>}
        </div>
      </div>

      {/* Online Cloud Sync Bridge (Local PC SQLite <-> Cloud Firestore) */}
      {appMode === 'local' && (
        <div className="oh-panel rounded-xl p-5 space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <Cloud className="w-4 h-4 text-[var(--accent)]" />
              <span>Online Cloud Sync (Local SQLite ↔ Cloud Firestore)</span>
            </h2>
            <p className="text-xs text-[var(--muted)] mt-1 max-w-3xl">
              When internet is available, sign in with your Google Cloud account here to push your local SQLite records up to Cloud Firestore or pull Cloud Firestore records down to this PC—while keeping Local PC Mode active.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--line)] bg-[var(--field)] p-3 text-xs">
            <div>
              {cloudUser ? (
                <span>
                  Signed in for Cloud Sync as{' '}
                  <strong className="text-[var(--ink)]">{cloudUser.email}</strong>
                </span>
              ) : (
                <span className="text-[var(--muted)]">
                  Not signed in to Google Cloud Sync yet.
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {!cloudUser ? (
                <button
                  type="button"
                  onClick={handleCloudGoogleSignIn}
                  className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
                >
                  Sign in with Google for Sync
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => signOut(auth).catch(() => {})}
                  className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer"
                >
                  Sign out Cloud Sync
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex border border-[var(--line)] rounded-lg overflow-hidden bg-[var(--field)]">
              <button
                type="button"
                onClick={() => setCloudSyncMode('merge')}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  cloudSyncMode === 'merge'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Merge (Add New Items)
              </button>
              <button
                type="button"
                onClick={() => setCloudSyncMode('overwrite')}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  cloudSyncMode === 'overwrite'
                    ? 'bg-[var(--bad)] text-white'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Overwrite Target
              </button>
            </div>

            <button
              type="button"
              disabled={!cloudUser || cloudBusy}
              onClick={() => {
                if (cloudSyncMode === 'overwrite') setConfirmCloudOp('push');
                else void executePushCloud();
              }}
              className="px-4 py-2 rounded-lg oh-btn-primary text-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {cloudBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ArrowUpFromLine className="w-4 h-4" />
              )}
              <span>Push This PC → Cloud</span>
            </button>

            <button
              type="button"
              disabled={!cloudUser || cloudBusy}
              onClick={() => {
                if (cloudSyncMode === 'overwrite') setConfirmCloudOp('pull');
                else void executePullCloud();
              }}
              className="px-4 py-2 rounded-lg oh-btn-alt text-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {cloudBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ArrowDownToLine className="w-4 h-4" />
              )}
              <span>Pull Cloud → This PC</span>
            </button>
          </div>

          {confirmCloudOp && (
            <div className="rounded-xl border border-[var(--bad)] bg-[var(--badbg)] p-4 space-y-2.5 text-xs">
              <div className="font-semibold text-[var(--bad)] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                <span>
                  {confirmCloudOp === 'push'
                    ? 'Confirm Overwrite Cloud Firestore with This PC'
                    : 'Confirm Overwrite This PC with Cloud Firestore'}
                </span>
              </div>
              <p className="text-[var(--ink)]">
                {confirmCloudOp === 'push'
                  ? 'Overwrite mode replaces Cloud receipts, statements, POS sales, templates, Z-Reads, and settings with the data on this PC.'
                  : 'Overwrite mode replaces local receipts, statements, POS sales, product catalog, Z-Reads, and workspace settings on this PC with Cloud data (local login passwords stay intact).'}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={cloudBusy}
                  onClick={() =>
                    confirmCloudOp === 'push' ? void executePushCloud() : void executePullCloud()
                  }
                  className="px-3 py-1.5 rounded-lg bg-[var(--bad)] text-white font-semibold cursor-pointer"
                >
                  Confirm Overwrite
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmCloudOp(null)}
                  className="px-3 py-1.5 rounded-lg oh-btn-alt cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {cloudMsg && <p className="text-xs text-[var(--ink)]">{cloudMsg}</p>}
        </div>
      )}

      {/* Browser Cache Settings Backup (Quick JSON) */}
      <div className="oh-panel rounded-xl p-5 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold">
            Browser Cache Settings (.json)
          </h2>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            Optional lightweight backup for browser-local lookup rules only (brand aliases, OCR memory, and statement branch labels). For all database records (products, stock, receipts, bank statements, POS sales, and reports), use the <strong>Full Database Backup &amp; Restore</strong> panel above.
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleExportSettingsOnly}
            className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
          >
            Save browser settings (.json)
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
          >
            Load browser settings (.json)
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportSettingsOnly}
            hidden
          />
        </div>

        {msg && <p className="text-sm text-[var(--muted)] mt-2">{msg}</p>}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1100px] mx-auto">
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Backup &amp; Restore
          </h1>
          <p className="text-sm text-white/90 mt-1 max-w-2xl">
            Export or restore full database backups (products, stock, receipts, bank statements, POS sales, and archives), transfer between PCs, or sync with Cloud Firestore.
          </p>
        </div>
      </header>
      {body}
    </section>
  );
};
