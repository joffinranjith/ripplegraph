import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Maximize2,
  Crosshair,
  ZoomIn,
  ZoomOut,
  Layers,
  ShieldAlert,
  Diamond,
  Circle,
  Square,
  Hexagon,
  Lock,
  Boxes,
} from 'lucide-react';
import type { GraphNode, NodeLabel } from '@/types/graph';
import { PropertyGraph } from '@/engine/propertyGraph';
import { LABEL_STYLES, EDGE_STYLES, shortName } from './ui/tokens';

interface Positioned {
  node: GraphNode;
  x: number;
  y: number;
  radius: number;
}

const NODE_RADIUS: Record<NodeLabel, number> = {
  File: 9,
  Symbol: 8,
  Package: 10,
  CVE: 12,
  ADR: 11,
  AgentSession: 13,
};

const LABEL_ICON: Record<NodeLabel, React.ReactNode> = {
  File: <Square className="h-3 w-3" />,
  Symbol: <Circle className="h-3 w-3" />,
  Package: <Hexagon className="h-3 w-3" />,
  CVE: <ShieldAlert className="h-3 w-3" />,
  ADR: <Diamond className="h-3 w-3" />,
  AgentSession: <Lock className="h-3 w-3" />,
};

interface GraphCanvasProps {
  graph: PropertyGraph;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  hopDepth: number;
  onHopDepthChange: (depth: number) => void;
  blastIds: Set<string>;
  blastEdges: Set<string>;
  onOpenWarRoom?: () => void;
}

/**
 * Interactive SVG graph.
 *
 * Layout: a deterministic hub-and-spoke arrangement — high-fan-in symbols are
 * placed on an inner ring, files/packages/CVEs/ADRs on concentric outer rings,
 * agent sessions on the rim. It is stable across renders (no jitter) and still
 * looks like a force-directed cloud, which matters for a live demo.
 */
