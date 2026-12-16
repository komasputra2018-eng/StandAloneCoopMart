import React, { useEffect, useState } from 'react';
import {
  Cloud,
  HardDrive,
  Laptop,
  Loader2,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
  UserPlus,
} from 'lucide-react';
import type { AccentTheme, ThemeMode } from '../types/app';
import { fetchLocalAuthStatus, type AppMode } from '../services/api';

interface LoginGateProps {
  appMode: AppMode;
  onSelectAppMode: (mode: AppMode) => void;
  appName?: string;
  theme: ThemeMode;
  accentTheme: AccentTheme;
  themeEnabled: boolean;
  logoSrc: string;
  envLabel: string;
  authError: string | null;
  onCycleTheme: () => void;
  onToggleAccentTheme: () => void;
  onGoogleLogin: () => Promise<string | null>;
  onLocalSetup: (params: {
    username: string;
    name: string;
    password: string;
  }) => Promise<string | null>;
  onLocalLogin: (username: string, password: string) => Promise<string | null>;
  onLocalRegister: (params: {
    username: string;
    name: string;
    password: string;
  }) => Promise<string | null>;
}

export const LoginGate: React.FC<LoginGateProps> = ({
  appMode,
  onSelectAppMode,
  appName,
  theme,
  accentTheme,
  themeEnabled,
  logoSrc,
  envLabel,
  authError,
  onCycleTheme,
  onToggleAccentTheme,
  onGoogleLogin,
  onLocalSetup,
  onLocalLogin,
  onLocalRegister,
}) => {
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Local SQLite auth form state
  const [localHasUsers, setLocalHasUsers] = useState<boolean | null>(null);
  const [localTab, setLocalTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  useEffect(() => {
    setLocalError(null);
    if (appMode !== 'local') return;
    let active = true;
    setLocalHasUsers(null);
    fetchLocalAuthStatus()
      .then((res) => {
        if (active) setLocalHasUsers(Boolean(res.hasUsers));
      })
      .catch(() => {
        if (active) setLocalHasUsers(true);
      });
    return () => {
      active = false;
    };
  }, [appMode]);

  const displayAppName = (appName || '').trim() || 'Co-op Mart Back-Office';
  const brandInitials =
    displayAppName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || 'CM';

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Laptop;
  const themeLabel =
    theme === 'dark' ? 'Dark' : theme === 'light' ? 'Light' : 'System';
  const isKomas = accentTheme === 'komas';

  const error = localError || authError;

  const handleSignIn = async () => {
    setLocalError(null);
    setSubmitting(true);
    try {
      const err = await onGoogleLogin();
      if (err) setLocalError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleLocalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const cleanUser = username.trim();
    const cleanName = displayName.trim();

    if (cleanUser.length < 2) {
      setLocalError('Username must be at least 2 characters.');
      return;
    }
    if (!password) {
      setLocalError('Please enter your password.');
      return;
    }

    const isSetup = localHasUsers === false;
    const isRegister = localHasUsers === true && localTab === 'register';
    if (isSetup || isRegister) {
      if (password.length < 8) {
        setLocalError('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      let err: string | null = null;
      if (isSetup) {
        err = await onLocalSetup({
          username: cleanUser,
          name: cleanName || cleanUser,
          password,
        });
      } else if (isRegister) {
        err = await onLocalRegister({
          username: cleanUser,
          name: cleanName || cleanUser,
          password,
        });
      } else {
        err = await onLocalLogin(cleanUser, password);
      }
      if (err) setLocalError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const isLocal = appMode === 'local';

  return (
    <div
      className="min-h-screen flex flex-col justify-between p-5"
      style={{
        background:
          'radial-gradient(900px 500px at 10% -10%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 60%), radial-gradient(700px 460px at 95% 110%, color-mix(in srgb, var(--accent2) 16%, transparent), transparent 60%), var(--bg)',
      }}
    >
      <header className="max-w-5xl w-full mx-auto flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {logoSrc ? (
            <div className="w-8 h-8 rounded-lg bg-white border border-[var(--line)] flex items-center justify-center overflow-hidden p-0.5 shadow-sm">
              <img
                src={logoSrc}
                alt="Workspace logo"
                referrerPolicy="no-referrer"
                className="max-w-full max-h-full object-contain"
              />
            </div>
          ) : (
            <div className="w-8 h-8 rounded-lg oh-header-grad flex items-center justify-center font-bold text-sm shadow-sm">
              {brandInitials}
            </div>
          )}
          <span className="font-display font-semibold text-base tracking-tight">
            {displayAppName}
          </span>
          {envLabel.trim() && (
            <span className="text-xs text-[var(--muted)] border-l border-[var(--line)] pl-3">
              {envLabel.trim()}
            </span>
          )}
        </div>
        {themeEnabled && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleAccentTheme}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--ink)] text-xs font-medium hover:border-[var(--accent)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-label="Switch color theme between Emerald and Komas Gold"
            >
              <span
                aria-hidden="true"
                className={`w-3.5 h-3.5 rounded-sm shrink-0 border border-black/15 ${
                  isKomas ? 'oh-swatch-komas' : 'oh-swatch-emerald'
                }`}
              />
              <span>{isKomas ? 'Komas Gold' : 'Emerald'}</span>
            </button>
            <button
              type="button"
              onClick={onCycleTheme}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--ink)] text-xs font-medium hover:border-[var(--accent)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-label="Switch light, dark, or system theme"
            >
              <ThemeIcon className="w-3.5 h-3.5" />
              <span>Theme: {themeLabel}</span>
            </button>
          </div>
        )}
      </header>

      <main className="max-w-5xl w-full mx-auto my-6 rounded-2xl overflow-hidden oh-panel grid grid-cols-1 md:grid-cols-[1.08fr_1fr]">
        <div className="oh-header-grad oh-header-hero p-8 md:p-10 flex flex-col justify-between relative overflow-hidden">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-medium bg-white/15 border border-white/20 px-3 py-1 rounded-md">
              <Lock className="w-3.5 h-3.5" />
              <span>
                {isLocal
                  ? 'Local PC Mode · Offline SQLite'
                  : 'Online Cloud Mode · RBAC & Audit'}
              </span>
            </div>
            <h1 className="font-display text-2xl md:text-3xl font-bold tracking-tight mt-5 mb-3 text-balance leading-tight">
              Sign in to your back-office workspace
            </h1>
            <p className="text-sm text-white/90 leading-relaxed max-w-md">
              Manage Co-op Mart supplier invoices, POS sales imports, shelf inventory costing, daily cash drawer Z-Reads, and bank reconciliations with role-based permissions and a full audit trail.
            </p>
            <ul className="mt-7 space-y-3 text-sm">
              <li className="bg-white/10 border border-white/15 rounded-xl p-3">
                <div className="font-semibold">
                  {isLocal ? '100% Offline-Capable Local PC Database' : 'Shared Cloud Workspace'}
                </div>
                <div className="text-xs text-white/85 mt-0.5">
                  {isLocal
                    ? 'Saves directly to your local SQLite database file (./data/workspace.db). Bank PDFs, CSV/Excel imports, stock matching, and reports run offline.'
                    : 'Sign in from any approved computer and continue working with your shared records, branding, and logs.'}
                </div>
              </li>
              <li className="bg-white/10 border border-white/15 rounded-xl p-3">
                <div className="font-semibold">
                  {isLocal ? 'Transfer & Cloud Sync Built In' : 'Role-Based Access Control'}
                </div>
                <div className="text-xs text-white/85 mt-0.5">
                  {isLocal
                    ? 'Export portable PC-to-PC transfer packages or sync to Cloud Firestore anytime internet is available. Gemini AI turns on automatically when online.'
                    : 'RACI & RBAC menus tailored for Super Admin, Admin, Manager, Staff and Auditor roles.'}
                </div>
              </li>
              <li className="bg-white/10 border border-white/15 rounded-xl p-3">
                <div className="font-semibold">Light, Dark &amp; System Theme</div>
                <div className="text-xs text-white/85 mt-0.5">
                  Switch effortlessly between crisp daylight and low-glare dark mode.
                </div>
              </li>
            </ul>
          </div>
          <p className="text-xs text-white/75 mt-8">
            {isLocal
              ? 'Local username & password auth with salted scrypt password protection.'
              : 'Authenticated via Google Sign-In with centralized role governance.'}
          </p>
        </div>

        <div className="p-8 md:p-10 flex flex-col justify-center">
          {/* Storage Mode Switcher */}
          <div className="mb-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)] mb-2">
              Workspace Mode
            </div>
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl border border-[var(--line)] bg-[var(--field)]">
              <button
                type="button"
                onClick={() => onSelectAppMode('online')}
                className={`px-3 py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  !isLocal
                    ? 'bg-[var(--panel)] text-[var(--ink)] shadow-sm border border-[var(--line)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Cloud className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Online (Cloud)</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectAppMode('local')}
                className={`px-3 py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  isLocal
                    ? 'bg-[var(--panel)] text-[var(--ink)] shadow-sm border border-[var(--line)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Offline / Local PC</span>
              </button>
            </div>
          </div>

          {!isLocal ? (
            <>
              <h2 className="font-display text-xl font-bold tracking-tight">Welcome back</h2>
              <p className="text-sm text-[var(--muted)] mt-1 mb-5">
                Sign in with your Google account to access your shared Cloud workspace.
              </p>

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg text-sm border border-[var(--bad)] bg-[var(--badbg)] text-[var(--bad)]"
                >
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={handleSignIn}
                disabled={submitting}
                className="w-full py-3 px-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] hover:border-[var(--accent)] hover:bg-[var(--field)] text-[var(--ink)] text-sm font-semibold flex items-center justify-center gap-3 shadow-sm transition-colors cursor-pointer disabled:opacity-60"
              >
                <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>{submitting ? 'Signing in with Google…' : 'Continue with Google'}</span>
              </button>

              <div className="mt-6 rounded-xl border border-dashed border-[var(--line)] bg-[var(--field)] p-4 space-y-2">
                <div className="text-xs font-semibold text-[var(--ink)] flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent)]" />
                  <span>Team Onboarding &amp; Admin Approval</span>
                </div>
                <p className="text-xs text-[var(--muted)] leading-relaxed">
                  The first person to sign in automatically becomes the <strong>Super Admin</strong>. Additional users start in <strong>Guest (View-Only)</strong> mode until an Admin approves them and assigns a role in <strong>Users &amp; Access</strong>.
                </p>
              </div>
            </>
          ) : localHasUsers === null ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-[var(--muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Checking local database…</span>
            </div>
          ) : localHasUsers === false ? (
            <>
              <h2 className="font-display text-xl font-bold tracking-tight">
                First-Time Local PC Setup
              </h2>
              <p className="text-sm text-[var(--muted)] mt-1 mb-5">
                Create the primary <strong>Super Admin</strong> account stored on this PC.
              </p>

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg text-sm border border-[var(--bad)] bg-[var(--badbg)] text-[var(--bad)]"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleLocalSubmit} className="space-y-3">
                <div>
                  <label htmlFor="loc-user" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Username
                  </label>
                  <input
                    id="loc-user"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. admin"
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="loc-name" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Full Name
                  </label>
                  <input
                    id="loc-name"
                    autoComplete="name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Store Manager"
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="loc-pw" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Password (min 8 characters)
                  </label>
                  <input
                    id="loc-pw"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="loc-pw2" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Confirm Password
                  </label>
                  <input
                    id="loc-pw2"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-xl oh-btn-primary text-sm font-semibold cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'Creating Super Admin…' : 'Create Super Admin & Start'}
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 mb-2">
                <h2 className="font-display text-xl font-bold tracking-tight">
                  {localTab === 'login' ? 'Local PC Sign In' : 'Register Local Account'}
                </h2>
                <div className="inline-flex rounded-lg border border-[var(--line)] bg-[var(--field)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setLocalTab('login');
                      setLocalError(null);
                    }}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      localTab === 'login'
                        ? 'bg-[var(--panel)] text-[var(--ink)] shadow-sm'
                        : 'text-[var(--muted)]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLocalTab('register');
                      setLocalError(null);
                    }}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      localTab === 'register'
                        ? 'bg-[var(--panel)] text-[var(--ink)] shadow-sm'
                        : 'text-[var(--muted)]'
                    }`}
                  >
                    Register
                  </button>
                </div>
              </div>
              <p className="text-sm text-[var(--muted)] mb-4">
                {localTab === 'login'
                  ? 'Sign in with your local account stored on this PC.'
                  : 'Create a local staff account (starts as Guest until an Admin approves).'}
              </p>

              {error && (
                <div
                  role="alert"
                  className="mb-4 p-3 rounded-lg text-sm border border-[var(--bad)] bg-[var(--badbg)] text-[var(--bad)]"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleLocalSubmit} className="space-y-3">
                <div>
                  <label htmlFor="loc-user" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Username
                  </label>
                  <input
                    id="loc-user"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Enter username"
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>
                {localTab === 'register' && (
                  <div>
                    <label htmlFor="loc-name" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Full Name
                    </label>
                    <input
                      id="loc-name"
                      autoComplete="name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your name"
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="loc-pw" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                    Password
                  </label>
                  <input
                    id="loc-pw"
                    type="password"
                    autoComplete={localTab === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                  />
                </div>
                {localTab === 'register' && (
                  <div>
                    <label htmlFor="loc-pw2" className="block text-xs font-semibold text-[var(--muted)] mb-1">
                      Confirm Password
                    </label>
                    <input
                      id="loc-pw2"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full px-3 py-2 rounded-lg oh-field text-sm"
                    />
                  </div>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-xl oh-btn-primary text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {localTab === 'register' && <UserPlus className="w-4 h-4" />}
                  <span>
                    {submitting
                      ? localTab === 'login'
                        ? 'Signing in…'
                        : 'Creating account…'
                      : localTab === 'login'
                        ? 'Sign in locally'
                        : 'Create local account'}
                  </span>
                </button>
              </form>
            </>
          )}
        </div>
      </main>

      <footer className="max-w-5xl w-full mx-auto text-center text-xs text-[var(--muted)]">
        {displayAppName} · {isLocal ? 'Local PC SQLite & Offline Workspace' : 'Google Auth, RBAC & Cloud Sync'}
      </footer>
    </div>
  );
};
