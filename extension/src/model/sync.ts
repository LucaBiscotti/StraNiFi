// Porta NiFi allo stato descritto dal piano, toccando solo quello che la bozza conosce (bindings).
//
// Sicurezza:
// - si cancellano solo componenti e connessioni legati alla bozza;
// - un componente con collegamenti non gestiti non viene cancellato;
// - niente modifiche se un processor coinvolto è in esecuzione o se una coda da eliminare non è vuota;
// - le property sensibili mascherate (********) non vengono mai riscritte;
// - prima si prepara l'elenco delle operazioni (anteprima), poi si esegue.

import type { NiFiApi } from '../nifi/api.ts';
import {
  allSnapshots,
  fetchBoring,
  fetchSnapshot,
  groupSettingsOf,
  MASK,
  parseParamContext,
  parseService,
  type BoringSnapshot,
  type SnapComponent,
  type SnapConnection,
  type SnapParamContext,
  type SnapOther,
  type SnapProcessor,
  type SnapService,
  type Snapshot,
} from '../nifi/snapshot.ts';
import { shortType, type Position } from '../nifi/types.ts';
import { freeOrigin } from './apply.ts';
import { bounds, connKey, type ComponentKind, type Plan, type PlanComponent, type PlanConnection } from './compile.ts';
import { queueDiff, queueFields, queueFor, servicesInDependencyOrder } from './boring.ts';
import {
  GROUP_SETTING_LABEL,
  groupSettingText,
  serviceRefUid,
  type DraftTarget,
  type GroupSettingKey,
  type GroupSettings,
  type ServiceNode,
  type StructureDraft,
} from './structure.ts';

const COLLECTION: Record<ComponentKind, string> = {
  processor: 'processors',
  funnel: 'funnels',
  group: 'process-groups',
  'input-port': 'input-ports',
  'output-port': 'output-ports',
};
const CONNECTABLE: Record<ComponentKind, string> = {
  processor: 'PROCESSOR',
  funnel: 'FUNNEL',
  group: '',
  'input-port': 'INPUT_PORT',
  'output-port': 'OUTPUT_PORT',
};
const KIND_LABEL: Record<ComponentKind, string> = {
  processor: 'processor',
  funnel: 'funnel',
  group: 'process group',
  'input-port': 'porta di ingresso',
  'output-port': 'porta di uscita',
};

export interface SyncOp {
  kind: 'create' | 'update' | 'delete';
  label: string;
  detail?: string;
}

export interface SyncContext {
  parentGroupId: string; // dove creare, se la bozza non è ancora legata
  nifiVersion: string;
}

export interface SyncOutcome {
  bindings: Record<string, string>;
  target: DraftTarget;
  error?: string;
  /** Cose fatte a metà (es. servizio non attivato perché non valido). */
  warnings?: string[];
  /** Componente su cui portare la vista a fine lavoro. */
  focus?: { groupId: string; componentId: string };
}

export interface PreparedSync {
  ops: SyncOp[];
  blockers: string[];
  notes: string[];
  execute(onProgress?: (done: number, total: number, label: string) => void): Promise<SyncOutcome>;
}

interface Located<T> {
  item: T;
  groupId: string;
}

const samePos = (a?: Position, b?: Position) => !!a && !!b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const sameBends = (a: Position[], b: Position[]) => a.length === b.length && a.every((p, i) => samePos(p, b[i]));
const round = (p: Position) => ({ x: Math.round(p.x), y: Math.round(p.y) });

