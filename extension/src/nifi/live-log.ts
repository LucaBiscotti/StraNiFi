// Chiamate REST a NiFi per il Live Log (Bulletin Board, Provenance incrementale, ambito sottoalbero e script Groovy).

import {
  formatNiFiProvDate,
  parseBulletinEntries,
  parseStatusSnapshot,
  type BulletinLogEntry,
  type ProcStatusSnap,
} from '../model/live-log.ts';
import { eventsOf, type ProvEvent } from '../model/provenance.ts';
import { statsSnapshotOf, type StatsSnapshot } from '../model/highway-stats.ts';
import type { NiFiApi } from './api.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SubtreeScope {
  groupIds: Set<string>;
  /** Mappa componentId -> groupId per centrare i componenti sul canvas. */
  componentGroup: Map<string, string>;
  procs: ProcStatusSnap[];
  /** Contatori per le statistiche dei processor evidenziati. */
  stats: StatsSnapshot;
}

/** Raccoglie tutti i process group del sottoalbero, la mappa componente -> gruppo e lo stato dei processor. */
export async function collectSubtreeScope(api: NiFiApi, rootGroupId: string): Promise<SubtreeScope> {
  const json = await api.get(`/flow/process-groups/${encodeURIComponent(rootGroupId)}/status?recursive=true`);
  const res = parseStatusSnapshot(json);
  res.groupIds.add(rootGroupId);
  return { ...res, stats: statsSnapshotOf(json?.processGroupStatus?.aggregateSnapshot) };
}

/** Legge gli ultimi bulletin da `/flow/bulletin-board` (opzionalmente dopo `afterId`). */
export async function fetchBulletinsSince(
  api: NiFiApi,
  opts: { afterId?: number; limit?: number } = {},
): Promise<BulletinLogEntry[]> {
  const params = new URLSearchParams();
  params.set('limit', String(opts.limit ?? 200));
  if (opts.afterId != null && isFinite(opts.afterId)) params.set('after', String(opts.afterId));
  const json = await api.get(`/flow/bulletin-board?${params.toString()}`);
  return parseBulletinEntries(json);
}

/** Esegue una query di provenance recente senza filtri di ricerca (ultimi eventi fino a `maxResults`). */
export async function fetchRecentProvenance(
  api: NiFiApi,
  opts: { startMs?: number; maxResults?: number; signal?: { aborted: boolean } } = {},
): Promise<{ events: ProvEvent[]; errors: string[] }> {
  const request: Record<string, unknown> = {
    maxResults: opts.maxResults ?? 200,
    summarize: false,
    incrementalResults: false,
  };
  if (opts.startMs != null && isFinite(opts.startMs)) {
    request.startDate = formatNiFiProvDate(opts.startMs);
  }
  let res = (await api.post('/provenance', { provenance: { request } })).provenance;
  const id = res.id;
  try {
    for (let i = 0; i < 80 && !res.finished && !opts.signal?.aborted; i++) {
      await sleep(i < 4 ? 150 : 300);
      res = (await api.get(`/provenance/${encodeURIComponent(id)}`)).provenance;
    }
    return { events: eventsOf({ provenance: res }), errors: res.results?.errors ?? [] };
  } finally {
    await api.delete(`/provenance/${encodeURIComponent(id)}`).catch(() => undefined);
  }
}

export interface QuietScriptProc {
  id: string;
  name: string;
  groupId: string;
  bulletinLevel: string;
}

const SCRIPT_TYPE_RE = /\.(ExecuteScript|InvokeScriptedProcessor)$/;

/** Trova eventuali processor di script (Groovy ecc.) con Bulletin Level > INFO, i cui `log.info` resterebbero nascosti. */
export async function findQuietScriptProcessors(api: NiFiApi, groupIds: Iterable<string>): Promise<QuietScriptProc[]> {
  const out: QuietScriptProc[] = [];
  const list = [...groupIds].slice(0, 15);
  for (const gid of list) {
    try {
      const res = await api.get(`/process-groups/${encodeURIComponent(gid)}/processors`);
      for (const p of res?.processors ?? []) {
        const c = p.component;
        if (!c?.id || !SCRIPT_TYPE_RE.test(String(c.type ?? ''))) continue;
        const lvl = String(c.config?.bulletinLevel ?? 'WARN').toUpperCase();
        if (lvl !== 'INFO' && lvl !== 'DEBUG' && lvl !== 'TRACE') {
          out.push({ id: String(c.id), name: String(c.name ?? c.id), groupId: gid, bulletinLevel: lvl });
        }
      }
    } catch {
      // Un gruppo può non essere leggibile dall'utente: si ignora senza bloccare il log.
    }
  }
  return out;
}

/** Imposta il Bulletin Level di un processor a INFO, mantenendo la revisione corrente. */
export async function setProcessorBulletinInfo(api: NiFiApi, procId: string): Promise<void> {
  const entity = await api.get(`/processors/${encodeURIComponent(procId)}`);
  await api.put(`/processors/${encodeURIComponent(procId)}`, {
    revision: { version: entity.revision.version, clientId: api.clientId },
    component: { id: procId, config: { bulletinLevel: 'INFO' } },
  });
}
