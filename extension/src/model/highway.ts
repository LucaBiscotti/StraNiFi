// Highway: modello dei test (senza NiFi). Grafo di un process group, percorso scelto, uscite da catturare,
// flowfile di esempio, output atteso e confronto con quello ottenuto.

import type { CatalogLike, PropDesc } from '../nifi/catalog.ts';
import type { SnapConnection, SnapEndpoint, Snapshot, SnapComponent } from '../nifi/snapshot.ts';
import { shortType, type Bundle, type Position } from '../nifi/types.ts';

// ---------------------------------------------------------------- grafo

import type { ProcStat } from './highway-stats.ts';

export interface HwNode {
  id: string;
  kind: SnapComponent['kind'];
  name: string;
  type?: string;
  bundle?: Bundle;
  /** Posizione vera su NiFi, nel suo process group. */
  position: Position;
  /** Posizione nel disegno, se diversa (componenti di un sottogruppo aperto). */
  view?: Position;
  /** Process group che contiene il componente. */
  groupId: string;
  /** Sottogruppi aperti attraversati per arrivarci (vuoto = gruppo aperto sul canvas). */
  path: string[];
  state?: string;
  /** Relationship del processor (tutte, anche quelle terminate). */
  rels: string[];
  autoTerminated: string[];
  /** Processor che non accetta ingressi (genera da solo i flowfile). */
  source: boolean;
  /** Nomi delle property dinamiche: spesso sono gli attributi che il processor scrive. */
  dynamicProps: string[];
  /** Property attuali del processor (le sensibili mascherate). */
  properties?: Record<string, string | null>;
  /** Nomi delle property sensibili. */
  sensitive?: string[];
  /** Per un sottogruppo: tipi dei processor che contiene (a ogni livello), se letti. */
  inner?: string[];
  /** Per un sottogruppo: nomi delle porte di ingresso. */
  inPorts?: string[];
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
  /** Porta d'ingresso del sottogruppo in cui entra la connessione. */
  toPort?: string;
  /** Connessione che attraversa le porte di un sottogruppo aperto: nel test va ricreata, non copiata. */
  virtual?: boolean;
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
/** Da dove può partire un tratto: un componente copiabile o una porta d'ingresso del gruppo aperto. */
export const startable = (n: HwNode) => testable(n) || n.kind === 'input-port';

function innerTypes(snap: Snapshot): string[] {
  return [
    ...snap.components.flatMap((c) => (c.kind === 'processor' ? [c.type] : [])),
    ...Object.values(snap.children).flatMap(innerTypes),
  ];
}

/**
 * Grafo del process group. I sottogruppi in `expand` vengono aperti: i loro componenti entrano nel grafo e le loro
 * porte diventano un passaggio (la connessione che entra nella porta prosegue fino ai componenti dentro).
 */
export function graphOf(snap: Snapshot, catalog?: CatalogLike, expand: string[] = []): HwGraph {
  const open = new Set(expand);
  const nodes: HwNode[] = [];
  const conns: { c: SnapConnection; shift: Position }[] = [];
  /** Porte dei sottogruppi aperti: non sono nodi, le connessioni le attraversano. */
  const passPorts = new Set<string>();

  const visit = (s: Snapshot, shift: Position, path: string[]) => {
    for (const c of s.components) {
      const view = { x: c.position.x + shift.x, y: c.position.y + shift.y };
      const moved = shift.x || shift.y ? view : undefined;
      if (c.kind === 'group' && open.has(c.id) && s.children[c.id]) {
        const child = s.children[c.id];
        const xs = child.components.map((k) => k.position.x);
        const ys = child.components.map((k) => k.position.y);
        const inner = { x: view.x - (xs.length ? Math.min(...xs) : 0), y: view.y - (ys.length ? Math.min(...ys) : 0) };
        visit(child, inner, [...path, c.name]);
        continue;
      }
      if ((c.kind === 'input-port' || c.kind === 'output-port') && path.length) {
        passPorts.add(c.id);
        continue;
      }
      const base = { id: c.id, kind: c.kind, name: c.name, position: c.position, view: moved, groupId: s.groupId, path, state: c.state };
      if (c.kind !== 'processor') {
        const child = c.kind === 'group' ? s.children[c.id] : undefined;
        nodes.push({
          ...base,
          rels: [],
          autoTerminated: [],
          source: false,
          dynamicProps: [],
          inner: child ? innerTypes(child) : undefined,
          inPorts: child ? child.components.filter((k) => k.kind === 'input-port').map((k) => k.name) : undefined,
        });
        continue;
      }
      const def = catalog?.processor({ type: c.type, bundle: c.bundle });
      const known = new Set((def?.propertyDescriptors ?? []).map((d) => d.name));
      nodes.push({
        ...base,
        type: c.type,
        bundle: c.bundle,
        rels: c.relationships.map((r) => r.name),
        autoTerminated: c.relationships.filter((r) => r.autoTerminate).map((r) => r.name),
        source: def?.inputRequirement === 'INPUT_FORBIDDEN',
        dynamicProps: def ? Object.keys(c.properties).filter((k) => !known.has(k)) : [],
        properties: c.properties,
        ...(c.sensitive?.length ? { sensitive: c.sensitive } : {}),
      });
    }
    for (const c of s.connections) conns.push({ c, shift });
  };
  visit(snap, { x: 0, y: 0 }, []);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  /** Componente del grafo che fa da estremo: il componente stesso o il sottogruppo chiuso che contiene la porta. */
  const endpoint = (e: SnapEndpoint) => (byId.has(e.id) ? e.id : byId.get(e.groupId)?.kind === 'group' ? e.groupId : '');
  /** Destinazioni finali di una connessione, attraversando le porte dei sottogruppi aperti. */
  const follow = (c: SnapConnection, seen: Set<string>): { to: string; toName: string; toPort?: string; via: string[] }[] => {
    const d = c.destination;
    if (!passPorts.has(d.id)) {
      const to = endpoint(d);
      return [{ to, toName: (to && byId.get(to)?.name) || d.name || '?', toPort: to && to !== d.id ? d.name : undefined, via: [] }];
    }
    if (seen.has(d.id)) return [];
    seen.add(d.id);
    const next = conns.filter((x) => x.c.source.id === d.id);
    // Una porta d'uscita di un sottogruppo aperto che non porta da nessuna parte nel grafo: il flowfile esce dal tratto.
    if (!next.length) return [{ to: '', toName: d.name || '?', via: [] }];
    return next.flatMap((x) => follow(x.c, seen).map((r) => ({ ...r, via: [x.c.id, ...r.via] })));
  };

  const edges: HwEdge[] = [];
  for (const { c, shift } of conns) {
    if (passPorts.has(c.source.id)) continue; // si raggiunge passando dalla porta
    const from = endpoint(c.source);
    if (!from) continue;
    const fromPort = from !== c.source.id ? c.source.name : undefined;
    for (const r of follow(c, new Set())) {
      const virtual = r.via.length > 0;
      edges.push({
        id: virtual ? [c.id, ...r.via].join('>') : c.id,
        from,
        to: r.to,
        toName: r.toName,
        rels: c.rels,
        fromPort,
        toPort: r.toPort,
        virtual: virtual || undefined,
        queued: c.queued,
        bends: virtual ? [] : c.bends.map((b) => ({ x: b.x + shift.x, y: b.y + shift.y })),
      });
    }
  }
  return { groupId: snap.groupId, name: snap.name, nodes, edges };
}

/** Sottogruppi che si possono aprire nel grafo (anche quelli dentro un sottogruppo già aperto). */
export const expandable = (g: HwGraph) => g.nodes.filter((n) => n.kind === 'group');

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
  if (!start || !(testable(start) || start.kind === 'input-port')) return out;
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
    if (!n || !testable(n)) continue;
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
  /** Testo del flowfile, oppure i byte in base64 se `encoding` è 'base64'. */
  content: string;
  attributes: Attr[];
  /** Quante copie identiche generare. */
  copies: number;
  /** Contenuto binario (o caricato da file): i byte sono in base64 e nel test vengono decodificati. */
  encoding?: 'base64';
  /** Nome del file da cui viene il contenuto. */
  fileName?: string;
  /** Dimensione in byte del contenuto vero. */
  size?: number;
  /** Il contenuto era troppo grande per essere salvato: va ricaricato. */
  dropped?: boolean;
}

