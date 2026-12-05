import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attrDiff,
  decodeContent,
  defaultTest,
  escapeEL,
  evaluate,
  exitsOf,
  generatorProps,
  graphOf,
  pathOf,
  prettyContent,
  riskOf,
  SAMPLE_ATTR,
  type HwGraph,
} from '../src/model/highway.ts';
import { planRun } from '../src/model/highway-run.ts';
import type { CatalogLike, PropDesc } from '../src/nifi/catalog.ts';
import { DEFAULT_QUEUE, type SnapComponent, type SnapConnection, type Snapshot } from '../src/nifi/snapshot.ts';

const P = 'org.apache.nifi.processors.standard.';
const catalog: CatalogLike = {
  processor(ref) {
    const short = ref.type.replace(P, '');
    return {
      type: ref.type,
      relationships: [],
      supportsDynamicRelationships: false,
      inputRequirement: short === 'GenerateFlowFile' ? 'INPUT_FORBIDDEN' : 'INPUT_REQUIRED',
      propertyDescriptors: [{ name: 'Known', displayName: 'Known', required: false, sensitive: false }],
    };
  },
};

let y = 0;
const proc = (id: string, short: string, rels: string[], auto: string[] = [], props: Record<string, string> = {}): SnapComponent => ({
  id,
  kind: 'processor',
  name: id,
  type: P + short,
  properties: props,
  relationships: rels.map((name) => ({ name, autoTerminate: auto.includes(name) })),
  scheduling: { strategy: 'TIMER_DRIVEN', period: '0 sec', concurrentTasks: 1 },
  state: 'STOPPED',
  position: { x: 0, y: (y += 200) },
  validationErrors: [],
});
const conn = (id: string, from: string, to: string, rels: string[], toType = 'PROCESSOR', toGroup = 'g'): SnapConnection => ({
  id,
  source: { id: from, groupId: 'g', type: 'PROCESSOR' },
  destination: { id: to, groupId: toGroup, type: toType, name: to },
  rels,
  bends: [],
  queued: 0,
  settings: DEFAULT_QUEUE,
});

// GEN → UA → ROUTE ─grande→ PUT
//                  └unmatched→ LOG (success terminata) ; ROUTE ─x→ F (funnel senza uscite)
function flow(): HwGraph {
  const snap: Snapshot = {
    groupId: 'g',
    name: 'demo',
    components: [
      proc('GEN', 'GenerateFlowFile', ['success']),
      proc('UA', 'UpdateAttribute', ['success'], [], { Known: '1', stato: 'ok', cliente: '${x}' }),
      proc('ROUTE', 'RouteOnAttribute', ['unmatched', 'grande', 'x']),
      proc('PUT', 'PutFile', ['success', 'failure'], ['success', 'failure']),
      proc('LOG', 'LogAttribute', ['success'], ['success']),
      { id: 'F', kind: 'funnel', name: 'Funnel', position: { x: 0, y: 2000 } },
    ],
    connections: [
      conn('c1', 'GEN', 'UA', ['success']),
      conn('c2', 'UA', 'ROUTE', ['success']),
      conn('c3', 'ROUTE', 'PUT', ['grande']),
      conn('c4', 'ROUTE', 'LOG', ['unmatched']),
      conn('c5', 'ROUTE', 'F', ['x'], 'FUNNEL'),
      conn('c6', 'UA', 'esterna', ['success'], 'REMOTE_INPUT_PORT', 'rpg'),
    ],
    children: {},
  };
  return graphOf(snap, catalog);
}

test('grafo: sorgenti, property dinamiche, destinazioni fuori dal gruppo', () => {
  const g = flow();
  assert.equal(g.nodes.find((n) => n.id === 'GEN')!.source, true);
  assert.deepEqual(g.nodes.find((n) => n.id === 'UA')!.dynamicProps, ['stato', 'cliente']);
  const ext = g.edges.find((e) => e.id === 'c6')!;
  assert.equal(ext.to, '');
  assert.equal(ext.toName, 'esterna');
});

test('percorso: esclusi, fine, funnel di parcheggio', () => {
  const g = flow();
  assert.deepEqual([...pathOf(g, { start: 'UA', ends: [], excluded: ['PUT'] })], ['UA', 'ROUTE', 'LOG']);
  assert.deepEqual([...pathOf(g, { start: 'UA', ends: ['ROUTE'], excluded: [] })], ['UA', 'ROUTE']);
  assert.deepEqual([...pathOf(g, { start: undefined, ends: [], excluded: [] })], []);
});

test('uscite: relationship verso fuori, terminate, una sola cattura per relationship', () => {
  const g = flow();
  const ex = exitsOf(g, pathOf(g, { start: 'UA', ends: [], excluded: ['PUT'] }));
  assert.deepEqual(
    ex.map((e) => [e.key, e.terminated, e.to.join(',')]),
    [
      ['UA|success', false, 'esterna'],
      ['ROUTE|grande', false, 'PUT'],
      ['ROUTE|x', false, 'Funnel'],
      ['LOG|success', true, ''],
    ],
  );
  // SINGLE: il processor da solo, tutte le relationship sono uscite
  const single = exitsOf(g, new Set(['ROUTE']));
  assert.deepEqual(single.map((e) => e.key), ['ROUTE|unmatched', 'ROUTE|grande', 'ROUTE|x']);
});

