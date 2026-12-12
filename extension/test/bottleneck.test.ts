import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBottlenecks, historyGrowth, queuedHistory, statsFromStatus, type ConnStat, type ProcStat } from '../src/model/bottleneck.ts';

const proc = (id: string, o: Partial<ProcStat> = {}): ProcStat => ({
  id,
  groupId: 'g',
  name: id,
  type: 'X',
  running: true,
  activeThreads: 0,
  tasks: 100,
  taskNanos: 1e9,
  ...o,
});
const conn = (id: string, from: string, to: string, o: Partial<ConnStat> = {}): ConnStat => ({
  id,
  groupId: 'g',
  name: '',
  sourceId: from,
  sourceName: from,
  destId: to,
  destName: to,
  queued: 0,
  percentUse: 0,
  flowFilesIn: 100,
  flowFilesOut: 100,
  ...o,
});

test('un flusso sano non ha colli di bottiglia', () => {
  const r = findBottlenecks({ processors: [proc('a'), proc('b')], connections: [conn('c', 'a', 'b', { queued: 3, percentUse: 1 })] });
  assert.deepEqual(r, [], 'nessun risultato atteso');
});

test('coda piena: il destinatario salta in cima, saturo → più task concorrenti', () => {
  const r = findBottlenecks({
    processors: [proc('a'), proc('slow', { taskNanos: 290e9, tasks: 50 }), proc('c')],
    connections: [conn('c1', 'a', 'slow', { queued: 10000, percentUse: 100, flowFilesIn: 500, flowFilesOut: 50 }), conn('c2', 'slow', 'c', { queued: 2, percentUse: 1 })],
  });
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 'slow');
  assert.equal(r[0].severity, 'high');
  assert.ok(r[0].reasons.some((x) => x.includes('piena')), 'deve dire che la coda è piena');
  assert.ok(r[0].reasons.some((x) => x.includes('saturo')), 'deve dire che è saturo');
  assert.ok(r[0].suggestions.some((x) => x.includes('task concorrenti')));
});

test('coda piena con destinatario poco carico: suggerisce di rivedere la soglia', () => {
  const r = findBottlenecks({ processors: [proc('a'), proc('b', { taskNanos: 5e9 })], connections: [conn('c', 'a', 'b', { queued: 1000, percentUse: 100 })] });
  assert.ok(r[0].suggestions.some((x) => x.includes('soglia di back pressure')));
  assert.ok(r[0].reasons.some((x) => x.includes('non è saturo')));
});

test('più task concorrenti configurati: la saturazione si misura per task', () => {
  const p = proc('b', { taskNanos: 290e9, concurrentTasks: 4 });
  const r = findBottlenecks({ processors: [proc('a'), p], connections: [conn('c', 'a', 'b', { queued: 500, percentUse: 70 })] });
  assert.ok(!r[0].reasons.some((x) => x.includes('saturo')), '290 s su 4 task non è saturo');
});

test('task lenti sono segnalati', () => {
  const r = findBottlenecks({ processors: [proc('a'), proc('b', { tasks: 10, taskNanos: 60e9 })], connections: [conn('c', 'a', 'b', { queued: 800, percentUse: 80 })] });
  assert.ok(r[0].reasons.some((x) => x.includes('6.0 s') || x.includes('lenti') || x.includes('saturo')));
});

test('destinatario fermo', () => {
  const r = findBottlenecks({ processors: [proc('a'), proc('b', { running: false })], connections: [conn('c', 'a', 'b', { queued: 20, percentUse: 65 })] });
  assert.ok(r[0].reasons.some((x) => x.includes('fermo')));
  assert.ok(r[0].score >= 80);
});

test('coda che cresce sotto soglia (in > out) ed ordinamento per gravità', () => {
  const r = findBottlenecks({
    processors: [proc('a'), proc('b'), proc('c')],
    connections: [
      conn('c1', 'a', 'b', { queued: 300, percentUse: 10, flowFilesIn: 400, flowFilesOut: 100 }),
      conn('c2', 'b', 'c', { queued: 9000, percentUse: 95, flowFilesIn: 100, flowFilesOut: 100 }),
    ],
  });
  assert.deepEqual(r.map((x) => x.id), ['c', 'b']);
  assert.ok(r[1].reasons[0].includes('cresce'));
  assert.ok(r[0].score > r[1].score);
});

test('la crescita da status history conta anche se in/out sono pari', () => {
  assert.equal(historyGrowth([1, 1, 1]), 0);
  assert.ok(historyGrowth([0, 10, 50, 120, 300, 700]) > 0);
  assert.equal(historyGrowth([5, 9]), 0, 'troppi pochi punti');
  const r = findBottlenecks({ processors: [proc('a'), proc('b')], connections: [conn('c', 'a', 'b', { queued: 700, percentUse: 5, history: [0, 10, 50, 120, 300, 700] })] });
  assert.equal(r.length, 1);
});

test('cluster: suggerisce il load balancing solo se in cluster', () => {
  const base = { processors: [proc('a'), proc('b')], connections: [conn('c', 'a', 'b', { queued: 900, percentUse: 90 })] };
  assert.ok(!findBottlenecks(base)[0].suggestions.some((x) => x.includes('load balancing')));
  assert.ok(findBottlenecks({ ...base, clustered: true })[0].suggestions.some((x) => x.includes('load balancing')));
});

test('processor sorgente lento e saturo, senza code', () => {
  const r = findBottlenecks({ processors: [proc('src', { tasks: 4, taskNanos: 280e9 })], connections: [] });
  assert.equal(r[0].id, 'src');
});

test('statsFromStatus e queuedHistory leggono le risposte di NiFi', () => {
  const json = {
    processGroupStatus: {
      aggregateSnapshot: {
        id: 'root',
        processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'p1', groupId: 'root', name: 'Get', type: 'org.apache.nifi.processors.standard.GetFile', runStatus: 'Running', taskCount: 7, tasksDurationNanos: 5e9 } }],
        connectionStatusSnapshots: [
          { connectionStatusSnapshot: { id: 'c1', groupId: 'root', sourceId: 'p1', sourceName: 'Get', destinationId: 'p2', destinationName: 'Put', flowFilesQueued: 12, percentUseCount: 20, percentUseBytes: 55, flowFilesIn: 5, flowFilesOut: 4 } },
        ],
        processGroupStatusSnapshots: [
          { processGroupStatusSnapshot: { id: 'sub', processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'p2', name: 'Put', type: 'x.PutFile', runStatus: 'Stopped' } }] } },
        ],
      },
    },
  };
  const s = statsFromStatus(json);
  assert.deepEqual(s.processors.map((p) => [p.id, p.type, p.running, p.groupId]), [['p1', 'GetFile', true, 'root'], ['p2', 'PutFile', false, 'sub']]);
  assert.equal(s.connections[0].percentUse, 55, 'il maggiore tra numero e dimensione');
  assert.deepEqual(queuedHistory({ statusHistory: { aggregateSnapshots: [{ statusMetrics: { queuedCount: 3 } }, { statusMetrics: { queuedCount: 8 } }] } }), [3, 8]);
  assert.deepEqual(queuedHistory({}), []);
});
