import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFlows, compareParams, paramsToCopy, treeFromJson, treeFromSnapshot } from '../src/model/compare.ts';
import { conn, group, proc, service, snap } from './helpers/nifi-flow.ts';

// DEV: letto da NiFi.
const dev = snap(
  'g1',
  'Ordini',
  {
    processors: [
      proc('p1', 'Leggi', 'GetFile', { 'Input Directory': '/dev/in', 'Keep Source File': 'false' }),
      proc('p2', 'Chiama', 'InvokeHTTP', { 'HTTP URL': 'https://dev.local', Password: '********' }, { sensitive: ['Password'], displayNames: { 'HTTP URL': 'Remote URL' }, period: '5 sec' }),
      proc('p3', 'Vecchio', 'LogAttribute'),
    ],
    connections: [conn('c1', { id: 'p1', name: 'Leggi' }, { id: 'p2', name: 'Chiama' }, ['success'], 'g1')],
    processGroups: [group('g2', 'Scrittura')],
  },
  [snap('g2', 'Scrittura', { processors: [proc('p4', 'Scrivi', 'PutFile', { Directory: '/out' })] })],
);
const devTree = treeFromSnapshot(dev, [service('s1', 'Pool', 'g1', { url: 'jdbc:dev' })], 'DEV', {
  context: 'Parametri',
  params: [{ name: 'host', value: 'dev', sensitive: false }],
});

// PROD: "Download flow definition" di NiFi.
const prodJson = JSON.stringify({
  flowContents: {
    name: 'Ordini',
    parameterContextName: 'Parametri',
    processors: [
      { identifier: 'x1', name: 'Leggi', type: 'org.apache.nifi.processors.standard.GetFile', properties: { 'Input Directory': '/prod/in', 'Keep Source File': 'false' }, schedulingStrategy: 'TIMER_DRIVEN', schedulingPeriod: '0 sec', concurrentlySchedulableTaskCount: 1, autoTerminatedRelationships: [] },
      {
        identifier: 'x2',
        name: 'Chiama',
        type: 'org.apache.nifi.processors.standard.InvokeHTTP',
        properties: { 'HTTP URL': 'https://dev.local' },
        propertyDescriptors: { Password: { name: 'Password', displayName: 'Password', sensitive: true } },
        schedulingStrategy: 'TIMER_DRIVEN',
        schedulingPeriod: '1 sec',
        concurrentlySchedulableTaskCount: 4,
        autoTerminatedRelationships: [],
      },
      { identifier: 'x5', name: 'Nuovo', type: 'org.apache.nifi.processors.standard.LogMessage', properties: {}, autoTerminatedRelationships: ['success'] },
    ],
    connections: [{ source: { id: 'x1', name: 'Leggi', type: 'PROCESSOR' }, destination: { id: 'x2', name: 'Chiama', type: 'PROCESSOR' }, selectedRelationships: ['success'], backPressureObjectThreshold: 20000, backPressureDataSizeThreshold: '1 GB', flowFileExpiration: '0 sec' }],
    controllerServices: [{ name: 'Pool', type: 'org.apache.nifi.dbcp.DBCPConnectionPool', properties: { url: 'jdbc:prod' } }],
    processGroups: [{ name: 'Scrittura', processors: [{ identifier: 'x4', name: 'Scrivi', type: 'org.apache.nifi.processors.standard.PutFile', properties: { Directory: '/out' }, schedulingStrategy: 'TIMER_DRIVEN', schedulingPeriod: '0 sec', concurrentlySchedulableTaskCount: 1, autoTerminatedRelationships: [] }] }],
  },
  parameterContexts: { Parametri: { name: 'Parametri', parameters: [{ name: 'host', value: 'prod', sensitive: false }] } },
});

