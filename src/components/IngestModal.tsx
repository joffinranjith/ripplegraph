import { useCallback, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  Upload,
  FolderUp,
  FileCode2,
  ClipboardPaste,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  Plus,
} from 'lucide-react';
import type { IngestFile, IngestResult } from '@/types/graph';
import { ingestFiles } from '@/engine/codeIngestor';
import { Badge, InlineNotice, Modal, Segmented } from './ui/primitives';

interface IngestModalProps {
  open: boolean;
  onClose: () => void;
  onIngest: (result: IngestResult) => void;
}

type Tab = 'zip' | 'folder' | 'paste';

const SAMPLE_PASTE = `// src/checkout/checkout.ts
import { chargeCard } from '../payments/charge';
import express from 'express';
const router = express.Router();

export async function checkoutHandler(req, res) {
  const receipt = await chargeCard(req.body);
  res.json(receipt);
}

router.post('/api/checkout', checkoutHandler);

// src/payments/charge.ts
---
import { signPayload } from './crypto';
import { parseInvoice } from 'legacy-xml';

export function chargeCard(payload) {
  const xml = parseInvoice(payload.raw);
  return signPayload(xml);
}

// docs/adr/ADR-011-signing.md
---
# ADR-011: All signing goes through the HSM adapter

Status: Accepted
Owner: security-guild

**Rule:** No domain module may call signPayload directly.
We must not call \`signPayload\` from the payments domain.
Governs \`signPayload\`.
`;

const EXTENSIONS = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|md|mdx)$/i;

