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
  passed,
  pathOf,
  recentProcs,
  riskOf,
  startable,
  suggestedAttrs,
  suiteOf,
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
import { instancesOf, loadDetails, refsOf } from '../../nifi/catalog-details.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { fetchSnapshot, type Snapshot } from '../../nifi/snapshot.ts';
import { getSettings, useSettings } from '../../settings.ts';
import { shortType } from '../../nifi/types.ts';
import { loadHighwayTests, saveHighwayTests } from '../../storage.ts';
import { Header } from '../Header.tsx';
import { HIGHWAY_SVG } from '../icons.tsx';
import { ExpectEditor } from './ExpectEditor.tsx';
import { applyTool, FlowGraph } from './FlowGraph.tsx';
import { InputEditor } from './InputEditor.tsx';
import { PropsEditor } from './PropsEditor.tsx';
import { Results } from './Results.tsx';
import { SuitePanel, type SuiteRow } from './Suite.tsx';

type Mode = 'flow' | 'single' | 'suite';
type Tab = 'path' | 'input' | 'props' | 'expect' | 'results';

const NO_SEL: FlowSel = { ends: [], excluded: [] };
const val = (e: Event) => (e.target as HTMLInputElement).value;

function ProcItem({ n, current, test, onPick }: { n: HwNode; current?: string; test?: HwTest; onPick: (id: string) => void }) {
  return (
    <li class={n.id === current ? 'on' : ''} onClick={() => onPick(n.id)}>
      <span class={'run-dot ' + (n.state ?? '').toLowerCase()} title={n.state} />
      <span class="grow">
        {n.path.length > 0 && <span class="muted">{n.path.join(' / ')} / </span>}
        {n.name}
        <div class="muted">
          {shortType(n.type ?? '')}
          {n.source ? ' · sorgente' : ''}
          {riskOf(n.type) === 'write' ? ' · ⚠ scrive fuori' : ''}
        </div>
      </span>
      {test?.lastOk !== undefined && (
        <span class={'verdict-dot ' + (test.lastOk ? 'ok' : 'ko')} title={test.lastOk ? 'Ultimo test riuscito' : 'Ultimo test fallito'}>
          {test.lastOk ? '✓' : '✗'}
        </span>
      )}
    </li>
  );
}

type StateFilter = 'all' | 'enabled' | 'RUNNING' | 'STOPPED' | 'DISABLED';

/** Stato di un processor (RUNNING, STOPPED, DISABLED) rispetto al filtro della ricerca. */
function stateMatches(state: string | undefined, f: StateFilter): boolean {
  if (f === 'all') return true;
  if (f === 'enabled') return state !== 'DISABLED';
  return state === f;
}