/** Oltre questa dimensione il contenuto di un campione non viene salvato nel browser (resta solo finché la finestra è aperta). */
export const MAX_SAVED_SAMPLE = 512 * 1024;
/** Dimensione massima di un campione (GenerateFlowFile lo tiene in una property). */
export const MAX_SAMPLE = 8 * 1024 * 1024;

/**
 * Copia dei test da salvare: i contenuti troppo grandi vengono tolti (lo spazio del browser è limitato), e così i
 * valori dei parametri sensibili.
 */
export function persistableTests(tests: Record<string, HwTest>): Record<string, HwTest> {
  const out: Record<string, HwTest> = {};
  for (const [k, t] of Object.entries(tests)) {
    let x = t.samples.some((x) => x.content.length > MAX_SAVED_SAMPLE)
      ? { ...t, samples: t.samples.map((x) => (x.content.length > MAX_SAVED_SAMPLE ? { ...x, content: '', dropped: true } : x)) }
      : t;
    if (x.params?.some((p) => p.sensitive && p.value)) x = { ...x, params: x.params.map((p) => (p.sensitive ? { ...p, value: '' } : p)) };
    out[k] = x;
  }
  return out;
}

// ---------------------------------------------------------------- parametri #{…}

export interface TestParam {
  name: string;
  value: string;
  sensitive?: boolean;
}