test('treeFromJson legge un flow definition e rifiuta il resto', () => {
  const prod = treeFromJson(prodJson, 'PROD');
  assert.equal(prod.name, 'Ordini');
  assert.deepEqual(prod.params?.params.map((p) => p.value), ['prod']);
  assert.ok(prod.items.some((i) => i.key === 'processor|Scrittura|Scrivi'));
  assert.throws(() => treeFromJson('{"a": 1}'), /Non riconosco il JSON/);
  assert.throws(() => treeFromJson('{'), /non è un JSON valido/);
  assert.deepEqual(treeFromJson(JSON.stringify(devTree)), devTree, 'un confronto salvato si rilegge com\'è');
});

test('compareFlows: aggiunti, tolti, cambiati, sensibili esclusi', () => {
  const prod = treeFromJson(prodJson, 'PROD');
  const d = compareFlows(devTree, prod);
  assert.deepEqual(
    d.removed.map((i) => i.key),
    ['processor||Vecchio'],
  );
  assert.deepEqual(
    d.added.map((i) => i.key),
    ['processor||Nuovo'],
  );
  const changed = Object.fromEntries(d.changed.map((c) => [c.a.key, c.diffs.map((x) => `${x.label}: ${x.a} → ${x.b}`)]));
  assert.deepEqual(changed, {
    'processor||Leggi': ['Input Directory: /dev/in → /prod/in'],
    'processor||Chiama': ['Pianificazione: TIMER_DRIVEN 5 sec → TIMER_DRIVEN 1 sec', 'Task concorrenti: 1 → 4'],
    'connection||Leggi → Chiama': ['Back pressure: 10000 / 1 GB → 20000 / 1 GB'],
    'service||Pool': ['url: jdbc:dev → jdbc:prod'],
  });
  assert.equal(d.sensitiveSkipped, 1, 'la password non si confronta');
  assert.equal(d.same, 2, 'gruppo Scrittura e Scrivi uguali');
  const relaxed = compareFlows(devTree, prod, { ignoreScheduling: true, ignoreQueues: true });
  assert.deepEqual(
    relaxed.changed.map((c) => c.a.key),
    ['processor||Leggi', 'service||Pool'],
  );
});

test('compareFlows: nomi ripetuti si accoppiano in ordine', () => {
  const two = snap('g', 'X', { processors: [proc('a', 'Log', 'LogAttribute'), proc('b', 'Log', 'LogAttribute')] });
  const one = snap('g', 'X', { processors: [proc('c', 'Log', 'LogAttribute')] });
  const d = compareFlows(treeFromSnapshot(two, [], 'A'), treeFromSnapshot(one, [], 'B'));
  assert.deepEqual(
    d.removed.map((i) => i.key),
    ['processor||Log#2'],
  );
});

test('compareParams e paramsToCopy', () => {
  const a = [
    { name: 'host', value: 'dev', sensitive: false },
    { name: 'porta', value: '5432', sensitive: false },
    { name: 'solo_dev', value: 'x', sensitive: false },
    { name: 'pwd', value: null, sensitive: true },
  ];
  const b = [
    { name: 'host', value: 'prod', sensitive: false },
    { name: 'porta', value: '5432', sensitive: false },
    { name: 'pwd', value: null, sensitive: true },
    { name: 'solo_prod', value: 'y', sensitive: false, description: 'd' },
  ];
  const d = compareParams(a, b);
  assert.deepEqual(
    d.map((x) => `${x.status} ${x.name}`),
    ['only-a solo_dev', 'only-b solo_prod', 'different host', 'sensitive pwd', 'same porta'],
  );
  const copy = paramsToCopy(d, ['solo_dev', 'host', 'pwd', 'solo_prod'], 'a');
  assert.deepEqual(copy.params, [
    { name: 'solo_dev', value: 'x', sensitive: false, description: undefined },
    { name: 'host', value: 'dev', sensitive: false, description: undefined },
  ]);
  assert.deepEqual(copy.skipped, ['pwd'], 'i sensibili vanno inseriti a mano');
  assert.deepEqual(
    paramsToCopy(d, ['solo_prod'], 'b').params.map((p) => [p.name, p.value, p.description]),
    [['solo_prod', 'y', 'd']],
  );
});
