import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintFlow, lintSummary, looksSecret } from '../src/model/lint.ts';
import { conn, funnel, group, paramContext, proc, service, snap } from './helpers/nifi-flow.ts';

const gen = proc('p1', 'Genera ordini', 'GenerateFlowFile');
const call = proc(
  'p2',
  'InvokeHTTP',
  'InvokeHTTP',
  { 'HTTP URL': 'https://api.example.com', password: 'hunter2', 'Basic Authentication Password': '********', token: '#{api_token}', 'Token Endpoint URL': 'https://x/token' },
  { rels: [{ name: 'Response' }, { name: 'Failure', autoTerminate: true }, { name: 'Retry' }], sensitive: ['Basic Authentication Password'] },
);
const lonely = proc('p3', 'Prova vecchia', 'LogAttribute', { 'Log Level': '#{livello}' });
const sub = snap('g2', 'Vuoto', {});
const root = snap(
  'g1',
  'Ordini',
  {
    processors: [gen, call, lonely],
    connections: [conn('c1', { id: 'p1', name: 'Genera ordini' }, { id: 'p2', name: 'InvokeHTTP' }, ['success'], 'g1', { objectThreshold: 0, sizeThreshold: '0 B' }), conn('c2', { id: 'p2' }, { id: 'f1' }, ['Response'], 'g1', { type: 'FUNNEL' })],
    processGroups: [group('g2', 'Vuoto')],
    funnels: [funnel('f1')],
  },
  [sub],
);
const services = [service('s1', 'DB vecchio', 'g1', { 'Database User': 'app', Password: 'segreta', 'Database Connection URL': 'jdbc:x' }), service('s2', 'DB', 'g1', { Password: '********' }, { sensitive: ['Password'], referencing: ['p2'] })];
const ctx = paramContext('pc', 'Parametri ordini', [
  { name: 'api_token', value: 'abc', sensitive: false },
  { name: 'livello', value: 'info' },
  { name: 'mai_usato', value: 'x' },
  { name: 'db_password', value: null, sensitive: true },
]);

test('looksSecret: nomi di segreti, ma non le loro impostazioni', () => {
  assert.ok(looksSecret('password'));
  assert.ok(looksSecret('Client Secret'));
  assert.ok(looksSecret('api-key'));
  assert.ok(!looksSecret('Token Endpoint URL'));
  assert.ok(!looksSecret('Password Authentication Strategy'.replace('Password ', 'Password ')), 'strategy');
  assert.ok(!looksSecret('HTTP URL'));
});

test('lintFlow trova i problemi del flusso', () => {
  const issues = lintFlow({ snapshot: root, services, parameterContext: ctx });
  const got = issues.map((i) => `${i.severity} ${i.kind} ${i.name}`);
  assert.deepEqual(got, [
    'error open-relationship InvokeHTTP',
    'warn isolated Prova vecchia',
    'warn no-backpressure Genera ordini → InvokeHTTP',
    'warn secret DB vecchio',
    'warn secret InvokeHTTP',
    'warn secret-param api_token',
    'warn unused-service DB vecchio',
    'info default-name InvokeHTTP',
    'info empty-group Vuoto',
    'info isolated Funnel',
    'info silent-failure InvokeHTTP',
    'info unused-param db_password',
    'info unused-param mai_usato',
  ]);
  const secret = issues.find((i) => i.kind === 'secret' && i.componentId === 'p2')!;
  assert.match(secret.message, /"password"/, 'segnala la property dinamica in chiaro, non quella sensibile né il parametro');
  assert.equal(issues.filter((i) => i.kind === 'secret' && i.componentId === 'p2').length, 1);
  const open = issues.find((i) => i.kind === 'open-relationship')!;
  assert.match(open.message, /"Retry"/);
  const empty = issues.find((i) => i.kind === 'empty-group')!;
  assert.equal(empty.groupId, 'g1', 'il gruppo vuoto si mostra dal gruppo che lo contiene');
  assert.equal(empty.where, 'Ordini / Vuoto');
  assert.deepEqual(lintSummary(issues), { error: 1, warn: 6, info: 6 });
});

test('lintFlow: un flusso in ordine non ha problemi', () => {
  const a = proc('a', 'Leggi file', 'GetFile');
  const b = proc('b', 'Scrivi file', 'PutFile', {}, { rels: [{ name: 'success', autoTerminate: true }, { name: 'failure' }] });
  const ok = snap('g', 'Pulito', { processors: [a, b], connections: [conn('c', { id: 'a' }, { id: 'b' }, ['success'], 'g'), conn('r', { id: 'b' }, { id: 'b' }, ['failure'], 'g')] });
  assert.deepEqual(lintFlow({ snapshot: ok, services: [] }), []);
});
