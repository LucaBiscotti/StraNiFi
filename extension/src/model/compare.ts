// "Confronta": differenze tra due process group (anche di due istanze NiFi diverse, salvati prima, o un JSON
// esportato con "Download flow definition") e tra due parameter context. Entrambi i lati diventano un `FlowTree`
// (componenti per percorso e nome, con i campi da confrontare), poi `compareFlows` dice cosa è aggiunto, tolto o
// cambiato. I componenti si riconoscono per nome e posizione nei gruppi, non per id: tra DEV e PROD gli id cambiano.
// Logica pura, tranne `copyParams` che scrive su NiFi tramite il client ricevuto.

import type { NiFiApi } from '../nifi/api.ts';
import { MASK, type SnapParam, type SnapService, type Snapshot } from '../nifi/snapshot.ts';
import { updateParameterContext } from './sync.ts';

export const COMPARE_FORMAT = 'stranifi-compare/1';

export type ItemKind = 'processor' | 'group' | 'input-port' | 'output-port' | 'connection' | 'service';

export interface FlowItem {
  /** Chiave di confronto: tipo, percorso dei gruppi e nome (con #2, #3 per i doppioni). */
  key: string;
  kind: ItemKind;
  /** Percorso dei gruppi dal gruppo confrontato ("" = il gruppo stesso). */
  path: string;
  name: string;
  type?: string;
  /** Campi confrontati: nome leggibile → valore. Le property sono `prop:<nome>`. */
  fields: Record<string, string>;
  /** Property sensibili (non confrontabili: il valore non si vede). */
  sensitive?: string[];
  /** Nome visualizzato delle property, se diverso dal nome. */
  labels?: Record<string, string>;
}

export interface FlowTree {
  format: typeof COMPARE_FORMAT;
  name: string;
  /** Da dove viene (istanza e gruppo, file…), per l'intestazione. */
  source: string;
  items: FlowItem[];
  /** Parametri del contesto del gruppo, se noti. */
  params?: { context: string; params: SnapParam[] };
}

const short = (type: string | undefined) => (type ?? '').split('.').pop() ?? '';
const norm = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));

/** Assegna le chiavi: tipo|percorso|nome, con un numero per i nomi ripetuti nello stesso posto. */
function keyed(items: Omit<FlowItem, 'key'>[]): FlowItem[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    const base = `${it.kind}|${it.path}|${it.name}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...it, key: n > 1 ? `${base}#${n}` : base };
  });
}

function procFields(o: { type: string; props: Record<string, unknown>; strategy?: string; period?: string; tasks?: number; terminated?: string[] }): Record<string, string> {
  const f: Record<string, string> = { Tipo: short(o.type) };
  if (o.strategy || o.period) f['Pianificazione'] = `${o.strategy ?? ''} ${o.period ?? ''}`.trim();
  if (o.tasks !== undefined) f['Task concorrenti'] = String(o.tasks);
  f['Relationship terminate'] = [...(o.terminated ?? [])].sort().join(', ');
  for (const [k, v] of Object.entries(o.props)) f[`prop:${k}`] = norm(v);
  return f;
}

function connName(src: string | undefined, dst: string | undefined) {
  return `${src || '?'} → ${dst || '?'}`;
}

