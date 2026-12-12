// "Cerca flowfile": dai risultati di una query di provenance ricava la linea di vita di un flowfile (eventi in
// ordine, componenti attraversati, attributi cambiati), e il confronto testuale del contenuto prima e dopo un evento.
// Logica pura: le chiamate a NiFi sono in nifi/provenance.ts.

export interface ProvAttr {
  name: string;
  value: string | null;
  previous: string | null;
}

export interface ProvEvent {
  /** Id dell'evento (stringa: in cluster si ripete tra nodi, la coppia con il nodo è unica). */
  id: string;
  eventId: number;
  /** Millisecondi, se l'ora si legge; altrimenti NaN (si ordina per eventId). */
  time: number;
  timeText: string;
  type: string;
  flowFileUuid: string;
  componentId: string;
  componentName: string;
  componentType: string;
  groupId: string;
  relationship?: string;
  details?: string;
  transitUri?: string;
  size?: number;
  parents: string[];
  children: string[];
  attributes: ProvAttr[];
  inputAvailable: boolean;
  outputAvailable: boolean;
  inputSize?: number;
  outputSize?: number;
  /** Contenuto uguale prima e dopo (stesso claim). */
  contentEqual: boolean;
  clusterNodeId?: string;
  clusterNodeAddress?: string;
}

export type SearchField = { id: string; label: string };

