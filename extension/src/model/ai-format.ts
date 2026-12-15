// nifAI: formato compatto della bozza per un assistente AI (ChatGPT, Claude, un modello locale…).
// Si copia, si incolla nella chat con una richiesta, si incolla qui la risposta: diventa di nuovo una bozza,
// e le modifiche passano dalla solita anteprima di "Applica modifiche".
//
// Il formato ("stranifi-ai/1") è JSON leggibile: niente UUID, posizioni, stili, bundle né property al default.
// Gli id sono brevi e stabili (p1, p2, …): la corrispondenza id → uid resta nella bozza (draft.ai), legata a un
// token. Un id che non conosciamo (o di un'altra bozza) diventa un componente nuovo e non tocca mai quelli esistenti.

import { getLang, tr } from '../i18n/i18n.ts';
import type { CatalogLike, PropDesc } from '../nifi/catalog.ts';
import { MASK } from '../nifi/snapshot.ts';
import { selectionRows } from './ai-select.ts';
import { shortType, type Bundle, type TypeRef } from '../nifi/types.ts';
import {
  DYNAMIC_REL_FROM_PROPERTY,
  dropDanglingLinks,
  newId,
  relsOf,
  serviceRef,
  serviceRefUid,
  walkDraft,
  type Branch,
  type EndOfChain,
  type FlowNode,
  type FunnelNode,
  type GroupExit,
  type GroupNode,
  type Grouping,
  type HandlerSpec,
  type Lane,
  type ParamDef,
  type ProcessorNode,
  type QueueSettings,
  type RelAction,
  type RelRule,
  type Scheduling,
  type ServiceNode,
  type Sink,
  type SinkStage,
  type StructureDraft,
  type Uid,
  type VarDef,
} from './structure.ts';

export const AI_FORMAT = 'stranifi-ai/1';
/** Valore sensibile: non esce mai da StraNiFi. Al ritorno resta il valore vero. */
export const SENSITIVE = '<sensitive>';
const SENSITIVE_IN = new Set(['<sensitive>', '<sensibile>', MASK]);

/** Stato di nifAI salvato nella bozza (draft.ai). */
export type AiState = NonNullable<StructureDraft['ai']>;

/** Quello che serve del catalogo: i tipi per nome breve (Catalog lo fa già). */
export interface AiCatalog extends CatalogLike {
  processors?: { type: string; shortName: string; bundle?: Bundle }[];
  services?: { type: string; shortName: string; bundle?: Bundle }[];
}

export type AiScope = { kind: 'flow' } | { kind: 'group'; uid: Uid } | { kind: 'processors'; uids: Uid[] };

export interface ExportOptions {
  scope?: AiScope;
  /** Nasconde host, indirizzi IP, email e valori dei parametri e delle variabili (segnaposto reversibili). */
  anonymize?: boolean;
}

export interface ExportResult {
  doc: any;
  text: string;
  /** Da salvare nella bozza (draft.ai) per riconoscere gli id al ritorno. */
  ai: AiState;
}

export interface ImportResult {
  draft?: StructureDraft;
  errors: string[];
  warnings: string[];
  /** Riassunto delle modifiche, una riga per cosa. */
  changes: string[];
}

// ---------------------------------------------------------------- utilità

/** Distanza di modifica (per i suggerimenti "Record Writr → Record Writer?"). */
export function editDistance(a: string, b: string): number {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/** Il candidato più vicino, se abbastanza vicino da essere un errore di battitura. */
export function closest(word: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  const w = word.toLowerCase().replace(/[\s_\-.]/g, '');
  for (const c of candidates) {
    const cc = c.toLowerCase().replace(/[\s_\-.]/g, '');
    const d = cc === w ? 0 : cc.includes(w) || w.includes(cc) ? Math.abs(cc.length - w.length) / 2 + 0.5 : editDistance(w, cc);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  const limit = Math.max(2, Math.floor(word.length / 3));
  return best !== undefined && bestD <= limit ? best : undefined;
}

const didYouMean = (s: string | undefined) => (s ? ' ' + tr('Intendevi "{0}"?').replace('{0}', s) : '');
const fmt = (s: string, ...args: (string | number)[]) => tr(s).replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''));

/** JSON di un valore, con le chiavi in ordine: per confrontare due JSON senza badare a spazi e ordine. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical((v as any)[k]))
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function asJson(v: string): unknown {
  const t = v.trim();
  if (!/^[[{]/.test(t)) return undefined;
  try {
    const parsed = JSON.parse(t);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- lettura tollerante

/**
 * Legge il JSON incollato dalla chat: blocchi ```json, testo prima e dopo, commenti // e /* *\/, virgole finali,
 * virgolette "tipografiche" fuori dalle stringhe.
 */