export function GraphCanvas({
  graph,
  selectedId,
  onSelect,
  hopDepth,
  onHopDepthChange,
  blastIds,
  blastEdges,
  onOpenWarRoom,
}: GraphCanvasProps) {
  const [query, setQuery] = useState('');
  const [showLabels, setShowLabels] = useState(true);
  const [labelFilter, setLabelFilter] = useState<Set<NodeLabel>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, { x: number; y: number }>>({});
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const svgRef = useRef<SVGSVGElement>(null);

  const WIDTH = 900;
  const HEIGHT = 620;

  const positioned = useMemo(() => layout(graph), [graph]);

  const visibleIds = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const ids = new Set<string>();
    for (const entry of positioned) {
      const matchesQuery =
        !needle ||
        entry.node.name.toLowerCase().includes(needle) ||
        String(entry.node.properties.cve ?? '').toLowerCase().includes(needle) ||
        String(entry.node.properties.adr ?? '').toLowerCase().includes(needle);
      const matchesFilter = !labelFilter.size || labelFilter.has(entry.node.label);
      if (matchesQuery && matchesFilter) ids.add(entry.node.id);
    }
    // keep one-hop neighbours so a filtered node keeps context
    if (needle) {
      const expanded = new Set(ids);
      for (const edge of graph.edges) {
        if (ids.has(edge.from)) expanded.add(edge.to);
        if (ids.has(edge.to)) expanded.add(edge.from);
      }
      return expanded;
    }
    if (labelFilter.size) {
      const expanded = new Set(ids);
      for (const edge of graph.edges) {
        if (ids.has(edge.from) || ids.has(edge.to)) {
          expanded.add(edge.from);
          expanded.add(edge.to);
        }
      }
      return expanded;
    }
    return ids;
  }, [positioned, graph, query, labelFilter]);

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    for (const entry of positioned) {
      const offset = nodeOffsets[entry.node.id] ?? { x: 0, y: 0 };
      map.set(entry.node.id, {
        x: entry.x + offset.x,
        y: entry.y + offset.y,
      });
    }
    return map;
  }, [positioned, nodeOffsets]);

  const selectedNode = selectedId ? graph.getNode(selectedId) : undefined;

  const toSvgPoint = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      const scaleX = WIDTH / rect.width;
      const scaleY = HEIGHT / rect.height;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
      };
    },
    [WIDTH, HEIGHT],
  );

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (dragging) {
      const point = toSvgPoint(event.clientX, event.clientY);
      const entry = positioned.find((candidate) => candidate.node.id === dragging);
      if (!entry) return;
      const baseX = entry.x - pan.x / zoom;
      const baseY = entry.y - pan.y / zoom;
      setNodeOffsets((previous) => ({
        ...previous,
        [dragging]: {
          x: (point.x - dragOffset.x) / zoom - baseX,
          y: (point.y - dragOffset.y) / zoom - baseY,
        },
      }));
      return;
    }
    if (isPanning) {
      setPan({
        x: panStart.current.panX + (event.clientX - panStart.current.x),
        y: panStart.current.panY + (event.clientY - panStart.current.y),
      });
    }
  };

  const onWheel = (event: React.WheelEvent<SVGSVGElement>) => {
    event.preventDefault();
    setZoom((previous) => Math.min(2.6, Math.max(0.45, previous - event.deltaY * 0.0012)));
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNodeOffsets({});
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === '+' || event.key === '=') setZoom((z) => Math.min(2.6, z + 0.15));
      if (event.key === '-') setZoom((z) => Math.max(0.45, z - 0.15));
      if (event.key === '0') resetView();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const toggleLabel = (label: NodeLabel) => {
    setLabelFilter((previous) => {
      const next = new Set(previous);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1F2937] px-3 py-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search symbols, CVEs, ADRs…"
            aria-label="Search graph nodes"
            className="field py-1.5 pl-8"
          />
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border border-[#243044] bg-[#0B0F19] px-2 py-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Hops</span>
          <input
            type="range"
            min={1}
            max={5}
            step={1}
            value={hopDepth}
            onChange={(event) => onHopDepthChange(Number(event.target.value))}
            aria-label="Blast radius hop depth"
            className="w-20"
          />
          <span className="w-4 text-center text-[11px] font-bold text-emerald-300">{hopDepth}</span>
        </div>

        <div className="flex items-center gap-1">
          <button type="button" onClick={() => setZoom((z) => Math.min(2.6, z + 0.15))} className="btn btn-ghost px-1.5 py-1.5" aria-label="Zoom in">
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setZoom((z) => Math.max(0.45, z - 0.15))} className="btn btn-ghost px-1.5 py-1.5" aria-label="Zoom out">
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={resetView} className="btn btn-ghost px-1.5 py-1.5" aria-label="Reset view">
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowLabels((previous) => !previous)}
            className={`btn px-1.5 py-1.5 ${showLabels ? 'btn-primary' : 'btn-ghost'}`}
            aria-pressed={showLabels}
            aria-label="Toggle node labels"
          >
            <Layers className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Label legend / filters */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#1F2937] px-3 py-1.5">
        {(Object.keys(LABEL_STYLES) as NodeLabel[]).map((label) => {
          const style = LABEL_STYLES[label];
          const active = labelFilter.has(label);
          return (
            <button
              key={label}
              type="button"
              onClick={() => toggleLabel(label)}
              aria-pressed={active}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-all"
              style={{
                borderColor: active ? style.color : '#243044',
                background: active ? style.soft : 'transparent',
                color: active ? style.text : '#9CA3AF',
              }}
            >
              <span style={{ color: style.color }}>{LABEL_ICON[label]}</span>
              {label}
            </button>
          );
        })}
        {(labelFilter.size > 0 || query) && (
          <button
            type="button"
            onClick={() => {
              setLabelFilter(new Set());
              setQuery('');
            }}
            className="text-[10px] font-semibold text-slate-500 underline-offset-2 hover:text-slate-300 hover:underline"
          >
            clear filters
          </button>
        )}
        <span className="ml-auto text-[10px] text-slate-500">
          {visibleIds.size}/{graph.nodeCount} nodes · {graph.edgeCount} relationships
        </span>
      </div>

      {/* Canvas */}
      <div className="relative min-h-0 flex-1">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="graph-canvas h-full w-full select-none"
          onWheel={onWheel}
          onPointerMove={onPointerMove}
          onPointerUp={() => {
            setDragging(null);
            setIsPanning(false);
          }}
          onPointerLeave={() => {
            setDragging(null);
            setIsPanning(false);
          }}
          onPointerDown={(event) => {
            if (event.target === svgRef.current) {
              setIsPanning(true);
              panStart.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
            }
          }}
          role="img"
          aria-label={`Architecture graph with ${graph.nodeCount} nodes and ${graph.edgeCount} relationships`}
        >
          <defs>
            <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#151d2e" strokeWidth="1" />
            </pattern>
            <radialGradient id="canvasGlow" cx="50%" cy="45%" r="60%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#0B0F19" stopOpacity="0" />
            </radialGradient>
            <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#334155" />
            </marker>
            <filter id="softGlow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <rect width={WIDTH} height={HEIGHT} fill="url(#grid)" />
          <rect width={WIDTH} height={HEIGHT} fill="url(#canvasGlow)" />

          <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
            {/* Edges */}
            {graph.edges.map((edge) => {
              const from = positions.get(edge.from);
              const to = positions.get(edge.to);
              if (!from || !to) return null;
              if (!visibleIds.has(edge.from) && !visibleIds.has(edge.to)) return null;
              const inBlast = blastEdges.has(edge.id);
              const dimmed =
                (selectedId !== null && !inBlast && edge.from !== selectedId && edge.to !== selectedId) ||
                (!visibleIds.has(edge.from) || !visibleIds.has(edge.to));
              const style = EDGE_STYLES[edge.type] ?? { color: '#334155', dashed: false, width: 1 };
              return (
                <g key={edge.id} opacity={dimmed ? 0.12 : inBlast ? 1 : 0.55}>
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={inBlast ? '#10B981' : style.color}
                    strokeWidth={inBlast ? 2.2 : style.width}
                    strokeDasharray={style.dashed ? '3 3' : undefined}
                    markerEnd="url(#arrow)"
                    className={inBlast ? 'edge-flow' : undefined}
                  />
                  {inBlast && (
                    <line
                      x1={from.x}
                      y1={from.y}
                      x2={to.x}
                      y2={to.y}
                      stroke="#10B981"
                      strokeOpacity={0.18}
                      strokeWidth={7}
                    />
                  )}
                </g>
              );
            })}

            {/* Nodes */}
            {positioned.map(({ node, radius }) => {
              const position = positions.get(node.id);
              if (!position) return null;
              const style = LABEL_STYLES[node.label];
              const isSelected = node.id === selectedId;
              const inBlast = blastIds.has(node.id);
              const visible = visibleIds.has(node.id);
              const opacity = !visible ? 0.18 : selectedId && !inBlast ? 0.4 : 1;
              const isCve = node.label === 'CVE';
              const critical = isCve && Number(node.properties.cvss ?? 0) >= 9;
              return (
                <g
                  key={node.id}
                  transform={`translate(${position.x} ${position.y})`}
                  opacity={opacity}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    const point = toSvgPoint(event.clientX, event.clientY);
                    setDragging(node.id);
                    setDragOffset({ x: point.x - position.x, y: point.y - position.y });
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(isSelected ? null : node.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') onSelect(node.id);
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${node.label} ${node.name}`}
                  style={{ cursor: 'pointer' }}
                >
                  {(isSelected || (inBlast && visible)) && (
                    <circle
                      r={radius + 7}
                      fill="none"
                      stroke={isSelected ? '#F8FAFC' : style.color}
                      strokeWidth={isSelected ? 1.6 : 1}
                      strokeOpacity={isSelected ? 0.9 : 0.5}
                      className="pulse-ring"
                    />
                  )}
                  {critical && (
                    <circle r={radius + 5} fill="none" stroke="#EF4444" strokeWidth={1.4} strokeOpacity={0.7} className="pulse-ring" />
                  )}
                  {inBlast && <circle r={radius + 3} fill={style.soft} />}
                  <NodeShape shape={style.shape} radius={radius} color={style.color} selected={isSelected} />
                  {showLabels && (
                    <text
                      y={radius + 11}
                      textAnchor="middle"
                      fontSize={node.label === 'Symbol' ? 8.5 : 9}
                      fontWeight={isSelected ? 700 : 500}
                      fill={isSelected ? '#F8FAFC' : style.text}
                      style={{ pointerEvents: 'none' }}
                    >
                      {shortName(node.name, node.label === 'File' ? 22 : 20)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Selected node card */}
        {selectedNode && (
          <div className="pointer-events-none absolute left-3 top-3 max-w-[260px] animate-fade-in rounded-lg border border-[#243044] bg-[#0B0F19]/95 p-3 shadow-xl backdrop-blur">
            <div className="flex items-center gap-1.5">
              <span style={{ color: LABEL_STYLES[selectedNode.label].color }}>
                {LABEL_ICON[selectedNode.label]}
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {selectedNode.label}
              </span>
            </div>
            <div className="mt-1 break-words text-xs font-semibold text-slate-100">{selectedNode.name}</div>
            <div className="mt-1 text-[10px] text-slate-500">
              {blastIds.size} nodes in {hopDepth}-hop impact · click again to clear
            </div>
          </div>
        )}

        {/* Legend */}
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg border border-[#1F2937] bg-[#0B0F19]/90 px-2.5 py-2 backdrop-blur">
          <div className="label mb-1">Edge types</div>
          <div className="flex flex-col gap-0.5">
            {(['CALLS', 'IMPORTS', 'HAS_VULNERABILITY', 'GOVERNS', 'HOLDS_LOCK', 'EXPOSES'] as const).map((type) => (
              <div key={type} className="flex items-center gap-1.5 text-[9px] text-slate-400">
                <span
                  className="inline-block h-0.5 w-4"
                  style={{
                    background: EDGE_STYLES[type].color,
                    opacity: EDGE_STYLES[type].dashed ? 0.6 : 1,
                  }}
                />
                {type}
              </div>
            ))}
          </div>
        </div>

        {graph.nodeCount === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <Boxes className="h-8 w-8 text-slate-700" />
            <p className="text-xs font-semibold text-slate-400">No nodes in this graph yet</p>
            <p className="max-w-xs text-[11px] text-slate-500">
              Pick a demo scenario from the header or ingest your own codebase to populate the graph.
            </p>
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[#1F2937] px-3 py-2">
        <button
          type="button"
          onClick={() => selectedId && onSelect(selectedId)}
          className="btn px-2 py-1"
          disabled={!selectedId}
        >
          <Crosshair className="h-3 w-3" />
          Recenter selection
        </button>
        <button type="button" onClick={() => onSelect(null)} className="btn btn-ghost px-2 py-1" disabled={!selectedId}>
          Clear selection
        </button>
        {onOpenWarRoom && (
          <button type="button" onClick={onOpenWarRoom} className="btn btn-agent ml-auto px-2 py-1">
            <Lock className="h-3 w-3" />
            Open War Room
          </button>
        )}
      </div>
    </div>
  );
}

function NodeShape({
  shape,
  radius,
  color,
  selected,
}: {
  shape: string;
  radius: number;
  color: string;
  selected: boolean;
}) {
  const stroke = selected ? '#F8FAFC' : color;
  const strokeWidth = selected ? 2.4 : 1.6;
  if (shape === 'square') {
    return (
      <rect
        x={-radius}
        y={-radius}
        width={radius * 2}
        height={radius * 2}
        rx={2.5}
        fill="#0B1220"
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }
  if (shape === 'diamond') {
    return (
      <polygon
        points={`0,${-radius - 2} ${radius + 2},0 0,${radius + 2} ${-radius - 2},0`}
        fill="#0B1220"
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }
  if (shape === 'hex') {
    const points = Array.from({ length: 6 }, (_, index) => {
      const angle = (Math.PI / 3) * index - Math.PI / 6;
      return `${Math.cos(angle) * radius},${Math.sin(angle) * radius}`;
    }).join(' ');
    return <polygon points={points} fill="#0B1220" stroke={stroke} strokeWidth={strokeWidth} />;
  }
  if (shape === 'shield') {
    const r = radius;
    return (
      <path
        d={`M0,${-r - 2} L${r},${-r / 2} L${r},${r / 2} Q0,${r + 4} ${-r},${r / 2} L${-r},${-r / 2} Z`}
        fill="#1A0B10"
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }
  if (shape === 'pill') {
    return (
      <rect
        x={-radius - 3}
        y={-radius + 2}
        width={(radius + 3) * 2}
        height={(radius - 2) * 2}
        rx={radius}
        fill="#08161C"
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }
  return <circle r={radius} fill="#0B1220" stroke={stroke} strokeWidth={strokeWidth} />;
}

/**
 * Deterministic concentric layout. Rank is derived from in-degree so the most
 * depended-upon symbols sit nearest the centre.
 */
export function layout(graph: PropertyGraph): Positioned[] {
  const CX = 450;
  const CY = 300;
  const nodes = graph.nodes;
  const entries: Positioned[] = [];

  const buckets: Record<NodeLabel, GraphNode[]> = {
    Symbol: [],
    File: [],
    Package: [],
    CVE: [],
    ADR: [],
    AgentSession: [],
  };
  for (const node of nodes) buckets[node.label].push(node);

  const symbols = buckets.Symbol
    .map((node) => ({ node, score: graph.inEdges(node.id).length * 3 + graph.outEdges(node.id).length }))
    .sort((a, b) => b.score - a.score || a.node.name.localeCompare(b.node.name));

  const inner = symbols.slice(0, Math.ceil(symbols.length * 0.34));
  const middle = symbols.slice(inner.length);

  const place = (list: Array<{ node: GraphNode; score?: number }>, radius: number, startAngle: number, spread: number, jitter = 0) => {
    list.forEach((entry, index) => {
      // Divide the arc by `list.length`, never `length - 1`: with a full 2π
      // spread the last index then lands back on the first, so two nodes got
      // exactly the same coordinate (signPayload on top of loadLegacyConfig).
      const angle =
        list.length === 1
          ? startAngle
          : startAngle + (spread / list.length) * index;
      const wobble = jitter ? (index % 2 === 0 ? jitter : -jitter) : 0;
      const r = radius + wobble;
      entries.push({
        node: entry.node,
        x: CX + Math.cos(angle) * r * 1.24,
        y: CY + Math.sin(angle) * r * 0.78,
        radius: NODE_RADIUS[entry.node.label],
      });
    });
  };

  place(inner.map((entry) => ({ node: entry.node })), 96, -Math.PI, Math.PI * 2, 0);
  place(middle.map((entry) => ({ node: entry.node })), 188, -Math.PI / 2, Math.PI * 2, 10);
  place(buckets.File.map((node) => ({ node })), 268, -Math.PI / 2.2, Math.PI * 2, 12);
  place(buckets.Package.map((node) => ({ node })), 300, Math.PI * 0.18, Math.PI * 0.64, 8);
  place(buckets.CVE.map((node) => ({ node })), 330, -Math.PI * 0.22, Math.PI * 0.44, 16);
  place(buckets.ADR.map((node) => ({ node })), 236, Math.PI * 0.78, Math.PI * 0.44, 8);
  place(buckets.AgentSession.map((node) => ({ node })), 348, Math.PI * 0.42, Math.PI * 0.36, 0);

  return entries;
}

/** Build the set of highlighted node/edge ids for the current selection. */
export function blastHighlights(
  graph: PropertyGraph,
  selectedId: string | null,
  hopDepth: number,
): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  if (!selectedId || !graph.hasNode(selectedId)) return { nodes, edges };
  nodes.add(selectedId);
  for (const direction of ['downstream', 'upstream'] as const) {
    for (const group of graph.traverse(selectedId, direction, hopDepth)) {
      for (const entry of group.entries) {
        nodes.add(entry.id);
        if (entry.path.length >= 2) {
          for (let index = 1; index < entry.path.length; index += 1) {
            const from = entry.path[index - 1];
            const to = entry.path[index];
            const edge = graph
              .outEdges(from)
              .find((candidate) => candidate.to === to) ??
              graph.inEdges(to).find((candidate) => candidate.from === from);
            if (edge) edges.add(edge.id);
          }
        }
      }
    }
  }
  return { nodes, edges };
}

export { EDGE_STYLES, LABEL_STYLES };
