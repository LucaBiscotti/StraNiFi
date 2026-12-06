import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evalJsonPath, isActive, jsonPathNeedsJson, jsonPaths, joltKeys, mergeFresh, propView, valueFromEL, valueToEL, type ValueSpec } from '../src/model/life.ts';
import { newProcessorNode } from '../src/model/structure.ts';
import type { PropDesc } from '../src/nifi/catalog.ts';
import { EL_CATEGORIES, searchEl } from '../src/model/el-functions.ts';

const d = (name: string, extra: Partial<PropDesc> = {}): PropDesc => ({ name, displayName: name, required: false, sensitive: false, ...extra });

test('property: gruppi', () => {
  const descs = [
    d('URL', { required: true }),
    d('Method', { required: true, defaultValue: 'GET' }),
    d('SSL', { typeProvidedByValue: { type: 'x', group: 'g', artifact: 'a', version: '1' } }),
    d('Timeout'),
  ];
  const n = newProcessorNode({ type: 't' }, [], 'n');
  n.properties = { URL: 'http://x', 'X-Header': 'v' };
  const v = propView(descs, n);
  assert.deepEqual(v.required.map((x) => x.name), ['URL']);
  assert.deepEqual(v.optional.map((x) => x.name), ['Method', 'Timeout']);
  assert.deepEqual(v.services.map((x) => x.name), ['SSL']);
  assert.deepEqual(v.dynamic, [['X-Header', 'v']]);
});

test('property: Custom Text di GenerateFlowFile sta tra le principali', () => {
  const descs = [d('File Size', { required: true, defaultValue: '0B' }), d('generate-ff-custom-text', { displayName: 'Custom Text' }), d('Batch Size', { required: true, defaultValue: '1' })];
  const gen = newProcessorNode({ type: 'org.apache.nifi.processors.standard.GenerateFlowFile' }, [], 'g');
  assert.deepEqual(propView(descs, gen).required.map((x) => x.name), ['generate-ff-custom-text']);
  // Per gli altri processor resta facoltativa.
  const other = newProcessorNode({ type: 'org.apache.nifi.processors.standard.Other' }, [], 'o');
  assert.deepEqual(propView(descs, other).required.map((x) => x.name), []);
});

test('property: aggiornamento da NiFi senza perdere le modifiche', () => {
  const descs = [d('A', { defaultValue: '1' }), d('B'), d('C')];
  const n = newProcessorNode({ type: 't' }, [], 'n');
  n.properties = { A: '5', B: 'mio' };
  n.touched = ['B'];
  n.scheduling = { strategy: 'TIMER_DRIVEN', period: '0 sec', concurrentTasks: 1 };
  const changed = mergeFresh(n, { properties: { A: '1', B: 'loro', C: 'nuovo' }, scheduling: { strategy: 'TIMER_DRIVEN', period: '1 min', concurrentTasks: 1 } }, descs);
  assert.equal(changed, true);
  assert.deepEqual(n.properties, { B: 'mio', C: 'nuovo' }); // A tornato al default, B resta mio
  assert.equal(n.scheduling.period, '1 min');
  assert.equal(mergeFresh(n, { properties: { A: '1', B: 'loro', C: 'nuovo' }, scheduling: n.scheduling }, descs), false);
});

test('JsonPath: percorsi e valutazione', () => {
  const sample = { id: 7, 'nome completo': 'Ada', items: [{ sku: 'a', qty: 2 }, { sku: 'b', qty: 1 }], meta: { tags: ['x'] } };
  const paths = jsonPaths(sample).map((p) => p.path);
  assert.ok(paths.includes('$.id'));
  assert.ok(paths.includes("$['nome completo']"));
  assert.ok(paths.includes('$.items[0].sku'));
  assert.ok(paths.includes('$.meta.tags'));
  assert.deepEqual(evalJsonPath(sample, '$.items[1].sku'), ['b']);
  assert.deepEqual(evalJsonPath(sample, '$.items[*].qty'), [2, 1]);
  assert.deepEqual(evalJsonPath(sample, "$['nome completo']"), ['Ada']);
  assert.deepEqual(evalJsonPath(sample, '$..sku'), ['a', 'b']);
  assert.deepEqual(evalJsonPath(sample, '$.nope'), []);
  assert.equal(evalJsonPath(sample, '$.items[?(@.qty > 1)]'), undefined);
});