export function IngestModal({ open, onClose, onIngest }: IngestModalProps) {
  const [tab, setTab] = useState<Tab>('zip');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IngestResult | null>(null);
  const [pasteFiles, setPasteFiles] = useState<IngestFile[]>([]);
  const [pasteName, setPasteName] = useState('src/pasted/example.ts');
  const [pasteContent, setPasteContent] = useState('');
  const [pastePath, setPastePath] = useState('src/pasted/example.ts');
  const [dragOver, setDragOver] = useState(false);
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const reset = useCallback(() => {
    setResult(null);
    setError(null);
    setBusy(false);
    setPasteFiles([]);
    setPasteContent('');
  }, []);

  const finish = (ingestResult: IngestResult) => {
    setResult(ingestResult);
    onIngest(ingestResult);
  };

  const handleZip = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const zip = await JSZip.loadAsync(file);
      const collected: IngestFile[] = [];
      const entries = Object.values(zip.files);
      for (const entry of entries) {
        if (entry.dir) continue;
        if (!EXTENSIONS.test(entry.name)) continue;
        if (entry.name.includes('node_modules/') || entry.name.includes('.git/')) continue;
        const content = await entry.async('string');
        collected.push({ path: entry.name, content });
        if (collected.length >= 1500) break;
      }
      if (!collected.length) {
        setError('No .ts/.js/.py/.md files found inside that archive.');
        setBusy(false);
        return;
      }
      finish(ingestFiles(collected));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read that ZIP archive.');
    } finally {
      setBusy(false);
    }
  };

  const handleFolder = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setBusy(true);
    setError(null);
    try {
      const collected: IngestFile[] = [];
      for (const file of Array.from(files)) {
        if (!EXTENSIONS.test(file.name)) continue;
        if (file.size > 512 * 1024) continue;
        const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const content = await file.text();
        collected.push({ path: relative, content });
        if (collected.length >= 1500) break;
      }
      if (!collected.length) {
        setError('No supported source files were found in that folder.');
        setBusy(false);
        return;
      }
      finish(ingestFiles(collected));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read that folder.');
    } finally {
      setBusy(false);
    }
  };

  const addPaste = () => {
    if (!pasteName.trim() || !pasteContent.trim()) return;
    setPasteFiles((previous) => [...previous, { path: pasteName.trim(), content: pasteContent }]);
    setPasteContent('');
    setPasteName(pastePath);
  };

  const ingestPaste = () => {
    if (!pasteFiles.length) {
      setError('Add at least one file before building the graph.');
      return;
    }
    setError(null);
    finish(ingestFiles(pasteFiles));
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      title="Ingest a codebase"
      subtitle="Parsed locally in your browser — no upload, no API key, no network call."
      icon={<Upload className="h-4 w-4" />}
      width="max-w-3xl"
      footer={
        <>
          <button
            type="button"
            onClick={() => {
              reset();
              onClose();
            }}
            className="btn btn-ghost"
          >
            Close
          </button>
          {tab === 'paste' && !result && (
            <button type="button" onClick={ingestPaste} className="btn btn-primary" disabled={busy || !pasteFiles.length}>
              <FileCode2 className="h-3.5 w-3.5" />
              Build graph from {pasteFiles.length || 0} file{pasteFiles.length === 1 ? '' : 's'}
            </button>
          )}
          {result && (
            <button
              type="button"
              onClick={() => {
                reset();
                onClose();
              }}
              className="btn btn-primary"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Use this graph
            </button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <Segmented
          value={tab}
          onChange={(value) => {
            setTab(value);
            setResult(null);
            setError(null);
          }}
          options={[
            { value: 'zip', label: 'ZIP upload', icon: <Upload className="h-3 w-3" /> },
            { value: 'folder', label: 'Local folder', icon: <FolderUp className="h-3 w-3" /> },
            { value: 'paste', label: 'Paste files', icon: <ClipboardPaste className="h-3 w-3" /> },
          ]}
        />

        {error && <InlineNotice kind="error">{error}</InlineNotice>}

        {result && <IngestSummary result={result} />}

        {!result && tab === 'zip' && (
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void handleZip(file);
            }}
            className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
              dragOver ? 'border-emerald-500/60 bg-emerald-500/5' : 'border-[#243044]'
            }`}
          >
            {busy ? (
              <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
            ) : (
              <Upload className="h-7 w-7 text-slate-600" />
            )}
            <p className="text-xs font-semibold text-slate-200">Drop a .zip of your repository</p>
            <p className="max-w-sm text-[10.5px] leading-relaxed text-slate-500">
              RippleGraph reads .ts, .tsx, .js, .jsx, .py, .md and .mdx directly from the archive. node_modules,
              dist, build and coverage folders are skipped automatically.
            </p>
            <button type="button" onClick={() => zipInput.current?.click()} className="btn btn-primary mt-1" disabled={busy}>
              <Upload className="h-3.5 w-3.5" /> Choose .zip
            </button>
            <input
              ref={zipInput}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleZip(file);
                event.target.value = '';
              }}
            />
          </div>
        )}

        {!result && tab === 'folder' && (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#243044] px-4 py-8 text-center">
            {busy ? (
              <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
            ) : (
              <FolderUp className="h-7 w-7 text-slate-600" />
            )}
            <p className="text-xs font-semibold text-slate-200">Select a project folder</p>
            <p className="max-w-sm text-[10.5px] leading-relaxed text-slate-500">
              Uses the browser folder picker (<code>webkitdirectory</code>). Files never leave this tab; the
              graph is built from the text you already have locally.
            </p>
            <button type="button" onClick={() => folderInput.current?.click()} className="btn btn-primary mt-1" disabled={busy}>
              <FolderUp className="h-3.5 w-3.5" /> Choose folder
            </button>
            <input
              ref={folderInput}
              type="file"
              className="hidden"
              {...{ webkitdirectory: '', directory: '' }}
              multiple
              onChange={(event) => {
                void handleFolder(event.target.files);
                event.target.value = '';
              }}
            />
          </div>
        )}

        {!result && tab === 'paste' && (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
              <input
                value={pasteName}
                onChange={(event) => setPasteName(event.target.value)}
                placeholder="src/payments/authorize.ts"
                className="field"
                aria-label="File path"
              />
              <button type="button" onClick={addPaste} className="btn px-2.5" disabled={!pasteName.trim() || !pasteContent.trim()}>
                <Plus className="h-3.5 w-3.5" /> Add file
              </button>
            </div>
            <textarea
              value={pasteContent}
              onChange={(event) => setPasteContent(event.target.value)}
              placeholder="Paste TypeScript, JavaScript, Python or an ADR markdown file…"
              className="mono h-36 w-full resize-none rounded-lg border border-[#243044] bg-[#0B0F19] p-2.5 text-[11px] text-slate-200 outline-none focus:border-emerald-500/60"
              spellCheck={false}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPasteName('src/checkout/checkout.ts');
                  setPasteContent(SAMPLE_PASTE);
                }}
                className="chip"
              >
                load 3-file sample (TS + ADR drift)
              </button>
              <button
                type="button"
                onClick={() => {
                  setPasteName(pastePath);
                  setPastePath((previous) => (previous.endsWith('.ts') ? 'docs/adr/ADR-012-example.md' : 'src/pasted/example.ts'));
                }}
                className="chip"
              >
                switch path template
              </button>
            </div>

            {pasteFiles.length > 0 && (
              <div className="rounded-lg border border-[#1F2937] bg-[#0F1626] p-2">
                <div className="label mb-1">Staged files</div>
                <div className="space-y-1">
                  {pasteFiles.map((file, index) => (
                    <div key={`${file.path}-${index}`} className="flex items-center gap-1.5 text-[10.5px]">
                      <FileCode2 className="h-3 w-3 shrink-0 text-emerald-400" />
                      <span className="min-w-0 flex-1 truncate text-slate-300">{file.path}</span>
                      <span className="shrink-0 text-[9px] text-slate-600">{file.content.split('\n').length} loc</span>
                      <button
                        type="button"
                        onClick={() => setPasteFiles((previous) => previous.filter((_, i) => i !== index))}
                        className="btn btn-ghost px-1 py-0.5"
                        aria-label={`Remove ${file.path}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {!result && (
          <div className="rounded-lg border border-[#1F2937] bg-[#0B0F19] px-2.5 py-2">
            <div className="label mb-1">What gets extracted</div>
            <div className="grid gap-x-3 gap-y-0.5 text-[10px] text-slate-400 sm:grid-cols-2">
              <span>• File nodes with path, language, LOC</span>
              <span>• Symbol nodes with complexity</span>
              <span>• CALLS edges from real call sites</span>
              <span>• IMPORTS edges resolved to files or packages</span>
              <span>• EXPOSES edges from route declarations</span>
              <span>• ADR, GOVERNS, FORBIDS_DEPENDENCY from markdown</span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function IngestSummary({ result }: { result: IngestResult }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-2">
        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
        <div>
          <div className="text-[11px] font-bold text-emerald-200">Graph built locally</div>
          <div className="text-[10px] text-slate-400">
            {result.filesParsed} files parsed · {result.nodesCreated} nodes · {result.edgesCreated} relationships ·{' '}
            {result.adrsFound} ADRs
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Object.entries(result.languageBreakdown).map(([language, count]) => (
          <div key={language} className="tile">
            <div className="label">{language}</div>
            <div className="mt-0.5 text-sm font-bold text-slate-100">{count}</div>
          </div>
        ))}
      </div>

      {result.warnings.length > 0 && (
        <div className="space-y-1">
          {result.warnings.map((warning) => (
            <InlineNotice key={warning} kind="warn">
              <AlertTriangle className="mr-1 inline h-3 w-3" />
              {warning}
            </InlineNotice>
          ))}
        </div>
      )}

      <div className="rounded-lg border border-[#1F2937] bg-[#0B0F19] p-2">
        <div className="label mb-1">Detected edge types</div>
        <div className="flex flex-wrap gap-1">
          {Array.from(new Set(result.graph.edges.map((edge) => edge.type))).map((type) => (
            <Badge key={type} tone="emerald">
              {type}
            </Badge>
          ))}
        </div>
      </div>
    </div>
  );
}
