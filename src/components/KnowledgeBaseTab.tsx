import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Cloud,
  Copy,
  Cpu,
  GitBranch,
  HardDrive,
  KeyRound,
  Layers,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { AdminSubTab } from '../types/app';
import type { AppMode } from '../services/api';

interface KnowledgeBaseTabProps {
  appMode?: AppMode;
  onNavigateAdminSub?: (sub: AdminSubTab) => void;
  onNotify?: (msg: string, tone?: 'ok' | 'bad') => void;
}

type KbCategory =
  | 'all'
  | 'modes'
  | 'sync'
  | 'git'
  | 'ai'
  | 'operations'
  | 'security';

const KB_CATEGORIES: Array<{ id: KbCategory; label: string }> = [
  { id: 'all', label: 'All Topics' },
  { id: 'modes', label: 'Online vs Local PC' },
  { id: 'sync', label: 'Multi-PC Sync & Transfer' },
  { id: 'git', label: 'Git & VS Code Setup' },
  { id: 'ai', label: 'AI (Online & Offline)' },
  { id: 'operations', label: 'Accounting Playbook' },
  { id: 'security', label: 'Security & Safeguards' },
];

export const KnowledgeBaseTab: React.FC<KnowledgeBaseTabProps> = ({
  appMode = 'online',
  onNavigateAdminSub,
  onNotify,
}) => {
  const [category, setCategory] = useState<KbCategory>('all');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      onNotify?.('Copy failed — please copy manually.', 'bad');
    }
  };

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (cat: KbCategory, keywords: string) => {
      if (category !== 'all' && category !== cat) return false;
      if (!q) return true;
      return keywords.toLowerCase().includes(q);
    },
    [category, q],
  );

  const firstInstallCmd = 'npm install\nnpm run build';
  const gitPullCmd = 'git pull\nnpm install\nnpm run build';
  const envSnippet = 'GEMINI_API_KEY="YOUR_GEMINI_API_KEY"';

  const noResults =
    !matches('modes', 'online local pc sqlite credentials password login setup separate') &&
    !matches('sync', 'multi pc transfer json usb snapshot db cloud push pull merge overwrite sync') &&
    !matches('git', 'git pull visual studio code vscode update install launcher start.bat start.command .gitignore') &&
    !matches('ai', 'gemini api key offline online pdf ocr receipt statement bank') &&
    !matches('operations', 'receipts catalog barcode bank rakyat maybank qr pos zread stock archive report cash drawer rj11 serial camera scanner') &&
    !matches('security', 'scrypt lockout cookie csrf rbac raci audit snapshot vacuum transaction');

  return (
    <div className="space-y-6">
      {/* Intro Banner */}
      <div className="oh-panel rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3 max-w-3xl">
          <div className="w-10 h-10 rounded-xl oh-header-grad flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold">
                Super Admin Knowledge Base &amp; Operations Playbook
              </h2>
              <span className="px-2 py-0.5 rounded bg-[var(--accent)]/12 text-[var(--accent)] text-[11px] font-semibold">
                Super Admin Only
              </span>
            </div>
            <p className="text-xs text-[var(--muted)] mt-1 leading-relaxed">
              Reference guide for managing Dual-Mode deployment (Online Cloud Firestore vs Offline Local PC SQLite), multi-PC data synchronization, Git/VS Code code updates, offline-safe AI behavior, retail accounting rules, and system security controls. Currently running in{' '}
              <strong className="text-[var(--ink)]">
                {appMode === 'local' ? 'Offline / Local PC (SQLite)' : 'Online (Cloud Firestore)'}
              </strong>{' '}
              mode.
            </p>
          </div>
        </div>

        {onNavigateAdminSub && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigateAdminSub('backup')}
              className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Backup &amp; Transfer</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigateAdminSub('users')}
              className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Users &amp; Access</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateAdminSub('setup')}
              className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>AI Setup</span>
            </button>
          </div>
        )}
      </div>

      {/* Filter & Search Bar */}
      <div className="oh-panel rounded-xl p-4 space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Knowledge Base (e.g. git pull, transfer, local login, sync, QR, stock, scrypt)…"
            aria-label="Search Knowledge Base"
            className="w-full pl-9 pr-3 py-2 rounded-lg oh-field text-sm"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {KB_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                category === c.id
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)] border-[var(--accent)] font-semibold'
                  : 'bg-[var(--field)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* 1. Online vs Local PC Mode */}
      {matches('modes', 'online local pc sqlite credentials password login setup separate') && (
        <div className="oh-panel rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-base font-semibold">
              1. Online Mode vs Offline / Local PC Mode (Credentials &amp; Data)
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
              <div className="font-semibold text-sm text-[var(--ink)] flex items-center gap-2">
                <Cloud className="w-4 h-4 text-[var(--accent)]" />
                <span>Online (Cloud Firestore)</span>
              </div>
              <ul className="space-y-1.5 text-[var(--muted)] list-disc pl-4 leading-relaxed">
                <li>
                  <strong>Login Credential:</strong> Google Sign-In (<code className="font-mono-num">Firebase Auth</code>). Verified by Google accounts.
                </li>
                <li>
                  <strong>Data Storage:</strong> Cloud Firestore — shared live across any authorized computer with internet.
                </li>
                <li>
                  <strong>Best for:</strong> Real-time multi-user teamwork when internet is stable.
                </li>
              </ul>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
              <div className="font-semibold text-sm text-[var(--ink)] flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[var(--accent)]" />
                <span>Offline / Local PC (Embedded SQLite)</span>
              </div>
              <ul className="space-y-1.5 text-[var(--muted)] list-disc pl-4 leading-relaxed">
                <li>
                  <strong>Login Credential:</strong> Local username + password saved in <code className="font-mono-num">./data/workspace.db</code> (separate from Google Sign-In so it unlocks with zero internet).
                </li>
                <li>
                  <strong>First-Time Setup:</strong> Switching to Local PC on a fresh machine opens <strong>First-Time Local PC Setup</strong> to create that PC&apos;s Super Admin account.
                </li>
                <li>
                  <strong>Initial Data:</strong> Starts clean locally until you import a transfer package or pull from Cloud Firestore.
                </li>
              </ul>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-xs text-[var(--muted)] leading-relaxed">
            <strong className="text-[var(--ink)]">How to switch modes:</strong> Click <strong>Sign out</strong> at the bottom of the sidebar to return to the login screen, then select <strong>Online (Cloud)</strong> or <strong>Offline / Local PC</strong> at the top of the sign-in panel.
          </div>
        </div>
      )}

      {/* 2. Multi-PC Sync & Transfer */}
      {matches('sync', 'multi pc transfer json usb snapshot db cloud push pull merge overwrite sync') && (
        <div className="oh-panel rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-base font-semibold">
              2. Syncing &amp; Transferring Data Across Multiple PCs
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs leading-relaxed">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
              <div className="font-semibold text-sm text-[var(--ink)]">
                Method A · Offline Transfer (USB / Shared Folder)
              </div>
              <ol className="list-decimal pl-4 space-y-1.5 text-[var(--muted)]">
                <li>
                  In either <strong>Online (Cloud)</strong> or <strong>Local PC Mode</strong>, open <strong>Admin &amp; Settings → Backup &amp; Restore</strong>.
                </li>
                <li>
                  Click <strong>Export Full Database Backup (.json)</strong> (or <strong>Download Raw SQLite Snapshot (.db)</strong> in Local PC Mode).
                </li>
                <li>
                  Move the <code className="font-mono-num">.json</code> file to <strong>PC 2</strong> (or another workspace) and open <strong>Backup &amp; Restore</strong>.
                </li>
                <li>
                  Pick <strong>Add &amp; Merge (Safe)</strong> to add non-duplicate products, stock, receipts, statements, POS sales, and archives, OR pick <strong>Replace Entire Database</strong> to mirror PC 1 completely.
                </li>
              </ol>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
              <div className="font-semibold text-sm text-[var(--ink)]">
                Method B · Online Cloud Sync Bridge (Local PC ↔ Cloud)
              </div>
              <ol className="list-decimal pl-4 space-y-1.5 text-[var(--muted)]">
                <li>
                  Stay in <strong>Offline / Local PC Mode</strong> and open <strong>Admin &amp; Settings → Backup &amp; Restore</strong> when internet is available.
                </li>
                <li>
                  Under <strong>Online Cloud Sync</strong>, click <strong>Sign in with Google for Sync</strong>.
                </li>
                <li>
                  On <strong>PC 1</strong>, click <strong>Push This PC → Cloud</strong> (choose <strong>Merge</strong> or <strong>Overwrite Target</strong>).
                </li>
                <li>
                  On <strong>PC 2</strong>, click <strong>Pull Cloud → This PC</strong> to bring all synced products, receipts, statements, POS sales, Z-Reads, and settings down locally.
                </li>
              </ol>
            </div>
          </div>

          <p className="text-xs text-[var(--muted)]">
            <strong className="text-[var(--ink)]">Important:</strong> Transfer packages and Cloud pulls never overwrite local login usernames or passwords. Each PC manages its own local login directory privately under <strong>Users &amp; Access</strong>.
          </p>
        </div>
      )}

      {/* 3. Git + VS Code Setup & Safe Updates */}
      {matches('git', 'git pull visual studio code vscode update install launcher start.bat start.command .gitignore') && (
        <div className="oh-panel rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-base font-semibold">
              3. Local PC Installation &amp; Git Updates (VS Code Workflow)
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2.5">
              <div className="font-semibold text-sm text-[var(--ink)]">
                First-Time Install on a New PC
              </div>
              <ol className="list-decimal pl-4 space-y-1 text-[var(--muted)]">
                <li>Install <strong>Node.js 22+</strong> and clone the repo in VS Code.</li>
                <li>Run initial setup in terminal:</li>
              </ol>
              <div className="relative rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2.5">
                <button
                  type="button"
                  onClick={() => copyText('firstInstall', firstInstallCmd)}
                  className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded oh-btn-alt text-[11px] cursor-pointer"
                >
                  {copiedId === 'firstInstall' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === 'firstInstall' ? 'Copied' : 'Copy'}</span>
                </button>
                <pre className="font-mono-num text-[11px] whitespace-pre">{firstInstallCmd}</pre>
              </div>
              <p className="text-[var(--muted)]">
                Double-click <code className="font-mono-num">start.bat</code> (Windows) or <code className="font-mono-num">start.command</code> (macOS) to install/build automatically, start the server, and open <code className="font-mono-num">http://localhost:3000</code>.
              </p>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2.5">
              <div className="font-semibold text-sm text-[var(--ink)]">
                Updating Code via <code className="font-mono-num">git pull</code> (Data Safe)
              </div>
              <p className="text-[var(--muted)] leading-relaxed">
                <code className="font-mono-num">.gitignore</code> excludes <code className="font-mono-num">data/</code>, <code className="font-mono-num">*.db*</code>, and <code className="font-mono-num">.env*</code>, so pulling bug fixes or new features never overwrites <code className="font-mono-num">./data/workspace.db</code> or your API keys.
              </p>
              <div className="relative rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2.5">
                <button
                  type="button"
                  onClick={() => copyText('gitPull', gitPullCmd)}
                  className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded oh-btn-alt text-[11px] cursor-pointer"
                >
                  {copiedId === 'gitPull' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === 'gitPull' ? 'Copied' : 'Copy'}</span>
                </button>
                <pre className="font-mono-num text-[11px] whitespace-pre">{gitPullCmd}</pre>
              </div>
              <p className="text-[var(--muted)]">
                On Windows, double-clicking <code className="font-mono-num">start.bat</code> automatically detects code updates after <code className="font-mono-num">git pull</code>, rebuilds, and reopens the browser. Closing the browser keeps the server running; close the minimized server taskbar window (or double-click <code className="font-mono-num">stop.bat</code>) to shut down the server.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 4. AI Behavior Online vs Offline */}
      {matches('ai', 'gemini api key offline online pdf ocr receipt statement bank') && (
        <div className="oh-panel rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-base font-semibold">
              4. Gemini AI Behavior (Automatic Online, Clean Offline Fallback)
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs leading-relaxed">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
              <div className="font-semibold text-[var(--ink)]">Runs 100% Offline (No Internet Needed)</div>
              <ul className="list-disc pl-4 space-y-1 text-[var(--muted)]">
                <li>Local SQLite database reads, edits, backups, and multi-user RBAC.</li>
                <li>Bank Rakyat &amp; Maybank PDF statement text extraction and balance validation.</li>
                <li>POS <code className="font-mono-num">.xlsx</code> / <code className="font-mono-num">.csv</code> sales imports, Z-Read tallying, Shelf Stock costing, and PDF/Excel exports.</li>
                <li>Manual receipt &amp; invoice entry.</li>
              </ul>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
              <div className="font-semibold text-[var(--ink)]">Turns On Automatically When Online</div>
              <p className="text-[var(--muted)]">
                Add <code className="font-mono-num">GEMINI_API_KEY</code> to <code className="font-mono-num">.env</code> on the local PC (or Settings &gt; Secrets in AI Studio):
              </p>
              <div className="relative rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2">
                <button
                  type="button"
                  onClick={() => copyText('envKey', envSnippet)}
                  className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded oh-btn-alt text-[11px] cursor-pointer"
                >
                  {copiedId === 'envKey' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === 'envKey' ? 'Copied' : 'Copy'}</span>
                </button>
                <pre className="font-mono-num text-[11px]">{envSnippet}</pre>
              </div>
              <p className="text-[var(--muted)]">
                AI receipt scanning, scanned statement OCR, and AI product matching work in both Online Mode and Local PC Mode whenever connected to the internet, and show a clean offline notice when disconnected.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 5. Retail & Accounting Playbook */}
      {matches('operations', 'receipts catalog barcode bank rakyat maybank qr pos zread stock archive report cash drawer rj11 serial camera scanner') && (
        <div className="oh-panel rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-base font-semibold">
              5. Retail Back-Office &amp; Accounting Rules Quick Reference
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs leading-relaxed">
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3.5 space-y-1">
              <div className="font-semibold text-[var(--ink)]">Supplier Receipts &amp; Master Catalog</div>
              <p className="text-[var(--muted)]">
                Supports supplier invoices and credit notes (<code className="font-mono-num">docType = credit_note</code>), compound pack math (e.g. <code className="font-mono-num">2x12</code>), and barcode-first linking to Master Products with learned supplier/POS aliases.
              </p>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3.5 space-y-1">
              <div className="font-semibold text-[var(--ink)]">Bank Statements &amp; <code className="font-mono-num">[QR]</code> Tagging</div>
              <p className="text-[var(--muted)]">
                Detects <code className="font-mono-num">QRPAY</code> (Bank Rakyat) and <code className="font-mono-num">DUITNOW QR</code> (Maybank) automatically, validates running balances against statement footers, and chains multi-month opening balances.
              </p>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3.5 space-y-1">
              <div className="font-semibold text-[var(--ink)]">POS Sales &amp; Daily Z-Read Tallying</div>
              <p className="text-[var(--muted)]">
                Imports POS <code className="font-mono-num">.xlsx</code>/<code className="font-mono-num">.csv</code> with SHA-256 + row-hash deduplication, handles <code className="font-mono-num">Price = Line Total</code> reports automatically, and performs 3-way Z-Read cash drawer reconciliation.
              </p>
            </div>
            <div className="rounded-lg border border-[var(--line)] bg-[var(--field)] p-3.5 space-y-1">
              <div className="font-semibold text-[var(--ink)]">Month-End Archive &amp; Opening Stock Carry-Forward</div>
              <p className="text-[var(--muted)]">
                Archiving in <strong>Retail Reports</strong> can snapshot the month, optionally reset active records for a fresh month, and automatically carry closing unit balances forward as next month&apos;s opening stock.
              </p>
            </div>
            <div className="md:col-span-2 rounded-lg border border-[var(--line)] bg-[var(--field)] p-3.5 space-y-1">
              <div className="font-semibold text-[var(--ink)]">Live POS Counter, Scanners &amp; Cash Drawer (RJ11 / USB Serial)</div>
              <p className="text-[var(--muted)]">
                <strong>POS Counter</strong> supports USB/Bluetooth handheld scanners and device cameras (1D barcodes &amp; QR labels), live shelf stock deductions, DuitNow QR display, 80mm thermal slip printing, and shift Z-Read sync. For the cash slot: plug the drawer&apos;s <strong>RJ11</strong> cable into a thermal printer&apos;s <strong>DK</strong> port (enabling auto-open in printer preferences), or pair a USB-to-RJ11 / serial printer directly inside <strong>POS Counter &rarr; POS Setup</strong> via Web Serial.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 6. Security & Database Safeguards */}
      {matches('security', 'scrypt lockout cookie csrf rbac raci audit snapshot vacuum transaction') && (
        <div className="oh-panel rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-display text-base font-semibold">
              6. Security, Access Control &amp; Database Safeguards
            </h3>
          </div>
          <ul className="space-y-2 text-xs text-[var(--muted)] list-disc pl-5 leading-relaxed">
            <li>
              <strong className="text-[var(--ink)]">Local Account Protection:</strong> Local passwords are never stored in plain text — each password uses unique salted <code className="font-mono-num">scrypt</code> hashing, brute-force lockout protection after repeated failures, and signed <code className="font-mono-num">HttpOnly</code> session cookies with CSRF header/origin checks.
            </li>
            <li>
              <strong className="text-[var(--ink)]">Private Credentials During Transfer:</strong> Exported <code className="font-mono-num">.json</code> transfer packages exclude local user password hashes so moving store records never exposes staff credentials or breaks PC logins.
            </li>
            <li>
              <strong className="text-[var(--ink)]">Atomic Imports &amp; Isolated Snapshots:</strong> Transfer imports run inside a single atomic SQLite transaction with automatic product-ID remapping; standalone <code className="font-mono-num">.db</code> downloads use <code className="font-mono-num">VACUUM INTO</code> inside <code className="font-mono-num">./data</code> and clean up the temporary file immediately after transfer.
            </li>
            <li>
              <strong className="text-[var(--ink)]">Role Governance &amp; Concurrency:</strong> RBAC &amp; RACI rules enforce page/action limits on both client and server, while optimistic domain versions (<code className="font-mono-num">HTTP 409</code> conflict checks) prevent silent overwrites across simultaneous sessions.
            </li>
          </ul>
        </div>
      )}

      {noResults && (
        <div className="oh-panel rounded-xl p-8 text-center text-sm text-[var(--muted)]">
          No Knowledge Base articles matched &ldquo;{query}&rdquo;. Clear the search box or pick <strong>All Topics</strong>.
        </div>
      )}
    </div>
  );
};
