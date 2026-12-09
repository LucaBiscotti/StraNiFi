// "View content" di NiFi: la pagina del visualizzatore riceve nel parametro `ref` l'indirizzo REST del contenuto.
//   1.x: /nifi-content-viewer/?ref=<url>&clientId=…
//   2.x: /nifi/#/content-viewer?ref=<url>&mimeType=…&clientId=…
// Il contenuto viene da una coda (flowfile-queues/<connessione>/flowfiles/<uuid>/content) o dalla provenance
// (provenance-events/<id>/content/input|output); da lì si ricavano anche attributi e dettagli.

import type { NiFiApi } from './api.ts';

export type ContentRef =
  | { kind: 'queue'; connectionId: string; flowFileId: string; query: string; contentPath: string }
  | { kind: 'provenance'; eventId: string; direction: 'input' | 'output'; query: string; contentPath: string }
  | { kind: 'other'; query: string; contentPath: string };

/** Il `ref` (assoluto o relativo) → percorso sotto /nifi-api, con la query (es. clusterNodeId). */
export function parseRef(ref: string): ContentRef | null {
  let url: URL;
  try {
    url = new URL(ref, 'https://nifi.invalid/');
  } catch {
    return null;
  }
  const i = url.pathname.indexOf('/nifi-api/');
  if (i < 0) return null;
  const path = url.pathname.slice(i + '/nifi-api'.length);
  const query = url.search;
  const contentPath = path + query;
  let m = path.match(/^\/flowfile-queues\/([^/]+)\/flowfiles\/([^/]+)\/content\/?$/);
  if (m) return { kind: 'queue', connectionId: decodeURIComponent(m[1]), flowFileId: decodeURIComponent(m[2]), query, contentPath };
  m = path.match(/^\/provenance-events\/([^/]+)\/content\/(input|output)\/?$/);
  if (m) return { kind: 'provenance', eventId: decodeURIComponent(m[1]), direction: m[2] as 'input' | 'output', query, contentPath };
  return { kind: 'other', query, contentPath };
}

/** Parametri della pagina, sia nella query sia dopo il "#" (rotte Angular della 2.x). */
function pageParams(loc: { search: string; hash: string }): URLSearchParams {
  const p = new URLSearchParams(loc.search);
  const q = loc.hash.indexOf('?');
  if (q >= 0) new URLSearchParams(loc.hash.slice(q + 1)).forEach((v, k) => p.set(k, v));
  return p;
}

/** La pagina è un "View content" di NiFi? Ne ricava `ref` e il tipo indicato da NiFi. */
export function viewerTarget(loc: { pathname: string; search: string; hash: string }): { ref: string; mimeType?: string } | null {
  const isViewer = /\/nifi-content-viewer\//.test(loc.pathname) || /content-viewer/.test(loc.hash);
  if (!isViewer) return null;
  const p = pageParams(loc);
  const ref = p.get('ref');
  if (!ref || !parseRef(ref)) return null;
  return { ref, mimeType: p.get('mimeType') || undefined };
}

/** Lo stesso indirizzo della pagina con un altro `ref` (per passare a un altro flowfile della coda). */
export function withRef(href: string, ref: string): string {
  const url = new URL(href);
  const q = url.hash.indexOf('?');
  if (q >= 0) {
    const p = new URLSearchParams(url.hash.slice(q + 1));
    p.set('ref', ref);
    url.hash = url.hash.slice(0, q + 1) + p.toString();
  } else url.searchParams.set('ref', ref);
  return url.toString();
}

export interface AttributeRow {
  name: string;
  value: string | null;
  /** Provenance: valore prima dell'evento, se diverso. */
  previous?: string | null;
}

export interface ContentDetails {
  title: string;
  filename?: string;
  mime?: string;
  size?: number;
  attributes: AttributeRow[];
  /** Altre informazioni (in coda da, lineage, claim, evento…), già leggibili. */
  info: [string, string][];
  connectionId?: string;
  flowFileId?: string;
}