/** Un process group letto da NiFi (fotografia ricorsiva) e i servizi definiti dentro. */
export function treeFromSnapshot(snap: Snapshot, services: SnapService[], source: string, params?: FlowTree['params']): FlowTree {
  const items: Omit<FlowItem, 'key'>[] = [];
  const pathOf = new Map<string, string>();
  const walk = (s: Snapshot, path: string) => {
    pathOf.set(s.groupId, path);
    const names = new Map(s.components.map((c) => [c.id, c.kind === 'funnel' ? 'Funnel' : c.name]));
    for (const c of s.components) {
      if (c.kind === 'funnel') continue;
      if (c.kind === 'processor')
        items.push({
          kind: 'processor',
          path,
          name: c.name,
          type: short(c.type),
          fields: procFields({
            type: c.type,
            props: c.properties,
            strategy: c.scheduling.strategy,
            period: c.scheduling.period,
            tasks: c.scheduling.concurrentTasks,
            terminated: c.relationships.filter((r) => r.autoTerminate).map((r) => r.name),
          }),
          sensitive: c.sensitive,
          labels: c.displayNames,
        });
      else items.push({ kind: c.kind, path, name: c.name, fields: {} });
    }
    for (const c of s.connections) {
      const src = c.source.name ?? names.get(c.source.id);
      const dst = c.destination.name ?? names.get(c.destination.id);
      items.push({
        kind: 'connection',
        path,
        name: connName(c.source.type === 'FUNNEL' ? 'Funnel' : src, c.destination.type === 'FUNNEL' ? 'Funnel' : dst),
        fields: {
          Relationship: [...c.rels].sort().join(', '),
          'Back pressure': `${c.settings.objectThreshold} / ${c.settings.sizeThreshold}`,
          Scadenza: c.settings.expiration,
          'Load balancing': c.settings.loadBalance,
          Priorità: c.settings.prioritizers.map(short).join(', '),
        },
      });
    }
    for (const [id, child] of Object.entries(s.children)) {
      const name = child.name || s.components.find((c) => c.id === id)?.name || id;
      walk(child, path ? `${path} / ${name}` : name);
    }
  };
  walk(snap, '');
  for (const svc of services)
    items.push({
      kind: 'service',
      path: pathOf.get(svc.groupId) ?? '',
      name: svc.name,
      type: short(svc.type),
      fields: { Tipo: short(svc.type), ...Object.fromEntries(Object.entries(svc.properties).map(([k, v]) => [`prop:${k}`, norm(v)])) },
      sensitive: svc.sensitive,
      labels: svc.displayNames,
    });
  return { format: COMPARE_FORMAT, name: snap.name, source, items: keyed(items), params };
}

/** Descrittori di un componente esportato: sensibili e nomi visualizzati. */
function exportDescriptors(d: any): { sensitive?: string[]; labels?: Record<string, string> } {
  if (!d || typeof d !== 'object') return {};
  const list = Object.values(d) as any[];
  return {
    sensitive: list.filter((x) => x?.sensitive).map((x) => x.name),
    labels: Object.fromEntries(list.filter((x) => x?.name && x.displayName && x.displayName !== x.name).map((x) => [x.name, x.displayName])),
  };
}

/**
 * JSON di NiFi ("Download flow definition", snapshot del registry: `flowContents`) o un confronto salvato da
 * StraNiFi. Errore leggibile se non è nessuno dei due.
 */
