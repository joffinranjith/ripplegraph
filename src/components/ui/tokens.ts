import type { NodeLabel } from '@/types/graph';

/** Distinct colour + icon token per node label, shared by canvas and panels. */
export interface LabelStyle {
  label: NodeLabel;
  color: string;
  soft: string;
  glow: string;
  text: string;
  shape: 'circle' | 'diamond' | 'square' | 'hex' | 'shield' | 'pill';
  description: string;
}

export const LABEL_STYLES: Record<NodeLabel, LabelStyle> = {
  File: {
    label: 'File',
    color: '#38BDF8',
    soft: 'rgba(56,189,248,0.16)',
    glow: 'rgba(56,189,248,0.45)',
    text: '#BAE6FD',
    shape: 'square',
    description: 'Source file from the ingested repository',
  },
  Symbol: {
    label: 'Symbol',
    color: '#10B981',
    soft: 'rgba(16,185,129,0.16)',
    glow: 'rgba(16,185,129,0.45)',
    text: '#A7F3D0',
    shape: 'circle',
    description: 'Function, class, or public endpoint',
  },
  Package: {
    label: 'Package',
    color: '#A78BFA',
    soft: 'rgba(167,139,250,0.16)',
    glow: 'rgba(167,139,250,0.4)',
    text: '#DDD6FE',
    shape: 'hex',
    description: 'Third-party dependency',
  },
  CVE: {
    label: 'CVE',
    color: '#EF4444',
    soft: 'rgba(239,68,68,0.18)',
    glow: 'rgba(239,68,68,0.5)',
    text: '#FECACA',
    shape: 'shield',
    description: 'Security advisory with reachability state',
  },
  ADR: {
    label: 'ADR',
    color: '#F59E0B',
    soft: 'rgba(245,158,11,0.16)',
    glow: 'rgba(245,158,11,0.45)',
    text: '#FDE68A',
    shape: 'diamond',
    description: 'Architectural decision record',
  },
  AgentSession: {
    label: 'AgentSession',
    color: '#06B6D4',
    soft: 'rgba(6,182,212,0.18)',
    glow: 'rgba(6,182,212,0.5)',
    text: '#A5F3FC',
    shape: 'pill',
    description: 'AI coding agent holding a semantic lock',
  },
};

export const EDGE_STYLES: Record<string, { color: string; dashed: boolean; width: number }> = {
  CALLS: { color: '#10B981', dashed: false, width: 1.5 },
  DEFINES: { color: '#334155', dashed: true, width: 1 },
  IMPORTS: { color: '#38BDF8', dashed: false, width: 1.4 },
  HAS_VULNERABILITY: { color: '#EF4444', dashed: false, width: 1.8 },
  GOVERNS: { color: '#F59E0B', dashed: true, width: 1.3 },
  FORBIDS_DEPENDENCY: { color: '#F97316', dashed: false, width: 1.6 },
  HOLDS_LOCK: { color: '#06B6D4', dashed: false, width: 2 },
  EXPOSES: { color: '#22D3EE', dashed: false, width: 1.5 },
  DEPENDS_ON: { color: '#A78BFA', dashed: false, width: 1.2 },
  AFFECTS: { color: '#EF4444', dashed: true, width: 1.2 },
};

export const SEVERITY_STYLE: Record<string, { color: string; bg: string; border: string; text: string }> = {
  critical: { color: '#EF4444', bg: 'bg-red-500/10', border: 'border-red-500/40', text: 'text-red-300' },
  high: { color: '#F97316', bg: 'bg-orange-500/10', border: 'border-orange-500/40', text: 'text-orange-300' },
  medium: { color: '#F59E0B', bg: 'bg-amber-500/10', border: 'border-amber-500/40', text: 'text-amber-300' },
  low: { color: '#38BDF8', bg: 'bg-sky-500/10', border: 'border-sky-500/40', text: 'text-sky-300' },
};

export const RISK_STYLE: Record<string, { color: string; text: string; bg: string; border: string }> = {
  critical: { color: '#EF4444', text: 'text-red-300', bg: 'bg-red-500/10', border: 'border-red-500/40' },
  high: { color: '#F97316', text: 'text-orange-300', bg: 'bg-orange-500/10', border: 'border-orange-500/40' },
  moderate: { color: '#F59E0B', text: 'text-amber-300', bg: 'bg-amber-500/10', border: 'border-amber-500/40' },
  low: { color: '#10B981', text: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/40' },
};

export function nodeColor(label: NodeLabel): string {
  return LABEL_STYLES[label]?.color ?? '#94A3B8';
}

export function shortName(name: string, max = 26): string {
  if (name.length <= max) return name;
  return `${name.slice(0, max - 1)}…`;
}

export function formatMs(value: number): string {
  if (value < 1) return `${value.toFixed(2)} ms`;
  if (value < 1000) return `${value.toFixed(1)} ms`;
  return `${(value / 1000).toFixed(2)} s`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}
