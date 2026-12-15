// Da un process group vero (Snapshot) a una bozza modificabile.
//
// Regole:
// - la catena principale segue, da ogni nodo, la connessione con la relationship "più principale";
// - le altre destinazioni ancora libere diventano rami, quelle già incontrate diventano "vai a";
// - un componente finale raggiunto da più processor diventa un gestore condiviso;
// - i nodi senza ingressi diventano altri ingressi (lane);
// - nei gruppi con più porte, una porta per lato è quella principale ("in"/"out" della catena), le altre
//   diventano ingressi del gruppo (lane con porta) e uscite in più (GroupExit, con il loro "vai a" fuori);
// - quello che non si riesce a rappresentare (componenti non selezionati, connessioni doppie)
//   resta fuori dalla bozza: non viene legato, quindi la sincronizzazione non lo toccherà mai.

import type { CatalogLike } from '../nifi/catalog.ts';
import { MASK, type BoringSnapshot, type SnapComponent, type SnapConnection, type SnapProcessor, type Snapshot } from '../nifi/snapshot.ts';
import { shortType } from '../nifi/types.ts';
import { connKey, inKey, outKey } from './compile.ts';
import { importHandlers } from './import-handlers.ts';
import {
  defaultDraft,
  dropRedundantOverrides,
  exitPortKey,
  lanePortKey,
  mainPriority,
  ROOT,
  walkDraft,
  newId,
  type FlowNode,
  type GroupExit,
  type GroupNode,
  type Lane,
  type ProcessorNode,
  type RelAction,
  type Sink,
  type StructureDraft,
} from './structure.ts';

export interface ImportOptions {
  nifiVersion: string;
  /** Se presente, importa solo questi componenti del gruppo di partenza. */
  only?: Set<string>;
  /** Controller service e parametri del gruppo (vedi fetchBoring). */
  boring?: BoringSnapshot;
}

export interface ImportResult {
  draft: StructureDraft;
  warnings: string[];
}

const IN = '#in';
const OUT = '#out';
/** Vertice finto per una porta in più (di questo gruppo o di un gruppo figlio). */
const PSEUDO = 'P:';

/** Porte principali di un gruppo: l'unica, oppure quella chiamata "in"/"out", oppure la più in alto a sinistra. */
export function mainPorts(s: Snapshot): { in?: string; out?: string } {
  const pick = (kind: 'input-port' | 'output-port', name: string) => {
    const ports = s.components.filter((c) => c.kind === kind);
    const byPos = [...ports].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
    return (ports.find((p) => p.name.trim().toLowerCase() === name) ?? byPos[0])?.id;
  };
  return { in: pick('input-port', 'in'), out: pick('output-port', 'out') };
}

