import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyReplace, compileQuery, findInProperties, highlight, previewReplace } from '../src/model/replace.ts';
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
