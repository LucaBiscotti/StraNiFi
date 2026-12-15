// Import: riconosce i gestori (anche a tappe) in un process group vero.
//
// Un gestore è un gruppo di componenti in fondo al flusso:
// - ci si entra solo con relationship "di servizio" (failure, retry, unmatched, ...), oppure è un componente finale
//   raggiunto da più processor;
// - ogni componente ha al massimo un'uscita, verso la tappa dopo, e niente connessioni verso l'esterno;
//   l'ultima tappa può proseguire verso una porta di uscita del gruppo (la stessa per tutti: il "vai a" del gestore);
// - tutte le strade hanno lo stesso numero di tappe.
// Componenti con lo stesso tipo e property (a meno dei segnaposto) diventano un gestore solo: uno per processor,
// uno per tutti o a gruppi, secondo come si dividono i processor. Se qualcosa non torna, quei componenti restano
// nel flusso come nodi normali (prima si prova a tenere almeno i componenti finali come gestori).

import { tr } from '../i18n/i18n.ts';
import type { CatalogLike } from '../nifi/catalog.ts';
import type { SnapComponent, SnapConnection, SnapProcessor } from '../nifi/snapshot.ts';
import { connKey, fillTemplate } from './compile.ts';
import { componentName, stageClasses, stageKey, type StageClass } from './handlers.ts';
import { mainPriority, newId, pickMainRels, type HandlerSpec, type Sink, type SinkStage, type StructureDraft } from './structure.ts';

export interface ImpEdge {
  conn: SnapConnection;
  from: string;
  to: string;
}

export interface HandlerImport {
  /** Tutti i componenti che fanno parte di un gestore (non entrano nelle catene). */
  members: Set<string>;
  /** Prima tappa -> gestore (le relationship che ci arrivano diventano "→ gestore"). */
  entrySink: Map<string, Sink>;
  /** Dopo aver creato i nodi: lega componenti e connessioni dei gestori alle chiavi del piano. */
  finish(uidOf: (v: string) => string | undefined, bind: (key: string, id: string) => void): void;
}

interface Ctx {
  vertices: Map<string, SnapComponent>;
  edges: ImpEdge[];
  /** Vertici con connessioni verso componenti non gestiti. */
  unmanagedOut: Set<string>;
  /** Marcatori delle porte del gruppo (ingresso/uscita). */
  ports: Set<string>;
  /** Porte di uscita in cui può finire un gestore: vertice → uid del punto "vai a" e chiave nel piano. */
  exits?: Map<string, { uid: string; key: string }>;
  props: (p: SnapProcessor) => Record<string, string>;
  draft: StructureDraft;
  /** Gestori già usati in questo scope (non si riusano due volte nello stesso process group). */
  usedHere: Set<string>;
  scopeKey: string;
  catalog: CatalogLike;
}

/** Un gestore ricostruito, con le chiavi provvisorie (id dei vertici) al posto degli uid dei processor. */
interface Built {
  sink: Sink;
  /** Vertici di ogni tappa. */
  byStage: string[][];
  /** Utenti (vertici processor) in ordine. */
  users: string[];
  usersOf: Map<string, string[]>;
  entryEdges: ImpEdge[];
  internalEdges: ImpEdge[];
  /** Connessioni dall'ultima tappa alla porta di uscita (il "vai a" del gestore). */
  exitEdges: ImpEdge[];
}

const serviceOnly = (e: ImpEdge) => e.conn.rels.length > 0 && e.conn.rels.every((r) => mainPriority(r) === 100);

export function importHandlers(ctx: Ctx): HandlerImport {
  const excluded = new Set<string>();
  for (let round = 0; round <= ctx.vertices.size; round++) {
    const res = attempt(ctx, excluded);
    if (!('exclude' in res)) return res;
    for (const v of res.exclude) excluded.add(v);
  }
  return { members: new Set(), entrySink: new Map(), finish: () => {} };
}