export function importSnapshot(snap: Snapshot, catalog: CatalogLike, opts: ImportOptions): ImportResult {
  const draft = defaultDraft();
  draft.name = snap.name || 'Flusso importato';
  draft.wrapInGroup = false;
  draft.relayout = false;
  draft.target = { groupId: snap.groupId, name: snap.name, nifiVersion: opts.nifiVersion };
  const warnings: string[] = [];
  const bind = (key: string, id: string) => (draft.bindings[key] = id);
  // uid della bozza per id NiFi: fissati in anticipo, così un "vai a" può puntare a qualcosa che non è ancora stato creato.
  const uids = new Map<string, string>();
  const uidFor = (id: string) => uids.get(id) ?? (uids.set(id, newId()), uids.get(id)!);
  /** Porte di uscita in più, per id NiFi della porta (il loro "vai a" si decide nel gruppo padre). */
  const exitsById = new Map<string, GroupExit>();

  /** Valori non di default di un processor (quelli che vale la pena mostrare e conservare). */
  const nonDefaultProps = (p: SnapProcessor): Record<string, string> => {
    const def = catalog.processor({ type: p.type, bundle: p.bundle });
    const defaults = new Map((def?.propertyDescriptors ?? []).map((d) => [d.name, d.defaultValue]));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.properties)) {
      if (v === null || v === undefined) continue;
      if (defaults.has(k) && defaults.get(k) === v) continue;
      out[k] = v;
    }
    return out;
  };

  const byPos = (a: SnapComponent, b: SnapComponent) => a.position.y - b.position.y || a.position.x - b.position.x;
  const importScope = (
    s: Snapshot,
    scopeKey: string,
    groupUid: string | undefined,
    only: Set<string> | undefined,
  ): { chain: FlowNode[]; lanes: Lane[]; reachesExit: boolean; outs: GroupExit[]; entryName?: string } => {
    const comps = new Map(s.components.map((c) => [c.id, c]));
    const inPorts = s.components.filter((c) => c.kind === 'input-port').sort(byPos);
    const outPorts = s.components.filter((c) => c.kind === 'output-port').sort(byPos);
    // Porte del gruppo: una principale per lato, le altre "in più". Il gruppo importato (livello più alto, chiavi
    // ROOT) non ha un fuori: le sue porte di uscita sono tutte "in più", raggiungibili con un "vai a".
    const isRoot = !groupUid && !only;
    const owner = groupUid ?? (isRoot ? ROOT : undefined);
    const main = groupUid ? mainPorts(s) : isRoot ? { in: mainPorts(s).in } : {};
    const entry = main.in;
    const exit = main.out;
    if (entry) bind(`${owner}:in`, entry);
    if (exit) bind(`${owner}:out`, exit);
    const extraIn = owner ? inPorts.filter((p) => p.id !== entry) : [];
    const extraOut = owner ? outPorts.filter((p) => p.id !== exit) : [];
    const outs: GroupExit[] = extraOut.map((p) => {
      const x: GroupExit = { uid: uidFor(p.id), name: p.name };
      if (groupUid) exitsById.set(p.id, x);
      bind(exitPortKey({ uid: owner! }, x), p.id);
      return x;
    });

    // Vertici gestiti: processor, funnel, gruppi.
    const vertices = new Map<string, SnapComponent>();
    for (const c of s.components) {
      if (only && !only.has(c.id)) continue;
      if (c.kind === 'processor' || c.kind === 'funnel') vertices.set(c.id, c);
      if (c.kind === 'group' && s.children[c.id]) vertices.set(c.id, c);
    }
    const childMain = new Map([...vertices.values()].filter((c) => c.kind === 'group').map((c) => [c.id, mainPorts(s.children[c.id])]));

    /** Porte in più come vertici finti: chiave nel piano e uid della bozza (per i "vai a"). */
    const pseudo = new Map<string, { key: string; uid: string; portId: string; groupId: string }>();
    const pseudoOf = (portId: string, key: string, groupId: string) => {
      const v = PSEUDO + portId;
      pseudo.set(v, { key, uid: uidFor(portId), portId, groupId });
      return v;
    };
    const vertexOf = (ep: SnapConnection['source']): string | undefined => {
      if (ep.groupId === s.groupId) {
        if (ep.id === entry) return IN;
        if (ep.id === exit) return OUT;
        if (extraIn.some((p) => p.id === ep.id)) return pseudoOf(ep.id, lanePortKey({ uid: owner! }, { uid: uidFor(ep.id) }), s.groupId);
        if (extraOut.some((p) => p.id === ep.id)) return pseudoOf(ep.id, exitPortKey({ uid: owner! }, { uid: uidFor(ep.id) }), s.groupId);
        return vertices.has(ep.id) ? ep.id : undefined;
      }
      // Porta di un gruppo figlio: la principale vale come il gruppo, le altre sono vertici finti.
      const m = childMain.get(ep.groupId);
      if (!m) return undefined;
      if (ep.id === m.in || ep.id === m.out) return ep.groupId;
      const kind = s.children[ep.groupId].components.find((c) => c.id === ep.id)?.kind;
      const g = { uid: uidFor(ep.groupId) };
      return pseudoOf(ep.id, kind === 'input-port' ? lanePortKey(g, { uid: uidFor(ep.id) }) : exitPortKey(g, { uid: uidFor(ep.id) }), ep.groupId);
    };

    interface Edge {
      conn: SnapConnection;
      from: string;
      to: string;
    }
    const edges: Edge[] = [];
    /** relationship di un processor che finiscono in connessioni non gestite */
    const keep = new Map<string, Set<string>>();
    const addKeep = (id: string, rels: string[]) => {
      const set = keep.get(id) ?? new Set();
      for (const r of rels) set.add(r);
      keep.set(id, set);
    };
    for (const conn of s.connections) {
      const from = vertexOf(conn.source);
      const to = vertexOf(conn.destination);
      if (from && to) edges.push({ conn, from, to });
      else if (from && vertices.get(from)?.kind === 'processor') addKeep(from, conn.rels);
    }
    const outEdges = (v: string) => edges.filter((e) => e.from === v && e.to !== v);
    const inSources = (v: string) => new Set(edges.filter((e) => e.to === v && e.from !== v).map((e) => e.from));

    // Gestori (anche a tappe): restano fuori dalle catene, i processor ci mandano le relationship di servizio.
    const unmanagedOut = new Set(
      s.connections.filter((x) => vertices.has(x.source.id) && x.destination.id !== x.source.id && !vertexOf(x.destination)).map((x) => x.source.id),
    );
    const handlers = importHandlers({
      vertices,
      edges,
      unmanagedOut,
      ports: new Set([IN, OUT, ...pseudo.keys()]),
      // Porte di uscita in più di questo gruppo: un gestore può finirci dentro (un "vai a" dopo l'ultima tappa).
      exits: new Map(
        [...pseudo]
          .filter(([, x]) => x.groupId === s.groupId && extraOut.some((p) => p.id === x.portId))
          .map(([v, x]) => [v, { uid: x.uid, key: x.key }]),
      ),
      props: nonDefaultProps,
      draft,
      usedHere: new Set(),
      scopeKey,
      catalog,
    });
    const sinkOf = handlers.entrySink;

    const visited = new Set<string>();
    const nodeOf = new Map<string, FlowNode>();
    const groupReachesExit = new Map<string, boolean>();
    let reachesExit = false;
    const pos = (v: string) => comps.get(v)?.position ?? { x: 0, y: 0 };
    const byPosition = (a: string, b: string) => pos(a).y - pos(b).y || pos(a).x - pos(b).x;
    const usable = (v: string) => vertices.has(v) && !visited.has(v) && !handlers.members.has(v);

    /** Quanti vertici ancora liberi si raggiungono da v (per scegliere il percorso principale). */
    const reach = (v: string) => {
      const seen = new Set<string>([v]);
      const stack = [v];
      while (stack.length) for (const e of outEdges(stack.pop()!)) if (!seen.has(e.to) && usable(e.to)) seen.add(e.to), stack.push(e.to);
      return seen.size;
    };

    /** Destinazione "principale" di un vertice: la connessione con la relationship più importante. */
    const chooseMain = (v: string, allowOut: boolean): Edge | undefined => {
      const cands = outEdges(v).filter((e) => usable(e.to) || (allowOut && e.to === OUT));
      // Prima le relationship "di successo" (success, response, ...); a parità vince il percorso più lungo.
      const score = (e: Edge) => (e.conn.rels.length ? Math.min(50, ...e.conn.rels.map(mainPriority)) : 0);
      const length = (e: Edge) => (e.to === OUT ? 0 : reach(e.to));
      cands.sort((a, b) => score(a) - score(b) || length(b) - length(a) || (a.to === OUT ? 1 : b.to === OUT ? -1 : byPosition(a.to, b.to)));
      return cands[0];
    };

    const keyIn = (v: string) =>
      v === OUT
        ? `${groupUid}:out`
        : pseudo.has(v)
          ? pseudo.get(v)!.key
          : sinkOf.has(v)
            ? `${scopeKey}:sink:${sinkOf.get(v)!.id}`
            : inKey(nodeOf.get(v)!);
    const keyOut = (v: string) => (v === IN ? `${owner}:in` : outKey(nodeOf.get(v)!));

    const makeNode = (v: string): FlowNode => {
      const c = vertices.get(v)!;
      let node: FlowNode;
      if (c.kind === 'processor') {
        const def = catalog.processor({ type: c.type, bundle: c.bundle });
        const base = new Set(def?.relationships.map((r) => r.name) ?? []);
        node = {
          uid: uidFor(v),
          kind: 'processor',
          name: c.name,
          ref: { type: c.type, bundle: c.bundle },
          mainRels: [],
          extraRels: c.relationships.map((r) => r.name).filter((r) => !base.has(r)),
          overrides: {},
          branches: [],
          properties: nonDefaultProps(c),
          scheduling: { ...c.scheduling },
          touched: [],
        } satisfies ProcessorNode;
      } else if (c.kind === 'funnel') node = { uid: uidFor(v), kind: 'funnel', name: 'Funnel' };
      else {
        const g: GroupNode = { uid: uidFor(v), kind: 'group', name: c.name, chain: [], lanes: [] };
        if (c.settings && Object.keys(c.settings).length) g.settings = { ...c.settings };
        const inner = importScope(s.children[c.id], g.uid, g.uid, undefined);
        g.chain = inner.chain;
        g.lanes = inner.lanes;
        if (inner.outs.length) g.outs = inner.outs;
        groupReachesExit.set(v, inner.reachesExit);
        node = g;
      }
      nodeOf.set(v, node);
      bind(node.uid, v);
      return node;
    };

    /** Costruisce una catena a partire da un vertice: prima il percorso principale, poi i rami. */
    const buildChain = (start: string, isMainOfGroup: boolean): FlowNode[] => {
      const path: string[] = [];
      const mainEdge = new Map<string, Edge | undefined>();
      let v: string | undefined = start;
      while (v && usable(v)) {
        visited.add(v);
        path.push(v);
        const e = chooseMain(v, isMainOfGroup);
        mainEdge.set(v, e);
        v = e && e.to !== OUT ? e.to : undefined;
      }
      if (isMainOfGroup && mainEdge.get(path[path.length - 1])?.to === OUT) reachesExit = true;
      // Ora che il percorso è prenotato, creo i nodi (i gruppi importano il loro interno).
      const chain = path.map(makeNode);

      path.forEach((vid, i) => {
        const node = chain[i];
        const main = mainEdge.get(vid);
        const isLast = i === path.length - 1;
        const doneConn = new Set<string>();
        const assigned = new Set<string>();

        if (main && (!isLast || main.to === OUT)) {
          if (node.kind === 'processor') node.mainRels = [...main.conn.rels];
          main.conn.rels.forEach((r) => assigned.add(r));
          // Un gruppo esce dalla sua porta solo se il suo interno ci arriva: altrimenti la connessione resta com'è.
          if (node.kind !== 'group' || groupReachesExit.get(vid))
            bind(connKey({ from: keyOut(vid), to: main.to === OUT ? `${groupUid}:out` : inKey(chain[i + 1]) }), main.conn.id);
          else warnings.push(`"${node.name}": la porta di uscita non è raggiunta dalla catena principale interna, il collegamento resta com'è.`);
          doneConn.add(main.conn.id);
        }

        const seenPairs = new Set<string>();
        for (const e of [...outEdges(vid), ...edges.filter((x) => x.from === vid && x.to === vid)]) {
          if (doneConn.has(e.conn.id)) continue;
          const pairKey = `${e.from}->${e.to}`;
          const fresh = e.conn.rels.filter((r) => !assigned.has(r));
          // Stessa relationship (o stesso funnel) verso un'altra destinazione libera: uscita in più, con una copia.
          if (!seenPairs.has(pairKey) && node.kind !== 'group' && usable(e.to) && (node.kind === 'funnel' || (e.conn.rels.length && !fresh.length))) {
            seenPairs.add(pairKey);
            const chainB = buildChain(e.to, false);
            const b = { uid: newId(), rels: node.kind === 'processor' ? [...e.conn.rels] : [], chain: chainB, copy: true };
            if (node.kind === 'processor') node.branches.push(b);
            else (node.branches ??= []).push(b);
            bind(connKey({ from: node.uid, to: inKey(chainB[0]) }), e.conn.id);
            continue;
          }
          if (seenPairs.has(pairKey) || (node.kind === 'processor' && e.conn.rels.length && !fresh.length)) {
            warnings.push(`"${node.name}": connessione doppia verso la stessa destinazione, resta com'è.`);
            if (node.kind === 'processor') fresh.forEach((r) => (node.overrides[r] = { kind: 'keep' }));
            continue;
          }
          seenPairs.add(pairKey);
          fresh.forEach((r) => assigned.add(r));

          if (node.kind !== 'processor') {
            // Funnel e gruppi hanno una sola uscita: la principale (o un "vai a" se è l'ultimo).
            const target = nodeOf.get(e.to)?.uid ?? pseudo.get(e.to)?.uid;
            if (isLast && !node.goto && target && (node.kind !== 'group' || groupReachesExit.get(vid))) {
              node.goto = target;
              bind(connKey({ from: keyOut(vid), to: keyIn(e.to) }), e.conn.id);
            } else warnings.push(`"${node.name}" ha più uscite: le connessioni in più restano com'erano.`);
            continue;
          }

          let action: RelAction | 'branch' | undefined;
          if (e.to === vid) action = { kind: 'self' };
          else if (sinkOf.has(e.to)) action = { kind: 'sink', sinkId: sinkOf.get(e.to)!.id };
          else if (e.to === OUT) action = { kind: 'keep' };
          else if (pseudo.has(e.to)) action = { kind: 'link', uid: pseudo.get(e.to)!.uid };
          else if (nodeOf.has(e.to) || visited.has(e.to)) action = nodeOf.has(e.to) ? { kind: 'link', uid: nodeOf.get(e.to)!.uid } : { kind: 'keep' };
          else action = 'branch';

          if (action === 'branch') {
            const chainB = buildChain(e.to, false);
            node.branches.push({ uid: newId(), rels: fresh, chain: chainB });
            bind(connKey({ from: node.uid, to: inKey(chainB[0]) }), e.conn.id);
            continue;
          }
          for (const r of fresh) node.overrides[r] = action;
          // Le connessioni verso i gestori si legano alla fine, quando si conoscono tutti i processor.
          if (action.kind !== 'keep' && action.kind !== 'sink') bind(connKey({ from: node.uid, to: e.to === vid ? node.uid : keyIn(e.to) }), e.conn.id);
        }

        if (node.kind === 'processor') {
          const snapP = vertices.get(vid) as SnapProcessor;
          for (const r of snapP.relationships) {
            if (assigned.has(r.name) || node.overrides[r.name]) continue;
            if (keep.get(vid)?.has(r.name)) node.overrides[r.name] = { kind: 'keep' };
            else node.overrides[r.name] = r.autoTerminate ? { kind: 'terminate' } : { kind: 'open' };
          }
        }
      });
      return chain;
    };

    let chain: FlowNode[] = [];
    // Ingresso dal gruppo padre: la prima destinazione è la catena principale, le altre restano com'erano.
    if (entry) {
      const fromIn = outEdges(IN).sort((a, b) => byPosition(a.to, b.to));
      const head = fromIn.find((e) => usable(e.to));
      if (head) {
        chain = buildChain(head.to, true);
        bind(connKey({ from: `${owner}:in`, to: inKey(chain[0]) }), head.conn.id);
      }
      if (fromIn.length > 1) warnings.push(`La porta di ingresso di "${s.name}" ha più destinazioni: tengo solo la prima.`);
    }
    // Porte di ingresso in più: ognuna apre un ingresso del gruppo (lane con porta).
    const lanes: Lane[] = [];
    for (const p of extraIn) {
      const lane: Lane = { uid: uidFor(p.id), chain: [], port: p.name };
      bind(lanePortKey({ uid: owner! }, lane), p.id);
      const fromP = outEdges(PSEUDO + p.id).sort((a, b) => byPosition(a.to, b.to));
      const head = fromP.find((e) => usable(e.to));
      if (head) {
        lane.chain = buildChain(head.to, false);
        bind(connKey({ from: lanePortKey({ uid: owner! }, lane), to: inKey(lane.chain[0]) }), head.conn.id);
      }
      if (fromP.length > (head ? 1 : 0))
        warnings.push(`La porta "${p.name}" di "${s.name}" va verso nodi già in un'altra catena: quel collegamento resta com'è.`);
      lanes.push(lane);
    }

    // Partenze: nodi senza ingressi gestiti; il percorso più lungo diventa la catena principale.
    const roots = [...vertices.keys()].filter((v) => usable(v) && inSources(v).size === 0).sort(byPosition);
    if (!chain.length && roots.length) {
      const best = [...roots].sort((a, b) => reach(b) - reach(a) || byPosition(a, b))[0];
      chain = buildChain(best, !!groupUid);
    }
    for (const r of roots) if (usable(r)) lanes.push({ uid: newId(), chain: buildChain(r, false) });
    // Cicli senza un inizio: parto dal più in alto rimasto.
    for (const v of [...vertices.keys()].sort(byPosition)) {
      if (!usable(v)) continue;
      if (!chain.length) chain = buildChain(v, !!groupUid);
      else lanes.push({ uid: newId(), chain: buildChain(v, false) });
    }
    // Uscite in più dei gruppi figli: proseguono verso il loro "vai a".
    for (const e of edges) {
      const x = pseudo.has(e.from) ? exitsById.get(pseudo.get(e.from)!.portId) : undefined;
      if (!x) continue;
      const target = nodeOf.get(e.to)?.uid ?? pseudo.get(e.to)?.uid;
      if (target && !x.goto) {
        x.goto = target;
        bind(connKey({ from: pseudo.get(e.from)!.key, to: keyIn(e.to) }), e.conn.id);
      } else warnings.push(`La porta "${x.name}" ha più uscite o va verso un gestore: il collegamento resta com'è.`);
    }
    handlers.finish((v) => nodeOf.get(v)?.uid, bind);
    const entryName = entry ? comps.get(entry)?.name : undefined;
    return { chain, lanes, reachesExit, outs, entryName };
  };

  const root = importScope(snap, '', undefined, opts.only);
  draft.chain = root.chain;
  draft.lanes = root.lanes;
  if (root.entryName !== undefined || root.outs.length) {
    draft.ports = {};
    if (root.entryName !== undefined) draft.ports.in = root.entryName;
    if (root.outs.length) draft.ports.outs = root.outs;
  }

  // Servizi definiti nel gruppo (quelli dei gruppi superiori restano "esistenti", non si gestiscono da qui).
  for (const sv of opts.boring?.services ?? []) {
    if (sv.groupId !== snap.groupId) continue;
    const descs = catalog.service?.({ type: sv.type, bundle: sv.bundle })?.propertyDescriptors ?? [];
    const defaults = new Map(descs.map((d) => [d.name, d.defaultValue]));
    const properties: Record<string, string> = {};
    for (const [k, v] of Object.entries(sv.properties)) if (v !== null && v !== undefined && defaults.get(k) !== v) properties[k] = v;
    const uid = newId();
    draft.services.push({ uid, name: sv.name, ref: { type: sv.type, bundle: sv.bundle }, properties, touched: [], enable: sv.state === 'ENABLED' });
    bind(`svc:${uid}`, sv.id);
  }
  const pctx = opts.boring?.parameterContext;
  if (pctx) {
    draft.parameters = {
      contextName: pctx.name,
      params: pctx.params.map((p) => ({ name: p.name, value: p.value ?? '', sensitive: p.sensitive, description: p.description, touched: false })),
      removed: [],
    };
    bind('params', pctx.id);
  }
  // Variabili del gruppo (NiFi 1.x): quelle dei gruppi superiori restano dove sono.
  const own = (opts.boring?.variables ?? []).filter((v) => v.groupId === snap.groupId);
  if (own.length) draft.variables = { vars: own.map((v) => ({ name: v.name, value: v.value ?? '' })), removed: [] };
  // Le regole globali mandano gli errori al gestore che il flusso ha già (non a un "Errori" nuovo, doppione).
  const fallback = draft.sinks.find((x) => x.id === 'errors');
  const imported = draft.sinks.filter((x) => x.id !== 'errors');
  if (fallback && imported.length) {
    const uses = new Map<string, number>();
    walkDraft(draft, (n) => {
      if (n.kind !== 'processor') return;
      for (const [rel, a] of Object.entries(n.overrides))
        if (a.kind === 'sink' && mainPriority(rel) === 100) uses.set(a.sinkId, (uses.get(a.sinkId) ?? 0) + 1);
    });
    const best = imported.filter((x) => uses.has(x.id)).sort((a, b) => uses.get(b.id)! - uses.get(a.id)!)[0];
    if (best && !uses.has('errors')) {
      for (const r of draft.rules) if (r.action.kind === 'sink' && r.action.sinkId === 'errors') r.action = { kind: 'sink', sinkId: best.id };
      draft.sinks = draft.sinks.filter((x) => x.id !== 'errors');
    }
  }
  // Le scelte del flusso che coincidono con le regole diventano "segue la regola".
  dropRedundantOverrides(draft, catalog);
  return { draft, warnings };
}

export const describeType = (type: string) => shortType(type);
