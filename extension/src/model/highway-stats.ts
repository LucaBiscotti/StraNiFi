// Highway: resoconto per processor a fine test. Dai contatori di stato di NiFi (flowfile e byte entrati/usciti, task
// eseguiti e la loro durata) letti a ogni controllo durante il test, più i bollettini.
// NiFi tiene quei contatori su una finestra mobile di 5 minuti: si sommano solo gli aumenti tra un controllo e il
// successivo (una discesa è traffico vecchio che esce dalla finestra), così valgono anche per test lunghi.

import type { HwNode } from './highway.ts';

/** Contatori di un processor in un istante (quelli dello status di NiFi). */
export interface ProcCounters {
  in: number;
  out: number;
  bytesIn: number;
  bytesOut: number;
  tasks: number;
  nanos: number;
  threads: number;
}

/** Una coda: da chi parte, con che nome (le relationship, se non ha un nome) e quanti flowfile ci sono entrati. */
export interface ConnCounters {
  sourceId: string;
  name: string;
  destName: string;
  in: number;
}

export interface StatsSnapshot {
  procs: Map<string, ProcCounters>;
  conns: Map<string, ConnCounters>;
}

/** Lo status di NiFi (aggregateSnapshot) nei contatori che servono qui. */
export function statsSnapshotOf(aggregate: any): StatsSnapshot {
  const out: StatsSnapshot = { procs: new Map(), conns: new Map() };
  const walk = (g: any) => {
    for (const p of g?.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      out.procs.set(x.id, {
        in: x.flowFilesIn ?? 0,
        out: x.flowFilesOut ?? 0,
        bytesIn: x.bytesIn ?? 0,
        bytesOut: x.bytesOut ?? 0,
        tasks: x.taskCount ?? 0,
        nanos: x.tasksDurationNanos ?? 0,
        threads: x.activeThreadCount ?? 0,
      });
    }
    for (const c of g?.connectionStatusSnapshots ?? []) {
      const x = c.connectionStatusSnapshot;
      out.conns.set(x.id, { sourceId: x.sourceId ?? '', name: x.name ?? '', destName: x.destinationName ?? '', in: x.flowFilesIn ?? 0 });
    }
    for (const child of g?.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(aggregate);
  return out;
}

/** Resoconto di un processor. */
export interface ProcStat {
  id: string;
  name: string;
  type?: string;
  /** Flowfile entrati e usciti (usciti: verso tutte le code, anche le copie). */
  in: number;
  out: number;
  bytesIn: number;
  bytesOut: number;
  /** Esecuzioni (task) e il loro tempo totale di lavoro. */
  tasks: number;
  workMs: number;
  /** Primo e ultimo controllo in cui ha lavorato, dall'inizio del test (ms). */
  firstMs?: number;
  lastMs?: number;
  /** Thread al lavoro insieme, al massimo. */
  maxThreads: number;
  /** Dove ha mandato i flowfile: per coda (nome o relationship), quanti. */
  routes: { name: string; count: number; bad: boolean }[];
  errors: number;
  warnings: number;
  /** Primi messaggi dei bollettini (ERROR e WARNING). */
  messages: string[];
}

const BAD = /fail|error|errore|retry|timeout|invalid|no retry|not\s*found|dropped|rejected|exception/i;

/** Una relationship o coda che di solito vuol dire che qualcosa è andato storto. */
export const badRoute = (name: string) => BAD.test(name);

/**
 * Accumula i contatori durante il test. `toPlan` riporta un id di NiFi al componente del percorso (nel gruppo di test:
 * la copia all'originale); gli altri (generatori, catture) si ignorano.
 */
export class StatsAcc {
  private prev?: StatsSnapshot;
  private sum = new Map<string, ProcCounters & { first?: number; last?: number }>();
  private routes = new Map<string, Map<string, number>>();

  private t0: number;
  private toPlan: (id: string) => string | undefined;

  /** `fromZero`: gruppo di test appena creato, tutto quello che si vede al primo controllo è del test. */
  constructor(t0: number, toPlan: (id: string) => string | undefined, fromZero = false) {
    this.t0 = t0;
    this.toPlan = toPlan;
    if (fromZero) this.prev = { procs: new Map(), conns: new Map() };
  }

  /** Base: lo stato prima della partenza (sul flusso vero i contatori hanno già il traffico degli ultimi 5 minuti). */
  base(s: StatsSnapshot) {
    this.prev = s;
  }

  step(s: StatsSnapshot, now: number) {
    const prev = this.prev;
    this.prev = s;
    if (!prev) return;
    const up = (a: number, b: number) => Math.max(0, a - b);
    for (const [nid, c] of s.procs) {
      const id = this.toPlan(nid);
      if (!id) continue;
      const p = prev.procs.get(nid) ?? { in: 0, out: 0, bytesIn: 0, bytesOut: 0, tasks: 0, nanos: 0, threads: 0 };
      const acc = this.sum.get(id) ?? { in: 0, out: 0, bytesIn: 0, bytesOut: 0, tasks: 0, nanos: 0, threads: 0 };
      const dTasks = up(c.tasks, p.tasks);
      acc.in += up(c.in, p.in);
      acc.out += up(c.out, p.out);
      acc.bytesIn += up(c.bytesIn, p.bytesIn);
      acc.bytesOut += up(c.bytesOut, p.bytesOut);
      acc.tasks += dTasks;
      acc.nanos += up(c.nanos, p.nanos);
      acc.threads = Math.max(acc.threads, c.threads);
      if (dTasks > 0 || c.threads > 0) {
        acc.first ??= now - this.t0;
        acc.last = now - this.t0;
      }
      this.sum.set(id, acc);
    }
    for (const [cid, c] of s.conns) {
      const id = this.toPlan(c.sourceId);
      if (!id) continue;
      const d = up(c.in, prev.conns.get(cid)?.in ?? 0);
      if (!d) continue;
      const name = c.name || `→ ${c.destName}`;
      const m = this.routes.get(id) ?? new Map<string, number>();
      m.set(name, (m.get(name) ?? 0) + d);
      this.routes.set(id, m);
    }
  }

  /** Il resoconto, nell'ordine del percorso; i bollettini si attribuiscono per nome del processor. */
  result(nodes: HwNode[], bulletins: { level: string; source: string; message: string }[]): ProcStat[] {
    return nodes
      .filter((n) => n.kind === 'processor')
      .map((n) => {
        const a = this.sum.get(n.id);
        const mine = bulletins.filter((b) => b.source === n.name);
        const routes = [...(this.routes.get(n.id) ?? new Map<string, number>())]
          .map(([name, count]) => ({ name, count, bad: badRoute(name) }))
          .sort((x, y) => y.count - x.count);
        return {
          id: n.id,
          name: n.name,
          type: n.type,
          in: a?.in ?? 0,
          out: a?.out ?? 0,
          bytesIn: a?.bytesIn ?? 0,
          bytesOut: a?.bytesOut ?? 0,
          tasks: a?.tasks ?? 0,
          workMs: Math.round((a?.nanos ?? 0) / 1e6),
          firstMs: a?.first,
          lastMs: a?.last,
          maxThreads: a?.threads ?? 0,
          routes,
          errors: mine.filter((b) => b.level === 'ERROR').length,
          warnings: mine.filter((b) => b.level === 'WARNING' || b.level === 'WARN').length,
          messages: [...new Set(mine.filter((b) => b.level !== 'INFO' && b.level !== 'DEBUG').map((b) => b.message))].slice(0, 3),
        };
      });
  }
}

/** Il processor che ha lavorato di più (il collo di bottiglia del test), se ha senso dirlo. */
export function slowest(stats: ProcStat[]): ProcStat | undefined {
  const worked = stats.filter((s) => s.workMs > 0);
  if (worked.length < 2) return undefined;
  return worked.reduce((a, b) => (b.workMs > a.workMs ? b : a));
}
