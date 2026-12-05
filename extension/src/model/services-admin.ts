// Controller service gestiti direttamente su NiFi, fuori dalla bozza: quelli a livello di controller
// (usati da reporting task, registry client, regole di analisi) che non appartengono a nessun process group.
// Ogni operazione è immediata: l'interfaccia chiede conferma prima.

import type { NiFiApi } from '../nifi/api.ts';
import { parseService, type SnapService } from '../nifi/snapshot.ts';
import type { TypeRef } from '../nifi/types.ts';
import { enableService, setServiceState } from './sync.ts';

export async function fetchControllerServices(api: NiFiApi): Promise<SnapService[]> {
  const r = await api.get('/flow/controller/controller-services');
  return (r.controllerServices ?? []).filter((e: any) => e.component).map(parseService);
}

export async function createControllerService(api: NiFiApi, ref: TypeRef, name: string): Promise<string> {
  const component: Record<string, unknown> = { name, type: ref.type };
  if (ref.bundle) component.bundle = ref.bundle;
  const res = await api.post('/controller/controller-services', { revision: api.revision(), component });
  return res.id;
}

const running = (s: any) =>
  (s.component?.referencingComponents ?? []).filter((r: any) => r.component?.state === 'RUNNING').map((r: any) => r.component?.name ?? r.id);

/**
 * Aggiorna nome e property di un servizio. Se è attivo lo disattiva, lo aggiorna e lo riattiva;
 * se qualcuno che lo usa è in esecuzione si ferma prima di toccare niente.
 */
export async function updateServiceNow(api: NiFiApi, id: string, change: { name?: string; properties?: Record<string, string | null> }) {
  const path = `/controller-services/${id}`;
  const cur = await api.get(path);
  const wasOn = ['ENABLED', 'ENABLING'].includes(cur.component?.state);
  if (wasOn) {
    const run = running(cur);
    if (run.length) throw new Error(`Ferma prima: ${run.join(', ')}.`);
    await setServiceState(api, id, 'DISABLED');
  }
  const now = await api.get(path);
  await api.put(path, { revision: { ...now.revision, clientId: api.clientId }, component: { id, ...change } });
  if (wasOn) {
    const why = await enableService(api, id);
    if (why) throw new Error(`Aggiornato, ma non riattivato: ${why}`);
  }
}

/** Attiva o disattiva. Ritorna il motivo se NiFi non lo attiva (servizio non valido). */
export async function switchServiceNow(api: NiFiApi, id: string, on: boolean): Promise<string | undefined> {
  if (on) return enableService(api, id);
  const run = running(await api.get(`/controller-services/${id}`));
  if (run.length) return `Ferma prima: ${run.join(', ')}.`;
  await setServiceState(api, id, 'DISABLED');
  return undefined;
}

export async function deleteServiceNow(api: NiFiApi, id: string) {
  const cur = await api.get(`/controller-services/${id}`);
  if (cur.component?.state !== 'DISABLED') await setServiceState(api, id, 'DISABLED');
  await api.deleteComponent(`/controller-services/${id}`);
}