export function treeFromJson(text: string, source = 'JSON'): FlowTree {
  let json: any;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`Il testo non è un JSON valido: ${(e as Error).message}`);
  }
  if (json?.format === COMPARE_FORMAT && Array.isArray(json.items)) return json as FlowTree;
  const root = json?.flowContents ?? json?.versionedFlowSnapshot?.flowContents ?? (Array.isArray(json?.processors) ? json : undefined);
  if (!root) throw new Error('Non riconosco il JSON: serve un "Download flow definition" di NiFi (con flowContents) o un confronto salvato da StraNiFi.');
  const items: Omit<FlowItem, 'key'>[] = [];
  const walk = (g: any, path: string) => {
    const names = new Map<string, string>();
    for (const p of g.processors ?? []) names.set(p.identifier, p.name);
    for (const p of [...(g.inputPorts ?? []), ...(g.outputPorts ?? [])]) names.set(p.identifier, p.name);
    for (const p of g.processors ?? [])
      items.push({
        kind: 'processor',
        path,
        name: p.name ?? '',
        type: short(p.type),
        fields: procFields({
          type: p.type,
          props: p.properties ?? {},
          strategy: p.schedulingStrategy,
          period: p.schedulingPeriod,
          tasks: p.concurrentlySchedulableTaskCount,
          terminated: p.autoTerminatedRelationships ?? [],
        }),
        ...exportDescriptors(p.propertyDescriptors),
      });
    for (const p of g.inputPorts ?? []) items.push({ kind: 'input-port', path, name: p.name ?? '', fields: {} });
    for (const p of g.outputPorts ?? []) items.push({ kind: 'output-port', path, name: p.name ?? '', fields: {} });
    for (const c of g.connections ?? []) {
      const end = (e: any) => (e?.type === 'FUNNEL' ? 'Funnel' : (e?.name ?? names.get(e?.id)));
      items.push({
        kind: 'connection',
        path,
        name: connName(end(c.source), end(c.destination)),
        fields: {
          Relationship: [...(c.selectedRelationships ?? [])].sort().join(', '),
          'Back pressure': `${c.backPressureObjectThreshold ?? 10000} / ${c.backPressureDataSizeThreshold ?? '1 GB'}`,
          Scadenza: c.flowFileExpiration ?? '0 sec',
          'Load balancing': c.loadBalanceStrategy ?? 'DO_NOT_LOAD_BALANCE',
          Priorità: (c.prioritizers ?? []).map(short).join(', '),
        },
      });
    }
    for (const s of g.controllerServices ?? [])
      items.push({
        kind: 'service',
        path,
        name: s.name ?? '',
        type: short(s.type),
        fields: { Tipo: short(s.type), ...Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [`prop:${k}`, norm(v)])) },
        ...exportDescriptors(s.propertyDescriptors),
      });
    for (const child of g.processGroups ?? []) {
      items.push({ kind: 'group', path, name: child.name ?? '', fields: {} });
      walk(child, path ? `${path} / ${child.name}` : child.name);
    }
  };
  walk(root, '');
  // Il contesto del gruppo esportato, se c'è.
  let params: FlowTree['params'];
  const ctxName = root.parameterContextName;
  const ctx = ctxName && json.parameterContexts?.[ctxName];
  if (ctx) params = { context: ctxName, params: (ctx.parameters ?? []).map((p: any) => ({ name: p.name, value: p.value ?? null, sensitive: !!p.sensitive, description: p.description })) };
  return { format: COMPARE_FORMAT, name: root.name ?? 'Flusso', source, items: keyed(items), params };
}

// ---------------------------------------------------------------------------------------------- differenze

export interface FieldDiff {
  field: string;
  /** Nome da mostrare (per le property il nome visualizzato). */
  label: string;
  a: string;
  b: string;
}

export interface ChangedItem {
  a: FlowItem;
  b: FlowItem;
  diffs: FieldDiff[];
}

export interface FlowDiff {
  /** Solo nel secondo (B). */
  added: FlowItem[];
  /** Solo nel primo (A). */
  removed: FlowItem[];
  changed: ChangedItem[];
  same: number;
  /** Property sensibili non confrontate. */
  sensitiveSkipped: number;
}

export interface CompareOptions {
  /** Ignora le differenze di pianificazione e di code (es. DEV con meno risorse di PROD). */
  ignoreScheduling?: boolean;
  ignoreQueues?: boolean;
}

const QUEUE_FIELDS = new Set(['Back pressure', 'Scadenza', 'Load balancing', 'Priorità']);
const SCHED_FIELDS = new Set(['Pianificazione', 'Task concorrenti']);

export function compareFlows(a: FlowTree, b: FlowTree, opts: CompareOptions = {}): FlowDiff {
  const bByKey = new Map(b.items.map((i) => [i.key, i]));
  const aKeys = new Set(a.items.map((i) => i.key));
  const out: FlowDiff = { added: [], removed: [], changed: [], same: 0, sensitiveSkipped: 0 };
  for (const x of a.items) {
    const y = bByKey.get(x.key);
    if (!y) {
      out.removed.push(x);
      continue;
    }
    const secret = new Set([...(x.sensitive ?? []), ...(y.sensitive ?? [])]);
    const diffs: FieldDiff[] = [];
    for (const field of new Set([...Object.keys(x.fields), ...Object.keys(y.fields)])) {
      if (opts.ignoreScheduling && SCHED_FIELDS.has(field)) continue;
      if (opts.ignoreQueues && QUEUE_FIELDS.has(field)) continue;
      const va = x.fields[field] ?? '';
      const vb = y.fields[field] ?? '';
      if (va === vb) continue;
      const prop = field.startsWith('prop:') ? field.slice(5) : undefined;
      if (prop && (secret.has(prop) || va === MASK || vb === MASK)) {
        out.sensitiveSkipped++;
        continue;
      }
      diffs.push({ field, label: prop ? `${x.labels?.[prop] ?? y.labels?.[prop] ?? prop}` : field, a: va, b: vb });
    }
    if (diffs.length) out.changed.push({ a: x, b: y, diffs });
    else out.same++;
  }
  for (const y of b.items) if (!aKeys.has(y.key)) out.added.push(y);
  return out;
}

