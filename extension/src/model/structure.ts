// Modello della bozza di flusso usata da Processor X (Structure e Life).
// Una catena è una lista di nodi: ogni nodo passa al successivo con le sue relationship "principali".
// Un processor può aprire rami (altre relationship -> altra catena) e i nodi possono stare in un process group.
// Uno scope (la bozza o un gruppo) può avere più ingressi: la catena principale più le "lane".
// La bozza può essere legata a componenti NiFi già esistenti (bindings): così si modificano flussi veri.

import type { CatalogLike } from '../nifi/catalog.ts';
import type { TypeRef } from '../nifi/types.ts';
import { tr } from '../i18n/i18n.ts';

export type Uid = string;

/** Cosa fare con una relationship che non è né principale né un ramo. */
export type RelAction =
  | { kind: 'terminate' } // auto-terminate
  | { kind: 'self' } // loop sullo stesso processor (tipico per retry)
  | { kind: 'next' } // va dove va il flusso principale
  | { kind: 'open' } // lasciata scollegata (il processor resta invalido finché non la colleghi)
  | { kind: 'sink'; sinkId: string } // verso un gestore (vedi Sink)
  | { kind: 'link'; uid: Uid } // verso un nodo che sta altrove nella bozza (flussi che si ricongiungono)
  | { kind: 'keep' }; // gestita fuori da StraNiFi: non la tocchiamo

export type HandlerSpec =
  | { kind: 'funnel' }
  | { kind: 'processor'; ref: TypeRef; properties: Record<string, string> };

/** Come una tappa di un gestore si divide tra i processor che lo usano. */
export type Grouping = 'shared' | 'individual' | 'custom';

export interface SinkGroup {
  id: string;
  name: string;
}

/**
 * Una tappa di un gestore: un componente (funnel o processor) ripetuto secondo il raggruppamento.
 * shared: uno solo per process group, raccoglie tutto ("a fattor comune").
 * individual: uno per ogni processor che lo usa (stesso tipo e stesse property, con segnaposto).
 * custom: uno per gruppo (A, B, ...): ogni processor sceglie il suo gruppo.
 * Una tappa non può separare quello che la precedente ha già unito: in quel caso eredita i gruppi di prima.
 * Segnaposto nelle property: {{processor}} {{relationship}} {{sink}} {{group}}
 */
export interface SinkStage {
  id: string;
  /** Nome dei componenti delle tappe dopo la prima (la prima usa il nome del gestore). */
  name?: string;
  handler: HandlerSpec;
  grouping: Grouping;
  groups?: SinkGroup[];
  /** custom: uid del processor -> id del gruppo (chi non c'è sta nel primo gruppo). */
  assign?: Record<Uid, string>;
  /** Relationship che passano alla tappa dopo (default: la principale del tipo); le altre vengono terminate. */
  forward?: string[];
}

/**
 * Gestore delle relationship "di servizio" (failure, no retry, ...): una o più tappe in fila,
 * es. UpdateAttribute (uno per processor) → PutDatabaseRecord (uno per tutti).
 */
export interface Sink {
  id: string;
  name: string;
  stages: SinkStage[];
  /** Dopo l'ultima tappa prosegue verso questo punto (es. una porta di uscita del gruppo), dove esiste. */
  goto?: Uid;
}

/** Porte del process group legato (il livello più alto della bozza), lette dall'import. */
export interface RootPorts {
  /** Porta di ingresso da cui parte la catena principale. */
  in?: string;
  /** Porte di uscita: si raggiungono con un "vai a" (anche dai gestori). */
  outs?: GroupExit[];
}

/** Uid finto del livello più alto, per le chiavi delle sue porte (come per un process group). */
export const ROOT = 'root';

/** Regola globale: pattern sul nome della relationship (case-insensitive, * jolly) -> azione. */
export interface RelRule {
  id: string;
  pattern: string;
  action: RelAction;
}

export interface Branch {
  uid: Uid;
  rels: string[];
  chain: FlowNode[];
  /**
   * Uscita in più: riceve una copia dei flowfile di queste relationship, che vanno anche altrove
   * (NiFi clona il flowfile su ogni connessione). Per un funnel le relationship non contano.
   */
  copy?: boolean;
}

/** Ingresso aggiuntivo di uno scope: una catena che parte senza nessuno davanti. */
export interface Lane {
  uid: Uid;
  chain: FlowNode[];
  /** Solo dentro un gruppo: la catena parte da una porta di ingresso in più, con questo nome. */
  port?: string;
}

/** Porta di uscita in più di un process group: dentro ci si arriva con un "vai a", fuori prosegue verso goto. */
export interface GroupExit {
  uid: Uid;
  name: string;
  goto?: Uid;
}

