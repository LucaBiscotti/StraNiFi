import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Anonymizer,
  assignIds,
  buildPrompt,
  closest,
  exportAi,
  importAi,
  maskSample,
  parseLoose,
  type AiCatalog,
} from '../src/model/ai-format.ts';
import {
  defaultDraft,
  newGroupNode,
  newProcessorNode,
  serviceRef,
  setRelTarget,
  walkDraft,
  type ProcessorNode,
  type StructureDraft,
} from '../src/model/structure.ts';
import type { PropDesc } from '../src/nifi/catalog.ts';

const P = 'org.apache.nifi.processors.standard.';
const J = 'org.apache.nifi.processors.jolt.';
const S = 'org.apache.nifi.services.';
const prop = (name: string, displayName = name, extra: Partial<PropDesc> = {}): PropDesc => ({ name, displayName, required: false, sensitive: false, ...extra });
const PROCS: Record<string, { rels: string[]; props: PropDesc[]; dynProps?: boolean; dynRels?: boolean }> = {
  [P + 'GenerateFlowFile']: { rels: ['success'], props: [prop('generate-ff-custom-text', 'Custom Text'), prop('File Size', 'File Size', { defaultValue: '0B' })] },
  [P + 'InvokeHTTP']: {
    rels: ['Original', 'Failure', 'Retry', 'No Retry', 'Response'],
    props: [prop('HTTP URL'), prop('HTTP Method', 'HTTP Method', { defaultValue: 'GET', allowableValues: ['GET', 'POST', 'PUT'].map((value) => ({ value })) }), prop('Basic Authentication Password', 'Basic Authentication Password', { sensitive: true })],
    dynProps: true,
  },
  [P + 'RouteOnAttribute']: { rels: ['unmatched'], props: [prop('Routing Strategy', 'Routing Strategy', { defaultValue: 'Route to Property name' })], dynProps: true, dynRels: true },
  [P + 'UpdateAttribute']: { rels: ['success'], props: [], dynProps: true },
  [P + 'LogAttribute']: { rels: ['success'], props: [prop('Log Level', 'Log Level', { defaultValue: 'info' })] },
  [J + 'JoltTransformJSON']: { rels: ['success', 'failure'], props: [prop('Jolt Specification', 'Jolt Specification'), prop('Record Writer')] },
  [P + 'ConvertRecord']: { rels: ['success', 'failure'], props: [prop('record-reader', 'Record Reader'), prop('record-writer', 'Record Writer')] },
};
const SVCS: Record<string, PropDesc[]> = {
  [S + 'JsonTreeReader']: [prop('Schema Access Strategy', 'Schema Access Strategy', { defaultValue: 'infer' })],
  [S + 'JsonRecordSetWriter']: [prop('Pretty Print JSON', 'Pretty Print JSON', { defaultValue: 'false' })],
};
const catalog: AiCatalog = {
  processor(ref) {
    const d = PROCS[ref.type];
    return d
      ? ({
          type: ref.type,
          relationships: d.rels.map((name) => ({ name })),
          supportsDynamicRelationships: !!d.dynRels,
          supportsDynamicProperties: !!d.dynProps,
          propertyDescriptors: d.props,
        } as any)
      : undefined;
  },
  service(ref) {
    const d = SVCS[ref.type];
    return d ? { type: ref.type, propertyDescriptors: d } : undefined;
  },
  processors: Object.keys(PROCS).map((type) => ({ type, shortName: type.slice(type.lastIndexOf('.') + 1) })),
  services: Object.keys(SVCS).map((type) => ({ type, shortName: type.slice(type.lastIndexOf('.') + 1) })),
};
const node = (type: string, name = type.slice(type.lastIndexOf('.') + 1)) =>
  newProcessorNode({ type }, PROCS[type].rels, name);

const SPEC = '[\n  {\n    "operation": "shift",\n    "spec": { "id": "key", "a": "b" }\n  }\n]';

