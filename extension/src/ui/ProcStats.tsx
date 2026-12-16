// Resoconto per processor: quanto ha lavorato, quanti flowfile e dati, dove li ha mandati, errori.
// Lo usano i risultati di Autostrade (a fine test) e il Live Log (sui processor scelti).

import { durationText, sizeText } from '../model/highway.ts';
import { slowest, type ProcStat } from '../model/highway-stats.ts';
import { shortType } from '../nifi/types.ts';

export function ProcStats({ stats, title = 'Processor', windowNote }: { stats: ProcStat[]; title?: string; windowNote?: string }) {
  if (!stats.length) return null;
  const slow = slowest(stats);
  const maxWork = Math.max(1, ...stats.map((s) => s.workMs));
  return (
    <div class="proc-stats">
      <h3>{title}</h3>
      {windowNote && <div class="muted">{windowNote}</div>}
      <table>
        <thead>
          <tr>
            <th>Processor</th>
            <th title="Tempo totale passato a lavorare (somma dei task)">Lavoro</th>
            <th title="Dal primo all'ultimo momento in cui ha lavorato, contando dall'inizio">Attivo</th>
            <th>Task</th>
            <th>Entrati</th>
            <th>Usciti</th>
            <th>Dati</th>
            <th>Dove li ha mandati</th>
            <th>Errori</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => {
            const idle = s.tasks === 0 && s.in === 0 && s.out === 0;
            const bad = s.errors > 0 || s.routes.some((r) => r.bad);
            return (
              <tr key={s.id} class={(idle ? 'idle ' : '') + (bad ? 'bad' : '')}>
                <td class="ps-name">
                  <div title={s.name}>
                    {s.name}
                    {slow?.id === s.id && <span class="ps-slow" title="Il processor che ha lavorato più a lungo">più lento</span>}
                  </div>
                  {s.type && <div class="muted">{shortType(s.type)}</div>}
                </td>
                {idle ? (
                  <td colSpan={6} class="muted">
                    non eseguito
                  </td>
                ) : (
                  <>
                    <td>
                      <div>{durationText(s.workMs)}</div>
                      <div class="ps-bar">
                        <div style={{ width: `${Math.round((s.workMs / maxWork) * 100)}%` }} />
                      </div>
                      {s.tasks > 0 && <div class="muted">{`${durationText(s.workMs / s.tasks)} a task`}</div>}
                    </td>
                    <td>{s.firstMs !== undefined ? `${durationText(s.firstMs)} → ${durationText(s.lastMs ?? s.firstMs)}` : '—'}</td>
                    <td>
                      {s.tasks}
                      {s.maxThreads > 1 && <div class="muted">{`${s.maxThreads} thread insieme`}</div>}
                    </td>
                    <td>{s.in}</td>
                    <td>{s.out}</td>
                    <td>
                      {s.bytesIn || s.bytesOut ? (
                        <>
                          <div>{`↓ ${sizeText(s.bytesIn)}`}</div>
                          <div>{`↑ ${sizeText(s.bytesOut)}`}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </>
                )}
                <td>
                  {s.routes.length
                    ? s.routes.map((r) => (
                        <span key={r.name} class={'ps-route' + (r.bad ? ' bad' : '')}>
                          {r.name}: {r.count}
                        </span>
                      ))
                    : idle
                      ? ''
                      : '—'}
                </td>
                <td>
                  {s.errors || s.warnings ? (
                    <>
                      {s.errors > 0 && <span class="ps-err">{`${s.errors} errori`}</span>}
                      {s.warnings > 0 && <span class="ps-warn">{`${s.warnings} avvisi`}</span>}
                      {s.messages.map((m, i) => (
                        <div key={i} class="ps-msg" title={m}>
                          {m}
                        </div>
                      ))}
                    </>
                  ) : idle ? (
                    ''
                  ) : (
                    <span class="ps-ok">nessuno</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
