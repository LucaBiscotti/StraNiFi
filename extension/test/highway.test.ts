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
  durationText,
  fromBase64,
  MAX_SAVED_SAMPLE,
  passed,
  persistableTests,
  propOverrides,
  recentProcs,
  sampleFromBytes,
  suiteOf,
  paramRefs,
  paramsOf,
  timingOf,
  type HwGraph,
  type RunResult,
} from '../src/model/highway.ts';
import { isParamCtxDenied, planRun } from '../src/model/highway-run.ts';
import { arrivalsStep, parseStatus } from '../src/model/highway-original.ts';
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

test('TEMPO: partenza e traguardo obbligatori; il traguardo deve essere raggiungibile; niente minimo né massimo', () => {
  const g = flow();
  const base = { ...defaultTest(), minOut: 3, maxOut: 5 };
  const noEnd = planRun(g, { ...base, sel: { start: 'UA', ends: [], excluded: [] } }, undefined, true);
  assert.ok('error' in noEnd && /traguardo/.test(noEnd.error), 'serve il traguardo');
  const cut = planRun(g, { ...base, sel: { start: 'UA', ends: ['PUT'], excluded: ['ROUTE'] } }, undefined, true);
  assert.ok('error' in cut && /non si raggiunge/.test(cut.error), 'traguardo oltre un componente escluso');
  const p = planRun(g, { ...base, keepSchedule: true, sel: { start: 'UA', ends: ['PUT'], excluded: [] } }, undefined, true);
  assert.ok(!('error' in p));
  assert.deepEqual(p.finish, ['PUT']);
  assert.equal(p.keepSchedule, true);
  assert.equal(p.maxOut, undefined, 'il cronometro aspetta tutti: il massimo di FLOW non vale');
  assert.equal(p.minOut, undefined);
  // PUT ha success e failure terminate: nel test sono catturate e fanno parte del traguardo
  assert.deepEqual(p.exits.filter((x) => p.finish!.includes(x.nodeId)).map((x) => x.key), ['PUT|success', 'PUT|failure']);
  const flowPlan = planRun(g, { ...base, sel: { start: 'UA', ends: ['PUT'], excluded: [] } });
  assert.ok(!('error' in flowPlan) && flowPlan.finish === undefined && flowPlan.maxOut === 5, 'FLOW resta com\'era');
});

test('TEMPO: tempo esatto dai tempi di coda di NiFi, anche con uno split (i figli ereditano la nascita)', () => {
  // elenco fatto all'istante 10000: partiti a 10000-5000 = 5000, arrivati a 7000, 7500 e 8200
  const at = 10000;
  const t = timingOf({
    startedAt: 4800,
    lastSeenAt: 8400,
    pollMs: 200,
    finish: [
      { label: 'PUT · success', count: 2, listed: [{ at, queuedMs: 3000, lineageMs: 5000 }, { at, queuedMs: 1800, lineageMs: 5000 }] },
      { label: 'PUT · failure', count: 1, listed: [{ at: at + 300, queuedMs: 2800, lineageMs: 5300 }] },
    ],
    others: [{ label: 'Split · original', count: 1, terminated: true }],
    stuck: 0,
    stop: 'done',
  });
  assert.equal(t.how, 'nifi');
  assert.equal(t.totalMs, 3200, "dall'inizio (5000) all'ultimo arrivo (8200)");
  assert.equal(t.firstMs, 2000);
  assert.equal(t.complete, true, "l'original terminato nel flusso vero non conta come perso");
  assert.deepEqual(t.arrived, [{ label: 'PUT · success', count: 2 }, { label: 'PUT · failure', count: 1 }]);
});

test('TEMPO: oltre 100 flowfile vale l\'ultimo arrivo visto; chi esce altrove o resta dentro rende il tempo parziale', () => {
  const listed = Array.from({ length: 100 }, (_, i) => ({ at: 20000, queuedMs: 15000 - i * 10, lineageMs: 16000 }));
  const t = timingOf({
    startedAt: 3900,
    lastSeenAt: 9100,
    pollMs: 250,
    finish: [{ label: 'Log · success', count: 250, listed }],
    others: [{ label: 'Route · unmatched', count: 2, terminated: false }],
    stuck: 1,
    stop: 'idle',
  });
  assert.equal(t.how, 'poll');
  assert.equal(t.totalMs, 9100 - 4000, 'partenza dai tempi di NiFi, arrivo dal controllo');
  assert.equal(t.precisionMs, 250);
  assert.equal(t.complete, false);
  const none = timingOf({ startedAt: 0, pollMs: 200, finish: [{ label: 'x', count: 0, listed: [] }], others: [], stuck: 3, stop: 'timeout' });
  assert.equal(none.totalMs, undefined, 'niente arrivato: niente tempo');
  assert.equal(none.complete, false);
});