export interface Scheduling {
  strategy: string; // TIMER_DRIVEN | CRON_DRIVEN | EVENT_DRIVEN | PRIMARY_NODE_ONLY (1.x vecchie)
  period: string;
  concurrentTasks: number;
}

export interface ProcessorNode {
  uid: Uid;
  kind: 'processor';
  name: string;
  ref: TypeRef;
  /** Relationship che proseguono verso il nodo successivo della catena. */
  mainRels: string[];
  /** Relationship dinamiche aggiunte dall'utente (es. RouteOnAttribute). */
  extraRels: string[];
  /** Eccezioni per questo processor rispetto alle regole globali. */
  overrides: Record<string, RelAction>;
  branches: Branch[];
  /** Valori impostati (quelli non indicati restano al default di NiFi). */
  properties: Record<string, string>;
  /** Property modificate in StraNiFi dall'ultima sincronizzazione: solo queste vengono scritte su NiFi. */
  touched?: string[];
  scheduling?: Scheduling;
  schedulingTouched?: boolean;
  /** Dati di comodo per gli editor di Life (payload di esempio, ecc.). */
  meta?: Record<string, string>;
}

export interface FunnelNode {
  uid: Uid;
  kind: 'funnel';
  name: string;
  /** Se è l'ultimo della catena: prosegue verso questo nodo invece di finire. */
  goto?: Uid;
  /** Uscite in più, oltre alla catena: ognuna riceve una copia di tutto. */
  branches?: Branch[];
}

export interface GroupNode {
  uid: Uid;
  kind: 'group';
  name: string;
  chain: FlowNode[];
  lanes: Lane[];
  goto?: Uid;
  /** Porte di uscita in più (oltre a "out", che chiude la catena principale). */
  outs?: GroupExit[];
  /** Impostazioni del process group (pannello "Configure" di NiFi), lette dall'import o scritte in Life. */
  settings?: GroupSettings;
  /** Impostazioni cambiate in StraNiFi: solo queste si scrivono su un gruppo che esiste già. */
  settingsTouched?: GroupSettingKey[];
}

/**
 * Impostazioni di un process group. Un campo assente non è stato letto (o non esiste in questa versione di NiFi)
 * e non si scrive.
 */
export interface GroupSettings {
  comments?: string;
  /** null = nessun parameter context. */
  parameterContext?: { id: string; name: string } | null;
  /** UNBOUNDED | SINGLE_FLOWFILE_PER_NODE | SINGLE_BATCH_PER_NODE (NiFi 1.12+). */
  flowfileConcurrency?: string;
  /** STREAM_WHEN_AVAILABLE | BATCH_OUTPUT (NiFi 1.12+). */
  flowfileOutboundPolicy?: string;
  /** Valori predefiniti delle code nuove del gruppo (NiFi 1.16+). */
  defaultFlowFileExpiration?: string;
  defaultBackPressureObjectThreshold?: number;
  defaultBackPressureDataSizeThreshold?: string;
  /** Suffisso del file di log dedicato al gruppo (NiFi 1.15+). */
  logFileSuffix?: string;
  /** NiFi 2.x: INHERITED | STANDARD | STATELESS, con i limiti del motore stateless. */
  executionEngine?: string;
  maxConcurrentTasks?: number;
  statelessFlowTimeout?: string;
}

export type GroupSettingKey = keyof GroupSettings;
export const GROUP_SETTING_KEYS: GroupSettingKey[] = [
  'comments',
  'parameterContext',
  'flowfileConcurrency',
  'flowfileOutboundPolicy',
  'defaultFlowFileExpiration',
  'defaultBackPressureObjectThreshold',
  'defaultBackPressureDataSizeThreshold',
  'logFileSuffix',
  'executionEngine',
  'maxConcurrentTasks',
  'statelessFlowTimeout',
];

/** Nomi delle impostazioni di un process group, come nel pannello "Configure" di NiFi (per l'anteprima). */
export const GROUP_SETTING_LABEL: Record<GroupSettingKey, string> = {
  comments: 'commenti',
  parameterContext: 'parameter context',
  flowfileConcurrency: 'FlowFile concurrency',
  flowfileOutboundPolicy: 'outbound policy',
  defaultFlowFileExpiration: 'scadenza predefinita delle code',
  defaultBackPressureObjectThreshold: 'soglia predefinita (flowfile)',
  defaultBackPressureDataSizeThreshold: 'soglia predefinita (dimensione)',
  logFileSuffix: 'suffisso del file di log',
  executionEngine: 'motore di esecuzione',
  maxConcurrentTasks: 'task concorrenti (stateless)',
  statelessFlowTimeout: 'timeout (stateless)',
};

