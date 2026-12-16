import React, { useEffect, useState } from 'react';
import type { AiProviderId } from '../types/app';
import {
  AI_PROVIDERS,
  aiSample,
  getActiveProvider,
  getProviderKey,
  getProviderModels,
  setActiveProvider,
  setProviderKey,
  setProviderModels,
} from '../services/ai';

interface SetupTabProps {
  embedded?: boolean;
  onAiStatusChanged: () => void;
  onLog: (action: string, detail: string) => void;
}

export const SetupTab: React.FC<SetupTabProps> = ({
  embedded = false,
  onAiStatusChanged,
  onLog,
}) => {
  const [prov, setProv] = useState<AiProviderId>(() => getActiveProvider());
  const [keyInput, setKeyInput] = useState(() => getProviderKey(getActiveProvider()));
  const [mFast, setMFast] = useState(() => getProviderModels(getActiveProvider()).fast);
  const [mDeep, setMDeep] = useState(() => getProviderModels(getActiveProvider()).deep);
  const [modelsList, setModelsList] = useState<string[]>([]);
  const [serverGeminiOk, setServerGeminiOk] = useState(() =>
    aiSample.isServerGeminiConfigured(),
  );
  const [msg, setMsg] = useState('');
  const [msgTone, setMsgTone] = useState<'info' | 'ok' | 'err'>('info');
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let active = true;
    aiSample.refreshServerStatus().then((ok) => {
      if (!active) return;
      setServerGeminiOk(ok);
      onAiStatusChanged();
    });
    if (getActiveProvider() === 'gemini') {
      aiSample
        .listModels('gemini')
        .then((list) => {
          if (active && list.length) setModelsList(list);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isGemini = prov === 'gemini';
  const hasSavedKey = isGemini ? serverGeminiOk : !!getProviderKey(prov);
  const cfg = AI_PROVIDERS[prov];

  const handleSelectProv = (p: AiProviderId) => {
    setProv(p);
    setActiveProvider(p);
    setKeyInput(getProviderKey(p));
    const m = getProviderModels(p);
    setMFast(m.fast);
    setMDeep(m.deep);
    setModelsList([]);
    setMsg('');
    setMsgTone('info');
    if (p === 'gemini') {
      aiSample.refreshServerStatus().then((ok) => {
        setServerGeminiOk(ok);
        onAiStatusChanged();
      });
      aiSample
        .listModels('gemini')
        .then((list) => {
          if (list.length) setModelsList(list);
        })
        .catch(() => {});
    } else {
      onAiStatusChanged();
    }
  };

  const handleSaveKey = () => {
    if (isGemini) return;
    setProviderKey(prov, keyInput);
    onAiStatusChanged();
    setMsgTone('ok');
    setMsg(keyInput.trim() ? 'API key saved in this browser.' : 'API key cleared.');
    onLog('AI key updated', `${cfg.name} key ${keyInput.trim() ? 'saved' : 'removed'}`);
  };

  const handleDeleteKey = () => {
    if (isGemini) return;
    setKeyInput('');
    setProviderKey(prov, '');
    onAiStatusChanged();
    setMsgTone('info');
    setMsg('API key removed from this browser.');
    onLog('AI key removed', `${cfg.name} key removed`);
  };

  const handleTest = async () => {
    if (!isGemini) {
      setProviderKey(prov, keyInput);
      onAiStatusChanged();
    }
    setTesting(true);
    setMsgTone('info');
    setMsg(
      isGemini
        ? `Testing ${cfg.name} (${getProviderModels('gemini').fast}) — this can take up to 15 seconds…`
        : `Testing ${cfg.name}…`,
    );
    const startedAt = Date.now();
    try {
      const reply = await aiSample.test(prov);
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      if (isGemini) {
        setActiveProvider('gemini');
        setServerGeminiOk(true);
        onAiStatusChanged();
      }
      setMsgTone('ok');
      setMsg(
        `Connection succeeded in ${elapsedSec}s (${cfg.name} replied: “${reply.trim().slice(0, 40)}”).`,
      );
    } catch (e: any) {
      if (isGemini && e?.code === 'no_key') {
        setServerGeminiOk(false);
        onAiStatusChanged();
      }
      setMsgTone('err');
      setMsg(`Test failed (${e?.code || 'error'})${e?.message ? ': ' + e.message : '.'}`);
    } finally {
      setTesting(false);
    }
  };

  const handleLoadModels = async () => {
    setMsgTone('info');
    setMsg('Loading available models…');
    try {
      const list = await aiSample.listModels(prov);
      setModelsList(list);
      setMsgTone('ok');
      setMsg(`Loaded ${list.length} models for ${cfg.name}.`);
    } catch (e: any) {
      setMsgTone('err');
      setMsg(`Could not load model list (${e?.code || 'error'}).`);
    }
  };

  const handleSaveModels = () => {
    setProviderModels(prov, mFast, mDeep);
    const updated = getProviderModels(prov);
    setMFast(updated.fast);
    setMDeep(updated.deep);
    setMsgTone('ok');
    setMsg('Model preferences saved.');
  };

  const content = (
    <div className={embedded ? 'space-y-5' : 'max-w-[1100px] mx-auto px-4 py-6 pb-16 space-y-5'}>
        <div className="oh-panel rounded-xl p-4">
          <div className="text-xs text-[var(--muted)]">Status</div>
          <div className={`text-lg font-semibold mt-0.5 ${hasSavedKey ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}`}>
            {isGemini
              ? serverGeminiOk
                ? 'Google Gemini connected via server'
                : 'Google Gemini key not configured on server'
              : hasSavedKey
                ? `${cfg.name} key saved`
                : 'No key saved'}
          </div>
          <div className="text-xs text-[var(--muted)] mt-0.5">
            {hasSavedKey
              ? `Using ${mFast} for standard reading and ${mDeep} for careful reading.`
              : isGemini
                ? 'Add GEMINI_API_KEY in Settings > Secrets to enable automatic Gemini reading.'
                : 'Paste your API key below to enable receipt & scanned statement reading.'}
          </div>
        </div>

        <div className="oh-panel rounded-xl p-4 flex flex-wrap items-center gap-4">
          <label htmlFor="k-prov" className="text-sm font-semibold">
            AI provider
          </label>
          <select
            id="k-prov"
            value={prov}
            onChange={(e) => handleSelectProv(e.target.value as AiProviderId)}
            className="px-3 py-2 rounded-lg oh-field text-sm min-w-[260px]"
          >
            <option value="gemini">Google Gemini (server-managed)</option>
            <option value="anthropic">Anthropic Claude</option>
            <option value="openai">OpenAI</option>
          </select>
          <span className="text-xs text-[var(--muted)] flex-1 min-w-[240px]">
            Google Gemini calls run on the server for approved signed-in users with edit access.
          </span>
        </div>

        <div className="oh-panel rounded-xl p-5">
          <h2 className="font-display text-base font-semibold mb-3">
            {isGemini
              ? 'Server-managed Google Gemini connection'
              : `How to get your ${cfg.name} API key`}
          </h2>
          {isGemini && (
            <div className="space-y-3">
              <p className="text-sm text-[var(--muted)] max-w-3xl">
                Gemini requests run on the application server via authenticated <code className="font-mono-num">/api/gemini/*</code> routes (supporting both Google Sign-In in Online Mode and local accounts in Local PC Mode) using the <code className="font-mono-num">GEMINI_API_KEY</code> environment variable whenever an internet connection is available.
              </p>
              <p className="text-xs text-[var(--muted)] max-w-3xl">
                When running offline, local database work, PDF bank parsing, POS imports, stock costing, and exports keep working automatically while AI reading waits until internet returns. To add or update the Gemini API key, update <code className="font-mono-num">GEMINI_API_KEY</code> in <code className="font-mono-num">.env</code> (for local PC) or <strong>Settings &gt; Secrets</strong> in AI Studio.
              </p>
              <div className="pt-1 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing}
                  className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer disabled:opacity-60"
                >
                  {testing ? 'Testing…' : 'Test server connection'}
                </button>
                <span className="text-xs text-[var(--muted)]">
                  Testing model: <code className="font-mono-num">{mFast}</code>
                </span>
              </div>
            </div>
          )}
          {prov === 'anthropic' && (
            <>
              <ol className="list-decimal pl-5 space-y-1.5 text-sm text-[var(--muted)] max-w-3xl">
                <li>
                  Open the <a href="https://console.anthropic.com/" target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] underline">Anthropic Console</a> and log in. API billing is separate from Claude chat subscriptions.
                </li>
                <li>Under Settings → Billing, add credits or a card.</li>
                <li>Under Settings → API keys, click Create Key and paste it below.</li>
              </ol>
              <div className="mt-4 pt-4 border-t border-[var(--line)] flex flex-wrap items-center gap-2.5">
                <label htmlFor="k-key" className="text-sm font-semibold">
                  Your API key
                </label>
                <input
                  id="k-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder={cfg.placeholder}
                  className="flex-1 min-w-[240px] max-w-lg px-3 py-2 rounded-lg oh-field text-sm font-mono-num"
                />
                <button
                  type="button"
                  onClick={handleSaveKey}
                  className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer"
                >
                  Save key
                </button>
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing}
                  className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
                >
                  {testing ? 'Testing…' : 'Test key'}
                </button>
                <button
                  type="button"
                  onClick={handleDeleteKey}
                  className="px-3 py-2 rounded-lg oh-btn-danger text-xs cursor-pointer"
                >
                  Remove key
                </button>
              </div>
            </>
          )}
          {prov === 'openai' && (
            <>
              <ol className="list-decimal pl-5 space-y-1.5 text-sm text-[var(--muted)] max-w-3xl">
                <li>
                  Open the <a href="https://platform.openai.com/" target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] underline">OpenAI Platform</a> and log in.
                </li>
                <li>Add billing credits under Billing settings.</li>
                <li>Create a secret key under API keys and paste it below.</li>
              </ol>
              <div className="mt-4 pt-4 border-t border-[var(--line)] flex flex-wrap items-center gap-2.5">
                <label htmlFor="k-key" className="text-sm font-semibold">
                  Your API key
                </label>
                <input
                  id="k-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder={cfg.placeholder}
                  className="flex-1 min-w-[240px] max-w-lg px-3 py-2 rounded-lg oh-field text-sm font-mono-num"
                />
                <button
                  type="button"
                  onClick={handleSaveKey}
                  className="px-4 py-2 rounded-lg oh-btn-primary text-sm cursor-pointer"
                >
                  Save key
                </button>
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing}
                  className="px-4 py-2 rounded-lg oh-btn-alt text-sm cursor-pointer"
                >
                  {testing ? 'Testing…' : 'Test key'}
                </button>
                <button
                  type="button"
                  onClick={handleDeleteKey}
                  className="px-3 py-2 rounded-lg oh-btn-danger text-xs cursor-pointer"
                >
                  Remove key
                </button>
              </div>
            </>
          )}
          {msg && (
            <div
              role="status"
              aria-live="polite"
              className={`mt-3 rounded-lg px-3 py-2 text-xs font-medium border ${
                msgTone === 'ok'
                  ? 'border-[var(--ok)]/40 bg-[var(--ok)]/10 text-[var(--ok)]'
                  : msgTone === 'err'
                    ? 'border-[var(--err)]/40 bg-[var(--err)]/10 text-[var(--err)]'
                    : 'border-[var(--line)] bg-[var(--paper-alt,transparent)] text-[var(--muted)]'
              }`}
            >
              {msg}
            </div>
          )}
        </div>

        <details className="oh-panel rounded-xl p-4">
          <summary className="cursor-pointer text-sm font-semibold">
            Which models are used <span className="text-xs font-normal text-[var(--muted)]">· change if needed</span>
          </summary>
          <div className="mt-3 space-y-3">
            <p className="text-xs text-[var(--muted)]">
              Normal reading uses the first model. “Read again (careful)” and scanned statements use the second. Models must support image input.
            </p>
            <div className="flex flex-wrap gap-3 items-center">
              {isGemini ? (
                <>
                  <label className="text-xs font-semibold text-[var(--muted)]">
                    Normal reading
                    <select
                      value={mFast}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMFast(val);
                        setProviderModels('gemini', val, mDeep);
                        setMsgTone('ok');
                        setMsg(`Normal reading model set to ${val}.`);
                      }}
                      className="ml-2 px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                    >
                      {(modelsList.length ? modelsList : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']).map((m) => (
                        <option key={m} value={m}>
                          {m === 'gemini-4-hydrogen'
                            ? 'gemini-4-hydrogen (Balanced & accurate)'
                            : m === 'gemini-3.1-flash-lite'
                              ? 'gemini-3.1-flash-lite (Fastest)'
                              : m}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold text-[var(--muted)]">
                    Careful reading
                    <select
                      value={mDeep}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMDeep(val);
                        setProviderModels('gemini', mFast, val);
                        setMsgTone('ok');
                        setMsg(`Careful reading model set to ${val}.`);
                      }}
                      className="ml-2 px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                    >
                      {(modelsList.length ? modelsList : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']).map((m) => (
                        <option key={m} value={m}>
                          {m === 'gemini-4-hydrogen'
                            ? 'gemini-4-hydrogen (Balanced & accurate)'
                            : m === 'gemini-3.1-flash-lite'
                              ? 'gemini-3.1-flash-lite (Fastest)'
                              : m}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : (
                <>
                  <label className="text-xs font-semibold text-[var(--muted)]">
                    Normal reading
                    <input
                      value={mFast}
                      onChange={(e) => setMFast(e.target.value)}
                      list="k-models-dl"
                      className="ml-2 px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                    />
                  </label>
                  <label className="text-xs font-semibold text-[var(--muted)]">
                    Careful reading
                    <input
                      value={mDeep}
                      onChange={(e) => setMDeep(e.target.value)}
                      list="k-models-dl"
                      className="ml-2 px-2.5 py-1.5 rounded-lg oh-field text-xs font-mono-num"
                    />
                  </label>
                  <datalist id="k-models-dl">
                    {modelsList.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={handleSaveModels} className="px-3 py-1.5 rounded-lg oh-btn-primary text-xs cursor-pointer">
                Save models
              </button>
              <button type="button" onClick={handleLoadModels} className="px-3 py-1.5 rounded-lg oh-btn-alt text-xs cursor-pointer">
                Load model list
              </button>
            </div>
          </div>
        </details>

        <div className="oh-panel rounded-xl p-5 space-y-3 text-sm text-[var(--muted)]">
          <h2 className="font-display text-base font-semibold text-[var(--ink)]">
            What happens to your data
          </h2>
          <ul className="list-disc pl-5 space-y-1.5">
            <li>When using Google Gemini, receipt images and scanned PDF pages are sent through your server endpoint to the Gemini API using the key in Settings &gt; Secrets.</li>
            <li>Text-based bank statement PDFs and POS sales files (.xlsx / .csv) are parsed locally inside your browser without sending data externally.</li>
            <li>Compare cards marked “Needs review” or “Does not match” against the original document before relying on them for accounting or tax.</li>
          </ul>
        </div>
    </div>
  );

  if (embedded) return content;

  return (
    <section>
      <header className="oh-header-grad px-4 py-7">
        <div className="max-w-[1100px] mx-auto">
          <h1 className="font-display text-2xl font-bold tracking-tight">
            Setup: AI service &amp; model settings
          </h1>
          <p className="text-sm text-white/90 mt-1 max-w-2xl">
            Google Gemini runs on the server using the key configured in Settings &gt; Secrets so everyone who opens this app can read receipts and scanned statements automatically.
          </p>
        </div>
      </header>
      {content}
    </section>
  );
};
