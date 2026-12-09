import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matches, stateRows } from '../src/model/state-rows.ts';
import { stepsTo } from '../src/nifi/run-state.ts';
import type { Snapshot } from '../src/nifi/snapshot.ts';

const proc = (id: string, name: string, state: string, invalid = false) => ({
  id,
  kind: 'processor' as const,
  name,
  type: 'org.apache.nifi.processors.standard.' + name,
  properties: {},
  relationships: [],
  scheduling: {} as any,
  state,
  position: { x: 0, y: 0 },
  validationErrors: invalid ? ['manca qualcosa'] : [],
});
const conn = (id: string, from: string, to: string, queued: number) => ({
  id,
  source: { id: from, groupId: 'g', type: 'PROCESSOR', name: from },
  destination: { id: to, groupId: 'g', type: 'PROCESSOR', name: to },
  rels: ['success'],
  bends: [],
  queued,
  settings: {} as any,
});

const inner: Snapshot = { groupId: 'sub', name: 'Sotto', components: [proc('c', 'LogAttribute', 'DISABLED')], connections: [], children: {} };
const snap: Snapshot = {
  groupId: 'g',
  name: 'Flusso',
  components: [proc('a', 'GenerateFlowFile', 'RUNNING'), proc('b', 'UpdateAttribute', 'STOPPED', true), { id: 'sub', kind: 'group', name: 'Sotto', position: { x: 0, y: 0 } }],
  connections: [conn('q1', 'a', 'b', 12), conn('q2', 'b', 'x', 0)],
  children: { sub: inner },
};

test('processor e code: righe dal gruppo legato, anche dai sottogruppi', () => {
  const { procs, queues } = stateRows(snap);
  assert.deepEqual(
    procs.map((p) => [p.name, p.state, p.invalid, p.path]),
    [
      ['GenerateFlowFile', 'RUNNING', false, ''],
      ['UpdateAttribute', 'STOPPED', true, ''],
      ['LogAttribute', 'DISABLED', false, 'Sotto'],
    ],
  );
  assert.deepEqual(queues.map((q) => [q.from, q.to, q.queued]), [['a', 'b', 12], ['b', 'x', 0]]);
});

test('processor e code: bozza legata solo ad alcuni componenti', () => {
  const { procs, queues } = stateRows(snap, new Set(['a']));
  assert.deepEqual(procs.map((p) => p.id), ['a']);
  assert.deepEqual(queues.map((q) => q.id), ['q1']);
});

test('processor e code: passaggi tra gli stati e filtro', () => {
  assert.deepEqual(stepsTo('DISABLED', 'RUNNING'), ['STOPPED', 'RUNNING']);
  assert.deepEqual(stepsTo('RUNNING', 'DISABLED'), ['STOPPED', 'DISABLED']);
  assert.deepEqual(stepsTo('STOPPED', 'RUNNING'), ['RUNNING']);
  assert.deepEqual(stepsTo('RUNNING', 'RUNNING'), []);
  assert.ok(matches('upd sotto', 'UpdateAttribute', 'X', 'Sotto'));
  assert.ok(!matches('kafka', 'UpdateAttribute'));
  assert.ok(matches('', 'qualsiasi'));
});

test('stato sui box: run status di processor anche nei sottogruppi', async () => {
  const { runStatesFromStatus } = await import('../src/nifi/run-state.ts');
  const m = runStatesFromStatus({
    processGroupStatus: {
      aggregateSnapshot: {
        processorStatusSnapshots: [
          { processorStatusSnapshot: { id: 'a', runStatus: 'Running' } },
          { processorStatusSnapshot: { id: 'b', runStatus: 'Invalid' } },
        ],
        processGroupStatusSnapshots: [
          { processGroupStatusSnapshot: { processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'c', runStatus: 'Disabled' } }] } },
        ],
      },
    },
  });
  assert.deepEqual([...m], [['a', 'running'], ['b', 'invalid'], ['c', 'disabled']]);
});
