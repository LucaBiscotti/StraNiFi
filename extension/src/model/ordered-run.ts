// Fermata e avvio "in ordine" di un flusso: si ferma dalla sorgente, si aspetta che le code a valle si svuotino e si
// passa al livello successivo (nessun dato perso); si avvia dal fondo verso la sorgente. Qui solo logica pura:
// l'ordinamento sul grafo, il piano e il ciclo di esecuzione con le operazioni su NiFi passate dal chiamante.

export interface FlowEdge {
  /** Id della coda (connection). */
  id: string;
  /** Id del componente di partenza e di arrivo (processor, porta, funnel…). */
  from: string;
  to: string;
}

export interface NodeOrder {
  /** 0 = sorgenti; i cicli contano come un solo nodo. */
  level: number;
  /** Componente fortemente connesso (un ciclo di code): stesso valore = stesso ciclo. */
  scc: number;
}

/** Livello di ogni componente nel grafo orientato: lunghezza del cammino più lungo dalle sorgenti, cicli compressi. */
export function flowOrder(nodeIds: string[], edges: FlowEdge[]): Map<string, NodeOrder> {
  const nodes = new Set(nodeIds);
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    nodes.add(e.from);
    nodes.add(e.to);
    (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
  }
  // Tarjan: componenti fortemente connesse
  let counter = 0;
  let count = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const scc = new Map<string, number>();
  const visit = (v: string) => {
    idx.set(v, counter);
    low.set(v, counter++);
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.set(w, count);
      } while (w !== v);
      count++;
    }
  };
  for (const v of nodes) if (!idx.has(v)) visit(v);

  // livelli sul grafo dei componenti (aciclico): Kahn
  const out: Set<number>[] = Array.from({ length: count }, () => new Set());
  const indeg = new Array<number>(count).fill(0);
  for (const e of edges) {
    const a = scc.get(e.from)!;
    const b = scc.get(e.to)!;
    if (a !== b && !out[a].has(b)) {
      out[a].add(b);
      indeg[b]++;
    }
  }
  const level = new Array<number>(count).fill(0);
  const queue: number[] = [];
  indeg.forEach((d, i) => d === 0 && queue.push(i));
  while (queue.length) {
    const a = queue.shift()!;
    for (const b of out[a]) {
      level[b] = Math.max(level[b], level[a] + 1);
      if (--indeg[b] === 0) queue.push(b);
    }
  }
  const res = new Map<string, NodeOrder>();
  for (const v of nodes) res.set(v, { level: level[scc.get(v)!], scc: scc.get(v)! });
  return res;
}

export interface OrderedStep {
  /** Processor da fermare (o avviare) in questo passo. */
  procs: string[];
  /** Code da aspettare vuote prima del passo (solo per la fermata). */
  waitFor: string[];
}

/** Processor raggruppati per livello, dalla sorgente al fondo. */
function byLevel(procIds: string[], order: Map<string, NodeOrder>): string[][] {
  const levels = new Map<number, string[]>();
  for (const id of procIds) {
    const l = order.get(id)?.level ?? 0;
    (levels.get(l) ?? levels.set(l, []).get(l)!).push(id);
  }
  return [...levels.keys()].sort((a, b) => a - b).map((l) => levels.get(l)!);
}

/**
 * Piano di fermata: un passo per livello, dalla sorgente in giù. Prima di fermare un livello si aspettano vuote le
 * code a monte (tutte, non solo quelle dirette: un funnel o una porta in mezzo le passa avanti). Non si aspettano
 * le code interne a un ciclo né quelle che toccano un processor di `outside` (già fermo, disabilitato o non
 * scelto: non partecipa allo svuotamento e la coda non si svuoterebbe mai).
 */
export function stopPlan(procIds: string[], edges: FlowEdge[], outside: Set<string> = new Set()): OrderedStep[] {
  const order = flowOrder(procIds, edges);
  const incoming = new Map<string, FlowEdge[]>();
  for (const e of edges) (incoming.get(e.to) ?? incoming.set(e.to, []).get(e.to)!).push(e);

  return byLevel(procIds, order).map((procs) => {
    const upstream = new Set<string>(procs);
    const todo = [...procs];
    const wait = new Set<string>();
    while (todo.length) {
      const v = todo.pop()!;
      for (const e of incoming.get(v) ?? []) {
        if (order.get(e.from)!.scc !== order.get(e.to)!.scc && !outside.has(e.from) && !outside.has(e.to)) wait.add(e.id);
        if (!upstream.has(e.from)) {
          upstream.add(e.from);
          todo.push(e.from);
        }
      }
    }
    return { procs, waitFor: [...wait] };
  });
}

