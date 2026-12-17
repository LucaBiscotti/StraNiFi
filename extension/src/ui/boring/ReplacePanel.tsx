// Cerca e sostituisci nelle property di tutto il process group (sottogruppi e controller service compresi), nei
// parametri e nelle variabili: "Dove cercare" restringe a certi gruppi, processor o tipi. Risultati con il valore
// evidenziato, anteprima del nuovo valore, scelta di cosa cambiare e conferma.

import { useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  applyReplace,
  contextIdsInScope,
  findInProperties,
  groupsInScope,
  highlight,
  kindOn,
  previewReplace,
  type ApplyResult,
  type FindExtra,
  type FindKind,
  type FindResult,
  type PropQuery,
  type ReplaceScope,
} from '../../model/replace.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { allSnapshots, fetchSnapshot, fetchSubtreeServices, fetchVariables, parseParamContext, type SnapParamContext, type SnapVariable, type Snapshot } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  groupId?: string;
}

const id = (m: { componentId: string; key: string }) => `${m.componentId}\u0000${m.key}`;

function Marked({ parts }: { parts: string[] }) {
  return (
    <>
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </>
  );
}

const KINDS: { k: FindKind; label: string }[] = [
  { k: 'processor', label: 'Processor' },
  { k: 'service', label: 'Controller service' },
  { k: 'parameter', label: 'Parametri' },
  { k: 'variable', label: 'Variabili (NiFi 1.x)' },
];

const KIND_LABEL: Record<FindKind, string> = { processor: '', service: 'servizio ', parameter: 'parametro ', variable: 'variabile ' };

/** Albero dei process group con la spunta: tolta, il gruppo e i suoi sottogruppi restano fuori. */
function GroupTree({ snap, excluded, onToggle, depth = 0, parentOff = false }: { snap: Snapshot; excluded: Set<string>; onToggle: (id: string) => void; depth?: number; parentOff?: boolean }) {
  const off = parentOff || excluded.has(snap.groupId);
  return (
    <>
      <label class="check repl-tree" style={{ paddingLeft: `${depth * 16}px` }}>
        <input type="checkbox" checked={!off} disabled={parentOff} onChange={() => onToggle(snap.groupId)} />
        <span data-no-tr>{snap.name || 'NiFi Flow'}</span>
      </label>
      {Object.values(snap.children).map((c) => (
        <GroupTree key={c.groupId} snap={c} excluded={excluded} onToggle={onToggle} depth={depth + 1} parentOff={off} />
      ))}
    </>
  );
}