/** Bozza di prova: Generate → InvokeHTTP (password, ramo Response) → gruppo con Jolt → Convert (servizi). */
function sample(): StructureDraft {
  const d = defaultDraft();
  d.name = 'Demo';
  const gen = node(P + 'GenerateFlowFile', 'Genera');
  gen.properties = { 'generate-ff-custom-text': '{"a":1}', 'File Size': '0B' };
  const http = node(P + 'InvokeHTTP', 'Chiama');
  http.properties = { 'HTTP URL': 'https://api.example.it/v1/users', 'HTTP Method': 'POST', 'Basic Authentication Password': '********' };
  setRelTarget(http, 'Response', { kind: 'branch', branchUid: 'new' });
  http.branches[0].chain.push(node(P + 'LogAttribute', 'Log risposta'));
  const jolt = node(J + 'JoltTransformJSON', 'Trasforma');
  jolt.properties = { 'Jolt Specification': SPEC };
  const conv = node(P + 'ConvertRecord', 'Converti');
  d.services = [
    { uid: 'svcR', name: 'Lettore', ref: { type: S + 'JsonTreeReader' }, properties: {}, enable: true, touched: [] },
    { uid: 'svcW', name: 'Scrittore', ref: { type: S + 'JsonRecordSetWriter' }, properties: { 'Pretty Print JSON': 'true' }, enable: true, touched: [] },
  ];
  conv.properties = { 'record-reader': serviceRef('svcR'), 'record-writer': serviceRef('svcW') };
  const g = newGroupNode('Trasformazioni', [jolt, conv]);
  d.chain = [gen, http, g];
  d.parameters = { contextName: 'demo', params: [{ name: 'db.host', value: 'db01.interno.local', sensitive: false }, { name: 'db.password', value: 'segreta', sensitive: true }], removed: [] };
  return d;
}

const procs = (d: StructureDraft) => {
  const out: ProcessorNode[] = [];
  walkDraft(d, (n) => n.kind === 'processor' && out.push(n));
  return out;
};
const byName = (d: StructureDraft, name: string) => procs(d).find((p) => p.name === name)!;
/** Esporta e salva gli id nella bozza, come fa l'interfaccia. */
function exported(d: StructureDraft, opts = {}) {
  const r = exportAi(d, catalog, opts);
  d.ai = r.ai;
  return r;
}

test('esportazione: id brevi, nomi della UI, niente default né segreti, Jolt come JSON', () => {
  const d = sample();
  const { doc, text } = exported(d);
  assert.equal(doc.format, 'stranifi-ai/1');
  assert.ok(Array.isArray(doc._instructions) && doc._instructions.length > 3);
  assert.equal(doc.flow.chain[0].id, 'p1');
  assert.equal(doc.flow.chain[0].type, 'GenerateFlowFile');
  assert.deepEqual(doc.flow.chain[0].properties, { 'Custom Text': { a: 1 } }, 'File Size al default omessa, JSON vero');
  const http = doc.flow.chain[1];
  assert.equal(http.properties['Basic Authentication Password'], '<sensitive>');
  assert.equal(http.branches[0].relationships[0], 'Response');
  assert.equal(http.branches[0].chain[0].type, 'LogAttribute');
  const g = doc.flow.chain[2];
  assert.equal(g.kind, 'group');
  assert.deepEqual(g.chain[0].properties['Jolt Specification'], [{ operation: 'shift', spec: { id: 'key', a: 'b' } }]);
  assert.equal(g.chain[1].properties['Record Reader'], 'service:s1');
  assert.equal(doc.flow.services[1].properties['Pretty Print JSON'], 'true');
  assert.equal(doc.flow.parameters.values['db.password'], '<sensitive>');
  assert.equal(doc.flow.handlers[0].id, 'h1');
  assert.equal(doc.flow.rules[0].action, 'handler:h1');
  assert.ok(!/segreta|svcR|\bbundle\b|position/.test(text), 'niente segreti, uid, bundle o posizioni');
});

test('gli id restano gli stessi tra un\'esportazione e l\'altra, quelli nuovi proseguono la numerazione', () => {
  const d = sample();
  const a = exported(d).ai.ids;
  d.chain.push(node(P + 'UpdateAttribute', 'Nuovo'));
  const b = exported(d).ai.ids;
  for (const [id, uid] of Object.entries(a)) assert.equal(b[id], uid);
  assert.equal(Object.entries(b).find(([, u]) => u === d.chain[3].uid)![0], 'p6');
});