const dur = (ms: unknown) => {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '';
  const s = Math.floor(n / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${(n / 1000).toFixed(1)} s`;
};

/** Attributi in ordine: prima i principali, poi in ordine alfabetico. */
export const CORE_ATTRS = ['filename', 'path', 'absolute.path', 'mime.type', 'uuid', 'fileSize', 'entryDate', 'lineageStartDate'];

export function sortAttributes(rows: AttributeRow[]): AttributeRow[] {
  const rank = (n: string) => {
    const i = CORE_ATTRS.indexOf(n);
    return i < 0 ? CORE_ATTRS.length : i;
  };
  return [...rows].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** Dettagli e attributi del flowfile a cui punta `ref`. Gli errori (permessi, flowfile già uscito) non bloccano. */
export async function fetchDetails(api: NiFiApi, ref: ContentRef): Promise<ContentDetails> {
  if (ref.kind === 'queue') {
    const ff = (await api.get<any>(`/flowfile-queues/${ref.connectionId}/flowfiles/${ref.flowFileId}${ref.query}`)).flowFile;
    const attrs: Record<string, string> = ff.attributes ?? {};
    const info: [string, string][] = [];
    let title = '';
    try {
      const c = (await api.get<any>(`/connections/${ref.connectionId}`)).component;
      const name = c?.name ? `"${c.name}" ` : '';
      title = `${name}${c?.source?.name ?? '?'} → ${c?.destination?.name ?? '?'}`;
      if (c?.selectedRelationships?.length) info.push(['Relationship', c.selectedRelationships.join(', ')]);
    } catch {
      /* senza permessi sulla connessione: solo il flowfile */
    }
    if (ff.position !== undefined) info.push(['Posizione in coda', String(ff.position)]);
    if (ff.queuedDuration !== undefined) info.push(['In coda da', dur(ff.queuedDuration)]);
    if (ff.lineageDuration !== undefined) info.push(['Età (lineage)', dur(ff.lineageDuration)]);
    if (ff.penalized) info.push(['Penalizzato', ff.penaltyExpiresIn ? `sì, per altri ${dur(ff.penaltyExpiresIn)}` : 'sì']);
    if (ff.clusterNodeAddress) info.push(['Nodo', ff.clusterNodeAddress]);
    if (ff.contentClaimContainer) {
      info.push(['Content claim', `${ff.contentClaimContainer} / ${ff.contentClaimSection} / ${ff.contentClaimIdentifier}`]);
      info.push(['Offset nel claim', String(ff.contentClaimOffset ?? 0)]);
    }
    return {
      title,
      filename: ff.filename ?? attrs.filename,
      mime: attrs['mime.type'],
      size: ff.size,
      attributes: sortAttributes(Object.entries(attrs).map(([name, value]) => ({ name, value }))),
      info,
      connectionId: ref.connectionId,
      flowFileId: ref.flowFileId,
    };
  }
  if (ref.kind === 'provenance') {
    const ev = (await api.get<any>(`/provenance-events/${ref.eventId}${ref.query}`)).provenanceEvent;
    const input = ref.direction === 'input';
    const attributes: AttributeRow[] = (ev.attributes ?? []).map((a: any) => {
      // Il contenuto di ingresso va con i valori di prima; quello di uscita con quelli dopo l'evento.
      const value = input ? (a.previousValue ?? null) : (a.value ?? null);
      const other = input ? (a.value ?? null) : (a.previousValue ?? null);
      return { name: a.name, value, ...(other !== value ? { previous: other } : {}) };
    });
    const attr = (n: string) => attributes.find((a) => a.name === n)?.value ?? undefined;
    const info: [string, string][] = [
      ['Evento', `${ev.eventType} #${ev.eventId}`],
      ['Componente', `${ev.componentName ?? ''} (${ev.componentType ?? ''})`],
      ['Ora', ev.eventTime ?? ''],
      ['Contenuto', input ? 'in ingresso (prima dell\'evento)' : 'in uscita (dopo l\'evento)'],
    ];
    if (ev.relationship) info.push(['Relationship', ev.relationship]);
    if (ev.details) info.push(['Dettagli', ev.details]);
    if (ev.clusterNodeAddress) info.push(['Nodo', ev.clusterNodeAddress]);
    return {
      title: `Provenance: ${ev.eventType} su ${ev.componentName ?? '?'}`,
      filename: attr('filename'),
      mime: attr('mime.type'),
      size: input ? ev.inputContentClaimFileSizeBytes : ev.outputContentClaimFileSizeBytes,
      attributes: sortAttributes(attributes),
      info,
      flowFileId: ev.flowFileUuid,
    };
  }
  return { title: '', attributes: [], info: [] };
}

/** Indirizzo REST del contenuto di un altro flowfile della stessa coda (stessa query, es. il nodo del cluster). */
export function siblingRef(ref: string, flowFileId: string, clusterNodeId?: string): string {
  const out = ref.replace(/(\/flowfiles\/)[^/?]+(\/content)/, `$1${encodeURIComponent(flowFileId)}$2`);
  if (!clusterNodeId) return out;
  // In un cluster ogni flowfile sta su un nodo: il nodo giusto va nella query.
  const absolute = /^[a-z]+:\/\//i.test(out);
  const u = new URL(out, 'https://nifi.invalid/');
  u.searchParams.set('clusterNodeId', clusterNodeId);
  return absolute ? u.toString() : u.pathname + u.search;
}
