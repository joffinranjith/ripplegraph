import { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Eye, EyeOff, Trash2, Sparkles, Info } from 'lucide-react';
import type { ByokProvider } from '@/engine/nlToCypher';
import { Badge, InlineNotice, Modal, Segmented } from './ui/primitives';

export const BYOK_STORAGE_KEY = 'ripplegraph.byok';

export interface StoredByok {
  provider: ByokProvider;
  apiKey: string;
  model?: string;
}

interface ByokSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (config: StoredByok | null) => void;
  current: StoredByok | null;
}

const PROVIDERS: Array<{ value: ByokProvider; label: string; model: string; docs: string }> = [
  {
    value: 'gemini',
    label: 'Google Gemini',
    model: 'gemini-2.5-flash',
    docs: 'https://aistudio.google.com/app/apikey',
  },
  {
    value: 'openai',
    label: 'OpenAI',
    model: 'gpt-4o-mini',
    docs: 'https://platform.openai.com/api-keys',
  },
];

export function ByokSettingsModal({ open, onClose, onSave, current }: ByokSettingsModalProps) {
  const [provider, setProvider] = useState<ByokProvider>(current?.provider ?? 'gemini');
  const [apiKey, setApiKey] = useState(current?.apiKey ?? '');
  const [model, setModel] = useState(current?.model ?? '');
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProvider(current?.provider ?? 'gemini');
    setApiKey(current?.apiKey ?? '');
    setModel(current?.model ?? '');
    setSaved(false);
  }, [open, current]);

  const activeProvider = PROVIDERS.find((entry) => entry.value === provider) ?? PROVIDERS[0];

  const save = () => {
    if (!apiKey.trim()) {
      sessionStorage.removeItem(BYOK_STORAGE_KEY);
      onSave(null);
      setSaved(true);
      return;
    }
    const config: StoredByok = {
      provider,
      apiKey: apiKey.trim(),
      model: model.trim() || undefined,
    };
    sessionStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(config));
    onSave(config);
    setSaved(true);
  };

  const clear = () => {
    sessionStorage.removeItem(BYOK_STORAGE_KEY);
    setApiKey('');
    setModel('');
    setSaved(false);
    onSave(null);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="AI Settings (BYOK)"
      subtitle="Optional. RippleGraph is fully functional with zero keys."
      icon={<KeyRound className="h-4 w-4" />}
      footer={
        <>
          <button type="button" onClick={clear} className="btn btn-ghost">
            <Trash2 className="h-3.5 w-3.5" /> Remove key
          </button>
          <button type="button" onClick={onClose} className="btn">
            Close
          </button>
          <button type="button" onClick={save} className="btn btn-primary">
            <Sparkles className="h-3.5 w-3.5" /> Save for this session
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-[11px] font-bold text-emerald-200">Zero-Key Local Mode</span>
            <Badge tone="emerald">default</Badge>
          </div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-slate-400">
            Graph ingestion, multi-hop blast-radius analysis, openCypher execution, ADR drift detection,
            CVE reachability, multi-agent locking and export all run locally and deterministically. A key
            only upgrades natural-language → Cypher translation.
          </p>
        </div>

        <div>
          <div className="label mb-1.5">Provider</div>
          <Segmented
            value={provider}
            onChange={setProvider}
            options={PROVIDERS.map((entry) => ({ value: entry.value, label: entry.label }))}
          />
        </div>

        <div>
          <label className="label" htmlFor="byok-key">
            {activeProvider.label} API key
          </label>
          <div className="mt-1 flex gap-1.5">
            <input
              id="byok-key"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={provider === 'gemini' ? 'AIza…' : 'sk-…'}
              autoComplete="off"
              spellCheck={false}
              className="field font-mono"
            />
            <button
              type="button"
              onClick={() => setShowKey((previous) => !previous)}
              className="btn px-2"
              aria-label={showKey ? 'Hide API key' : 'Show API key'}
            >
              {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <p className="mt-1 text-[10px] text-slate-500">
            Stored in <code className="text-slate-400">sessionStorage</code> only. It is never written to disk,
            never committed, and is cleared when you close the tab.
          </p>
        </div>

        <div>
          <label className="label" htmlFor="byok-model">
            Model override (optional)
          </label>
          <input
            id="byok-model"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder={activeProvider.model}
            className="field mt-1 font-mono"
            spellCheck={false}
          />
          <p className="mt-1 text-[10px] text-slate-500">
            Defaults to <code className="text-slate-400">{activeProvider.model}</code>. Get a key at{' '}
            <a
              href={activeProvider.docs}
              target="_blank"
              rel="noreferrer"
              className="text-cyan-300 underline-offset-2 hover:underline"
            >
              {activeProvider.label} console
            </a>
            .
          </p>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#0B0F19] px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <Info className="h-3 w-3 text-slate-500" />
            <span className="label">.env.example</span>
          </div>
          <pre className="mono mt-1 text-[10px] text-slate-400">{`# Optional — leave both unset for zero-key local mode
VITE_GEMINI_API_KEY=
VITE_OPENAI_API_KEY=`}</pre>
        </div>

        {saved && (
          <InlineNotice kind="success">
            {apiKey ? `${activeProvider.label} key saved for this session.` : 'Key removed — back to Zero-Key Local Mode.'}
          </InlineNotice>
        )}
      </div>
    </Modal>
  );
}