/** Dove sta un elemento, per l'elenco ("Flusso / Sotto" o "nel gruppo"). */
export const placeOf = (i: FlowItem) => i.path || 'gruppo principale';

export const KIND_LABELS: Record<ItemKind, string> = {
  processor: 'Processor',
  group: 'Process group',
  'input-port': 'Porta di ingresso',
  'output-port': 'Porta di uscita',
  connection: 'Connessione',
  service: 'Controller service',
};

// ---------------------------------------------------------------------------------------------- parametri

export type ParamStatus = 'only-a' | 'only-b' | 'different' | 'same' | 'sensitive';

export interface ParamDiff {
  name: string;
  status: ParamStatus;
  a?: SnapParam;
  b?: SnapParam;
}

/** Parametri di due contesti: mancanti da una parte, diversi, uguali; i sensibili non si confrontano. */
export function compareParams(a: SnapParam[], b: SnapParam[]): ParamDiff[] {
  const bm = new Map(b.map((p) => [p.name, p]));
  const am = new Map(a.map((p) => [p.name, p]));
  const out: ParamDiff[] = [];
  for (const pa of a) {
    const pb = bm.get(pa.name);
    if (!pb) out.push({ name: pa.name, status: 'only-a', a: pa });
    else if (pa.sensitive || pb.sensitive) out.push({ name: pa.name, status: 'sensitive', a: pa, b: pb });
    else out.push({ name: pa.name, status: (pa.value ?? '') === (pb.value ?? '') && (pa.description ?? '') === (pb.description ?? '') ? 'same' : 'different', a: pa, b: pb });
  }
  for (const pb of b) if (!am.has(pb.name)) out.push({ name: pb.name, status: 'only-b', b: pb });
  const rank: Record<ParamStatus, number> = { 'only-a': 0, 'only-b': 1, different: 2, sensitive: 3, same: 4 };
  return out.sort((x, y) => rank[x.status] - rank[y.status] || x.name.localeCompare(y.name));
}

/**
 * Parametri da scrivere nel contesto di destinazione copiando dall'altro lato. I sensibili non si copiano (il valore
 * non si vede: va inserito a mano); un parametro che di là è sensibile resta sensibile (NiFi non permette di cambiarlo).
 */
export function paramsToCopy(diffs: ParamDiff[], names: string[], from: 'a' | 'b'): { params: SnapParam[]; skipped: string[] } {
  const params: SnapParam[] = [];
  const skipped: string[] = [];
  for (const d of diffs) {
    if (!names.includes(d.name)) continue;
    const src = from === 'a' ? d.a : d.b;
    const dst = from === 'a' ? d.b : d.a;
    if (!src) continue;
    if (src.sensitive || dst?.sensitive) {
      skipped.push(d.name);
      continue;
    }
    params.push({ name: src.name, value: src.value, sensitive: false, description: src.description ?? dst?.description });
  }
  return { params, skipped };
}

/** Scrive i parametri nel contesto (richiesta asincrona di NiFi, come "Applica modifiche"). */
export async function copyParams(api: NiFiApi, contextId: string, params: SnapParam[]): Promise<void> {
  if (!params.length) return;
  await updateParameterContext(
    api,
    contextId,
    params.map((p) => ({ parameter: { name: p.name, value: p.value, sensitive: p.sensitive, description: p.description ?? '' } })),
  );
}