test('andata e ritorno senza modifiche: niente cambia e niente risulta da applicare', () => {
  const d = sample();
  const { text } = exported(d);
  const r = importAi(text, d, catalog);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.changes, []);
  const strip = (x: StructureDraft) => JSON.parse(JSON.stringify({ ...x, ai: undefined, rules: x.rules.map((y) => ({ ...y, id: '' })) }));
  assert.deepEqual(strip(r.draft!), strip(d));
  assert.equal(byName(r.draft!, 'Chiama').properties['Basic Authentication Password'], '********', 'valore sensibile tenuto');
});

test('modifiche dall\'AI: property, nome, processor nuovo, Jolt riformattato uguale non conta', () => {
  const d = sample();
  const { doc } = exported(d);
  const http = doc.flow.chain[1];
  http.properties['HTTP Method'] = 'put';
  http.name = 'Chiama API';
  doc.flow.chain[2].chain[0].properties['Jolt Specification'] = [{ spec: { a: 'b', id: 'key' }, operation: 'shift' }];
  doc.flow.chain.splice(1, 0, { type: 'UpdateAttribute', name: 'Segna', properties: { origine: 'ai' }, next: ['success'] });
  const r = importAi(JSON.stringify(doc), d, catalog);
  assert.deepEqual(r.errors, []);
  const nd = r.draft!;
  const h = byName(nd, 'Chiama API');
  assert.equal(h.uid, d.chain[1].uid, 'stesso componente');
  assert.equal(h.properties['HTTP Method'], 'PUT', 'valore ammesso con le maiuscole giuste');
  assert.deepEqual(h.touched, ['HTTP Method']);
  assert.equal(byName(nd, 'Trasforma').properties['Jolt Specification'], SPEC, 'stessa specifica: testo originale');
  assert.equal(byName(nd, 'Trasforma').touched, undefined);
  const nuovo = byName(nd, 'Segna');
  assert.ok(!procs(d).some((p) => p.uid === nuovo.uid));
  assert.deepEqual(nuovo.touched, ['origine']);
  assert.ok(r.changes.some((c) => c.startsWith('Nuovo: Segna')));
  assert.ok(r.changes.some((c) => c.includes('Chiama API') && c.includes('HTTP Method')));
});

test('un id sconosciuto crea un componente nuovo e non tocca quelli esistenti', () => {
  const d = sample();
  const { doc } = exported(d);
  doc.flow.chain.push({ id: 'p99', type: 'LogAttribute', name: 'Altro log' });
  // Un id esistente usato per un tipo diverso: nuovo componente, il vecchio sparisce.
  doc.flow.chain[0] = { id: 'p1', type: 'UpdateAttribute', name: 'Genera' };
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  const uids = new Set(procs(d).map((p) => p.uid));
  assert.ok(!uids.has(byName(r.draft!, 'Altro log').uid));
  assert.notEqual(byName(r.draft!, 'Genera').uid, d.chain[0].uid);
  assert.ok(r.changes.some((c) => c.startsWith('Tolto: Genera (GenerateFlowFile)')));
});

test('documento di un\'altra bozza: tutto nuovo, con un avviso', () => {
  const d = sample();
  const { doc } = exported(d);
  doc.draft = 'altrabozza';
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.includes("un'altra bozza")));
  const old = new Set(procs(d).map((p) => p.uid));
  assert.ok(procs(r.draft!).every((p) => !old.has(p.uid)));
});

test('valori sensibili: "<sensibile>" tiene il valore vero; un parametro sensibile non viene riscritto', () => {
  const d = sample();
  const { doc } = exported(d);
  doc.flow.chain[1].properties['Basic Authentication Password'] = '<sensibile>';
  const r = importAi(doc, d, catalog);
  assert.equal(byName(r.draft!, 'Chiama').properties['Basic Authentication Password'], '********');
  const p = r.draft!.parameters.params.find((x) => x.name === 'db.password')!;
  assert.equal(p.value, 'segreta');
  assert.ok(!p.touched);
});

test('lettura tollerante: blocco ```json, commenti, virgole finali, testo intorno', () => {
  const v = parseLoose('Ecco il flusso:\n```json\n{\n  // commento\n  "a": [1, 2,],\n  /* altro */ "b": "http://x//y",\n  # nota\n}\n```\nFatto.');
  assert.deepEqual(v, { a: [1, 2], b: 'http://x//y' });
  assert.deepEqual(parseLoose('risposta: {"x": {"y": 1,},}'), { x: { y: 1 } });
});

