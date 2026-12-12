// Query di provenance: NiFi la esegue in modo asincrono (POST, poi GET finché `finished`, poi DELETE).

import { eventsOf, parseEvent, provenanceRequest, searchFields, type ProvEvent, type SearchField } from '../model/provenance.ts';
import type { NiFiApi } from './api.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchSearchFields(api: NiFiApi): Promise<SearchField[]> {
  return searchFields(await api.get('/provenance/search-options'));
}

export interface ProvQuery {
  field: string;
  value: string;
  maxResults?: number;
  /** Interrompe l'attesa (la query su NiFi viene comunque cancellata). */
  signal?: { aborted: boolean };
}

/** Esegue la ricerca e restituisce gli eventi trovati, più l'eventuale messaggio di NiFi (es. indice in costruzione). */
export async function searchProvenance(api: NiFiApi, q: ProvQuery): Promise<{ events: ProvEvent[]; errors: string[] }> {
  let res = (await api.post('/provenance', provenanceRequest(q.field, q.value, { maxResults: q.maxResults }))).provenance;
  const id = res.id;
  try {
    for (let i = 0; i < 300 && !res.finished && !q.signal?.aborted; i++) {
      await sleep(i < 5 ? 200 : 500);
      res = (await api.get(`/provenance/${encodeURIComponent(id)}`)).provenance;
    }
    if (!res.finished && !q.signal?.aborted) throw new Error('NiFi non ha finito la ricerca in tempo: riprova con un valore più preciso.');
    return { events: eventsOf({ provenance: res }), errors: res.results?.errors ?? [] };
  } finally {
    await api.delete(`/provenance/${encodeURIComponent(id)}`).catch(() => undefined);
  }
}

/** Un evento completo (con attributi), con il nodo del cluster se serve. */
export async function fetchEvent(api: NiFiApi, e: Pick<ProvEvent, 'id' | 'clusterNodeId'>): Promise<ProvEvent> {
  const q = e.clusterNodeId ? `?clusterNodeId=${encodeURIComponent(e.clusterNodeId)}` : '';
  return parseEvent((await api.get(`/provenance-events/${encodeURIComponent(e.id)}${q}`)).provenanceEvent);
}

/** Contenuto prima o dopo l'evento. */
export async function fetchEventContent(api: NiFiApi, e: Pick<ProvEvent, 'id' | 'clusterNodeId'>, direction: 'input' | 'output'): Promise<Uint8Array> {
  const q = e.clusterNodeId ? `?clusterNodeId=${encodeURIComponent(e.clusterNodeId)}` : '';
  return new Uint8Array(await api.bytes(`/provenance-events/${encodeURIComponent(e.id)}/content/${direction}${q}`));
}