test('TEMPO: durate leggibili', () => {
  assert.equal(durationText(850), '850 ms');
  assert.equal(durationText(3210), '3,21 s');
  assert.equal(durationText(12440), '12,4 s');
  assert.equal(durationText(185000), '3 min 05 s');
});

test('parametri #{…}: nomi semplici e tra apici, ## è testo; sensibile se citato da una property sensibile', () => {
  assert.deepEqual(paramRefs("jdbc:#{db.host}:#{'porta db'}/x ##{non} #{db.host}"), ['db.host', 'porta db']);
  assert.deepEqual(paramRefs(null), []);
  const g = flow();
  const nodes = g.nodes.map((n) =>
    n.id === 'UA' ? { ...n, properties: { a: '#{utente}', pwd: '#{segreto}' }, sensitive: ['pwd'] } : n.id === 'PUT' ? { ...n, properties: { dir: '/data/#{utente}' } } : n,
  );
  assert.deepEqual(paramsOf(nodes), [
    { name: 'segreto', sensitive: true },
    { name: 'utente', sensitive: false },
  ]);
});

test('parametri per il test: i valori sensibili non vengono salvati nel browser', () => {
  const t = { ...defaultTest(), params: [{ name: 'utente', value: 'mario' }, { name: 'segreto', value: 'x', sensitive: true }] };
  const saved = persistableTests({ a: t }).a;
  assert.deepEqual(saved.params, [{ name: 'utente', value: 'mario' }, { name: 'segreto', value: '', sensitive: true }]);
  assert.equal(t.params[1].value, 'x', 'in memoria il valore resta');
});

test('TEMPO sui processor originali: partenza e traguardo processor, niente disabilitati, sorgente non già in esecuzione', () => {
  const g = flow();
  const sel = { start: 'UA', ends: ['PUT'], excluded: [] };
  const p = planRun(g, { ...defaultTest(), original: true, sel }, undefined, true);
  assert.ok(!('error' in p) && p.original === true && p.finish![0] === 'PUT');
  const toFunnel = planRun(g, { ...defaultTest(), original: true, sel: { start: 'UA', ends: ['F'], excluded: [] } }, undefined, true);
  assert.ok('error' in toFunnel, 'un funnel senza uscite non può essere il traguardo');
  g.nodes.find((n) => n.id === 'ROUTE')!.state = 'DISABLED';
  const off = planRun(g, { ...defaultTest(), original: true, sel }, undefined, true);
  assert.ok('error' in off && /disabilitati: ROUTE/.test(off.error));
  const g2 = flow();
  g2.nodes.find((n) => n.id === 'GEN')!.state = 'RUNNING';
  const src = planRun(g2, { ...defaultTest(), samples: [], original: true, sel: { start: 'GEN', ends: ['PUT'], excluded: [] } }, undefined, true);
  assert.ok('error' in src && /già in esecuzione/.test(src.error));
  const copy = planRun(g, { ...defaultTest(), sel }, undefined, true);
  assert.ok('error' in copy || copy.original === undefined, 'senza la spunta resta la copia');
});

test('TEMPO sui processor originali: arrivi dai contatori dei 5 minuti, senza perdere quelli già visti', () => {
  let a = { total: 0, base: 40 };
  a = arrivalsStep(a.total, a.base, 43); // 3 arrivi
  assert.deepEqual(a, { total: 3, base: 43 });
  a = arrivalsStep(a.total, a.base, 30); // traffico vecchio uscito dalla finestra
  assert.deepEqual(a, { total: 3, base: 30 });
  a = arrivalsStep(a.total, a.base, 32);
  assert.equal(a.total, 5);
  const st = parseStatus({
    connectionStatusSnapshots: [{ connectionStatusSnapshot: { id: 'c1', flowFilesQueued: 4 } }],
    processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'PUT', activeThreadCount: 1, flowFilesIn: 9 } }],
    processGroupStatusSnapshots: [{ processGroupStatusSnapshot: { processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'X', flowFilesIn: 2 } }] } }],
  });
  assert.equal(st.queued.get('c1'), 4);
  assert.deepEqual(st.procs.get('PUT'), { threads: 1, in: 9 });
  assert.equal(st.procs.get('X')?.in, 2, 'anche dentro i sottogruppi');
});

