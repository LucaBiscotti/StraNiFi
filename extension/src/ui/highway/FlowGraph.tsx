// Grafo del process group per scegliere il tratto da provare: inizio, fine, nodi esclusi (barrati).

import { useState } from 'preact/hooks';
import { DIM } from '../../model/compile.ts';
import { testable, type FlowSel, type HwGraph, type HwNode } from '../../model/highway.ts';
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
  const nodes = graph.nodes;
  if (!nodes.length) return <div class="hint">Il process group aperto è vuoto.</div>;
  const dim = (n: HwNode) => DIM[n.kind === 'group' ? 'group' : n.kind];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    const d = dim(n);
    x0 = Math.min(x0, n.position.x);
    y0 = Math.min(y0, n.position.y);
    x1 = Math.max(x1, n.position.x + d.w);
    y1 = Math.max(y1, n.position.y + d.h);
  }
  const pad = 60;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const center = (n: HwNode) => ({ x: n.position.x + dim(n).w / 2, y: n.position.y + dim(n).h / 2 });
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
        <span class="muted">{TOOLS.find((t) => t.v === tool)!.hint}</span>
      </div>
      <svg class="graph" viewBox={`${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`} preserveAspectRatio="xMidYMin meet">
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
            testable(n) ? 'pick' : '',
          ].join(' ');
          const pick = testable(n) ? () => onPick(tool, n.id) : undefined;
          if (n.kind === 'funnel')
            return (
              <g key={n.id} class={cls} onClick={pick}>
                <title>Funnel</title>
                <circle cx={n.position.x + d.w / 2} cy={n.position.y + d.h / 2} r={d.w / 2} />
                {excluded.has(n.id) && <line x1={n.position.x} y1={n.position.y} x2={n.position.x + d.w} y2={n.position.y + d.h} class="strike" />}
              </g>
            );
          const label = n.name.length > 18 ? n.name.slice(0, 17) + '…' : n.name;
          return (
            <g key={n.id} class={cls} onClick={pick}>
              <title>
                {n.name}
                {n.type ? ` (${shortType(n.type)})` : ''}
              </title>
              <rect x={n.position.x} y={n.position.y} width={d.w} height={d.h} rx={10} />
              <text x={n.position.x + d.w / 2} y={n.position.y + d.h / 2 + (n.type ? 0 : 14)} text-anchor="middle" class="t1">
                {label}
              </text>
              {n.type && (
                <text x={n.position.x + d.w / 2} y={n.position.y + d.h / 2 + 40} text-anchor="middle" class="t2">
                  {shortType(n.type)}
                </text>
              )}
              {excluded.has(n.id) && <line x1={n.position.x} y1={n.position.y} x2={n.position.x + d.w} y2={n.position.y + d.h} class="strike" />}
              {n.id === sel.start && (
                <text x={n.position.x + 14} y={n.position.y - 14} class="role">
                  ▶ INIZIO
                </text>
              )}
              {ends.has(n.id) && (
                <text x={n.position.x + d.w - 14} y={n.position.y - 14} text-anchor="end" class="role">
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
