import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyReplace, compileQuery, contextIdsInScope, findInProperties, groupsInScope, highlight, previewReplace } from '../src/model/replace.ts';
import { proc, service, snap } from './helpers/nifi-flow.ts';

const sub = snap('g2', 'Scrittura', {
  processors: [proc('p3', 'Scrivi DB', 'PutDatabaseRecord', { 'Table Name': 'ordini_old', Host: 'db-old.local' }, { state: 'RUNNING' })],
});
const root = snap(
  'g1',
  'Ordini',
  {
    processors: [
      proc('p1', 'Chiama API', 'InvokeHTTP', { 'HTTP URL': 'https://db-old.local/api?h=DB-OLD.local', Password: '********', Note: null }, { sensitive: ['Password'], displayNames: { 'HTTP URL': 'Remote URL' } }),
      proc('p2', 'Log', 'LogAttribute', { prefix: 'nessuna corrispondenza' }),
    ],
  },
  [sub],
);
const services = [service('s1', 'Pool', 'g1', { 'Database Connection URL': 'jdbc:postgresql://db-old.local:5432/x' }, { state: 'ENABLED' }), service('s2', 'Pool spento', 'g2', { url: 'db-old.local' })];

test('findInProperties: gruppo, sottogruppi e servizi, senza sensibili', () => {
  const r = findInProperties(root, services, { text: 'db-old.local', regex: false, caseSensitive: false });
  assert.equal(r.error, undefined);
  assert.deepEqual(
    r.matches.map((m) => [m.where, m.name, m.label, m.count, m.blocked ?? '']),
    [
      ['Ordini', 'Chiama API', 'Remote URL', 2, ''],
      ['Ordini', 'Pool', 'Database Connection URL', 1, 'servizio attivo: disattivalo per modificarlo'],
      ['Ordini / Scrittura', 'Pool spento', 'url', 1, ''],
      ['Ordini / Scrittura', 'Scrivi DB', 'Host', 1, 'in esecuzione: fermalo per modificarlo'],
    ],
  );
  assert.equal(r.sensitiveSkipped, 1, 'la password non si controlla');
  assert.equal(findInProperties(root, services, { text: 'db-old.local', regex: false, caseSensitive: true }).matches[0].count, 1, 'maiuscole distinte');
  assert.match(findInProperties(root, services, { text: '(', regex: true, caseSensitive: false }).error!, /Regex non valida/);
  assert.equal(findInProperties(root, services, { text: 'ordini', regex: false, caseSensitive: false, whole: true }).matches.length, 0, 'valore intero');
  assert.equal(findInProperties(root, services, { text: 'ordini_old', regex: false, caseSensitive: false, whole: true }).matches.length, 1);
});

test('previewReplace: testo letterale o regex con gruppi', () => {
  const q = { text: 'db-old.local', regex: false, caseSensitive: false };
  const { matches } = findInProperties(root, services, q);
  const plain = previewReplace(matches, q, 'db-new.local:$1');
  assert.equal(plain[0].after, 'https://db-new.local:$1/api?h=db-new.local:$1', 'senza regex $1 resta com\'è');
  const rq = { text: '(\\w+)_old', regex: true, caseSensitive: true };
  const r = previewReplace(findInProperties(root, services, rq).matches, rq, '$1_v2');
  assert.deepEqual(
    r.map((x) => x.after),
    ['ordini_v2'],
  );
  assert.deepEqual(highlight('a-db-old.local-b', q), ['a-', 'db-old.local', '-b']);
  assert.throws(() => compileQuery({ text: '[', regex: true, caseSensitive: false }), /Regex non valida/);
});

test('applyReplace scrive su NiFi solo il necessario', async () => {
  const q = { text: 'db-old.local', regex: false, caseSensitive: false };
  const items = previewReplace(findInProperties(root, services, q).matches, q, 'db-new.local');
  // NiFi finto: p1 fermo, s2 spento ma con il valore cambiato da qualcun altro dopo la ricerca.
  const state: Record<string, any> = {
    '/processors/p1': { revision: { version: 3 }, component: { state: 'STOPPED', config: { properties: { 'HTTP URL': 'https://db-old.local/api?h=DB-OLD.local' } } } },
    '/controller-services/s2': { revision: { version: 1 }, component: { state: 'DISABLED', properties: { url: 'altro' } } },
  };
  const puts: [string, any][] = [];
  const api = {
    clientId: 'c',
    get: async (p: string) => state[p],
    put: async (p: string, body: unknown) => {
      puts.push([p, body]);
    },
  } as any;
  const progress: number[] = [];
  const res = await applyReplace(api, items, (n) => progress.push(n));
  assert.equal(res.done, 1);
  assert.deepEqual(puts, [['/processors/p1', { revision: { version: 3, clientId: 'c' }, component: { id: 'p1', config: { properties: { 'HTTP URL': 'https://db-new.local/api?h=db-new.local' } } } }]]);
  assert.deepEqual(
    res.skipped.map((s) => s.reason),
    ['servizio attivo: disattivalo per modificarlo', 'in esecuzione: fermalo per modificarlo', 'cambiata su NiFi dopo la ricerca: cerca di nuovo'],
  );
  assert.deepEqual(res.failed, []);
  assert.deepEqual(progress, [1, 2]);
});

const q0 = { text: 'db-old.local', regex: false, caseSensitive: false };