/** Parametri citati in un valore: #{nome} o #{'nome con spazi'}; ##{…} è testo, non un parametro. */
export function paramRefs(value: string | null | undefined): string[] {
  const out: string[] = [];
  if (!value) return out;
  const re = /(#+)\{(?:'([^']*)'|([^}]*))\}/g;
  for (let m; (m = re.exec(value)); ) {
    if (m[1].length % 2 === 0) continue; // ## = # letterale
    const name = (m[2] ?? m[3] ?? '').trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Parametri usati dai processor del tratto; sensibile se citato da una property sensibile (NiFi lo richiede). */
export function paramsOf(nodes: HwNode[]): { name: string; sensitive: boolean }[] {
  const out = new Map<string, boolean>();
  for (const n of nodes)
    for (const [k, v] of Object.entries(n.properties ?? {}))
      for (const name of paramRefs(v)) out.set(name, (out.get(name) ?? false) || !!n.sensitive?.includes(k));
  return [...out].map(([name, sensitive]) => ({ name, sensitive })).sort((a, b) => a.name.localeCompare(b.name));
}

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Dimensione leggibile. */
export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Campione da un file o da byte qualsiasi: testo se è UTF-8 leggibile, altrimenti base64. */
export function sampleFromBytes(bytes: Uint8Array, fileName?: string): Sample {
  const d = decodeContent(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const base = { attributes: fileName ? [{ name: 'filename', value: fileName }] : [], copies: 1, fileName, size: bytes.length };
  return d.binary || d.text === undefined ? { ...base, content: toBase64(bytes), encoding: 'base64' } : { ...base, content: d.text };
}

export const SAMPLE_ATTR = 'stranifi.sample';

export const emptySample = (): Sample => ({ content: '', attributes: [], copies: 1 });

/** GenerateFlowFile valuta l'Expression Language nel testo: "${" va scritto "$${" per averlo letterale. */
export const escapeEL = (text: string) => text.replace(/\$\{/g, () => '$${');

/** Property di un GenerateFlowFile che produce il campione (nomi diversi tra 1.x e 2.x: si cercano per etichetta). */
export function generatorProps(sample: Sample, index: number, descs: PropDesc[]): Record<string, string> {
  const name = (display: string, fallback: string) => descs.find((d) => d.displayName === display || d.name === display)?.name ?? fallback;
  const props: Record<string, string> = {
    // Il base64 non contiene "${": niente da neutralizzare.
    [name('Custom Text', 'generate-ff-custom-text')]: sample.encoding === 'base64' ? sample.content : escapeEL(sample.content),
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

/** Differenze tra le property di un processor e quelle modificate per il test (null = property tolta). */
export function propOverrides(base: Record<string, string | null>, next: Record<string, string>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const k of new Set([...Object.keys(base), ...Object.keys(next)])) {
    const a = base[k] ?? undefined;
    const b = next[k];
    if (a === b) continue;
    out[k] = b ?? null;
  }
  return out;
}

/** Attributi che NiFi assegna da solo: non hanno senso come ingresso. */
export const CORE_ATTRS = new Set(['uuid', 'path', 'filename']);

/** Property di EncodeContent che decodifica il base64 di un campione binario (nomi cercati per etichetta). */
export function decoderProps(descs: PropDesc[]): Record<string, string> {
  const name = (display: string) => descs.find((d) => d.displayName === display || d.name === display)?.name ?? display;
  const value = (display: string, wanted: string) => {
    const d = descs.find((x) => x.displayName === display || x.name === display);
    return d?.allowableValues?.find((a) => a.value.toLowerCase() === wanted || (a.displayName ?? '').toLowerCase() === wanted)?.value ?? wanted;
  };
  return { [name('Mode')]: value('Mode', 'decode'), [name('Encoding')]: value('Encoding', 'base64') };
}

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
  /** TEMPO: tempo massimo in secondi; se manca la misura va avanti finché il percorso non si svuota (o si ferma). */
  timeLimitSec?: number;
  keep: boolean;
  expect: Expectations;
  sel?: FlowSel;
  /** FLOW: sottogruppi aperti nel grafo (i loro componenti si possono provare uno per uno). */
  expand?: string[];
  /** Inizio da un sottogruppo: porta d'ingresso in cui entrano i campioni (vuoto = la prima). */
  startPort?: string;
  /** TEMPO: i processor copiati tengono lo scheduling del flusso vero (altrimenti girano senza attese). */
  keepSchedule?: boolean;
  /** TEMPO: sui processor originali, senza copia (gli esempi entrano nel flusso vero). */
  original?: boolean;
  /**
   * Valori dei parametri #{…} usati nel test, quando il parameter context vero non si può leggere: il gruppo di test
   * ne riceve uno temporaneo con questi valori. I sensibili non vengono salvati nel browser.
   */
  params?: TestParam[];
  /** SINGLE: property cambiate solo per il test (null = tolta). */
  props?: Record<string, string | null>;
  /** Ultima esecuzione (ms): i processor provati di recente vanno in cima. */
  lastRun?: number;
  /** Ultimo esito: true = tutti i controlli passati. */
  lastOk?: boolean;
}

export const defaultTest = (timeoutSec = 30): HwTest => ({
  samples: [emptySample()],
  sourceRuns: 1,
  timeoutSec,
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
  /** Contenuto binario in base64 (se non troppo grande): si può scaricare o usare come esempio. */
  base64?: string;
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
  /** Ora di fine del test (ms): per il resoconto. */
  endedAt?: number;
  samples: Sample[];
  error?: string;
  keptGroupId?: string;
  /** TEMPO: il cronometro dalla partenza al traguardo. */
  timing?: Timing;
  /** Resoconto per processor: quanto ha lavorato, quanti flowfile, dove li ha mandati, errori. */
  procStats?: ProcStat[];
}

// ---------------------------------------------------------------- cronometro (TEMPO)

export interface Timing {
  /** Dal primo flowfile partito all'ultimo arrivato al traguardo (assente se non è arrivato niente). */
  totalMs?: number;
  /** Dalla partenza al primo arrivo. */
  firstMs?: number;
  /** 'nifi': dai tempi di coda di NiFi, al millisecondo; 'poll': l'ultimo arrivo visto dal controllo periodico. */
  how: 'nifi' | 'poll';
  /** Errore massimo della misura con 'poll' (ms). */
  precisionMs?: number;
  /** Flowfile arrivati al traguardo, per uscita. */
  arrived: { label: string; count: number }[];
  /** Usciti dal percorso senza arrivare al traguardo (terminated: nel flusso vero finiscono lì). */
  elsewhere: { label: string; count: number; terminated: boolean }[];
  /** Rimasti dentro il percorso. */
  stuck: number;
  /** Tutti arrivati: nessuno perso per strada (salvo le relationship terminate), nessuno rimasto dentro. */
  complete: boolean;
  /** Misurato sui processor originali (senza copia). */
  original?: boolean;
}

/** Un flowfile elencato al traguardo: ora dell'elenco e durate lette da NiFi. */
export interface Arrival {
  at: number;
  queuedMs?: number;
  lineageMs?: number;
}

export interface TimingInput {
  /** Ora in cui sono partiti i primi flowfile (Run Once dei generatori o dell'inizio). */
  startedAt: number;
  /** Ora del controllo in cui il traguardo ha visto l'ultimo aumento. */
  lastSeenAt?: number;
  pollMs: number;
  finish: { label: string; count: number; listed: Arrival[] }[];
  others: { label: string; count: number; terminated: boolean }[];
  stuck: number;
  stop: RunResult['stop'];
}

/**
 * Tempo dalla partenza al traguardo. Se NiFi ha elencato tutti i flowfile arrivati (fino a 100 per coda) la misura
 * viene dalle loro durate: arrivo = ora dell'elenco − tempo in coda, partenza = ora dell'elenco − età della discendenza
 * (i flowfile nati da uno split ereditano l'età del padre). Altrimenti l'ultimo arrivo è quello visto dal controllo
 * periodico, con l'errore di un intervallo.
 */
export function timingOf(x: TimingInput): Timing {
  const arrived = x.finish.filter((f) => f.count > 0).map((f) => ({ label: f.label, count: f.count }));
  const total = arrived.reduce((n, f) => n + f.count, 0);
  const listed = x.finish.flatMap((f) => f.listed);
  const all = x.finish.every((f) => f.listed.length >= f.count) && listed.every((a) => a.queuedMs !== undefined && a.lineageMs !== undefined);
  const elsewhere = x.others.filter((o) => o.count > 0);
  const complete = x.stop === 'done' && total > 0 && x.stuck === 0 && !elsewhere.some((o) => !o.terminated);
  const base: Timing = { how: all ? 'nifi' : 'poll', arrived, elsewhere, stuck: x.stuck, complete };
  if (!total) return base;
  const starts = listed.filter((a) => a.lineageMs !== undefined).map((a) => a.at - a.lineageMs!);
  const ends = listed.filter((a) => a.queuedMs !== undefined).map((a) => a.at - a.queuedMs!);
  const start = starts.length ? Math.min(...starts) : x.startedAt;
  if (all) return { ...base, totalMs: Math.max(...ends) - start, firstMs: Math.min(...ends) - start };
  const last = Math.max(x.lastSeenAt ?? 0, ...ends);
  return {
    ...base,
    totalMs: Math.max(0, last - start),
    ...(ends.length ? { firstMs: Math.min(...ends) - start } : {}),
    precisionMs: x.pollMs,
  };
}

/** Durata leggibile: 850 ms, 12,4 s, 3 min 05 s. */
export function durationText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1).replace('.', ',')} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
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

// ---------------------------------------------------------------- suite

export interface SuiteEntry {
  key: string;
  label: string;
  /** Processor provato da solo (SINGLE); assente per il tratto (FLOW). */
  single?: string;
}

/** Test salvati che riguardano il process group aperto: il tratto (FLOW) e i processor provati da soli (SINGLE). */
export function suiteOf(g: HwGraph, tests: Record<string, HwTest>): SuiteEntry[] {
  const out: SuiteEntry[] = [];
  const flow = tests[`f:${g.groupId}`];
  const start = flow?.sel?.start && g.nodes.find((n) => n.id === flow.sel!.start);
  if (start) out.push({ key: `f:${g.groupId}`, label: `Tratto da "${start.name}"` });
  for (const n of [...g.nodes].sort((a, b) => a.name.localeCompare(b.name)))
    if (n.kind === 'processor' && tests[`s:${n.id}`]) out.push({ key: `s:${n.id}`, label: [...n.path, n.name].join(' / '), single: n.id });
  return out;
}

/** Esito complessivo di un test: nessun errore e nessun controllo fallito. */
export function passed(test: Pick<HwTest, 'expect' | 'minOut'>, res: RunResult): boolean {
  return !res.error && evaluate(test.expect, res, test).every((o) => o.ok !== false);
}

/** Processor provati di recente, dal più recente: al massimo n. */
export function recentProcs(g: HwGraph, tests: Record<string, HwTest>, n: number): HwNode[] {
  if (n <= 0) return [];
  return g.nodes
    .filter((x) => x.kind === 'processor' && tests[`s:${x.id}`]?.lastRun)
    .sort((a, b) => tests[`s:${b.id}`].lastRun! - tests[`s:${a.id}`].lastRun!)
    .slice(0, n);
}

// ---------------------------------------------------------------- TEMPO dal vivo

/** Quello che serve dello stato di NiFi, a ogni controllo: processor (thread, flowfile lavorati) e code. */
export interface LiveStatus {
  procs: Map<string, { threads: number; in: number }>;
  queued: Map<string, number>;
  /** Connessione -> componente in cui entra. */
  dest: Map<string, string>;
}

/** Da `/flow/process-groups/{id}/status?recursive=true` (il suo `aggregateSnapshot`). */
export function parseStatus(aggregate: any): LiveStatus {
  const out: LiveStatus = { procs: new Map(), queued: new Map(), dest: new Map() };
  const walk = (g: any) => {
    for (const c of g?.connectionStatusSnapshots ?? []) {
      const x = c.connectionStatusSnapshot;
      out.queued.set(x.id, x.flowFilesQueued ?? 0);
      if (x.destinationId) out.dest.set(x.id, x.destinationId);
    }
    for (const p of g?.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      out.procs.set(x.id, { threads: x.activeThreadCount ?? 0, in: x.flowFilesIn ?? 0 });
    }
    for (const child of g?.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(aggregate);
  return out;
}

/**
 * Quanti processor mancano al traguardo da ogni componente del percorso, contando anche lui (un flowfile in coda
 * davanti al traguardo deve ancora passarci: 1). Funnel e porte non contano; un sottogruppo chiuso conta uno.
 * Se ci sono più strade, la più corta.
 */
export function stepsToFinish(nodes: Pick<HwNode, 'id' | 'kind'>[], edges: Pick<HwEdge, 'from' | 'to'>[], finish: string[]): Map<string, number> {
  const w = new Map(nodes.map((n) => [n.id, n.kind === 'processor' || n.kind === 'group' ? 1 : 0]));
  const dist = new Map<string, number>();
  for (const f of finish) if (w.has(f)) dist.set(f, w.get(f)!);
  for (let round = 0; round < nodes.length + 1; round++) {
    let changed = false;
    for (const e of edges) {
      if (!w.has(e.from) || !dist.has(e.to) || finish.includes(e.from)) continue;
      const d = w.get(e.from)! + dist.get(e.to)!;
      if (d < (dist.get(e.from) ?? Infinity)) {
        dist.set(e.from, d);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return dist;
}

export interface LiveNode {
  id: string;
  name: string;
  kind: HwNode['kind'];
  /** Flowfile in coda davanti al componente. */
  queued: number;
  /** Thread al lavoro. */
  active: number;
  /** Processor che mancano al traguardo da qui (vedi stepsToFinish). */
  left?: number;
}

/** Dove sta il flusso durante una misura di TEMPO. */
export interface LiveView {
  nodes: LiveNode[];
  arrived: number;
  /** Flowfile ancora nel percorso (in coda). */
  inside: number;
  /** Processor dalla partenza al traguardo. */
  total: number;
  /** I più indietro: processor che mancano ancora (undefined: nessuno nel percorso). */
  behind?: number;
  /** I più avanti. */
  ahead?: number;
}

/**
 * La vista dal vivo: per ogni componente del percorso (in ordine) quanti flowfile ha in coda e se sta lavorando.
 * `queuedTo` e `active` sono per id del componente del percorso (nel gruppo di test vanno riportati agli originali).
 */
export function liveView(
  nodes: HwNode[],
  edges: Pick<HwEdge, 'from' | 'to'>[],
  start: string,
  finish: string[],
  queuedTo: Map<string, number>,
  active: Map<string, number>,
  arrived: number,
): LiveView {
  const steps = stepsToFinish(nodes, edges, finish);
  const list: LiveNode[] = nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind, queued: queuedTo.get(n.id) ?? 0, active: active.get(n.id) ?? 0, left: steps.get(n.id) }));
  const busy = list.filter((n) => (n.queued > 0 || n.active > 0) && n.left !== undefined).map((n) => n.left!);
  return {
    nodes: list,
    arrived,
    inside: list.reduce((a, n) => a + n.queued, 0),
    total: steps.get(start) ?? Math.max(0, ...steps.values()),
    behind: busy.length ? Math.max(...busy) : undefined,
    ahead: busy.length ? Math.min(...busy) : undefined,
  };
}

/** Dallo stato di NiFi alle code e ai thread per componente del percorso. `toPlan`: id su NiFi -> id del percorso. */
export function liveCounts(st: LiveStatus, toPlan: (id: string) => string | undefined): { queuedTo: Map<string, number>; active: Map<string, number> } {
  const queuedTo = new Map<string, number>();
  const active = new Map<string, number>();
  for (const [conn, q] of st.queued) {
    const d = st.dest.get(conn);
    const id = d && toPlan(d);
    if (id && q) queuedTo.set(id, (queuedTo.get(id) ?? 0) + q);
  }
  for (const [pid, p] of st.procs) {
    const id = toPlan(pid);
    if (id && p.threads) active.set(id, (active.get(id) ?? 0) + p.threads);
  }
  return { queuedTo, active };
}
