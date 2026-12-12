// Finestra "Processor e code" di Structure: checklist dei processor del flusso legato (avvia, ferma, abilita,
// disabilita) e delle code (svuota). Le azioni partono subito su NiFi, non passano dalla bozza.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  DEFAULT_ORDERED,
  runOrderedStart,
  runOrderedStop,
  startPlan,
  stopPlan,
  type FlowEdge,
  type OrderedResult,
  type ProcProgress,
} from '../../model/ordered-run.ts';
import { matches, stateRows, type ProcRow, type QueueRow } from '../../model/state-rows.ts';
import type { StructureDraft } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { dropQueue } from '../../nifi/queues.ts';
import { fetchQueued, setProcessorState, type RunState } from '../../nifi/run-state.ts';
import { fetchSnapshot } from '../../nifi/snapshot.ts';
import { getSettings } from '../../settings.ts';
import { EscClose } from '../EscClose.tsx';

const val = (e: Event) => (e.target as HTMLInputElement).value;

const PROGRESS_LABEL: Record<ProcProgress, string> = {
  waiting: '… in attesa',
  working: '⟳ in corso',
  done: '✓ fatto',
  error: '✗ errore',
};

/** Avanzamento di una fermata o di un avvio in ordine: un elemento per processor, nell'ordine in cui si procede. */
interface Ordered {
  title: string;
  ids: string[];
  status: Record<string, ProcProgress>;
  /** Flowfile ancora in coda a monte del passo in corso. */
  left: number | null;
  /** Esito finale (vuoto finché il lavoro è in corso). */
  result: string;
}

const STATE_LABEL: Record<string, string> = {
  RUNNING: '▶ in esecuzione',
  STOPPED: '■ fermo',
  DISABLED: '⊘ disabilitato',
};

type Tab = 'procs' | 'queues';
type ProcFilter = 'all' | 'enabled' | 'RUNNING' | 'STOPPED' | 'DISABLED';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  draft: StructureDraft;
  /** Processor selezionati in Structure: partono già spuntati. */
  preselect: string[];
  onClose: () => void;
}

