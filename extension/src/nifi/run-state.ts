// Stato dei processor su NiFi: avvio, arresto, abilitazione e disabilitazione immediati (non passano dalla bozza).

import type { NiFiApi } from './api.ts';

export type RunState = 'RUNNING' | 'STOPPED' | 'DISABLED';

/**
 * Passaggi per arrivare a uno stato: NiFi non va direttamente da disabilitato ad avviato né da avviato a
 * disabilitato, si passa da fermo.
 */
export function stepsTo(now: string, target: RunState): RunState[] {
  if (now === target) return [];
  if (target === 'RUNNING' && now === 'DISABLED') return ['STOPPED', 'RUNNING'];
  if (target === 'DISABLED' && now === 'RUNNING') return ['STOPPED', 'DISABLED'];
  return [target];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Porta un processor allo stato indicato. Un processor appena fermato può avere ancora thread attivi: si riprova. */
export async function setProcessorState(api: NiFiApi, id: string, target: RunState): Promise<void> {
  let entity = await api.get(`/processors/${id}`);
  for (const state of stepsTo(entity.component?.state ?? 'STOPPED', target)) {
    for (let attempt = 0; ; attempt++) {
      try {
        entity = await api.put(`/processors/${id}/run-status`, {
          revision: { version: entity.revision.version, clientId: api.clientId },
          state,
          disconnectedNodeAcknowledged: false,
        });
        break;
      } catch (e) {
        if (attempt >= 10 || state !== 'DISABLED') throw e;
        await sleep(500);
        entity = await api.get(`/processors/${id}`);
      }
    }
  }
}

/** Stato di un processor come lo mostra Structure. */
export type ShownState = 'running' | 'stopped' | 'disabled' | 'invalid' | 'validating';

/** Stato di ogni processor (per id NiFi) dalla risposta di /flow/process-groups/{id}/status?recursive=true. */
export function runStatesFromStatus(json: any): Map<string, ShownState> {
  const out = new Map<string, ShownState>();
  const walk = (g: any) => {
    if (!g) return;
    for (const p of g.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      const st = String(x?.runStatus ?? '').toLowerCase();
      if (x?.id && ['running', 'stopped', 'disabled', 'invalid', 'validating'].includes(st)) out.set(x.id, st as ShownState);
    }
    for (const child of g.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(json?.processGroupStatus?.aggregateSnapshot);
  return out;
}

/** Flowfile in coda per ogni connection (id → numero) dalla risposta di /flow/process-groups/{id}/status?recursive=true. */
export function queuedFromStatus(json: any): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (g: any) => {
    if (!g) return;
    for (const c of g.connectionStatusSnapshots ?? []) {
      const x = c.connectionStatusSnapshot;
      if (x?.id) out.set(x.id, x.flowFilesQueued ?? 0);
    }
    for (const child of g.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(json?.processGroupStatus?.aggregateSnapshot);
  return out;
}

export async function fetchQueued(api: NiFiApi, groupId: string): Promise<Map<string, number>> {
  return queuedFromStatus(await api.get(`/flow/process-groups/${groupId}/status?recursive=true`));
}

/** Una sola richiesta per tutto il gruppo, sottogruppi compresi. */
export async function fetchRunStates(api: NiFiApi, groupId: string): Promise<Map<string, ShownState>> {
  return runStatesFromStatus(await api.get(`/flow/process-groups/${groupId}/status?recursive=true`));
}
