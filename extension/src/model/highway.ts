// Highway: modello dei test (senza NiFi). Grafo di un process group, percorso scelto, uscite da catturare,
// flowfile di esempio, output atteso e confronto con quello ottenuto.

import type { CatalogLike, PropDesc } from '../nifi/catalog.ts';
import type { Snapshot, SnapComponent } from '../nifi/snapshot.ts';
import { shortType, type Position } from '../nifi/types.ts';

// ---------------------------------------------------------------- grafo

export interface HwNode {
  id: string;
  kind: SnapComponent['kind'];
  name: string;
  type?: string;
  position: Position;
  state?: string;
  /** Relationship del processor (tutte, anche quelle terminate). */
  rels: string[];
  autoTerminated: string[];
  /** Processor che non accetta ingressi (genera da solo i flowfile). */
  source: boolean;
  /** Nomi delle property dinamiche: spesso sono gli attributi che il processor scrive. */
  dynamicProps: string[];
  /** Per un sottogruppo: tipi dei processor che contiene (a ogni livello), se letti. */
  inner?: string[];
}

export interface HwEdge {
  id: string;
  from: string;
  /** '' se la destinazione non è nel gruppo (porta remota, gruppo superiore). */
  to: string;
  toName: string;
  rels: string[];
  /** Porta d'uscita del sottogruppo da cui parte la connessione. */
  fromPort?: string;
  queued: number;
  bends: Position[];
}

export interface HwGraph {
  groupId: string;
  name: string;
  nodes: HwNode[];
  edges: HwEdge[];
}

/** Componenti che si possono copiare nel gruppo di test. */
export const testable = (n: HwNode) => n.kind === 'processor' || n.kind === 'funnel' || n.kind === 'group';

function innerTypes(snap: Snapshot): string[] {
  return [
    ...snap.components.flatMap((c) => (c.kind === 'processor' ? [c.type] : [])),
    ...Object.values(snap.children).flatMap(innerTypes),
  ];
}

export function graphOf(snap: Snapshot, catalog?: CatalogLike): HwGraph {
  const nodes: HwNode[] = snap.components.map((c) => {
    if (c.kind !== 'processor') {
      const child = c.kind === 'group' ? snap.children[c.id] : undefined;
      const inner = child ? innerTypes(child) : undefined;
      return { id: c.id, kind: c.kind, name: c.name, position: c.position, state: c.state, rels: [], autoTerminated: [], source: false, dynamicProps: [], inner };
    }
    const def = catalog?.processor({ type: c.type, bundle: c.bundle });
    const known = new Set((def?.propertyDescriptors ?? []).map((d) => d.name));
    return {
      id: c.id,
      kind: 'processor',
      name: c.name,
      type: c.type,
      position: c.position,
      state: c.state,
      rels: c.relationships.map((r) => r.name),
      autoTerminated: c.relationships.filter((r) => r.autoTerminate).map((r) => r.name),
      source: def?.inputRequirement === 'INPUT_FORBIDDEN',
      dynamicProps: def ? Object.keys(c.properties).filter((k) => !known.has(k)) : [],
    };
  });
  const ids = new Set(nodes.map((n) => n.id));
  // Gli estremi dentro un sottogruppo (le sue porte) diventano il sottogruppo stesso.
  const endpoint = (e: { id: string; groupId: string }) => (ids.has(e.id) ? e.id : ids.has(e.groupId) ? e.groupId : '');
  const edges: HwEdge[] = [];
  for (const c of snap.connections) {
    const from = endpoint(c.source);
    if (!from) continue;
    const to = endpoint(c.destination);
    edges.push({
      id: c.id,
      from,
      to,
      toName: (to && nodes.find((n) => n.id === to)?.name) || c.destination.name || '?',
      rels: c.rels,
      fromPort: from !== c.source.id ? c.source.name : undefined,
      queued: c.queued,
      bends: c.bends,
    });
  }
  return { groupId: snap.groupId, name: snap.name, nodes, edges };
}

