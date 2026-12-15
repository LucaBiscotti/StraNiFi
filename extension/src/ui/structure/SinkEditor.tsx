// Editor di un gestore: tappe in fila (es. UpdateAttribute → PutDatabaseRecord), ognuna "uno per tutti",
// "uno per processor" o "a gruppi", con lo schema di chi va dove.

import type { Catalog } from '../../nifi/catalog.ts';
import { shortType } from '../../nifi/types.ts';
import {
  forwardRels,
  groupOf,
  groupsOf,
  stageName,
  topology,
  type SinkUser,
  type StageClass,
} from '../../model/handlers.ts';
import { linkPoints, newId, walkDraft, type Grouping, type RelAction, type Sink, type SinkStage, type StructureDraft } from '../../model/structure.ts';
import type { PickerRequest, Update } from './Panels.tsx';

const val = (e: Event) => (e.target as HTMLInputElement).value;

export const GROUPING_LABEL: Record<Grouping, string> = {
  shared: 'uno per tutti',
  individual: 'uno per processor',
  custom: 'a gruppi',
};

/** Riassunto per menu e righe: "uno per processor → uno per tutti". */
export const sinkSummary = (s: Sink) => s.stages.map((st) => GROUPING_LABEL[st.grouping]).join(' → ');

const typeName = (st: SinkStage, catalog: Catalog) =>
  st.handler.kind === 'funnel' ? 'Funnel' : (catalog.processor(st.handler.ref)?.shortName ?? shortType(st.handler.ref.type));

const nextLetter = (st: SinkStage) => {
  const used = new Set(groupsOf(st).map((g) => g.name));
  for (let i = 0; i < 26; i++) if (!used.has(String.fromCharCode(65 + i))) return String.fromCharCode(65 + i);
  return `G${used.size + 1}`;
};

// ---------------------------------------------------------------- schema

/** Processor a sinistra, poi una colonna per tappa: chi finisce in quale componente. */
function HandlerMap({ sink, users, catalog }: { sink: Sink; users: SinkUser[]; catalog: Catalog }) {
  if (!users.length) return null;
  const topo = topology(sink, users);
  const rowH = 22;
  const W = 330;
  const cols = sink.stages.length + 1;
  const colW = W / cols;
  const boxW = colW - 12;
  const shown = users.slice(0, 40);
  const yOf = new Map(shown.map((u, i) => [u.node.uid, 18 + i * rowH]));
  type Box = { x: number; y: number; label: string; title: string };
  const boxes: Box[] = [];
  const lines: string[] = [];
  const at: Map<string, number>[] = sink.stages.map(() => new Map()); // tappa -> uid -> y del suo componente
  shown.forEach((u) => boxes.push({ x: 0, y: yOf.get(u.node.uid)!, label: u.node.name, title: `${u.node.name} · ${u.rels.join(', ')}` }));
  sink.stages.forEach((st, k) => {
    const items: { cls: StageClass; y: number }[] = [];
    for (const t of topo.scopes.values())
      for (const cls of t.classes[k]) {
        const ys = cls.users.map((u) => yOf.get(u)).filter((y): y is number => y !== undefined);
        if (ys.length) items.push({ cls, y: ys.reduce((a, b) => a + b, 0) / ys.length });
      }
    items.sort((a, b) => a.y - b.y);
    let last = -Infinity;
    for (const it of items) {
      it.y = Math.max(it.y, last + rowH);
      last = it.y;
      const label = it.cls.local ? typeName(st, catalog) : it.cls.suffix || 'tutti';
      boxes.push({ x: (k + 1) * colW, y: it.y, label, title: `${stageName(sink, k) || typeName(st, catalog)}${it.cls.suffix ? ' · ' + it.cls.suffix : ''}` });
      for (const u of it.cls.users) at[k].set(u, it.y);
    }
  });
  // collegamenti: processor -> tappa 1 -> tappa 2 ...
  const seen = new Set<string>();
  const link = (x0: number, y0: number, x1: number, y1: number) => {
    const d = `M${x0},${y0} C${(x0 + x1) / 2},${y0} ${(x0 + x1) / 2},${y1} ${x1},${y1}`;
    if (!seen.has(d)) lines.push(d), seen.add(d);
  };
  for (const u of shown) {
    let x = boxW;
    let y = yOf.get(u.node.uid)!;
    sink.stages.forEach((_, k) => {
      const y1 = at[k].get(u.node.uid);
      if (y1 === undefined) return;
      link(x, y, (k + 1) * colW, y1);
      x = (k + 1) * colW + boxW;
      y = y1;
    });
  }
  const H = Math.max(...boxes.map((b) => b.y)) + 14;
  const clip = (s: string) => (s.length * 6 > boxW - 8 ? s.slice(0, Math.max(3, Math.floor((boxW - 8) / 6) - 1)) + '…' : s);
  return (
    <svg class="handler-map" width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
      <text x={2} y={9} class="hm-head">processor</text>
      {sink.stages.map((st, k) => (
        <text key={st.id} x={(k + 1) * colW + 2} y={9} class="hm-head">
          {k + 1}. {clip(typeName(st, catalog))}
        </text>
      ))}
      {lines.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="#8a989f" stroke-width="1.2" />
      ))}
      {boxes.map((b, i) => (
        <g key={i}>
          <title>{b.title}</title>
          <rect x={b.x} y={b.y - 8} width={boxW} height={16} rx={b.x ? 3 : 2} class={b.x ? 'hm-box' : 'hm-proc'} />
          <text x={b.x + 4} y={b.y + 4} class="hm-text">
            {clip(b.label)}
          </text>
        </g>
      ))}
      {users.length > shown.length && (
        <text x={2} y={H - 2} class="hm-head">
          … e altri {users.length - shown.length}
        </text>
      )}
    </svg>
  );
}

