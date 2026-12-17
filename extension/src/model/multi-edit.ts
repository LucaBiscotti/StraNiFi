// Structure, più nodi selezionati: le relationship che i processor scelti hanno in comune, con la destinazione di
// ognuna (la stessa per tutti o "diverse"), e il cambio della destinazione su tutti insieme.

import type { CatalogLike } from '../nifi/catalog.ts';
import { findNode, relsOf, resolveRel, setRelTarget, type ProcessorNode, type RelAction, type StructureDraft, type Uid } from './structure.ts';

/** Destinazione di una relationship come valore di un menu: main, branch, rule, terminate, sink:<id>, link:<uid>… */
export function relTargetKey(draft: Pick<StructureDraft, 'rules'>, node: ProcessorNode, rel: string): string {
  const r = resolveRel(draft, node, rel);
  if (r.kind === 'main') return 'main';
  if (r.kind === 'branch') return 'branch';
  if (r.source !== 'override') return 'rule';
  const a = r.action;
  return a.kind === 'sink' ? `sink:${a.sinkId}` : a.kind === 'link' ? `link:${a.uid}` : a.kind;
}

export interface SharedRel {
  rel: string;
  /** Quanti dei processor scelti hanno questa relationship. */
  count: number;
  /** La destinazione, se è la stessa per tutti quelli che la hanno; altrimenti undefined. */
  key?: string;
}

/** Le relationship dei processor scelti: prima quelle di tutti, poi le altre (almeno due processor), in ordine di nome. */
export function sharedRels(draft: StructureDraft, uids: Uid[], catalog: CatalogLike): SharedRel[] {
  const procs = uids.map((u) => findNode(draft, u)?.node).filter((n): n is ProcessorNode => n?.kind === 'processor');
  const by = new Map<string, string[]>();
  for (const p of procs) for (const rel of relsOf(p, catalog)) by.set(rel, [...(by.get(rel) ?? []), relTargetKey(draft, p, rel)]);
  return [...by.entries()]
    .filter(([, keys]) => keys.length >= Math.min(2, procs.length))
    .map(([rel, keys]) => ({ rel, count: keys.length, ...(keys.every((k) => k === keys[0]) ? { key: keys[0] } : {}) }))
    .sort((a, b) => b.count - a.count || a.rel.localeCompare(b.rel));
}

/**
 * La stessa destinazione per una relationship su tutti i processor scelti che la hanno. `key` come in
 * `relTargetKey` (tranne branch, che è di ogni processor). Restituisce quanti processor ha cambiato.
 */
export function setRelOnAll(draft: StructureDraft, uids: Uid[], rel: string, key: string, catalog: CatalogLike): number {
  if (key === 'branch') return 0;
  let n = 0;
  for (const u of uids) {
    const node = findNode(draft, u)?.node;
    if (node?.kind !== 'processor' || !relsOf(node, catalog).includes(rel)) continue;
    if (key === 'main') setRelTarget(node, rel, { kind: 'main' });
    else if (key === 'rule') setRelTarget(node, rel, { kind: 'rule' });
    else {
      const action: RelAction = key.startsWith('sink:')
        ? { kind: 'sink', sinkId: key.slice(5) }
        : key.startsWith('link:')
          ? { kind: 'link', uid: key.slice(5) }
          : ({ kind: key } as RelAction);
      setRelTarget(node, rel, { kind: 'action', action });
    }
    n++;
  }
  return n;
}
