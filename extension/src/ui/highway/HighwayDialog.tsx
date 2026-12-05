// Highway: prova un processor da solo (SINGLE) o un tratto di flusso (FLOW) del process group aperto,
// con flowfile di esempio in ingresso e l'output atteso preimpostato.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  attrDiff,
  defaultTest,
  emptySample,
  exitsOf,
  graphOf,
  nodeRisk,
  pathOf,
  riskOf,
  suggestedAttrs,
  testable,
  type FlowSel,
  type HwGraph,
  type HwNode,
  type HwTest,
  type RunResult,
} from '../../model/highway.ts';
import { leftoverGroups, planRun, removeTestGroup, runHighway, TEMP_PREFIX, type Cancel } from '../../model/highway-run.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { loadCatalog, type Catalog } from '../../nifi/catalog.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { fetchSnapshot } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';
import { loadHighwayTests, saveHighwayTests } from '../../storage.ts';
import { Header } from '../Header.tsx';
import { HIGHWAY_SVG } from '../icons.tsx';
import { ExpectEditor } from './ExpectEditor.tsx';
import { applyTool, FlowGraph } from './FlowGraph.tsx';
import { InputEditor } from './InputEditor.tsx';
import { Results } from './Results.tsx';

type Mode = 'flow' | 'single';
type Tab = 'path' | 'input' | 'expect' | 'results';

const NO_SEL: FlowSel = { ends: [], excluded: [] };
const val = (e: Event) => (e.target as HTMLInputElement).value;