/** Testo da mostrare per il valore di un'impostazione (anteprima delle modifiche). */
export function groupSettingText(k: GroupSettingKey, v: GroupSettings[GroupSettingKey]): string {
  if (k === 'parameterContext') return v ? (v as { name: string }).name : 'nessuno';
  return v === undefined || v === '' ? '—' : String(v);
}

export type FlowNode = ProcessorNode | FunnelNode | GroupNode;

/** Cosa succede alla fine di una catena (dopo l'ultimo nodo o dove c'è il "+"). */
export type EndOfChain = 'funnel' | 'terminate' | 'open';

// ---------------------------------------------------------------- Boring stuff

/** Valore di property che punta a un controller service della bozza (sostituito con l'id NiFi alla sincronizzazione). */
export const SERVICE_REF = '@@stranifi:service:';
export const serviceRef = (uid: Uid) => SERVICE_REF + uid;
export const serviceRefUid = (v: string | undefined) => (v?.startsWith(SERVICE_REF) ? v.slice(SERVICE_REF.length) : undefined);

/** Qualcosa con property modificabili (processor o controller service). */
export interface PropsHolder {
  properties: Record<string, string>;
  touched?: string[];
}

export interface ServiceNode extends PropsHolder {
  uid: Uid;
  name: string;
  ref: TypeRef;
  /** Attivarlo dopo la sincronizzazione (se false non viene né attivato né disattivato). */
  enable: boolean;
  /**
   * Servizio di un process group superiore, aggiunto alla bozza per modificarlo: si aggiorna, ma non si crea
   * né si elimina mai da qui. Il valore è il nome del gruppo in cui vive.
   */
  inherited?: string;
}

/** Variabile del variable registry di NiFi 1.x (la 2.x non le ha più: ci sono i parametri). */
export interface VarDef {
  name: string;
  value: string;
  /** Modificata in StraNiFi dall'ultima sincronizzazione. */
  touched?: boolean;
}

export interface Variables {
  vars: VarDef[];
  /** Variabili tolte dalla bozza, da togliere anche su NiFi. */
  removed: string[];
}

export interface ParamDef {
  name: string;
  value: string;
  sensitive: boolean;
  description?: string;
  /** Modificato in StraNiFi dall'ultima sincronizzazione. */
  touched?: boolean;
}

export interface Parameters {
  /** Nome del parameter context (nuovo, o esistente con questo nome). */
  contextName: string;
  params: ParamDef[];
  /** Parametri tolti dalla bozza, da togliere anche su NiFi. */
  removed: string[];
}

export type LoadBalance = 'DO_NOT_LOAD_BALANCE' | 'ROUND_ROBIN' | 'PARTITION_BY_ATTRIBUTE' | 'SINGLE_NODE';
export type Compression = 'DO_NOT_COMPRESS' | 'COMPRESS_ATTRIBUTES_ONLY' | 'COMPRESS_ATTRIBUTES_AND_CONTENT';

/** Impostazioni di una coda: i campi assenti restano come sono su NiFi (o al default di NiFi). */
export interface QueueSettings {
  loadBalance?: LoadBalance;
  partitionAttribute?: string;
  compression?: Compression;
  prioritizers?: string[];
  objectThreshold?: number;
  sizeThreshold?: string;
  expiration?: string;
}

export interface Queues {
  defaults: QueueSettings;
  /** Per connessione (chiave "conn:a->b" del piano). */
  overrides: Record<string, QueueSettings>;
}

export interface DraftTarget {
  /** Process group NiFi che corrisponde alla radice della bozza. */
  groupId: string;
  name: string;
  nifiVersion: string;
  /** Import parziale: id dei componenti scelti sul canvas (per "Ricarica da NiFi"). */
  only?: string[];
}

/**
 * Il process group che contiene il flusso: quello legato, quello corrente se si crea senza contenitore, oppure il
 * gruppo nuovo creato col nome del flusso. Non è un nodo della bozza: si configura solo da Life.
 */
export interface HomeGroup {
  /** Nome attuale su NiFi (o quello scelto, se nameTouched). */
  name?: string;
  nameTouched?: boolean;
  settings?: GroupSettings;
  settingsTouched?: GroupSettingKey[];
}

/** Valore di focus di Life per il process group del flusso. */
export const HOME = '@home';