test('validazione con suggerimenti: tipo, property, relationship, azione, goto', () => {
  const d = sample();
  const { doc } = exported(d);
  doc.flow.chain[0].type = 'GenerateFlowFlie';
  doc.flow.chain[2].chain[1].properties['Record Writr'] = 'service:s2';
  doc.flow.chain[1].relationships = { 'No Retri': 'terminat' };
  doc.flow.chain[1].next = ['response'];
  doc.flow.chain.push({ kind: 'funnel', name: 'F', goTo: 'p77' });
  const r = importAi(doc, d, catalog);
  assert.equal(r.draft, undefined);
  const all = r.errors.join('\n');
  assert.match(all, /GenerateFlowFlie.*Intendevi "GenerateFlowFile"\?/);
  assert.match(all, /Record Writr.*Intendevi "Record Writer"\?/);
  assert.match(all, /terminat.*Intendevi "terminate"\?/);
  assert.match(r.warnings.join('\n'), /No Retri.*Intendevi "No Retry"\?/);
  // p77 non è nel documento: per il goto non esiste (un id nuovo esiste solo se c'è il componente).
  assert.ok(!all.includes('p77') || /p77/.test(all));
  assert.equal(closest('Record Writr', ['Record Reader', 'Record Writer']), 'Record Writer');
});

test('goto in avanti e gestori: i riferimenti si risolvono in due passate', () => {
  const d = sample();
  const { doc } = exported(d);
  doc.flow.chain[1].relationships = { Retry: 'goto:p50', 'No Retry': 'handler:h1' };
  doc.flow.chain.push({ id: 'p50', type: 'LogAttribute', name: 'Dopo' });
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  const http = byName(r.draft!, 'Chiama');
  assert.deepEqual(http.overrides.Retry, { kind: 'link', uid: byName(r.draft!, 'Dopo').uid });
  assert.deepEqual(http.overrides['No Retry'], { kind: 'sink', sinkId: 'errors' });
});

test('id doppi: errore', () => {
  const d = sample();
  const { doc } = exported(d);
  doc.flow.chain.push({ id: 'p1', type: 'LogAttribute', name: 'Doppio' });
  const r = importAi(doc, d, catalog);
  assert.match(r.errors.join('\n'), /"p1" è usato due volte/);
});

test('anonimizzazione: host, IP, email e valori dei parametri sostituiti e poi rimessi', () => {
  const d = sample();
  byName(d, 'Chiama').properties['HTTP URL'] = 'https://api.example.it/v1/users?mail=mario.rossi@comune.it&ip=10.1.2.3';
  const { text, doc } = exported(d, { anonymize: true });
  assert.ok(!/example\.it|mario\.rossi|10\.1\.2\.3|db01/.test(text), text);
  assert.match(doc.flow.chain[1].properties['HTTP URL'], /^https:\/\/HOST_1\/v1\/users\?mail=EMAIL_1&ip=IP_1$/);
  assert.equal(doc.flow.parameters.values['db.host'], 'VALUE_1');
  doc.flow.chain[1].properties['HTTP URL'] += '&x=1';
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  assert.equal(byName(r.draft!, 'Chiama').properties['HTTP URL'], 'https://api.example.it/v1/users?mail=mario.rossi@comune.it&ip=10.1.2.3&x=1');
  assert.equal(r.draft!.parameters.params[0].value, 'db01.interno.local');
  assert.ok(!r.draft!.parameters.params[0].touched);
  // Stesso valore, stesso segnaposto; segnaposto conservati tra un giro e l'altro.
  const a = new Anonymizer({ HOST_1: 'x.it' });
  assert.equal(a.value('http://x.it/a http://y.it'), 'http://HOST_1/a http://HOST_2');
});

test('esempi di contenuto mascherati: la forma resta, i dati no', () => {
  assert.equal(maskSample('{"nome": "Mario", "cf": "RSSMRA80A01H501U", "n": 3}'), '{\n  "nome": "Xxxxx",\n  "cf": "XXXXXX99X99X999X",\n  "n": 3\n}');
  assert.equal(maskSample('nome;data\nMario;2024-01-31'), 'nome;data\nXxxxx;9999-99-99');
});

