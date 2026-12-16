// Grafo del process group per scegliere il tratto da provare: inizio, fine, nodi esclusi (barrati).

import { useEffect, useRef, useState } from 'preact/hooks';
import { DIM } from '../../model/compile.ts';
import { startable, type FlowSel, type HwGraph, type HwNode } from '../../model/highway.ts';
import { shortType } from '../../nifi/types.ts';

export type Tool = 'start' | 'end' | 'exclude';

export const TOOLS: { v: Tool; label: string; hint: string }[] = [
  { v: 'start', label: 'Inizio', hint: 'Clic su un processor: il test parte da lì' },
  { v: 'end', label: 'Fine', hint: 'Clic su uno o più componenti: il test si ferma dopo di loro' },
  { v: 'exclude', label: 'Escludi', hint: 'Clic su un componente: il test non ci passa (i flowfile diretti lì vengono catturati)' },
];

/** Applica uno strumento a un nodo. */
export function applyTool(sel: FlowSel, tool: Tool, id: string): FlowSel {
  const toggle = (list: string[]) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  if (tool === 'start') return { start: id, ends: sel.ends.filter((x) => x !== id), excluded: sel.excluded.filter((x) => x !== id) };
  if (tool === 'end') return { ...sel, ends: toggle(sel.ends), excluded: sel.excluded.filter((x) => x !== id) };
  if (id === sel.start) return sel;
  return { ...sel, excluded: toggle(sel.excluded), ends: sel.ends.filter((x) => x !== id) };
}

