// TEMPO dal vivo: dove sono i flowfile lungo il percorso e quanti processor mancano al traguardo.

import type { LiveView } from '../../model/highway.ts';

const steps = (n: number) => (n === 1 ? '1 processor' : `${n} processor`);

export function LivePanel({ v }: { v: LiveView }) {
  const done = v.inside === 0 && v.behind === undefined;
  // Avanzamento: quanto hanno già percorso i più indietro, rispetto a tutta la strada.
  const pct = v.total > 0 ? Math.round(((v.total - (v.behind ?? 0)) / v.total) * 100) : 100;
  return (
    <div class="live">
      <div class="live-head">
        <b>Dal vivo</b>
        <span>{`${v.arrived} arrivati al traguardo`}</span>
        <span>{`${v.inside} ancora nel percorso`}</span>
        {v.behind !== undefined ? (
          <span>
            {v.behind === v.ahead ? `Mancano ${steps(v.behind)} al traguardo` : `I più indietro: mancano ${steps(v.behind)} · i più avanti: ${steps(v.ahead!)}`}
          </span>
        ) : (
          <span>{done ? 'Percorso vuoto' : ''}</span>
        )}
      </div>
      <div class="live-bar" title={`${pct}% della strada fatta dai più indietro`}>
        <div style={{ width: `${pct}%` }} />
      </div>
      <ol class="live-track">
        {v.nodes.map((n) => {
          const here = n.queued > 0 || n.active > 0;
          return (
            <li key={n.id} class={(here ? 'here ' : '') + n.kind}>
              <span class="live-dot" />
              <span class="grow live-name" title={n.name}>
                {n.name}
              </span>
              {n.queued > 0 && <span class="live-q">{`${n.queued} in coda`}</span>}
              {n.active > 0 && <span class="live-a">al lavoro</span>}
              <span class="muted live-left">{n.left !== undefined ? `mancano ${n.left}` : 'fuori strada'}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