export interface StructureDraft {
  schema: 2;
  name: string;
  /** Solo alla prima creazione: crea tutto dentro un nuovo process group col nome del flusso. */
  wrapInGroup: boolean;
  chain: FlowNode[];
  lanes: Lane[];
  /** Porte del process group legato (solo da un import): ingresso della catena, uscite raggiungibili con "vai a". */
  ports?: RootPorts;
  sinks: Sink[];
  rules: RelRule[];
  endOfChain: EndOfChain;
  /** Riallinea i componenti esistenti a ogni sincronizzazione. */
  relayout: boolean;
  /** Presente quando la bozza è legata a un flusso su NiFi. */
  target?: DraftTarget;
  /** Il process group del flusso (quello in cui si sta): nome e impostazioni cambiati in Life. */
  home?: HomeGroup;
  /** chiave del componente nel piano (uid del nodo, gestori, porte, "conn:a->b", "svc:uid", "params") -> id NiFi */
  bindings: Record<string, string>;
  services: ServiceNode[];
  parameters: Parameters;
  queues: Queues;
  /** Solo NiFi 1.x: variabili del process group del flusso. */
  variables?: Variables;
  /** nifAI: id brevi del formato per l'AI (vedi ai-format.ts). */
  ai?: {
    /** Lega gli id brevi a questa bozza: un documento con un altro token non tocca i componenti esistenti. */
    token: string;
    /** id breve (p1, g1, s1, …) → uid nella bozza. */
    ids: Record<string, Uid>;
    /** Segnaposto dell'anonimizzazione (HOST_1, VALUE_1, …) → valore vero, per rimetterli al ritorno. */
    anon?: Record<string, string>;
  };
}

export const newId = () => Math.random().toString(36).slice(2, 10);

export const LOG_ATTRIBUTE = 'org.apache.nifi.processors.standard.LogAttribute';

export function defaultDraft(): StructureDraft {
  return {
    schema: 2,
    name: tr('Nuovo flusso'), // nella lingua scelta: è il nome che finirà su NiFi
    wrapInGroup: true,
    chain: [],
    lanes: [],
    endOfChain: 'funnel',
    relayout: true,
    bindings: {},
    services: [],
    parameters: { contextName: '', params: [], removed: [] },
    queues: { defaults: {}, overrides: {} },
    sinks: [
      {
        id: 'errors',
        name: tr('Errori'),
        stages: [{ id: 's1', grouping: 'shared', handler: { kind: 'processor', ref: { type: LOG_ATTRIBUTE }, properties: { 'Log Level': 'warn' } } }],
      },
    ],
    rules: [
      { id: newId(), pattern: '*failure*', action: { kind: 'sink', sinkId: 'errors' } },
      { id: newId(), pattern: 'no retry', action: { kind: 'sink', sinkId: 'errors' } },
      { id: newId(), pattern: 'invalid', action: { kind: 'sink', sinkId: 'errors' } },
      { id: newId(), pattern: 'timeout', action: { kind: 'sink', sinkId: 'errors' } },
      { id: newId(), pattern: 'retry', action: { kind: 'self' } },
      { id: newId(), pattern: '*', action: { kind: 'terminate' } },
    ],
  };
}

/** Aggiorna bozze salvate con versioni precedenti del modello. */
export function migrateDraft(raw: any): StructureDraft | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  if (raw.schema === 2) return fillBoring(raw);
  if (raw.schema !== 1) return undefined;
  const d = { ...raw, schema: 2, lanes: [], relayout: true, bindings: {} } as StructureDraft & { applied?: any };
  const fixGroups = (chain: any[]) => {
    for (const n of chain) {
      if (n.kind === 'group') {
        n.lanes ??= [];
        fixGroups(n.chain);
      }
      if (n.kind === 'processor') for (const b of n.branches) fixGroups(b.chain);
    }
  };
  fixGroups(d.chain);
  if (d.applied) {
    const { __wrapper, ...ids } = d.applied.ids ?? {};
    d.bindings = ids;
    d.target = { groupId: d.applied.rootGroupId, name: d.name, nifiVersion: d.applied.nifiVersion };
    delete d.applied;
  }
  return fillBoring(d);
}

/** Bozze salvate prima di Boring stuff: aggiunge i campi mancanti. */
function fillBoring(d: any): StructureDraft {
  d.services ??= [];
  d.parameters ??= { contextName: '', params: [], removed: [] };
  d.queues ??= { defaults: {}, overrides: {} };
  // Gestori di una sola tappa (mode + handler) -> tappe.
  for (const sk of d.sinks ?? []) {
    if (sk.stages) continue;
    sk.stages = [{ id: 's1', grouping: sk.mode ?? 'shared', handler: sk.handler ?? { kind: 'funnel' } }];
    delete sk.mode;
    delete sk.handler;
  }
  return d as StructureDraft;
}

/** Dopo una sincronizzazione riuscita: niente risulta più "da applicare". */
export function markDelivered(draft: StructureDraft) {
  walkDraft(draft, (n) => {
    if (n.kind === 'processor') {
      n.touched = [];
      n.schedulingTouched = false;
    }
    if (n.kind === 'group') delete n.settingsTouched;
  });
  if (draft.home) {
    delete draft.home.settingsTouched;
    delete draft.home.nameTouched;
  }
  for (const s of draft.services) s.touched = [];
  for (const p of draft.parameters.params) p.touched = false;
  draft.parameters.removed = [];
  if (draft.variables) {
    for (const v of draft.variables.vars) v.touched = false;
    draft.variables.removed = [];
  }
}

