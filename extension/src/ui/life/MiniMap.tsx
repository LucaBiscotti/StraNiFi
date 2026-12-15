// Mini-mappa del flusso in Life: i componenti dello stesso process group del processor corrente,
// disegnati con le posizioni che avranno sul canvas. Clic su un processor per andarci.

import { DIM, type Plan, type PlanComponent } from '../../model/compile.ts';

export function MiniMap({ plan, scope, current, onPick }: { plan: Plan; scope: string; current?: string; onPick: (uid: string) => void }) {
  const comps = plan.components.filter((c) => c.scope === scope);
  if (!comps.length) return null;
  const byKey = new Map(comps.map((c) => [c.key, c]));
  // Le porte di un sottogruppo stanno in un altro scope: le disegno sul gruppo.
  const resolve = (key: string): PlanComponent | undefined => byKey.get(key) ?? byKey.get(key.split(':')[0]);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const c of comps) {
    const d = DIM[c.kind];
    x0 = Math.min(x0, c.position.x);
    y0 = Math.min(y0, c.position.y);
    x1 = Math.max(x1, c.position.x + d.w);
    y1 = Math.max(y1, c.position.y + d.h);
  }
  const pad = 40;
  const center = (c: PlanComponent) => ({ x: c.position.x + DIM[c.kind].w / 2, y: c.position.y + DIM[c.kind].h / 2 });
  return (
    <svg class="minimap" viewBox={`${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`} preserveAspectRatio="xMidYMin meet">
      {plan.connections
        .filter((k) => k.scope === scope)
        .map((k, i) => {
          const a = resolve(k.from);
          const b = resolve(k.to);
          if (!a || !b || a === b) return null;
          const p = center(a);
          const q = center(b);
          const pts = [p, ...k.bends, q].map((pt) => `${pt.x},${pt.y}`).join(' ');
          return <polyline key={i} points={pts} fill="none" stroke="#9aa7ad" stroke-width="8" />;
        })}
      {comps.map((c) => {
        const d = DIM[c.kind];
        const on = c.key === current;
        const pick = (c.kind === 'processor' || c.kind === 'group') && !c.key.includes(':') ? () => onPick(c.key) : undefined;
        if (c.kind === 'funnel')
          return <circle key={c.key} cx={c.position.x + d.w / 2} cy={c.position.y + d.h / 2} r={d.w / 2} fill="#fff" stroke="#728e9b" stroke-width="6" />;
        return (
          <g key={c.key} class={pick ? 'pick' : ''} onClick={pick}>
            <title>{c.name}</title>
            <rect
              x={c.position.x}
              y={c.position.y}
              width={d.w}
              height={d.h}
              rx={8}
              fill={on ? '#004849' : c.kind === 'group' ? '#e3ecef' : c.kind === 'processor' ? '#fff' : '#f4f6f7'}
              stroke={on ? '#004849' : '#728e9b'}
              stroke-width={c.kind === 'group' ? 6 : 4}
              stroke-dasharray={c.kind === 'group' ? '16 10' : undefined}
            />
            {(c.kind === 'processor' || c.kind === 'group') && (
              <text x={c.position.x + d.w / 2} y={c.position.y + d.h / 2 + 14} text-anchor="middle" font-size="40" fill={on ? '#fff' : '#262626'}>
                {c.name.length > 16 ? c.name.slice(0, 15) + '…' : c.name}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