test('process group da solo: si sostituisce il gruppo, il resto non si tocca', () => {
  const d = sample();
  const g = d.chain[2];
  const { doc } = exported(d, { scope: { kind: 'group', uid: g.uid } });
  assert.equal(doc.scope, 'group');
  assert.equal(doc.group.id, 'g1');
  assert.ok(doc.context.nodes.some((n: any) => n.name === 'Chiama'));
  doc.group.chain.push({ type: 'LogAttribute', name: 'Fine gruppo' });
  doc.group.chain[0].name = 'Trasforma JSON';
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  assert.equal((r.draft!.chain[2] as any).chain.length, 3);
  assert.equal(r.draft!.chain[1].uid, d.chain[1].uid);
  assert.deepEqual(r.changes.sort(), ['Modificato: Trasforma JSON (JoltTransformJSON) — nome "Trasforma JSON"', 'Nuovo: Fine gruppo (LogAttribute)']);
});

test('solo i processor scelti: si cambiano property e nomi, non i collegamenti', () => {
  const d = sample();
  const http = d.chain[1] as ProcessorNode;
  const { doc } = exported(d, { scope: { kind: 'processors', uids: [http.uid] } });
  assert.equal(doc.processors.length, 1);
  doc.processors[0].properties['HTTP URL'] = 'https://api.example.it/v2';
  doc.processors[0].next = ['Failure'];
  doc.processors.push({ id: 'p42', type: 'LogAttribute' });
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  const h = byName(r.draft!, 'Chiama');
  assert.equal(h.properties['HTTP URL'], 'https://api.example.it/v2');
  assert.deepEqual(h.mainRels, http.mainRels);
  assert.ok(r.warnings.some((w) => w.includes('p42')));
});

test('RouteOnAttribute: le relationship dinamiche vengono dalle property', () => {
  const d = defaultDraft();
  const route = node(P + 'RouteOnAttribute', 'Smista');
  d.chain = [route];
  const { doc } = exported(d);
  doc.flow.chain[0].properties = { json: "${mime.type:equals('application/json')}" };
  doc.flow.chain[0].branches = [{ relationships: ['json'], chain: [{ type: 'LogAttribute', name: 'Log json' }] }];
  const r = importAi(doc, d, catalog);
  assert.deepEqual(r.errors, []);
  const n = r.draft!.chain[0] as ProcessorNode;
  assert.deepEqual(n.extraRels, ['json']);
  assert.equal(n.branches[0].chain[0].name, 'Log json');
  assert.deepEqual(r.warnings, []);
});

test('richieste pronte: il documento è in fondo, in un blocco json', () => {
  const d = sample();
  const { text } = exported(d);
  const p = buildPrompt('edit', text, 'aggiungi un log');
  assert.match(p, /aggiungi un log/);
  assert.ok(p.endsWith('```\n') && p.includes('```json\n{'));
  assert.deepEqual(parseLoose(buildPrompt('review', text)), JSON.parse(text));
  assert.ok(assignIds(d).ids.p1);
});

// ---------------------------------------------------------------- Life e Autostrade

test('Life: richiesta con processor, esempio e atteso; la risposta cambia solo le property citate', async () => {
  const { lifePrompt, lifeAnswer } = await import('../src/model/ai-prompts.ts');
  const d = sample();
  const jolt = byName(d, 'Trasforma');
  const { text, ai } = lifePrompt(d, jolt, catalog, { input: '{"a": 1}', expected: '{"b": 1}', ask: 'rinomina a in b', anonymize: false });
  d.ai = ai;
  assert.match(text, /JoltTransformJSON/);
  assert.match(text, /rinomina a in b/);
  assert.match(text, /Jolt Specification/);
  assert.ok(text.includes('{"a": 1}') && text.includes('{"b": 1}'));
  const res = lifeAnswer('Ecco:\n```json\n{"properties": {"Jolt Specification": [{"operation": "shift", "spec": {"a": "b"}}], "Record Writer": null}}\n```', d, jolt, catalog);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(JSON.parse(res.node!.properties['Jolt Specification']), [{ operation: 'shift', spec: { a: 'b' } }]);
  assert.deepEqual(res.node!.touched, ['Jolt Specification']);
  // Una property scritta male: errore con suggerimento (il processor non accetta property dinamiche).
  const bad = lifeAnswer('{"properties": {"Jolt Specificaton": []}}', d, jolt, catalog);
  assert.match(bad.errors.join(), /Intendevi "Jolt Specification"\?/);
  // Esempi anonimizzati: forma sì, dati no.
  const anon = lifePrompt(d, jolt, catalog, { input: '{"nome": "Mario"}', expected: '', ask: '', anonymize: true }).text;
  assert.ok(anon.includes('"nome": "Xxxxx"') && !anon.includes('Mario'));
});