test('groupsInScope: un gruppo escluso porta via anche i suoi sottogruppi', () => {
  assert.deepEqual([...groupsInScope(root)].sort(), ['g1', 'g2'], 'senza esclusi ci sono tutti');
  assert.deepEqual([...groupsInScope(root, ['g2'])], ['g1'], 'escluso il sottogruppo');
  assert.deepEqual([...groupsInScope(root, ['g1'])], [], 'escluso il gruppo di partenza non resta niente');
});

test('findInProperties: gruppi esclusi, processor scelti e tipi', () => {
  const noSub = findInProperties(root, services, q0, { excludedGroups: ['g2'] });
  assert.deepEqual(noSub.matches.map((m) => m.name), ['Chiama API', 'Pool'], 'il sottogruppo escluso non compare, né i suoi servizi');
  const onlyP3 = findInProperties(root, services, q0, { processors: ['p3'], kinds: { service: false } });
  assert.deepEqual(onlyP3.matches.map((m) => m.name), ['Scrivi DB'], 'solo il processor scelto');
  const onlySvc = findInProperties(root, services, q0, { kinds: { processor: false } });
  assert.deepEqual(onlySvc.matches.map((m) => m.kind), ['service', 'service'], 'solo i servizi');
});

test('findInProperties: parametri (senza sensibili) e variabili dei gruppi inclusi', () => {
  const contexts = [{ id: 'ctx', name: 'Ordini', params: [{ name: 'db.host', value: 'db-old.local', sensitive: false }, { name: 'db.pwd', value: null, sensitive: true }] }];
  const variables = [
    { name: 'host', value: 'db-old.local', groupId: 'g2' },
    { name: 'host', value: 'db-old.local', groupId: 'g2' },
    { name: 'su', value: 'db-old.local', groupId: 'fuori' },
  ];
  const r = findInProperties(root, services, q0, { kinds: { processor: false, service: false, parameter: true, variable: true } }, { contexts, variables });
  assert.deepEqual(
    r.matches.map((m) => [m.kind, m.componentId, m.key, m.where]),
    [
      ['variable', 'g2', 'host', 'Ordini / Scrittura'],
      ['parameter', 'ctx', 'db.host', 'parameter context «Ordini»'],
    ],
    'un parametro e una variabile sola (niente doppioni, niente gruppi superiori)',
  );
  assert.equal(r.sensitiveSkipped, 1, 'il parametro sensibile non si controlla');
  const off = findInProperties(root, services, q0, { kinds: { processor: false, service: false } }, { contexts, variables });
  assert.equal(off.matches.length, 0, 'parametri e variabili solo se chiesti');
});

test('contextIdsInScope: contesti dei gruppi inclusi', () => {
  const withCtx = snap('g1', 'Ordini', { processGroups: [{ id: 'g2', component: { id: 'g2', name: 'Scrittura', parameterContext: { id: 'c2', component: { name: 'C2' } } }, position: { x: 0, y: 0 } }] }, [sub]);
  assert.deepEqual(contextIdsInScope(withCtx, groupsInScope(withCtx), 'c1').sort(), ['c1', 'c2'], 'quello di partenza e quello del sottogruppo');
  assert.deepEqual(contextIdsInScope(withCtx, groupsInScope(withCtx, ['g2']), 'c1'), ['c1'], 'il sottogruppo escluso non porta il suo contesto');
});

test('applyReplace: parametri e variabili con le richieste di aggiornamento di NiFi', async () => {
  const contexts = [{ id: 'ctx', name: 'Ordini', params: [{ name: 'db.host', value: 'db-old.local', sensitive: false }] }];
  const variables = [{ name: 'host', value: 'db-old.local', groupId: 'g2' }, { name: 'port', value: 'db-old.local', groupId: 'g2' }];
  const r = findInProperties(root, [], q0, { kinds: { processor: false, parameter: true, variable: true } }, { contexts, variables });
  const posts: [string, any][] = [];
  const api = {
    clientId: 'c',
    get: async (p: string) =>
      p === '/parameter-contexts/ctx'
        ? { revision: { version: 2 }, component: { parameters: [{ parameter: { name: 'db.host', value: 'db-old.local', sensitive: false, description: 'host' } }] } }
        : p === '/process-groups/g2/variable-registry'
          ? { processGroupRevision: { version: 1 }, variableRegistry: { variables: [{ variable: { name: 'host', value: 'db-old.local', processGroupId: 'g2' } }, { variable: { name: 'port', value: 'cambiata', processGroupId: 'g2' } }] } }
          : { request: { complete: true, requestId: 'r' } },
    post: async (p: string, body: any) => {
      posts.push([p, body]);
      return { request: { complete: true, requestId: 'r' } };
    },
    put: async () => {},
    delete: async () => {},
  } as any;
  const res = await applyReplace(api, previewReplace(r.matches, q0, 'db-new.local'));
  assert.equal(res.done, 2, 'un parametro e una variabile');
  assert.deepEqual(res.skipped.map((x) => x.reason), ['cambiata su NiFi dopo la ricerca: cerca di nuovo'], 'la variabile cambiata si salta');
  const param = posts.find(([p]) => p === '/parameter-contexts/ctx/update-requests')![1];
  assert.deepEqual(param.component.parameters, [{ parameter: { name: 'db.host', value: 'db-new.local', sensitive: false, description: 'host' } }], 'nuovo valore, descrizione tenuta');
  const vars = posts.find(([p]) => p === '/process-groups/g2/variable-registry/update-requests')![1];
  assert.deepEqual(vars.variableRegistry.variables, [{ variable: { name: 'host', value: 'db-new.local' } }], 'solo la variabile non cambiata');
});
