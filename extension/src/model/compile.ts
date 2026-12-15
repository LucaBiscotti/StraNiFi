// Trasforma la bozza in un "piano": componenti con posizione e connessioni, senza toccare NiFi.
//
// Impaginazione (per ogni process group, coordinate locali):
//   colonne larghe COL; la catena principale scende in verticale nella sua colonna;
//   a sinistra della catena le tappe "una per processor" dei gestori (stessa riga del processor);
//   a destra i rami, nella prima colonna libera (sulla riga del processor se c'è posto), poi gli altri ingressi (lane);
//   più a sinistra di tutto le tappe condivise o a gruppi, una colonna per tappa, all'altezza media di chi le usa.

import type { CatalogLike } from '../nifi/catalog.ts';
import type { Position, TypeRef } from '../nifi/types.ts';
import { routeAround, type Rect } from './route.ts';
import {
  componentName,
  forwardRels,
  localDepth,
  sinkUsers,
  stageKey,
  stageName,
  topology,
  type StageClass,
  type Topology,
} from './handlers.ts';
import {
  exitPortKey,
  lanePortKey,
  linkPoints,
  ROOT,
  relsOf,
  resolveRel,
  type Branch,
  type FlowNode,
  type GroupExit,
  type GroupSettingKey,
  type GroupSettings,
  type Lane,
  type ProcessorNode,
  type RelAction,
  type Scheduling,
  type Sink,
  type StructureDraft,
} from './structure.ts';

export type ComponentKind = 'processor' | 'funnel' | 'group' | 'input-port' | 'output-port';

export interface PlanComponent {
  key: string;
  /** '' = process group di destinazione; altrimenti uid del GroupNode che lo contiene. */
  scope: string;
  kind: ComponentKind;
  name: string;
  ref?: TypeRef;
  properties?: Record<string, string>;
  /** Property da scrivere su un componente già esistente (assente = tutte quelle in properties). */
  touched?: string[];
  autoTerminate?: string[];
  /** Relationship gestite fuori da StraNiFi: il loro stato su NiFi non va toccato. */
  keepRels?: string[];
  scheduling?: Scheduling;
  schedulingTouched?: boolean;
  position: Position;
  /** Componente di un gestore. */
  handler?: boolean;
  /** Solo i process group: impostazioni, e quelle da scrivere su un gruppo che esiste già. */
  groupSettings?: GroupSettings;
  groupTouched?: GroupSettingKey[];
}

export interface PlanConnection {
  /** Process group in cui vive la connessione. */
  scope: string;
  from: string;
  to: string;
  rels: string[];
  bends: Position[];
}

export interface Plan {
  components: PlanComponent[];
  connections: PlanConnection[];
  warnings: string[];
}

export const connKey = (c: Pick<PlanConnection, 'from' | 'to'>) => `conn:${c.from}->${c.to}`;

export const DIM: Record<ComponentKind, { w: number; h: number }> = {
  processor: { w: 352, h: 128 },
  funnel: { w: 48, h: 48 },
  group: { w: 384, h: 176 },
  'input-port': { w: 240, h: 48 },
  'output-port': { w: 240, h: 48 },
};
const GAP = 110; // spazio verticale tra due componenti (ci sta l'etichetta della connessione)
const COL = 640; // larghezza di una colonna
const colX = (col: number) => col * COL;

type Target = { kind: 'key'; key: string } | { kind: 'terminate' } | { kind: 'open' } | { kind: 'keep' };

/** Come finisce una catena: secondo la politica della bozza, o verso la porta di uscita del gruppo. */
type Exit = { kind: 'policy' } | { kind: 'port'; key: string };

export const inKey = (n: FlowNode) => (n.kind === 'group' ? `${n.uid}:in` : n.uid);
export const outKey = (n: FlowNode) => (n.kind === 'group' ? `${n.uid}:out` : n.uid);
const endKey = (chainId: string) => `${chainId}:end`;

export function fillTemplate(value: string, vars: Record<string, string>) {
  return value.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => vars[k] ?? m);
}

