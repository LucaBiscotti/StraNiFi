import assert from 'node:assert/strict';
import { test } from 'node:test';
import { badRoute, slowest, StatsAcc, statsSnapshotOf } from '../src/model/highway-stats.ts';

const snap = (p: Record<string, [number, number, number, number, number]>, c: Record<string, [string, string, number]> = {}) =>
  statsSnapshotOf({
    processorStatusSnapshots: Object.entries(p).map(([id, [inn, out, tasks, nanos, threads]]) => ({
      processorStatusSnapshot: { id, flowFilesIn: inn, flowFilesOut: out, taskCount: tasks, tasksDurationNanos: nanos, activeThreadCount: threads, bytesIn: inn * 10, bytesOut: out * 10 },
    })),
    connectionStatusSnapshots: Object.entries(c).map(([id, [sourceId, name, inn]]) => ({ connectionStatusSnapshot: { id, sourceId, name, destinationName: 'Dopo', flowFilesIn: inn } })),
  });

const nodes = [
  { id: 'A', kind: 'processor', name: 'Leggi', type: 'x.Read' },
  { id: 'B', kind: 'processor', name: 'Scrivi', type: 'x.Put' },
  { id: 'C', kind: 'processor', name: 'Mai', type: 'x.Log' },
] as any;

test('resoconto per processor: somma solo gli aumenti, partendo dalla base del flusso vero', () => {
  const acc = new StatsAcc(1000, (id) => (['A', 'B', 'C'].includes(id) ? id : undefined));
  // traffico vecchio negli ultimi 5 minuti: non va contato
  acc.base(snap({ A: [50, 50, 50, 5e9, 0], B: [0, 0, 0, 0, 0] }));
  acc.step(snap({ A: [52, 52, 52, 5.2e9, 1], B: [0, 0, 0, 0, 0] }, { k1: ['A', 'success', 2] }), 1200);
  // la finestra di 5 minuti perde traffico vecchio (i contatori scendono) mentre ne arriva di nuovo
  acc.step(snap({ A: [40, 40, 40, 4e9, 0], B: [2, 1, 2, 3e8, 0] }, { k1: ['A', 'success', 2], k2: ['B', 'failure', 1] }), 1600);
  const r = acc.result(nodes, [
    { level: 'ERROR', source: 'Scrivi', message: 'disco pieno' },
    { level: 'ERROR', source: 'Scrivi', message: 'disco pieno' },
    { level: 'INFO', source: 'Leggi', message: 'ok' },
  ]);
  const [a, b, c] = r;
  assert.equal(a.in, 2, 'solo i 2 entrati durante il test');
  assert.equal(a.tasks, 2);
  assert.equal(a.workMs, 200);
  assert.equal(a.firstMs, 200);
  assert.equal(a.maxThreads, 1);
  assert.deepEqual(a.routes, [{ name: 'success', count: 2, bad: false }]);
  assert.equal(a.errors, 0);
  assert.equal(b.in, 2);
  assert.equal(b.out, 1);
  assert.equal(b.workMs, 300);
  assert.deepEqual(b.routes, [{ name: 'failure', count: 1, bad: true }]);
  assert.equal(b.errors, 2);
  assert.deepEqual(b.messages, ['disco pieno'], 'messaggi senza doppioni');
  assert.equal(c.tasks, 0, 'mai eseguito');
  assert.equal(slowest(r)?.id, 'B');
});

test('resoconto da zero (gruppo di test nuovo) e relationship "cattive"', () => {
  const acc = new StatsAcc(0, (id) => (id === 'copia-A' ? 'A' : undefined), true);
  acc.step(snap({ 'copia-A': [3, 3, 3, 9e6, 0], gen: [0, 1, 1, 1e6, 0] }), 100);
  const [a] = acc.result(nodes, []);
  assert.equal(a.in, 3, 'conta dal primo controllo');
  assert.equal(a.id, 'A', 'riportato all\'originale');
  assert.ok(badRoute('failure') && badRoute('No Retry'));
  assert.ok(!badRoute('success') && !badRoute('original') && !badRoute('unmatched'));
});
