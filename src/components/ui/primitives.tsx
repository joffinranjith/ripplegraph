import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X, ChevronDown, Copy, Check, AlertTriangle, Info, Bug } from 'lucide-react';

export function Badge({
  children,
  tone = 'slate',
  className = '',
}: {
  children: React.ReactNode;
  tone?: 'slate' | 'emerald' | 'amber' | 'red' | 'cyan' | 'violet' | 'sky';
  className?: string;
}) {
  const tones: Record<string, string> = {
    slate: 'border-slate-600/50 bg-slate-500/10 text-slate-300',
    emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    amber: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    red: 'border-red-500/40 bg-red-500/10 text-red-300',
    cyan: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
    violet: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
    sky: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className = '',
}: {
  options: Array<{ value: T; label: string; icon?: React.ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={`inline-flex rounded-lg border border-[#243044] bg-[#0B0F19] p-0.5 ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
            value === option.value
              ? 'bg-[#1F2937] text-slate-100'
              : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
  width = 'max-w-3xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
}) {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab' && containerRef.current) {
        const focusable = containerRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handler);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => {
      containerRef.current?.querySelector<HTMLElement>('input, textarea, button')?.focus();
    }, 30);
    return () => {
      document.removeEventListener('keydown', handler);
      document.body.style.overflow = previous;
      window.clearTimeout(timer);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm sm:items-center">
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`animate-rise my-auto w-full ${width} rounded-2xl border border-[#243044] bg-[#0F1626] shadow-2xl`}
      >
        <header className="flex items-start justify-between gap-4 border-b border-[#1F2937] px-5 py-4">
          <div className="flex items-start gap-3">
            {icon && (
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
                {icon}
              </div>
            )}
            <div>
              <h2 id={titleId} className="text-sm font-bold text-slate-100">
                {title}
              </h2>
              {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-md p-1 text-slate-500 transition-colors hover:bg-[#1F2937] hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="max-h-[65vh] overflow-y-auto px-5 py-4 scroll-thin">{children}</div>
        {footer && (
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[#1F2937] px-5 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}

export function CopyButton({
  value,
  label = 'Copy',
  className = '',
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button type="button" onClick={copy} className={`btn btn-ghost px-2 py-1 ${className}`} aria-label={label}>
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
      <span className="text-[10px]">{copied ? 'Copied' : label}</span>
    </button>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone = 'slate',
}: {
  label: string;
  value: React.ReactNode;
  sub?: string;
  tone?: 'slate' | 'emerald' | 'red' | 'amber' | 'cyan';
}) {
  const tones: Record<string, string> = {
    slate: 'text-slate-100',
    emerald: 'text-emerald-300',
    red: 'text-red-300',
    amber: 'text-amber-300',
    cyan: 'text-cyan-300',
  };
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className={`mt-1 text-lg font-bold tabular-nums ${tones[tone]}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[10px] text-slate-500">{sub}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#243044] px-6 py-10 text-center">
      <div className="text-slate-600">{icon}</div>
      <div className="text-xs font-semibold text-slate-300">{title}</div>
      <p className="max-w-sm text-[11px] leading-relaxed text-slate-500">{body}</p>
      {action}
    </div>
  );
}

export function Collapsible({
  title,
  meta,
  children,
  defaultOpen = false,
}: {
  title: React.ReactNode;
  meta?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-[#1F2937] bg-[#0F1626]">
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left"
      >
        <span className="min-w-0 flex-1">{title}</span>
        <span className="flex items-center gap-2">
          {meta}
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </span>
      </button>
      {open && <div className="border-t border-[#1F2937] px-3 py-3">{children}</div>}
    </div>
  );
}

export function InlineNotice({
  kind = 'info',
  children,
}: {
  kind?: 'info' | 'warn' | 'error' | 'success';
  children: React.ReactNode;
}) {
  const config = {
    info: { icon: <Info className="h-3.5 w-3.5" />, cls: 'border-sky-500/30 bg-sky-500/5 text-sky-200' },
    warn: { icon: <AlertTriangle className="h-3.5 w-3.5" />, cls: 'border-amber-500/30 bg-amber-500/5 text-amber-200' },
    error: { icon: <Bug className="h-3.5 w-3.5" />, cls: 'border-red-500/30 bg-red-500/5 text-red-200' },
    success: { icon: <Check className="h-3.5 w-3.5" />, cls: 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200' },
  }[kind];
  return (
    <div className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11px] leading-relaxed ${config.cls}`}>
      <span className="mt-0.5 shrink-0">{config.icon}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function JsonBlock({ value, maxHeight = 320 }: { value: unknown; maxHeight?: number }) {
  const text = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return (
    <div className="relative">
      <div className="absolute right-2 top-2 z-10">
        <CopyButton value={text} label="Copy JSON" />
      </div>
      <pre
        className="mono overflow-auto rounded-lg border border-[#1F2937] bg-[#0B0F19] p-3 text-slate-300 scroll-thin"
        style={{ maxHeight }}
      >
        {text}
      </pre>
    </div>
  );
}

export function Tooltip({ content, children }: { content: string; children: React.ReactNode }) {
  return (
    <span className="group relative inline-flex">
      {children}
      <span className="pointer-events-none absolute bottom-full left-1/2 z-40 mb-2 hidden w-max max-w-[240px] -translate-x-1/2 rounded-md border border-[#243044] bg-[#0B0F19] px-2 py-1 text-[10px] leading-snug text-slate-300 shadow-xl group-hover:block">
        {content}
      </span>
    </span>
  );
}