export function compile(draft: StructureDraft, catalog: CatalogLike): Plan {
  const plan: Plan = { components: [], connections: [], warnings: [] };
  const sinks = new Map(draft.sinks.map((s) => [s.id, s]));
  const endNeeded = new Set<string>(); // fine-catena (funnel o porta di uscita) effettivamente usati
  const bound = (key: string) => !!draft.bindings?.[key];

  // In quale scope sta ogni punto raggiungibile con un "vai a", e come ci si entra.
  const nodeScope = new Map<string, { scope: string; name: string; key: string }>();
  for (const p of linkPoints(draft)) {
    const key =
      p.kind === 'node'
        ? inKey(p.node!)
        : p.kind === 'in-port'
          ? lanePortKey(p.group!, { uid: p.uid })
          : exitPortKey(p.group!, { uid: p.uid });
    nodeScope.set(p.uid, { scope: p.scope, name: p.name, key });
  }

  const add = (c: PlanComponent) => {
    plan.components.push(c);
    return c;
  };
  const connect = (scope: string, from: string, to: string, rels: string[], bends: Position[] = []) => {
    if (to.endsWith(':end') || to.endsWith(':out')) endNeeded.add(to);
    const existing = plan.connections.find((c) => c.from === from && c.to === to);
    if (existing) {
      for (const r of rels) if (!existing.rels.includes(r)) existing.rels.push(r);
      return;
    }
    plan.connections.push({ scope, from, to, rels: [...rels], bends });
  };
  const warn = (msg: string) => plan.warnings.push(msg);

  const exitTarget = (chainId: string, exit: Exit): Target => {
    if (exit.kind === 'port') return { kind: 'key', key: exit.key };
    if (draft.endOfChain === 'funnel') return { kind: 'key', key: endKey(chainId) };
    return { kind: draft.endOfChain };
  };
  const linkTarget = (fromName: string, scope: string, uid: string): Target => {
    const t = nodeScope.get(uid);
    if (!t) return { kind: 'open' };
    if (t.scope !== scope) {
      warn(`"${fromName}" punta a "${t.name}" che sta in un altro process group: collegamento ignorato.`);
      return { kind: 'open' };
    }
    return { kind: 'key', key: t.key };
  };

  // Gestori: chi li usa e quali componenti servono, per process group.
  const users = sinkUsers(draft, catalog);
  const topo = new Map<string, Topology>(draft.sinks.map((s) => [s.id, topology(s, users.get(s.id) ?? [])]));
  const classesIn = (scope: string, sink: Sink) => topo.get(sink.id)!.scopes.get(scope);

  /** Gestori usati da un processor, nell'ordine delle sue relationship. */
  const sinksOf = (node: ProcessorNode): Sink[] => {
    const out: Sink[] = [];
    for (const rel of relsOf(node, catalog)) {
      const r = resolveRel(draft, node, rel);
      if (r.kind === 'action' && r.action.kind === 'sink') {
        const s = sinks.get(r.action.sinkId);
        if (s && !out.includes(s)) out.push(s);
      }
    }
    return out;
  };
  const leftColsOf = (chain: FlowNode[]) =>
    Math.max(0, ...chain.map((n) => (n.kind === 'processor' ? sinksOf(n).reduce((a, s) => a + localDepth(s), 0) : 0)));

  const handlerComponent = (key: string, scope: string, sink: Sink, k: number, cls: StageClass, pos: Position, vars: Record<string, string>) => {
    const st = sink.stages[k];
    const name = componentName(stageName(sink, k), cls);
    if (st.handler.kind === 'funnel') return add({ key, scope, kind: 'funnel', name, position: pos, handler: true });
    const def = catalog.processor(st.handler.ref);
    if (!def) warn(`Gestore "${sink.name}": tipo ${st.handler.ref.type} non disponibile in questo NiFi.`);
    const properties: Record<string, string> = {};
    for (const [p, v] of Object.entries(st.handler.properties)) properties[p] = fillTemplate(v, vars);
    const last = k === sink.stages.length - 1;
    const forward = last && !sinkGoto(sink, scope) ? [] : forwardRels(st, catalog);
    return add({
      key,
      scope,
      kind: 'processor',
      name,
      ref: { type: st.handler.ref.type, bundle: st.handler.ref.bundle ?? def?.bundle },
      properties,
      // Quello che non passa alla tappa dopo finisce qui: viene terminato.
      autoTerminate: (def?.relationships.map((r) => r.name) ?? []).filter((r) => !forward.includes(r)),
      position: pos,
      handler: true,
    });
  };
  /** Dove prosegue un gestore dopo l'ultima tappa, in questo scope (il suo "vai a" sta in un solo scope). */
  const sinkGoto = (sink: Sink, scope: string): string | undefined => {
    const t = sink.goto ? nodeScope.get(sink.goto) : undefined;
    return t && t.scope === scope ? t.key : undefined;
  };
  const handlerVars = (sink: Sink, k: number, cls: StageClass, scope: string): Record<string, string> => {
    const list = (users.get(sink.id) ?? []).filter((u) => u.scope === scope && cls.users.includes(u.node.uid));
    const group = cls.local || !cls.id ? '' : cls.suffix;
    return {
      sink: sink.name,
      processor: cls.local ? cls.suffix : cls.id ? list.map((u) => u.node.name).join(', ') : '',
      relationship: cls.id ? [...new Set(list.flatMap((u) => u.rels))].join(', ') : '',
      group,
    };
  };

  // ---------------------------------------------------------------- scope (process group)

  interface ScopeState {
    scope: string;
    userY: Map<string, number>; // uid processor -> centro Y
    minCol: number;
  }

  const doScope = (
    chain: FlowNode[],
    lanes: Lane[],
    scope: string,
    chainId: string,
    exit: Exit,
    entryKey?: string,
    outs: GroupExit[] = [],
    entryName = 'in',
  ) => {
    const st: ScopeState = { scope, userY: new Map(), minCol: 0 };
    const PORT = DIM['input-port'];
    const mainCol = leftColsOf(chain);
    // Le porte del livello più alto sono quelle del process group legato (solo se l'import le ha lette).
    const owner = scope || ROOT;
    const portsHere = !!scope || !!draft.ports;
    const lanePorts = portsHere ? lanes.filter((l) => l.port !== undefined) : [];
    if (entryKey) {
      add({ key: entryKey, scope, kind: 'input-port', name: entryName, position: { x: colX(mainCol) - PORT.w / 2, y: 0 } });
      const head = chain.length ? { kind: 'key' as const, key: inKey(chain[0]) } : exitTarget(chainId, exit);
      if (head.kind === 'key') connect(scope, entryKey, head.key, []);
    }
    // Le porte di ingresso stanno tutte sulla prima riga, sopra la loro catena.
    const top = entryKey || lanePorts.length ? PORT.h + GAP : 0;
    let nextCol = doChain(chain, st, chainId, 0, top, exit, !!entryKey).cols;
    // Altri ingressi: affiancati a destra, partono dalla stessa altezza.
    for (const lane of lanes) {
      const fromPort = portsHere && lane.port !== undefined;
      const r = doChain(lane.chain, st, lane.uid, nextCol, top, { kind: 'policy' }, fromPort);
      if (fromPort) {
        const key = lanePortKey({ uid: owner }, lane);
        add({ key, scope, kind: 'input-port', name: lane.port || 'in', position: { x: colX(r.mainCol) - PORT.w / 2, y: 0 } });
        if (lane.chain.length) connect(scope, key, inKey(lane.chain[0]), []);
      }
      nextCol += r.cols;
    }
    // Porte di uscita in più: in fila a destra (in basso, vedi sotto).
    for (const x of outs) {
      add({ key: exitPortKey({ uid: owner }, x), scope, kind: 'output-port', name: x.name || 'out', position: { x: colX(nextCol) - PORT.w / 2, y: 0 } });
      nextCol++;
    }

    // Tappe condivise o a gruppi: una colonna per tappa, a sinistra di tutto, all'altezza di chi le usa.
    let col = st.minCol - 1;
    for (const sink of draft.sinks) {
      const t = classesIn(scope, sink);
      if (!t) continue;
      for (let k = localDepth(sink); k < sink.stages.length; k++) {
        const kind = sink.stages[k].handler.kind === 'funnel' ? 'funnel' : 'processor';
        const d = DIM[kind];
        const placed = t.classes[k]
          .map((cls) => {
            const ys = cls.users.map((u) => st.userY.get(u) ?? 0);
            return { cls, cy: (Math.min(...ys) + Math.max(...ys)) / 2 };
          })
          .sort((a, b) => a.cy - b.cy);
        let bottom = -Infinity;
        for (const p of placed) {
          const y = Math.max(p.cy - d.h / 2, bottom + 40);
          bottom = y + d.h;
          handlerComponent(stageKey(scope, sink, k, p.cls), scope, sink, k, p.cls, { x: colX(col) - d.w / 2, y }, handlerVars(sink, k, p.cls, scope));
          if (k + 1 < sink.stages.length) {
            const next = t.classes[k + 1][t.index[k + 1].get(p.cls.users[0])!];
            connect(scope, stageKey(scope, sink, k, p.cls), stageKey(scope, sink, k + 1, next), forwardRels(sink.stages[k], catalog));
          }
        }
        col--;
      }
    }

    // Gestori con un "vai a" dopo l'ultima tappa (es. verso una porta di uscita): ogni componente dell'ultima tappa ci va.
    for (const sink of draft.sinks) {
      const t = classesIn(scope, sink);
      const to = sinkGoto(sink, scope);
      if (!t || !to) continue;
      const k = sink.stages.length - 1;
      for (const cls of t.classes[k]) connect(scope, stageKey(scope, sink, k, cls), to, forwardRels(sink.stages[k], catalog));
    }

    // Le porte di uscita stanno tutte in basso, su un'unica riga sotto a tutto il resto del gruppo.
    const here = plan.components.filter((c) => c.scope === scope);
    const outPorts = here.filter((c) => c.kind === 'output-port');
    const rest = here.filter((c) => c.kind !== 'output-port');
    if (outPorts.length && rest.length) {
      const bottom = Math.max(...rest.map((c) => c.position.y + DIM[c.kind].h));
      const y = Math.max(bottom + GAP, ...outPorts.map((c) => c.position.y));
      for (const p of outPorts) p.position = { x: p.position.x, y };
    }
  };

  /**
   * Avvicina un ramo appena impaginato (componenti e connessioni aggiunti dopo `mark`, nel suo scope) alla catena.
   * Il ramo nasce in colonne nuove (`atCol`), una riga sotto il processor. Prova, da `firstCol` verso destra, la
   * prima colonna in cui il ramo non tocca niente di già impaginato: prima sulla stessa riga del processor (`up`:
   * sale di `rise`), poi una riga sotto, con lo spazio per il collegamento dalla riga del processor (`rowY`).
   * Senza, ogni ramo corto aprirebbe una colonna in più e i rami scenderebbero a scala in diagonale.
   */
  const packBranch = (
    mark: { c: number; k: number },
    st: ScopeState,
    rowY: number,
    rise: number,
    firstCol: number,
    atCol: number,
  ): { cols: number; up: boolean } => {
    const mine = plan.components.slice(mark.c).filter((c) => c.scope === st.scope);
    if (!mine.length) return { cols: 0, up: false };
    const rectOf = (c: PlanComponent): Rect => ({ x: c.position.x, y: c.position.y, ...DIM[c.kind] });
    const rs = mine.map(rectOf);
    const box = {
      x: Math.min(...rs.map((r) => r.x)),
      y: Math.min(...rs.map((r) => r.y)),
      r: Math.max(...rs.map((r) => r.x + r.w)),
      b: Math.max(...rs.map((r) => r.y + r.h)),
    };
    const others = plan.components.slice(0, mark.c).filter((c) => c.scope === st.scope).map(rectOf);
    const M = 40; // margine: le etichette delle code
    // Il collegamento parte orizzontale dalla riga del processor: anche quel tratto deve essere libero.
    const from = colX(firstCol - 1) + DIM.processor.w / 2;
    const free = (dx: number, dy: number, top: number) =>
      others.every(
        (o) =>
          (o.x + o.w + M <= box.x + dx || o.x - M >= box.r + dx || o.y + o.h + M <= top || o.y - M >= box.b + dy) &&
          (o.x + o.w <= from || o.x >= box.x + dx || o.y + o.h <= rowY || o.y >= rowY + rise - GAP),
      );
    for (let col = firstCol; col <= atCol; col++) {
      const dx = colX(col) - colX(atCol);
      const up = free(dx, -rise, box.y - rise);
      if (!up && (col === atCol || !free(dx, 0, Math.min(rowY, box.y)))) continue;
      const dy = up ? -rise : 0;
      if (!dx && !dy) break;
      for (const c of mine) {
        c.position = { x: c.position.x + dx, y: c.position.y + dy };
        const uy = st.userY.get(c.key);
        if (uy !== undefined && !c.handler) st.userY.set(c.key, uy + dy);
      }
      for (const c of plan.connections.slice(mark.k))
        if (c.scope === st.scope) c.bends = c.bends.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      return { cols: atCol - col, up };
    }
    return { cols: 0, up: false };
  };

  /** Impagina e collega una catena. Ritorna le colonne occupate e la colonna principale. */
  const doChain = (
    chain: FlowNode[],
    st: ScopeState,
    chainId: string,
    startCol: number,
    top: number,
    exit: Exit,
    hasIncoming: boolean,
  ): { cols: number; mainCol: number } => {
    const left = leftColsOf(chain);
    const mainCol = startCol + left;
    st.minCol = Math.min(st.minCol, startCol);
    let nextCol = mainCol + 1;
    let y = top;
    const cx = colX(mainCol);

    const after = (i: number): Target => (i + 1 < chain.length ? { kind: 'key', key: inKey(chain[i + 1]) } : exitTarget(chainId, exit));
    /** Dove va il "dopo" di un funnel o di un gruppo: un funnel in fondo chiude la catena, a meno di un "vai a". */
    const afterPlain = (node: FlowNode, i: number): Target => {
      const isLast = i === chain.length - 1;
      if (isLast && node.kind !== 'processor' && node.goto) return linkTarget(node.name, st.scope, node.goto);
      if (isLast && node.kind === 'funnel' && exit.kind === 'policy') return { kind: 'open' };
      return after(i);
    };

    /** Rami di un nodo: ognuno nella prima colonna libera a destra (vedi packBranch). */
    const layBranches = (branches: Branch[], rowY: number, rowH: number, cy: number, link: (b: Branch, head: Target, bend: Position[]) => void) => {
      for (const b of branches) {
        const head: Target = b.chain.length ? { kind: 'key', key: inKey(b.chain[0]) } : exitTarget(b.uid, { kind: 'policy' });
        // Ramo vuoto: il funnel di fine va prenotato prima di impaginare la catena.
        if (head.kind === 'key' && !b.chain.length && (b.rels.length || b.copy)) endNeeded.add(head.key);
        // Impagina il ramo in colonne nuove, poi lo sposta nella prima colonna a destra della catena dove c'è
        // posto: senza, ogni ramo corto aprirebbe una colonna in più e i rami scenderebbero a scala in diagonale.
        const mark = { c: plan.components.length, k: plan.connections.length };
        const r = doChain(b.chain, st, b.uid, nextCol, rowY + rowH + GAP, { kind: 'policy' }, true);
        const moved = packBranch(mark, st, rowY, rowH + GAP, mainCol + 1, nextCol);
        // Sulla stessa riga del processor la freccia è dritta: niente piega.
        link(b, head, moved.up ? [] : [{ x: colX(r.mainCol - moved.cols), y: cy }]);
        nextCol = Math.max(nextCol, nextCol - moved.cols + r.cols);
      }
    };

    chain.forEach((node, i) => {
      const isLast = i === chain.length - 1;
      const fed = i > 0 || hasIncoming;

      if (node.kind === 'funnel') {
        const d = DIM.funnel;
        add({ key: node.uid, scope: st.scope, kind: 'funnel', name: node.name, position: { x: cx - d.w / 2, y } });
        const t = afterPlain(node, i);
        if (t.kind === 'key') connect(st.scope, node.uid, t.key, []);
        // Uscite in più: il funnel manda una copia di tutto a ogni ramo.
        layBranches(node.branches ?? [], y, d.h, y + d.h / 2, (_b, head, bend) => {
          if (head.kind === 'key') connect(st.scope, node.uid, head.key, [], bend);
        });
        y += d.h + GAP;
        return;
      }

      if (node.kind === 'group') {
        const d = DIM.group;
        add({
          key: node.uid,
          scope: st.scope,
          kind: 'group',
          name: node.name,
          position: { x: cx - d.w / 2, y },
          ...(node.settings ? { groupSettings: node.settings } : {}),
          ...(node.settingsTouched?.length ? { groupTouched: [...node.settingsTouched] } : {}),
        });
        const t = afterPlain(node, i);
        // Ultimo della catena senza "vai a": niente porta di uscita, la fine la gestisce il gruppo al suo interno.
        const innerExit: Exit =
          isLast && exit.kind === 'policy' && !node.goto ? { kind: 'policy' } : { kind: 'port', key: outKey(node) };
        // La porta di ingresso serve se qualcuno ci arriva o se esiste già su NiFi.
        doScope(node.chain, node.lanes, node.uid, node.uid, innerExit, fed || bound(inKey(node)) ? inKey(node) : undefined, node.outs);
        if (innerExit.kind === 'port' && endNeeded.has(outKey(node)) && t.kind === 'key') connect(st.scope, outKey(node), t.key, []);
        // Le porte di uscita in più proseguono dove dice il loro "vai a".
        for (const x of node.outs ?? []) {
          const tx = x.goto ? linkTarget(`${node.name} › ${x.name}`, st.scope, x.goto) : undefined;
          if (tx?.kind === 'key') connect(st.scope, exitPortKey(node, x), tx.key, []);
        }
        y += d.h + GAP;
        return;
      }

      // ---- processor
      const d = DIM.processor;
      const pos = { x: cx - d.w / 2, y };
      const cy = y + d.h / 2;
      const def = catalog.processor(node.ref);
      if (!def) warn(`"${node.name}": tipo ${node.ref.type} non disponibile in questo NiFi.`);
      if (def?.inputRequirement === 'INPUT_FORBIDDEN' && fed)
        warn(`"${node.name}" non accetta flowfile in ingresso: va messo all'inizio di una catena.`);
      if (def?.inputRequirement === 'INPUT_REQUIRED' && !fed && !bound(node.uid))
        warn(`"${node.name}" ha bisogno di un ingresso ma è il primo della catena.`);

      const comp = add({
        key: node.uid,
        scope: st.scope,
        kind: 'processor',
        name: node.name,
        ref: { type: node.ref.type, bundle: node.ref.bundle ?? def?.bundle },
        properties: { ...node.properties },
        touched: node.touched ?? [],
        autoTerminate: [],
        keepRels: [],
        scheduling: node.scheduling,
        schedulingTouched: node.schedulingTouched,
        position: pos,
      });

      // Gestori: le tappe "una per processor" a sinistra sulla stessa riga, poi verso le tappe condivise.
      st.userY.set(node.uid, cy);
      const sinkEntry = new Map<string, string>();
      let off = 0;
      for (const s of sinksOf(node)) {
        const t = classesIn(st.scope, s)!;
        const local = localDepth(s);
        const keyAt = (k: number) => stageKey(st.scope, s, k, t.classes[k][t.index[k].get(node.uid)!]);
        for (let k = 0; k < local; k++) {
          const cls = t.classes[k][t.index[k].get(node.uid)!];
          const hd = DIM[s.stages[k].handler.kind === 'funnel' ? 'funnel' : 'processor'];
          handlerComponent(keyAt(k), st.scope, s, k, cls, { x: colX(mainCol - 1 - off - k) - hd.w / 2, y: cy - hd.h / 2 }, handlerVars(s, k, cls, st.scope));
          if (k > 0) connect(st.scope, keyAt(k - 1), keyAt(k), forwardRels(s.stages[k - 1], catalog));
        }
        if (local > 0 && local < s.stages.length) connect(st.scope, keyAt(local - 1), keyAt(local), forwardRels(s.stages[local - 1], catalog));
        sinkEntry.set(s.id, keyAt(0));
        off += local;
      }

      const route = (rel: string, t: Target, bends: Position[] = []) => {
        if (t.kind === 'terminate') comp.autoTerminate!.push(rel);
        else if (t.kind === 'keep') comp.keepRels!.push(rel);
        else if (t.kind === 'key') connect(st.scope, node.uid, t.key, [rel], bends);
      };
      const actionTarget = (a: RelAction): Target | 'self' => {
        switch (a.kind) {
          case 'terminate':
            return { kind: 'terminate' };
          case 'open':
            return { kind: 'open' };
          case 'keep':
            return { kind: 'keep' };
          case 'next':
            return after(i);
          case 'self':
            return 'self';
          case 'link':
            return linkTarget(node.name, st.scope, a.uid);
          case 'sink': {
            const key = sinkEntry.get(a.sinkId);
            return key ? { kind: 'key', key } : { kind: 'open' };
          }
        }
      };

      const rels = relsOf(node, catalog);
      const open: string[] = [];
      for (const rel of rels) {
        const r = resolveRel(draft, node, rel);
        if (r.kind === 'main') route(rel, after(i));
        else if (r.kind === 'branch') continue; // dopo, quando conosciamo la colonna del ramo
        else {
          const t = actionTarget(r.action);
          if (t === 'self') {
            // Come fa la UI di NiFi: due punti di piega a destra del processor.
            const rx = pos.x + d.w + d.w / 2 + 5;
            connect(st.scope, node.uid, node.uid, [rel], [
              { x: rx, y: cy - 25 },
              { x: rx, y: cy + 25 },
            ]);
          } else {
            if (t.kind === 'open') open.push(rel);
            route(rel, t);
          }
        }
      }
      if (!node.mainRels.length && !isLast) warn(`"${node.name}" non ha relationship verso il nodo successivo.`);

      // Rami (anche le uscite in più, che ricevono una copia).
      layBranches(node.branches, y, d.h, cy, (b, head, bend) => {
        if (!b.rels.length) warn(`Un ramo di "${node.name}" non ha relationship assegnate.`);
        for (const rel of b.rels.filter((x) => rels.includes(x))) route(rel, head, bend);
      });

      // Una relationship collegata da qualche parte (es. a un'uscita in più) non è né terminata né aperta.
      const wired = (rel: string) => plan.connections.some((c) => c.from === node.uid && c.rels.includes(rel));
      comp.autoTerminate = comp.autoTerminate!.filter((r) => !wired(r));
      const reallyOpen = open.filter((r) => !wired(r));
      if (reallyOpen.length) warn(`"${node.name}": relationship lasciate aperte (${reallyOpen.join(', ')}), il processor resterà invalido.`);

      y += d.h + GAP;
    });

    // Fine catena: funnel o porta di uscita, solo se qualcuno ci arriva.
    const end = exit.kind === 'port' ? exit.key : endKey(chainId);
    if (endNeeded.has(end)) {
      const kind: ComponentKind = exit.kind === 'port' ? 'output-port' : 'funnel';
      const d = DIM[kind];
      add({ key: end, scope: st.scope, kind, name: exit.kind === 'port' ? 'out' : 'fine', position: { x: cx - d.w / 2, y } });
    }

    return { cols: nextCol - startCol, mainCol };
  };

  if (!draft.chain.length && !draft.lanes.length) warn('La bozza è vuota: aggiungi almeno un processor.');
  const rootIn = draft.ports?.in !== undefined ? `${ROOT}:in` : undefined;
  doScope(draft.chain, draft.lanes, '', 'root', { kind: 'policy' }, rootIn, draft.ports?.outs ?? [], draft.ports?.in || 'in');
  routeConnections(plan);
  return plan;
}

