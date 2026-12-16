// Live Log: modello puro per unire, filtrare ed esportare eventi di provenance e bulletin di NiFi.
// Nessuna dipendenza da UI o fetch: le chiamate a NiFi sono in nifi/live-log.ts.

import { parseProvTime, type ProvEvent } from './provenance.ts';

export type LogLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
export type LogScope = 'group' | 'selection' | 'all';
export type LiveLogMode = 'progress' | 'trace';

export interface ProcStatusSnap {
  id: string;
  name: string;
  groupId: string;
  groupName: string;
  runStatus: string;
  activeThreads: number;
  flowFilesIn: number;
  flowFilesOut: number;
  tasks: number;
  queuedIn: number;
}

export interface ProcBaseline {
  in: number;
  out: number;
}

export interface ProcProgressRow {
  proc: ProcStatusSnap;
  deltaIn: number;
  deltaOut: number;
  active: boolean;
}

export interface ProvLogEntry {
  kind: 'provenance';
  key: string;
  time: number;
  timeText: string;
  groupId: string;
  componentId: string;
  componentName: string;
  componentType: string;
  eventId: number;
  eventType: string;
  flowFileUuid: string;
  relationship?: string;
  details?: string;
  transitUri?: string;
  parents: string[];
  children: string[];
  inputAvailable: boolean;
  outputAvailable: boolean;
  clusterNodeId?: string;
  clusterNodeAddress?: string;
  /** Riferimento all'evento originale (per aprire dettagli/contenuto). */
  event: ProvEvent;
}

export interface BulletinLogEntry {
  kind: 'bulletin';
  key: string;
  time: number;
  timeText: string;
  groupId: string;
  componentId: string;
  componentName: string;
  componentType: string;
  bulletinId: number;
  level: LogLevel;
  category: string;
  message: string;
  nodeAddress?: string;
}

export type LogEntry = ProvLogEntry | BulletinLogEntry;

export interface LogFilter {
  text?: string;
  kind?: 'all' | 'provenance' | 'bulletin';
  levels?: LogLevel[];
  flowFileUuid?: string;
  includeLineage?: boolean;
  componentId?: string;
  /** Nasconde i DROP dovuti ad Auto-Termination (tipicamente duplicati dopo SEND/ROUTE). */
  hideAutoDrop?: boolean;
}

export interface CompactLogRow {
  entry: LogEntry;
  count: number;
  items: LogEntry[];
}

export const EVENT_SHORT_IT: Record<string, string> = {
  CREATE: 'Creato',
  RECEIVE: 'Ricevuto',
  SEND: 'Inviato',
  DROP: 'Uscito',
  ROUTE: 'Instradato',
  ATTRIBUTES_MODIFIED: 'Attributi',
  CONTENT_MODIFIED: 'Contenuto',
  FORK: 'Diviso',
  JOIN: 'Unito',
  CLONE: 'Copiato',
  REPLAY: 'Replay',
};

function normLevel(raw: unknown): LogLevel {
  const s = String(raw ?? 'INFO').toUpperCase();
  if (s === 'ERROR' || s === 'SEVERE' || s === 'FATAL') return 'ERROR';
  if (s === 'WARN' || s === 'WARNING') return 'WARN';
  if (s === 'DEBUG' || s === 'TRACE') return 'DEBUG';
  return 'INFO';
}

