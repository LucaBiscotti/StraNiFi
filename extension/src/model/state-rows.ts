// Righe della finestra "Processor e code" di Structure: processor con il loro stato e code con i flowfile in coda,
// ricavati dalla fotografia del process group legato alla bozza.

import type { Snapshot } from '../nifi/snapshot.ts';
import { shortType } from '../nifi/types.ts';

export interface ProcRow {
  id: string;
  name: string;
  type: string;
  /** RUNNING | STOPPED | DISABLED (o altro stato di NiFi). */
  state: string;
  invalid: boolean;
  /** Process group dentro quello legato, dal più esterno ("" = il gruppo stesso). */
  path: string;
}

export interface QueueRow {
  id: string;
  from: string;
  to: string;
  /** Id NiFi dei componenti agli estremi (per ordinare il flusso). */
  fromId: string;
  toId: string;
  rels: string[];
  queued: number;
  path: string;
}

/** `only`: id NiFi da tenere (bozza legata solo ad alcuni componenti); senza, tutto il gruppo. */
export function stateRows(snap: Snapshot, only?: Set<string>): { procs: ProcRow[]; queues: QueueRow[] } {
  const procs: ProcRow[] = [];
  const queues: QueueRow[] = [];
  const visit = (s: Snapshot, path: string[]) => {
    const where = path.join(' / ');
    for (const c of s.components) {
      if (c.kind !== 'processor' || (only && !only.has(c.id))) continue;
      procs.push({ id: c.id, name: c.name, type: shortType(c.type), state: c.state, invalid: c.validationErrors.length > 0, path: where });
    }
    for (const c of s.connections) {
      if (only && !only.has(c.source.id) && !only.has(c.destination.id)) continue;
      queues.push({
        id: c.id,
        from: c.source.name || c.source.type,
        to: c.destination.name || c.destination.type,
        fromId: c.source.id,
        toId: c.destination.id,
        rels: c.rels,
        queued: c.queued,
        path: where,
      });
    }
    for (const c of s.components) if (c.kind === 'group' && s.children[c.id] && (!only || only.has(c.id))) visit(s.children[c.id], [...path, c.name]);
  };
  visit(snap, []);
  return { procs, queues };
}

/** Filtro testuale su nome, tipo, gruppo (processor) o estremi e relationship (code). */
export function matches(text: string, ...fields: string[]): boolean {
  const terms = text.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = fields.join(' ').toLowerCase();
  return terms.every((t) => hay.includes(t));
}