// ---------------------------------------------------------------- percorso

export interface FlowSel {
  start?: string;
  ends: string[];
  excluded: string[];
}

/** Nodi del tratto da provare: raggiungibili dall'inizio senza passare dagli esclusi, fermandosi alle fini. */
export function pathOf(g: HwGraph, sel: FlowSel): Set<string> {
  const out = new Set<string>();
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const start = sel.start && byId.get(sel.start);
  if (!start || !testable(start)) return out;
  const excluded = new Set(sel.excluded);
  const ends = new Set(sel.ends);
  const todo = [start.id];
  while (todo.length) {
    const id = todo.shift()!;
    if (out.has(id)) continue;
    out.add(id);
    if (ends.has(id)) continue;
    for (const e of g.edges) {
      if (e.from !== id || !e.to || out.has(e.to) || excluded.has(e.to)) continue;
      const n = byId.get(e.to);
      // Un funnel senza connessioni in uscita è un "parcheggio": lì il tratto finisce.
      if (n && testable(n) && !(n.kind === 'funnel' && !g.edges.some((x) => x.from === n.id))) todo.push(e.to);
    }
  }
  return out;
}

/** Connessioni tra nodi del tratto: vengono copiate insieme ai nodi. */
export function internalEdges(g: HwGraph, included: Set<string>): HwEdge[] {
  return g.edges.filter((e) => included.has(e.from) && !!e.to && included.has(e.to));
}

export interface ExitDef {
  /** Stabile tra un test e l'altro: nodo|relationship (o nodo|porta). */
  key: string;
  nodeId: string;
  rel?: string;
  port?: string;
  label: string;
  /** Dove andrebbero i flowfile nel flusso vero. */
  to: string[];
  /** Relationship terminata automaticamente nel flusso vero. */
  terminated: boolean;
}