export function StatePanel({ api, adapter, draft, preselect, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('procs');
  const [procs, setProcs] = useState<ProcRow[] | null>(null);
  const [queues, setQueues] = useState<QueueRow[]>([]);
  const [checkedP, setCheckedP] = useState<Set<string>>(new Set(preselect));
  const [checkedQ, setCheckedQ] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [procFilter, setProcFilter] = useState<ProcFilter>(() => (getSettings().hideDisabled ? 'enabled' : 'all'));
  const [onlyFull, setOnlyFull] = useState(true);
  const [busy, setBusy] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [ordered, setOrdered] = useState<Ordered | null>(null);
  const [timeoutMin, setTimeoutMin] = useState(5);
  const cancelRef = useRef(false);

  const load = async () => {
    const t = draft.target!;
    const only = t.only ? new Set([...t.only, ...Object.values(draft.bindings)]) : undefined;
    const rows = stateRows(await fetchSnapshot(api, t.groupId), only);
    setProcs(rows.procs);
    setQueues(rows.queues);
    // via le spunte di quello che non c'è più
    setCheckedP((cur) => new Set([...cur].filter((id) => rows.procs.some((p) => p.id === id))));
    setCheckedQ((cur) => new Set([...cur].filter((id) => rows.queues.some((q) => q.id === id && q.queued > 0))));
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErrors([]);
    try {
      await fn();
    } catch (e) {
      setErrors((x) => [...x, (e as Error).message]);
    } finally {
      await load().catch((e) => setErrors((x) => [...x, (e as Error).message]));
      await adapter.refreshCanvas().catch(() => undefined);
      setBusy('');
    }
  };

  useEffect(() => {
    run('Lettura da NiFi…', async () => undefined);
  }, []);

  const shownP = (procs ?? []).filter(
    (p) => (procFilter === 'all' || (procFilter === 'enabled' ? p.state !== 'DISABLED' : p.state === procFilter)) && matches(filter, p.name, p.type, p.path),
  );
  const shownQ = queues.filter((q) => (!onlyFull || q.queued > 0) && matches(filter, q.from, q.to, q.rels.join(' '), q.path));
  const selP = (procs ?? []).filter((p) => checkedP.has(p.id));
  const selQ = queues.filter((q) => checkedQ.has(q.id));

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };
  const toggleAll = (ids: string[], set: Set<string>, setter: (s: Set<string>) => void) => {
    const all = ids.length > 0 && ids.every((id) => set.has(id));
    const next = new Set(set);
    for (const id of ids) all ? next.delete(id) : next.add(id);
    setter(next);
  };

  /** `from`: stati dei processor su cui agire (es. Abilita solo i disabilitati, Ferma solo quelli avviati). */
  const applyState = (target: RunState, label: string, from: (state: string) => boolean) => {
    const todo = selP.filter((p) => p.state !== target && from(p.state));
    if (!todo.length) return;
    if (target === 'RUNNING' && !confirm(`Avviare ${todo.length} processor su NiFi?`)) return;
    run(label, async () => {
      const errs: string[] = [];
      let i = 0;
      for (const p of todo) {
        setBusy(`${label} ${++i}/${todo.length}`);
        try {
          await setProcessorState(api, p.id, target);
        } catch (e) {
          errs.push(`${p.name}: ${(e as Error).message}`);
        }
      }
      setErrors(errs);
    });
  };

  const orderedRun = (kind: 'stop' | 'start') => {
    const stopping = kind === 'stop';
    const todo = selP.filter((p) => (stopping ? p.state === 'RUNNING' : p.state === 'STOPPED'));
    if (!todo.length) return;
    const ids = todo.map((p) => p.id);
    const edges: FlowEdge[] = queues.map((q) => ({ id: q.id, from: q.fromId, to: q.toId }));
    const outside = new Set((procs ?? []).filter((p) => !ids.includes(p.id)).map((p) => p.id));
    const plan = stopping ? stopPlan(ids, edges, outside) : startPlan(ids, edges);
    const ask = stopping
      ? `Fermare ${todo.length} processor in ordine, dalla sorgente al fondo? Per ogni livello si aspetta che le code a monte si svuotino (al massimo ${timeoutMin} min), così non si perdono flowfile.`
      : `Avviare ${todo.length} processor dal fondo verso la sorgente?`;
    if (!confirm(ask)) return;
    const name = (id: string) => procs?.find((p) => p.id === id)?.name ?? id;
    const order = plan.flatMap((st) => st.procs);
    const state: Ordered = {
      title: stopping ? 'Ferma e svuota in ordine' : 'Avvia dal fondo',
      ids: order,
      status: Object.fromEntries(order.map((id) => [id, 'waiting' as ProcProgress])),
      left: null,
      result: '',
    };
    cancelRef.current = false;
    setOrdered({ ...state });
    const groupId = draft.target!.groupId;
    run(stopping ? 'Fermata in ordine…' : 'Avvio in ordine…', async () => {
      const deps = {
        setState: async (id: string, st: 'RUNNING' | 'STOPPED') => {
          try {
            await setProcessorState(api, id, st);
          } catch (e) {
            throw new Error(`${name(id)}: ${(e as Error).message}`);
          }
        },
        queued: () => fetchQueued(api, groupId),
        sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
        now: () => Date.now(),
        cancelled: () => cancelRef.current,
        onProgress: (id: string | null, st: ProcProgress, note?: string) => {
          if (id === null) state.left = Number(note ?? 0);
          else {
            state.status[id] = st;
            if (st === 'working') state.left = null;
          }
          setOrdered({ ...state, status: { ...state.status } });
        },
      };
      const r: OrderedResult = stopping
        ? await runOrderedStop(plan, deps, { ...DEFAULT_ORDERED, timeoutMs: Math.max(1, timeoutMin) * 60_000 })
        : await runOrderedStart(plan, deps);
      const rest = r.untouched.length ? ` Non toccati: ${r.untouched.length} processor (restano come erano).` : '';
      state.left = null;
      state.result =
        r.outcome === 'done'
          ? stopping
            ? 'Fermati tutti, con le code svuotate.'
            : 'Avviati tutti.'
          : r.outcome === 'cancelled'
            ? 'Annullato.' + rest
            : r.outcome === 'timeout'
              ? `Tempo scaduto: le code a monte non si sono svuotate.${rest}`
              : 'Terminato con errori.' + rest;
      setOrdered({ ...state, status: { ...state.status } });
      setErrors(r.errors);
    });
  };

  const empty = () => {
    const todo = selQ.filter((q) => q.queued > 0);
    const n = todo.reduce((a, q) => a + q.queued, 0);
    if (!todo.length) return;
    if (!confirm(`Svuotare ${todo.length} code (${n} flowfile)? I flowfile vengono eliminati definitivamente.`)) return;
    run('Svuoto…', async () => {
      const errs: string[] = [];
      let i = 0;
      for (const q of todo) {
        setBusy(`Svuoto… ${++i}/${todo.length}`);
        try {
          await dropQueue(api, q.id);
        } catch (e) {
          errs.push(`${q.from} → ${q.to}: ${(e as Error).message}`);
        }
      }
      setErrors(errs);
    });
  };

  const count = (s: string) => (procs ?? []).filter((p) => p.state === s).length;
  const full = queues.filter((q) => q.queued > 0);
  const totalQueued = full.reduce((a, q) => a + q.queued, 0);
  const idsShown = tab === 'procs' ? shownP.map((p) => p.id) : shownQ.map((q) => q.id);
  const [set, setter] = tab === 'procs' ? [checkedP, setCheckedP] : [checkedQ, setCheckedQ];
  const allOn = idsShown.length > 0 && idsShown.every((id) => set.has(id));

  return (
    <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <EscClose onClose={() => !busy && onClose()} />
      <div class="picker state-panel">
        <header>
          <div class="state-top">
            <b>Processor e code su NiFi</b>
            <button class="btn small" disabled={!!busy} onClick={() => run('Lettura da NiFi…', async () => undefined)} title="Rileggi lo stato da NiFi">
              ↻ Aggiorna
            </button>
          </div>
          <div class="muted">Le azioni partono subito su NiFi, senza passare dalla bozza.</div>
          <div class="state-tabs">
            <button class={'btn small' + (tab === 'procs' ? ' on' : '')} onClick={() => setTab('procs')}>
              Processor ({procs?.length ?? '…'})
            </button>
            <button class={'btn small' + (tab === 'queues' ? ' on' : '')} onClick={() => setTab('queues')}>
              Code ({full.length} con flowfile, {totalQueued} in tutto)
            </button>
          </div>
          <div class="state-filters">
            <input type="text" placeholder="Filtra per nome, tipo, gruppo…" value={filter} onInput={(e) => setFilter(val(e))} />
            {tab === 'procs' ? (
              <select value={procFilter} onChange={(e) => setProcFilter(val(e) as ProcFilter)}>
                <option value="all">Tutti gli stati</option>
                <option value="enabled">Tutti tranne i disabilitati</option>
                <option value="RUNNING">In esecuzione ({count('RUNNING')})</option>
                <option value="STOPPED">Fermi ({count('STOPPED')})</option>
                <option value="DISABLED">Disabilitati ({count('DISABLED')})</option>
              </select>
            ) : (
              <label class="check">
                <input type="checkbox" checked={onlyFull} onChange={() => setOnlyFull(!onlyFull)} />
                Solo code con flowfile
              </label>
            )}
          </div>
          <label class="check state-all">
            <input type="checkbox" checked={allOn} disabled={!idsShown.length} onChange={() => toggleAll(idsShown, set, setter)} />
            {allOn ? 'Togli tutte le spunte' : 'Seleziona tutti quelli mostrati'}
          </label>
        </header>
        {procs === null ? (
          <div class="settings-body muted">{busy || 'Lettura da NiFi…'}</div>
        ) : tab === 'procs' ? (
          <ul class="state-list">
            {!shownP.length && <li class="muted">Nessun processor.</li>}
            {shownP.map((p) => (
              <li key={p.id} class={checkedP.has(p.id) ? 'on' : ''}>
                <label class="check">
                  <input type="checkbox" checked={checkedP.has(p.id)} onChange={() => toggle(checkedP, setCheckedP, p.id)} />
                  <span class={'st st-' + p.state.toLowerCase()}>{STATE_LABEL[p.state] ?? p.state}</span>
                  <span class="t" data-no-tr>{p.name}</span>
                  <span class="b" data-no-tr>
                    {p.type}
                    {p.path ? ` · ${p.path}` : ''}
                  </span>
                  {p.invalid && (
                    <span class="warn-inline" title="Configurazione non valida: NiFi non lo avvia">
                      non valido
                    </span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <ul class="state-list">
            {!shownQ.length && <li class="muted">{onlyFull ? 'Nessuna coda con flowfile.' : 'Nessuna coda.'}</li>}
            {shownQ.map((q) => (
              <li key={q.id} class={checkedQ.has(q.id) ? 'on' : ''}>
                <label class="check">
                  <input type="checkbox" checked={checkedQ.has(q.id)} onChange={() => toggle(checkedQ, setCheckedQ, q.id)} />
                  <span class={'qn' + (q.queued ? ' full' : '')}>{q.queued}</span>
                  <span class="t" data-no-tr>
                    {q.from} → {q.to}
                  </span>
                  <span class="b" data-no-tr>
                    {q.rels.join(', ')}
                    {q.path ? ` · ${q.path}` : ''}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <footer class="state-actions">
          {ordered && (
            <div class="state-ordered">
              <b>{ordered.title}</b>
              <ul class="state-list">
                {ordered.ids.map((id) => (
                  <li key={id}>
                    <span class={'st st-' + ordered.status[id]}>{PROGRESS_LABEL[ordered.status[id]]}</span>
                    <span class="t" data-no-tr>
                      {procs?.find((p) => p.id === id)?.name ?? id}
                    </span>
                  </li>
                ))}
              </ul>
              {ordered.left !== null && <div class="muted">{`Aspetto che le code a monte si svuotino: ${ordered.left} flowfile ancora in coda.`}</div>}
              {ordered.result && <div class="muted">{ordered.result}</div>}
              {ordered.result ? (
                <button class="btn small" onClick={() => setOrdered(null)}>
                  Nascondi
                </button>
              ) : (
                <button class="btn small danger" onClick={() => (cancelRef.current = true)} title="Interrompe: i processor non ancora toccati restano come sono">
                  Annulla
                </button>
              )}
            </div>
          )}
          {errors.length > 0 && <div class="error">{errors.join('\n')}</div>}
          <div class="state-buttons">
            {tab === 'procs' ? (
              <>
                <span class="muted">{selP.length} selezionati</span>
                <button class="btn" disabled={!!busy || !selP.some((p) => p.state !== 'RUNNING')} onClick={() => applyState('RUNNING', 'Avvio…', () => true)}>
                  ▶ Avvia
                </button>
                <button class="btn" disabled={!!busy || !selP.some((p) => p.state === 'RUNNING')} onClick={() => applyState('STOPPED', 'Fermo…', (st) => st === 'RUNNING')}>
                  ■ Ferma
                </button>
                <button class="btn" disabled={!!busy || !selP.some((p) => p.state === 'DISABLED')} onClick={() => applyState('STOPPED', 'Abilito…', (st) => st === 'DISABLED')} title="I processor disabilitati tornano fermi">
                  ✓ Abilita
                </button>
                <button
                  class="btn"
                  disabled={!!busy || !selP.some((p) => p.state === 'RUNNING')}
                  onClick={() => orderedRun('stop')}
                  title="Ferma i processor scelti dalla sorgente in giù, aspettando che le code si svuotino: nessun flowfile perso"
                >
                  ■ Ferma e svuota in ordine
                </button>
                <button
                  class="btn"
                  disabled={!!busy || !selP.some((p) => p.state === 'STOPPED')}
                  onClick={() => orderedRun('start')}
                  title="Avvia i processor scelti partendo dal fondo, così le code a valle sono pronte"
                >
                  ▶ Avvia dal fondo
                </button>
                <label class="check" title="Attesa massima per lo svuotamento delle code di ogni livello">
                  timeout
                  <input type="number" min={1} max={120} value={timeoutMin} style="width:3.5em" onInput={(e) => setTimeoutMin(Number(val(e)) || 5)} /> min
                </label>
                <button class="btn" disabled={!!busy || !selP.some((p) => p.state !== 'DISABLED')} onClick={() => applyState('DISABLED', 'Disabilito…', () => true)} title="Quelli in esecuzione vengono prima fermati">
                  ⊘ Disabilita
                </button>
              </>
            ) : (
              <>
                <span class="muted">
                  {selQ.length} selezionate · {selQ.reduce((a, q) => a + q.queued, 0)} flowfile
                </span>
                <button class="btn danger" disabled={!!busy || !selQ.some((q) => q.queued > 0)} onClick={empty}>
                  Svuota le selezionate
                </button>
              </>
            )}
            <span class="spacer" />
            {busy && <span class="muted">{busy}</span>}
            <button class="btn" disabled={!!busy} onClick={onClose}>
              Chiudi
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
