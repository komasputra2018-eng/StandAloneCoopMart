import { lsGet, lsSet } from './storage';

export type AppMode = 'online' | 'local';

const APP_MODE_KEY = 'oh_app_mode_v1';

let localSessionToken: string | null = null;
const modeListeners = new Set<(mode: AppMode) => void>();

export function getAppMode(): AppMode {
  const raw = lsGet(APP_MODE_KEY);
  return raw === 'local' ? 'local' : 'online';
}

export function setAppMode(next: AppMode): void {
  const prev = getAppMode();
  lsSet(APP_MODE_KEY, next);
  if (next === 'online') {
    localSessionToken = null;
  }
  if (prev !== next) {
    modeListeners.forEach((cb) => cb(next));
  }
}

export function subscribeAppMode(cb: (mode: AppMode) => void): () => void {
  modeListeners.add(cb);
  return () => {
    modeListeners.delete(cb);
  };
}

export function getLocalSessionToken(): string | null {
  return localSessionToken;
}

export function setLocalSessionToken(token: string | null): void {
  localSessionToken = token && token.trim() ? token.trim() : null;
}

export function getLocalRequestHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'CoopMart',
    ...extra,
  };
  if (localSessionToken) {
    headers.Authorization = `Bearer local.${localSessionToken}`;
  }
  return headers;
}
