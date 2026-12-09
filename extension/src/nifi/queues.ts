// Code dei flowfile: elenco, dettagli, contenuto, svuotamento. Le richieste di NiFi sono asincrone:
// si crea la richiesta, si aspetta che finisca, poi la si cancella.

import { decodeContent, toBase64 } from '../model/highway.ts';
import type { NiFiApi } from './api.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function asyncRequest(api: NiFiApi, base: string, field: 'listingRequest' | 'dropRequest', timeoutMs = 20000): Promise<any> {
  let r = (await api.post(base, {}))[field];
  const until = Date.now() + timeoutMs;
  while (!r.finished && Date.now() < until) {
    await sleep(200);
    r = (await api.get(`${base}/${r.id}`))[field];
  }
  await api.delete(`${base}/${r.id}`).catch(() => {});
  if (!r.finished) throw new Error(`NiFi non ha completato la richiesta sulla coda (${field}).`);
  if (r.failureReason) throw new Error(r.failureReason);
  return r;
}

export interface QueuedFlowFile {
  uuid: string;
  filename?: string;
  size: number;
  penalized: boolean;
  /** In cluster: il nodo che ha il flowfile. NiFi lo vuole per leggerne attributi e contenuto. */
  clusterNodeId?: string;
}

/** `?clusterNodeId=…` quando il flowfile sta su un nodo di un cluster, altrimenti niente. */
const onNode = (node?: string) => (node ? `?clusterNodeId=${encodeURIComponent(node)}` : '');

/** Primi flowfile in coda (NiFi ne elenca al massimo 100). */
export async function listQueue(api: NiFiApi, connId: string): Promise<QueuedFlowFile[]> {
  const r = await asyncRequest(api, `/flowfile-queues/${connId}/listing-requests`, 'listingRequest');
  return (r.flowFileSummaries ?? []).map((f: any) => ({
    uuid: f.uuid,
    filename: f.filename,
    size: f.size ?? 0,
    penalized: !!f.penalized,
    ...(f.clusterNodeId ? { clusterNodeId: f.clusterNodeId } : {}),
  }));
}

export async function flowFileAttributes(
  api: NiFiApi,
  connId: string,
  uuid: string,
  node?: string,
): Promise<{ attributes: Record<string, string>; size: number }> {
  const r = await api.get(`/flowfile-queues/${connId}/flowfiles/${uuid}${onNode(node)}`);
  return { attributes: r.flowFile.attributes ?? {}, size: r.flowFile.size ?? 0 };
}

export const MAX_CONTENT = 1024 * 1024;

export async function flowFileContent(
  api: NiFiApi,
  connId: string,
  uuid: string,
  size: number,
  max = MAX_CONTENT,
  node?: string,
): Promise<{ content?: string; binary?: boolean; tooBig?: boolean; base64?: string }> {
  if (size === 0) return { content: '' };
  if (size > max) return { tooBig: true };
  const buf = await api.bytes(`/flowfile-queues/${connId}/flowfiles/${uuid}/content${onNode(node)}`);
  const d = decodeContent(buf);
  return d.binary ? { binary: true, base64: toBase64(new Uint8Array(buf)) } : { content: d.text };
}

export async function dropQueue(api: NiFiApi, connId: string): Promise<number> {
  const r = await asyncRequest(api, `/flowfile-queues/${connId}/drop-requests`, 'dropRequest');
  return r.droppedCount ?? 0;
}