export async function prepareSync(api: NiFiApi, draft: StructureDraft, plan: Plan, ctx: SyncContext): Promise<PreparedSync> {
  const ops: SyncOp[] = [];
  const blockers: string[] = [];
  const notes: string[] = [];
  const creating = !draft.target;
  const bindings = creating ? {} : { ...draft.bindings };

  // ---------------------------------------------------------------- stato attuale
  let snap: Snapshot | undefined;
  if (!creating) {
    try {
      snap = await fetchSnapshot(api, draft.target!.groupId);
    } catch {
      blockers.push(`Il process group "${draft.target!.name}" non esiste più su NiFi: scollega la bozza per crearlo di nuovo.`);
    }
  }
  const comps = new Map<string, Located<SnapComponent>>();
  const conns = new Map<string, Located<SnapConnection>>();
  for (const s of snap ? allSnapshots(snap) : []) {
    for (const c of s.components) comps.set(c.id, { item: c, groupId: s.groupId });
    for (const c of s.connections) conns.set(c.id, { item: c, groupId: s.groupId });
  }
  const boundConnIds = new Set(Object.entries(bindings).filter(([k]) => k.startsWith('conn:')).map(([, v]) => v));

  // Gruppo che ospita servizi e parametri della bozza: quello legato, o il gruppo corrente se si crea senza contenitore.
  const homeGroup = creating ? (draft.wrapInGroup ? undefined : ctx.parentGroupId) : draft.target!.groupId;
  let boring: BoringSnapshot = { services: [] };
  if (homeGroup && (creating || snap)) boring = await fetchBoring(api, homeGroup);

  // ---------------------------------------------------------------- componenti
  const planKeys = new Set(plan.components.map((c) => c.key));
  /** Gruppo NiFi di ogni scope (se esiste già). */
  const scopeGroup = new Map<string, string>();
  if (!creating) scopeGroup.set('', draft.target!.groupId);

  interface CompDecision {
    c: PlanComponent;
    existing?: Located<SnapComponent>;
    replaceId?: string; // componente legato ma incompatibile (tipo cambiato)
    /** Componente che esiste già ma in un altro process group: si sposta (stesso id), non si ricrea. */
    moveFrom?: string;
  }
  const MOVABLE = new Set<ComponentKind>(['processor', 'funnel', 'group']);
  const decisions: CompDecision[] = [];
  for (const c of plan.components) {
    const id = bindings[c.key];
    const cur = id ? comps.get(id) : undefined;
    const wantGroup = scopeGroup.get(c.scope);
    const sameKind = cur && cur.item.kind === c.kind && (c.kind !== 'processor' || (cur.item as SnapProcessor).type === c.ref?.type);
    if (sameKind && cur!.groupId === wantGroup) {
      decisions.push({ c, existing: cur });
      if (c.kind === 'group') scopeGroup.set(c.key, cur!.item.id);
    } else if (sameKind && MOVABLE.has(c.kind)) {
      // Spostato in un altro process group (anche uno nuovo): NiFi lo sposta con uno snippet.
      decisions.push({ c, existing: cur, moveFrom: cur!.groupId });
      if (c.kind === 'group') scopeGroup.set(c.key, cur!.item.id);
    } else {
      decisions.push({ c, replaceId: cur ? cur.item.id : undefined });
      if (cur) {
        const why = cur.item.kind === 'processor' && (cur.item as SnapProcessor).type !== c.ref?.type ? 'tipo cambiato' : 'spostato di gruppo';
        notes.push(`"${c.name}" verrà ricreato (${why}): le property sensibili andranno reinserite.`);
      }
    }
  }

  // ---------------------------------------------------------------- posizioni
  const shift = new Map<string, Position>(); // scope -> spostamento dalle coordinate del piano
  let origin: Position | undefined;
  if (creating) {
    origin = await freeOrigin(api, ctx.parentGroupId);
    const b = bounds(plan, '');
    shift.set('', draft.wrapInGroup ? { x: -b.minX, y: -b.minY } : { x: origin.x - b.minX, y: origin.y - b.minY });
  } else {
    // Ancoro ogni scope al primo componente che esiste già, così il flusso non "salta" sul canvas.
    for (const d of decisions) {
      if (!d.existing || d.moveFrom || shift.has(d.c.scope)) continue;
      const p = d.existing.item.position;
      shift.set(d.c.scope, { x: p.x - d.c.position.x, y: p.y - d.c.position.y });
    }
    if (!shift.has('') && plan.components.some((c) => c.scope === '')) {
      const o = await freeOrigin(api, draft.target!.groupId);
      const b = bounds(plan, '');
      shift.set('', { x: o.x - b.minX, y: o.y - b.minY });
    }
  }
  const at = (scope: string, p: Position) => {
    const s = shift.get(scope) ?? { x: 0, y: 0 };
    return round({ x: p.x + s.x, y: p.y + s.y });
  };

  // ---------------------------------------------------------------- cancellazioni
  const replacedIds = new Set(decisions.map((d) => d.replaceId).filter(Boolean) as string[]);
  const toDelete: Located<SnapComponent>[] = [];
  for (const [key, id] of Object.entries(bindings)) {
    if (key.startsWith('conn:')) continue;
    const cur = comps.get(id);
    if (!cur) continue;
    if (planKeys.has(key) && !replacedIds.has(id)) continue;
    toDelete.push(cur);
  }
  // Un componente dentro un gruppo che sparisce se ne va con il gruppo.
  const deletedGroups = new Set(toDelete.filter((d) => d.item.kind === 'group').map((d) => d.item.id));
  const insideDeleted = (groupId: string): boolean => {
    if (deletedGroups.has(groupId)) return true;
    const parent = comps.get(groupId);
    return parent ? insideDeleted(parent.groupId) : false;
  };
  const deletions = toDelete.filter((d) => !insideDeleted(d.groupId));

  const connsDelete = new Map<string, Located<SnapConnection>>();
  const deletionsOk: Located<SnapComponent>[] = [];
  for (const d of deletions) {
    const attached = [...conns.values()].filter((c) => c.item.source.id === d.item.id || c.item.destination.id === d.item.id);
    const foreign = attached.filter((c) => !boundConnIds.has(c.item.id) && !(c.item.source.id === d.item.id && c.item.destination.id === d.item.id));
    if (foreign.length && !replacedIds.has(d.item.id)) {
      notes.push(`"${d.item.name}" non viene eliminato: ha collegamenti che la bozza non gestisce.`);
      continue;
    }
    deletionsOk.push(d);
    for (const c of attached) connsDelete.set(c.item.id, c);
  }

  // ---------------------------------------------------------------- controller service
  interface SvcDecision {
    s: ServiceNode;
    existing?: SnapService;
    body?: Record<string, unknown>;
    needsDisable: boolean;
    enable: boolean;
  }
  const svcById = new Map(boring.services.map((x) => [x.id, x]));
  /** uid servizio della bozza -> id NiFi già esistente */
  const svcIds: Record<string, string> = {};
  const svcDecisions: SvcDecision[] = [];
  const draftSvcUids = new Set(draft.services.map((x) => x.uid));
  for (const sv of draft.services) {
    const id = bindings[`svc:${sv.uid}`];
    const cur = id ? svcById.get(id) : undefined;
    if (cur && cur.type === sv.ref.type && (cur.groupId === homeGroup || sv.inherited !== undefined)) {
      svcIds[sv.uid] = cur.id;
      svcDecisions.push({ s: sv, existing: cur, needsDisable: false, enable: sv.enable && cur.state !== 'ENABLED' && cur.state !== 'ENABLING' });
    } else if (sv.inherited !== undefined) {
      // Un servizio di un gruppo superiore non si crea mai da qui.
      notes.push(`Il servizio "${sv.name}" del gruppo "${sv.inherited}" non si trova più su NiFi: viene ignorato.`);
    } else {
      if (cur) notes.push(`Il servizio "${sv.name}" verrà ricreato (tipo cambiato).`);
      svcDecisions.push({ s: sv, needsDisable: false, enable: sv.enable });
    }
  }
  /** Valore da confrontare con NiFi: i servizi non ancora creati non coincidono con niente. */
  const wantValue = (v: string | null | undefined): string | null => {
    if (v === null || v === undefined) return null;
    const uid = serviceRefUid(v);
    return uid ? (svcIds[uid] ?? `(nuovo servizio ${uid})`) : v;
  };
  const svcDelete: SnapService[] = [];
  for (const [key, id] of Object.entries(bindings)) {
    if (!key.startsWith('svc:')) continue;
    const cur = svcById.get(id);
    if (!cur || cur.groupId !== homeGroup) continue;
    const uid = key.slice(4);
    if (draftSvcUids.has(uid) && svcIds[uid] === id) continue;
    svcDelete.push(cur);
  }
  const runningRefs = (x: SnapService) => x.referencing.filter((r) => r.state === 'RUNNING').map((r) => r.name);
  for (const d of svcDecisions) {
    const label = `Servizio "${d.s.name}" (${shortType(d.s.ref.type)})${d.s.inherited !== undefined ? ` del gruppo "${d.s.inherited}"` : ''}`;
    if (!d.existing) {
      ops.push({ kind: 'create', label, detail: d.enable ? 'poi attivato' : undefined });
      continue;
    }
    const cur = d.existing;
    const body: Record<string, unknown> = { id: cur.id };
    const what: string[] = [];
    if (d.s.name !== cur.name) {
      body.name = d.s.name;
      what.push(`nome "${cur.name}" → "${d.s.name}"`);
    }
    const props: Record<string, string | null> = {};
    for (const k of d.s.touched ?? []) {
      const want = d.s.properties[k] ?? null;
      if (want === MASK) continue;
      if ((cur.properties[k] ?? null) !== wantValue(want)) props[k] = want;
    }
    if (Object.keys(props).length) {
      body.properties = props;
      what.push(`property: ${Object.keys(props).join(', ')}`);
    }
    if (what.length) {
      d.body = body;
      if (cur.state !== 'DISABLED') {
        d.needsDisable = true;
        d.enable = d.s.enable || cur.state === 'ENABLED' || cur.state === 'ENABLING';
        what.push('viene disattivato e riattivato');
        const run = runningRefs(cur);
        if (run.length) blockers.push(`Per modificare il servizio "${d.s.name}" ferma prima: ${run.join(', ')}.`);
      }
      ops.push({ kind: 'update', label, detail: what.join(' · ') });
    } else if (d.enable) ops.push({ kind: 'update', label, detail: 'attivazione' });
  }
  for (const x of svcDelete) {
    ops.push({ kind: 'delete', label: `Servizio "${x.name}" (${shortType(x.type)})`, detail: x.referencing.length ? 'solo se nessuno lo usa più' : undefined });
    const run = runningRefs(x);
    if (run.length) blockers.push(`Per eliminare il servizio "${x.name}" ferma prima: ${run.join(', ')}.`);
  }

  // ---------------------------------------------------------------- variabili (NiFi 1.x)
  const V = draft.variables;
  const varChanges: { name: string; value: string | null }[] = [];
  if (V && (V.vars.length || V.removed.length)) {
    if (parseInt(ctx.nifiVersion, 10) >= 2) notes.push('Questo NiFi non ha il variable registry (solo la 1.x): le variabili restano nella bozza.');
    else {
      const own = new Map((boring.variables ?? []).filter((v) => v.groupId === homeGroup).map((v) => [v.name, v.value ?? '']));
      const what: string[] = [];
      for (const v of V.vars) {
        const cur = own.get(v.name);
        if (cur === undefined || (v.touched && cur !== v.value)) {
          varChanges.push({ name: v.name, value: v.value });
          what.push(`${cur === undefined ? 'aggiunge' : 'modifica'} ${v.name}`);
        }
      }
      for (const name of V.removed)
        if (own.has(name) && !V.vars.some((x) => x.name === name)) {
          varChanges.push({ name, value: null });
          what.push(`toglie ${name}`);
        }
      if (what.length) ops.push({ kind: 'update', label: 'Variabili del process group', detail: what.join(', ') });
    }
  }

  // ---------------------------------------------------------------- parametri
  const P = draft.parameters;
  type ParamPlan =
    | { mode: 'none' }
    | { mode: 'create'; name: string }
    | { mode: 'update'; ctx: SnapParamContext; changes: Record<string, unknown>[]; bindGroup: boolean };
  let paramPlan: ParamPlan = { mode: 'none' };
  const paramEntity = (p: (typeof P.params)[number], sensitive = p.sensitive) => ({
    parameter: { name: p.name, value: p.value, sensitive, description: p.description ?? '' },
  });
  if (P.params.length || P.removed.length) {
    let pctx = boring.parameterContext;
    let bindGroup = false;
    if (pctx && draft.bindings.params && pctx.id !== draft.bindings.params)
      notes.push(`Il gruppo usa il parameter context "${pctx.name}": le modifiche ai parametri andranno lì.`);
    const wanted = P.contextName.trim() || `${draft.name} parametri`;
    if (!pctx) {
      bindGroup = true;
      // Un contesto con lo stesso nome esiste già? Lo si riusa (così più flussi condividono gli stessi parametri).
      const all = (await api.get('/flow/parameter-contexts')).parameterContexts ?? [];
      const same = all.find((x: any) => x.component?.name === wanted);
      if (same) {
        pctx = parseParamContext(await api.get(`/parameter-contexts/${same.id}`));
        notes.push(`Esiste già il parameter context "${wanted}": viene riusato e assegnato al gruppo.`);
      }
    }
    if (!pctx) {
      if (P.params.length) {
        paramPlan = { mode: 'create', name: wanted };
        ops.push({ kind: 'create', label: `Parameter context "${wanted}"`, detail: `${P.params.length} parametri, assegnato al gruppo` });
      }
    } else {
      const changes: Record<string, unknown>[] = [];
      const what: string[] = [];
      for (const p of P.params) {
        const cur = pctx.params.find((x) => x.name === p.name);
        if (!cur) {
          changes.push(paramEntity(p));
          what.push(`aggiunge ${p.name}`);
        } else if (p.touched) {
          if (cur.sensitive && (p.value === '' || p.value === MASK)) continue; // sensibile non riscritto
          if (cur.sensitive !== p.sensitive) notes.push(`Il parametro "${p.name}" resta ${cur.sensitive ? 'sensibile' : 'non sensibile'}: NiFi non permette di cambiarlo.`);
          if ((cur.sensitive ? true : p.value !== (cur.value ?? '')) || (p.description ?? '') !== (cur.description ?? '')) {
            changes.push(paramEntity(p, cur.sensitive));
            what.push(`modifica ${p.name}`);
          }
        }
      }
      for (const name of P.removed)
        if (pctx.params.some((x) => x.name === name) && !P.params.some((x) => x.name === name)) {
          changes.push({ parameter: { name } });
          what.push(`toglie ${name}`);
        }
      if (bindGroup) what.push('assegnato al gruppo');
      if (changes.length || bindGroup) {
        paramPlan = { mode: 'update', ctx: pctx, changes, bindGroup };
        ops.push({ kind: 'update', label: `Parameter context "${pctx.name}"`, detail: what.join(' · ') });
      }
    }
  }

  // ---------------------------------------------------------------- process group del flusso
  // Nome e impostazioni cambiati in Life. Un gruppo nuovo (creato col nome del flusso) li riceve alla creazione.
  const H = draft.home;
  let homeUpdate: { body: Record<string, unknown>; name: string } | undefined;
  if (H && (H.settingsTouched?.length || H.nameTouched) && homeGroup && (creating || snap)) {
    try {
      const cur = await api.get(`/process-groups/${homeGroup}`);
      const curName: string = cur.component?.name ?? '';
      const curS = groupSettingsOf(cur.component ?? {});
      const changed = (H.settingsTouched ?? []).filter((k) => !sameSetting(k, H.settings?.[k], curS[k]));
      const body = groupSettingsBody(H.settings ?? {}, changed);
      const what = changed.map((k) => `${GROUP_SETTING_LABEL[k]}: ${groupSettingText(k, curS[k])} → ${groupSettingText(k, H.settings?.[k])}`);
      const name = H.name?.trim();
      if (H.nameTouched && name && name !== curName) {
        body.name = name;
        what.unshift(`nome: ${curName} → ${name}`);
      }
      if (what.length) {
        homeUpdate = { body, name: (body.name as string | undefined) ?? curName };
        ops.push({ kind: 'update', label: `Process group "${curName}" (quello del flusso)`, detail: what.join(' · ') });
        if ('parameterContext' in body) {
          const ctxName = H.settings?.parameterContext?.name ?? 'nessuno';
          if (paramPlan.mode === 'create' || (paramPlan.mode === 'update' && paramPlan.bindGroup))
            blockers.push(
              `In Life hai scelto il parameter context "${ctxName}" per il gruppo del flusso, ma i parametri di Boring stuff gliene assegnerebbero un altro: togli una delle due modifiche.`,
            );
          else if (paramPlan.mode === 'update')
            notes.push(`I parametri di Boring stuff vanno nel contesto "${paramPlan.ctx.name}", ma il gruppo del flusso passa a "${ctxName}".`);
        }
      }
    } catch (e) {
      blockers.push(`Non riesco a leggere il process group del flusso: ${(e as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- connessioni
  const idOf = (key: string) => {
    const d = decisions.find((x) => x.c.key === key);
    return d?.existing?.item.id;
  };
  const compByKey = new Map(plan.components.map((c) => [c.key, c]));
  interface ConnDecision {
    p: PlanConnection;
    existing?: Located<SnapConnection>;
    /** Si sposta insieme ai suoi componenti. */
    moved?: boolean;
  }
  const connDecisions: ConnDecision[] = [];
  const matched = new Set<string>();
  for (const p of plan.connections) {
    const fromId = idOf(p.from);
    const toId = idOf(p.to);
    let existing: Located<SnapConnection> | undefined;
    if (fromId && toId) {
      const bound = bindings[connKey(p)];
      const byBinding = bound ? conns.get(bound) : undefined;
      if (byBinding && byBinding.item.source.id === fromId && byBinding.item.destination.id === toId) existing = byBinding;
      // Una connessione già presente tra gli stessi due componenti (es. fatta a mano) viene adottata.
      existing ??= [...conns.values()].find(
        (c) => c.item.source.id === fromId && c.item.destination.id === toId && !matched.has(c.item.id) && !boundConnIds.has(c.item.id),
      );
    }
    if (existing && connsDelete.has(existing.item.id)) existing = undefined;
    if (existing) matched.add(existing.item.id);
    connDecisions.push({ p, existing });
  }
  for (const id of boundConnIds) {
    const cur = conns.get(id);
    if (cur && !matched.has(id)) connsDelete.set(id, cur);
  }

  // ---------------------------------------------------------------- operazioni e controlli
  const nameOf = (c: PlanComponent) => (c.kind === 'processor' && c.ref ? `${c.name} (${shortType(c.ref.type)})` : c.kind === 'funnel' ? 'funnel' : `${KIND_LABEL[c.kind]} "${c.name}"`);
  const endpointName = (id: string) => {
    const c = comps.get(id)?.item;
    return c ? (c.kind === 'funnel' ? 'funnel' : c.name) : id.slice(0, 8);
  };
  const running = new Set<string>();
  const checkRunning = (id?: string) => {
    const c = id ? comps.get(id)?.item : undefined;
    if (c && c.kind === 'processor' && c.state === 'RUNNING') running.add(c.name);
  };

  for (const c of connsDelete.values()) {
    ops.push({ kind: 'delete', label: `Connessione ${endpointName(c.item.source.id)} → ${endpointName(c.item.destination.id)}`, detail: c.item.rels.join(', ') });
    if (c.item.queued > 0) blockers.push(`La coda ${endpointName(c.item.source.id)} → ${endpointName(c.item.destination.id)} contiene ${c.item.queued} flowfile: svuotala prima.`);
    checkRunning(c.item.source.id);
    checkRunning(c.item.destination.id);
  }
  for (const d of deletionsOk) {
    ops.push({ kind: 'delete', label: d.item.kind === 'funnel' ? 'Funnel' : `${KIND_LABEL[d.item.kind]} "${d.item.name}"` });
    checkRunning(d.item.id);
    if (d.item.kind === 'group') {
      const inner = snap ? allSnapshots(snap).find((s) => s.groupId === d.item.id) : undefined;
      for (const s of inner ? allSnapshots(inner) : []) {
        for (const c of s.components) if (c.kind === 'processor' && c.state === 'RUNNING') running.add(c.name);
        for (const c of s.connections) if (c.queued > 0) blockers.push(`Nel gruppo "${d.item.name}" ci sono code non vuote.`);
      }
    }
  }

  interface Update {
    d: CompDecision;
    body: Record<string, unknown>;
    what: string[];
  }
  const updates: Update[] = [];
  for (const d of decisions) {
    const c = d.c;
    if (!d.existing) {
      ops.push({ kind: 'create', label: nameOf(c) });
      continue;
    }
    const cur = d.existing.item;
    const body: Record<string, unknown> = { id: cur.id };
    const what: string[] = [];
    if (d.moveFrom) {
      const dest = plan.components.find((x) => x.key === c.scope);
      what.push(`spostato in "${dest?.name ?? draft.target?.name ?? 'gruppo'}" (senza ricrearlo)`);
      checkRunning(cur.id);
      if (cur.kind === 'group') {
        const inner = snap ? allSnapshots(snap).find((x) => x.groupId === cur.id) : undefined;
        for (const x of inner ? allSnapshots(inner) : []) for (const k of x.components) if (k.kind === 'processor' && k.state === 'RUNNING') running.add(k.name);
      }
    }
    if (c.kind !== 'funnel' && c.kind !== 'input-port' && c.kind !== 'output-port' && c.name !== cur.name) {
      body.name = c.name;
      what.push(`nome "${cur.name}" → "${c.name}"`);
    }
    if ((draft.relayout || d.moveFrom) && !samePos(at(c.scope, c.position), cur.position)) {
      body.position = at(c.scope, c.position);
      if (!d.moveFrom) what.push('posizione');
    }
    if (c.kind === 'processor') {
      const p = cur as SnapProcessor;
      const config: Record<string, unknown> = {};
      const isSink = c.key.includes(':sink:');
      const keys = c.touched ?? Object.keys(c.properties ?? {});
      const props: Record<string, string | null> = {};
      for (const k of isSink ? Object.keys(c.properties ?? {}) : keys) {
        const want = c.properties?.[k] ?? null;
        if (want === MASK) continue;
        if ((p.properties[k] ?? null) !== wantValue(want)) props[k] = want;
      }
      if (Object.keys(props).length) {
        config.properties = props;
        what.push(`property: ${Object.keys(props).join(', ')}`);
      }
      // Anche i gestori: le relationship che passano alla tappa dopo non vanno terminate, le altre sì.
      {
        const keepRels = c.keepRels ?? [];
        const curAuto = p.relationships.filter((r) => r.autoTerminate).map((r) => r.name);
        const wantAuto = [...new Set([...curAuto.filter((r) => keepRels.includes(r)), ...(c.autoTerminate ?? [])])];
        if (!sameSet(curAuto, wantAuto)) {
          config.autoTerminatedRelationships = wantAuto;
          what.push(`terminate: ${wantAuto.join(', ') || 'nessuna'}`);
        }
      }
      if (c.schedulingTouched && c.scheduling) {
        const s = c.scheduling;
        if (s.strategy !== p.scheduling.strategy || s.period !== p.scheduling.period || s.concurrentTasks !== p.scheduling.concurrentTasks) {
          config.schedulingStrategy = s.strategy;
          config.schedulingPeriod = s.period;
          config.concurrentlySchedulableTaskCount = s.concurrentTasks;
          what.push(`scheduling ${s.strategy === 'CRON_DRIVEN' ? 'CRON ' : ''}${s.period}`);
        }
      }
      if (Object.keys(config).length) body.config = config;
    }
    if (c.kind === 'group' && c.groupTouched?.length) {
      const cur = (d.existing.item as SnapOther).settings ?? {};
      const changed = c.groupTouched.filter((k) => !sameSetting(k, c.groupSettings?.[k], cur[k]));
      Object.assign(body, groupSettingsBody(c.groupSettings ?? {}, changed));
      for (const k of changed) what.push(`${GROUP_SETTING_LABEL[k]}: ${groupSettingText(k, cur[k])} → ${groupSettingText(k, c.groupSettings?.[k])}`);
    }
    if (what.length) {
      updates.push({ d, body, what });
      ops.push({ kind: 'update', label: nameOf(c), detail: what.join(' · ') });
      if (c.kind === 'processor' && what.some((w) => w !== 'posizione' && !w.startsWith('nome'))) checkRunning(cur.id);
    }
  }

  const connUpdates: { cd: ConnDecision; body: Record<string, unknown> }[] = [];
  for (const cd of connDecisions) {
    const from = compByKey.get(cd.p.from)!;
    const to = compByKey.get(cd.p.to)!;
    const label = `Connessione ${from.kind === 'funnel' ? 'funnel' : from.name} → ${to.kind === 'funnel' ? 'funnel' : to.name}`;
    const bends = cd.p.bends.map((b) => at(cd.p.scope, b));
    if (!cd.existing) {
      const q = Object.keys(queueFields(queueFor(draft, connKey(cd.p)))).length ? ' · coda personalizzata' : '';
      ops.push({ kind: 'create', label, detail: cd.p.rels.join(', ') + q });
      continue;
    }
    const cur = cd.existing.item;
    const body: Record<string, unknown> = { id: cur.id };
    const what: string[] = [];
    if (from.kind === 'processor' && !sameSet(cur.rels, cd.p.rels)) {
      body.selectedRelationships = cd.p.rels;
      what.push(`relationship: ${cd.p.rels.join(', ')}`);
      checkRunning(cur.source.id);
    }
    if (draft.relayout && !sameBends(cur.bends, bends)) {
      body.bends = bends;
      what.push('percorso');
    }
    const q = queueDiff(queueFor(draft, connKey(cd.p)), cur.settings);
    if (q.what.length) {
      Object.assign(body, q.fields);
      what.push(...q.what);
    }
    if (what.length) {
      connUpdates.push({ cd, body });
      ops.push({ kind: 'update', label, detail: what.join(' · ') });
    }
  }
  // Spostamenti: un gruppo di componenti per (gruppo di partenza, scope di arrivo). Le connessioni tra loro si spostano
  // insieme; NiFi rifiuta lo spostamento se restano collegamenti verso componenti che non si spostano.
  interface MoveBatch {
    from: string;
    scope: string;
    comps: CompDecision[];
    conns: string[];
  }
  const moves: MoveBatch[] = [];
  for (const d of decisions) {
    if (!d.moveFrom) continue;
    let b = moves.find((m) => m.from === d.moveFrom && m.scope === d.c.scope);
    if (!b) moves.push((b = { from: d.moveFrom, scope: d.c.scope, comps: [], conns: [] }));
    b.comps.push(d);
  }
  for (const b of moves) {
    const ids = new Set(b.comps.map((d) => d.existing!.item.id));
    for (const cd of connDecisions) {
      if (!cd.existing) continue;
      const c = cd.existing.item;
      if (ids.has(c.source.id) && ids.has(c.destination.id)) b.conns.push(c.id);
    }
    for (const c of conns.values()) {
      const touches = ids.has(c.item.source.id) || ids.has(c.item.destination.id);
      const inside = ids.has(c.item.source.id) && ids.has(c.item.destination.id) && b.conns.includes(c.item.id);
      if (touches && !inside && !connsDelete.has(c.item.id)) {
        const who = comps.get(ids.has(c.item.source.id) ? c.item.source.id : c.item.destination.id)?.item.name ?? '?';
        blockers.push(`"${who}" non si può spostare: ha un collegamento (${endpointName(c.item.source.id)} → ${endpointName(c.item.destination.id)}) che resterebbe fuori. Toglilo o gestiscilo nella bozza.`);
      }
    }
  }
  // Le connessioni che si spostano col loro componente cambiano process group: non sono "nuove".
  for (const cd of connDecisions) if (cd.existing && moves.some((m) => m.conns.includes(cd.existing!.item.id))) cd.moved = true;

  if (running.size) blockers.push(`Ferma prima questi processor: ${[...running].join(', ')}.`);

  // ---------------------------------------------------------------- esecuzione
  const execute = async (onProgress?: (done: number, total: number, label: string) => void): Promise<SyncOutcome> => {
    const next: Record<string, string> = {};
    // Binding ancora validi: componenti, connessioni, servizi e parametri che restano.
    for (const d of decisions) if (d.existing) next[d.c.key] = d.existing.item.id;
    for (const cd of connDecisions) if (cd.existing) next[connKey(cd.p)] = cd.existing.item.id;
    for (const [uid, id] of Object.entries(svcIds)) next[`svc:${uid}`] = id;
    if (paramPlan.mode === 'update') next.params = paramPlan.ctx.id;
    else if (paramPlan.mode === 'none' && draft.bindings.params && boring.parameterContext?.id === draft.bindings.params) next.params = draft.bindings.params;
    const warnings: string[] = [];
    const svcNow: Record<string, string> = { ...svcIds };
    /** Property pronte per NiFi: niente valori mascherati, servizi della bozza sostituiti dal loro id. */
    const resolve = (props: Record<string, string | null> | undefined) =>
      Object.fromEntries(
        Object.entries(props ?? {})
          .filter(([, v]) => v !== MASK)
          .map(([k, v]) => {
            const uid = serviceRefUid(v ?? undefined);
            return [k, uid ? (svcNow[uid] ?? null) : v];
          }),
      );

    const total = ops.length + moves.length + (creating && draft.wrapInGroup ? 1 : 0);
    let done = 0;
    const tick = (label: string) => onProgress?.(++done, total, label);
    const created: string[] = []; // percorsi REST, per il rollback in creazione
    let target: DraftTarget = draft.target ?? { groupId: ctx.parentGroupId, name: draft.name, nifiVersion: ctx.nifiVersion };
    let focus: SyncOutcome['focus'];

    const fresh = async (path: string) => (await api.get(path)).revision;

    try {
      for (const c of connsDelete.values()) {
        await api.deleteComponent(`/connections/${c.item.id}`);
        tick('connessione eliminata');
      }
      // I process group si cancellano dopo gli spostamenti: quello che ne esce va portato fuori prima.
      for (const d of deletionsOk.filter((x) => x.item.kind !== 'group')) {
        await api.deleteComponent(`/${COLLECTION[d.item.kind as ComponentKind]}/${d.item.id}`);
        tick(`${d.item.name} eliminato`);
      }

      if (creating) {
        if (draft.wrapInGroup) {
          const res = await api.post(`/process-groups/${ctx.parentGroupId}/process-groups`, {
            revision: api.revision(),
            component: {
              name: draft.name.trim() || 'StraNiFi',
              position: origin,
              ...(H?.settingsTouched?.length ? groupSettingsBody(H.settings ?? {}, H.settingsTouched) : {}),
            },
          });
          created.push(`/process-groups/${res.id}`);
          target = { groupId: res.id, name: draft.name, nifiVersion: ctx.nifiVersion };
          focus = { groupId: ctx.parentGroupId, componentId: res.id };
          tick(draft.name);
        }
        scopeGroup.set('', target.groupId);
      }
      const home = target.groupId;

      if (homeUpdate) {
        const cur = await api.get(`/process-groups/${home}`);
        await api.put(`/process-groups/${home}`, {
          revision: { ...cur.revision, clientId: api.clientId },
          component: { id: home, ...homeUpdate.body },
        });
        if (homeUpdate.body.name) target = { ...target, name: homeUpdate.name };
        tick(`process group "${homeUpdate.name}"`);
      }

      // Parametri prima di tutto: i processor che li usano devono trovarli.
      if (paramPlan.mode === 'create') {
        const res = await api.post('/parameter-contexts', {
          revision: api.revision(),
          component: { name: paramPlan.name, parameters: P.params.map((p) => paramEntity(p)) },
        });
        created.push(`/parameter-contexts/${res.id}`);
        next.params = res.id;
        await bindParameterContext(api, home, res.id);
        tick(`parametri "${paramPlan.name}"`);
      } else if (paramPlan.mode === 'update') {
        if (paramPlan.changes.length) await updateParameterContext(api, paramPlan.ctx.id, paramPlan.changes);
        if (paramPlan.bindGroup) await bindParameterContext(api, home, paramPlan.ctx.id);
        tick(`parametri "${paramPlan.ctx.name}"`);
      }

      if (varChanges.length) {
        await updateVariables(api, home, varChanges);
        tick('variabili');
      }

      // Servizi: si disattivano quelli da modificare, si creano i nuovi (prima quelli da cui dipendono gli altri), si aggiornano.
      for (const d of svcDecisions) if (d.needsDisable) await setServiceState(api, d.existing!.id, 'DISABLED');
      for (const sv of servicesInDependencyOrder(draft.services)) {
        const d = svcDecisions.find((x) => x.s === sv);
        if (!d || d.existing) continue;
        const component: Record<string, unknown> = { name: sv.name, type: sv.ref.type, properties: resolve(sv.properties) };
        if (sv.ref.bundle) component.bundle = sv.ref.bundle;
        const res = await api.post(`/process-groups/${home}/controller-services`, { revision: api.revision(), component });
        created.push(`/controller-services/${res.id}`);
        svcNow[sv.uid] = res.id;
        next[`svc:${sv.uid}`] = res.id;
        tick(`servizio ${sv.name}`);
      }
      for (const d of svcDecisions) {
        if (!d.existing) continue;
        if (d.body) {
          const path = `/controller-services/${d.existing.id}`;
          const body = { ...d.body };
          if (body.properties) body.properties = resolve(body.properties as Record<string, string | null>);
          await api.put(path, { revision: { ...(await fresh(path)), clientId: api.clientId }, component: body });
          tick(`servizio ${d.s.name} aggiornato`);
        } else if (d.enable) tick(`servizio ${d.s.name}`);
      }

      for (const d of decisions) {
        if (d.existing) continue;
        const c = d.c;
        const groupId = scopeGroup.get(c.scope);
        if (!groupId) throw new Error(`Process group non ancora creato per ${c.name}`);
        const component: Record<string, unknown> = { position: at(c.scope, c.position) };
        if (c.kind !== 'funnel') component.name = c.name;
        if (c.kind === 'processor') {
          component.type = c.ref!.type;
          if (c.ref!.bundle) component.bundle = c.ref!.bundle;
          const config: Record<string, unknown> = {
            properties: resolve(c.properties),
            autoTerminatedRelationships: c.autoTerminate ?? [],
          };
          if (c.scheduling) {
            config.schedulingStrategy = c.scheduling.strategy;
            config.schedulingPeriod = c.scheduling.period;
            config.concurrentlySchedulableTaskCount = c.scheduling.concurrentTasks;
          }
          component.config = config;
        }
        if (c.kind === 'group' && c.groupSettings) Object.assign(component, groupSettingsBody(c.groupSettings, Object.keys(c.groupSettings) as GroupSettingKey[]));
        const res = await api.post(`/process-groups/${groupId}/${COLLECTION[c.kind]}`, { revision: api.revision(), component });
        created.push(`/${COLLECTION[c.kind]}/${res.id}`);
        next[c.key] = res.id;
        if (c.kind === 'group') scopeGroup.set(c.key, res.id);
        if (!focus && c.scope === '' && c.kind !== 'funnel') focus = { groupId: target.groupId, componentId: res.id };
        tick(nameOf(c));
      }

      for (const b of moves) {
        const to = scopeGroup.get(b.scope);
        if (!to) throw new Error('Process group di arrivo non trovato per lo spostamento.');
        const rev = async (path: string) => ({ ...(await fresh(path)), clientId: api.clientId });
        const of = async (kind: ComponentKind) =>
          Object.fromEntries(
            await Promise.all(
              b.comps.filter((d) => d.c.kind === kind).map(async (d) => [d.existing!.item.id, await rev(`/${COLLECTION[kind]}/${d.existing!.item.id}`)]),
            ),
          );
        const sn = await api.post('/snippets', {
          snippet: {
            parentGroupId: b.from,
            processors: await of('processor'),
            funnels: await of('funnel'),
            processGroups: await of('group'),
            connections: Object.fromEntries(await Promise.all(b.conns.map(async (id) => [id, await rev(`/connections/${id}`)]))),
          },
        });
        await api.put(`/snippets/${sn.snippet.id}`, { snippet: { id: sn.snippet.id, parentGroupId: to } });
        tick(`${b.comps.length} componenti spostati`);
      }
      for (const d of deletionsOk.filter((x) => x.item.kind === 'group')) {
        await api.deleteComponent(`/process-groups/${d.item.id}`);
        tick(`${d.item.name} eliminato`);
      }

      for (const u of updates) {
        const path = `/${COLLECTION[u.d.c.kind]}/${u.d.existing!.item.id}`;
        const body = { ...u.body };
        const config = body.config as Record<string, unknown> | undefined;
        if (config?.properties) body.config = { ...config, properties: resolve(config.properties as Record<string, string | null>) };
        await api.put(path, { revision: { ...(await fresh(path)), clientId: api.clientId }, component: body });
        tick(`${nameOf(u.d.c)} aggiornato`);
      }

      for (const cd of connDecisions) {
        if (cd.existing) continue;
        const from = compByKey.get(cd.p.from)!;
        const to = compByKey.get(cd.p.to)!;
        const end = (c: PlanComponent) => ({ id: next[c.key], groupId: scopeGroup.get(c.scope)!, type: CONNECTABLE[c.kind] });
        const component: Record<string, unknown> = {
          source: end(from),
          destination: end(to),
          bends: cd.p.bends.map((b) => at(cd.p.scope, b)),
          ...queueFields(queueFor(draft, connKey(cd.p))),
        };
        if (from.kind === 'processor') component.selectedRelationships = cd.p.rels;
        const res = await api.post(`/process-groups/${scopeGroup.get(cd.p.scope)}/connections`, { revision: api.revision(), component });
        created.push(`/connections/${res.id}`);
        next[connKey(cd.p)] = res.id;
        tick(`${from.name} → ${to.name}`);
      }
      for (const u of connUpdates) {
        const path = `/connections/${u.cd.existing!.item.id}`;
        await api.put(path, { revision: { ...(await fresh(path)), clientId: api.clientId }, component: u.body });
        tick('connessione aggiornata');
      }

      // Attivazione dei servizi (solo se NiFi li considera validi) e servizi tolti dalla bozza.
      for (const d of svcDecisions) {
        if (!d.enable) continue;
        const problem = await enableService(api, svcNow[d.s.uid]);
        if (problem) warnings.push(`Servizio "${d.s.name}" non attivato: ${problem}`);
      }
      for (const x of svcDelete) {
        const cur = parseService(await api.get(`/controller-services/${x.id}`));
        if (cur.referencing.length) {
          warnings.push(`Servizio "${x.name}" non eliminato: lo usano ancora ${cur.referencing.map((r) => r.name).join(', ')}.`);
          continue;
        }
        if (cur.state !== 'DISABLED') await setServiceState(api, x.id, 'DISABLED');
        await api.deleteComponent(`/controller-services/${x.id}`);
        tick(`servizio ${x.name} eliminato`);
      }
      return { bindings: next, target, focus, warnings };
    } catch (err) {
      const message = (err as Error).message;
      if (creating) {
        await rollback(api, created);
        return { bindings: {}, target, error: `Creazione annullata, niente è rimasto sul canvas.\n${message}`, warnings };
      }
      return {
        bindings: next,
        target,
        error: `Sincronizzazione interrotta: quello che è stato fatto resta, riapplica dopo aver sistemato il problema.\n${message}`,
        warnings,
      };
    }
  };

  return { ops, blockers: [...new Set(blockers)], notes, execute };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Variable registry (NiFi 1.x): l'aggiornamento è asincrono, ferma e riavvia chi usa le variabili. */
export async function updateVariables(api: NiFiApi, groupId: string, vars: { name: string; value: string | null }[]) {
  const base = `/process-groups/${groupId}/variable-registry`;
  const cur = await api.get(base);
  let req = (
    await api.post(`${base}/update-requests`, {
      processGroupRevision: { ...cur.processGroupRevision, clientId: api.clientId },
      variableRegistry: { processGroupId: groupId, variables: vars.map((v) => ({ variable: { name: v.name, value: v.value } })) },
    })
  ).request;
  for (let i = 0; i < 100 && !req.complete; i++) {
    await sleep(300);
    req = (await api.get(`${base}/update-requests/${req.requestId}`)).request;
  }
  await api.delete(`${base}/update-requests/${req.requestId}`).catch(() => undefined);
  if (!req.complete) throw new Error('NiFi non ha finito di aggiornare le variabili.');
  if (req.failureReason) throw new Error(`Variabili: ${req.failureReason}`);
}

/** Porta un servizio nello stato voluto e aspetta che ci arrivi. */
export async function setServiceState(api: NiFiApi, id: string, state: 'ENABLED' | 'DISABLED') {
  const cur = await api.get(`/controller-services/${id}`);
  if (cur.component?.state === state) return;
  await api.put(`/controller-services/${id}/run-status`, { revision: { ...cur.revision, clientId: api.clientId }, state });
  for (let i = 0; i < 50; i++) {
    const now = await api.get(`/controller-services/${id}`);
    if (now.component?.state === state) return;
    await sleep(300);
  }
  throw new Error(`Il servizio ${cur.component?.name ?? id} non è passato a ${state}.`);
}

/** Attiva un servizio se è valido; altrimenti ritorna il motivo (NiFi lo lascerebbe bloccato in "enabling"). */
export async function enableService(api: NiFiApi, id: string): Promise<string | undefined> {
  let cur = await api.get(`/controller-services/${id}`);
  for (let i = 0; i < 20 && cur.component?.validationStatus === 'VALIDATING'; i++) {
    await sleep(300);
    cur = await api.get(`/controller-services/${id}`);
  }
  if (cur.component?.state === 'ENABLED' || cur.component?.state === 'ENABLING') return undefined;
  if (cur.component?.validationStatus === 'INVALID') return (cur.component.validationErrors ?? ['non valido'])[0];
  await api.put(`/controller-services/${id}/run-status`, { revision: { ...cur.revision, clientId: api.clientId }, state: 'ENABLED' });
  // Di solito bastano pochi istanti; se resta in "enabling" lo segnalo.
  for (let i = 0; i < 15; i++) {
    await sleep(200);
    cur = await api.get(`/controller-services/${id}`);
    if (cur.component?.state === 'ENABLED') return undefined;
  }
  return `NiFi lo sta ancora attivando${cur.component?.validationErrors?.length ? ': ' + cur.component.validationErrors[0] : ''}.`;
}

/** Modifica i parametri di un contesto (NiFi lo fa in modo asincrono, fermando e riavviando chi li usa). */
export async function updateParameterContext(api: NiFiApi, id: string, parameters: Record<string, unknown>[]) {
  const cur = await api.get(`/parameter-contexts/${id}`);
  const res = await api.post(`/parameter-contexts/${id}/update-requests`, {
    revision: { ...cur.revision, clientId: api.clientId },
    id,
    component: { id, parameters },
  });
  let req = res.request;
  for (let i = 0; i < 200 && !req.complete; i++) {
    await sleep(300);
    req = (await api.get(`/parameter-contexts/${id}/update-requests/${req.requestId}`)).request;
  }
  await api.delete(`/parameter-contexts/${id}/update-requests/${req.requestId}`).catch(() => {});
  if (req.failureReason) throw new Error(`Aggiornamento dei parametri fallito: ${req.failureReason}`);
  if (!req.complete) throw new Error('Aggiornamento dei parametri: NiFi non ha finito in tempo.');
}

async function bindParameterContext(api: NiFiApi, groupId: string, contextId: string) {
  const cur = await api.get(`/process-groups/${groupId}`);
  if (cur.component?.parameterContext?.id === contextId) return;
  await api.put(`/process-groups/${groupId}`, {
    revision: { ...cur.revision, clientId: api.clientId },
    component: { id: groupId, parameterContext: { id: contextId } },
  });
}

async function rollback(api: NiFiApi, created: string[]) {
  // Connessioni, poi componenti e servizi (a ritroso), per ultimi i parameter context (non si cancellano finché un gruppo li usa).
  const ctxs = created.filter((p) => p.startsWith('/parameter-contexts/'));
  const rest = created.filter((p) => !p.startsWith('/parameter-contexts/'));
  const ordered = [...rest.filter((p) => p.startsWith('/connections/')).reverse(), ...rest.filter((p) => !p.startsWith('/connections/')).reverse(), ...ctxs];
  for (const path of ordered) {
    try {
      await api.deleteComponent(path);
    } catch {
      /* già sparito insieme al suo process group */
    }
  }
}

function sameSetting(k: GroupSettingKey, a: unknown, b: unknown): boolean {
  if (k === 'parameterContext') return ((a as { id?: string } | null | undefined)?.id ?? null) === ((b as { id?: string } | null | undefined)?.id ?? null);
  return (a ?? '') === (b ?? '');
}

/** Campi del ProcessGroupDTO per le impostazioni scelte (il parameter context come riferimento, null per toglierlo). */
export function groupSettingsBody(s: GroupSettings, keys: GroupSettingKey[]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of keys) {
    if (!(k in s)) continue;
    if (k === 'parameterContext') body.parameterContext = { id: s.parameterContext?.id ?? null };
    else body[k] = s[k];
  }
  return body;
}