function attempt(ctx: Ctx, excluded: Set<string>): HandlerImport | { exclude: string[] } {
  const { vertices, edges } = ctx;
  const outsOf = (v: string) => edges.filter((e) => e.from === v && e.to !== v);
  const insOf = (v: string) => edges.filter((e) => e.to === v && e.from !== v);
  const isProc = (v: string) => vertices.get(v)?.kind === 'processor';
  const exits = ctx.exits ?? new Map<string, { uid: string; key: string }>();

  // 1. candidati: processor o funnel, al massimo un'uscita, nessun loop, nessuna connessione verso l'esterno
  const H = new Set<string>();
  for (const [v, c] of vertices) {
    if (c.kind === 'group' || excluded.has(v) || ctx.unmanagedOut.has(v)) continue;
    if (edges.some((e) => e.from === v && e.to === v)) continue;
    const outs = new Set(outsOf(v).map((e) => e.to));
    if (outs.size > 1 || [...outs].some((t) => ctx.ports.has(t) && !exits.has(t))) continue;
    const ins = insOf(v);
    if (!ins.length || ins.some((e) => ctx.ports.has(e.from))) continue;
    H.add(v);
  }
  // 2. restringo finché tutto torna
  const extOf = (v: string) => insOf(v).filter((e) => !H.has(e.from));
  /** Tappa dopo (dentro il gestore) e uscita verso una porta (dopo l'ultima tappa). */
  const nextOf = (v: string) => outsOf(v).find((e) => H.has(e.to));
  const exitOf = (v: string) => outsOf(v).find((e) => exits.has(e.to));
  let changed = true;
  while (changed) {
    changed = false;
    for (const v of [...H]) {
      const out = outsOf(v)[0];
      const ext = extOf(v);
      const internal = insOf(v).filter((e) => H.has(e.from));
      const final = !out || exits.has(out.to);
      const finalShared = final && new Set(ext.map((e) => e.from)).size >= 2;
      const ok =
        (final || H.has(out.to)) &&
        (ext.length > 0) !== (internal.length > 0) &&
        ext.every((e) => isProc(e.from) && (finalShared || serviceOnly(e)));
      if (!ok) {
        H.delete(v);
        changed = true;
      }
    }
  }
  if (!H.size) return { members: H, entrySink: new Map(), finish: () => {} };

  // 3. tappa di ogni componente: le prime tappe sono quelle con ingressi dall'esterno
  const depth = new Map<string, number>();
  const conflict = new Set<string>();
  for (const v of H) {
    if (!extOf(v).length) continue;
    let d = 0;
    for (let cur: string | undefined = v; cur; cur = nextOf(cur)?.to, d++) {
      if (depth.has(cur) && depth.get(cur) !== d) conflict.add(cur);
      depth.set(cur, Math.max(depth.get(cur) ?? 0, d));
      if (d > H.size) break;
    }
  }
  // componenti collegati
  const parent = new Map([...H].map((v) => [v, v]));
  const find = (v: string): string => (parent.get(v) === v ? v : find(parent.get(v)!));
  for (const v of H) {
    const out = nextOf(v);
    if (out) parent.set(find(out.to), find(v));
  }
  const ccs = new Map<string, string[]>();
  for (const v of H) ccs.set(find(v), [...(ccs.get(find(v)) ?? []), v]);

  const nonFinal = (cc: string[]) => cc.filter((v) => nextOf(v));
  const bad: string[] = [];
  const usersOf = new Map<string, string[]>();
  const shapes: { cc: string[]; sig: string; stages: string[][] }[] = [];
  for (const cc of ccs.values()) {
    const n = Math.max(...cc.map((v) => depth.get(v) ?? -1)) + 1;
    const stages: string[][] = Array.from({ length: n }, () => []);
    let ok = cc.every((v) => depth.has(v) && !conflict.has(v));
    if (ok) for (const v of cc) stages[depth.get(v)!].push(v);
    // le strade finiscono tutte all'ultima tappa
    ok &&= cc.every((v) => (nextOf(v) ? depth.get(v)! < n - 1 : depth.get(v) === n - 1));
    // dopo l'ultima tappa: tutti verso la stessa porta di uscita, o nessuno
    if (ok) ok = new Set(stages[n - 1].map((v) => exitOf(v)?.to ?? '')).size === 1;
    // stesso tipo per tappa, stesse relationship verso la tappa dopo
    const sigs: unknown[] = [];
    if (ok)
      for (const st of stages) {
        const kinds = new Set(st.map((v) => vertexSig(vertices.get(v)!, outsOf(v)[0])));
        if (kinds.size !== 1) ok = false;
        sigs.push([...kinds][0]);
      }
    // utenti: chi entra nella prima tappa; ognuno in un solo componente per tappa
    if (ok)
      stages.forEach((st, k) => {
        const seen = new Set<string>();
        for (const v of st) {
          const us = k === 0 ? [...new Set(extOf(v).map((e) => e.from))] : [...new Set(insOf(v).flatMap((e) => usersOf.get(e.from) ?? []))];
          if (us.some((u) => seen.has(u))) ok = false;
          us.forEach((u) => seen.add(u));
          usersOf.set(v, us);
        }
      });
    if (!ok) {
      bad.push(...nonFinal(cc));
      if (!nonFinal(cc).length) bad.push(...cc);
      continue;
    }
    shapes.push({ cc, sig: JSON.stringify(sigs), stages });
  }
  if (bad.length) return { exclude: bad };

  // 4. componenti con la stessa forma diventano un gestore solo (se nomi e property tornano), altrimenti uno a testa
  const built: Built[] = [];
  const bySig = new Map<string, typeof shapes>();
  for (const s of shapes) bySig.set(s.sig, [...(bySig.get(s.sig) ?? []), s]);
  for (const group of bySig.values()) {
    const together = infer(ctx, group.map((g) => g.stages), usersOf, outsOf, extOf, edges, exits);
    if (together) {
      built.push(together);
      continue;
    }
    for (const g of group) {
      const alone = infer(ctx, [g.stages], usersOf, outsOf, extOf, edges, exits);
      if (alone) built.push(alone);
      else {
        const nf = nonFinal(g.cc);
        bad.push(...(nf.length ? nf : g.cc));
      }
    }
  }
  if (bad.length) return { exclude: bad };

  // 5. gestori uguali a uno già nella bozza (altri process group, o il gestore di default) diventano quello
  for (const b of built) {
    const same = ctx.draft.sinks.find((x) => !ctx.usedHere.has(x.id) && sinkSignature(x) === sinkSignature(b.sink));
    if (same) {
      mergeInto(same, b.sink);
      b.sink = same;
    } else ctx.draft.sinks.push(b.sink);
    ctx.usedHere.add(b.sink.id);
  }

  const entrySink = new Map<string, Sink>();
  for (const b of built) for (const v of b.byStage[0]) entrySink.set(v, b.sink);
  return {
    members: H,
    entrySink,
    finish(uidOf, bind) {
      for (const b of built) {
        const uid = (v: string) => uidOf(v) ?? v;
        // gruppi: da vertici a uid dei processor
        for (const st of b.sink.stages) {
          if (!st.assign) continue;
          for (const [k, g] of Object.entries(st.assign)) {
            if (!b.users.includes(k)) continue;
            delete st.assign[k];
            st.assign[uid(k)] = g;
          }
        }
        const classes = stageClasses(b.sink, b.users.map((u) => ({ uid: uid(u), name: vertices.get(u)!.name })));
        const keyOf = new Map<string, string>();
        b.byStage.forEach((vs, k) => {
          for (const v of vs) {
            const us = new Set((b.usersOf.get(v) ?? []).map(uid));
            const cls = classes[k].find((c) => c.users.length === us.size && c.users.every((u) => us.has(u)))!;
            keyOf.set(v, stageKey(ctx.scopeKey, b.sink, k, cls));
            bind(keyOf.get(v)!, v);
          }
        });
        const done = new Set<string>();
        const bindConn = (from: string, to: string, id: string) => {
          const key = connKey({ from, to });
          if (!done.has(key)) bind(key, id);
          done.add(key);
        };
        for (const e of b.internalEdges) bindConn(keyOf.get(e.from)!, keyOf.get(e.to)!, e.conn.id);
        for (const e of b.exitEdges) bindConn(keyOf.get(e.from)!, exits.get(e.to)!.key, e.conn.id);
        for (const e of b.entryEdges) bindConn(uid(e.from), keyOf.get(e.to)!, e.conn.id);
      }
    },
  };
}