/** I campi su cui NiFi sa cercare (`/provenance/search-options`): UUID, filename e gli attributi indicizzati. */
export function searchFields(json: any): SearchField[] {
  const fields: any[] = json?.provenanceOptions?.searchableFields ?? [];
  return fields.map((f) => ({ id: String(f.id ?? f.field), label: String(f.label ?? f.field ?? f.id) }));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Su che campo cercare un valore incollato: un UUID è quasi sempre l'uuid del flowfile, il resto un filename. */
export function guessField(value: string, fields: SearchField[]): string | undefined {
  const has = (id: string) => fields.some((f) => f.id === id);
  if (UUID_RE.test(value.trim()) && has('FlowFileUUID')) return 'FlowFileUUID';
  if (has('Filename')) return 'Filename';
  return fields[0]?.id;
}

/** Corpo della `POST /provenance` (forma con `value` e `inverse`, valida su NiFi 1.12+ e 2.x). */
export function provenanceRequest(field: string, value: string, opts: { maxResults?: number; clusterNodeId?: string; startDate?: string } = {}) {
  return {
    provenance: {
      request: {
        maxResults: opts.maxResults ?? 1000,
        summarize: false,
        incrementalResults: false,
        searchTerms: { [field]: { value: value.trim(), inverse: false } },
        ...(opts.startDate ? { startDate: opts.startDate } : {}),
        ...(opts.clusterNodeId ? { clusterNodeId: opts.clusterNodeId } : {}),
      },
    },
  };
}

/** "12/12/2026 19:25:01.123 CET" (formato di NiFi) → millisecondi; il fuso si ignora (stesso server per tutti). */
export function parseProvTime(s: string | undefined): number {
  const m = s?.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (!m) return NaN;
  return Date.UTC(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +m[6], Number((m[7] ?? '0').padEnd(3, '0')));
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && isFinite(v) ? v : undefined);

export function parseEvent(e: any): ProvEvent {
  return {
    id: String(e.id ?? e.eventId),
    eventId: Number(e.eventId ?? e.id),
    time: parseProvTime(e.eventTime),
    timeText: e.eventTime ?? '',
    type: e.eventType ?? '',
    flowFileUuid: e.flowFileUuid ?? '',
    componentId: e.componentId ?? '',
    componentName: e.componentName ?? '',
    componentType: e.componentType ?? '',
    groupId: e.groupId ?? '',
    relationship: e.relationship || undefined,
    details: e.details || undefined,
    transitUri: e.transitUri || undefined,
    size: num(e.fileSizeBytes),
    parents: e.parentUuids ?? [],
    children: e.childUuids ?? [],
    attributes: (e.attributes ?? []).map((a: any) => ({ name: a.name, value: a.value ?? null, previous: a.previousValue ?? null })),
    inputAvailable: !!e.inputContentAvailable,
    outputAvailable: !!e.outputContentAvailable,
    inputSize: num(e.inputContentClaimFileSizeBytes),
    outputSize: num(e.outputContentClaimFileSizeBytes),
    contentEqual: !!e.contentEqual,
    clusterNodeId: e.clusterNodeId || undefined,
    clusterNodeAddress: e.clusterNodeAddress || undefined,
  };
}

/** Eventi dalla risposta di `GET /provenance/{id}`. */
export function eventsOf(json: any): ProvEvent[] {
  return (json?.provenance?.results?.provenanceEvents ?? []).map(parseEvent);
}

/** In ordine di tempo; a parità (stesso millisecondo) conta l'id, che NiFi assegna in sequenza. */
export function sortEvents(events: ProvEvent[]): ProvEvent[] {
  return [...events].sort((a, b) => (isNaN(a.time) || isNaN(b.time) || a.time === b.time ? a.eventId - b.eventId : a.time - b.time));
}

export interface FlowFileHit {
  uuid: string;
  filename?: string;
  events: number;
  first: string;
  last: string;
  /** Ultimo componente visto e tipo dell'ultimo evento (es. DROP = uscito dal flusso). */
  lastComponent: string;
  lastType: string;
}

/** Flowfile trovati (una ricerca per filename ne trova più d'uno: copie, nuovi uuid dopo CLONE/FORK…). */
export function flowFilesIn(events: ProvEvent[]): FlowFileHit[] {
  const by = new Map<string, ProvEvent[]>();
  for (const e of events) by.set(e.flowFileUuid, [...(by.get(e.flowFileUuid) ?? []), e]);
  return [...by.entries()]
    .map(([uuid, list]) => {
      const sorted = sortEvents(list);
      const last = sorted[sorted.length - 1];
      const filename = sorted
        .flatMap((e) => e.attributes)
        .find((a) => a.name === 'filename')?.value ?? undefined;
      return { uuid, filename, events: list.length, first: sorted[0].timeText, last: last.timeText, lastComponent: last.componentName, lastType: last.type };
    })
    .sort((a, b) => parseProvTime(b.last) - parseProvTime(a.last) || a.uuid.localeCompare(b.uuid));
}

export type AttrChangeKind = 'added' | 'changed' | 'removed';
export interface AttrChange {
  name: string;
  kind: AttrChangeKind;
  before: string | null;
  after: string | null;
}

/** Attributi cambiati da un evento (valore prima → dopo). `uuid` cambia sempre dopo un clone: lo si tiene. */
export function attributeChanges(e: ProvEvent): AttrChange[] {
  const out: AttrChange[] = [];
  for (const a of e.attributes) {
    if (a.previous === a.value) continue;
    const kind: AttrChangeKind = a.previous === null ? 'added' : a.value === null ? 'removed' : 'changed';
    out.push({ name: a.name, kind, before: a.previous, after: a.value });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Cosa vuol dire ogni tipo di evento, in parole semplici. */
export const EVENT_LABELS: Record<string, string> = {
  CREATE: 'creato',
  RECEIVE: 'ricevuto da fuori',
  FETCH: 'contenuto letto da fuori',
  SEND: 'inviato fuori',
  UPLOAD: 'caricato fuori',
  REMOTE_INVOCATION: 'chiamata remota',
  DOWNLOAD: 'scaricato',
  DROP: 'uscito dal flusso',
  EXPIRE: 'scaduto in coda',
  FORK: 'diviso in più flowfile',
  JOIN: 'unito ad altri flowfile',
  CLONE: 'copiato',
  CONTENT_MODIFIED: 'contenuto modificato',
  ATTRIBUTES_MODIFIED: 'attributi modificati',
  ROUTE: 'instradato',
  ADDINFO: 'informazioni aggiunte',
  REPLAY: 'rimesso in coda (replay)',
  UNKNOWN: 'evento sconosciuto',
};

export interface LifeStep {
  event: ProvEvent;
  label: string;
  changes: AttrChange[];
  /** Millisecondi dall'evento precedente (per vedere dove il flowfile ha aspettato). */
  waitMs?: number;
  /** Il contenuto è cambiato in questo evento e si possono confrontare le due versioni. */
  canCompare: boolean;
}

/** La linea di vita di un flowfile: i suoi eventi in ordine, con cosa è cambiato a ogni passo. */
export function lifeline(events: ProvEvent[], uuid: string): LifeStep[] {
  const mine = sortEvents(events.filter((e) => e.flowFileUuid === uuid));
  return mine.map((event, i) => {
    const prev = mine[i - 1];
    return {
      event,
      label: EVENT_LABELS[event.type] ?? event.type.toLowerCase(),
      changes: attributeChanges(event),
      waitMs: prev && !isNaN(prev.time) && !isNaN(event.time) ? event.time - prev.time : undefined,
      canCompare: event.inputAvailable && event.outputAvailable && !event.contentEqual,
    };
  });
}

/** Componenti attraversati, nell'ordine, senza ripetizioni consecutive (per il riassunto del percorso). */
export function pathOf(steps: LifeStep[]): string[] {
  const out: string[] = [];
  for (const s of steps) if (s.event.componentName && out[out.length - 1] !== s.event.componentName) out.push(s.event.componentName);
  return out;
}

/** Indirizzo REST del contenuto di un evento (`ref` del visualizzatore di NiFi). */
export function contentRef(origin: string, e: Pick<ProvEvent, 'id' | 'clusterNodeId'>, direction: 'input' | 'output'): string {
  const q = e.clusterNodeId ? `?clusterNodeId=${encodeURIComponent(e.clusterNodeId)}` : '';
  return `${origin}/nifi-api/provenance-events/${encodeURIComponent(e.id)}/content/${direction}${q}`;
}

/** Pagina "View content" di NiFi per un contenuto (la apre il visualizzatore di StraNiFi, se attivo). */
export function viewerUrl(origin: string, major: number, ref: string): string {
  return major >= 2 ? `${origin}/nifi/#/content-viewer?ref=${encodeURIComponent(ref)}` : `${origin}/nifi-content-viewer/?ref=${encodeURIComponent(ref)}`;
}

export const fmtWait = (ms: number): string =>
  ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3600000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${Math.floor(ms / 3600000)} h ${Math.floor((ms % 3600000) / 60000)} min`;

// ---------------------------------------------------------------------------------------------- confronto del contenuto

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string; a?: number; b?: number };

/** Oltre questo numero di righe diverse il confronto si ferma (resta il riassunto). */
const MAX_DIFF_CELLS = 4_000_000;

/** Differenze riga per riga (LCS dopo aver tolto inizio e fine uguali). `undefined` se il confronto è troppo grande. */
export function lineDiff(before: string, after: string): DiffLine[] | undefined {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_DIFF_CELLS) return undefined;
  // Tabella LCS sulle sole righe diverse.
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
  const out: DiffLine[] = [];
  for (let k = 0; k < start; k++) out.push({ kind: 'same', text: a[k], a: k + 1, b: k + 1 });
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      out.push({ kind: 'same', text: a[start + i], a: start + i + 1, b: start + j + 1 });
      i++;
      j++;
    } else if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
      // A parità le righe tolte vengono prima di quelle aggiunte.
      out.push({ kind: 'del', text: a[start + i], a: start + i + 1 });
      i++;
    } else {
      out.push({ kind: 'add', text: b[start + j], b: start + j + 1 });
      j++;
    }
  }
  for (let k = 0; k < a.length - endA; k++) out.push({ kind: 'same', text: a[endA + k], a: endA + k + 1, b: endB + k + 1 });
  return out;
}

/** Solo le righe cambiate con `context` righe uguali intorno; i tratti uguali lunghi diventano `null` (separatore). */
export function diffHunks(lines: DiffLine[], context = 3): (DiffLine | null)[] {
  const keep = new Uint8Array(lines.length);
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = 1;
  });
  const out: (DiffLine | null)[] = [];
  lines.forEach((l, i) => {
    if (keep[i]) out.push(l);
    else if (!out.length || out[out.length - 1] !== null) out.push(null);
  });
  if (out[out.length - 1] === null) out.pop();
  return out;
}

/** Testo da byte: `undefined` se il contenuto sembra binario. */
export function bytesToText(bytes: Uint8Array): string | undefined {
  const sample = bytes.subarray(0, 8192);
  if (sample.includes(0)) return undefined;
  return new TextDecoder('utf-8').decode(bytes);
}
