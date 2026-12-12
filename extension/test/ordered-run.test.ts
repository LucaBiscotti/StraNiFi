import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flowOrder, runOrderedStart, runOrderedStop, startPlan, stopPlan, type FlowEdge, type OrderedDeps } from '../src/model/ordered-run.ts';
import { queuedFromStatus } from '../src/nifi/run-state.ts';

const e = (id: string, from: string, to: string): FlowEdge => ({ id, from, to });

// a → b → d ; a → c → d ; d → e
const diamond = [e('ab', 'a', 'b'), e('ac', 'a', 'c'), e('bd', 'b', 'd'), e('cd', 'c', 'd'), e('de', 'd', 'e')];

test('ordine: livelli del grafo con rombo e cammino più lungo', () => {
  const o = flowOrder(['a', 'b', 'c', 'd', 'e'], [...diamond, e('ae', 'a', 'e')]);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((x) => o.get(x)!.level), [0, 1, 1, 2, 3], 'e sta dopo d anche se a→e è diretta');
});

test('ordine: un ciclo conta come un solo livello', () => {
  const o = flowOrder(['a', 'b', 'c', 'd'], [e('1', 'a', 'b'), e('2', 'b', 'c'), e('3', 'c', 'b'), e('4', 'c', 'd')]);
  assert.equal(o.get('b')!.scc, o.get('c')!.scc);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((x) => o.get(x)!.level), [0, 1, 1, 2]);
});

test('piano di fermata: un passo per livello, attese sulle code a monte', () => {
  const plan = stopPlan(['a', 'b', 'c', 'd', 'e'], diamond);
  assert.deepEqual(plan.map((s) => s.procs), [['a'], ['b', 'c'], ['d'], ['e']]);
  assert.deepEqual(plan[0].waitFor, []);
  assert.deepEqual(plan[1].waitFor.sort(), ['ab', 'ac']);
  assert.deepEqual(plan[2].waitFor.sort(), ['ab', 'ac', 'bd', 'cd'], 'anche le code più a monte');
});

test('piano di fermata: la coda interna a un ciclo non si aspetta; porte e funnel in mezzo sì', () => {
  const plan = stopPlan(['a', 'b', 'c', 'd'], [e('1', 'a', 'b'), e('2', 'b', 'c'), e('3', 'c', 'b'), e('4', 'c', 'f'), e('5', 'f', 'd')]);
  assert.deepEqual(plan.map((s) => s.procs), [['a'], ['b', 'c'], ['d']]);
  assert.deepEqual(plan[1].waitFor, ['1']);
  assert.deepEqual(plan[2].waitFor.sort(), ['1', '4', '5']);
});

test('piano di fermata: i processor fuori dalla selezione non bloccano l’attesa', () => {
  const plan = stopPlan(['a', 'c'], [e('1', 'a', 'b'), e('2', 'b', 'c')], new Set(['b']));
  assert.deepEqual(plan.map((s) => s.procs), [['a'], ['c']]);
  assert.deepEqual(plan[1].waitFor, []);
});

test('piano di avvio: dal fondo verso la sorgente', () => {
  assert.deepEqual(startPlan(['a', 'b', 'c', 'd', 'e'], diamond).map((s) => s.procs), [['e'], ['d'], ['b', 'c'], ['a']]);
});

function fake(over: Partial<OrderedDeps> & { queues?: () => Map<string, number> } = {}) {
  let t = 0;
  const log: string[] = [];
  const deps: OrderedDeps = {
    setState: async (id, st) => void log.push(`${st}:${id}`),
    queued: async () => over.queues?.() ?? new Map(),
    sleep: async (ms) => void (t += ms),
    now: () => t,
    cancelled: () => false,
    onProgress: () => undefined,
    ...over,
  };
  return { deps, log };
}

test('fermata in ordine: aspetta che la coda si svuoti prima di fermare il livello dopo', async () => {
  let reads = 0;
  const { deps, log } = fake({
    queues: () => new Map([['ab', ++reads < 4 ? 5 : 0]]),
    setState: async (id, st) => void log.push(`${st}:${id}:letture=${reads}`),
  });
  const r = await runOrderedStop(stopPlan(['a', 'b'], [e('ab', 'a', 'b')]), deps);
  assert.equal(r.outcome, 'done');
  assert.equal(log[0], 'STOPPED:a:letture=0');
  assert.ok(Number(log[1].split('=')[1]) >= 5, 'b si ferma dopo due letture vuote di fila: ' + log[1]);
});

test('fermata in ordine: timeout lascia i processor a valle avviati', async () => {
  const { deps, log } = fake({ queues: () => new Map([['ab', 3]]) });
  const r = await runOrderedStop(stopPlan(['a', 'b'], [e('ab', 'a', 'b')]), deps, { timeoutMs: 10_000, pollMs: 1000 });
  assert.equal(r.outcome, 'timeout');
  assert.deepEqual(log, ['STOPPED:a']);
  assert.deepEqual(r.untouched, ['b']);
});

test('fermata in ordine: annulla durante l’attesa', async () => {
  let n = 0;
  const { deps, log } = fake({ queues: () => new Map([['ab', 3]]), cancelled: () => ++n > 3 });
  const r = await runOrderedStop(stopPlan(['a', 'b'], [e('ab', 'a', 'b')]), deps);
  assert.equal(r.outcome, 'cancelled');
  assert.deepEqual(log, ['STOPPED:a']);
  assert.deepEqual(r.untouched, ['b']);
});

test('fermata in ordine: errore su un processor interrompe, non si va avanti', async () => {
  const { deps } = fake({
    setState: async (id) => {
      if (id === 'a') throw new Error('a: rifiutato');
    },
  });
  const r = await runOrderedStop(stopPlan(['a', 'b'], [e('ab', 'a', 'b')]), deps);
  assert.equal(r.outcome, 'error');
  assert.deepEqual(r.errors, ['a: rifiutato']);
  assert.deepEqual(r.untouched, ['b']);
});

test('avvio in ordine: dal fondo; un errore non ferma gli altri', async () => {
  const { deps, log } = fake({
    setState: async (id, st) => {
      if (id === 'b') throw new Error('b: non valido');
      log.push(`${st}:${id}`);
    },
  });
  const r = await runOrderedStart(startPlan(['a', 'b', 'c'], [e('1', 'a', 'b'), e('2', 'b', 'c')]), deps);
  assert.deepEqual(log, ['RUNNING:c', 'RUNNING:a']);
  assert.equal(r.outcome, 'error');
  assert.deepEqual(r.errors, ['b: non valido']);
});

test('code: flowfile in coda dalla risposta di stato, anche nei sottogruppi', () => {
  const m = queuedFromStatus({
    processGroupStatus: {
      aggregateSnapshot: {
        connectionStatusSnapshots: [{ connectionStatusSnapshot: { id: 'q1', flowFilesQueued: 7 } }],
        processGroupStatusSnapshots: [{ processGroupStatusSnapshot: { connectionStatusSnapshots: [{ connectionStatusSnapshot: { id: 'q2', flowFilesQueued: 0 } }] } }],
      },
    },
  });
  assert.deepEqual([...m], [['q1', 7], ['q2', 0]]);
});