function vertexSig(c: SnapComponent, out: ImpEdge | undefined) {
  if (c.kind !== 'processor') return JSON.stringify([c.kind]);
  const p = c as SnapProcessor;
  return JSON.stringify([p.type, [...(out?.conn.rels ?? [])].sort()]);
}

/** Ricostruisce un gestore da una o più catene di componenti con la stessa forma. */
function infer(
  ctx: Ctx,
  parts: string[][][],
  usersOf: Map<string, string[]>,
  outsOf: (v: string) => ImpEdge[],
  extOf: (v: string) => ImpEdge[],
  edges: ImpEdge[],
  exits: Map<string, { uid: string; key: string }>,
): Built | undefined {
  const n = parts[0].length;
  const byStage = Array.from({ length: n }, (_, k) => parts.flatMap((p) => p[k]));
  const users = byStage[0].flatMap((v) => usersOf.get(v)!);
  if (new Set(users).size !== users.length) return undefined;
  const name = (v: string) => ctx.vertices.get(v)!.name;
  const relsTo = (u: string) => {
    const set = new Set(byStage[0].flatMap((v) => extOf(v).filter((e) => e.from === u).flatMap((e) => e.conn.rels)));
    return (ctx.vertices.get(u) as SnapProcessor).relationships.map((r) => r.name).filter((r) => set.has(r));
  };

  const sink: Sink = { id: newId(), name: '', stages: [] };
  let prevLocal = true;
  for (let k = 0; k < n; k++) {
    const vs = byStage[k];
    const one = (v: string) => usersOf.get(v)!.length === 1;
    const suffix = (v: string, s: string) => (name(v).endsWith(` · ${s}`) ? name(v).slice(0, -(s.length + 3)) : undefined);
    let grouping: SinkStage['grouping'];
    let base: string;
    const groupsNamed: { v: string; g: string }[] = [];
    const indivBases = prevLocal && vs.every(one) ? vs.map((v) => suffix(v, name(usersOf.get(v)![0]))) : [];
    const funnel = ctx.vertices.get(vs[0])!.kind === 'funnel';
    if (funnel) {
      // I funnel su NiFi non hanno nome: conta solo come si dividono i processor.
      grouping = vs.length === 1 ? 'shared' : prevLocal && vs.every(one) ? 'individual' : 'custom';
      base = k === 0 ? tr('Raccolta') : '';
      if (grouping === 'custom') vs.forEach((v, i) => groupsNamed.push({ v, g: String.fromCharCode(65 + (i % 26)) + (i >= 26 ? i : '') }));
    } else if (indivBases.length && indivBases.every((b) => b !== undefined && b === indivBases[0])) {
      grouping = 'individual';
      base = indivBases[0]!;
    } else if (vs.length === 1) {
      grouping = 'shared';
      base = name(vs[0]);
    } else {
      grouping = 'custom';
      const cut = vs.map((v) => {
        const i = name(v).lastIndexOf(' · ');
        return i > 0 ? [name(v).slice(0, i), name(v).slice(i + 3)] : [undefined, name(v)];
      });
      const common = cut.every((c) => c[0] !== undefined && c[0] === cut[0][0]);
      base = common ? cut[0][0]! : '';
      vs.forEach((v, i) => groupsNamed.push({ v, g: common ? cut[i][1]! : name(v) }));
    }
    prevLocal = grouping === 'individual' && prevLocal;

    const c0 = ctx.vertices.get(vs[0])!;
    let handler: HandlerSpec;
    if (c0.kind === 'funnel') handler = { kind: 'funnel' };
    else {
      const p0 = c0 as SnapProcessor;
      const props: Record<string, string> = {};
      const varsOf = (v: string): Record<string, string> => {
        const us = usersOf.get(v)!;
        const g = groupsNamed.find((x) => x.v === v)?.g ?? '';
        return grouping === 'individual'
          ? { processor: name(us[0]), relationship: relsTo(us[0]).join(', '), group: '', sink: '' }
          : { processor: '', relationship: '', group: g, sink: '' };
      };
      const actual = (v: string) => ctx.props(ctx.vertices.get(v) as SnapProcessor);
      const keys = new Set(vs.flatMap((v) => Object.keys(actual(v))));
      for (const key of keys) {
        const v0 = actual(vs[0])[key] ?? '';
        const vars = varsOf(vs[0]);
        // Segnaposto: provo a sostituire il valore del processor o del gruppo (ovunque, o solo l'ultima volta).
        let all = v0;
        let last = v0;
        for (const [ph, val] of Object.entries(vars)) {
          if (!val) continue;
          all = all.split(val).join(`{{${ph}}}`);
          const i = last.lastIndexOf(val);
          if (i >= 0) last = last.slice(0, i) + `{{${ph}}}` + last.slice(i + val.length);
        }
        // Con un solo componente "uno per processor" tutto torna: meglio il segnaposto (vale anche per i processor futuri).
        const cands = grouping === 'individual' && vs.length === 1 ? [last, v0] : [v0, last, all];
        const fits = (t: string) => vs.every((v) => fillTemplate(t, varsOf(v)) === (actual(v)[key] ?? ''));
        const tpl = cands.find(fits);
        if (tpl === undefined) return undefined;
        props[key] = tpl;
      }
      handler = { kind: 'processor', ref: { type: p0.type, bundle: p0.bundle }, properties: props };
    }
    const st: SinkStage = { id: k === 0 ? 's1' : `s${k + 1}`, handler, grouping };
    if (k === 0) sink.name = base || name(vs[0]);
    if (k === 0 ? !base : !funnel) st.name = base;
    if (grouping === 'custom') {
      st.groups = groupsNamed.map((x) => ({ id: newId(), name: x.g }));
      st.assign = {};
      groupsNamed.forEach((x, i) => usersOf.get(x.v)!.forEach((u) => (st.assign![u] = st.groups![i].id)));
    }
    // relationship verso la tappa dopo (se non è quella di default)
    const out = outsOf(vs[0])[0];
    if (out && c0.kind === 'processor') {
      const all = (ctx.catalog.processor({ type: (c0 as SnapProcessor).type })?.relationships ?? []).map((r) => r.name);
      const def = pickMainRels(all.length ? all : (c0 as SnapProcessor).relationships.map((r) => r.name));
      if (JSON.stringify([...out.conn.rels].sort()) !== JSON.stringify([...def].sort())) st.forward = [...out.conn.rels];
    }
    sink.stages.push(st);
  }

  // Controllo: rifacendo i conti escono gli stessi componenti con gli stessi nomi.
  const classes = stageClasses(sink, users.map((u) => ({ uid: u, name: name(u) })));
  for (let k = 0; k < n; k++) {
    if (classes[k].length !== byStage[k].length) return undefined;
    for (const v of byStage[k]) {
      const us = new Set(usersOf.get(v));
      const cls: StageClass | undefined = classes[k].find((c) => c.users.length === us.size && c.users.every((u) => us.has(u)));
      if (!cls) return undefined;
      const base = k === 0 ? (sink.stages[0].name ?? sink.name) : sink.stages[k].name!;
      if (ctx.vertices.get(v)!.kind === 'processor' && componentName(base, cls) !== name(v)) return undefined;
    }
  }
  const all = new Set(byStage.flat());
  const exitEdges = edges.filter((e) => byStage[n - 1].includes(e.from) && exits.has(e.to));
  if (exitEdges.length) sink.goto = exits.get(exitEdges[0].to)!.uid;
  return {
    sink,
    byStage,
    users,
    usersOf,
    entryEdges: edges.filter((e) => byStage[0].includes(e.to) && !all.has(e.from)),
    internalEdges: edges.filter((e) => all.has(e.from) && all.has(e.to)),
    exitEdges,
  };
}

/** Due gestori sono lo stesso se hanno nome, tappe, tipi e property uguali (i gruppi si uniscono). */
export function sinkSignature(s: Sink): string {
  return JSON.stringify([
    s.name,
    s.goto ?? '',
    s.stages.map((st, k) => {
      const h = st.handler;
      const props = h.kind === 'processor' ? Object.entries(h.properties).sort(([a], [b]) => a.localeCompare(b)) : [];
      return [st.grouping, k === 0 ? (st.name ?? s.name) : st.name, h.kind, h.kind === 'processor' ? h.ref.type : '', props, st.forward ?? []];
    }),
  ]);
}

/** Unisce i gruppi di un gestore importato in quello uguale già presente. */
function mergeInto(target: Sink, from: Sink) {
  target.stages.forEach((st, k) => {
    const src = from.stages[k];
    if (st.grouping !== 'custom' || !src.groups) return;
    st.groups ??= [];
    st.assign ??= {};
    for (const g of src.groups) {
      let t = st.groups.find((x) => x.name === g.name);
      if (!t) st.groups.push((t = { id: newId(), name: g.name }));
      for (const [u, gid] of Object.entries(src.assign ?? {})) if (gid === g.id) st.assign[u] = t.id;
    }
  });
}
