// Confronta: due process group (quello aperto, quello selezionato, uno salvato prima, anche da un'altra istanza, o
// un JSON esportato da NiFi) oppure due parameter context, con la copia dei parametri da una parte all'altra.

import { useEffect, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  KIND_LABELS,
  compareFlows,
  compareParams,
  copyParams,
  paramsToCopy,
  placeOf,
  treeFromJson,
  treeFromSnapshot,
  type FlowDiff,
  type FlowItem,
  type FlowTree,
  type ParamDiff,
} from '../../model/compare.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { fetchBoring, fetchSnapshot, fetchSubtreeServices, parseParamContext, type SnapParamContext } from '../../nifi/snapshot.ts';
import { loadCompareSaves, saveCompareSaves, type CompareSave } from '../../storage.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  groupId?: string;
}

type Source = 'current' | 'selected' | 'json' | string; // `saved:<id>`

async function treeFromNiFi(api: NiFiApi, gid: string): Promise<FlowTree> {
  const [snap, services, boring] = await Promise.all([fetchSnapshot(api, gid), fetchSubtreeServices(api, gid), fetchBoring(api, gid)]);
  const pc = boring.parameterContext;
  return treeFromSnapshot(snap, services, `${location.host} · ${snap.name}`, pc ? { context: pc.name, params: pc.params } : undefined);
}

