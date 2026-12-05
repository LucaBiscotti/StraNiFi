// Gestori a tappe: quali componenti servono per ogni tappa e chi ci finisce dentro.
//
// Esempio: 4 processor mandano failure al gestore "Errori" con due tappe
//   1. UpdateAttribute, uno per processor  -> 4 componenti, accanto ai processor
//   2. PutDatabaseRecord, a gruppi A/B      -> 2 componenti, a sinistra del flusso
// Una tappa non può separare quello che la precedente ha già unito (un flusso unito non si divide):
// in quel caso i gruppi vengono uniti anche lei. I componenti non attraversano mai i process group.

import type { CatalogLike } from '../nifi/catalog.ts';
import { shortType } from '../nifi/types.ts';
import {
  nodeScopes,
  pickMainRels,
  processorsInOrder,
  relsOf,
  resolveRel,
  type ProcessorNode,
  type Sink,
  type SinkGroup,
  type SinkStage,
  type StructureDraft,
  type Uid,
} from './structure.ts';

export interface SinkUser {
  node: ProcessorNode;
  /** Relationship che il processor manda al gestore. */
  rels: string[];
  /** Process group (scope) del processor. */
  scope: string;
}

/** Per ogni gestore, i processor che gli mandano qualcosa (in ordine di lettura). */
export function sinkUsers(draft: StructureDraft, catalog: CatalogLike): Map<string, SinkUser[]> {
  const out = new Map<string, SinkUser[]>(draft.sinks.map((s) => [s.id, []]));
  const scopes = nodeScopes(draft);
  for (const n of processorsInOrder(draft)) {
    const by = new Map<string, string[]>();
    for (const rel of relsOf(n, catalog)) {
      const r = resolveRel(draft, n, rel);
      if (r.kind === 'action' && r.action.kind === 'sink' && out.has(r.action.sinkId)) {
        const list = by.get(r.action.sinkId) ?? [];
        list.push(rel);
        by.set(r.action.sinkId, list);
      }
    }
    for (const [id, rels] of by) out.get(id)!.push({ node: n, rels, scope: scopes.get(n.uid) ?? '' });
  }
  return out;
}

/** Tappe iniziali "una per processor": stanno accanto al processor, sulla sua riga. */
export function localDepth(sink: Sink): number {
  let k = 0;
  while (k < sink.stages.length && sink.stages[k].grouping === 'individual') k++;
  return k;
}

export interface StageClass {
  /** '' = uno per tutti; uid del processor per le tappe accanto al processor; id del gruppo altrimenti. */
  id: string;
  /** Da aggiungere al nome del componente ('' per quello unico). */
  suffix: string;
  users: Uid[];
  /** Accanto al processor (tappa "uno per processor" senza unioni prima). */
  local: boolean;
  /** Nomi dei gruppi finiti insieme perché la tappa prima li aveva già uniti. */
  merged?: string[];
}

export const DEFAULT_GROUPS: SinkGroup[] = [{ id: 'A', name: 'A' }];
export const groupsOf = (st: SinkStage) => (st.groups?.length ? st.groups : DEFAULT_GROUPS);
export const groupOf = (st: SinkStage, uid: Uid) => {
  const gs = groupsOf(st);
  return gs.find((g) => g.id === st.assign?.[uid]) ?? gs[0];
};

