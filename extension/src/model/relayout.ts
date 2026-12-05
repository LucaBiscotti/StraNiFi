// "Riallinea": porta i componenti già su NiFi nelle posizioni ordinate del piano (come appena creati),
// senza toccare nient'altro (property, connessioni, code restano come sono).

import type { NiFiApi } from '../nifi/api.ts';
import { allSnapshots, fetchSnapshot, type SnapComponent, type SnapConnection } from '../nifi/snapshot.ts';
import type { Position } from '../nifi/types.ts';
import { connKey, DIM, routeConnections, type ComponentKind, type Plan } from './compile.ts';
import type { Rect } from './route.ts';
import type { StructureDraft } from './structure.ts';

const RESOURCE: Record<ComponentKind, string> = {
  processor: 'processors',
  funnel: 'funnels',
  group: 'process-groups',
  'input-port': 'input-ports',
  'output-port': 'output-ports',
};

interface Move {
  path: string;
  component: Record<string, unknown>;
}

export interface Relayout {
  /** Componenti e connessioni che cambiano posizione. */
  count: number;
  run: (onProgress?: (done: number, total: number) => void) => Promise<void>;
}

const round = (p: Position) => ({ x: Math.round(p.x), y: Math.round(p.y) });
const near = (a: Position, b: Position) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

export async function prepareRelayout(api: NiFiApi, draft: StructureDraft, plan: Plan): Promise<Relayout> {
  if (!draft.target) throw new Error('La bozza non è ancora su NiFi: verrà creata già in ordine.');
  const snaps = allSnapshots(await fetchSnapshot(api, draft.target.groupId));
  const comps = new Map<string, { item: SnapComponent; groupId: string }>();
  const conns = new Map<string, SnapConnection>();
  for (const s of snaps) {
    for (const c of s.components) comps.set(c.id, { item: c, groupId: s.groupId });
    for (const c of s.connections) conns.set(c.id, c);
  }
  const groupOf = (scope: string) => (scope === '' ? draft.target!.groupId : draft.bindings[scope]);

  // Ogni process group resta ancorato al suo primo componente: il flusso si riordina senza "saltare".
  const shift = new Map<string, Position>();
  const existing = plan.components.filter((c) => {
    const cur = comps.get(draft.bindings[c.key] ?? '');
    return cur && cur.item.kind === c.kind && cur.groupId === groupOf(c.scope);
  });
  for (const c of existing) {
    if (shift.has(c.scope)) continue;
    const p = comps.get(draft.bindings[c.key])!.item.position;
    shift.set(c.scope, { x: p.x - c.position.x, y: p.y - c.position.y });
  }
  const at = (scope: string, p: Position) => {
    const s = shift.get(scope) ?? { x: 0, y: 0 };
    return round({ x: p.x + s.x, y: p.y + s.y });
  };

  // Le code girano al largo anche dei componenti del process group che non sono nella bozza.
  const bound = new Set(Object.values(draft.bindings));
  const scopeOfGroup = new Map<string, string>();
  for (const c of plan.components) if (shift.has(c.scope)) scopeOfGroup.set(groupOf(c.scope), c.scope);
  const extra = new Map<string, Rect[]>();
  for (const s of snaps) {
    const scope = scopeOfGroup.get(s.groupId);
    if (scope === undefined) continue;
    const sh = shift.get(scope)!;
    const rects = s.components
      .filter((c) => !bound.has(c.id))
      .map((c) => ({ x: c.position.x - sh.x, y: c.position.y - sh.y, ...DIM[c.kind] }));
    if (rects.length) extra.set(scope, rects);
  }
  if (extra.size) {
    plan = { ...plan, connections: plan.connections.map((c) => ({ ...c, bends: [...c.bends] })) };
    routeConnections(plan, extra);
  }

  const moves: Move[] = [];
  for (const c of existing) {
    const cur = comps.get(draft.bindings[c.key])!.item;
    const want = at(c.scope, c.position);
    if (!near(want, cur.position)) moves.push({ path: `/${RESOURCE[c.kind]}/${cur.id}`, component: { id: cur.id, position: want } });
  }
  for (const p of plan.connections) {
    const cur = conns.get(draft.bindings[connKey(p)] ?? '');
    if (!cur || !shift.has(p.scope)) continue;
    const want = p.bends.map((b) => at(p.scope, b));
    const same = want.length === cur.bends.length && want.every((b, i) => near(b, cur.bends[i]));
    if (!same) moves.push({ path: `/connections/${cur.id}`, component: { id: cur.id, bends: want } });
  }

  return {
    count: moves.length,
    run: async (onProgress) => {
      for (const [i, m] of moves.entries()) {
        const cur = await api.get(m.path);
        await api.put(m.path, { revision: { ...cur.revision, clientId: api.clientId }, component: m.component });
        onProgress?.(i + 1, moves.length);
      }
    },
  };
}
