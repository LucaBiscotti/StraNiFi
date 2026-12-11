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
  decoderProps,
  fromBase64,
  MAX_SAVED_SAMPLE,
  passed,
  persistableTests,
  propOverrides,
  recentProcs,
  sampleFromBytes,
  suiteOf,
  type HwGraph,
  type RunResult,
} from '../src/model/highway.ts';
import { isParamCtxDenied, planRun } from '../src/model/highway-run.ts';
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

// Gruppo aperto "g" con una porta d'ingresso IN e un sottogruppo SUB:
// IN → A → SUB(in) ; dentro SUB: in → B → C → out ; SUB(out) → D
function nested(): Snapshot {
  const sub: Snapshot = {
    groupId: 'SUB',
    name: 'Sotto',
    components: [
      { id: 'in', kind: 'input-port', name: 'in', position: { x: 0, y: 0 } },
      proc('B', 'UpdateAttribute', ['success']),
      proc('C', 'LogAttribute', ['success']),
      { id: 'out', kind: 'output-port', name: 'out', position: { x: 0, y: 900 } },
    ],
    connections: [
      { ...conn('s1', 'in', 'B', []), source: { id: 'in', groupId: 'SUB', type: 'INPUT_PORT' }, destination: { id: 'B', groupId: 'SUB', type: 'PROCESSOR' } },
      { ...conn('s2', 'B', 'C', ['success']), source: { id: 'B', groupId: 'SUB', type: 'PROCESSOR' }, destination: { id: 'C', groupId: 'SUB', type: 'PROCESSOR' } },
      { ...conn('s3', 'C', 'out', ['success']), source: { id: 'C', groupId: 'SUB', type: 'PROCESSOR' }, destination: { id: 'out', groupId: 'SUB', type: 'OUTPUT_PORT', name: 'out' } },
    ],
    children: {},
  };
  return {
    groupId: 'g',
    name: 'aperto',
    components: [
      { id: 'IN', kind: 'input-port', name: 'IN', position: { x: 0, y: 0 } },
      proc('A', 'UpdateAttribute', ['success']),
      { id: 'SUB', kind: 'group', name: 'Sotto', position: { x: 0, y: 400 } },
      proc('D', 'LogAttribute', ['success'], ['success']),
    ],
    connections: [
      { ...conn('g1', 'IN', 'A', []), source: { id: 'IN', groupId: 'g', type: 'INPUT_PORT' } },
      { ...conn('g2', 'A', 'in', ['success'], 'INPUT_PORT', 'SUB') },
      { ...conn('g3', 'out', 'D', []), source: { id: 'out', groupId: 'SUB', type: 'OUTPUT_PORT', name: 'out' } },
    ],
    children: { SUB: sub },
  };
}

test('sottogruppi: chiusi sono un nodo solo, aperti le porte diventano un passaggio', () => {
  const closed = graphOf(nested(), catalog);
  assert.deepEqual(closed.nodes.map((n) => n.id).sort(), ['A', 'D', 'IN', 'SUB']);
  assert.deepEqual(closed.nodes.find((n) => n.id === 'SUB')!.inPorts, ['in']);
  const a2sub = closed.edges.find((e) => e.id === 'g2')!;
  assert.equal(a2sub.to, 'SUB');
  assert.equal(a2sub.toPort, 'in');

  const open = graphOf(nested(), catalog, ['SUB']);
  assert.deepEqual(open.nodes.map((n) => n.id).sort(), ['A', 'B', 'C', 'D', 'IN']);
  const b = open.nodes.find((n) => n.id === 'B')!;
  assert.equal(b.groupId, 'SUB');
  assert.deepEqual(b.path, ['Sotto']);
  assert.ok(b.view, 'posizione nel disegno spostata dentro il gruppo');
  const ab = open.edges.find((e) => e.from === 'A')!;
  assert.equal(ab.to, 'B');
  assert.equal(ab.virtual, true);
  assert.deepEqual(ab.rels, ['success']);
  const cd = open.edges.find((e) => e.from === 'C')!;
  assert.equal(cd.to, 'D');
  assert.equal(cd.virtual, true);
  assert.equal(open.edges.find((e) => e.from === 'B')!.virtual, undefined, 'connessione interna: si copia');

  // tratto da A a C attraversando il gruppo aperto, D escluso: l'uscita è C|success
  const path = pathOf(open, { start: 'A', ends: [], excluded: ['D'] });
  assert.deepEqual([...path], ['A', 'B', 'C']);
  assert.deepEqual(exitsOf(open, path).map((x) => x.key), ['C|success']);
});

test('inizio da un sottogruppo (porta scelta) o da una porta d\'ingresso del gruppo aperto', () => {
  const g = graphOf(nested(), catalog);
  const t = defaultTest();
  t.samples = [{ content: 'x', attributes: [], copies: 1 }];
  t.sel = { start: 'SUB', ends: [], excluded: [] };
  const p1 = planRun(g, t);
  assert.ok(!('error' in p1), JSON.stringify(p1));
  if (!('error' in p1)) assert.deepEqual(p1.entries, [{ nodeId: 'SUB', port: 'in' }]);

  t.sel = { start: 'IN', ends: [], excluded: [] };
  const p2 = planRun(g, t);
  assert.ok(!('error' in p2));
  if (!('error' in p2)) {
    assert.deepEqual(p2.entries, [{ nodeId: 'A', port: undefined }]);
    assert.ok(!p2.nodes.some((n) => n.id === 'IN'), 'la porta non si copia');
    assert.deepEqual(p2.nodes.map((n) => n.id), ['A', 'SUB', 'D']);
  }

  // dentro il gruppo aperto: copia su due livelli, connessioni attraverso le porte da ricreare
  const open = graphOf(nested(), catalog, ['SUB']);
  t.sel = { start: 'A', ends: ['C'], excluded: [] };
  const p3 = planRun(open, t);
  assert.ok(!('error' in p3));
  if (!('error' in p3)) {
    assert.deepEqual([...new Set(p3.nodes.map((n) => n.groupId))], ['g', 'SUB']);
    assert.deepEqual(p3.edges.filter((e) => e.virtual).map((e) => `${e.from}>${e.to}`), ['A>B']);
  }
});