// ---------------------------------------------------------------- relationship

export const normalizeRel = (s: string) => s.trim().toLowerCase().replace(/[\s_.\-]+/g, ' ');

export function matchPattern(pattern: string, rel: string): boolean {
  const p = normalizeRel(pattern);
  const r = normalizeRel(rel);
  if (!p.includes('*')) return p === r;
  const re = new RegExp('^' + p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return re.test(r);
}

export function ruleFor(draft: Pick<StructureDraft, 'rules'>, rel: string): RelRule | undefined {
  return draft.rules.find((r) => matchPattern(r.pattern, rel));
}

/** Relationship principali di default: quelle che di solito "proseguono" il flusso. */
const MAIN_PRIORITY = ['success', 'response', 'matched', 'merged', 'splits', 'split', 'output', 'valid', 'found'];
const SERVICE_RELS = /failure|retry|invalid|timeout|original|unmatched|not found|no retry/;

export function pickMainRels(rels: string[]): string[] {
  for (const want of MAIN_PRIORITY) {
    const hit = rels.find((r) => normalizeRel(r) === want);
    if (hit) return [hit];
  }
  const fallback = rels.find((r) => !SERVICE_RELS.test(normalizeRel(r)));
  return fallback ? [fallback] : rels.slice(0, 1);
}

/** Priorità di una relationship come "principale" (più bassa = più principale). */
export function mainPriority(rel: string): number {
  const i = MAIN_PRIORITY.indexOf(normalizeRel(rel));
  if (i >= 0) return i;
  return SERVICE_RELS.test(normalizeRel(rel)) ? 100 : 50;
}

/** Tutte le relationship di un processor: quelle del tipo più quelle dinamiche aggiunte. */
export function relsOf(node: ProcessorNode, catalog: CatalogLike): string[] {
  const def = catalog.processor(node.ref);
  const base = def?.relationships.map((r) => r.name) ?? [];
  return [...base, ...node.extraRels.filter((r) => !base.includes(r))];
}

export type Resolution =
  | { kind: 'main' }
  | { kind: 'branch'; branch: Branch }
  | { kind: 'action'; action: RelAction; source: 'override' | 'rule' | 'default'; rule?: RelRule };

export function resolveRel(draft: Pick<StructureDraft, 'rules'>, node: ProcessorNode, rel: string): Resolution {
  if (node.mainRels.includes(rel)) return { kind: 'main' };
  const branch = node.branches.find((b) => !b.copy && b.rels.includes(rel));
  if (branch) return { kind: 'branch', branch };
  const ov = node.overrides[rel];
  if (ov) return { kind: 'action', action: ov, source: 'override' };
  const rule = ruleFor(draft, rel);
  if (rule) return { kind: 'action', action: rule.action, source: 'rule', rule };
  return { kind: 'action', action: { kind: 'terminate' }, source: 'default' };
}

/**
 * Processor che RouteOnAttribute & co.: ogni relationship dinamica nasce da una property con lo stesso nome.
 * Mettiamo un'espressione segnaposto (sempre falsa) che "Life" sostituirà con quella vera.
 */
export const DYNAMIC_REL_FROM_PROPERTY = new Set([
  'org.apache.nifi.processors.standard.RouteOnAttribute',
  'org.apache.nifi.processors.standard.RouteOnContent',
  'org.apache.nifi.processors.standard.RouteText',
]);
export const DYNAMIC_REL_PLACEHOLDER = "${literal('stranifi'):equals('da configurare')}";

// ---------------------------------------------------------------- navigazione

export interface Location {
  chain: FlowNode[];
  index: number;
  node: FlowNode;
}

/** Catene figlie di un nodo: rami di un processor o di un funnel, catena e lane di un gruppo. */
export function childChains(node: FlowNode): FlowNode[][] {
  if (node.kind === 'group') return [node.chain, ...node.lanes.map((l) => l.chain)];
  return (node.branches ?? []).map((b) => b.chain);
}

/** Rami di un nodo (processor o funnel). */
export const branchesOf = (node: FlowNode): Branch[] => (node.kind === 'group' ? [] : (node.branches ?? []));

export const rootChains = (draft: Pick<StructureDraft, 'chain' | 'lanes'>) => [draft.chain, ...draft.lanes.map((l) => l.chain)];

function findIn(chains: FlowNode[][], uid: Uid): Location | undefined {
  for (const chain of chains) {
    for (let i = 0; i < chain.length; i++) {
      const node = chain[i];
      if (node.uid === uid) return { chain, index: i, node };
      const hit = findIn(childChains(node), uid);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function findNode(draft: Pick<StructureDraft, 'chain' | 'lanes'>, uid: Uid): Location | undefined {
  return findIn(rootChains(draft), uid);
}

export function walk(chain: FlowNode[], fn: (node: FlowNode) => void) {
  for (const node of chain) {
    fn(node);
    for (const c of childChains(node)) walk(c, fn);
  }
}

export function walkDraft(draft: Pick<StructureDraft, 'chain' | 'lanes'>, fn: (node: FlowNode) => void) {
  for (const c of rootChains(draft)) walk(c, fn);
}

/** Processor della bozza nell'ordine in cui si leggono (catena, rami, gruppi, lane). */
export function processorsInOrder(draft: Pick<StructureDraft, 'chain' | 'lanes'>): ProcessorNode[] {
  const out: ProcessorNode[] = [];
  walkDraft(draft, (n) => n.kind === 'processor' && out.push(n));
  return out;
}

/** Trova la catena con quell'id: 'root', uid di un ramo, di una lane o di un gruppo. */
export function findChain(draft: StructureDraft, chainId: string): FlowNode[] | undefined {
  if (chainId === 'root') return draft.chain;
  const lane = draft.lanes.find((l) => l.uid === chainId);
  if (lane) return lane.chain;
  let found: FlowNode[] | undefined;
  walkDraft(draft, (node) => {
    if (found) return;
    if (node.kind === 'group') {
      if (node.uid === chainId) found = node.chain;
      const l = node.lanes.find((x) => x.uid === chainId);
      if (l) found = l.chain;
    }
    const b = branchesOf(node).find((x) => x.uid === chainId);
    if (b) found = b.chain;
  });
  return found;
}

/**
 * Punti raggiungibili con un "vai a": i nodi, le porte di ingresso in più dei gruppi (dallo scope che contiene il gruppo)
 * e le porte di uscita in più (da dentro il gruppo).
 */
export interface LinkPoint {
  uid: Uid;
  name: string;
  scope: string;
  kind: 'node' | 'in-port' | 'out-port';
  node?: FlowNode;
  /** Gruppo a cui appartiene la porta (uid ROOT per le porte del livello più alto). */
  group?: Pick<GroupNode, 'uid' | 'name'>;
}

export const lanePortKey = (g: Pick<GroupNode, 'uid'>, lane: Pick<Lane, 'uid'>) => `${g.uid}:in:${lane.uid}`;
export const exitPortKey = (g: Pick<GroupNode, 'uid'>, x: Pick<GroupExit, 'uid'>) => `${g.uid}:out:${x.uid}`;

type LinkDraft = Pick<StructureDraft, 'chain' | 'lanes'> & Partial<Pick<StructureDraft, 'ports'>>;

export function linkPoints(draft: LinkDraft): LinkPoint[] {
  const out: LinkPoint[] = [];
  for (const x of draft.ports?.outs ?? []) out.push({ uid: x.uid, name: `porta ${x.name}`, scope: '', kind: 'out-port', group: { uid: ROOT, name: '' } });
  const index = (chains: FlowNode[][], scope: string) => {
    for (const chain of chains)
      for (const n of chain) {
        out.push({ uid: n.uid, name: n.name, scope, kind: 'node', node: n });
        if (n.kind === 'group') {
          for (const l of n.lanes) if (l.port !== undefined) out.push({ uid: l.uid, name: `${n.name} › ${l.port}`, scope, kind: 'in-port', group: n });
          for (const x of n.outs ?? []) out.push({ uid: x.uid, name: `porta ${x.name}`, scope: n.uid, kind: 'out-port', group: n });
          index([n.chain, ...n.lanes.map((l) => l.chain)], n.uid);
        } else index(branchesOf(n).map((b) => b.chain), scope);
      }
  };
  index(rootChains(draft), '');
  return out;
}

/** Nome da mostrare per il bersaglio di un "vai a" (nodo o porta). */
export function linkName(draft: LinkDraft, uid: Uid): string | undefined {
  return linkPoints(draft).find((p) => p.uid === uid)?.name;
}

/** Scope di ogni nodo: '' per la radice, uid del gruppo per i nodi dentro un gruppo. */
export function nodeScopes(draft: Pick<StructureDraft, 'chain' | 'lanes'>): Map<Uid, string> {
  const out = new Map<Uid, string>();
  const index = (chains: FlowNode[][], scope: string) => {
    for (const chain of chains)
      for (const n of chain) {
        out.set(n.uid, scope);
        if (n.kind === 'group') index([n.chain, ...n.lanes.map((l) => l.chain)], n.uid);
        else index(branchesOf(n).map((b) => b.chain), scope);
      }
  };
  index(rootChains(draft), '');
  return out;
}

export function countNodes(draft: Pick<StructureDraft, 'chain' | 'lanes'>) {
  let n = 0;
  walkDraft(draft, (node) => node.kind === 'processor' && n++);
  return n;
}

// ---------------------------------------------------------------- operazioni

export function newProcessorNode(ref: TypeRef, rels: string[], name: string): ProcessorNode {
  return {
    uid: newId(),
    kind: 'processor',
    name,
    ref,
    mainRels: pickMainRels(rels),
    extraRels: [],
    overrides: {},
    branches: [],
    properties: {},
  };
}

export function newGroupNode(name: string, chain: FlowNode[] = []): GroupNode {
  return { uid: newId(), kind: 'group', name, chain, lanes: [] };
}

/** Nome unico nella bozza: "UpdateAttribute", "UpdateAttribute 2", ... */
export function uniqueName(draft: StructureDraft, base: string): string {
  const names = new Set<string>();
  walkDraft(draft, (n) => names.add(n.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

/** Toglie i riferimenti "vai a" verso nodi che non esistono più. */
export function dropDanglingLinks(draft: StructureDraft) {
  const alive = new Set(linkPoints(draft).map((p) => p.uid));
  walkDraft(draft, (n) => {
    if (n.kind === 'processor') {
      for (const [rel, a] of Object.entries(n.overrides)) if (a.kind === 'link' && !alive.has(a.uid)) delete n.overrides[rel];
    } else if (n.goto && !alive.has(n.goto)) delete n.goto;
    if (n.kind === 'group') for (const x of n.outs ?? []) if (x.goto && !alive.has(x.goto)) delete x.goto;
  });
  for (const s of draft.sinks) if (s.goto && !alive.has(s.goto)) delete s.goto;
}

export function removeNode(draft: StructureDraft, uid: Uid) {
  const loc = findNode(draft, uid);
  if (!loc) return;
  loc.chain.splice(loc.index, 1);
  // Una lane rimasta vuota sparisce (non quelle che partono da una porta del gruppo).
  draft.lanes = draft.lanes.filter((l) => l.chain.length);
  walkDraft(draft, (n) => n.kind === 'group' && (n.lanes = n.lanes.filter((l) => l.chain.length || l.port !== undefined)));
  dropDanglingLinks(draft);
}

export function moveNode(draft: StructureDraft, uid: Uid, delta: -1 | 1) {
  const loc = findNode(draft, uid);
  if (!loc) return;
  const j = loc.index + delta;
  if (j < 0 || j >= loc.chain.length) return;
  [loc.chain[loc.index], loc.chain[j]] = [loc.chain[j], loc.chain[loc.index]];
}

/** Raggruppa nodi consecutivi della stessa catena in un process group. */
export function groupNodes(draft: StructureDraft, uids: Uid[], name: string): string | undefined {
  const locs = uids.map((u) => findNode(draft, u)).filter((l): l is Location => !!l);
  if (!locs.length || locs.some((l) => l.chain !== locs[0].chain)) return 'I nodi devono stare nella stessa catena.';
  const idx = locs.map((l) => l.index).sort((a, b) => a - b);
  if (idx[idx.length - 1] - idx[0] !== idx.length - 1) return 'I nodi devono essere consecutivi.';
  const chain = locs[0].chain;
  const moved = chain.splice(idx[0], idx.length);
  chain.splice(idx[0], 0, newGroupNode(name, moved));
  return undefined;
}

export function ungroup(draft: StructureDraft, uid: Uid) {
  const loc = findNode(draft, uid);
  if (!loc || loc.node.kind !== 'group') return;
  loc.chain.splice(loc.index, 1, ...loc.node.chain);
  // Le lane interne diventano lane dello scope che conteneva il gruppo (se è la radice) o si perdono in coda.
  // Le porte in più spariscono con il gruppo: i "vai a" verso di loro vengono tolti.
  const lanes = loc.node.lanes.filter((l) => l.chain.length).map((l) => ({ uid: l.uid, chain: l.chain }));
  if (rootChains(draft).includes(loc.chain)) draft.lanes.push(...lanes);
  dropDanglingLinks(draft);
}

/** Assegna una relationship: principale, a un ramo (esistente o nuovo), alla regola globale o a un'azione. */
export function setRelTarget(
  node: ProcessorNode,
  rel: string,
  target: { kind: 'main' } | { kind: 'branch'; branchUid: Uid | 'new' } | { kind: 'rule' } | { kind: 'action'; action: RelAction },
) {
  node.mainRels = node.mainRels.filter((r) => r !== rel);
  // Le uscite in più (copie) restano: cambia solo la destinazione principale della relationship.
  for (const b of node.branches) if (!b.copy) b.rels = b.rels.filter((r) => r !== rel);
  delete node.overrides[rel];
  // Un ramo rimasto senza relationship e senza nodi non serve più.
  node.branches = node.branches.filter((b) => b.rels.length || b.chain.length);

  if (target.kind === 'main') node.mainRels.push(rel);
  else if (target.kind === 'branch') {
    if (target.branchUid === 'new') node.branches.push({ uid: newId(), rels: [rel], chain: [] });
    else node.branches.find((b) => b.uid === target.branchUid)?.rels.push(rel);
  } else if (target.kind === 'action') node.overrides[rel] = target.action;
}

/** Un ramo rimasto senza relationship ma con dei nodi (es. dopo aver tolto la regola che lo apriva). */
export const orphanBranch = (node: ProcessorNode): Branch | undefined => node.branches.find((b) => !b.copy && !b.rels.length && b.chain.length);

/** Una relationship nuova va nel ramo rimasto senza relationship, se c'è; altrimenti apre un ramo nuovo. */
export const newRelBranch = (node: ProcessorNode) => ({ kind: 'branch' as const, branchUid: orphanBranch(node)?.uid ?? ('new' as const) });

/** Aggiunge o toglie una relationship da un ramo (dal menu sull'etichetta del ramo, in Structure). */
export function toggleBranchRel(node: ProcessorNode, branchUid: Uid, rel: string, on: boolean) {
  const b = node.branches.find((x) => x.uid === branchUid);
  if (!b) return;
  if (b.copy) {
    // Le uscite in più ricevono una copia: la relationship resta anche dov'era.
    b.rels = on ? [...new Set([...b.rels, rel])] : b.rels.filter((r) => r !== rel);
    return;
  }
  setRelTarget(node, rel, on ? { kind: 'branch', branchUid } : { kind: 'rule' });
}

/** Segna property come modificate (verranno scritte alla prossima sincronizzazione). */
export function touchProps(node: PropsHolder, ...keys: string[]) {
  const set = new Set(node.touched ?? []);
  for (const k of keys) set.add(k);
  node.touched = [...set];
}

export function setProp(node: PropsHolder, key: string, value: string | undefined) {
  if (value === undefined) delete node.properties[key];
  else node.properties[key] = value;
  touchProps(node, key);
}

/** Uscita in più: una copia dei flowfile (di quella relationship, per un processor) va in un nuovo ramo. */
export function addCopyBranch(node: ProcessorNode | FunnelNode, rel?: string): Branch {
  const b: Branch = { uid: newId(), rels: node.kind === 'processor' && rel ? [rel] : [], chain: [], copy: true };
  if (node.kind === 'processor') node.branches.push(b);
  else (node.branches ??= []).push(b);
  return b;
}

/** Toglie un ramo (con tutto quello che contiene). */
export function removeBranch(draft: StructureDraft, ownerUid: Uid, branchUid: Uid) {
  const n = findNode(draft, ownerUid)?.node;
  if (!n || n.kind === 'group') return;
  if (n.kind === 'processor') n.branches = n.branches.filter((b) => b.uid !== branchUid);
  else n.branches = (n.branches ?? []).filter((b) => b.uid !== branchUid);
  dropDanglingLinks(draft);
}

const sameAction = (a: RelAction, b: RelAction) => JSON.stringify(a) === JSON.stringify(b);

/** Toglie le eccezioni che coincidono con la regola globale: quei processor "aderiscono" alla regola. */
export function dropRedundantOverrides(draft: StructureDraft, catalog: CatalogLike) {
  walkDraft(draft, (n) => {
    if (n.kind !== 'processor') return;
    for (const [rel, a] of Object.entries(n.overrides)) {
      if (!relsOf(n, catalog).includes(rel)) continue;
      const rule = ruleFor(draft, rel);
      if (rule && sameAction(rule.action, a)) delete n.overrides[rel];
    }
  });
}

/** Una relationship gestita da una regola (non principale, non in un ramo). */
export interface RuleUser {
  node: ProcessorNode;
  rel: string;
  /** Segue la regola (nessuna eccezione). */
  follows: boolean;
  override?: RelAction;
}

/** Per ogni regola: le relationship dei processor che le corrispondono, con chi la segue e chi fa eccezione. */
export function ruleUsers(draft: StructureDraft, catalog: CatalogLike): Map<string, RuleUser[]> {
  const out = new Map<string, RuleUser[]>(draft.rules.map((r) => [r.id, []]));
  walkDraft(draft, (n) => {
    if (n.kind !== 'processor') return;
    for (const rel of relsOf(n, catalog)) {
      if (n.mainRels.includes(rel) || n.branches.some((b) => !b.copy && b.rels.includes(rel))) continue;
      const rule = ruleFor(draft, rel);
      if (!rule) continue;
      const ov = n.overrides[rel];
      out.get(rule.id)!.push({ node: n, rel, follows: !ov, override: ov });
    }
  });
  return out;
}
