// Barra laterale di Structure: impostazioni del nodo selezionato o, se niente è selezionato, del flusso.

import { Fragment } from 'preact';
import { useState } from 'preact/hooks';
import type { Catalog } from '../../nifi/catalog.ts';
import { sinkUsers } from '../../model/handlers.ts';
import { setRelOnAll, sharedRels } from '../../model/multi-edit.ts';
import { GROUPING_LABEL, SinkEditor, sinkSummary } from './SinkEditor.tsx';
import { shortType } from '../../nifi/types.ts';
import {
  addCopyBranch,
  dropDanglingLinks,
  HOME,
  DYNAMIC_REL_FROM_PROPERTY,
  DYNAMIC_REL_PLACEHOLDER,
  findNode,
  groupNodes,
  exitPortKey,
  lanePortKey,
  linkName,
  linkPoints,
  moveNode,
  newId,
  nodeScopes,
  relsOf,
  removeBranch,
  removeNode,
  resolveRel,
  ruleUsers,
  newRelBranch,
  setRelTarget,
  touchProps,
  ungroup,
  walkDraft,
  type Branch,
  type FlowNode,
  type FunnelNode,
  type GroupNode,
  type LinkPoint,
  type ProcessorNode,
  type RelRule,
  type RuleUser,
  type RelAction,
  type Sink,
  type StructureDraft,
} from '../../model/structure.ts';

export type Update = (fn: (d: StructureDraft) => void) => void;
export type PickerRequest =
  | { for: 'insert'; chainId: string; index: number }
  | { for: 'retype'; uid: string }
  | { for: 'sink'; sinkId: string; stageId: string };

interface Common {
  draft: StructureDraft;
  catalog: Catalog;
  update: Update;
  openPicker: (r: PickerRequest) => void;
}

const val = (e: Event) => (e.target as HTMLInputElement).value;

export function actionLabel(a: RelAction, draft: StructureDraft): string {
  switch (a.kind) {
    case 'terminate':
      return 'termina (auto-terminate)';
    case 'self':
      return 'riprova (loop sul processor)';
    case 'next':
      return 'come il flusso principale';
    case 'open':
      return 'lascia aperta';
    case 'keep':
      return 'gestita fuori da StraNiFi';
    case 'link':
      return 'vai a ' + (linkName(draft, a.uid) ?? '?');
    case 'sink':
      return '→ ' + (draft.sinks.find((s) => s.id === a.sinkId)?.name ?? '?');
  }
}

const encodeAction = (a: RelAction) => (a.kind === 'sink' ? `sink:${a.sinkId}` : a.kind === 'link' ? `link:${a.uid}` : a.kind);
const decodeAction = (v: string): RelAction =>
  v.startsWith('sink:')
    ? { kind: 'sink', sinkId: v.slice(5) }
    : v.startsWith('link:')
      ? { kind: 'link', uid: v.slice(5) }
      : ({ kind: v } as RelAction);

/**
 * Punti raggiungibili con un "vai a" dallo scope di un nodo (process group): gli altri nodi,
 * le porte di ingresso in più dei gruppi figli e le porte di uscita in più del gruppo che lo contiene.
 */
function linkTargets(draft: StructureDraft, uid: string, scope?: string): LinkPoint[] {
  const mine = scope ?? nodeScopes(draft).get(uid);
  return linkPoints(draft).filter((p) => p.uid !== uid && p.scope === mine);
}

const kindIcon = (n: LinkPoint) =>
  n.kind === 'in-port' ? '⇥ ' : n.kind === 'out-port' ? '⇤ ' : n.node?.kind === 'funnel' ? '⏷ ' : n.node?.kind === 'group' ? '▣ ' : '';

function ActionOptions({ draft, withNext, links, withKeep }: { draft: StructureDraft; withNext?: boolean; links?: LinkPoint[]; withKeep?: boolean }) {
  return (
    <>
      <option value="terminate">✕ termina</option>
      <option value="self">↺ riprova (loop)</option>
      {withNext && <option value="next">↓ come il principale</option>}
      <option value="open">○ lascia aperta</option>
      {draft.sinks.map((s) => (
        <option value={`sink:${s.id}`} key={s.id}>
          ⇢ {s.name} ({sinkSummary(s)})
        </option>
      ))}
      {links?.map((n) => (
        <option value={`link:${n.uid}`} key={n.uid}>
          → vai a {kindIcon(n)}
          {n.name}
        </option>
      ))}
      {withKeep && <option value="keep">⋯ non toccare (gestita fuori)</option>}
    </>
  );
}