export function ComparePanel(props: Props) {
  const [mode, setMode] = useState<'flow' | 'params'>('flow');
  return (
    <div class="cmp">
      <div class="row cmp-mode">
        <button class={'chip' + (mode === 'flow' ? ' on' : '')} onClick={() => setMode('flow')}>
          Process group
        </button>
        <button class={'chip' + (mode === 'params' ? ' on' : '')} onClick={() => setMode('params')}>
          Parameter context
        </button>
      </div>
      {mode === 'flow' ? <FlowCompare {...props} /> : <ParamsCompare api={props.api} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- process group

function SidePicker({ label, source, setSource, json, setJson, saves }: { label: string; source: Source; setSource: (s: Source) => void; json: string; setJson: (s: string) => void; saves: CompareSave[] }) {
  const load = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) setJson(await f.text());
  };
  return (
    <div class="cmp-side">
      <h3>{label}</h3>
      <select value={source} onChange={(e) => setSource((e.target as HTMLSelectElement).value)}>
        <option value="current">Process group aperto sul canvas</option>
        <option value="selected">Process group selezionato sul canvas</option>
        {saves.map((s) => (
          <option key={s.id} value={`saved:${s.id}`}>
            Salvato: {s.name} ({s.origin}, {s.date})
          </option>
        ))}
        <option value="json">JSON esportato da NiFi (Download flow definition)</option>
      </select>
      {source === 'json' && (
        <>
          <textarea class="mono" rows={5} spellcheck={false} value={json} placeholder='{"flowContents": …} incollato qui, o carica il file' onInput={(e) => setJson((e.target as HTMLTextAreaElement).value)} />
          <input type="file" accept=".json,application/json" onChange={load} />
        </>
      )}
    </div>
  );
}

function FlowCompare({ api, adapter, groupId }: Props) {
  const [saves, setSaves] = useState<CompareSave[]>([]);
  const [srcA, setSrcA] = useState<Source>('current');
  const [srcB, setSrcB] = useState<Source>('selected');
  const [jsonA, setJsonA] = useState('');
  const [jsonB, setJsonB] = useState('');
  const [ignoreScheduling, setIgnoreScheduling] = useState(false);
  const [ignoreQueues, setIgnoreQueues] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [res, setRes] = useState<{ a: FlowTree; b: FlowTree } | null>(null);

  useEffect(() => void loadCompareSaves().then(setSaves), []);

  const tree = async (src: Source, json: string): Promise<FlowTree> => {
    if (src === 'current') return treeFromNiFi(api, groupId ?? (await adapter.currentGroupId()));
    if (src === 'selected') {
      const g = (await adapter.selection()).find((s) => s.kind === 'process-group');
      if (!g) throw new Error('Seleziona un process group sul canvas di NiFi (oppure scegli un\'altra fonte).');
      return treeFromNiFi(api, g.id);
    }
    if (src === 'json') return treeFromJson(json, 'JSON');
    const saved = saves.find((s) => `saved:${s.id}` === src);
    if (!saved) throw new Error('Il confronto salvato non c\'è più.');
    return saved.tree;
  };

  const run = async () => {
    setBusy('Lettura dei due lati…');
    setError('');
    setNote('');
    try {
      const [a, b] = await Promise.all([tree(srcA, jsonA), tree(srcB, jsonB)]);
      setRes({ a, b });
    } catch (e) {
      setError((e as Error).message);
      setRes(null);
    } finally {
      setBusy('');
    }
  };

  const saveA = async () => {
    setBusy('Lettura…');
    setError('');
    try {
      const t = await tree(srcA, jsonA);
      const entry: CompareSave = { id: crypto.randomUUID(), name: t.name, origin: location.host, date: new Date().toLocaleString(), tree: t };
      const next = [entry, ...saves];
      await saveCompareSaves(next);
      setSaves(next.slice(0, 20));
      setNote(`Salvato "${t.name}": ora puoi sceglierlo come lato del confronto, anche su un altro NiFi aperto in questo browser.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const removeSave = async (id: string) => {
    const next = saves.filter((s) => s.id !== id);
    await saveCompareSaves(next);
    setSaves(next);
    if (srcA === `saved:${id}`) setSrcA('current');
    if (srcB === `saved:${id}`) setSrcB('selected');
  };
  const copyJson = async () => {
    try {
      const t = await tree(srcA, jsonA);
      await navigator.clipboard.writeText(JSON.stringify(t));
      setNote('JSON del lato A copiato negli appunti: incollalo come lato di un confronto su un altro PC.');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const diff = res ? compareFlows(res.a, res.b, { ignoreScheduling, ignoreQueues }) : null;
  const params = res?.a.params && res.b.params ? compareParams(res.a.params.params, res.b.params.params).filter((d) => d.status !== 'same') : undefined;

  return (
    <>
      <div class="cmp-sides">
        <SidePicker label="A (prima, es. DEV)" source={srcA} setSource={setSrcA} json={jsonA} setJson={setJsonA} saves={saves} />
        <SidePicker label="B (dopo, es. PROD)" source={srcB} setSource={setSrcB} json={jsonB} setJson={setJsonB} saves={saves} />
      </div>
      <div class="row wrap cmp-bar">
        <button class="btn primary" disabled={!!busy} onClick={run}>
          Confronta
        </button>
        <label class="check">
          <input type="checkbox" checked={ignoreScheduling} onChange={(e) => setIgnoreScheduling((e.target as HTMLInputElement).checked)} /> Ignora pianificazione e task
        </label>
        <label class="check">
          <input type="checkbox" checked={ignoreQueues} onChange={(e) => setIgnoreQueues((e.target as HTMLInputElement).checked)} /> Ignora impostazioni delle code
        </label>
        <div class="grow" />
        <button class="btn small" disabled={!!busy} onClick={saveA} title="Salva il lato A nel browser per confrontarlo più tardi o con un'altra istanza">
          Salva A per dopo
        </button>
        <button class="btn small" disabled={!!busy} onClick={copyJson} title="Copia il lato A come JSON, da usare su un altro PC">
          Copia A come JSON
        </button>
      </div>
      {saves.length > 0 && (
        <div class="row wrap cmp-saves">
          <span class="muted">Salvati:</span>
          {saves.map((s) => (
            <span class="chip" key={s.id}>
              <span data-no-tr>
                {s.name} · {s.origin}
              </span>{' '}
              <a class="link" title="Elimina" onClick={() => removeSave(s.id)}>
                ✕
              </a>
            </span>
          ))}
        </div>
      )}
      {busy && <div class="muted">{busy}</div>}
      {error && <div class="error">{error}</div>}
      {note && <div class="ok">{note}</div>}
      {res && diff && <FlowResult a={res.a} b={res.b} diff={diff} params={params} />}
    </>
  );
}

function ItemName({ i }: { i: FlowItem }) {
  return (
    <>
      <span class="muted">{KIND_LABELS[i.kind]}</span> <b data-no-tr>{i.name}</b>
      {i.type && i.kind !== 'connection' ? (
        <span class="muted" data-no-tr>
          {' '}
          {i.type}
        </span>
      ) : null}{' '}
      <span class="muted">in {i.path ? <span data-no-tr>{placeOf(i)}</span> : <span>gruppo principale</span>}</span>
    </>
  );
}

function FlowResult({ a, b, diff, params }: { a: FlowTree; b: FlowTree; diff: FlowDiff; params?: ParamDiff[] }) {
  const none = !diff.added.length && !diff.removed.length && !diff.changed.length && !params?.length;
  return (
    <div class="cmp-result">
      <div class="muted">
        A: <span data-no-tr>{a.source}</span> · B: <span data-no-tr>{b.source}</span>
      </div>
      <div class="row wrap cmp-sum">
        <span class="cmp-badge add">{diff.added.length} solo in B</span>
        <span class="cmp-badge del">{diff.removed.length} solo in A</span>
        <span class="cmp-badge chg">{diff.changed.length} diversi</span>
        <span class="muted">{diff.same} uguali</span>
        {diff.sensitiveSkipped > 0 && <span class="muted">{diff.sensitiveSkipped} property sensibili non confrontate</span>}
      </div>
      {none && <div class="empty">Nessuna differenza.</div>}
      {diff.changed.length > 0 && <h3>Diversi</h3>}
      {diff.changed.map((c) => (
        <div class="cmp-item chg" key={c.a.key}>
          <ItemName i={c.a} />
          <table class="cmp-fields">
            <tbody>
              {c.diffs.map((d) => (
                <tr key={d.field}>
                  {/* le property restano col loro nome; i campi di StraNiFi (Pianificazione…) si traducono */}
                  <td class={d.field.startsWith('prop:') ? 'mono' : ''}>{d.label}</td>
                  <td class="mono old" data-no-tr>
                    {d.a || '∅'}
                  </td>
                  <td class="mono" data-no-tr>
                    {d.b || '∅'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {diff.removed.length > 0 && <h3>Solo in A</h3>}
      {diff.removed.map((i) => (
        <div class="cmp-item del" key={i.key}>
          <ItemName i={i} />
        </div>
      ))}
      {diff.added.length > 0 && <h3>Solo in B</h3>}
      {diff.added.map((i) => (
        <div class="cmp-item add" key={i.key}>
          <ItemName i={i} />
        </div>
      ))}
      {params && params.length > 0 && (
        <>
          <h3>Parametri diversi</h3>
          <ParamTable diffs={params} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- parameter context

const STATUS_LABEL = { 'only-a': 'solo in A', 'only-b': 'solo in B', different: 'diverso', sensitive: 'sensibile', same: 'uguale' } as const;

function ParamTable({ diffs, picked, toggle }: { diffs: ParamDiff[]; picked?: Set<string>; toggle?: (n: string) => void }) {
  return (
    <table class="cmp-params">
      <thead>
        <tr>
          {toggle && <th />}
          <th>Parametro</th>
          <th>Stato</th>
          <th>A</th>
          <th>B</th>
        </tr>
      </thead>
      <tbody>
        {diffs.map((d) => (
          <tr key={d.name} class={d.status}>
            {toggle && (
              <td>
                <input type="checkbox" disabled={d.status === 'same' || d.status === 'sensitive'} checked={picked?.has(d.name)} onChange={() => toggle(d.name)} />
              </td>
            )}
            <td class="mono">{d.name}</td>
            <td>{STATUS_LABEL[d.status]}</td>
            <td class="mono" data-no-tr>
              {d.a ? (d.a.sensitive ? '••••' : (d.a.value ?? '')) : '—'}
            </td>
            <td class="mono" data-no-tr>
              {d.b ? (d.b.sensitive ? '••••' : (d.b.value ?? '')) : '—'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ParamsCompare({ api }: { api: NiFiApi }) {
  const [contexts, setContexts] = useState<{ id: string; name: string }[]>([]);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [ctx, setCtx] = useState<{ a: SnapParamContext; b: SnapParamContext } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [hideSame, setHideSame] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    api
      .get('/flow/parameter-contexts')
      .then((r) => {
        const list = (r.parameterContexts ?? []).filter((c: any) => c.component).map((c: any) => ({ id: c.id, name: c.component.name as string }));
        list.sort((x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name));
        setContexts(list);
        setA(list[0]?.id ?? '');
        setB(list[1]?.id ?? list[0]?.id ?? '');
      })
      .catch((e) => setError(`Non riesco a leggere i parameter context: ${(e as Error).message}`));
  }, []);

  const run = async () => {
    setBusy('Lettura dei parametri…');
    setError('');
    try {
      const [ca, cb] = await Promise.all([api.get(`/parameter-contexts/${a}`), api.get(`/parameter-contexts/${b}`)]);
      setCtx({ a: parseParamContext(ca), b: parseParamContext(cb) });
      setPicked(new Set());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const diffs = ctx ? compareParams(ctx.a.params, ctx.b.params) : [];
  const copy = async (from: 'a' | 'b') => {
    if (!ctx) return;
    const { params, skipped } = paramsToCopy(diffs, [...picked], from);
    const target = from === 'a' ? ctx.b : ctx.a;
    if (!params.length) {
      setNote(skipped.length ? `Niente da copiare: ${skipped.join(', ')} sono sensibili e vanno inseriti a mano.` : 'Scegli i parametri da copiare (spunta a sinistra).');
      return;
    }
    if (!confirm(`Copiare ${params.length} parametri in "${target.name}"? NiFi ferma e riavvia i componenti che li usano.`)) return;
    setBusy(`Aggiornamento di "${target.name}"…`);
    setError('');
    try {
      await copyParams(api, target.id, params);
      setNote(`${params.length} parametri copiati in "${target.name}".${skipped.length ? ` Sensibili da inserire a mano: ${skipped.join(', ')}.` : ''}`);
      await run();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const toggle = (n: string) =>
    setPicked((s) => {
      const x = new Set(s);
      if (x.has(n)) x.delete(n);
      else x.add(n);
      return x;
    });
  const shown = hideSame ? diffs.filter((d) => d.status !== 'same') : diffs;

  return (
    <>
      <div class="cmp-sides">
        {(
          [
            ['A', a, setA],
            ['B', b, setB],
          ] as const
        ).map(([label, value, set]) => (
          <div class="cmp-side" key={label}>
            <h3>{label}</h3>
            <select value={value} onChange={(e) => set((e.target as HTMLSelectElement).value)}>
              {contexts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <div class="row wrap cmp-bar">
        <button class="btn primary" disabled={!!busy || !a || !b || a === b} onClick={run}>
          Confronta
        </button>
        <label class="check">
          <input type="checkbox" checked={hideSame} onChange={(e) => setHideSame((e.target as HTMLInputElement).checked)} /> Nascondi gli uguali
        </label>
        <div class="grow" />
        <button class="btn small" disabled={!!busy || !ctx || !picked.size} onClick={() => copy('a')} title="Scrive in B i valori di A dei parametri spuntati">
          Copia in B (da A)
        </button>
        <button class="btn small" disabled={!!busy || !ctx || !picked.size} onClick={() => copy('b')} title="Scrive in A i valori di B dei parametri spuntati">
          Copia in A (da B)
        </button>
      </div>
      {busy && <div class="muted">{busy}</div>}
      {error && <div class="error">{error}</div>}
      {note && <div class="ok">{note}</div>}
      {ctx && !shown.length && <div class="empty">Nessuna differenza.</div>}
      {ctx && shown.length > 0 && <ParamTable diffs={shown} picked={picked} toggle={toggle} />}
    </>
  );
}