test('UpdateAttribute: valori <-> EL', () => {
  const cases: [ValueSpec, string][] = [
    [{ mode: 'text', text: 'ciao' }, 'ciao'],
    [{ mode: 'copy', attribute: 'filename' }, '${filename}'],
    [{ mode: 'copy', attribute: 'http status' }, "${'http status'}"],
    [{ mode: 'now', format: 'yyyy-MM-dd' }, "${now():format('yyyy-MM-dd')}"],
    [{ mode: 'uuid' }, '${UUID()}'],
    [{ mode: 'expr', expr: '${filename:toUpper()}' }, '${filename:toUpper()}'],
  ];
  for (const [spec, el] of cases) {
    assert.equal(valueToEL(spec), el);
    assert.deepEqual(valueFromEL(el), spec);
  }
});

test('Jolt: nomi delle property in 1.x e 2.x', () => {
  const dsl = { allowableValues: [{ value: 'jolt-transform-chain' }] };
  assert.deepEqual(joltKeys([d('jolt-transform', dsl), d('jolt-spec')]), { spec: 'jolt-spec', dsl: 'jolt-transform' });
  assert.deepEqual(joltKeys([d('Jolt Transform', dsl), d('Jolt Specification')]), { spec: 'Jolt Specification', dsl: 'Jolt Transform' });
});

test('property: dipendenze (si mostrano solo quelle che contano)', () => {
  const descs = [
    d('Strategia', { defaultValue: 'infer', allowableValues: [{ value: 'infer' }, { value: 'text' }] }),
    d('Schema Text', { dependencies: [{ name: 'Strategia', values: ['text'] }] }),
    d('Host'),
    d('Porta', { dependencies: [{ name: 'Host' }] }),
    d('Dopo porta', { dependencies: [{ name: 'Porta' }] }),
  ];
  const n = newProcessorNode({ type: 't' }, [], 'n');
  const names = () => propView(descs, n).optional.map((x) => x.name);
  assert.deepEqual(names(), ['Strategia', 'Host']);
  n.properties = { Strategia: 'text', Host: 'h' };
  assert.deepEqual(names(), ['Strategia', 'Schema Text', 'Host', 'Porta']);
  assert.equal(isActive(descs[4], { Porta: '1' }, descs), false, 'la catena si interrompe se manca Host');
});

test('JsonPath: liste e oggetti hanno bisogno di Return Type json', () => {
  const s = { id: 1042, user: { firstName: 'Elena' }, roles: ['admin', 'editor'] };
  assert.equal(jsonPathNeedsJson(s, "$['roles']"), true);
  assert.equal(jsonPathNeedsJson(s, '$.roles'), true);
  assert.equal(jsonPathNeedsJson(s, '$.user'), true);
  assert.equal(jsonPathNeedsJson(s, '$.roles[*]'), true);
  assert.equal(jsonPathNeedsJson(s, '$.roles[0]'), false);
  assert.equal(jsonPathNeedsJson(s, '$.user.firstName'), false);
  assert.equal(jsonPathNeedsJson(s, '$.id'), false);
});

test('funzioni EL: catalogo e ricerca nelle due lingue', () => {
  const names = EL_CATEGORIES.flatMap((c) => c.fns.map((f) => f.name));
  assert.equal(new Set(names).size, names.length, 'nessun doppione');
  for (const c of EL_CATEGORIES) for (const f of c.fns) assert.ok(f.it && f.en && f.insert, f.name);
  const hit = (q: string, lang: 'it' | 'en') => searchEl(q, lang).flatMap((c) => c.fns.map((f) => f.name));
  assert.ok(hit('maiuscol', 'it').includes('toUpper'));
  assert.ok(hit('upper case', 'en').includes('toUpper'));
  assert.ok(hit('format', 'it').includes('format'));
  assert.deepEqual(hit('zzzz', 'it'), []);
  assert.equal(searchEl('', 'it').length, EL_CATEGORIES.length);
});