export function parseLoose(text: string): unknown {
  const src = text.replace(/^\s+/, '');
  // Prima i blocchi ``` che sembrano JSON, poi il testo intero dalla prima graffa all'ultima.
  const candidates = [...src.matchAll(/```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/g)]
    .map((m) => m[1])
    .filter((f) => /^\s*[[{]/.test(f));
  const start = src.search(/[[{]/);
  const end = Math.max(src.lastIndexOf('}'), src.lastIndexOf(']'));
  if (start >= 0 && end > start) candidates.push(src.slice(start, end + 1));
  let error: unknown = new SyntaxError(tr('Nessun JSON nel testo.'));
  for (const c of candidates) {
    try {
      return JSON.parse(cleanJson(c));
    } catch (e) {
      error = e;
    }
  }
  throw error;
}

/** Toglie commenti e virgole finali, fuori dalle stringhe. */
function cleanJson(s: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') out += s[++i] ?? '';
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"' || c === '“' || c === '”') {
      inStr = true;
      out += '"';
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      i = s.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
      continue;
    }
    if (c === '#' && /^\s*$/.test(out.slice(out.lastIndexOf('\n') + 1))) {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

// ---------------------------------------------------------------- id brevi

const PREFIX = { processor: 'p', funnel: 'f', group: 'g', lane: 'e', exit: 'x', sink: 'h', service: 's' } as const;

/** Tutte le cose della bozza che hanno un id breve, con il prefisso che spetta a ognuna. */
function entities(draft: StructureDraft): [Uid, string][] {
  const out: [Uid, string][] = [];
  walkDraft(draft, (n) => {
    out.push([n.uid, PREFIX[n.kind]]);
    if (n.kind === 'group') {
      for (const l of n.lanes) out.push([l.uid, PREFIX.lane]);
      for (const x of n.outs ?? []) out.push([x.uid, PREFIX.exit]);
    }
  });
  for (const l of draft.lanes) out.push([l.uid, PREFIX.lane]);
  for (const x of draft.ports?.outs ?? []) out.push([x.uid, PREFIX.exit]);
  for (const s of draft.sinks) out.push([s.id, PREFIX.sink]);
  for (const s of draft.services) out.push([s.uid, PREFIX.service]);
  return out;
}

/** Assegna gli id brevi mancanti (quelli già dati restano: una conversazione può durare più giri). */
export function assignIds(draft: StructureDraft): AiState {
  const prev = draft.ai ?? { token: newId(), ids: {} };
  const ids: Record<string, Uid> = {};
  const byUid = new Map<Uid, string>();
  const alive = new Set(entities(draft).map(([u]) => u));
  for (const [id, uid] of Object.entries(prev.ids)) {
    if (EXTERNAL.test(id)) {
      ids[id] = uid;
      continue;
    }
    if (!alive.has(uid) || byUid.has(uid)) continue;
    ids[id] = uid;
    byUid.set(uid, id);
  }
  const next: Record<string, number> = {};
  for (const id of Object.keys(prev.ids)) {
    const m = id.match(/^([a-z])(\d+)$/);
    if (m) next[m[1]] = Math.max(next[m[1]] ?? 0, Number(m[2]));
  }
  for (const [uid, p] of entities(draft)) {
    if (byUid.has(uid)) continue;
    next[p] = (next[p] ?? 0) + 1;
    const id = `${p}${next[p]}`;
    ids[id] = uid;
    byUid.set(uid, id);
  }
  return { token: prev.token, ids, anon: prev.anon };
}

// ---------------------------------------------------------------- tipi

function typeName(ref: TypeRef, list: { type: string; shortName: string }[] | undefined): string {
  const short = shortType(ref.type);
  const same = list?.filter((p) => p.shortName === short && p.type !== ref.type);
  return same?.length ? ref.type : short;
}

function resolveType(
  raw: unknown,
  list: { type: string; shortName: string; bundle?: Bundle }[] | undefined,
  known: (type: string) => boolean,
): { ref?: TypeRef; suggestion?: string } {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  const t = raw.trim();
  if (known(t)) return { ref: { type: t } };
  if (!list) return t.includes('.') ? { ref: { type: t } } : {};
  const exact = list.find((p) => p.type === t) ?? list.find((p) => p.shortName === t) ?? list.find((p) => p.shortName.toLowerCase() === t.toLowerCase());
  if (exact) return { ref: { type: exact.type, bundle: exact.bundle } };
  const short = t.includes('.') ? shortType(t) : t;
  const byShort = list.find((p) => p.shortName.toLowerCase() === short.toLowerCase());
  if (byShort) return { ref: { type: byShort.type, bundle: byShort.bundle } };
  return { suggestion: closest(short, [...new Set(list.map((p) => p.shortName))]) };
}

// ---------------------------------------------------------------- esportazione

interface ExportCtx {
  catalog: AiCatalog;
  id: (uid: Uid | undefined) => string | undefined;
  /** Id breve (n1, n2, …) per un controller service che esiste su NiFi ma non è nella bozza. */
  extId?: (nifiId: string) => string;
  anon?: Anonymizer;
}

const NIFI_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Id brevi dei servizi fuori dalla bozza: indicano direttamente l'id NiFi (non un uid). */
const EXTERNAL = /^n\d+$/;

function encodeProps(props: Record<string, string>, descs: PropDesc[] | undefined, ctx: ExportCtx): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const shown = new Map<string, number>();
  for (const d of descs ?? []) shown.set(d.displayName, (shown.get(d.displayName) ?? 0) + 1);
  for (const [k, v] of Object.entries(props)) {
    const d = descs?.find((x) => x.name === k);
    if (d && d.defaultValue !== undefined && d.defaultValue === v) continue;
    const key = d && shown.get(d.displayName) === 1 ? d.displayName : k;
    if (d?.sensitive || v === MASK) {
      if (v) out[key] = SENSITIVE;
      continue;
    }
    const svc = serviceRefUid(v);
    if (svc !== undefined) {
      out[key] = `service:${ctx.id(svc) ?? svc}`;
      continue;
    }
    if (d?.typeProvidedByValue && ctx.extId && NIFI_ID.test(v)) {
      out[key] = `service:${ctx.extId(v)}`;
      continue;
    }
    const json = asJson(v);
    if (json !== undefined) {
      out[key] = ctx.anon ? ctx.anon.deep(json, d?.displayName ?? k) : json;
      continue;
    }
    out[key] = ctx.anon ? ctx.anon.value(v, d?.displayName ?? k) : v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Property di un processor fuori dalla bozza (es. letto da NiFi in Autostrade), nel formato compatto. */
export function compactProps(
  props: Record<string, string | null | undefined>,
  descs: PropDesc[] | undefined,
  anon?: Anonymizer,
): Record<string, unknown> | undefined {
  const clean = Object.fromEntries(Object.entries(props).filter((e): e is [string, string] => typeof e[1] === 'string'));
  return encodeProps(clean, descs, { catalog: { processor: () => undefined }, id: () => undefined, anon });
}

function encodeAction(a: RelAction, ctx: ExportCtx): string {
  switch (a.kind) {
    case 'self':
      return 'loop';
    case 'sink':
      return `handler:${ctx.id(a.sinkId) ?? a.sinkId}`;
    case 'link':
      return `goto:${ctx.id(a.uid) ?? a.uid}`;
    default:
      return a.kind;
  }
}

function encodeChain(chain: FlowNode[], ctx: ExportCtx): any[] {
  return chain.map((n) => encodeNode(n, ctx));
}

function encodeNode(n: FlowNode, ctx: ExportCtx): any {
  if (n.kind === 'funnel') {
    const o: any = { id: ctx.id(n.uid), kind: 'funnel', name: n.name };
    if (n.goto) o.goTo = ctx.id(n.goto);
    if (n.branches?.length) o.branches = n.branches.map((b) => ({ chain: encodeChain(b.chain, ctx) }));
    return o;
  }
  if (n.kind === 'group') {
    const o: any = { id: ctx.id(n.uid), kind: 'group', name: n.name, chain: encodeChain(n.chain, ctx) };
    if (n.lanes.length)
      o.entries = n.lanes.map((l) => ({ id: ctx.id(l.uid), ...(l.port !== undefined ? { port: l.port } : {}), chain: encodeChain(l.chain, ctx) }));
    if (n.outs?.length) o.exits = n.outs.map((x) => ({ id: ctx.id(x.uid), name: x.name, ...(x.goto ? { goTo: ctx.id(x.goto) } : {}) }));
    if (n.goto) o.goTo = ctx.id(n.goto);
    return o;
  }
  const def = ctx.catalog.processor(n.ref);
  const o: any = { id: ctx.id(n.uid), type: typeName(n.ref, ctx.catalog.processors), name: n.name };
  const props = encodeProps(n.properties, def?.propertyDescriptors, ctx);
  if (props) o.properties = props;
  o.next = n.mainRels;
  const ov = Object.entries(n.overrides);
  if (ov.length) o.relationships = Object.fromEntries(ov.map(([r, a]) => [r, encodeAction(a, ctx)]));
  if (n.extraRels.length && !DYNAMIC_REL_FROM_PROPERTY.has(n.ref.type)) o.dynamicRelationships = n.extraRels;
  if (n.branches.length)
    o.branches = n.branches.map((b) => ({ relationships: b.rels, ...(b.copy ? { copy: true } : {}), chain: encodeChain(b.chain, ctx) }));
  if (n.scheduling) o.schedule = { ...n.scheduling };
  return o;
}

function encodeStage(st: SinkStage, ctx: ExportCtx): any {
  const o: any = {};
  if (st.handler.kind === 'funnel') o.type = 'funnel';
  else {
    o.type = typeName(st.handler.ref, ctx.catalog.processors);
    const props = encodeProps(st.handler.properties, ctx.catalog.processor(st.handler.ref)?.propertyDescriptors, ctx);
    if (props) o.properties = props;
  }
  if (st.name) o.name = st.name;
  o.grouping = st.grouping;
  if (st.grouping === 'custom') {
    o.groups = (st.groups ?? []).map((g) => g.name);
    const name = (gid: string) => st.groups?.find((g) => g.id === gid)?.name ?? gid;
    if (st.assign && Object.keys(st.assign).length)
      o.assign = Object.fromEntries(Object.entries(st.assign).map(([uid, gid]) => [ctx.id(uid) ?? uid, name(gid)]));
  }
  if (st.forward) o.forward = st.forward;
  return o;
}

function encodeHandlers(draft: StructureDraft, ctx: ExportCtx) {
  return draft.sinks.map((s) => ({
    id: ctx.id(s.id),
    name: s.name,
    stages: s.stages.map((st) => encodeStage(st, ctx)),
    ...(s.goto && ctx.id(s.goto) ? { goTo: ctx.id(s.goto) } : {}),
  }));
}

function encodeServices(draft: StructureDraft, ctx: ExportCtx) {
  return draft.services.map((s) => {
    const o: any = { id: ctx.id(s.uid), name: s.name, type: typeName(s.ref, ctx.catalog.services) };
    const props = encodeProps(s.properties, ctx.catalog.service?.(s.ref)?.propertyDescriptors, ctx);
    if (props) o.properties = props;
    o.enabled = s.enable;
    if (s.inherited) o.inheritedFrom = s.inherited;
    return o;
  });
}

function encodeParams(draft: StructureDraft, ctx: ExportCtx) {
  const p = draft.parameters;
  if (!p.contextName && !p.params.length) return undefined;
  const values: Record<string, unknown> = {};
  for (const d of p.params) {
    const value = d.sensitive ? SENSITIVE : ctx.anon ? ctx.anon.secret(d.value) : d.value;
    values[d.name] = d.description ? { value, description: d.description } : value;
  }
  return { context: p.contextName, values };
}

function instructions(anon: boolean, scope: AiScope['kind']): string[] {
  const it = [
    "Flusso Apache NiFi in formato compatto StraNiFi (stranifi-ai/1). Se ti chiedo modifiche, rispondi con il documento intero nello stesso formato, in un solo blocco di codice json.",
    'chain: nodi in fila. Ogni processor passa al successivo con le relationship in "next". type = nome breve del tipo NiFi.',
    'properties: nomi come nella UI di NiFi. Le property non scritte restano al valore predefinito. I valori JSON (es. specifica Jolt) sono oggetti JSON veri.',
    'relationships: cosa fare con le relationship che non sono in "next" e non hanno un ramo: terminate, loop (riprova sullo stesso processor), next (come il flusso principale), open (scollegata), keep (non toccarla), handler:<id> (un gestore di handlers), goto:<id> (un altro nodo). Le altre seguono rules (pattern sul nome, * = qualsiasi).',
    'branches: le relationship elencate proseguono nella chain del ramo; copy: true riceve una copia e la relationship va anche altrove.',
    'kind "group": process group con chain, entries (ingressi in più; port = nome della porta di ingresso), exits (porte di uscita, raggiunte con goto) e goTo (dove prosegue dopo). kind "funnel": funnel.',
    'ports: porte del process group del flusso (input: da dove parte chain; exits: porte di uscita, raggiunte con goto). Non si cambiano. Un gestore con goTo, dopo l\'ultima tappa, prosegue verso quella porta.',
    'id: lasciali come sono. Per un componente nuovo ometti l\'id (o usane uno mai usato); non riusare l\'id di un componente per crearne un altro. Un componente tolto dal documento viene tolto dal flusso.',
    '"<sensitive>" è un valore riservato che non vedi: lascialo così. "service:<id>" indica un controller service di services. #{nome} è un parametro, ${…} Expression Language di NiFi.',
  ];
  const en = [
    'Apache NiFi flow in the StraNiFi compact format (stranifi-ai/1). If I ask for changes, reply with the whole document in the same format, in a single json code block.',
    'chain: nodes in a row. Each processor passes to the next with the relationships in "next". type = short name of the NiFi type.',
    'properties: names as in the NiFi UI. Properties not listed stay at their default. JSON values (e.g. a Jolt spec) are real JSON objects.',
    'relationships: what to do with relationships that are not in "next" and have no branch: terminate, loop (retry on the same processor), next (same as the main flow), open (left unconnected), keep (leave it alone), handler:<id> (a handler from handlers), goto:<id> (another node). The others follow rules (pattern on the name, * = anything).',
    'branches: the listed relationships continue into the branch chain; copy: true receives a copy and the relationship also goes elsewhere.',
    'kind "group": process group with chain, entries (extra inputs; port = input port name), exits (output ports, reached with goto) and goTo (where it continues after). kind "funnel": funnel.',
    'ports: ports of the flow process group (input: where chain starts; exits: output ports, reached with goto). Do not change them. A handler with goTo continues to that port after its last stage.',
    'id: keep them as they are. For a new component omit the id (or use one never used); never reuse a component id to create another one. A component removed from the document is removed from the flow.',
    '"<sensitive>" is a secret value you cannot see: leave it as it is. "service:<id>" points to a controller service in services. #{name} is a parameter, ${…} is NiFi Expression Language.',
  ];
  const lines = getLang() === 'en' ? en : it;
  if (scope === 'group')
    lines.push(
      getLang() === 'en'
        ? 'Only the process group in "group" can be changed; "context" is the rest of the flow, read only (for goto and handler ids).'
        : 'Si modifica solo il process group in "group"; "context" è il resto del flusso, solo da leggere (per gli id di goto e handler).',
    );
  if (scope === 'processors')
    lines.push(
      getLang() === 'en'
        ? 'Only name, properties and schedule of the listed processors can be changed; connections and process group ("group") stay as they are.'
        : 'Dei processor elencati si cambiano solo nome, properties e schedule; i collegamenti e il process group ("group") restano come sono.',
    );
  if (anon)
    lines.push(
      getLang() === 'en'
        ? 'HOST_1, IP_1, EMAIL_1, VALUE_1… are placeholders for confidential data: keep them exactly as they are.'
        : 'HOST_1, IP_1, EMAIL_1, VALUE_1… sono segnaposto di dati riservati: lasciali esattamente come sono.',
    );
  return lines;
}

/** Esporta la bozza (o una parte) nel formato compatto. */
export function exportAi(draft: StructureDraft, catalog: AiCatalog, opts: ExportOptions = {}): ExportResult {
  const ai = assignIds(draft);
  const byUid = new Map(Object.entries(ai.ids).map(([id, uid]) => [uid, id]));
  const anon = opts.anonymize ? new Anonymizer(ai.anon) : undefined;
  const ext = new Map(Object.entries(ai.ids).filter(([id]) => EXTERNAL.test(id)).map(([id, v]) => [v, id]));
  const extId = (nifiId: string) => {
    let id = ext.get(nifiId);
    if (!id) {
      id = `n${ext.size + 1}`;
      while (ai.ids[id]) id = `n${Number(id.slice(1)) + 1}`;
      ext.set(nifiId, id);
      ai.ids[id] = nifiId;
    }
    return id;
  };
  const ctx: ExportCtx = { catalog, id: (uid) => (uid === undefined ? undefined : byUid.get(uid)), extId, anon };
  const scope = opts.scope ?? { kind: 'flow' };
  const doc: any = { format: AI_FORMAT, _instructions: instructions(!!anon, (opts.scope ?? { kind: 'flow' }).kind), draft: ai.token, scope: scope.kind };

  if (scope.kind === 'flow') {
    const flow: any = { name: draft.name, endOfChain: draft.endOfChain, chain: encodeChain(draft.chain, ctx) };
    if (draft.ports) {
      flow.ports = {};
      if (draft.ports.in !== undefined) flow.ports.input = draft.ports.in;
      if (draft.ports.outs?.length) flow.ports.exits = draft.ports.outs.map((x) => ({ id: ctx.id(x.uid), name: x.name }));
    }
    if (draft.lanes.length)
      flow.entries = draft.lanes.map((l) => ({ id: ctx.id(l.uid), ...(l.port !== undefined ? { port: l.port } : {}), chain: encodeChain(l.chain, ctx) }));
    flow.handlers = encodeHandlers(draft, ctx);
    flow.rules = draft.rules.map((r) => ({ relationship: r.pattern, action: encodeAction(r.action, ctx) }));
    if (draft.services.length) flow.services = encodeServices(draft, ctx);
    const params = encodeParams(draft, ctx);
    if (params) flow.parameters = params;
    if (draft.variables?.vars.length)
      flow.variables = Object.fromEntries(draft.variables.vars.map((v) => [v.name, anon ? anon.secret(v.value) : v.value]));
    if (Object.keys(draft.queues.defaults).length) flow.queues = draft.queues.defaults;
    doc.flow = flow;
  } else if (scope.kind === 'group') {
    let group: GroupNode | undefined;
    walkDraft(draft, (n) => n.kind === 'group' && n.uid === scope.uid && (group = n));
    if (!group) throw new Error(tr('Process group non trovato nella bozza.'));
    doc.group = encodeNode(group, ctx);
    const inside = new Set<Uid>();
    walkDraft({ chain: [group], lanes: [] }, (n) => inside.add(n.uid));
    const outside: any[] = [];
    walkDraft(draft, (n) => !inside.has(n.uid) && outside.push({ id: ctx.id(n.uid), name: n.name }));
    doc.context = {
      _note: getLang() === 'en' ? 'Read only: the rest of the flow, for goto and handler references.' : 'Solo da leggere: il resto del flusso, per i riferimenti goto e handler.',
      handlers: draft.sinks.map((s) => ({ id: ctx.id(s.id), name: s.name })),
      rules: draft.rules.map((r) => ({ relationship: r.pattern, action: encodeAction(r.action, ctx) })),
      services: draft.services.map((s) => ({ id: ctx.id(s.uid), name: s.name, type: typeName(s.ref, catalog.services) })),
      nodes: outside,
    };
  } else {
    const want = new Set(scope.uids);
    const where = new Map(selectionRows(draft).map((r) => [r.uid, r.groups]));
    const list: any[] = [];
    walkDraft(draft, (n) => {
      if (!want.has(n.uid) || n.kind !== 'processor') return;
      const o = encodeNode(n, ctx);
      delete o.branches;
      // In quale process group sta (solo per orientarsi: da qui non si sposta).
      const groups = where.get(n.uid);
      if (groups?.length) o.group = groups.join(' / ');
      list.push(o);
    });
    doc.processors = list;
    doc.context = { services: draft.services.map((s) => ({ id: ctx.id(s.uid), name: s.name, type: typeName(s.ref, catalog.services) })) };
  }
  if (anon) ai.anon = anon.map;
  return { doc, text: JSON.stringify(doc, null, 2), ai };
}

// ---------------------------------------------------------------- anonimizzazione

const HOST_KEY = /host|server|url|uri|endpoint|broker|bootstrap|address|domain|connection string|database connection/i;
const IP_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const URL_HOST_RE = /(\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@:]+(?::[^\s/@]*)?@)?)([^\s/:?#'",;)]+)/gi;
const JDBC_HOST_RE = /(\bjdbc:[a-z0-9]+:(?:[a-z]+:)*@?\/*)([a-z0-9][a-z0-9.-]*)/gi;

/**
 * Segnaposto reversibili per dati riservati (host, IP, email, valori dei parametri). Lo stesso valore riceve sempre
 * lo stesso segnaposto; al ritorno `restore` rimette i valori veri.
 */
export class Anonymizer {
  readonly map: Record<string, string>;
  private rev = new Map<string, string>();
  private count: Record<string, number> = {};

  constructor(prev?: Record<string, string>) {
    this.map = { ...(prev ?? {}) };
    for (const [ph, v] of Object.entries(this.map)) {
      this.rev.set(v, ph);
      const m = ph.match(/^([A-Z]+)_(\d+)$/);
      if (m) this.count[m[1]] = Math.max(this.count[m[1]] ?? 0, Number(m[2]));
    }
  }

  private ph(kind: string, v: string): string {
    const hit = this.rev.get(v);
    if (hit) return hit;
    this.count[kind] = (this.count[kind] ?? 0) + 1;
    const ph = `${kind}_${this.count[kind]}`;
    this.map[ph] = v;
    this.rev.set(v, ph);
    return ph;
  }

  /** Valore di un parametro o di una variabile: sparisce del tutto (a meno che sia vuoto o un'espressione). */
  secret(v: string): string {
    if (!v || /^\$\{|^#\{/.test(v)) return v;
    return this.ph('VALUE', v);
  }

  /** Testo libero: solo host, IP ed email. Se la property parla di host/URL, sparisce anche un nome host nudo. */
  value(v: string, key = ''): string {
    if (!v || v.includes('#{') && /^#\{[^}]+\}$/.test(v.trim())) return v;
    let s = v.replace(EMAIL_RE, (m) => this.ph('EMAIL', m));
    s = s.replace(URL_HOST_RE, (_, pre, host) => pre + (/^(HOST|IP)_\d+$/.test(host) || host.startsWith('$') || host.startsWith('#') ? host : this.ph('HOST', host)));
    s = s.replace(JDBC_HOST_RE, (_, pre, host) => pre + (/^(HOST|IP)_\d+$/.test(host) ? host : this.ph('HOST', host)));
    s = s.replace(IP_RE, (m) => this.ph('IP', m));
    if (HOST_KEY.test(key) && /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(:\d+)?$/i.test(s.trim())) {
      const [host, port] = s.trim().split(':');
      s = this.ph('HOST', host) + (port ? `:${port}` : '');
    }
    return this.known(s);
  }

  /** Host, IP ed email già visti altrove (es. in un URL) spariscono anche dal testo libero (messaggi di errore). */
  known(s: string): string {
    for (const [ph, v] of Object.entries(this.map)) if (/^(HOST|IP|EMAIL)_/.test(ph) && v.length > 3 && s.includes(v)) s = s.split(v).join(ph);
    return s;
  }

  deep(v: unknown, key = ''): unknown {
    if (typeof v === 'string') return this.value(v, key);
    if (Array.isArray(v)) return v.map((x) => this.deep(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.deep(x, k)]));
    return v;
  }

  /** Rimette i valori veri in una stringa (o in un JSON intero). */
  restore<T>(v: T): T {
    const keys = Object.keys(this.map).sort((a, b) => b.length - a.length);
    if (!keys.length) return v;
    const re = new RegExp(`\\b(${keys.join('|')})\\b`, 'g');
    const fix = (x: unknown): unknown => {
      if (typeof x === 'string') return x.replace(re, (m) => this.map[m] ?? m);
      if (Array.isArray(x)) return x.map(fix);
      if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, fix(y)]));
      return x;
    };
    return fix(v) as T;
  }
}

/**
 * Contenuto di esempio (flowfile) senza dati veri, non reversibile: lettere → x/X, cifre → 9, la forma resta
 * (utile per regex e date). Nel JSON restano le chiavi, i numeri, i booleani; in un CSV resta l'intestazione.
 */
export function maskSample(text: string): string {
  const shape = (s: string) => s.replace(/[A-Za-zÀ-ÿ]/g, (c) => (c === c.toUpperCase() ? 'X' : 'x')).replace(/\d/g, '9');
  const t = text.trim();
  if (/^[[{]/.test(t)) {
    try {
      const walk = (v: unknown): unknown =>
        typeof v === 'string' ? shape(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
      return JSON.stringify(walk(JSON.parse(t)), null, 2);
    } catch {
      /* non è JSON: come testo */
    }
  }
  const lines = text.split('\n');
  const header = lines.length > 1 && /[,;\t|]/.test(lines[0]) && !/\d/.test(lines[0]);
  return lines.map((l, i) => (i === 0 && header ? l : shape(l))).join('\n');
}

/** Attributi che non contengono dati della persona o del cliente: restano come sono. */
const SAFE_ATTRS = /^(mime\.type|fragment\.|record\.count|http\.status\.code|http\.method|invokehttp\.status\.code|path|segment\.original\.filename|merge\.|schema\.name|avro\.schema|jolt|RouteOnAttribute\.Route|text\.line|executesql\.row\.count)/i;
export function maskAttributes(attrs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(attrs)) out[k] = SAFE_ATTRS.test(k) || k === 'uuid' ? v : maskSample(v);
  return out;
}

// ---------------------------------------------------------------- importazione

interface ImportCtx {
  catalog: AiCatalog;
  old: StructureDraft;
  errors: string[];
  warnings: string[];
  /** id breve → uid (vecchio se lo conosciamo, nuovo altrimenti). */
  uidOf: Map<string, Uid>;
  /** uid di cose della bozza attuale (per sapere se un id indica un componente esistente). */
  oldNodes: Map<Uid, FlowNode>;
  oldLanes: Map<Uid, Lane>;
  oldExits: Map<Uid, GroupExit>;
  anon?: Anonymizer;
  /** uid usati nel documento (per i doppioni). */
  used: Set<Uid>;
  /** uid di cose che non sono nodi (ingressi, uscite, gestori, servizi): un nodo non li può prendere. */
  foreign: Set<Uid>;
  /** n1, n2, … → id NiFi dei controller service fuori dalla bozza. */
  external: Map<string, string>;
}

const NOT_IDS = new Set(['context', 'properties', 'values', 'assign', 'queues', 'variables', 'schedule', '_instructions']);

function collectIds(v: any, out: { id: string; where: string }[], where = '') {
  if (Array.isArray(v)) {
    v.forEach((x, i) => collectIds(x, out, `${where}[${i}]`));
    return;
  }
  if (!v || typeof v !== 'object') return;
  if (typeof v.id === 'string' && v.id) out.push({ id: v.id, where });
  // Le property possono contenere JSON con un campo "id" (es. una specifica Jolt): non sono id del documento.
  for (const [k, x] of Object.entries(v))
    if (!NOT_IDS.has(k) && x && typeof x === 'object') collectIds(x, out, where ? `${where}.${k}` : k);
}

function decodeAction(raw: unknown, where: string, ctx: ImportCtx, sinks: Set<string>): RelAction | undefined {
  if (typeof raw !== 'string') {
    ctx.errors.push(fmt('{0}: azione non valida.', where));
    return undefined;
  }
  const s = raw.trim();
  const lower = s.toLowerCase();
  if (lower === 'terminate' || lower === 'next' || lower === 'open' || lower === 'keep') return { kind: lower } as RelAction;
  if (lower === 'loop' || lower === 'self' || lower === 'retry') return { kind: 'self' };
  const m = s.match(/^(handler|goto|go to|link|sink)\s*:\s*(.+)$/i);
  if (m) {
    const id = m[2].trim();
    const uid = ctx.uidOf.get(id);
    const handler = /^(handler|sink)$/i.test(m[1]);
    if (handler) {
      if (uid && sinks.has(uid)) return { kind: 'sink', sinkId: uid };
      ctx.errors.push(fmt('{0}: il gestore "{1}" non esiste.', where, id));
      return undefined;
    }
    if (uid) return { kind: 'link', uid };
    ctx.errors.push(fmt('{0}: "{1}" non esiste (goto).', where, id));
    return undefined;
  }
  ctx.errors.push(
    fmt('{0}: azione "{1}" sconosciuta (terminate, loop, next, open, keep, handler:<id>, goto:<id>).', where, s) +
      didYouMean(closest(s, ['terminate', 'loop', 'next', 'open', 'keep'])),
  );
  return undefined;
}

/** Valori di property dal documento a stringhe di NiFi. */
function decodeProps(
  raw: unknown,
  descs: PropDesc[] | undefined,
  dynamicOk: boolean,
  old: Record<string, string> | undefined,
  where: string,
  ctx: ImportCtx,
  services: Map<string, Uid>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    ctx.errors.push(fmt('{0}: properties deve essere un oggetto.', where));
    return { ...(old ?? {}) };
  }
  const names = descs?.map((d) => d.displayName) ?? [];
  for (const [k0, v0] of Object.entries(raw as Record<string, unknown>)) {
    const k = k0.trim();
    let d = descs?.find((x) => x.name === k) ?? descs?.find((x) => x.displayName === k);
    d ??= descs?.find((x) => x.name.toLowerCase() === k.toLowerCase() || x.displayName.toLowerCase() === k.toLowerCase());
    if (!d && descs?.length) {
      const sugg = closest(k, names);
      if (!dynamicOk) {
        ctx.errors.push(fmt('{0}: la property "{1}" non esiste.', where, k) + didYouMean(sugg));
        continue;
      }
      if (sugg) ctx.warnings.push(fmt('{0}: "{1}" non è una property del processor: diventa una property dinamica.', where, k) + didYouMean(sugg));
    }
    const name = d?.name ?? k;
    let v: unknown = ctx.anon ? ctx.anon.restore(v0) : v0;
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' && SENSITIVE_IN.has(v.trim())) {
      if (old?.[name] !== undefined) out[name] = old[name];
      else ctx.warnings.push(fmt('{0}: "{1}" è sensibile: il valore va inserito in NiFi.', where, d?.displayName ?? k));
      continue;
    }
    if (typeof v === 'object') {
      const prev = old?.[name];
      const prevJson = prev !== undefined ? asJson(prev) : undefined;
      out[name] = prevJson !== undefined && canonical(prevJson) === canonical(v) ? prev! : JSON.stringify(v, null, 2);
      continue;
    }
    let s = String(v);
    const svc = s.match(/^service\s*:\s*(\S+)$/i);
    if (svc) {
      const uid = services.get(svc[1]);
      const external = EXTERNAL.test(svc[1]) ? ctx.external.get(svc[1]) : undefined;
      if (uid) s = serviceRef(uid);
      else if (external) s = external;
      else {
        ctx.errors.push(fmt('{0}: il controller service "{1}" non esiste in services.', where, svc[1]));
        continue;
      }
    } else if (d?.allowableValues?.length && !/[$#]\{/.test(s)) {
      const vals = d.allowableValues;
      const hit = vals.find((a) => a.value === s) ?? vals.find((a) => a.displayName === s) ?? vals.find((a) => a.value.toLowerCase() === s.toLowerCase() || a.displayName?.toLowerCase() === s.toLowerCase());
      if (hit) s = hit.value;
      else
        ctx.warnings.push(
          fmt('{0}: "{1}" non è un valore ammesso per "{2}".', where, s, d.displayName) +
            didYouMean(closest(s, vals.map((a) => a.displayName ?? a.value))),
        );
    }
    out[name] = s;
  }
  // Le property non scritte erano al default: se lo erano anche prima, niente da cambiare.
  for (const [k, v] of Object.entries(old ?? {})) {
    if (k in out) continue;
    const d = descs?.find((x) => x.name === k);
    if (d?.defaultValue !== undefined && d.defaultValue === v) out[k] = v;
  }
  return out;
}

const changedKeys = (a: Record<string, string>, b: Record<string, string>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

function strList(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Relationship scritte dall'AI rimesse con il nome esatto del tipo (maiuscole), con un avviso per quelle sconosciute. */
function fixRels(list: string[], known: string[], where: string, ctx: ImportCtx, dynamicOk: boolean): string[] {
  return list.map((r) => {
    const hit = known.find((k) => k === r) ?? known.find((k) => k.toLowerCase() === r.toLowerCase());
    if (hit) return hit;
    if (!dynamicOk) ctx.warnings.push(fmt('{0}: il processor non ha la relationship "{1}".', where, r) + didYouMean(closest(r, known)));
    return r;
  });
}

class Decoder {
  sinks = new Set<string>();
  services = new Map<string, Uid>();

  private ctx: ImportCtx;
  constructor(ctx: ImportCtx) {
    this.ctx = ctx;
  }

  /** uid per un id del documento: quello vecchio se l'id è conosciuto ed è della stessa specie, altrimenti nuovo. */
  uid(raw: any, kind: string, type?: string): Uid {
    const id = typeof raw?.id === 'string' ? raw.id : undefined;
    let uid = id ? this.ctx.uidOf.get(id) : undefined;
    const prev = uid ? this.ctx.oldNodes.get(uid) : undefined;
    // Stesso id ma altra specie (o altro tipo di processor): è un componente nuovo, quello vecchio sparisce.
    if (uid && prev && (prev.kind !== kind || (type && prev.kind === 'processor' && prev.ref.type !== type))) uid = undefined;
    if (uid && this.ctx.foreign.has(uid)) uid = undefined;
    if (!uid || this.ctx.used.has(uid)) uid = newId();
    this.ctx.used.add(uid);
    if (id) this.ctx.uidOf.set(id, uid);
    return uid;
  }

  chain(raw: unknown, where: string): FlowNode[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
      this.ctx.errors.push(fmt('{0}: chain deve essere una lista.', where));
      return [];
    }
    return raw.map((n, i) => this.node(n, `${where}[${i}]`)).filter((n): n is FlowNode => !!n);
  }

  node(raw: any, where: string): FlowNode | undefined {
    const { ctx } = this;
    if (!raw || typeof raw !== 'object') {
      ctx.errors.push(fmt('{0}: nodo non valido.', where));
      return undefined;
    }
    const label = `${where} ${raw.name ?? raw.type ?? ''}`.trim();
    const kind = String(raw.kind ?? (raw.type === 'funnel' ? 'funnel' : 'processor')).toLowerCase();
    const goto = (v: unknown, w: string) => {
      if (v === undefined || v === null) return undefined;
      const uid = typeof v === 'string' ? ctx.uidOf.get(v) : undefined;
      if (!uid) ctx.errors.push(fmt('{0}: "{1}" non esiste (goto).', w, String(v)));
      return uid;
    };
    if (kind === 'funnel') {
      const uid = this.uid(raw, 'funnel');
      const n: FunnelNode = { uid, kind: 'funnel', name: String(raw.name ?? 'Funnel') };
      const g = goto(raw.goTo ?? raw.goto, label);
      if (g) n.goto = g;
      const old = ctx.oldNodes.get(uid);
      if (Array.isArray(raw.branches) && raw.branches.length)
        n.branches = raw.branches.map((b: any, i: number) => ({
          uid: (old?.kind === 'funnel' ? old.branches?.[i]?.uid : undefined) ?? newId(),
          rels: [],
          chain: this.chain(b?.chain, `${label}.branches[${i}]`),
          copy: true,
        }));
      return n;
    }
    if (kind === 'group') {
      const uid = this.uid(raw, 'group');
      const n: GroupNode = { uid, kind: 'group', name: String(raw.name ?? 'Group'), chain: this.chain(raw.chain, label), lanes: [] };
      // Le impostazioni del gruppo non passano dall'AI: restano quelle della bozza.
      const oldG = ctx.oldNodes.get(uid);
      if (oldG?.kind === 'group') {
        if (oldG.settings) n.settings = structuredClone(oldG.settings);
        if (oldG.settingsTouched?.length) n.settingsTouched = [...oldG.settingsTouched];
      }
      for (const [i, e] of (Array.isArray(raw.entries) ? raw.entries : []).entries()) {
        const lid = this.laneUid(e);
        const lane: Lane = { uid: lid, chain: this.chain(e?.chain, `${label}.entries[${i}]`) };
        if (typeof e?.port === 'string') lane.port = e.port;
        n.lanes.push(lane);
      }
      if (Array.isArray(raw.exits) && raw.exits.length)
        n.outs = raw.exits.map((x: any) => {
          const out: GroupExit = { uid: this.exitUid(x), name: String(x?.name ?? 'out') };
          const g = goto(x?.goTo ?? x?.goto, `${label} exit ${out.name}`);
          if (g) out.goto = g;
          return out;
        });
      const g = goto(raw.goTo ?? raw.goto, label);
      if (g) n.goto = g;
      return n;
    }
    if (kind !== 'processor') {
      ctx.errors.push(fmt('{0}: kind "{1}" sconosciuto (processor, funnel, group).', where, kind));
      return undefined;
    }
    return this.processor(raw, label);
  }

  laneUid(raw: any): Uid {
    const id = typeof raw?.id === 'string' ? raw.id : undefined;
    let uid = id ? this.ctx.uidOf.get(id) : undefined;
    if (!uid || !this.ctx.oldLanes.has(uid) || this.ctx.used.has(uid)) uid = newId();
    this.ctx.used.add(uid);
    if (id) this.ctx.uidOf.set(id, uid);
    return uid;
  }

  exitUid(raw: any): Uid {
    const id = typeof raw?.id === 'string' ? raw.id : undefined;
    let uid = id ? this.ctx.uidOf.get(id) : undefined;
    if (!uid || !this.ctx.oldExits.has(uid) || this.ctx.used.has(uid)) uid = newId();
    this.ctx.used.add(uid);
    if (id) this.ctx.uidOf.set(id, uid);
    return uid;
  }

  processor(raw: any, label: string): ProcessorNode | undefined {
    const { ctx } = this;
    const { ref, suggestion } = resolveType(raw.type, ctx.catalog.processors, (t) => !!ctx.catalog.processor({ type: t }));
    if (!ref) {
      ctx.errors.push(fmt('{0}: tipo di processor "{1}" sconosciuto.', label, String(raw.type ?? '')) + didYouMean(suggestion));
      return undefined;
    }
    const uid = this.uid(raw, 'processor', ref.type);
    const prev = ctx.oldNodes.get(uid);
    const old = prev?.kind === 'processor' && prev.ref.type === ref.type ? prev : undefined;
    const def = ctx.catalog.processor(ref);
    const finalRef: TypeRef = old?.ref ?? (def?.bundle ? { type: ref.type, bundle: def.bundle } : ref);
    const dynProps = DYNAMIC_REL_FROM_PROPERTY.has(ref.type);
    const properties = decodeProps(raw.properties, def?.propertyDescriptors, (def as any)?.supportsDynamicProperties ?? true, old?.properties, label, ctx, this.services);
    const descNames = new Set(def?.propertyDescriptors?.map((d) => d.name) ?? []);
    const extraRels = dynProps
      ? Object.keys(properties).filter((k) => !descNames.has(k))
      : strList(raw.dynamicRelationships);
    const n: ProcessorNode = {
      uid,
      kind: 'processor',
      name: String(raw.name ?? shortType(ref.type)),
      ref: finalRef,
      mainRels: [],
      extraRels,
      overrides: {},
      branches: [],
      properties,
    };
    const known = relsOf(n, ctx.catalog);
    const dynamicOk = !def || !!def.supportsDynamicRelationships;
    n.mainRels = fixRels(strList(raw.next), known, label, ctx, dynamicOk);
    if (raw.next === undefined && old) n.mainRels = old.mainRels;
    if (raw.relationships && typeof raw.relationships === 'object') {
      for (const [r, a] of Object.entries(raw.relationships)) {
        const [rel] = fixRels([r], known, label, ctx, dynamicOk);
        const action = decodeAction(a, `${label} → ${rel}`, ctx, this.sinks);
        if (action) n.overrides[rel] = action;
      }
    }
    for (const [i, b] of (Array.isArray(raw.branches) ? raw.branches : []).entries()) {
      const br: Branch = {
        uid: old?.branches[i]?.uid ?? newId(),
        rels: fixRels(strList(b?.relationships ?? b?.relationship), known, label, ctx, dynamicOk),
        chain: this.chain(b?.chain, `${label}.branches[${i}]`),
      };
      if (b?.copy) br.copy = true;
      n.branches.push(br);
    }
    if (raw.schedule && typeof raw.schedule === 'object') {
      const s = raw.schedule;
      n.scheduling = {
        strategy: String(s.strategy ?? old?.scheduling?.strategy ?? (def as any)?.defaultSchedulingStrategy ?? 'TIMER_DRIVEN'),
        period: String(s.period ?? old?.scheduling?.period ?? '0 sec'),
        concurrentTasks: Math.max(1, Math.floor(Number(s.concurrentTasks ?? old?.scheduling?.concurrentTasks ?? 1)) || 1),
      };
    } else if (old?.scheduling) n.scheduling = old.scheduling;
    // Da scrivere su NiFi: quello che era già in sospeso più quello che è cambiato adesso.
    const changed = old ? changedKeys(old.properties, properties) : Object.keys(properties);
    const touched = [...new Set([...(old?.touched ?? []), ...changed])];
    if (touched.length || old?.touched !== undefined) n.touched = touched;
    const schedChanged = JSON.stringify(old?.scheduling ?? null) !== JSON.stringify(n.scheduling ?? null);
    if (old?.schedulingTouched || (schedChanged && n.scheduling)) n.schedulingTouched = true;
    if (old?.meta) n.meta = old.meta;
    return n;
  }

  handlerProps(stage: any, ref: TypeRef | undefined, old: SinkStage | undefined, where: string): Record<string, string> {
    const oldProps = old?.handler.kind === 'processor' && ref && old.handler.ref.type === ref.type ? old.handler.properties : undefined;
    const def: any = ref ? this.ctx.catalog.processor(ref) : undefined;
    return decodeProps(stage?.properties, def?.propertyDescriptors, def?.supportsDynamicProperties ?? true, oldProps, where, this.ctx, this.services);
  }

  sinks_(raw: unknown): Sink[] {
    const { ctx } = this;
    if (!Array.isArray(raw)) return [];
    return raw.map((h: any, i: number) => {
      const uid = this.sinkUid(h, i);
      const old = ctx.old.sinks.find((s) => s.id === uid);
      const label = `handlers[${i}] ${h?.name ?? ''}`.trim();
      const stages: SinkStage[] = (Array.isArray(h?.stages) ? h.stages : []).map((st: any, k: number): SinkStage => {
        const oldSt = old?.stages[k];
        let handler: HandlerSpec = { kind: 'funnel' };
        if (st?.type && String(st.type).toLowerCase() !== 'funnel') {
          const { ref, suggestion } = resolveType(st.type, ctx.catalog.processors, (t) => !!ctx.catalog.processor({ type: t }));
          if (!ref) ctx.errors.push(fmt('{0}: tipo di processor "{1}" sconosciuto.', label, String(st.type)) + didYouMean(suggestion));
          else {
            const def = ctx.catalog.processor(ref);
            const r = oldSt?.handler.kind === 'processor' && oldSt.handler.ref.type === ref.type ? oldSt.handler.ref : def?.bundle ? { type: ref.type, bundle: def.bundle } : ref;
            handler = { kind: 'processor', ref: r, properties: this.handlerProps(st, ref, oldSt, label) };
          }
        }
        const grouping: Grouping = ['shared', 'individual', 'custom'].includes(st?.grouping) ? st.grouping : 'shared';
        const out: SinkStage = { id: oldSt?.id ?? (k ? newId() : 's1'), grouping, handler };
        if (typeof st?.name === 'string' && st.name) out.name = st.name;
        if (grouping === 'custom') {
          const names: string[] = strList(st?.groups);
          out.groups = (names.length ? names : ['A']).map((nm) => ({ id: oldSt?.groups?.find((g) => g.name === nm)?.id ?? newId(), name: nm }));
          if (st?.assign && typeof st.assign === 'object') {
            out.assign = {};
            for (const [pid, gname] of Object.entries(st.assign)) {
              const puid = ctx.uidOf.get(pid);
              const g = out.groups.find((x) => x.name === gname);
              if (puid && g) out.assign[puid] = g.id;
              else ctx.warnings.push(fmt('{0}: assegnazione "{1}" → "{2}" ignorata.', label, pid, String(gname)));
            }
          }
        }
        if (st?.forward) out.forward = strList(st.forward);
        return out;
      });
      if (!stages.length) stages.push({ id: 's1', grouping: 'shared', handler: { kind: 'funnel' } });
      const sink: Sink = { id: uid, name: String(h?.name ?? `Gestore ${i + 1}`), stages };
      const to = h?.goTo ?? h?.goto;
      if (typeof to === 'string') {
        const g = ctx.uidOf.get(to);
        if (g && ctx.oldExits.has(g)) sink.goto = g;
        else ctx.warnings.push(fmt('{0}: "{1}" non è una porta di uscita, goTo ignorato.', label, to));
      }
      return sink;
    });
  }

  sinkUid(h: any, i: number): string {
    const id = typeof h?.id === 'string' ? h.id : undefined;
    const uid = id ? this.ctx.uidOf.get(id) : undefined;
    return uid ?? `h${newId()}${i}`;
  }

  services_(raw: unknown): ServiceNode[] {
    const { ctx } = this;
    if (!Array.isArray(raw)) return [];
    const out: ServiceNode[] = [];
    raw.forEach((s: any, i: number) => {
      const label = `services[${i}] ${s?.name ?? ''}`.trim();
      const uid = (typeof s?.id === 'string' && this.services.get(s.id)) || newId();
      const old = ctx.old.services.find((x) => x.uid === uid);
      const { ref, suggestion } = resolveType(s?.type, ctx.catalog.services, (t) => !!ctx.catalog.service?.({ type: t }));
      if (!ref) {
        ctx.errors.push(fmt('{0}: tipo di controller service "{1}" sconosciuto.', label, String(s?.type ?? '')) + didYouMean(suggestion));
        return;
      }
      const same = old && old.ref.type === ref.type ? old : undefined;
      const def = ctx.catalog.service?.(ref);
      const properties = decodeProps(s?.properties, def?.propertyDescriptors, (def as any)?.supportsDynamicProperties ?? true, same?.properties, label, ctx, this.services);
      const changed = same ? changedKeys(same.properties, properties) : Object.keys(properties);
      const touched = [...new Set([...(same?.touched ?? []), ...changed])];
      const node: ServiceNode = {
        uid,
        name: String(s?.name ?? shortType(ref.type)),
        ref: same?.ref ?? ((def as any)?.bundle ? { type: ref.type, bundle: (def as any).bundle } : ref),
        enable: s?.enabled === undefined ? (same?.enable ?? true) : !!s.enabled,
        properties,
      };
      if (touched.length || same?.touched !== undefined) node.touched = touched;
      if (same?.inherited) node.inherited = same.inherited;
      else if (s?.inheritedFrom) ctx.warnings.push(fmt('{0}: un servizio di un gruppo superiore non si può creare da qui.', label));
      out.push(node);
    });
    return out;
  }
}

function decodeParams(raw: any, old: StructureDraft['parameters'], ctx: ImportCtx): StructureDraft['parameters'] {
  if (!raw || typeof raw !== 'object') return old;
  const values = raw.values && typeof raw.values === 'object' ? raw.values : {};
  const params: ParamDef[] = [];
  for (const [name, v0] of Object.entries(values as Record<string, unknown>)) {
    const prev = old.params.find((p) => p.name === name);
    const v: any = ctx.anon ? ctx.anon.restore(v0) : v0;
    const obj = v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v };
    const valueRaw = obj.value;
    const sensitiveMark = typeof valueRaw === 'string' && SENSITIVE_IN.has(valueRaw.trim());
    const sensitive = obj.sensitive !== undefined ? !!obj.sensitive : sensitiveMark || !!prev?.sensitive;
    const value = sensitiveMark ? (prev?.value ?? '') : valueRaw === null || valueRaw === undefined ? '' : typeof valueRaw === 'object' ? JSON.stringify(valueRaw) : String(valueRaw);
    if (sensitiveMark && !prev) ctx.warnings.push(fmt('Parametro "{0}": il valore sensibile va inserito in NiFi.', name));
    const description = obj.description !== undefined ? String(obj.description) : prev?.description;
    const p: ParamDef = { name, value, sensitive };
    if (description !== undefined) p.description = description;
    const touched = !!prev?.touched || !prev || prev.value !== value || prev.sensitive !== sensitive || (prev.description ?? '') !== (description ?? '');
    if (touched || prev?.touched !== undefined) p.touched = touched;
    params.push(p);
  }
  const names = new Set(params.map((p) => p.name));
  const removed = [...new Set([...old.removed, ...old.params.filter((p) => !names.has(p.name)).map((p) => p.name)])].filter((n) => !names.has(n));
  return { contextName: typeof raw.context === 'string' ? raw.context : old.contextName, params, removed };
}

function decodeVars(raw: any, old: StructureDraft['variables'], ctx: ImportCtx): StructureDraft['variables'] {
  if (!raw || typeof raw !== 'object' || !old) {
    if (raw && !old) ctx.warnings.push(tr('Le variabili ci sono solo in NiFi 1.x: ignorate.'));
    return old;
  }
  const vars: VarDef[] = Object.entries(raw as Record<string, unknown>).map(([name, v0]) => {
    const v = ctx.anon ? ctx.anon.restore(v0) : v0;
    const value = v === null || v === undefined ? '' : String(v);
    const prev = old.vars.find((x) => x.name === name);
    const touched = !!prev?.touched || !prev || prev.value !== value;
    return touched || prev?.touched !== undefined ? { name, value, touched } : { name, value };
  });
  const names = new Set(vars.map((v) => v.name));
  const removed = [...new Set([...old.removed, ...old.vars.filter((v) => !names.has(v.name)).map((v) => v.name)])].filter((n) => !names.has(n));
  return { vars, removed };
}

/** Elenco leggibile delle differenze tra la bozza di prima e quella nuova. */
export function describeChanges(before: StructureDraft, after: StructureDraft, catalog?: CatalogLike): string[] {
  const out: string[] = [];
  const index = (d: StructureDraft) => {
    const m = new Map<Uid, FlowNode>();
    walkDraft(d, (n) => m.set(n.uid, n));
    return m;
  };
  const a = index(before);
  const b = index(after);
  const what = (n: FlowNode) => (n.kind === 'processor' ? `${n.name} (${shortType(n.ref.type)})` : n.name);
  if (before.name !== after.name) out.push(fmt('Nome del flusso: "{0}" → "{1}"', before.name, after.name));
  for (const [uid, n] of b) if (!a.has(uid)) out.push(fmt('Nuovo: {0}', what(n)));
  for (const [uid, n] of a) if (!b.has(uid)) out.push(fmt('Tolto: {0}', what(n)));
  for (const [uid, n] of b) {
    const o = a.get(uid);
    if (!o) continue;
    const bits: string[] = [];
    if (o.name !== n.name) bits.push(fmt('nome "{0}"', n.name));
    if (o.kind === 'processor' && n.kind === 'processor') {
      const keys = changedKeys(o.properties, n.properties);
      // Con i nomi della UI di NiFi (Jolt Specification, non jolt-spec).
      const descs = catalog?.processor(n.ref)?.propertyDescriptors;
      const shown = keys.map((k) => descs?.find((d) => d.name === k)?.displayName ?? k);
      if (keys.length) bits.push(fmt('property {0}', shown.join(', ')));
      const rels = (p: ProcessorNode) => JSON.stringify([p.mainRels, p.overrides, p.extraRels, p.branches.map((x) => [x.rels, x.copy, x.chain.map((c) => c.uid)])]);
      if (rels(o) !== rels(n)) bits.push(tr('relationship'));
      if (JSON.stringify(o.scheduling ?? null) !== JSON.stringify(n.scheduling ?? null)) bits.push(tr('scheduling'));
    }
    if ((o.kind === 'funnel' || o.kind === 'group') && o.kind === n.kind && (o as any).goto !== (n as any).goto) bits.push(tr('destinazione'));
    if (bits.length) out.push(fmt('Modificato: {0} — {1}', what(n), bits.join('; ')));
  }
  // Ordine dei nodi nelle catene.
  const order = (d: StructureDraft) => {
    const ids: string[] = [];
    walkDraft(d, (n) => ids.push(n.uid));
    return ids.filter((u) => a.has(u) && b.has(u)).join(',');
  };
  if (order(before) !== order(after)) out.push(tr('Nodi spostati nel flusso'));
  const sinkSig = (d: StructureDraft) => JSON.stringify(d.sinks.map((s) => [s.id, s.name, s.stages.map((st) => [st.grouping, st.handler, st.name, st.groups?.map((g) => g.name), st.assign, st.forward])]));
  if (sinkSig(before) !== sinkSig(after)) out.push(tr('Gestori modificati'));
  const ruleSig = (d: StructureDraft) => JSON.stringify(d.rules.map((r) => [r.pattern, r.action]));
  if (ruleSig(before) !== ruleSig(after)) out.push(tr('Regole globali modificate'));
  for (const s of after.services) {
    const o = before.services.find((x) => x.uid === s.uid);
    if (!o) out.push(fmt('Nuovo controller service: {0}', s.name));
    else {
      const keys = changedKeys(o.properties, s.properties);
      if (keys.length || o.name !== s.name || o.enable !== s.enable) out.push(fmt('Modificato controller service: {0}', s.name));
    }
  }
  for (const s of before.services) if (!after.services.some((x) => x.uid === s.uid)) out.push(fmt('Tolto controller service: {0}', s.name));
  for (const p of after.parameters.params) {
    const o = before.parameters.params.find((x) => x.name === p.name);
    if (!o) out.push(fmt('Nuovo parametro: {0}', p.name));
    else if (o.value !== p.value || o.sensitive !== p.sensitive || (o.description ?? '') !== (p.description ?? '')) out.push(fmt('Modificato parametro: {0}', p.name));
  }
  for (const p of before.parameters.params) if (!after.parameters.params.some((x) => x.name === p.name)) out.push(fmt('Tolto parametro: {0}', p.name));
  for (const v of after.variables?.vars ?? []) {
    const o = before.variables?.vars.find((x) => x.name === v.name);
    if (!o || o.value !== v.value) out.push(fmt('Variabile: {0}', v.name));
  }
  for (const v of before.variables?.vars ?? []) if (!after.variables?.vars.some((x) => x.name === v.name)) out.push(fmt('Tolta variabile: {0}', v.name));
  if (JSON.stringify(before.queues.defaults) !== JSON.stringify(after.queues.defaults)) out.push(tr('Impostazioni predefinite delle code'));
  if (before.endOfChain !== after.endOfChain) out.push(fmt('Fine della catena: {0}', after.endOfChain));
  return out;
}

/** Legge il documento (già analizzato o testo incollato) e costruisce la bozza nuova partendo da quella attuale. */
export function importAi(input: string | unknown, current: StructureDraft, catalog: AiCatalog): ImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let doc: any;
  try {
    doc = typeof input === 'string' ? parseLoose(input) : input;
  } catch (e) {
    return { errors: [fmt('Il testo non è JSON valido: {0}', (e as Error).message)], warnings, changes: [] };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { errors: [tr('Il documento deve essere un oggetto JSON.')], warnings, changes: [] };
  if (doc.format && doc.format !== AI_FORMAT) warnings.push(fmt('Formato "{0}": mi aspettavo "{1}".', String(doc.format), AI_FORMAT));
  const scope: string = doc.scope ?? (doc.flow ? 'flow' : doc.group ? 'group' : doc.processors ? 'processors' : doc.chain ? 'flow' : '');
  const flow = scope === 'flow' ? (doc.flow ?? doc) : undefined;
  if (!scope || (scope === 'flow' && !Array.isArray(flow.chain)) || (scope === 'group' && !doc.group) || (scope === 'processors' && !Array.isArray(doc.processors)))
    return { errors: [tr('Non trovo il flusso nel documento (manca "flow.chain", "group" o "processors").')], warnings, changes: [] };

  const draft = structuredClone(current);
  const ai = current.ai;
  const sameDraft = !!ai && doc.draft === ai.token;
  if (doc.draft && !sameDraft) warnings.push(tr('Il documento viene da un\'altra bozza: tutti i componenti saranno nuovi.'));
  const uidOf = new Map<string, Uid>(sameDraft ? Object.entries(ai!.ids) : []);

  const oldNodes = new Map<Uid, FlowNode>();
  const oldLanes = new Map<Uid, Lane>();
  const oldExits = new Map<Uid, GroupExit>();
  walkDraft(current, (n) => {
    oldNodes.set(n.uid, n);
    if (n.kind === 'group') {
      for (const l of n.lanes) oldLanes.set(l.uid, l);
      for (const x of n.outs ?? []) oldExits.set(x.uid, x);
    }
  });
  for (const l of current.lanes) oldLanes.set(l.uid, l);
  for (const x of current.ports?.outs ?? []) oldExits.set(x.uid, x);

  const ctx: ImportCtx = {
    catalog,
    old: current,
    errors,
    warnings,
    uidOf,
    oldNodes,
    oldLanes,
    oldExits,
    anon: ai?.anon && Object.keys(ai.anon).length ? new Anonymizer(ai.anon) : undefined,
    used: new Set(),
    foreign: new Set([...oldLanes.keys(), ...oldExits.keys(), ...current.sinks.map((x) => x.id), ...current.services.map((x) => x.uid)]),
    external: new Map(sameDraft ? Object.entries(ai!.ids).filter(([id]) => EXTERNAL.test(id)) : []),
  };
  // Id doppi: due componenti con lo stesso id non si possono distinguere.
  const all: { id: string; where: string }[] = [];
  collectIds(scope === 'flow' ? flow : scope === 'group' ? doc.group : doc.processors, all);
  const seen = new Map<string, string>();
  for (const { id, where } of all) {
    if (seen.has(id)) errors.push(fmt('L\'id "{0}" è usato due volte ({1} e {2}).', id, seen.get(id)!, where));
    else seen.set(id, where);
  }
  // Id nuovi: un uid nuovo subito, così i goto in avanti funzionano.
  for (const { id } of all) if (!uidOf.has(id)) uidOf.set(id, newId());
  const dec = new Decoder(ctx);

  if (scope === 'flow') {
    // Prima gestori e servizi: i processor li citano.
    for (const s of current.sinks) dec.sinks.add(s.id);
    const handlersRaw = Array.isArray(flow.handlers) ? flow.handlers : undefined;
    for (const [i, h] of (handlersRaw ?? []).entries()) {
      const id = typeof h?.id === 'string' ? h.id : `#${i}`;
      const known = uidOf.get(id);
      const uid = known && current.sinks.some((s) => s.id === known) ? known : `h${newId()}`;
      uidOf.set(id, uid);
      dec.sinks.add(uid);
    }
    const servicesRaw = Array.isArray(flow.services) ? flow.services : undefined;
    for (const s of servicesRaw ?? []) {
      if (typeof s?.id !== 'string') continue;
      const known = uidOf.get(s.id);
      const uid = known && current.services.some((x) => x.uid === known) ? known : newId();
      uidOf.set(s.id, uid);
      dec.services.set(s.id, uid);
    }
    if (!servicesRaw) for (const s of current.services) for (const [id, uid] of uidOf) if (uid === s.uid) dec.services.set(id, uid);

    draft.chain = dec.chain(flow.chain, 'chain');
    draft.lanes = (Array.isArray(flow.entries) ? flow.entries : []).map((e: any, i: number) => {
      const lane: Lane = { uid: dec.laneUid(e), chain: dec.chain(e?.chain, `entries[${i}]`) };
      // La porta di un ingresso resta quella del flusso: l'AI non crea né rinomina le porte del gruppo.
      const old = current.lanes.find((l) => l.uid === lane.uid);
      if (old?.port !== undefined) lane.port = old.port;
      return lane;
    });
    if (handlersRaw) draft.sinks = dec.sinks_(handlersRaw);
    if (Array.isArray(flow.rules)) {
      draft.rules = flow.rules
        .map((r: any, i: number): RelRule | undefined => {
          const pattern = String(r?.relationship ?? r?.pattern ?? '').trim();
          if (!pattern) {
            errors.push(fmt('rules[{0}]: manca "relationship".', i));
            return undefined;
          }
          const action = decodeAction(r?.action, `rules[${i}] ${pattern}`, ctx, dec.sinks);
          return action ? { id: current.rules[i]?.id ?? newId(), pattern, action } : undefined;
        })
        .filter((r: RelRule | undefined): r is RelRule => !!r);
    }
    if (servicesRaw) draft.services = dec.services_(servicesRaw);
    if (flow.parameters !== undefined) draft.parameters = decodeParams(flow.parameters, current.parameters, ctx);
    if (flow.variables !== undefined) draft.variables = decodeVars(flow.variables, current.variables, ctx);
    if (flow.queues && typeof flow.queues === 'object') draft.queues = { ...draft.queues, defaults: flow.queues as QueueSettings };
    if (typeof flow.name === 'string' && flow.name.trim()) draft.name = flow.name.trim();
    if (['funnel', 'terminate', 'open'].includes(flow.endOfChain)) draft.endOfChain = flow.endOfChain as EndOfChain;
  } else if (scope === 'group') {
    for (const s of current.sinks) dec.sinks.add(s.id);
    for (const s of current.services) for (const [id, uid] of uidOf) if (uid === s.uid) dec.services.set(id, uid);
    const gid = typeof doc.group.id === 'string' ? uidOf.get(doc.group.id) : undefined;
    const target = gid ? oldNodes.get(gid) : undefined;
    if (!sameDraft || !target || target.kind !== 'group') return { errors: [tr('Il process group del documento non è in questa bozza.')], warnings, changes: [] };
    // Tutto quello che sta fuori dal gruppo resta: i suoi uid sono "occupati".
    const inside = new Set<Uid>();
    walkDraft({ chain: [target], lanes: [] }, (n) => inside.add(n.uid));
    walkDraft(current, (n) => !inside.has(n.uid) && ctx.used.add(n.uid));
    const replacement = dec.node({ ...doc.group, kind: 'group' }, 'group');
    if (replacement) {
      const loc = (() => {
        let hit: { chain: FlowNode[]; index: number } | undefined;
        const visit = (chains: FlowNode[][]) => {
          for (const c of chains)
            c.forEach((n, i) => {
              if (n.uid === gid) hit = { chain: c, index: i };
              else if (n.kind === 'group') visit([n.chain, ...n.lanes.map((l) => l.chain)]);
              else visit((n.branches ?? []).map((b) => b.chain));
            });
        };
        visit([draft.chain, ...draft.lanes.map((l) => l.chain)]);
        return hit;
      })();
      if (loc) loc.chain[loc.index] = replacement;
    }
  } else {
    for (const s of current.services) for (const [id, uid] of uidOf) if (uid === s.uid) dec.services.set(id, uid);
    if (!sameDraft) return { errors: [tr('I processor del documento non sono in questa bozza.')], warnings, changes: [] };
    const nodes = new Map<Uid, ProcessorNode>();
    walkDraft(draft, (n) => n.kind === 'processor' && nodes.set(n.uid, n));
    for (const [i, p] of (doc.processors as any[]).entries()) {
      const uid = typeof p?.id === 'string' ? ai!.ids[p.id] : undefined;
      const n = uid ? nodes.get(uid) : undefined;
      if (!n) {
        warnings.push(fmt('processors[{0}]: "{1}" non è nella bozza: ignorato (qui si modificano solo processor esistenti).', i, String(p?.id ?? p?.name ?? '?')));
        continue;
      }
      const def = catalog.processor(n.ref);
      const label = `${p.id} ${n.name}`;
      if (p.type && resolveType(p.type, catalog.processors, (t) => !!catalog.processor({ type: t })).ref?.type !== n.ref.type)
        warnings.push(fmt('{0}: il tipo non si cambia da qui (resta {1}).', label, shortType(n.ref.type)));
      if (p.properties !== undefined) {
        const props = decodeProps(p.properties, def?.propertyDescriptors, (def as any)?.supportsDynamicProperties ?? true, n.properties, label, ctx, dec.services);
        const changed = changedKeys(n.properties, props);
        n.properties = props;
        if (changed.length) n.touched = [...new Set([...(n.touched ?? []), ...changed])];
        if (DYNAMIC_REL_FROM_PROPERTY.has(n.ref.type)) {
          const descNames = new Set(def?.propertyDescriptors?.map((d) => d.name) ?? []);
          const dyn = Object.keys(props).filter((k) => !descNames.has(k));
          if (dyn.join() !== n.extraRels.join()) warnings.push(fmt('{0}: le relationship dinamiche cambiano: controlla i rami in Structure.', label));
          n.extraRels = dyn;
        }
      }
      if (typeof p.name === 'string' && p.name.trim()) n.name = p.name.trim();
      if (p.schedule && typeof p.schedule === 'object') {
        const s: Scheduling = {
          strategy: String(p.schedule.strategy ?? n.scheduling?.strategy ?? 'TIMER_DRIVEN'),
          period: String(p.schedule.period ?? n.scheduling?.period ?? '0 sec'),
          concurrentTasks: Math.max(1, Math.floor(Number(p.schedule.concurrentTasks ?? n.scheduling?.concurrentTasks ?? 1)) || 1),
        };
        if (JSON.stringify(s) !== JSON.stringify(n.scheduling ?? null)) {
          n.scheduling = s;
          n.schedulingTouched = true;
        }
      }
    }
  }

  // uid doppi (un id riusato per due componenti, o un nodo di fuori copiato dentro un gruppo).
  const uids = new Set<Uid>();
  walkDraft(draft, (n) => {
    if (uids.has(n.uid)) errors.push(fmt('"{0}" compare due volte nel flusso.', n.name));
    uids.add(n.uid);
  });
  if (errors.length) return { errors, warnings, changes: [] };
  dropDanglingLinks(draft);
  // Gli id del documento valgono anche per il prossimo giro.
  const ids: Record<string, Uid> = { ...(ai?.ids ?? {}) };
  if (sameDraft || !ai) for (const [id, uid] of uidOf) if (seen.has(id) || current.sinks.some((s) => s.id === uid)) ids[id] = uid;
  draft.ai = { token: ai?.token ?? (typeof doc.draft === 'string' ? doc.draft : newId()), ids, anon: ai?.anon };
  draft.ai = assignIds(draft);
  const changes = describeChanges(current, draft, catalog);
  return { draft, errors, warnings, changes };
}