/** Componenti di ogni tappa per i processor di uno stesso process group. */
export function stageClasses(sink: Sink, users: { uid: Uid; name: string }[]): StageClass[][] {
  const all = users.map((u) => u.uid);
  const out: StageClass[][] = [];
  let prev: StageClass[] | undefined;
  for (const st of sink.stages) {
    let cur: StageClass[];
    if (st.grouping === 'shared' || all.length === 0) cur = [{ id: '', suffix: '', users: all, local: false }];
    else if (st.grouping === 'individual') {
      cur =
        !prev || prev.every((c) => c.local)
          ? users.map((u) => ({ id: u.uid, suffix: u.name, users: [u.uid], local: true }))
          : prev.map((c) => ({ ...c, local: false }));
    } else {
      // Gruppi scelti, uniti con quelli che la tappa prima ha già messo insieme.
      const parent = new Map(all.map((u) => [u, u]));
      const find = (u: Uid): Uid => (parent.get(u) === u ? u : find(parent.get(u)!));
      const union = (a: Uid, b: Uid) => parent.set(find(b), find(a));
      const first = new Map<string, Uid>();
      for (const u of all) {
        const g = groupOf(st, u).id;
        if (first.has(g)) union(first.get(g)!, u);
        else first.set(g, u);
      }
      for (const c of prev ?? []) for (const u of c.users.slice(1)) union(c.users[0], u);
      const byRoot = new Map<Uid, Uid[]>();
      for (const u of all) byRoot.set(find(u), [...(byRoot.get(find(u)) ?? []), u]);
      const order = groupsOf(st);
      cur = [...byRoot.values()].map((members) => {
        const gs = order.filter((g) => members.some((u) => groupOf(st, u).id === g.id));
        return { id: gs[0].id, suffix: gs[0].name, users: members, local: false, merged: gs.length > 1 ? gs.map((g) => g.name) : undefined };
      });
      if (cur.length === 1) cur = [{ id: '', suffix: '', users: all, local: false, merged: cur[0].merged }];
    }
    out.push(cur);
    prev = cur;
  }
  return out;
}

/** Chiave del componente nel piano. La prima tappa conserva le chiavi dei gestori a una tappa. */
export function stageKey(scope: string, sink: Sink, k: number, cls: StageClass): string {
  const tag = k ? `:${sink.stages[k].id}` : '';
  if (cls.local) return `${cls.id}:sink:${sink.id}${tag}`;
  return `${scope}:sink:${sink.id}${tag}${cls.id ? `:g:${cls.id}` : ''}`;
}

/** Nome dei componenti di una tappa (senza il suffisso del processor o del gruppo). '' = solo il suffisso. */
export function stageName(sink: Sink, k: number): string {
  const st = sink.stages[k];
  if (st.name !== undefined) return st.name.trim();
  if (k === 0) return sink.name;
  if (st.handler.kind === 'funnel') return `${sink.name} (funnel)`;
  return `${sink.name} · ${shortType(st.handler.ref.type)}`;
}

export const componentName = (base: string, cls: StageClass) => (base && cls.suffix ? `${base} · ${cls.suffix}` : base || cls.suffix || '?');

/** Relationship del componente di una tappa che proseguono verso la tappa dopo. */
export function forwardRels(st: SinkStage, catalog: CatalogLike): string[] {
  if (st.handler.kind === 'funnel') return [];
  const rels = catalog.processor(st.handler.ref)?.relationships.map((r) => r.name) ?? [];
  const chosen = (st.forward ?? []).filter((r) => rels.includes(r));
  return chosen.length ? chosen : pickMainRels(rels);
}

export interface Topology {
  users: SinkUser[];
  /** Per scope: componenti di ogni tappa, e per ogni tappa l'indice del componente di ciascun processor. */
  scopes: Map<string, { classes: StageClass[][]; index: Map<Uid, number>[] }>;
}

export function topology(sink: Sink, users: SinkUser[]): Topology {
  const scopes: Topology['scopes'] = new Map();
  const byScope = new Map<string, SinkUser[]>();
  for (const u of users) byScope.set(u.scope, [...(byScope.get(u.scope) ?? []), u]);
  for (const [scope, list] of byScope) {
    const classes = stageClasses(sink, list.map((u) => ({ uid: u.node.uid, name: u.node.name })));
    const index = classes.map((cs) => {
      const m = new Map<Uid, number>();
      cs.forEach((c, i) => c.users.forEach((u) => m.set(u, i)));
      return m;
    });
    scopes.set(scope, { classes, index });
  }
  return { users, scopes };
}