/** Punti in cui i flowfile lasciano il tratto: lì il test li cattura. */
export function exitsOf(g: HwGraph, included: Set<string>): ExitDef[] {
  const out: ExitDef[] = [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const id of included) {
    const n = byId.get(id);
    if (!n) continue;
    const mine = g.edges.filter((e) => e.from === n.id);
    if (n.kind === 'processor') {
      for (const rel of n.rels) {
        const dests = mine.filter((e) => e.rels.includes(rel));
        const outside = dests.filter((e) => !e.to || !included.has(e.to));
        if (dests.length && !outside.length) continue;
        if (!dests.length && !n.autoTerminated.includes(rel)) continue; // relationship scollegata: processor non valido
        out.push({
          key: `${n.id}|${rel}`,
          nodeId: n.id,
          rel,
          label: `${n.name} · ${rel}`,
          to: outside.map((e) => e.toName),
          terminated: !dests.length,
        });
      }
    } else {
      const byPort = new Map<string, HwEdge[]>();
      for (const e of mine) byPort.set(e.fromPort ?? '', [...(byPort.get(e.fromPort ?? '') ?? []), e]);
      for (const [port, list] of byPort) {
        const outside = list.filter((e) => !e.to || !included.has(e.to));
        if (!outside.length) continue;
        out.push({
          key: `${n.id}|${port}`,
          nodeId: n.id,
          port: port || undefined,
          label: n.kind === 'funnel' ? 'Funnel' : `${n.name}${port ? ' · ' + port : ''}`,
          to: outside.map((e) => e.toName),
          terminated: false,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- processor "pericolosi"

export type Risk = 'write' | 'consume';

/** Il test esegue davvero i processor: chi scrive o consuma su sistemi esterni lo fa anche nel test. */
export function riskOf(type?: string): Risk | undefined {
  if (!type) return undefined;
  const s = shortType(type);
  if (/^(Put|Publish|Delete|Send|Post|Notify|Insert|Purge|Remove|Move|Execute|Invoke|Transfer|Upload)/.test(s)) return 'write';
  if (/^(Update)(?!Attribute|Record|Counter|DatabaseTable)/.test(s)) return 'write';
  if (/^(Get|Consume|Fetch|Listen|List|Query|Tail|Capture)/.test(s)) return 'consume';
  return undefined;
}

/** Rischio di un nodo; per un sottogruppo, il peggiore tra i processor che contiene. */
export function nodeRisk(n: HwNode): Risk | undefined {
  if (n.type) return riskOf(n.type);
  const r = (n.inner ?? []).map(riskOf);
  return r.includes('write') ? 'write' : r.includes('consume') ? 'consume' : undefined;
}

// ---------------------------------------------------------------- ingresso

export interface Attr {
  name: string;
  value: string;
}

export interface Sample {
  content: string;
  attributes: Attr[];
  /** Quante copie identiche generare. */
  copies: number;
}

export const SAMPLE_ATTR = 'stranifi.sample';

export const emptySample = (): Sample => ({ content: '', attributes: [], copies: 1 });

/** GenerateFlowFile valuta l'Expression Language nel testo: "${" va scritto "$${" per averlo letterale. */
export const escapeEL = (text: string) => text.replace(/\$\{/g, () => '$${');

/** Property di un GenerateFlowFile che produce il campione (nomi diversi tra 1.x e 2.x: si cercano per etichetta). */
export function generatorProps(sample: Sample, index: number, descs: PropDesc[]): Record<string, string> {
  const name = (display: string, fallback: string) => descs.find((d) => d.displayName === display || d.name === display)?.name ?? fallback;
  const props: Record<string, string> = {
    [name('Custom Text', 'generate-ff-custom-text')]: escapeEL(sample.content),
    [name('Batch Size', 'Batch Size')]: String(Math.max(1, Math.floor(sample.copies || 1))),
    [name('Data Format', 'Data Format')]: 'Text',
    [name('File Size', 'File Size')]: '0B',
    [name('Unique FlowFiles', 'Unique FlowFiles')]: 'false',
  };
  const reserved = new Set(descs.map((d) => d.name));
  for (const a of sample.attributes) {
    const n = a.name.trim();
    if (n && !reserved.has(n) && n !== 'uuid') props[n] = a.value;
  }
  props[SAMPLE_ATTR] = String(index + 1);
  return props;
}

/** Attributi che NiFi assegna da solo: non hanno senso come ingresso. */
export const CORE_ATTRS = new Set(['uuid', 'path', 'filename']);

// ---------------------------------------------------------------- output atteso

export type AttrOp = 'show' | 'exists' | 'absent' | 'equals' | 'contains' | 'matches';
export type ContentOp = 'contains' | 'equals' | 'matches' | 'json';

export interface AttrRule {
  name: string;
  op: AttrOp;
  value?: string;
  /** Uscita a cui si applica (vuoto = tutte). */
  exit?: string;
}

export interface CountRule {
  min?: number;
  max?: number;
}

export interface ContentRule {
  op: ContentOp;
  value: string;
  exit?: string;
}

export interface Expectations {
  attrs: AttrRule[];
  counts: Record<string, CountRule>;
  content: ContentRule[];
  showContent: boolean;
}

export const ATTR_OPS: { v: AttrOp; label: string; needsValue: boolean }[] = [
  { v: 'show', label: 'solo evidenzia', needsValue: false },
  { v: 'exists', label: 'presente', needsValue: false },
  { v: 'absent', label: 'assente', needsValue: false },
  { v: 'equals', label: 'uguale a', needsValue: true },
  { v: 'contains', label: 'contiene', needsValue: true },
  { v: 'matches', label: 'regex', needsValue: true },
];

export const CONTENT_OPS: { v: ContentOp; label: string }[] = [
  { v: 'contains', label: 'contiene' },
  { v: 'equals', label: 'uguale a' },
  { v: 'json', label: 'JSON equivalente a' },
  { v: 'matches', label: 'regex' },
];

export interface HwTest {
  samples: Sample[];
  /** Per un inizio senza ingressi: quante volte eseguirlo (al minimo). */
  sourceRuns: number;
  /** Flowfile da far uscire dal tratto: si aspetta di vederne almeno min, si ferma a max. */
  minOut?: number;
  maxOut?: number;
  timeoutSec: number;
  keep: boolean;
  expect: Expectations;
  sel?: FlowSel;
}

export const defaultTest = (): HwTest => ({
  samples: [emptySample()],
  sourceRuns: 1,
  timeoutSec: 30,
  keep: false,
  expect: { attrs: [], counts: {}, content: [], showContent: true },
});

export function checkAttr(rule: AttrRule, attrs: Record<string, string>): boolean | null {
  const v = attrs[rule.name];
  switch (rule.op) {
    case 'show':
      return null;
    case 'exists':
      return v !== undefined;
    case 'absent':
      return v === undefined;
    case 'equals':
      return v === (rule.value ?? '');
    case 'contains':
      return v !== undefined && v.includes(rule.value ?? '');
    case 'matches':
      try {
        return v !== undefined && new RegExp(rule.value ?? '').test(v);
      } catch {
        return false;
      }
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameJson(x, (b as unknown[])[i]));
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => sameJson((a as any)[k], (b as any)[k]));
}

export function checkContent(rule: ContentRule, text: string | undefined): boolean {
  if (text === undefined) return false;
  switch (rule.op) {
    case 'contains':
      return text.includes(rule.value);
    case 'equals':
      return text.trim() === rule.value.trim();
    case 'matches':
      try {
        return new RegExp(rule.value).test(text);
      } catch {
        return false;
      }
    case 'json':
      try {
        return sameJson(JSON.parse(text), JSON.parse(rule.value));
      } catch {
        return false;
      }
  }
}

// ---------------------------------------------------------------- risultato

export interface CapturedFlowFile {
  uuid: string;
  size: number;
  attributes: Record<string, string>;
  /** Testo del contenuto (assente se binario o troppo grande). */
  content?: string;
  binary?: boolean;
  tooBig?: boolean;
}

export interface ExitResult {
  key: string;
  label: string;
  to: string[];
  terminated: boolean;
  count: number;
  flowfiles: CapturedFlowFile[];
}

export interface RunResult {
  exits: ExitResult[];
  /** Flowfile rimasti fermi dentro il tratto. */
  stuck: { label: string; count: number }[];
  bulletins: { level: string; source: string; message: string }[];
  notes: string[];
  /** Perché il test si è fermato. */
  stop: 'done' | 'idle' | 'max' | 'timeout' | 'cancelled';
  durationMs: number;
  samples: Sample[];
  error?: string;
  keptGroupId?: string;
}

export interface Outcome {
  label: string;
  ok: boolean | null;
  detail?: string;
}

const rangeText = (r: CountRule) =>
  r.min !== undefined && r.max !== undefined ? (r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`) : r.min !== undefined ? `almeno ${r.min}` : `al massimo ${r.max}`;

export const hasRange = (r?: CountRule) => !!r && (r.min !== undefined || r.max !== undefined);

/** Confronta l'output con le attese. ok=null: niente da controllare (es. nessun flowfile su quell'uscita). */
export function evaluate(exp: Expectations, res: Pick<RunResult, 'exits'>, test?: Pick<HwTest, 'minOut'>): Outcome[] {
  const out: Outcome[] = [];
  const label = (key?: string) => (key ? (res.exits.find((e) => e.key === key)?.label ?? key) : 'tutte le uscite');
  for (const [key, r] of Object.entries(exp.counts)) {
    if (!hasRange(r)) continue;
    const ex = res.exits.find((e) => e.key === key);
    const n = ex?.count ?? 0;
    out.push({
      label: `${label(key)}: ${rangeText(r)} flowfile`,
      ok: (r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max),
      detail: `${n} arrivati`,
    });
  }
  if (test?.minOut !== undefined) {
    const n = res.exits.reduce((s, e) => s + e.count, 0);
    out.push({ label: `In uscita almeno ${test.minOut} flowfile`, ok: n >= test.minOut, detail: `${n} in tutto` });
  }
  const scope = (exit?: string) => res.exits.filter((e) => !exit || e.key === exit).flatMap((e) => e.flowfiles);
  for (const r of exp.attrs) {
    if (r.op === 'show' || !r.name.trim()) continue;
    const ffs = scope(r.exit);
    const opLabel = ATTR_OPS.find((o) => o.v === r.op)?.label ?? r.op;
    const text = `${r.name} ${opLabel}${r.value !== undefined && r.op !== 'exists' && r.op !== 'absent' ? ` "${r.value}"` : ''}${r.exit ? ` (${label(r.exit)})` : ''}`;
    if (!ffs.length) {
      out.push({ label: text, ok: null, detail: 'nessun flowfile da controllare' });
      continue;
    }
    const bad = ffs.filter((f) => checkAttr(r, f.attributes) === false).length;
    out.push({ label: text, ok: bad === 0, detail: bad ? `${bad} su ${ffs.length} non rispettano` : `${ffs.length} su ${ffs.length}` });
  }
  for (const r of exp.content) {
    if (!r.value.trim()) continue;
    const ffs = scope(r.exit).filter((f) => !f.tooBig);
    const opLabel = CONTENT_OPS.find((o) => o.v === r.op)?.label ?? r.op;
    const short = r.value.length > 40 ? r.value.slice(0, 39) + '…' : r.value;
    const text = `Contenuto ${opLabel} "${short}"${r.exit ? ` (${label(r.exit)})` : ''}`;
    if (!ffs.length) {
      out.push({ label: text, ok: null, detail: 'nessun flowfile da controllare' });
      continue;
    }
    const bad = ffs.filter((f) => !checkContent(r, f.content)).length;
    out.push({ label: text, ok: bad === 0, detail: bad ? `${bad} su ${ffs.length} non rispettano` : `${ffs.length} su ${ffs.length}` });
  }
  return out;
}

export interface AttrLine {
  name: string;
  value: string;
  change: 'new' | 'changed' | 'same';
  before?: string;
}

/** Attributi di un flowfile in uscita confrontati con il campione da cui è nato. */
export function attrDiff(attrs: Record<string, string>, samples: Sample[]): AttrLine[] {
  const idx = Number(attrs[SAMPLE_ATTR]) - 1;
  const sample = samples[idx];
  const before = new Map((sample?.attributes ?? []).map((a) => [a.name, a.value]));
  return Object.entries(attrs)
    .filter(([k]) => k !== SAMPLE_ATTR)
    .map(([name, value]) => {
      if (!sample || CORE_ATTRS.has(name)) return { name, value, change: 'same' as const };
      if (!before.has(name)) return { name, value, change: 'new' as const };
      return before.get(name) === value ? { name, value, change: 'same' as const } : { name, value, change: 'changed' as const, before: before.get(name) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** JSON indentato se il contenuto è JSON, altrimenti com'è. */
export function prettyContent(text: string): string {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return text;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return text;
  }
}

/** Decodifica il contenuto: testo UTF-8 o binario. */
export function decodeContent(buf: ArrayBuffer): { text?: string; binary: boolean } {
  const bytes = new Uint8Array(buf);
  const head = bytes.subarray(0, 4096);
  if (head.includes(0)) return { binary: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), binary: false };
  } catch {
    return { binary: true };
  }
}

/** Nomi di attributo da proporre: le property dinamiche dei processor provati. */
export function suggestedAttrs(nodes: HwNode[]): string[] {
  return [...new Set(nodes.flatMap((n) => n.dynamicProps))].sort();
}