test('campioni binari, salvataggio dei test, property cambiate per il test', () => {
  const bin = sampleFromBytes(new Uint8Array([0, 1, 2, 255]), 'dati.bin');
  assert.equal(bin.encoding, 'base64');
  assert.deepEqual([...fromBase64(bin.content)], [0, 1, 2, 255]);
  assert.deepEqual(bin.attributes, [{ name: 'filename', value: 'dati.bin' }]);
  const txt = sampleFromBytes(new TextEncoder().encode('ciao ${x}'), 'a.txt');
  assert.equal(txt.encoding, undefined);
  assert.equal(txt.content, 'ciao ${x}');
  // il base64 va nel generatore così com'è, il testo con l'EL neutralizzata
  const descs: PropDesc[] = [{ name: 'generate-ff-custom-text', displayName: 'Custom Text', required: false, sensitive: false }];
  assert.equal(generatorProps(bin, 0, descs)['generate-ff-custom-text'], bin.content);
  assert.equal(generatorProps(txt, 0, descs)['generate-ff-custom-text'], 'ciao $${x}');
  assert.equal(generatorProps(bin, 0, descs).filename, 'dati.bin');

  const big = defaultTest();
  big.samples = [{ content: 'x'.repeat(MAX_SAVED_SAMPLE + 1), attributes: [], copies: 1 }, { content: 'piccolo', attributes: [], copies: 1 }];
  const saved = persistableTests({ k: big });
  assert.equal(saved.k.samples[0].content, '');
  assert.equal(saved.k.samples[0].dropped, true);
  assert.equal(saved.k.samples[1].content, 'piccolo');
  assert.equal(big.samples[0].content.length, MAX_SAVED_SAMPLE + 1, 'l\'originale non cambia');

  assert.deepEqual(propOverrides({ a: '1', b: '2', s: '********', n: null }, { a: '1', b: '3', s: '********', c: 'nuova' }), { b: '3', c: 'nuova' });
  assert.deepEqual(propOverrides({ a: '1' }, {}), { a: null });

  const enc: PropDesc[] = [
    { name: 'Mode', displayName: 'Mode', required: true, sensitive: false, allowableValues: [{ value: 'Encode' }, { value: 'Decode' }] },
    { name: 'Encoding', displayName: 'Encoding', required: true, sensitive: false, allowableValues: [{ value: 'base64' }, { value: 'hex' }] },
  ];
  assert.deepEqual(decoderProps(enc), { Mode: 'Decode', Encoding: 'base64' });
});

test('suite e processor recenti', () => {
  const g = flow();
  const t = (lastRun?: number) => ({ ...defaultTest(), lastRun });
  const tests = { 's:UA': t(100), 's:LOG': t(300), 's:PUT': t(), 'f:g': { ...t(), sel: { start: 'UA', ends: [], excluded: [] } }, 's:altro': t(999) };
  assert.deepEqual(suiteOf(g, tests).map((e) => e.key), ['f:g', 's:LOG', 's:PUT', 's:UA']);
  assert.deepEqual(recentProcs(g, tests, 5).map((n) => n.id), ['LOG', 'UA']);
  assert.deepEqual(recentProcs(g, tests, 1).map((n) => n.id), ['LOG']);
  assert.deepEqual(recentProcs(g, tests, 0), []);

  const res = (count: number, error?: string): RunResult => ({
    exits: [{ key: 'UA|success', label: 'UA', to: [], terminated: false, count, flowfiles: [] }],
    stuck: [],
    bulletins: [],
    notes: [],
    stop: 'done',
    durationMs: 1,
    samples: [],
    error,
  });
  const exp = { ...defaultTest(), expect: { attrs: [], counts: { 'UA|success': { min: 2 } }, content: [], showContent: true } };
  assert.equal(passed(exp, res(2)), true);
  assert.equal(passed(exp, res(1)), false);
  assert.equal(passed(exp, res(2, 'boom')), false);
});

test('Highway: riconosce il 403 di un parameter context che l\'utente non può vedere', () => {
  const denied = nifiError(
    403,
    'Node nifi-1:8443 is unable to fulfill this request due to: Unable to view Parameter Context with ID 9ac17fe6. Contact the system administrator.',
    'POST',
    '/process-groups/x/process-groups',
  );
  assert.equal(isParamCtxDenied(denied), true, 'il 403 sul parameter context va riconosciuto');
  assert.equal(isParamCtxDenied(nifiError(403, 'Unable to modify Processor', 'PUT', '/processors/x')), false, 'un altro 403 no');
  assert.equal(isParamCtxDenied(nifiError(409, 'Parameter Context is in use', 'PUT', '/x')), false, 'un 409 no');
  assert.equal(isParamCtxDenied(new Error('Parameter Context')), false, 'un errore senza status no');
});

// Come NiFiError di nifi/api.ts (che Node non importa: usa le parameter property di TypeScript).
function nifiError(status: number, body: string, method: string, path: string) {
  return Object.assign(new Error(`${method} ${path} -> ${status}: ${body.slice(0, 300)}`), { status, body, method, path });
}