export function FlowGraph({ graph, sel, path, exitNodes, onPick }: {
  graph: HwGraph;
  sel: FlowSel;
  path: Set<string>;
  /** Nodi da cui parte almeno un'uscita catturata. */
  exitNodes: Set<string>;
  onPick: (tool: Tool, id: string) => void;
}) {
  const [tool, setTool] = useState<Tool>(sel.start ? 'exclude' : 'start');
  // Vista (viewBox): si sposta trascinando e si ingrandisce con la rotellina; "Adatta" torna a tutto il gruppo.
  const [view, setView] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const justDragged = useRef(false);
  const nodes = graph.nodes;
  useEffect(() => setView(null), [graph.groupId, nodes.length]);
  if (!nodes.length) return <div class="hint">Il process group aperto è vuoto.</div>;
  const P = (n: HwNode) => n.view ?? n.position;
  const dim = (n: HwNode) => DIM[n.kind === 'group' ? 'group' : n.kind];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    const d = dim(n);
    x0 = Math.min(x0, P(n).x);
    y0 = Math.min(y0, P(n).y);
    x1 = Math.max(x1, P(n).x + d.w);
    y1 = Math.max(y1, P(n).y + d.h);
  }
  const pad = 60;
  const fit = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  const vb = view ?? fit;
  /** Da coordinate dello schermo a coordinate del disegno. */
  const toSvg = (cx: number, cy: number) => {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 };
    const p = svg.createSVGPoint();
    p.x = cx;
    p.y = cy;
    const r = p.matrixTransform(m.inverse());
    return { x: r.x, y: r.y };
  };
  const zoomAt = (cx: number, cy: number, f: number) => {
    const p = toSvg(cx, cy);
    // Non oltre 8 volte più vicino né 4 volte più lontano della vista intera.
    const w = Math.min(fit.w * 4, Math.max(fit.w / 8, vb.w * f));
    const k = w / vb.w;
    setView({ x: p.x - (p.x - vb.x) * k, y: p.y - (p.y - vb.y) * k, w, h: vb.h * k });
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, e.deltaY > 0 ? 1.15 : 1 / 1.15);
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) {
      d.moved = true;
      svgRef.current?.setPointerCapture(d.id);
    }
    const a = toSvg(d.x, d.y);
    const b = toSvg(e.clientX, e.clientY);
    d.x = e.clientX;
    d.y = e.clientY;
    setView({ ...vb, x: vb.x - (b.x - a.x), y: vb.y - (b.y - a.y) });
  };
  const onUp = () => {
    // Un trascinamento non è un clic: il nodo sotto il puntatore non va scelto.
    justDragged.current = !!drag.current?.moved;
    drag.current = null;
  };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const center = (n: HwNode) => ({ x: P(n).x + dim(n).w / 2, y: P(n).y + dim(n).h / 2 });
  const excluded = new Set(sel.excluded);
  const ends = new Set(sel.ends);
  return (
    <div class="graph-wrap">
      <div class="row graph-tools">
        <div class="seg">
          {TOOLS.map((t) => (
            <button key={t.v} class={tool === t.v ? 'on' : ''} onClick={() => setTool(t.v)} title={t.hint}>
              {t.label}
            </button>
          ))}
        </div>
        <span class="muted grow">{TOOLS.find((t) => t.v === tool)!.hint}</span>
        <div class="seg">
          <button title="Ingrandisci" onClick={() => setView({ x: vb.x + vb.w * 0.1, y: vb.y + vb.h * 0.1, w: vb.w * 0.8, h: vb.h * 0.8 })}>
            ＋
          </button>
          <button title="Rimpicciolisci" onClick={() => setView({ x: vb.x - vb.w * 0.125, y: vb.y - vb.h * 0.125, w: vb.w * 1.25, h: vb.h * 1.25 })}>
            −
          </button>
          <button title="Tutto il gruppo" onClick={() => setView(null)}>
            Adatta
          </button>
        </div>
      </div>
      <svg
        ref={svgRef}
        class={'graph' + (view ? ' moved' : '')}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        preserveAspectRatio="xMidYMin meet"
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDblClick={(e) => e.target === e.currentTarget && setView(null)}
      >
        <title>Trascina per spostare, rotellina per ingrandire</title>
        <defs>
          <marker id="hw-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#8a989f" />
          </marker>
        </defs>
        {graph.edges.map((e) => {
          const a = byId.get(e.from);
          const b = e.to ? byId.get(e.to) : undefined;
          if (!a || !b || a === b) return null;
          const inside = path.has(a.id) && path.has(b.id);
          const leaving = path.has(a.id) && !path.has(b.id);
          const pts = [center(a), ...e.bends, center(b)].map((p) => `${p.x},${p.y}`).join(' ');
          return (
            <polyline
              key={e.id}
              points={pts}
              fill="none"
              class={inside ? 'e-in' : leaving ? 'e-out' : 'e-off'}
              marker-end="url(#hw-arrow)"
            >
              <title>{e.rels.join(', ') || e.fromPort || ''}</title>
            </polyline>
          );
        })}
        {nodes.map((n) => {
          const d = dim(n);
          const cls = [
            'n',
            n.kind,
            path.has(n.id) ? 'in' : 'off',
            excluded.has(n.id) ? 'ex' : '',
            n.id === sel.start ? 'start' : '',
            ends.has(n.id) ? 'end' : '',
            exitNodes.has(n.id) ? 'exit' : '',
            startable(n) ? 'pick' : '',
          ].join(' ');
          const pick = startable(n)
            ? () => {
                if (justDragged.current) return;
                onPick(tool, n.id);
              }
            : undefined;
          if (n.kind === 'funnel')
            return (
              <g key={n.id} class={cls} onClick={pick}>
                <title>Funnel</title>
                <circle cx={P(n).x + d.w / 2} cy={P(n).y + d.h / 2} r={d.w / 2} />
                {excluded.has(n.id) && <line x1={P(n).x} y1={P(n).y} x2={P(n).x + d.w} y2={P(n).y + d.h} class="strike" />}
              </g>
            );
          const label = n.name.length > 18 ? n.name.slice(0, 17) + '…' : n.name;
          return (
            <g key={n.id} class={cls} onClick={pick}>
              <title>
                {n.name}
                {n.type ? ` (${shortType(n.type)})` : ''}
              </title>
              <rect x={P(n).x} y={P(n).y} width={d.w} height={d.h} rx={10} />
              <text x={P(n).x + d.w / 2} y={P(n).y + d.h / 2 + (n.type ? 0 : 14)} text-anchor="middle" class="t1">
                {label}
              </text>
              {n.type && (
                <text x={P(n).x + d.w / 2} y={P(n).y + d.h / 2 + 40} text-anchor="middle" class="t2">
                  {shortType(n.type)}
                </text>
              )}
              {excluded.has(n.id) && <line x1={P(n).x} y1={P(n).y} x2={P(n).x + d.w} y2={P(n).y + d.h} class="strike" />}
              {n.id === sel.start && (
                <text x={P(n).x + 14} y={P(n).y - 14} class="role">
                  ▶ INIZIO
                </text>
              )}
              {ends.has(n.id) && (
                <text x={P(n).x + d.w - 14} y={P(n).y - 14} text-anchor="end" class="role">
                  FINE ■
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