/**
 * Le code che passerebbero sopra ad altri componenti girano al largo (vedi route.ts).
 * extra: altri ostacoli per scope (es. componenti del process group che non sono nella bozza).
 */
export function routeConnections(plan: Plan, extra: Map<string, Rect[]> = new Map()) {
  const byKey = new Map(plan.components.map((c) => [c.key, c]));
  const rect = (c: PlanComponent): Rect => ({ x: c.position.x, y: c.position.y, w: DIM[c.kind].w, h: DIM[c.kind].h });
  // Una porta dentro un gruppo, vista dal gruppo padre, è il box del gruppo.
  const endpoint = (key: string, scope: string) => {
    const c = byKey.get(key);
    if (!c) return undefined;
    return c.scope === scope ? c : byKey.get(c.scope);
  };
  for (const conn of plan.connections) {
    if (conn.from === conn.to) continue; // i loop hanno già le loro pieghe
    const a = endpoint(conn.from, conn.scope);
    const b = endpoint(conn.to, conn.scope);
    if (!a || !b || a === b) continue;
    const obstacles = plan.components.filter((c) => c.scope === conn.scope && c !== a && c !== b).map(rect);
    conn.bends = routeAround(rect(a), rect(b), conn.bends, [...obstacles, ...(extra.get(conn.scope) ?? [])]);
  }
}

/** Riquadro occupato dai componenti di uno scope (per piazzare il flusso sul canvas). */
export function bounds(plan: Plan, scope = '') {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const c of plan.components) {
    if (c.scope !== scope) continue;
    const d = DIM[c.kind];
    minX = Math.min(minX, c.position.x);
    minY = Math.min(minY, c.position.y);
    maxX = Math.max(maxX, c.position.x + d.w);
    maxY = Math.max(maxY, c.position.y + d.h);
  }
  return { minX, minY, maxX, maxY };
}