function ProcList({ graph, current, tests, onPick }: { graph: HwGraph; current?: string; tests: Record<string, HwTest>; onPick: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const settings = useSettings();
  const [stateFilter, setStateFilter] = useState<StateFilter>(() => (settings.hideDisabled ? 'enabled' : 'all'));
  const f = filter.trim().toLowerCase();
  const stateOk = (n: HwNode) => stateMatches(n.state, stateFilter);
  const count = (s: StateFilter) => graph.nodes.filter((n) => n.kind === 'processor' && stateMatches(n.state, s)).length;
  const procs = graph.nodes
    .filter((n) => n.kind === 'processor' && stateOk(n) && (!f || n.name.toLowerCase().includes(f) || (n.type ?? '').toLowerCase().includes(f)))
    .sort((a, b) => a.path.join('/').localeCompare(b.path.join('/')) || a.name.localeCompare(b.name));
  const recent = f ? [] : recentProcs(graph, tests, settings.recentCount).filter(stateOk);
  return (
    <>
      <div class="hw-search">
        <input type="text" placeholder="Cerca processor…" value={filter} onInput={(e) => setFilter(val(e))} />
        <select value={stateFilter} onChange={(e) => setStateFilter(val(e) as StateFilter)} title="Filtra per stato su NiFi">
          <option value="all">Tutti ({count('all')})</option>
          <option value="enabled">Tranne i disabilitati ({count('enabled')})</option>
          <option value="RUNNING">In esecuzione ({count('RUNNING')})</option>
          <option value="STOPPED">Fermi ({count('STOPPED')})</option>
          <option value="DISABLED">Disabilitati ({count('DISABLED')})</option>
        </select>
      </div>
      <ul class="proc-list hw-list">
        {recent.length > 0 && <li class="list-head">Provati di recente</li>}
        {recent.map((n) => (
          <ProcItem key={'r' + n.id} n={n} current={current} test={tests[`s:${n.id}`]} onPick={onPick} />
        ))}
        {recent.length > 0 && <li class="list-head">Tutti</li>}
        {procs.map((n) => (
          <ProcItem key={n.id} n={n} current={current} test={tests[`s:${n.id}`]} onPick={onPick} />
        ))}
        {!procs.length && <li class="muted">{stateFilter === 'all' ? 'Nessun processor in questo gruppo.' : 'Nessun processor con questo stato.'}</li>}
      </ul>
    </>
  );
}

function NodeList({ graph, sel, path, expand, onChange, onExpand }: {
  graph: HwGraph;
  sel: FlowSel;
  path: Set<string>;
  expand: string[];
  onChange: (s: FlowSel) => void;
  onExpand: (groupId: string) => void;
}) {
  const order = (n: HwNode) => [n.path.join('/'), n.position.y, n.position.x] as const;
  const nodes = graph.nodes
    .filter((n) => startable(n))
    .sort((a, b) => {
      const x = order(a);
      const y = order(b);
      return x[0].localeCompare(y[0]) || x[1] - y[1] || x[2] - y[2];
    });
  const label = (n: HwNode) => (n.kind === 'funnel' ? 'Funnel' : n.name);
  return (
    <ul class="node-list">
      {nodes.map((n) => {
        const ex = sel.excluded.includes(n.id);
        const isStart = sel.start === n.id;
        const isEnd = sel.ends.includes(n.id);
        const port = n.kind === 'input-port';
        return (
          <li key={n.id} class={(path.has(n.id) ? 'in' : 'off') + (ex ? ' ex' : '')} style={{ paddingLeft: `${4 + n.path.length * 14}px` }}>
            <input
              type="checkbox"
              checked={!ex}
              disabled={isStart || port}
              title={ex ? 'Escluso: il test non ci passa' : 'Incluso (se raggiungibile dall\'inizio)'}
              onChange={() => onChange(applyTool(sel, 'exclude', n.id))}
            />
            <span class="grow nm" title={n.type ? shortType(n.type) : n.kind}>
              {n.path.length > 0 && <span class="muted">{n.path[n.path.length - 1]} / </span>}
              {label(n)}
              {n.kind === 'group' && <span class="muted"> (gruppo)</span>}
              {port && <span class="muted"> (porta d'ingresso)</span>}
            </span>
            {n.kind === 'group' && (
              <button class="role-btn" title="Apri il gruppo: i suoi componenti si possono provare uno per uno" onClick={() => onExpand(n.id)}>
                ⊞
              </button>
            )}
            <button class={'role-btn' + (isStart ? ' on' : '')} title="Il test parte da qui" onClick={() => onChange(applyTool(sel, 'start', n.id))}>
              ▶
            </button>
            {!port && (
              <button class={'role-btn' + (isEnd ? ' on' : '')} title="Il test si ferma dopo questo" onClick={() => onChange(applyTool(sel, 'end', n.id))}>
                ■
              </button>
            )}
          </li>
        );
      })}
      {expand.length > 0 && (
        <li class="muted">
          Gruppi aperti: {expand.length}.{' '}
          {expand.map((id) => (
            <button key={id} class="btn small" title="Richiudi il gruppo" onClick={() => onExpand(id)}>
              ⊟ {graph.nodes.find((n) => n.path.length && n.groupId === id)?.path.slice(-1)[0] ?? 'gruppo'}
            </button>
          ))}
        </li>
      )}
    </ul>
  );
}

export function HighwayDialog({ api, adapter, info, onClose }: { api: NiFiApi; adapter: UiAdapter; info: NiFiInfo; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('single');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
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
      let [cat, groupId] = await Promise.all([loadCatalog(api), adapter.currentGroupId()]);
      const snap = await fetchSnapshot(api, groupId);
      if (cat.manifestError) {
        // catalogo di riserva: i dettagli dei tipi si leggono dai processor del gruppo
        const r = await loadDetails(api, cat, refsOf(snap), async () => groupId, instancesOf(snap));
        cat = cat.withDetails(r.procs, r.svcs);
      }
      // I gruppi di test rimasti non fanno parte del flusso.
      const temp = new Set(snap.components.filter((c) => c.kind === 'group' && c.name.startsWith(TEMP_PREFIX)).map((c) => c.id));
      snap.components = snap.components.filter((c) => !temp.has(c.id));
      for (const id of temp) delete snap.children[id];
      snap.connections = snap.connections.filter((c) => !temp.has(c.source.groupId) && !temp.has(c.destination.groupId));
      const g = graphOf(snap, cat, []);
      setCatalog(cat);
      setSnap(snap);
      setLeftovers(await leftoverGroups(api, groupId));
      const sel = await adapter.selection();
      const picked = sel.find((s) => s.kind === 'processor' && g.nodes.some((n) => n.id === s.id))?.id;
      if (picked) setMode((m) => (m === 'suite' ? 'single' : m));
      setCanvasPick(picked);
      setProc((cur) => picked ?? cur);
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

  // Sottogruppi aperti: salvati con il test del tratto del gruppo, valgono anche per SINGLE.
  const flowKey = snap ? `f:${snap.groupId}` : undefined;
  const expand = (flowKey && tests[flowKey]?.expand) || [];
  const graph = useMemo(() => (snap && catalog ? graphOf(snap, catalog, expand) : null), [snap, catalog, expand.join()]);
  const key = mode === 'single' ? (proc && graph?.nodes.some((n) => n.id === proc) ? `s:${proc}` : undefined) : mode === 'flow' ? flowKey : undefined;
  const fresh = (): HwTest => ({ ...defaultTest(getSettings().defaultTimeoutSec), sel: mode === 'flow' ? { ...NO_SEL, start: canvasPick } : undefined });
  const test = key ? (tests[key] ?? fresh()) : undefined;
  const updateKey = (k: string, fn: (t: HwTest) => void, base: () => HwTest = fresh) =>
    setTests((prev) => {
      const t = structuredClone(prev[k] ?? base());
      fn(t);
      const next = { ...prev, [k]: t };
      saveHighwayTests(next);
      return next;
    });
  const update = (fn: (t: HwTest) => void) => key && updateKey(key, fn);
  const toggleExpand = (groupId: string) =>
    flowKey &&
    updateKey(
      flowKey,
      (t) => {
        const cur = t.expand ?? [];
        // Chiudere un gruppo chiude anche quelli aperti dentro di lui.
        const inside = new Set(graph?.nodes.filter((n) => n.groupId === groupId && n.kind === 'group').map((n) => n.id));
        t.expand = cur.includes(groupId) ? cur.filter((x) => x !== groupId && !inside.has(x)) : [...cur, groupId];
      },
      () => ({ ...defaultTest(getSettings().defaultTimeoutSec), sel: { ...NO_SEL } }),
    );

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
    if (!plan || 'error' in plan || !catalog || !key || !graph || !test) return;
    const k = key;
    cancel.current = { cancelled: false };
    setRunning('Avvio…');
    setTab('results');
    const res = await runHighway(api, catalog, plan, setRunning, cancel.current);
    setResults((r) => ({ ...r, [k]: res }));
    updateKey(k, (t) => {
      t.lastRun = Date.now();
      t.lastOk = passed(t, res);
    });
    setRunning(null);
    await adapter.refreshCanvas();
    setLeftovers(await leftoverGroups(api, graph.groupId).catch(() => []));
  };

  const [suite, setSuite] = useState<SuiteRow[]>([]);
  const runSuite = async (keys: string[]) => {
    if (!graph || !catalog) return;
    cancel.current = { cancelled: false };
    const rows: SuiteRow[] = keys.map((k) => ({ key: k, state: 'waiting' }));
    setSuite(rows.map((r) => ({ ...r })));
    for (const [i, k] of keys.entries()) {
      if (cancel.current.cancelled) break;
      const t = tests[k];
      const entry = suiteOf(graph, tests).find((e) => e.key === k);
      if (!t || !entry) continue;
      rows[i] = { key: k, state: 'running' };
      setSuite(rows.map((r) => ({ ...r })));
      const p = planRun(graph, t, entry.single);
      if ('error' in p) {
        rows[i] = { key: k, state: 'error', detail: p.error };
        setSuite(rows.map((r) => ({ ...r })));
        continue;
      }
      setRunning(`Suite ${i + 1}/${keys.length}: ${entry.label}`);
      const res = await runHighway(api, catalog, p, (m) => setRunning(`Suite ${i + 1}/${keys.length}: ${m}`), cancel.current);
      const ok = passed(t, res);
      setResults((r) => ({ ...r, [k]: res }));
      updateKey(k, (x) => {
        x.lastRun = Date.now();
        x.lastOk = ok;
      });
      rows[i] = { key: k, state: res.error ? 'error' : ok ? 'ok' : 'ko', detail: res.error, res };
      setSuite(rows.map((r) => ({ ...r })));
    }
    setRunning(null);
    await adapter.refreshCanvas();
    setLeftovers(await leftoverGroups(api, graph.groupId).catch(() => []));
  };
  const openTest = (k: string) => {
    if (k.startsWith('s:')) {
      setProc(k.slice(2));
      setMode('single');
    } else setMode('flow');
    setTab('results');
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
    ...(mode === 'single' ? [{ id: 'props' as Tab, label: test?.props ? `Proprietà (${Object.keys(test.props).length})` : 'Proprietà' }] : []),
    { id: 'expect', label: 'Output atteso' },
    { id: 'results', label: 'Risultati' },
  ];
  const switchMode = (m: Mode) => {
    setMode(m);
    setTab(m === 'flow' ? 'path' : 'input');
  };
  const suiteEntries = graph ? suiteOf(graph, tests) : [];

  return (
    <>
      <Header title="Autostrade" svg={HIGHWAY_SVG} info={info} adapter={adapter} onClose={onClose}>
        <div class="steps">
          {(['flow', 'single', 'suite'] as Mode[]).map((m) => (
            <button key={m} class={'step' + (mode === m ? ' on' : '')} onClick={() => switchMode(m)}>
              {m === 'flow' ? 'FLOW' : m === 'single' ? 'SINGLE' : 'SUITE'}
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
        ) : mode === 'suite' ? (
          <SuitePanel
            graph={graph}
            entries={suiteEntries}
            tests={tests}
            rows={suite}
            running={!!running}
            onRun={runSuite}
            onOpen={openTest}
            onReload={load}
            loading={loading}
          />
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
                <ProcList graph={graph} current={proc} tests={tests} onPick={setProc} />
              ) : (
                <>
                  <p class="muted">
                    Spunta i componenti da attraversare, ▶ per l'inizio, ■ per le fini. {included.size ? `Nel tratto: ${included.size} · uscite: ${exits.length}.` : ''}
                  </p>
                  <NodeList graph={graph} sel={sel} path={included} expand={expand} onExpand={toggleExpand} onChange={(s) => update((t) => (t.sel = s))} />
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
                    {mode === 'single' ? `${start.name} (${shortType(start.type ?? '')})` : `da "${start.name}"`}
                  </span>
                )}
              </div>
              <div class="hw-content">
                {!test ? (
                  <div class="hint">Scegli a sinistra il processor da provare (o selezionalo sul canvas prima di aprire Autostrade).</div>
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
                ) : tab === 'props' && start ? (
                  <PropsEditor node={start} test={test} update={update} catalog={catalog} api={api} adapter={adapter} onSaved={load} />
                ) : tab === 'expect' ? (
                  <ExpectEditor test={test} update={update} exits={exits} suggestions={suggestions} />
                ) : (
                  <Results
                    result={result}
                    test={test}
                    start={start}
                    catalog={catalog}
                    flow={mode === 'flow'}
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
            {planError && mode !== 'suite' && <div>{planError}</div>}
            {consumers.length > 0 && <div>{consumers.map((n) => n.name).join(', ')}: legge o consuma dati veri (es. file, topic, tabelle).</div>}
            {writers.length > 0 && <div>{writers.map((n) => n.name).join(', ')}: scrive davvero su sistemi esterni anche durante il test.</div>}
          </div>
          {writers.length > 0 && (
            <label class="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={ack} onChange={() => setAck(!ack)} /> Ho capito
            </label>
          )}
          {test && mode !== 'suite' && (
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
          ) : mode === 'suite' ? null : (
            <button class="btn primary" disabled={!!planError || !plan || (writers.length > 0 && !ack)} onClick={run}>
              ▶ Esegui test
            </button>
          )}
        </div>
      </div>
    </>
  );
}