test('piano: inizio sorgente senza esempi, errori chiari', () => {
  const g = flow();
  const t = defaultTest();
  const src = planRun(g, t, 'GEN');
  assert.ok(!('error' in src));
  assert.equal(src.samples.length, 0, 'una sorgente non riceve esempi');
  t.samples = [];
  const noSample = planRun(g, t, 'UA');
  assert.ok('error' in noSample);
  assert.ok('error' in planRun(g, defaultTest()), 'FLOW senza inizio');
  const p = planRun(g, { ...defaultTest(), sel: { start: 'UA', ends: [], excluded: [] } });
  assert.ok(!('error' in p));
  assert.ok(p.origin.y > 2000, 'gruppo di test sotto il flusso');
});

test('GenerateFlowFile: nomi delle property per etichetta, EL nel testo neutralizzata', () => {
  const descs: PropDesc[] = [
    { name: 'generate-ff-custom-text', displayName: 'Custom Text', required: false, sensitive: false },
    { name: 'Batch Size', displayName: 'Batch Size', required: true, sensitive: false },
  ];
  const props = generatorProps({ content: 'a ${b}', attributes: [{ name: 'k', value: '${now()}' }, { name: 'uuid', value: 'x' }], copies: 3 }, 1, descs);
  assert.equal(props['generate-ff-custom-text'], 'a $${b}');
  assert.equal(props['Batch Size'], '3');
  assert.equal(props.k, '${now()}', "negli attributi l'EL resta");
  assert.equal(props.uuid, undefined);
  assert.equal(props[SAMPLE_ATTR], '2');
  assert.equal(escapeEL('$x ${y} ${z}'), '$x $${y} $${z}');
});

test('attese: conteggi, attributi, contenuto JSON, nessun flowfile = non verificabile', () => {
  const t = defaultTest();
  t.expect.counts = { 'A|success': { min: 2 }, 'A|failure': { max: 0 } };
  t.expect.attrs = [
    { name: 'stato', op: 'equals', value: 'ok' },
    { name: 'err', op: 'absent' },
    { name: 'id', op: 'matches', value: '^\\d+$', exit: 'A|failure' },
    { name: 'id', op: 'show' },
  ];
  t.expect.content = [{ op: 'json', value: '{"b":2,"a":1}', exit: 'A|success' }];
  const ff = (attrs: Record<string, string>, content: string) => ({ uuid: 'u', size: content.length, attributes: attrs, content });
  const res = {
    exits: [
      { key: 'A|success', label: 'A · success', to: [], terminated: false, count: 2, flowfiles: [ff({ stato: 'ok', id: '1' }, '{"a":1,"b":2}'), ff({ stato: 'ok' }, '{ "a": 1, "b": 2 }')] },
      { key: 'A|failure', label: 'A · failure', to: [], terminated: false, count: 0, flowfiles: [] },
    ],
  };
  const out = evaluate(t.expect, res, { minOut: 3 });
  assert.deepEqual(
    out.map((o) => o.ok),
    [true, true, false, true, true, null, true],
  );
  assert.match(out[2].label, /almeno 3/);
});

test('differenze di attributi rispetto al campione', () => {
  const samples = [{ content: '', attributes: [{ name: 'a', value: '1' }, { name: 'b', value: '2' }], copies: 1 }];
  const d = attrDiff({ a: '1', b: '3', c: 'x', uuid: 'u', [SAMPLE_ATTR]: '1' }, samples);
  assert.deepEqual(
    d.map((x) => [x.name, x.change]),
    [
      ['a', 'same'],
      ['b', 'changed'],
      ['c', 'new'],
      ['uuid', 'same'],
    ],
  );
});

test('rischi, contenuto binario, JSON indentato', () => {
  assert.equal(riskOf(P + 'PutFile'), 'write');
  assert.equal(riskOf(P + 'InvokeHTTP'), 'write');
  assert.equal(riskOf(P + 'UpdateAttribute'), undefined);
  assert.equal(riskOf(P + 'UpdateRecord'), undefined);
  assert.equal(riskOf(P + 'ConsumeKafka_2_6'), 'consume');
  assert.equal(riskOf(P + 'ReplaceText'), undefined);
  assert.equal(decodeContent(new TextEncoder().encode('ciao è').buffer as ArrayBuffer).text, 'ciao è');
  assert.equal(decodeContent(new Uint8Array([1, 0, 2]).buffer).binary, true);
  assert.equal(prettyContent('{"a":1}'), '{\n  "a": 1\n}');
  assert.equal(prettyContent('non json'), 'non json');
});