// ---------------------------------------------------------------- richieste pronte

export type PromptKind = 'edit' | 'document' | 'review' | 'optimize' | 'errors';

export const PROMPT_KINDS: { id: PromptKind; label: string }[] = [
  { id: 'edit', label: 'Modifica (scrivi tu la richiesta)' },
  { id: 'document', label: 'Documenta il flusso' },
  { id: 'review', label: 'Trova problemi' },
  { id: 'optimize', label: 'Ottimizza' },
  { id: 'errors', label: 'Aggiungi gestione errori' },
];

/** Testo da incollare nella chat: la richiesta e poi il documento. */
export function buildPrompt(kind: PromptKind, docText: string, request = ''): string {
  const en = getLang() === 'en';
  const reply = en
    ? 'Reply with the complete updated document in the same format (stranifi-ai/1), in a single ```json block, followed by a short list of what you changed.'
    : 'Rispondi con il documento completo aggiornato nello stesso formato (stranifi-ai/1), in un solo blocco ```json, seguito da un breve elenco di cosa hai cambiato.';
  const head: Record<PromptKind, string> = en
    ? {
        edit: `Change this Apache NiFi flow as follows: ${request.trim() || '(describe the change here)'}\n${reply}`,
        document:
          'Write the documentation of this Apache NiFi flow for a colleague who has to maintain it: purpose, inputs and outputs, step by step (name of each processor and what it does), error handling, parameters and services used, things to watch out for. Use Markdown. Do not return the JSON.',
        review:
          'Review this Apache NiFi flow and list the problems, most serious first, each with the component id and the fix: queues without back pressure, failures terminated silently (auto-terminate on failure), infinite retry loops without a penalty or limit, relationships left unconnected, hard-coded values that should be parameters, wrong scheduling, missing error handling, security issues. Do not return the JSON.',
        optimize: `Optimize this Apache NiFi flow (fewer processors where possible, record-based processors instead of split/merge, sensible scheduling and concurrent tasks, parameters instead of repeated values) without changing what it does.\n${reply}`,
        errors: `Add proper error handling to this Apache NiFi flow: every failure must reach a handler (log, mark with attributes, put somewhere it can be inspected or replayed), retries with a limit where they make sense, nothing terminated silently.\n${reply}`,
      }
    : {
        edit: `Modifica questo flusso Apache NiFi così: ${request.trim() || '(scrivi qui la modifica)'}\n${reply}`,
        document:
          'Scrivi la documentazione di questo flusso Apache NiFi per un collega che dovrà mantenerlo: scopo, ingressi e uscite, passo per passo (nome di ogni processor e cosa fa), gestione degli errori, parametri e servizi usati, punti di attenzione. Usa il Markdown. Non restituire il JSON.',
        review:
          'Analizza questo flusso Apache NiFi ed elenca i problemi, dal più grave, ognuno con l\'id del componente e la correzione: code senza back pressure, failure terminate in silenzio (auto-terminate sulle failure), retry infiniti senza penalità o limite, relationship lasciate scollegate, valori fissi che dovrebbero essere parametri, scheduling sbagliato, gestione errori mancante, problemi di sicurezza. Non restituire il JSON.',
        optimize: `Ottimizza questo flusso Apache NiFi (meno processor dove si può, processor a record invece di split/merge, scheduling e concurrent tasks sensati, parametri invece di valori ripetuti) senza cambiare quello che fa.\n${reply}`,
        errors: `Aggiungi una gestione degli errori fatta bene a questo flusso Apache NiFi: ogni failure deve arrivare a un gestore (log, attributi che spiegano l'errore, un posto dove ispezionarla o rimandarla), retry con un limite dove ha senso, niente terminato in silenzio.\n${reply}`,
      };
  return `${head[kind]}\n\n\`\`\`json\n${docText}\n\`\`\`\n`;
}

/** La risposta contiene un documento da importare? (per "documenta" e "trova problemi" no). */
export const promptExpectsJson = (k: PromptKind) => k === 'edit' || k === 'optimize' || k === 'errors';