// ---------------------------------------------------------------- uscite in più

function CopyList({ owner, branches, update }: { owner: ProcessorNode | FunnelNode; branches: Branch[]; update: Update }) {
  if (!branches.length) return null;
  return (
    <div class="copies">
      {branches.map((b, i) => (
        <div class="row" key={b.uid}>
          <span class="grow">
            ⇉ {owner.kind === 'processor' ? b.rels.join(', ') : `uscita ${i + 2}`} → {b.chain[0]?.name ?? <span class="muted">ramo vuoto (usa il + sotto)</span>}
          </span>
          <button
            class="btn small danger"
            title="Togli questa uscita (e quello che contiene)"
            onClick={() => (!b.chain.length || confirm('Togliere questa uscita e i nodi che contiene?')) && update((d) => removeBranch(d, owner.uid, b.uid))}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- processor

function ProcessorPanel({ node, onOpenLife, ...c }: Common & { node: ProcessorNode; onOpenLife: (uid: string) => void }) {
  const { draft, catalog, update } = c;
  const def = catalog.processor(node.ref);
  const rels = relsOf(node, catalog);
  const bound = !!draft.bindings[node.uid];
  const links = linkTargets(draft, node.uid);
  const [newRel, setNewRel] = useState('');
  const edit = (fn: (n: ProcessorNode) => void) =>
    update((d) => {
      const n = findNode(d, node.uid)?.node;
      if (n?.kind === 'processor') fn(n);
    });

  const relValue = (rel: string) => {
    const r = resolveRel(draft, node, rel);
    if (r.kind === 'main') return 'main';
    if (r.kind === 'branch') return `branch:${r.branch.uid}`;
    return r.source === 'override' ? encodeAction(r.action) : 'rule';
  };
  const ruleText = (rel: string) => {
    const tmp = { ...node, mainRels: [], branches: [], overrides: {} };
    const r = resolveRel(draft, tmp, rel);
    return r.kind === 'action' ? actionLabel(r.action, draft) : '';
  };
  const setRel = (rel: string, v: string) =>
    edit((n) => {
      if (v === 'main') setRelTarget(n, rel, { kind: 'main' });
      else if (v === 'rule') setRelTarget(n, rel, { kind: 'rule' });
      else if (v.startsWith('branch:')) setRelTarget(n, rel, { kind: 'branch', branchUid: v.slice(7) });
      else setRelTarget(n, rel, { kind: 'action', action: decodeAction(v) });
    });

  const addDynamic = () => {
    const name = newRel.trim();
    if (!name || rels.includes(name)) return;
    edit((n) => {
      n.extraRels.push(name);
      if (DYNAMIC_REL_FROM_PROPERTY.has(n.ref.type)) {
        n.properties[name] = DYNAMIC_REL_PLACEHOLDER;
        touchProps(n, name);
      }
      setRelTarget(n, name, newRelBranch(n));
    });
    setNewRel('');
  };
  const removeDynamic = (rel: string) =>
    edit((n) => {
      setRelTarget(n, rel, { kind: 'rule' });
      for (const b of n.branches) b.rels = b.rels.filter((r) => r !== rel);
      n.extraRels = n.extraRels.filter((r) => r !== rel);
      if (rel in n.properties) {
        delete n.properties[rel];
        touchProps(n, rel);
      }
      n.branches = n.branches.filter((b) => b.rels.length || b.chain.length);
    });

  return (
    <>
      <h3>Processor</h3>
      <label class="field">
        <span>Nome</span>
        <input type="text" value={node.name} onInput={(e) => edit((n) => (n.name = val(e)))} />
      </label>
      <div class="row" style={{ marginBottom: '6px' }}>
        <div class="grow">
          <b>{def?.shortName ?? shortType(node.ref.type)}</b>{' '}
          <span class="muted">{def ? def.bundle.artifact + ' ' + def.bundle.version : 'non disponibile'}</span>
        </div>
        {!bound && (
          <button class="btn small" onClick={() => c.openPicker({ for: 'retype', uid: node.uid })}>
            Cambia tipo
          </button>
        )}
      </div>
      {def && <div class="desc">{def.description}</div>}
      <button class="btn small" style={{ marginTop: '8px' }} onClick={() => onOpenLife(node.uid)}>
        Configura in Life →
      </button>
      {bound && (
        <div class="muted" style={{ marginTop: '6px' }}>
          Esiste già su NiFi: per cambiarne il tipo eliminalo e aggiungine uno nuovo.
        </div>
      )}

      <h3>Relationship</h3>
      {!rels.length && <div class="muted">Questo processor non ha relationship.</div>}
      <div class="rels">
        {rels.map((rel) => (
          <Fragment key={rel}>
            <span class="rel" title={def?.relationships.find((r) => r.name === rel)?.description ?? 'relationship dinamica'}>
              {rel}
            </span>
            <div class="row">
              <select class="grow" value={relValue(rel)} onChange={(e) => setRel(rel, val(e))}>
                <option value="main">↓ flusso principale</option>
                {node.branches.filter((b) => !b.copy).map((b, i) => (
                  <option value={`branch:${b.uid}`} key={b.uid}>
                    ↳ ramo {i + 1} {b.rels.length ? `(${b.rels.join(', ')})` : ''}
                  </option>
                ))}
                <option value="branch:new">↳ nuovo ramo</option>
                <option value="rule">regola globale: {ruleText(rel)}</option>
                <ActionOptions draft={draft} links={links} withKeep={bound || relValue(rel) === 'keep'} />
              </select>
              <button class="btn small" title="Uscita in più: una copia di questa relationship va anche in un nuovo ramo" onClick={() => edit((n) => addCopyBranch(n, rel))}>
                ⇉
              </button>
              {node.extraRels.includes(rel) && (
                <button class="btn small danger" title="Rimuovi relationship dinamica" onClick={() => removeDynamic(rel)}>
                  ✕
                </button>
              )}
            </div>
          </Fragment>
        ))}
      </div>
      <CopyList owner={node} branches={node.branches.filter((b) => b.copy)} update={update} />
      {def?.supportsDynamicRelationships && (
        <div style={{ marginTop: '10px' }}>
          <div class="row">
            <input
              class="grow"
              type="text"
              placeholder={def.dynamicRelationship?.name ?? 'nuova relationship'}
              value={newRel}
              onInput={(e) => setNewRel(val(e))}
              onKeyDown={(e) => e.key === 'Enter' && addDynamic()}
            />
            <button class="btn small" onClick={addDynamic}>
              Aggiungi
            </button>
          </div>
          <div class="muted" style={{ marginTop: '4px' }}>
            Relationship dinamica: apre un nuovo ramo. La condizione si imposta in Life.
          </div>
        </div>
      )}
      <NodeActions uid={node.uid} update={update} bound={bound} onDeleted={() => {}} />
    </>
  );
}

/** Porte in più di un gruppo: ingressi (ognuno con la sua catena) e uscite (con il loro "vai a" fuori dal gruppo). */
function GroupPorts({ node, draft, update }: { node: GroupNode; draft: StructureDraft; update: Update }) {
  const edit = (fn: (g: GroupNode) => void) =>
    update((d) => {
      const g = findNode(d, node.uid)?.node;
      if (g?.kind !== 'group') return;
      fn(g);
      dropDanglingLinks(d);
    });
  const outside = linkTargets(draft, node.uid);
  const ins = node.lanes.filter((l) => l.port !== undefined);
  const outs = node.outs ?? [];
  const onNiFi = (key: string) => !!draft.bindings[key];
  const fixedName = "Esiste già su NiFi: il nome della porta si cambia da NiFi";
  return (
    <>
      <h3>Porte in più</h3>
      <p class="muted" style={{ marginTop: 0 }}>
        Oltre a "in" e "out" della catena principale. Una porta di ingresso in più apre un'altra catena dentro il gruppo: da fuori ci
        si arriva con "vai a". A una porta di uscita in più si arriva da dentro con "vai a"; da lì il flusso prosegue fuori, dove scegli.
      </p>
      {ins.map((l) => (
        <div class="row" key={l.uid}>
          <span title="Porta di ingresso">⇥</span>
          <input
            type="text"
            class="grow"
            value={l.port}
            disabled={onNiFi(lanePortKey(node, l))}
            title={onNiFi(lanePortKey(node, l)) ? fixedName : "Nome della porta di ingresso"}
            onInput={(e) => edit((g) => { const x = g.lanes.find((y) => y.uid === l.uid); if (x) x.port = val(e); })}
          />
          <button
            class="btn small danger"
            title="Togli la porta: la sua catena resta dentro il gruppo come ingresso libero"
            onClick={() =>
              edit((g) => {
                for (const x of g.lanes) if (x.uid === l.uid) delete x.port;
                g.lanes = g.lanes.filter((x) => x.chain.length || x.port !== undefined);
              })
            }
          >
            ✕
          </button>
        </div>
      ))}
      {outs.map((x) => (
        <div class="row" key={x.uid}>
          <span title="Porta di uscita">⇤</span>
          <input
            type="text"
            value={x.name}
            style={{ width: '8em' }}
            disabled={onNiFi(exitPortKey(node, x))}
            title={onNiFi(exitPortKey(node, x)) ? fixedName : "Nome della porta di uscita"}
            onInput={(e) => edit((g) => { const y = g.outs?.find((z) => z.uid === x.uid); if (y) y.name = val(e); })}
          />
          <select
            class="grow"
            value={x.goto ?? ''}
            title="Dove prosegue il flusso, fuori dal gruppo"
            onChange={(e) =>
              edit((g) => {
                const y = g.outs?.find((z) => z.uid === x.uid);
                if (!y) return;
                const v = val(e);
                if (v) y.goto = v;
                else delete y.goto;
              })
            }
          >
            <option value="">fuori: non collegata</option>
            {outside.map((n) => (
              <option value={n.uid} key={n.uid}>
                → {kindIcon(n)}
                {n.name}
              </option>
            ))}
          </select>
          <button class="btn small danger" title="Togli la porta di uscita" onClick={() => edit((g) => (g.outs = g.outs?.filter((z) => z.uid !== x.uid)))}>
            ✕
          </button>
        </div>
      ))}
      <div class="row">
        <button
          class="btn small"
          onClick={() => edit((g) => g.lanes.push({ uid: newId(), chain: [], port: `in ${ins.length + 2}` }))}
        >
          + Porta di ingresso
        </button>
        <button
          class="btn small"
          onClick={() => edit((g) => (g.outs ??= []).push({ uid: newId(), name: `out ${outs.length + 2}` }))}
        >
          + Porta di uscita
        </button>
      </div>
    </>
  );
}

function NodeActions({ uid, update, bound, onDeleted }: { uid: string; update: Update; bound: boolean; onDeleted?: () => void }) {
  return (
    <>
      <h3>Posizione</h3>
      <div class="row">
        <button class="btn small" onClick={() => update((d) => moveNode(d, uid, -1))}>
          ↑ Su
        </button>
        <button class="btn small" onClick={() => update((d) => moveNode(d, uid, 1))}>
          ↓ Giù
        </button>
        <div class="grow" />
        <button
          class="btn small danger"
          title={bound ? 'Verrà eliminato anche da NiFi quando applichi le modifiche' : ''}
          onClick={() => {
            update((d) => removeNode(d, uid));
            onDeleted?.();
          }}
        >
          Elimina
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- selezione

export function SelectionPanel(
  c: Common & { selected: string[]; clearSelection: () => void; onOpenLife: (uid: string) => void },
) {
  const { draft, update, selected } = c;
  const [groupName, setGroupName] = useState('Nuovo gruppo');
  const [error, setError] = useState('');

  if (selected.length > 1) {
    const procCount = selected.filter((u) => findNode(draft, u)?.node.kind === 'processor').length;
    const shared = procCount ? sharedRels(draft, selected, c.catalog) : [];
    const anyBound = selected.some((u) => draft.bindings[u]);
    return (
      <>
        <h3>{selected.length} nodi selezionati</h3>
        {procCount > 1 && (
          <>
            <h3>Relationship in comune</h3>
            <p class="muted" style={{ marginTop: 0 }}>
              {`Cambia la destinazione su tutti i ${procCount} processor selezionati che hanno quella relationship.`}
            </p>
            {!shared.length && <div class="muted">Nessuna relationship in comune.</div>}
            <div class="rels">
              {shared.map((r) => (
                <Fragment key={r.rel}>
                  <span class="rel" title={r.count < procCount ? `in ${r.count} di ${procCount}` : undefined}>
                    {r.rel}
                    {r.count < procCount && <span class="muted">{` (${r.count}/${procCount})`}</span>}
                  </span>
                  <select value={r.key ?? ''} onChange={(e) => update((d) => setRelOnAll(d, selected, r.rel, val(e), c.catalog))}>
                    {r.key === undefined && (
                      <option value="" disabled>
                        — diverse —
                      </option>
                    )}
                    {r.key === 'branch' && (
                      <option value="branch" disabled>
                        ↳ ramo (di ciascuno)
                      </option>
                    )}
                    <option value="main">↓ flusso principale</option>
                    <option value="rule">regola globale</option>
                    <ActionOptions draft={draft} withKeep={anyBound || r.key === 'keep'} />
                  </select>
                </Fragment>
              ))}
            </div>
          </>
        )}
        <h3>Raggruppa</h3>
        <label class="field">
          <span>Nome del process group</span>
          <input type="text" value={groupName} onInput={(e) => setGroupName(val(e))} />
        </label>
        <button
          class="btn primary"
          onClick={() => {
            let err: string | undefined;
            update((d) => (err = groupNodes(d, selected, groupName.trim() || 'Gruppo')));
            if (err) setError(err);
            else c.clearSelection();
          }}
        >
          Raggruppa in Process Group
        </button>
        {error && <div class="error">{error}</div>}
        <p class="muted">
          Le porte di ingresso e uscita vengono create e collegate da sole. Se i nodi esistono già su NiFi, vengono spostati
          dentro il nuovo gruppo così come sono (stesso processor, niente da reinserire).
        </p>
        <h3>Elimina</h3>
        <button
          class="btn small danger"
          title={anyBound ? 'Quelli che esistono su NiFi verranno eliminati anche lì quando applichi le modifiche' : ''}
          onClick={() => {
            update((d) => {
              for (const u of selected) if (findNode(d, u)) removeNode(d, u);
            });
            c.clearSelection();
          }}
        >
          {`Elimina i ${selected.length} nodi selezionati`}
        </button>
      </>
    );
  }

  const loc = findNode(draft, selected[0]);
  const node = loc?.node;
  if (!loc || !node) return null;
  if (node.kind === 'processor') return <ProcessorPanel node={node} {...c} />;
  const bound = !!draft.bindings[node.uid];
  const isLast = loc.index === loc.chain.length - 1;
  const edit = (fn: (n: FlowNode) => void) =>
    update((d) => {
      const n = findNode(d, node.uid)?.node;
      if (n) fn(n);
    });
  const links = linkTargets(draft, node.uid);
  return (
    <>
      <h3>{node.kind === 'funnel' ? 'Funnel' : 'Process Group'}</h3>
      <label class="field">
        <span>Nome{node.kind === 'funnel' ? ' (solo nella bozza: in NiFi i funnel non hanno nome)' : ''}</span>
        <input type="text" value={node.name} onInput={(e) => edit((n) => (n.name = val(e)))} />
      </label>
      {isLast && (
        <label class="field">
          <span>Dopo di questo</span>
          <select
            value={node.goto ?? ''}
            onChange={(e) =>
              edit((n) => {
                if (n.kind === 'processor') return;
                const v = val(e);
                if (v) n.goto = v;
                else delete n.goto;
              })
            }
          >
            <option value="">fine della catena</option>
            {links.map((n) => (
              <option value={n.uid} key={n.uid}>
                → vai a {kindIcon(n)}
                {n.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {node.kind === 'funnel' && (
        <>
          <h3>Uscite</h3>
          <p class="muted" style={{ marginTop: 0 }}>
            Oltre a proseguire nella catena, un funnel può mandare tutto ad altre destinazioni: ognuna riceve una copia.
          </p>
          <CopyList owner={node} branches={node.branches ?? []} update={update} />
          <button class="btn small" onClick={() => edit((n) => n.kind === 'funnel' && addCopyBranch(n))}>
            + Uscita
          </button>
        </>
      )}
      {node.kind === 'group' && (
        <button class="btn small" style={{ marginBottom: '8px' }} onClick={() => c.onOpenLife(node.uid)} title="Parameter context, FlowFile concurrency, code, commenti…">
          Impostazioni del gruppo in Life →{(node.settingsTouched?.length ?? 0) > 0 ? ' · da applicare' : ''}
        </button>
      )}
      {node.kind === 'group' && <GroupPorts node={node} draft={draft} update={update} />}
      {node.kind === 'group' && (
        <button class="btn" onClick={() => update((d) => ungroup(d, node.uid))}>
          Sciogli il gruppo
        </button>
      )}
      <NodeActions uid={node.uid} update={update} bound={bound} onDeleted={c.clearSelection} />
    </>
  );
}

// ---------------------------------------------------------------- flusso

/** Azione proposta quando un processor smette di seguire una regola. */
function otherAction(rule: RelRule, draft: StructureDraft): RelAction {
  if (rule.action.kind !== 'terminate') return { kind: 'terminate' };
  const sink = draft.sinks[0];
  return sink ? { kind: 'sink', sinkId: sink.id } : { kind: 'self' };
}

function RuleBox({ rule, index, users, ...c }: Common & { rule: RelRule; index: number; users: RuleUser[] }) {
  const { draft, update } = c;
  const [open, setOpen] = useState(false);
  const follow = users.filter((u) => u.follows).length;
  const setOverride = (uid: string, rel: string, a: RelAction | undefined) =>
    update((d) => {
      const n = findNode(d, uid)?.node;
      if (n?.kind !== 'processor') return;
      if (a) n.overrides[rel] = a;
      else delete n.overrides[rel];
    });
  const move = (delta: number) =>
    update((d) => {
      const j = index + delta;
      if (j < 0 || j >= d.rules.length) return;
      [d.rules[index], d.rules[j]] = [d.rules[j], d.rules[index]];
    });
  return (
    <div class={'rule' + (open ? ' open' : '')}>
      <div class="row">
        <input type="text" style={{ width: '110px' }} value={rule.pattern} placeholder="es. *failure*" onInput={(e) => update((d) => (d.rules[index].pattern = val(e)))} />
        <select class="grow" value={encodeAction(rule.action)} onChange={(e) => update((d) => (d.rules[index].action = decodeAction(val(e))))}>
          <ActionOptions draft={draft} withNext />
        </select>
        <button class="btn small" title="Su (le regole si leggono dall'alto)" onClick={() => move(-1)}>
          ↑
        </button>
        <button class="btn small" title="Elimina la regola" onClick={() => update((d) => d.rules.splice(index, 1))}>
          ✕
        </button>
      </div>
      {users.length > 0 ? (
        <button class="link-btn" onClick={() => setOpen(!open)}>
          {open ? '▾' : '▸'} {follow} su {users.length} la seguono{users.length - follow ? ` · ${users.length - follow} eccezioni` : ''}
        </button>
      ) : (
        <div class="muted rule-none">nessuna relationship nella bozza</div>
      )}
      {open && (
        <ul class="rule-users">
          {users.map((u) => (
            <li key={u.node.uid + u.rel}>
              <label class="check">
                <input type="checkbox" checked={u.follows} onChange={() => setOverride(u.node.uid, u.rel, u.follows ? otherAction(rule, draft) : undefined)} />
                <span class="grow">
                  {u.node.name} <span class="muted">· {u.rel}</span>
                </span>
              </label>
              {!u.follows && u.override && (
                <select value={encodeAction(u.override)} onChange={(e) => setOverride(u.node.uid, u.rel, decodeAction(val(e)))}>
                  <ActionOptions draft={draft} links={linkTargets(draft, u.node.uid)} withKeep={u.override.kind === 'keep'} />
                </select>
              )}
            </li>
          ))}
          {follow < users.length && (
            <li>
              <button class="btn small" onClick={() => update((d) => users.forEach((u) => {
                const n = findNode(d, u.node.uid)?.node;
                if (n?.kind === 'processor') delete n.overrides[u.rel];
              }))}>
                Tutti seguono la regola
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export function FlowPanel(c: Common & { onReload: () => void; onUnlink: () => void; onOpenLife: (uid: string) => void; busy: boolean }) {
  const { draft, update } = c;
  const users = ruleUsers(draft, c.catalog);
  const handlerUsers = sinkUsers(draft, c.catalog);
  const [openSink, setOpenSink] = useState<string | null>(null);

  return (
    <>
      <h3>Flusso</h3>
      {draft.target ? (
        <div class="box linked">
          <div>
            <span class="nifi-dot" /> Collegata al process group <b>{draft.target.name || '(senza nome)'}</b>
            {draft.target.only ? ' (solo i componenti scelti)' : ''}
          </div>
          <div class="muted" style={{ margin: '4px 0 8px' }}>
            "Applica modifiche" cambia solo ciò che è nella bozza; il resto del process group non viene toccato.
          </div>
          <label class="check">
            <input type="checkbox" checked={draft.relayout} onChange={(e) => update((d) => (d.relayout = (e.target as HTMLInputElement).checked))} />
            Riallinea anche i componenti che esistono già
          </label>
          <div class="row">
            <button class="btn small" disabled={c.busy} onClick={c.onReload}>
              Ricarica da NiFi
            </button>
            <button class="btn small" disabled={c.busy} onClick={c.onUnlink} title="La bozza resta, ma la prossima volta crea un flusso nuovo">
              Scollega
            </button>
          </div>
        </div>
      ) : (
        <>
          <label class="field">
            <span>Nome</span>
            <input type="text" value={draft.name} onInput={(e) => update((d) => (d.name = val(e)))} />
          </label>
          <label class="check">
            <input type="checkbox" checked={draft.wrapInGroup} onChange={(e) => update((d) => (d.wrapInGroup = (e.target as HTMLInputElement).checked))} />
            Crea tutto dentro un nuovo Process Group con questo nome
          </label>
        </>
      )}
      <button
        class="btn small"
        style={{ margin: '8px 0' }}
        onClick={() => c.onOpenLife(HOME)}
        title="Nome, parameter context, FlowFile concurrency, code, commenti del process group che contiene il flusso"
      >
        Impostazioni del gruppo del flusso in Life →{(draft.home?.settingsTouched?.length ?? 0) > 0 || draft.home?.nameTouched ? ' · da applicare' : ''}
      </button>
      <label class="field">
        <span>Dove finisce una catena (il "+" non riempito)</span>
        <select value={draft.endOfChain} onChange={(e) => update((d) => (d.endOfChain = val(e) as StructureDraft['endOfChain']))}>
          <option value="funnel">In un funnel (comodo per guardare la coda)</option>
          <option value="terminate">Termina (auto-terminate)</option>
          <option value="open">Lascia aperta</option>
        </select>
      </label>

      <h3>Regole per le relationship</h3>
      <p class="muted" style={{ marginTop: 0 }}>
        Valgono per le relationship che non sono principali né rami. Vince la prima che corrisponde; <code>*</code> è un
        jolly. Apri una regola per vedere chi la segue: togli la spunta per fare un'eccezione.
      </p>
      {draft.rules.map((r, i) => (
        <RuleBox key={r.id} rule={r} index={i} users={users.get(r.id) ?? []} {...c} />
      ))}
      <button class="btn small" onClick={() => update((d) => d.rules.splice(Math.max(0, d.rules.length - 1), 0, { id: newId(), pattern: '', action: { kind: 'terminate' } }))}>
        + Regola
      </button>

      <h3>Gestori</h3>
      <p class="muted" style={{ marginTop: 0 }}>
        Dove mandare failure, no retry e simili. Ogni gestore è una o più tappe in fila (es. UpdateAttribute → PutDatabaseRecord);
        ogni tappa può essere un componente solo per tutti, uno per processor, o uno per gruppo di processor.
      </p>
      {draft.sinks.map((s) => {
        const us = handlerUsers.get(s.id) ?? [];
        return openSink === s.id ? (
          <SinkEditor key={s.id} sink={s} users={us} draft={draft} catalog={c.catalog} update={update} openPicker={c.openPicker} onClose={() => setOpenSink(null)} />
        ) : (
          <div class="sink-row" key={s.id} onClick={() => setOpenSink(s.id)} title="Modifica">
            <span class="grow">
              <b>{s.name}</b>{' '}
              <span class="muted">
                · {s.stages.map((st) => `${st.handler.kind === 'funnel' ? 'Funnel' : (c.catalog.processor(st.handler.ref)?.shortName ?? shortType(st.handler.ref.type))} (${GROUPING_LABEL[st.grouping]})`).join(' → ')}
                {s.goto ? ` → ${linkName(draft, s.goto) ?? '?'}` : ''}
                {' · '}
                {us.length} processor
              </span>
            </span>
            <span class="muted">▸</span>
          </div>
        );
      })}
      <button
        class="btn small"
        onClick={() =>
          update((d) =>
            d.sinks.push({ id: newId(), name: 'Nuovo gestore', stages: [{ id: newId(), grouping: 'shared', handler: { kind: 'funnel' } }] }),
          )
        }
      >
        + Gestore
      </button>
    </>
  );
}
