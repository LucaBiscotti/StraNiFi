// nifAI: cosa mettere nel documento per l'AI, scelto come il tratto di Autostrade (FLOW):
// componenti spuntati (o esclusi), un inizio (▶, da lì in avanti) e delle fini (■, ci si ferma dopo di loro).

import { childChains, rootChains, type FlowNode, type StructureDraft, type Uid } from './structure.ts';

export interface AiSel {
  /** Se c'è: si includono solo i componenti raggiungibili da qui. */
  start?: Uid;
  /** Ci si ferma dopo questi (il contenuto di un gruppo resta incluso). */
  ends: Uid[];
  /** Esclusi, con tutto quello che contengono; non ci si passa attraverso. */
  excluded: Uid[];
}

export const NO_AI_SEL: AiSel = { ends: [], excluded: [] };

export interface SelRow {
  uid: Uid;
  kind: FlowNode['kind'];
  name: string;
  type?: string;
  /** Livello di rientro: rami e contenuto dei gruppi. */
  depth: number;
  /** Gruppi che lo contengono, dal più esterno. */
  groups: string[];
  /** uid dei gruppi che lo contengono (escludere un gruppo esclude il suo contenuto; un processor no). */
  parents: Uid[];
}

interface Spot {
  node: FlowNode;
  chain: FlowNode[];
  index: number;
}

function index(draft: Pick<StructureDraft, 'chain' | 'lanes'>) {
  const rows: SelRow[] = [];
  const spots = new Map<Uid, Spot>();
  const visit = (chain: FlowNode[], depth: number, groups: string[], parents: Uid[]) =>
    chain.forEach((node, i) => {
      spots.set(node.uid, { node, chain, index: i });
      rows.push({ uid: node.uid, kind: node.kind, name: node.name, type: node.kind === 'processor' ? node.ref.type : undefined, depth, groups, parents });
      const group = node.kind === 'group';
      for (const c of childChains(node)) visit(c, depth + 1, group ? [...groups, node.name] : groups, group ? [...parents, node.uid] : parents);
    });
  for (const c of rootChains(draft)) visit(c, 0, [], []);
  return { rows, spots };
}

/** Le righe della lista, nell'ordine in cui si legge il flusso. */
export const selectionRows = (draft: Pick<StructureDraft, 'chain' | 'lanes'>): SelRow[] => index(draft).rows;

/** Dove può andare un flowfile dopo questo nodo (o dentro, per un gruppo). */
function successors(s: Spot): Uid[] {
  const out: Uid[] = [];
  const n = s.node;
  const next = s.chain[s.index + 1];
  if (next) out.push(next.uid);
  for (const c of childChains(n)) if (c[0]) out.push(c[0].uid);
  if (n.kind === 'processor') for (const a of Object.values(n.overrides)) if (a.kind === 'link') out.push(a.uid);
  if (n.kind !== 'processor' && n.goto) out.push(n.goto);
  if (n.kind === 'group') for (const x of n.outs ?? []) if (x.goto) out.push(x.goto);
  return out;
}

/** uid dei componenti inclusi dalla selezione. */
export function selectedUids(draft: Pick<StructureDraft, 'chain' | 'lanes'>, sel: AiSel): Set<Uid> {
  const { rows, spots } = index(draft);
  const excluded = new Set(sel.excluded);
  const blocked = (r: SelRow) => excluded.has(r.uid) || r.parents.some((p) => excluded.has(p));
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  if (!sel.start || !spots.has(sel.start)) return new Set(rows.filter((r) => !blocked(r)).map((r) => r.uid));
  const ends = new Set(sel.ends);
  const out = new Set<Uid>();
  const todo: Uid[] = [sel.start];
  while (todo.length) {
    const uid = todo.pop()!;
    const row = byUid.get(uid);
    const spot = spots.get(uid);
    if (!row || !spot || out.has(uid) || (blocked(row) && uid !== sel.start)) continue;
    out.add(uid);
    // Una fine: niente dopo; di un gruppo però si tiene il contenuto.
    if (ends.has(uid)) {
      if (spot.node.kind === 'group') for (const c of childChains(spot.node)) if (c[0]) todo.push(c[0].uid);
      continue;
    }
    todo.push(...successors(spot));
  }
  return out;
}

export type SelTool = 'start' | 'end' | 'exclude';

/** Come lo strumento di Autostrade: inizio, fine, escludi/includi. */
export function applySel(sel: AiSel, tool: SelTool, uid: Uid): AiSel {
  const toggle = (list: Uid[]) => (list.includes(uid) ? list.filter((x) => x !== uid) : [...list, uid]);
  if (tool === 'start') {
    if (sel.start === uid) return { ...sel, start: undefined };
    return { start: uid, ends: sel.ends.filter((x) => x !== uid), excluded: sel.excluded.filter((x) => x !== uid) };
  }
  if (tool === 'end') return { ...sel, ends: toggle(sel.ends), excluded: sel.excluded.filter((x) => x !== uid) };
  if (uid === sel.start) return sel;
  return { ...sel, excluded: toggle(sel.excluded), ends: sel.ends.filter((x) => x !== uid) };
}

/** Spunta un componente dentro un gruppo escluso: si riaprono i contenitori, ma solo lui (non i fratelli). */
export function includeOnly(draft: Pick<StructureDraft, 'chain' | 'lanes'>, sel: AiSel, uid: Uid): AiSel {
  const rows = selectionRows(draft);
  const row = rows.find((r) => r.uid === uid);
  if (!row) return sel;
  const reopened = row.parents.filter((p) => sel.excluded.includes(p));
  const excluded = sel.excluded.filter((x) => x !== uid && !reopened.includes(x));
  // I fratelli che erano dentro i contenitori riaperti restano fuori.
  for (const r of rows)
    if (r.uid !== uid && !row.parents.includes(r.uid) && !r.parents.includes(uid) && r.parents.some((p) => reopened.includes(p)) && !excluded.includes(r.uid) && !r.parents.some((p) => excluded.includes(p)))
      excluded.push(r.uid);
  return { ...sel, excluded };
}

/** Solo questi componenti (con quello che contengono e i contenitori che servono per arrivarci): es. la selezione del canvas. */
export function onlyThese(draft: Pick<StructureDraft, 'chain' | 'lanes'>, uids: Iterable<Uid>): AiSel {
  const want = new Set(uids);
  const rows = selectionRows(draft);
  const ancestors = new Set(rows.filter((r) => want.has(r.uid)).flatMap((r) => r.parents));
  // Basta escludere i nodi più in alto: il loro contenuto è escluso con loro.
  const excluded = rows
    .filter((r) => !want.has(r.uid) && !ancestors.has(r.uid) && !r.parents.some((p) => want.has(p)))
    .filter((r, _, all) => !r.parents.some((p) => all.some((x) => x.uid === p)))
    .map((r) => r.uid);
  return { ends: [], excluded };
}

/** La selezione senza i componenti che non ci sono più nella bozza. */
export function pruneSel(draft: Pick<StructureDraft, 'chain' | 'lanes'>, sel: AiSel): AiSel {
  const alive = new Set(selectionRows(draft).map((r) => r.uid));
  return {
    start: sel.start && alive.has(sel.start) ? sel.start : undefined,
    ends: sel.ends.filter((u) => alive.has(u)),
    excluded: sel.excluded.filter((u) => alive.has(u)),
  };
}