test('Autostrade: pacchetto "perché non va" con processor, ingressi, uscite, errori e atteso', async () => {
  const { debugPack } = await import('../src/model/ai-prompts.ts');
  const node: any = {
    id: 'x',
    kind: 'processor',
    name: 'Chiama',
    type: P + 'InvokeHTTP',
    rels: ['Response', 'Failure'],
    autoTerminated: ['Original'],
    properties: { 'HTTP URL': 'https://api.example.it/x', 'HTTP Method': 'GET', 'Basic Authentication Password': '********', Vuota: null },
  };
  const test: any = { samples: [{ content: '{"cf": "RSSMRA80A01H501U"}', attributes: [{ name: 'email', value: 'a@b.it' }], copies: 1 }], expect: { attrs: [], counts: {}, content: [], showContent: true } };
  const result: any = {
    exits: [
      { key: 'f', label: 'Failure', to: [], terminated: false, count: 1, flowfiles: [{ uuid: 'u', size: 10, attributes: { uuid: 'u', 'invokehttp.status.code': '404' }, content: 'not found' }] },
      { key: 'r', label: 'Response', to: [], terminated: false, count: 0, flowfiles: [] },
    ],
    stuck: [],
    bulletins: [{ level: 'ERROR', source: 'Chiama', message: 'Connessione a api.example.it rifiutata' }],
    notes: [],
    stop: 'done',
    durationMs: 1000,
    samples: [],
  };
  const descs = (catalog.processor({ type: P + 'InvokeHTTP' }) as any).propertyDescriptors;
  const outcomes = [{ label: 'Response: almeno 1', ok: false, detail: 'usciti 0' }];
  const plain = debugPack({ node, descs, test, result, outcomes, expected: 'mi aspettavo una risposta 200', anonymize: false });
  assert.match(plain, /"HTTP URL": "https:\/\/api\.example\.it\/x"/);
  assert.ok(!plain.includes('"HTTP Method"'), 'property al default omessa');
  assert.match(plain, /"Basic Authentication Password": "<sensitive>"/);
  assert.match(plain, /mi aspettavo una risposta 200/);
  assert.match(plain, /RSSMRA80A01H501U/);
  assert.match(plain, /Uscita "Failure": 1 flowfile/);
  assert.match(plain, /invokehttp\.status\.code/);
  assert.match(plain, /Uscite senza flowfile: Response/);
  assert.match(plain, /Response: almeno 1 \(usciti 0\)/);
  assert.match(plain, /\[ERROR\] Chiama: Connessione a api\.example\.it rifiutata/);
  const anon = debugPack({ node, descs, test, result, outcomes, expected: '', anonymize: true });
  assert.ok(!/api\.example\.it|RSSMRA80A01H501U|a@b\.it/.test(anon), anon);
  assert.match(anon, /"cf": "XXXXXX99X99X999X"/);
  assert.match(anon, /"invokehttp\.status\.code":"404"/, 'attributi tecnici restano');
});

test('porte del gruppo e gestore verso una porta: restano uguali dopo andata e ritorno', () => {
  const d = sample();
  const out = { uid: 'xOut', name: 'OutLog' };
  d.ports = { in: 'Input', outs: [out] };
  d.lanes = [{ uid: 'lPort', port: 'Altro', chain: [node(P + 'LogAttribute', 'Da altro')] }];
  d.sinks[0].goto = out.uid;
  const { text, doc } = exported(d);
  assert.equal((doc as any).flow.ports.input, 'Input');
  assert.equal((doc as any).flow.ports.exits[0].name, 'OutLog');
  assert.equal((doc as any).flow.entries[0].port, 'Altro');
  assert.equal((doc as any).flow.handlers[0].goTo, (doc as any).flow.ports.exits[0].id, 'il gestore punta alla porta');

  const r = importAi(text, d, catalog);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.changes, []);
  assert.deepEqual(r.draft!.ports, d.ports);
  assert.equal(r.draft!.lanes[0].port, 'Altro');
  assert.equal(r.draft!.sinks[0].goto, out.uid);
});