/** Prova a ricavare i millisecondi da un timestamp di bulletin NiFi (ISO, MM/dd/yyyy HH:mm:ss, oppure HH:mm:ss). */
export function parseBulletinTime(raw: unknown, fallbackMs = Date.now()): number {
  if (typeof raw !== 'string' || !raw.trim()) return fallbackMs;
  const s = raw.trim();
  const prov = parseProvTime(s);
  if (!isNaN(prov)) return prov;
  const iso = Date.parse(s);
  if (!isNaN(iso)) return iso;
  // NiFi spesso restituisce solo "HH:mm:ss UTC" o "HH:mm:ss CET" in bulletin.timestamp:
  // lo ancoriamo alla data odierna UTC usando l'orologio locale come riferimento solo per l'ordinamento relativo.
  const hm = s.match(/^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
  if (hm) {
    const d = new Date(fallbackMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +hm[1], +hm[2], +hm[3], Number((hm[4] ?? '0').padEnd(3, '0')));
  }
  return fallbackMs;
}

/** Converte la risposta di `GET /flow/bulletin-board` in voci di log. */
export function parseBulletinEntries(json: any, nowMs = Date.now()): BulletinLogEntry[] {
  const list: any[] = json?.bulletinBoard?.bulletins ?? [];
  const out: BulletinLogEntry[] = [];
  for (const item of list) {
    const b = item?.bulletin ?? item;
    if (!b || b.id == null) continue;
    const bulletinId = Number(b.id);
    if (!isFinite(bulletinId)) continue;
    const timeText = String(b.timestamp ?? item?.timestamp ?? '');
    const time = parseBulletinTime(item?.timestamp ?? b.timestampIso ?? b.timestamp, nowMs);
    out.push({
      kind: 'bulletin',
      key: `bul:${bulletinId}`,
      time,
      timeText,
      groupId: String(b.groupId ?? item?.groupId ?? ''),
      componentId: String(b.sourceId ?? item?.sourceId ?? ''),
      componentName: String(b.sourceName ?? ''),
      componentType: String(b.sourceType ?? ''),
      bulletinId,
      level: normLevel(b.level),
      category: String(b.category ?? ''),
      message: String(b.message ?? ''),
      nodeAddress: b.nodeAddress || item?.nodeAddress || undefined,
    });
  }
  return out;
}

/** Converte eventi di provenance in voci di log. */
export function provenanceToLogEntries(events: ProvEvent[]): ProvLogEntry[] {
  return events.map((e) => ({
    kind: 'provenance',
    key: `prov:${e.clusterNodeId ?? ''}:${e.eventId}`,
    time: e.time,
    timeText: e.timeText,
    groupId: e.groupId,
    componentId: e.componentId,
    componentName: e.componentName,
    componentType: e.componentType,
    eventId: e.eventId,
    eventType: e.type,
    flowFileUuid: e.flowFileUuid,
    relationship: e.relationship,
    details: e.details,
    transitUri: e.transitUri,
    parents: e.parents,
    children: e.children,
    inputAvailable: e.inputAvailable,
    outputAvailable: e.outputAvailable,
    clusterNodeId: e.clusterNodeId,
    clusterNodeAddress: e.clusterNodeAddress,
    event: e,
  }));
}

function compareEntries(a: LogEntry, b: LogEntry): number {
  const ta = isNaN(a.time) ? 0 : a.time;
  const tb = isNaN(b.time) ? 0 : b.time;
  if (ta !== tb) return ta - tb;
  if (a.kind === 'provenance' && b.kind === 'provenance') return a.eventId - b.eventId;
  if (a.kind === 'bulletin' && b.kind === 'bulletin') return a.bulletinId - b.bulletinId;
  // A parità di millisecondo: prima l'evento di provenance, poi l'eventuale bulletin collegato.
  return a.kind === 'provenance' ? -1 : 1;
}

/** Unisce, deduplica per chiave, ordina cronologicamente e mantiene al massimo `maxRows` voci recenti. */
export function mergeLogEntries(existing: LogEntry[], incoming: LogEntry[], maxRows = 2000): LogEntry[] {
  if (!incoming.length && existing.length <= maxRows) return existing;
  const byKey = new Map<string, LogEntry>();
  for (const e of existing) byKey.set(e.key, e);
  for (const e of incoming) byKey.set(e.key, e);
  const sorted = [...byKey.values()].sort(compareEntries);
  return sorted.length > maxRows ? sorted.slice(sorted.length - maxRows) : sorted;
}

/** Verifica se una voce appartiene all'ambito scelto (`group`, `selection`, `all`). */
export function matchesScope(
  entry: LogEntry,
  scope: LogScope,
  groupIds: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
): boolean {
  if (scope === 'all') return true;
  if (scope === 'selection') {
    if (!selectedIds.size && !groupIds.size) return false;
    return selectedIds.has(entry.componentId) || (!!entry.groupId && groupIds.has(entry.groupId));
  }
  // scope === 'group'
  return (!!entry.groupId && groupIds.has(entry.groupId)) || selectedIds.has(entry.componentId);
}

/** Ricava l'insieme degli UUID collegati (padri e figli) presenti nello stream. */
export function relatedUuids(entries: readonly LogEntry[], rootUuid: string): Set<string> {
  const set = new Set<string>([rootUuid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of entries) {
      if (e.kind !== 'provenance') continue;
      const hit = set.has(e.flowFileUuid) || e.parents.some((p) => set.has(p)) || e.children.some((c) => set.has(c));
      if (!hit) continue;
      if (e.flowFileUuid && !set.has(e.flowFileUuid)) {
        set.add(e.flowFileUuid);
        changed = true;
      }
      for (const p of e.parents) {
        if (!set.has(p)) {
          set.add(p);
          changed = true;
        }
      }
      for (const c of e.children) {
        if (!set.has(c)) {
          set.add(c);
          changed = true;
        }
      }
    }
  }
  return set;
}

/** Filtra le voci di log per tipo, livello, flowfile, componente e testo libero. */
export function filterLogEntries(entries: readonly LogEntry[], filter: LogFilter): LogEntry[] {
  const q = filter.text?.trim().toLowerCase() ?? '';
  const levelSet = filter.levels?.length ? new Set(filter.levels) : null;
  const uuidSet =
    filter.flowFileUuid && filter.includeLineage
      ? relatedUuids(entries, filter.flowFileUuid)
      : filter.flowFileUuid
        ? new Set([filter.flowFileUuid])
        : null;

  return entries.filter((e) => {
    if (filter.kind === 'provenance' && e.kind !== 'provenance') return false;
    if (filter.kind === 'bulletin' && e.kind !== 'bulletin') return false;
    if (
      filter.hideAutoDrop &&
      e.kind === 'provenance' &&
      e.eventType === 'DROP' &&
      /auto-terminated/i.test(e.details ?? '')
    ) {
      return false;
    }
    if (filter.componentId && e.componentId !== filter.componentId) return false;
    if (uuidSet) {
      if (e.kind !== 'provenance' || !uuidSet.has(e.flowFileUuid)) return false;
    }
    if (levelSet && e.kind === 'bulletin' && !levelSet.has(e.level)) return false;
    if (levelSet && e.kind === 'provenance' && filter.kind !== 'all') return false;
    if (!q) return true;
    const hay =
      e.kind === 'bulletin'
        ? `${e.level} ${e.componentName} ${e.componentType} ${e.category} ${e.message}`
        : `${e.eventType} ${e.componentName} ${e.componentType} ${e.flowFileUuid} ${e.relationship ?? ''} ${e.details ?? ''}`;
    return hay.toLowerCase().includes(q);
  });
}

function groupSignature(e: LogEntry): string {
  if (e.kind === 'bulletin') {
    return `b|${e.level}|${e.componentId}|${e.message}`;
  }
  return `p|${e.eventType}|${e.componentId}|${e.relationship ?? ''}|${e.details ?? ''}`;
}

/** Raggruppa righe consecutive identiche per tipo/componente/esito in un'unica voce con contatore `×N`. */
export function compactLogRows(entries: readonly LogEntry[]): CompactLogRow[] {
  const out: CompactLogRow[] = [];
  let prevSig = '';
  for (const e of entries) {
    const sig = groupSignature(e);
    const last = out[out.length - 1];
    if (last && sig === prevSig) {
      last.count += 1;
      last.items.push(e);
      last.entry = e;
    } else {
      out.push({ entry: e, count: 1, items: [e] });
      prevSig = sig;
    }
  }
  return out;
}

/** Formatta una riga per l'esportazione testuale (.log). */
export function formatLogLine(e: LogEntry, count = 1): string {
  const time = e.timeText || (isNaN(e.time) ? '' : new Date(e.time).toISOString());
  const comp = e.componentName || e.componentId || '-';
  const mult = count > 1 ? ` (x${count})` : '';
  if (e.kind === 'bulletin') {
    return `${time} [${e.level}] ${comp}${mult}: ${e.message}`;
  }
  const label = EVENT_SHORT_IT[e.eventType] ?? e.eventType;
  const rel = e.relationship ? ` -> ${e.relationship}` : '';
  const det = e.details ? ` (${e.details})` : '';
  return `${time} [${label}] ${comp}${mult} | ff=${e.flowFileUuid}${rel}${det}`;
}

export function formatLogText(entries: readonly LogEntry[], compact = true): string {
  const errs = entries.filter((e) => e.kind === 'bulletin' && e.level === 'ERROR').length;
  const warns = entries.filter((e) => e.kind === 'bulletin' && e.level === 'WARN').length;
  const ffs = new Set(entries.filter((e) => e.kind === 'provenance').map((e) => e.flowFileUuid)).size;
  const head = `# StraNiFi Live Log — righe=${entries.length} errori=${errs} warn=${warns} flowfile=${ffs}`;
  const body = compact
    ? compactLogRows(entries).map((r) => formatLogLine(r.entry, r.count))
    : entries.map((e) => formatLogLine(e));
  return [head, ...body].join('\n');
}

export function formatLogJson(entries: readonly LogEntry[]): string {
  return JSON.stringify(
    entries.map((e) =>
      e.kind === 'bulletin'
        ? {
            kind: e.kind,
            time: e.timeText,
            level: e.level,
            groupId: e.groupId,
            componentId: e.componentId,
            componentName: e.componentName,
            category: e.category,
            message: e.message,
          }
        : {
            kind: e.kind,
            time: e.timeText,
            eventId: e.eventId,
            eventType: e.eventType,
            groupId: e.groupId,
            componentId: e.componentId,
            componentName: e.componentName,
            flowFileUuid: e.flowFileUuid,
            relationship: e.relationship,
            details: e.details,
          },
    ),
    null,
    2,
  );
}

/** Formatta una data in stile NiFi per `startDate` di `/provenance` ("MM/dd/yyyy HH:mm:ss z"). */
export function formatNiFiProvDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

/** Estrae lo stato dei processor e le code in ingresso da `/flow/process-groups/{id}/status?recursive=true`. */
export function parseStatusSnapshot(json: any): {
  procs: ProcStatusSnap[];
  groupIds: Set<string>;
  componentGroup: Map<string, string>;
} {
  const groupIds = new Set<string>();
  const componentGroup = new Map<string, string>();
  const queuedByDest = new Map<string, number>();
  const procs: ProcStatusSnap[] = [];

  const walk = (g: any) => {
    if (!g?.id) return;
    const gid = String(g.id);
    const gname = String(g.name ?? '');
    groupIds.add(gid);
    componentGroup.set(gid, gid);

    for (const c of g.connectionStatusSnapshots ?? []) {
      const x = c.connectionStatusSnapshot;
      if (x?.destinationId) {
        const dest = String(x.destinationId);
        queuedByDest.set(dest, (queuedByDest.get(dest) ?? 0) + Number(x.flowFilesQueued ?? 0));
      }
    }
    for (const p of g.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      if (!x?.id) continue;
      const id = String(x.id);
      componentGroup.set(id, gid);
      procs.push({
        id,
        name: String(x.name ?? id),
        groupId: gid,
        groupName: gname,
        runStatus: String(x.runStatus ?? 'Stopped'),
        activeThreads: Number(x.activeThreadCount ?? 0),
        flowFilesIn: Number(x.flowFilesIn ?? 0),
        flowFilesOut: Number(x.flowFilesOut ?? 0),
        tasks: Number(x.taskCount ?? 0),
        queuedIn: 0,
      });
    }
    for (const child of g.processGroupStatusSnapshots ?? []) {
      const cg = child.processGroupStatusSnapshot;
      if (cg?.id) {
        componentGroup.set(String(cg.id), gid);
        walk(cg);
      }
    }
  };

  walk(json?.processGroupStatus?.aggregateSnapshot);
  for (const p of procs) p.queuedIn = queuedByDest.get(p.id) ?? 0;
  return { procs, groupIds, componentGroup };
}

/** Calcola i delta dall'avvio del monitoraggio e ordina i processor per attività/coda. */
export function computeProgress(
  procs: readonly ProcStatusSnap[],
  baseline: ReadonlyMap<string, ProcBaseline>,
): ProcProgressRow[] {
  const rows: ProcProgressRow[] = procs.map((proc) => {
    const base = baseline.get(proc.id);
    const deltaIn = base ? Math.max(0, proc.flowFilesIn - base.in) : 0;
    const deltaOut = base ? Math.max(0, proc.flowFilesOut - base.out) : 0;
    const active = deltaIn > 0 || deltaOut > 0 || proc.activeThreads > 0 || proc.queuedIn > 0;
    return { proc, deltaIn, deltaOut, active };
  });
  rows.sort((a, b) => {
    if (a.proc.activeThreads !== b.proc.activeThreads) return b.proc.activeThreads - a.proc.activeThreads;
    if (a.proc.queuedIn !== b.proc.queuedIn) return b.proc.queuedIn - a.proc.queuedIn;
    const da = a.deltaIn + a.deltaOut;
    const db = b.deltaIn + b.deltaOut;
    if (da !== db) return db - da;
    return a.proc.name.localeCompare(b.proc.name);
  });
  return rows;
}