function ScopePanel({ snap, scope, setScope }: { snap: Snapshot; scope: ReplaceScope; setScope: (fn: (s: ReplaceScope) => ReplaceScope) => void }) {
  const [filter, setFilter] = useState('');
  const excluded = new Set(scope.excludedGroups ?? []);
  const groups = groupsInScope(snap, scope.excludedGroups);
  const chosen = new Set(scope.processors ?? []);
  const procs = allSnapshots(snap)
    .filter((s) => groups.has(s.groupId))
    .flatMap((s) => s.components.filter((c) => c.kind === 'processor').map((c) => ({ c, group: s.name })));
  const f = filter.trim().toLowerCase();
  const shown = procs.filter(({ c }) => !f || c.name.toLowerCase().includes(f) || (c.kind === 'processor' && c.type.toLowerCase().includes(f)));
  const toggleIn = (list: string[] | undefined, id: string) => (list?.includes(id) ? list.filter((x) => x !== id) : [...(list ?? []), id]);
  return (
    <div class="repl-scope">
      <div>
        <b>Cosa</b>
        <div class="row wrap">
          {KINDS.map(({ k, label }) => (
            <label key={k} class="check">
              <input type="checkbox" checked={kindOn(scope, k)} onChange={(e) => setScope((s) => ({ ...s, kinds: { ...s.kinds, [k]: (e.target as HTMLInputElement).checked } }))} /> {label}
            </label>
          ))}
        </div>
      </div>
      <div>
        <b>Process group</b>
        <div class="muted">Togli la spunta per escludere un gruppo (e quello che contiene).</div>
        <div class="repl-scope-list">
          <GroupTree snap={snap} excluded={excluded} onToggle={(id) => setScope((s) => ({ ...s, excludedGroups: toggleIn(s.excludedGroups, id) }))} />
        </div>
      </div>
      {kindOn(scope, 'processor') && (
        <div>
          <b>Solo questi processor</b>
          <div class="muted">{chosen.size ? `${chosen.size} scelti: si cerca solo in questi.` : 'Nessuno scelto: si cerca in tutti i processor dei gruppi inclusi.'}</div>
          <div class="row">
            <input type="text" class="grow" value={filter} placeholder="filtra per nome o tipo" onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
            {chosen.size > 0 && (
              <button class="btn small" onClick={() => setScope((s) => ({ ...s, processors: [] }))}>
                Tutti
              </button>
            )}
          </div>
          <div class="repl-scope-list">
            {shown.map(({ c, group }) => (
              <label key={c.id} class="check">
                <input type="checkbox" checked={chosen.has(c.id)} onChange={() => setScope((s) => ({ ...s, processors: toggleIn(s.processors, c.id) }))} />
                <span data-no-tr>{c.name}</span>
                <span class="muted" data-no-tr>
                  {c.kind === 'processor' ? shortType(c.type) : ''} · {group}
                </span>
              </label>
            ))}
            {!shown.length && <div class="muted">Nessun processor.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export function ReplacePanel({ api, adapter, groupId }: Props) {
  const [q, setQ] = useState<PropQuery>({ text: '', regex: false, caseSensitive: false, whole: false });
  const [replacement, setReplacement] = useState('');
  const [found, setFound] = useState<(FindResult & { query: PropQuery }) | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [scope, setScope] = useState<ReplaceScope>({});
  const [scopeOpen, setScopeOpen] = useState(false);
  const [tree, setTree] = useState<Snapshot | null>(null);
  const narrowed = !!scope.excludedGroups?.length || !!scope.processors?.length || KINDS.some(({ k }) => scope.kinds?.[k] !== undefined && scope.kinds[k] !== kindOn(undefined, k));

  const openScope = async () => {
    setScopeOpen(!scopeOpen);
    if (tree || scopeOpen) return;
    setBusy('Lettura dei process group…');
    try {
      setTree(await fetchSnapshot(api, groupId ?? (await adapter.currentGroupId())));
    } catch (e) {
      setError(`Non riesco a leggere il flusso: ${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  /** Parametri dei contesti usati dai gruppi inclusi e variabili dei gruppi inclusi, solo se richiesti. */
  const loadExtra = async (gid: string, snap: Snapshot, sc: ReplaceScope): Promise<FindExtra> => {
    const extra: FindExtra = {};
    const groups = groupsInScope(snap, sc.excludedGroups);
    if (kindOn(sc, 'parameter')) {
      const rootCtx = (await api.get(`/process-groups/${gid}`).catch(() => undefined))?.component?.parameterContext?.id;
      const contexts: SnapParamContext[] = [];
      for (const id of contextIdsInScope(snap, groups, rootCtx)) {
        try {
          contexts.push(parseParamContext(await api.get(`/parameter-contexts/${id}`)));
        } catch {
          // Senza permesso di lettura il contesto resta fuori.
        }
      }
      extra.contexts = contexts;
    }
    if (kindOn(sc, 'variable')) {
      const vars: SnapVariable[] = [];
      for (const g of groups) {
        const v = await fetchVariables(api, g);
        if (!v) break; // NiFi 2.x: niente variable registry.
        vars.push(...v);
      }
      extra.variables = vars;
    }
    return extra;
  };

  const search = async (query = q) => {
    if (!query.text) return;
    setBusy('Ricerca…');
    setError('');
    try {
      const gid = groupId ?? (await adapter.currentGroupId());
      const [snap, services] = await Promise.all([fetchSnapshot(api, gid), kindOn(scope, 'service') ? fetchSubtreeServices(api, gid) : Promise.resolve([])]);
      setTree(snap);
      const extra = await loadExtra(gid, snap, scope);
      setFound({ ...findInProperties(snap, services, query, scope, extra), query });
      setOff(new Set());
    } catch (e) {
      setError(`Non riesco a leggere il flusso: ${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  const matches = found?.matches ?? [];
  // L'anteprima usa la ricerca fatta (non quella che si sta scrivendo), così i risultati restano coerenti.
  let preview: Map<string, string> = new Map();
  let previewError = '';
  if (found && !found.error) {
    try {
      preview = new Map(previewReplace(matches, found.query, replacement).map((r) => [id(r.match), r.after]));
    } catch (e) {
      previewError = (e as Error).message;
    }
  }
  const chosen = matches.filter((m) => !m.blocked && !off.has(id(m)) && preview.has(id(m)));
  const blocked = matches.filter((m) => m.blocked).length;
  const components = new Set(matches.map((m) => m.componentId)).size;

  const replace = async () => {
    if (!found || !chosen.length) return;
    const named = chosen.some((m) => m.kind === 'parameter' || m.kind === 'variable');
    const msg = `Sostituire il valore di ${chosen.length} property in ${new Set(chosen.map((m) => m.componentId)).size} componenti?`;
    if (!confirm(named ? `${msg}\n\nParametri e variabili: NiFi ferma e riavvia da sé i componenti che li usano.` : msg)) return;
    setBusy('Scrittura su NiFi…');
    setResult(null);
    try {
      const res = await applyReplace(api, previewReplace(chosen, found.query, replacement), (n, t) => setBusy(`Scrittura su NiFi… ${n}/${t}`));
      setResult(res);
      await adapter.refreshCanvas();
      await search(found.query);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const set = (patch: Partial<PropQuery>) => setQ((x) => ({ ...x, ...patch }));
  const toggle = (k: string) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div class="repl">
      <div class="repl-form">
        <label class="field">
          <span>Cerca nelle property</span>
          <input
            type="text"
            class="mono"
            value={q.text}
            placeholder="es. db-old.local, /data/in, ordini_2025"
            onInput={(e) => set({ text: (e.target as HTMLInputElement).value })}
            onKeyDown={(e) => e.key === 'Enter' && search()}
          />
        </label>
        <label class="field">
          <span>{q.regex ? 'Sostituisci con ($1, $2… per i gruppi della regex)' : 'Sostituisci con'}</span>
          <input type="text" class="mono" value={replacement} placeholder="nuovo testo (vuoto = cancella)" onInput={(e) => setReplacement((e.target as HTMLInputElement).value)} />
        </label>
        <div class="row wrap">
          <button class={'btn small' + (scopeOpen ? ' on' : '')} onClick={() => void openScope()} title="Scegli gruppi, processor e tipi in cui cercare">
            {narrowed ? 'Dove cercare (ristretto)' : 'Dove cercare'}
          </button>
          <label class="check">
            <input type="checkbox" checked={q.regex} onChange={(e) => set({ regex: (e.target as HTMLInputElement).checked })} /> Regex
          </label>
          <label class="check">
            <input type="checkbox" checked={q.caseSensitive} onChange={(e) => set({ caseSensitive: (e.target as HTMLInputElement).checked })} /> Maiuscole/minuscole
          </label>
          <label class="check">
            <input type="checkbox" checked={!!q.whole} onChange={(e) => set({ whole: (e.target as HTMLInputElement).checked })} /> Solo valore intero
          </label>
          <div class="grow" />
          <button class="btn" disabled={!!busy || !q.text} onClick={() => search()}>
            Cerca
          </button>
          <button class="btn primary" disabled={!!busy || !chosen.length} onClick={replace} title="Scrive i nuovi valori su NiFi, dopo una conferma">
            Sostituisci ({chosen.length})
          </button>
        </div>
      </div>
      {scopeOpen && tree && <ScopePanel snap={tree} scope={scope} setScope={setScope} />}
      {busy && <div class="muted">{busy}</div>}
      {error && <div class="error">{error}</div>}
      {found?.error && <div class="error">{found.error}</div>}
      {previewError && <div class="error">{previewError}</div>}
      {result && (
        <div class="repl-result">
          <div class={result.failed.length ? 'error' : 'ok'}>{result.done} property aggiornate.</div>
          {[...result.failed.map((f) => [f.name, f.error]), ...result.skipped.map((s) => [s.name, s.reason])].map(([name, why]) => (
            <div class="warn-text" key={name + why}>
              <span data-no-tr>{name}</span>: <span>{why}</span>
            </div>
          ))}
        </div>
      )}
      {found && !found.error && (
        <div class="muted repl-sum">
          <span>{matches.length ? `${matches.length} property in ${components} componenti.` : 'Nessuna property contiene il testo cercato.'}</span>{' '}
          {blocked > 0 && <span>{`${blocked} non modificabili adesso (processor in esecuzione o servizi attivi).`}</span>}{' '}
          {found.sensitiveSkipped > 0 && <span>{`${found.sensitiveSkipped} property sensibili non controllate (il valore non si vede).`}</span>}
        </div>
      )}
      {matches.length > 0 && (
        <table class="repl-table">
          <thead>
            <tr>
              <th />
              <th>Componente</th>
              <th>Property</th>
              <th>Valore</th>
            </tr>
          </thead>
          <tbody>
            {matches.map((m) => {
              const k = id(m);
              const after = preview.get(k);
              return (
                <tr key={k} class={m.blocked ? 'blocked' : off.has(k) ? 'off' : ''}>
                  <td>
                    <input type="checkbox" disabled={!!m.blocked || after === undefined} checked={!m.blocked && !off.has(k) && after !== undefined} onChange={() => toggle(k)} />
                  </td>
                  <td>
                    {m.kind === 'processor' ? (
                      <a class="link" title="Mostra il componente sul canvas di NiFi" onClick={() => adapter.showComponent(m.groupId, m.componentId)} data-no-tr>
                        {m.name}
                      </a>
                    ) : (
                      <span data-no-tr>{m.name}</span>
                    )}
                    <div class="muted">
                      {KIND_LABEL[m.kind]}
                      <span data-no-tr>
                        {m.type} · {m.where}
                      </span>
                    </div>
                    {m.blocked && <div class="warn-text">{m.blocked}</div>}
                  </td>
                  <td class="mono">{m.label}</td>
                  <td class="mono repl-val" data-no-tr>
                    <div>
                      <Marked parts={highlight(m.value, found!.query)} />
                    </div>
                    {after !== undefined && <div class="repl-after">→ {after}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
