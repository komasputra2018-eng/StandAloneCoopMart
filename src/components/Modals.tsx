import React from 'react';
import { ShieldCheck, X } from 'lucide-react';
import type { AccentTheme, SessionState, ThemeMode } from '../types/app';
import { ROLE_LABELS } from '../services/auth';

interface ProfileModalProps {
  session: SessionState;
  theme: ThemeMode;
  accentTheme: AccentTheme;
  themeEnabled: boolean;
  onChangeTheme: (mode: ThemeMode) => void;
  onChangeAccentTheme: (accent: AccentTheme) => void;
  onClose: () => void;
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  session,
  theme,
  accentTheme,
  themeEnabled,
  onChangeTheme,
  onChangeAccentTheme,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pm-title"
    >
      <div className="oh-panel rounded-2xl max-w-md w-full p-6 shadow-xl">
        <div className="flex items-center justify-between gap-4 mb-1">
          <h3 id="pm-title" className="font-display text-lg font-bold">
            Account &amp; Preferences
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-[var(--muted)] mb-4">
          Signed in as <strong className="text-[var(--ink)]">{session.name}</strong> ({session.username} · {ROLE_LABELS[session.role]})
        </p>

        {themeEnabled && (
          <div className="space-y-3 mb-4">
            <div>
              <div className="text-xs font-semibold text-[var(--muted)] mb-1.5">
                Appearance
              </div>
              <div className="inline-flex border border-[var(--line)] rounded-lg overflow-hidden bg-[var(--field)]">
                {(['light', 'dark', 'system'] as ThemeMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onChangeTheme(m)}
                    className={`px-3.5 py-1.5 text-xs font-medium capitalize cursor-pointer transition-colors ${
                      theme === m
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-[var(--muted)] mb-1.5">
                Color Theme
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onChangeAccentTheme('teal')}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium text-left cursor-pointer transition-colors ${
                    accentTheme === 'teal'
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--ink)] font-semibold'
                      : 'border-[var(--line)] bg-[var(--field)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="w-4 h-4 rounded-sm oh-swatch-emerald shrink-0 border border-black/15"
                  />
                  <span className="truncate">Emerald Green</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeAccentTheme('komas')}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium text-left cursor-pointer transition-colors ${
                    accentTheme === 'komas'
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--ink)] font-semibold'
                      : 'border-[var(--line)] bg-[var(--field)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="w-4 h-4 rounded-sm oh-swatch-komas shrink-0 border border-black/15"
                  />
                  <span className="truncate">Komas · Gold</span>
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-[var(--line)] bg-[var(--field)] p-3.5 text-xs text-[var(--muted)] flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
          <div>
            Authentication is managed through your Google Account. Workspace role changes and access controls are updated in <strong>Admin &amp; Settings → Users</strong>.
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