// ---------------------------------------------------------------- tappa

function StageBox({
  sink,
  k,
  users,
  catalog,
  edit,
  openPicker,
}: {
  sink: Sink;
  k: number;
  users: SinkUser[];
  catalog: Catalog;
  edit: (fn: (s: Sink) => void) => void;
  openPicker: (r: PickerRequest) => void;
}) {
  const st = sink.stages[k];
  const editStage = (fn: (st: SinkStage) => void) =>
    edit((s) => {
      const x = s.stages.find((y) => y.id === st.id);
      if (x) fn(x);
    });
  const prev = sink.stages.slice(0, k);
  // Dopo un componente comune o a gruppi non si torna a "uno per processor": eredita i gruppi di prima.
  const canIndividual = prev.every((p) => p.grouping === 'individual');
  const props = st.handler.kind === 'processor' ? Object.entries(st.handler.properties) : [];
  const last = k === sink.stages.length - 1;
  const rels = st.handler.kind === 'processor' ? (catalog.processor(st.handler.ref)?.relationships.map((r) => r.name) ?? []) : [];
  const fwd = forwardRels(st, catalog);
  const scopes = new Set(users.map((u) => u.scope));
  const topo = topology(sink, users);
  const merged = [...topo.scopes.values()].flatMap((t) => t.classes[k].filter((c) => c.merged).map((c) => c.merged!.join(' + ')));

  const setGrouping = (g: Grouping) =>
    editStage((x) => {
      x.grouping = g;
      if (g === 'custom' && !x.groups?.length) x.groups = [{ id: newId(), name: 'A' }, { id: newId(), name: 'B' }];
    });

  return (
    <div class="stage">
      <div class="row stage-head">
        <span class="stage-n">{k + 1}</span>
        <b class="grow">{typeName(st, catalog)}</b>
        <button class="btn small" onClick={() => openPicker({ for: 'sink', sinkId: sink.id, stageId: st.id })}>
          Cambia tipo
        </button>
        {sink.stages.length > 1 && (
          <button class="btn small danger" title="Togli questa tappa" onClick={() => edit((s) => (s.stages = s.stages.filter((y) => y.id !== st.id)))}>
            ✕
          </button>
        )}
      </div>
      {k > 0 && (
        <label class="field">
          <span>Nome dei componenti</span>
          <input type="text" value={st.name ?? ''} placeholder={stageName({ ...sink, stages: sink.stages.map((y, i) => (i === k ? { ...y, name: undefined } : y)) }, k)} onInput={(e) => editStage((x) => (x.name = val(e) || undefined))} />
        </label>
      )}
      <div class="seg grouping">
        {(['shared', 'individual', 'custom'] as Grouping[]).map((g) => (
          <button
            key={g}
            class={st.grouping === g ? 'on' : ''}
            disabled={g === 'individual' && !canIndividual}
            title={g === 'individual' && !canIndividual ? 'Dopo un componente comune non si torna a uno per processor' : ''}
            onClick={() => setGrouping(g)}
          >
            {GROUPING_LABEL[g]}
          </button>
        ))}
      </div>
      {st.grouping === 'individual' && !canIndividual && (
        <div class="muted small-note">La tappa prima ha già unito i flowfile: questa segue gli stessi gruppi.</div>
      )}
      {st.grouping === 'custom' && (
        <div class="groups">
          <div class="row wrap">
            {groupsOf(st).map((g, i) => (
              <span class="group-chip" key={g.id}>
                <input
                  type="text"
                  value={g.name}
                  onInput={(e) =>
                    editStage((x) => {
                      x.groups ??= groupsOf(x).map((y) => ({ ...y }));
                      const t = x.groups.find((y) => y.id === g.id);
                      if (t) t.name = val(e);
                    })
                  }
                />
                {i > 0 && (
                  <button
                    class="link-btn"
                    title="Togli il gruppo (chi c'era va nel primo)"
                    onClick={() =>
                      editStage((x) => {
                        x.groups = groupsOf(x).filter((y) => y.id !== g.id);
                        for (const [u, gid] of Object.entries(x.assign ?? {})) if (gid === g.id) delete x.assign![u];
                      })
                    }
                  >
                    ✕
                  </button>
                )}
              </span>
            ))}
            <button class="btn small" onClick={() => editStage((x) => (x.groups = [...groupsOf(x), { id: newId(), name: nextLetter(x) }]))}>
              + gruppo
            </button>
          </div>
          {users.length > 0 && (
            <ul class="group-users">
              {users.map((u) => (
                <li class="row" key={u.node.uid}>
                  <span class="grow">
                    {u.node.name} <span class="muted">· {u.rels.join(', ')}</span>
                  </span>
                  <select
                    value={groupOf(st, u.node.uid).id}
                    onChange={(e) =>
                      editStage((x) => {
                        x.groups ??= groupsOf(x).map((y) => ({ ...y }));
                        (x.assign ??= {})[u.node.uid] = val(e);
                      })
                    }
                  >
                    {groupsOf(st).map((g) => (
                      <option value={g.id} key={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
          )}
          {merged.length > 0 && <div class="muted small-note">Uniti perché la tappa prima li manda già insieme: {merged.join(', ')}.</div>}
          {scopes.size > 1 && <div class="muted small-note">Processor in process group diversi hanno comunque componenti separati.</div>}
        </div>
      )}
      {st.handler.kind === 'processor' && (
        <div class="stage-props">
          {props.map(([key, v], i) => (
            <div class="row" style={{ marginBottom: '4px' }} key={i}>
              <input
                type="text"
                class="grow"
                value={key}
                placeholder="property"
                onChange={(e) =>
                  editStage((x) => {
                    if (x.handler.kind !== 'processor') return;
                    const entries = Object.entries(x.handler.properties);
                    entries[i] = [val(e), entries[i][1]];
                    x.handler.properties = Object.fromEntries(entries);
                  })
                }
              />
              <input
                type="text"
                class="grow"
                value={v}
                placeholder="valore"
                onInput={(e) => editStage((x) => x.handler.kind === 'processor' && (x.handler.properties[key] = val(e)))}
              />
              <button class="btn small" onClick={() => editStage((x) => x.handler.kind === 'processor' && delete x.handler.properties[key])}>
                ✕
              </button>
            </div>
          ))}
          <button
            class="btn small"
            onClick={() =>
              editStage((x) => {
                if (x.handler.kind !== 'processor') return;
                let p = 'nuova.property';
                for (let i = 2; p in x.handler.properties; i++) p = `nuova.property.${i}`;
                x.handler.properties[p] = '';
              })
            }
          >
            + Property
          </button>
          {!last && rels.length > 1 && (
            <label class="field" style={{ marginTop: '6px' }}>
              <span>Verso la tappa {k + 2} (le altre relationship vengono terminate)</span>
              <select value={fwd[0] ?? ''} onChange={(e) => editStage((x) => (x.forward = [val(e)]))}>
                {rels.map((r) => (
                  <option value={r} key={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- gestore

export function SinkEditor({
  sink,
  users,
  draft,
  catalog,
  update,
  openPicker,
  onClose,
}: {
  sink: Sink;
  users: SinkUser[];
  draft: StructureDraft;
  catalog: Catalog;
  update: Update;
  openPicker: (r: PickerRequest) => void;
  onClose: () => void;
}) {
  const edit = (fn: (s: Sink) => void) =>
    update((d) => {
      const s = d.sinks.find((x) => x.id === sink.id);
      if (s) fn(s);
    });
  const inRules = draft.rules.some((r) => r.action.kind === 'sink' && r.action.sinkId === sink.id);
  const addStage = () => {
    const id = newId();
    edit((s) => {
      const prev = s.stages[s.stages.length - 1];
      s.stages.push({ id, grouping: prev.grouping === 'individual' ? 'shared' : prev.grouping === 'custom' ? 'custom' : 'shared', groups: prev.groups?.map((g) => ({ ...g })), assign: prev.assign && { ...prev.assign }, handler: { kind: 'funnel' } });
    });
    openPicker({ for: 'sink', sinkId: sink.id, stageId: id });
  };
  const remove = () =>
    update((d) => {
      d.sinks = d.sinks.filter((s) => s.id !== sink.id);
      const orphan = (a: RelAction) => a.kind === 'sink' && a.sinkId === sink.id;
      for (const r of d.rules) if (orphan(r.action)) r.action = { kind: 'terminate' };
      walkDraft(d, (n) => {
        if (n.kind !== 'processor') return;
        for (const [rel, a] of Object.entries(n.overrides)) if (orphan(a)) delete n.overrides[rel];
      });
    });
  const hasPlaceholders = sink.stages.some((st) => st.grouping !== 'shared');

  return (
    <div class="box sink-editor">
      <div class="row" style={{ marginBottom: '8px' }}>
        <button class="btn small" title="Chiudi" onClick={onClose}>
          ▾
        </button>
        <input class="grow" type="text" value={sink.name} onInput={(e) => edit((s) => (s.name = val(e)))} />
        <button class="btn small danger" title="Elimina gestore" onClick={remove}>
          ✕
        </button>
      </div>
      {users.length ? (
        <>
          <div class="muted small-note">
            Ci mandano flowfile {users.length} processor{inRules ? ' (dalle regole e dalle eccezioni)' : ''}.
          </div>
          <HandlerMap sink={sink} users={users} catalog={catalog} />
        </>
      ) : (
        <div class="muted small-note">Nessun processor ci manda niente: sceglilo in una regola qui sopra o nella relationship di un processor.</div>
      )}
      {sink.stages.map((_, k) => (
        <div key={sink.stages[k].id}>
          {k > 0 && <div class="stage-arrow">↓ {forwardRels(sink.stages[k - 1], catalog).join(', ') || 'tutto'}</div>}
          <StageBox sink={sink} k={k} users={users} catalog={catalog} edit={edit} openPicker={openPicker} />
        </div>
      ))}
      <button class="btn small" onClick={addStage} title="Es. dopo un UpdateAttribute per processor, un PutDatabaseRecord unico">
        + Tappa dopo
      </button>
      <SinkExit sink={sink} draft={draft} edit={edit} />
      {hasPlaceholders && (
        <div class="muted small-note" style={{ marginTop: '6px' }}>
          Segnaposto nelle property: <code>{'{{processor}}'}</code> <code>{'{{relationship}}'}</code> <code>{'{{group}}'}</code>{' '}
          <code>{'{{sink}}'}</code>
        </div>
      )}
    </div>
  );
}

/** Dove va il gestore dopo l'ultima tappa: niente (termina) o una porta di uscita. */
function SinkExit({ sink, draft, edit }: { sink: Sink; draft: StructureDraft; edit: (fn: (s: Sink) => void) => void }) {
  const ports = linkPoints(draft).filter((p) => p.kind === 'out-port');
  if (!ports.length && !sink.goto) return null;
  return (
    <label class="field" style={{ marginTop: '8px' }}>
      <span>Dopo l'ultima tappa</span>
      <select value={sink.goto ?? ''} onChange={(e) => edit((s) => (s.goto = (e.target as HTMLSelectElement).value || undefined))}>
        <option value="">finisce qui (il resto viene terminato)</option>
        {ports.map((p) => (
          <option key={p.uid} value={p.uid}>
            {`→ ${p.name}${p.scope ? ` (dentro "${p.group?.name ?? ''}")` : ''}`}
          </option>
        ))}
      </select>
    </label>
  );
}
