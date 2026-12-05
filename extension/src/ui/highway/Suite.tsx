// SUITE: i test salvati del process group aperto, rilanciati tutti insieme (uno dopo l'altro).

import { useState } from 'preact/hooks';
import { evaluate, nodeRisk, pathOf, type HwGraph, type HwTest, type RunResult, type SuiteEntry } from '../../model/highway.ts';

export interface SuiteRow {
  key: string;
  state: 'waiting' | 'running' | 'ok' | 'ko' | 'error';
  detail?: string;
  res?: RunResult;
}

const STATE: Record<SuiteRow['state'], string> = {
  waiting: '… in attesa',
  running: '▶ in corso',
  ok: '✓ riuscito',
  ko: '✗ controlli falliti',
  error: '⚠ errore',
};

/** Componenti che un test attraversa (per gli avvisi su chi scrive fuori). */
function touched(graph: HwGraph, entry: SuiteEntry, test: HwTest) {
  const ids = entry.single ? new Set([entry.single]) : test.sel ? pathOf(graph, test.sel) : new Set<string>();
  return graph.nodes.filter((n) => ids.has(n.id));
}

export function SuitePanel({ graph, entries, tests, rows, running, loading, onRun, onOpen, onReload }: {
  graph: HwGraph;
  entries: SuiteEntry[];
  tests: Record<string, HwTest>;
  rows: SuiteRow[];
  running: boolean;
  loading: boolean;
  onRun: (keys: string[]) => void;
  onOpen: (key: string) => void;
  onReload: () => void;
}) {
  const [off, setOff] = useState<string[]>([]);
  const [ack, setAck] = useState(false);
  const chosen = entries.filter((e) => !off.includes(e.key));
  const writers = [...new Set(chosen.flatMap((e) => touched(graph, e, tests[e.key]).filter((n) => nodeRisk(n) === 'write').map((n) => n.name)))];
  const row = (k: string) => rows.find((r) => r.key === k);
  const done = rows.filter((r) => r.state === 'ok' || r.state === 'ko' || r.state === 'error');
  return (
    <div class="hw suite">
      <main class="hw-main">
        <div class="row" style={{ marginBottom: '8px' }}>
          <b class="grow">Test salvati in "{graph.name || 'NiFi Flow'}"</b>
          <button class="btn small" disabled={loading || running} onClick={onReload} title="Rilegge il process group aperto">
            {loading ? '…' : '↻'}
          </button>
        </div>
        {!entries.length ? (
          <div class="hint">
            Nessun test salvato in questo process group. Prepara un test in SINGLE o FLOW (ingresso e output atteso): viene salvato da
            solo e compare qui.
          </div>
        ) : (
          <table class="suite-table">
            <thead>
              <tr>
                <th />
                <th>Test</th>
                <th>Controlli</th>
                <th>Esito</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const t = tests[e.key];
                const r = row(e.key);
                const checks = r?.res ? evaluate(t.expect, r.res, t) : [];
                const failed = checks.filter((c) => c.ok === false);
                const n = Object.values(t.expect.counts).filter((c) => c.min !== undefined || c.max !== undefined).length + t.expect.attrs.filter((a) => a.op !== 'show').length + t.expect.content.length;
                const last = t.lastOk === undefined ? '' : t.lastOk ? ' · ultimo: ✓' : ' · ultimo: ✗';
                return (
                  <tr key={e.key} class={r?.state ?? ''}>
                    <td>
                      <input
                        type="checkbox"
                        disabled={running}
                        checked={!off.includes(e.key)}
                        onChange={() => setOff(off.includes(e.key) ? off.filter((x) => x !== e.key) : [...off, e.key])}
                      />
                    </td>
                    <td>
                      <b>{e.label}</b>
                      <div class="muted">
                        {e.single ? 'SINGLE' : 'FLOW'} · {t.samples.length} esempi{last}
                      </div>
                    </td>
                    <td class="muted">{n ? `${n} controlli` : 'nessun controllo'}</td>
                    <td>
                      {r ? STATE[r.state] : ''}
                      {r?.detail && <div class="error small-msg">{r.detail}</div>}
                      {failed.map((c, i) => (
                        <div key={i} class="muted">
                          ✗ {c.label} {c.detail ? `(${c.detail})` : ''}
                        </div>
                      ))}
                    </td>
                    <td>
                      <button class="btn small" disabled={running} onClick={() => onOpen(e.key)}>
                        Apri
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {done.length > 0 && !running && (
          <div class={'box ' + (done.every((r) => r.state === 'ok') ? 'ok' : 'error')} style={{ marginTop: '10px' }}>
            {done.filter((r) => r.state === 'ok').length} su {done.length} riusciti.
          </div>
        )}
      </main>
      <div class="suite-foot row">
        <div class="warnings grow">{writers.length > 0 && <div>{writers.join(', ')}: scrive davvero su sistemi esterni anche durante il test.</div>}</div>
        {writers.length > 0 && (
          <label class="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={ack} onChange={() => setAck(!ack)} /> Ho capito
          </label>
        )}
        <button class="btn primary" disabled={running || !chosen.length || (writers.length > 0 && !ack)} onClick={() => onRun(chosen.map((e) => e.key))}>
          ▶ Esegui {chosen.length} test
        </button>
      </div>
    </div>
  );
}