test('TEMPO dal vivo: processor che mancano al traguardo e dove sono i flowfile', async () => {
  const { liveView, stepsToFinish, liveCounts, parseStatus } = await import('../src/model/highway.ts');
  const n = (id: string, kind: any = 'processor') => ({ id, name: id.toUpperCase(), kind }) as any;
  // a → b → funnel → c (traguardo); b → d (fuori strada, non arriva al traguardo)
  const nodes = [n('a'), n('b'), n('f', 'funnel'), n('c'), n('d')];
  const edges = [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'f' },
    { from: 'f', to: 'c' },
    { from: 'b', to: 'd' },
  ];
  const steps = stepsToFinish(nodes, edges, ['c']);
  assert.deepEqual(Object.fromEntries(steps), { c: 1, f: 1, b: 2, a: 3 }, 'il funnel non conta, d non arriva');
  const v = liveView(nodes, edges, 'a', ['c'], new Map([['b', 4], ['c', 1]]), new Map([['a', 1]]), 2);
  assert.equal(v.total, 3);
  assert.equal(v.inside, 5);
  assert.equal(v.behind, 3, 'a sta lavorando: ne mancano 3');
  assert.equal(v.ahead, 1, 'uno è in coda davanti al traguardo');
  assert.equal(v.nodes.find((x) => x.id === 'd')!.left, undefined);
  // dallo stato di NiFi: code per destinazione, thread per processor; le copie riportate agli originali
  const st = parseStatus({
    connectionStatusSnapshots: [{ connectionStatusSnapshot: { id: 'k1', destinationId: 'copia-b', flowFilesQueued: 3 } }],
    processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'copia-a', activeThreadCount: 2, flowFilesIn: 0 } }],
  });
  const back = new Map([['copia-a', 'a'], ['copia-b', 'b']]);
  const c = liveCounts(st, (id) => back.get(id));
  assert.deepEqual([...c.queuedTo], [['b', 3]]);
  assert.deepEqual([...c.active], [['a', 2]]);
});

test('TEMPO sui processor originali: componenti fermi dentro un sottogruppo chiuso', async () => {
  const { stoppedInside, insideIds } = await import('../src/model/highway-original.ts');
  const agg = {
    processorStatusSnapshots: [
      { processorStatusSnapshot: { id: 'p1', name: 'Fermo', runStatus: 'Stopped' } },
      { processorStatusSnapshot: { id: 'p2', name: 'Avviato', runStatus: 'Running' } },
    ],
    inputPortStatusSnapshots: [{ portStatusSnapshot: { id: 'in1', name: 'in', runStatus: 'Stopped' } }],
    connectionStatusSnapshots: [{ connectionStatusSnapshot: { id: 'k1' } }],
    processGroupStatusSnapshots: [
      { processGroupStatusSnapshot: { processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'p3', name: 'Giù', runStatus: 'Disabled' } }] } },
    ],
  };
  assert.deepEqual(
    stoppedInside(agg).map((x) => [x.kind, x.id]),
    [
      ['processor', 'p1'],
      ['input-port', 'in1'],
    ],
    'solo i fermi (i disabilitati restano come sono)',
  );
  assert.deepEqual(insideIds(agg), { conns: ['k1'], procs: ['p1', 'p2', 'p3'] });
});

test('TEMPO: tempo massimo facoltativo, di norma nessun limite', () => {
  const g = flow();
  const base = { ...defaultTest(30), sel: { start: 'UA', ends: ['PUT'], excluded: [] } };
  const free = planRun(g, base, undefined, true);
  assert.ok(!('error' in free));
  assert.equal(free.timeoutMs, Infinity, 'senza tempo massimo non scade');
  const capped = planRun(g, { ...base, timeLimitSec: 120 }, undefined, true);
  assert.ok(!('error' in capped));
  assert.equal(capped.timeoutMs, 120000);
  const flowPlan = planRun(g, base);
  assert.ok(!('error' in flowPlan));
  assert.equal(flowPlan.timeoutMs, 30000, 'FLOW tiene il suo timeout');
});

test('TEMPO sui processor originali: le porte di un sottogruppo aperto contano (code da svuotare, porte da avviare)', async () => {
  const { virtualPath, portsOf } = await import('../src/model/highway-original.ts');
  // A → [porta in] → B dentro il sottogruppo aperto: nel grafo un solo collegamento virtuale "k1>k2"
  const edges = [
    { id: 'k0', to: 'A' },
    { id: 'k1>k2', to: 'B', virtual: true },
  ];
  const dest = new Map([
    ['k0', 'A'],
    ['k1', 'porta-in'],
    ['k2', 'B'],
  ]);
  const vp = virtualPath(edges, dest);
  assert.deepEqual(vp.conns, ['k1', 'k2'], 'la coda davanti alla porta fa parte del percorso');
  assert.deepEqual([...vp.ports], [['porta-in', 'B']], 'la porta va avviata; chi è in coda lì sta andando verso B');
  const ports = portsOf({
    inputPortStatusSnapshots: [{ portStatusSnapshot: { id: 'porta-in', name: 'in', runStatus: 'Stopped' } }],
    processGroupStatusSnapshots: [{ processGroupStatusSnapshot: { outputPortStatusSnapshots: [{ portStatusSnapshot: { id: 'out', name: 'out', runStatus: 'Running' } }] } }],
  });
  assert.deepEqual(ports.get('porta-in'), { kind: 'input-port', name: 'in', runStatus: 'Stopped' });
  assert.equal(ports.get('out')?.kind, 'output-port');
});