/** Piano di avvio: dal fondo verso la sorgente, senza attese. */
export function startPlan(procIds: string[], edges: FlowEdge[]): OrderedStep[] {
  return byLevel(procIds, flowOrder(procIds, edges))
    .reverse()
    .map((procs) => ({ procs, waitFor: [] }));
}

export type ProcProgress = 'waiting' | 'working' | 'done' | 'error';

export interface OrderedDeps {
  /** Ferma o avvia un processor su NiFi. */
  setState(id: string, state: 'RUNNING' | 'STOPPED'): Promise<void>;
  /** Flowfile in coda per ogni coda (id coda → numero). */
  queued(): Promise<Map<string, number>>;
  sleep(ms: number): Promise<void>;
  now(): number;
  cancelled(): boolean;
  /** Avanzamento di un processor; con `id` nullo, un messaggio generale (`note` = flowfile ancora in coda). */
  onProgress(id: string | null, status: ProcProgress, note?: string): void;
}

export interface OrderedResult {
  outcome: 'done' | 'cancelled' | 'timeout' | 'error';
  errors: string[];
  /** Processor non toccati perché il lavoro si è interrotto. */
  untouched: string[];
}

export interface OrderedOptions {
  /** Attesa massima per lo svuotamento delle code di un passo (ms). */
  timeoutMs: number;
  pollMs: number;
}

export const DEFAULT_ORDERED: OrderedOptions = { timeoutMs: 5 * 60_000, pollMs: 1500 };

/** Aspetta che le code siano vuote in due letture di fila (un processor appena fermato può ancora scrivere). */
async function waitEmpty(ids: string[], deps: OrderedDeps, opt: OrderedOptions): Promise<'ok' | 'cancelled' | 'timeout'> {
  if (!ids.length) return 'ok';
  const until = deps.now() + opt.timeoutMs;
  let calm = 0;
  for (;;) {
    if (deps.cancelled()) return 'cancelled';
    const q = await deps.queued();
    const left = ids.reduce((a, id) => a + (q.get(id) ?? 0), 0);
    if (left === 0) {
      if (++calm >= 2) return 'ok';
    } else {
      calm = 0;
      deps.onProgress(null, 'waiting', `${left}`);
      if (deps.now() >= until) return 'timeout';
    }
    await deps.sleep(opt.pollMs);
  }
}

/** Ferma in ordine: per ogni passo aspetta le code a monte, poi ferma i processor del livello. */
export async function runOrderedStop(plan: OrderedStep[], deps: OrderedDeps, opt: OrderedOptions = DEFAULT_ORDERED): Promise<OrderedResult> {
  const errors: string[] = [];
  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    const later = plan.slice(i + 1).flatMap((s) => s.procs);
    for (const id of step.procs) deps.onProgress(id, 'waiting');
    const w = await waitEmpty(step.waitFor, deps, opt);
    if (w !== 'ok') return { outcome: w, errors, untouched: [...step.procs, ...later] };
    for (let j = 0; j < step.procs.length; j++) {
      const id = step.procs[j];
      if (deps.cancelled()) return { outcome: 'cancelled', errors, untouched: [...step.procs.slice(j), ...later] };
      deps.onProgress(id, 'working');
      try {
        await deps.setState(id, 'STOPPED');
        deps.onProgress(id, 'done');
      } catch (e) {
        errors.push(`${(e as Error).message}`);
        deps.onProgress(id, 'error', (e as Error).message);
        // fermarsi a metà strada: andare avanti darebbe code che non si svuotano
        return { outcome: 'error', errors, untouched: [...step.procs.slice(j + 1), ...later] };
      }
    }
  }
  return { outcome: 'done', errors, untouched: [] };
}

/** Avvia dal fondo verso la sorgente; un errore su un processor non ferma gli altri. */
export async function runOrderedStart(plan: OrderedStep[], deps: OrderedDeps): Promise<OrderedResult> {
  const errors: string[] = [];
  const all = plan.flatMap((s) => s.procs);
  let done = 0;
  for (const step of plan) {
    for (const id of step.procs) {
      if (deps.cancelled()) return { outcome: 'cancelled', errors, untouched: all.slice(done) };
      deps.onProgress(id, 'working');
      try {
        await deps.setState(id, 'RUNNING');
        deps.onProgress(id, 'done');
      } catch (e) {
        errors.push((e as Error).message);
        deps.onProgress(id, 'error', (e as Error).message);
      }
      done++;
    }
  }
  return { outcome: errors.length ? 'error' : 'done', errors, untouched: [] };
}