function ProcList({ graph, current, onPick }: { graph: HwGraph; current?: string; onPick: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  const procs = graph.nodes
    .filter((n) => n.kind === 'processor' && (!f || n.name.toLowerCase().includes(f) || (n.type ?? '').toLowerCase().includes(f)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <>
      <input type="text" placeholder="Cerca processor…" value={filter} onInput={(e) => setFilter(val(e))} />
      <ul class="proc-list hw-list">
        {procs.map((n) => (
          <li key={n.id} class={n.id === current ? 'on' : ''} onClick={() => onPick(n.id)}>
            <span class={'run-dot ' + (n.state ?? '').toLowerCase()} title={n.state} />
            <span class="grow">
              {n.name}
              <div class="muted">
                {shortType(n.type ?? '')}
                {n.source ? ' · sorgente' : ''}
                {riskOf(n.type) === 'write' ? ' · ⚠ scrive fuori' : ''}
              </div>
            </span>
          </li>
        ))}
        {!procs.length && <li class="muted">Nessun processor in questo gruppo.</li>}
      </ul>
    </>
  );
}

function NodeList({ graph, sel, path, onChange }: { graph: HwGraph; sel: FlowSel; path: Set<string>; onChange: (s: FlowSel) => void }) {
  const nodes = graph.nodes.filter(testable).sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  const label = (n: HwNode) => (n.kind === 'funnel' ? 'Funnel' : n.name);
  return (
    <ul class="node-list">
      {nodes.map((n) => {
        const ex = sel.excluded.includes(n.id);
        const isStart = sel.start === n.id;
        const isEnd = sel.ends.includes(n.id);
        return (
          <li key={n.id} class={(path.has(n.id) ? 'in' : 'off') + (ex ? ' ex' : '')}>
            <input
              type="checkbox"
              checked={!ex}
              disabled={isStart}
              title={ex ? 'Escluso: il test non ci passa' : 'Incluso (se raggiungibile dall\'inizio)'}
              onChange={() => onChange(applyTool(sel, 'exclude', n.id))}
            />
            <span class="grow nm" title={n.type ? shortType(n.type) : n.kind}>
              {label(n)}
              {n.kind === 'group' && <span class="muted"> (gruppo)</span>}
            </span>
            <button class={'role-btn' + (isStart ? ' on' : '')} title="Il test parte da qui" disabled={n.kind === 'group'} onClick={() => onChange(applyTool(sel, 'start', n.id))}>
              ▶
            </button>
            <button class={'role-btn' + (isEnd ? ' on' : '')} title="Il test si ferma dopo questo" onClick={() => onChange(applyTool(sel, 'end', n.id))}>
              ■
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function HighwayDialog({ api, adapter, info, onClose }: { api: NiFiApi; adapter: UiAdapter; info: NiFiInfo; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('single');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [graph, setGraph] = useState<HwGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tests, setTests] = useState<Record<string, HwTest>>({});
  const [proc, setProc] = useState<string>();
  const [canvasPick, setCanvasPick] = useState<string>();
  const [tab, setTab] = useState<Tab>('input');
  const [leftovers, setLeftovers] = useState<{ id: string; name: string }[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const cancel = useRef<Cancel>({ cancelled: false });
  const [results, setResults] = useState<Record<string, RunResult>>({});
  const [ack, setAck] = useState(false);

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [cat, groupId] = await Promise.all([loadCatalog(api), adapter.currentGroupId()]);
      const snap = await fetchSnapshot(api, groupId);
      // I gruppi di test rimasti non fanno parte del flusso.
      const temp = new Set(snap.components.filter((c) => c.kind === 'group' && c.name.startsWith(TEMP_PREFIX)).map((c) => c.id));
      snap.components = snap.components.filter((c) => !temp.has(c.id));
      for (const id of temp) delete snap.children[id];
      snap.connections = snap.connections.filter((c) => !temp.has(c.source.groupId) && !temp.has(c.destination.groupId));
      const g = graphOf(snap, cat);
      setCatalog(cat);
      setGraph(g);
      setLeftovers(await leftoverGroups(api, groupId));
      const sel = await adapter.selection();
      const picked = sel.find((s) => s.kind === 'processor' && g.nodes.some((n) => n.id === s.id))?.id;
      setCanvasPick(picked);
      setProc((cur) => picked ?? (cur && g.nodes.some((n) => n.id === cur) ? cur : undefined));
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    loadHighwayTests().then(setTests);
    load();
  }, []);

  const key = mode === 'single' ? (proc ? `s:${proc}` : undefined) : graph ? `f:${graph.groupId}` : undefined;
  const fresh = (): HwTest => ({ ...defaultTest(), sel: mode === 'flow' ? { ...NO_SEL, start: canvasPick } : undefined });
  const test = key ? (tests[key] ?? fresh()) : undefined;
  const update = (fn: (t: HwTest) => void) => {
    if (!key) return;
    setTests((prev) => {
      const t = structuredClone(prev[key] ?? fresh());
      fn(t);
      const next = { ...prev, [key]: t };
      saveHighwayTests(next);
      return next;
    });
  };

  const sel = test?.sel ?? NO_SEL;
  const included = useMemo(
    () => (!graph ? new Set<string>() : mode === 'single' ? new Set(proc ? [proc] : []) : pathOf(graph, sel)),
    [graph, mode, proc, sel],
  );
  const exits = useMemo(() => (graph ? exitsOf(graph, included) : []), [graph, included]);
  const plan = useMemo(() => (graph && test ? planRun(graph, test, mode === 'single' ? proc : undefined) : undefined), [graph, test, mode, proc]);
  const planError = !plan ? (mode === 'single' ? 'Scegli un processor da provare.' : '') : 'error' in plan ? plan.error : '';
  const nodes = graph?.nodes.filter((n) => included.has(n.id)) ?? [];
  const start = graph?.nodes.find((n) => n.id === (mode === 'single' ? proc : sel.start));
  const writers = nodes.filter((n) => nodeRisk(n) === 'write');
  const consumers = nodes.filter((n) => nodeRisk(n) === 'consume');
  useEffect(() => setAck(false), [key, writers.map((n) => n.id).join()]);
  const result = key ? results[key] : undefined;

  const suggestions = useMemo(() => {
    const seen = new Set(suggestedAttrs(nodes));
    for (const ex of result?.exits ?? [])
      for (const f of ex.flowfiles) for (const d of attrDiff(f.attributes, result!.samples)) if (d.change !== 'same') seen.add(d.name);
    return [...seen].sort();
  }, [nodes, result]);

  const run = async () => {
    if (!plan || 'error' in plan || !catalog || !key || !graph) return;
    const k = key;
    cancel.current = { cancelled: false };
    setRunning('Avvio…');
    setTab('results');
    const res = await runHighway(api, catalog, plan, setRunning, cancel.current);
    setResults((r) => ({ ...r, [k]: res }));
    setRunning(null);
    await adapter.refreshCanvas();
    setLeftovers(await leftoverGroups(api, graph.groupId).catch(() => []));
  };

  const removeGroups = async (ids: string[]) => {
    setRunning('Rimuovo i gruppi di test…');
    for (const id of ids) await removeTestGroup(api, id).catch(() => {});
    setRunning(null);
    if (graph) setLeftovers(await leftoverGroups(api, graph.groupId).catch(() => []));
    await adapter.refreshCanvas();
  };

  const tabs: { id: Tab; label: string }[] = [
    ...(mode === 'flow' ? [{ id: 'path' as Tab, label: 'Percorso' }] : []),
    { id: 'input', label: 'Ingresso' },
    { id: 'expect', label: 'Output atteso' },
    { id: 'results', label: 'Risultati' },
  ];
  const switchMode = (m: Mode) => {
    setMode(m);
    setTab(m === 'flow' ? 'path' : 'input');
  };

  return (
    <>
      <Header title="Highway" svg={HIGHWAY_SVG} info={info} adapter={adapter} onClose={onClose}>
        <div class="steps">
          {(['flow', 'single'] as Mode[]).map((m) => (
            <button key={m} class={'step' + (mode === m ? ' on' : '')} onClick={() => switchMode(m)}>
              {m === 'flow' ? 'FLOW' : 'SINGLE'}
            </button>
          ))}
        </div>
      </Header>
      <div class="dlg-body">
        {leftovers.length > 0 && (
          <div class="banner exp">
            <span class="grow">
              {leftovers.length === 1 ? 'È rimasto un gruppo di test' : `Sono rimasti ${leftovers.length} gruppi di test`} in questo process group.
            </span>
            <button class="btn small" disabled={!!running} onClick={() => removeGroups(leftovers.map((l) => l.id))}>
              Rimuovi
            </button>
          </div>
        )}
        {loadError ? (
          <div class="placeholder">
            <div class="error">Non riesco a leggere il flusso da NiFi: {loadError}</div>
            <button class="btn" onClick={load}>
              Riprova
            </button>
          </div>
        ) : !graph || !catalog ? (
          <div class="placeholder">Lettura del process group aperto…</div>
        ) : (
          <div class="hw">
            <aside class="hw-side">
              <div class="row">
                <b class="grow" title="Il process group aperto sul canvas">
                  {graph.name || 'NiFi Flow'}
                </b>
                <button class="btn small" disabled={loading || !!running} onClick={load} title="Rilegge il process group aperto (e la selezione sul canvas)">
                  {loading ? '…' : '↻'}
                </button>
              </div>
              {mode === 'single' ? (
                <ProcList graph={graph} current={proc} onPick={setProc} />
              ) : (
                <>
                  <p class="muted">
                    Spunta i componenti da attraversare, ▶ per l'inizio, ■ per le fini. {included.size ? `Nel tratto: ${included.size} · uscite: ${exits.length}.` : ''}
                  </p>
                  <NodeList graph={graph} sel={sel} path={included} onChange={(s) => update((t) => (t.sel = s))} />
                </>
              )}
            </aside>
            <main class="hw-main">
              <div class="tabs">
                {tabs.map((t) => (
                  <button key={t.id} class={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
                    {t.label}
                    {t.id === 'results' && result ? <span class={'count' + (result.error ? ' bad' : '')}>{result.exits.reduce((n, e) => n + e.count, 0)}</span> : null}
                  </button>
                ))}
                <div class="grow" />
                {start && (
                  <span class="muted hw-what">
                    {mode === 'single' ? `${start.name} (${shortType(start.type ?? '')})` : `da ${start.name}`}
                  </span>
                )}
              </div>
              <div class="hw-content">
                {!test ? (
                  <div class="hint">Scegli a sinistra il processor da provare (o selezionalo sul canvas prima di aprire Highway).</div>
                ) : tab === 'path' ? (
                  <FlowGraph
                    graph={graph}
                    sel={sel}
                    path={included}
                    exitNodes={new Set(exits.map((x) => x.nodeId))}
                    onPick={(tool, id) => update((t) => (t.sel = applyTool(t.sel ?? NO_SEL, tool, id)))}
                  />
                ) : tab === 'input' ? (
                  <InputEditor test={test} update={update} start={start} incoming={start ? graph.edges.filter((e) => e.to === start.id) : []} api={api} flow={mode === 'flow'} />
                ) : tab === 'expect' ? (
                  <ExpectEditor test={test} update={update} exits={exits} suggestions={suggestions} />
                ) : (
                  <Results
                    result={result}
                    test={test}
                    onUseAsSample={(s) => {
                      update((t) => {
                        t.samples = [...t.samples.filter((x) => x.content || x.attributes.length), s];
                        if (!t.samples.length) t.samples = [emptySample()];
                      });
                      setTab('input');
                    }}
                    onRemoveKept={(id) => removeGroups([id])}
                  />
                )}
              </div>
            </main>
          </div>
        )}
        <div class="footer">
          <div class="warnings">
            {planError && <div>{planError}</div>}
            {consumers.length > 0 && <div>{consumers.map((n) => n.name).join(', ')}: legge o consuma dati veri (es. file, topic, tabelle).</div>}
            {writers.length > 0 && <div>{writers.map((n) => n.name).join(', ')}: scrive davvero su sistemi esterni anche durante il test.</div>}
          </div>
          {writers.length > 0 && (
            <label class="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={ack} onChange={() => setAck(!ack)} /> Ho capito
            </label>
          )}
          {test && (
            <>
              <label class="row muted" title="Oltre questo tempo il test si ferma comunque">
                max
                <input type="number" min={5} max={600} style={{ width: '64px' }} value={test.timeoutSec} onInput={(e) => update((t) => (t.timeoutSec = Math.max(5, +val(e) || 30)))} />s
              </label>
              <label class="check muted" style={{ margin: 0 }} title="Il gruppo temporaneo resta sul canvas per guardarlo in NiFi">
                <input type="checkbox" checked={test.keep} onChange={() => update((t) => (t.keep = !t.keep))} /> lascia il gruppo di test
              </label>
            </>
          )}
          {running && <span class="muted hw-progress">{running}</span>}
          {running ? (
            <button class="btn" onClick={() => (cancel.current.cancelled = true)}>
              Interrompi
            </button>
          ) : (
            <button class="btn primary" disabled={!!planError || !plan || (writers.length > 0 && !ack)} onClick={run}>
              ▶ Esegui test
            </button>
          )}
        </div>
      </div>
    </>
  );
}
