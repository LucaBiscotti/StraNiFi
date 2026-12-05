// Highway contro un NiFi vero (Docker locale).
// Uso: node test/integration/highway.int.ts <porta>   (9443 = 1.x, 8443 = 2.x)
// Crea il flusso "StraNiFi highway demo" (lo lascia sul canvas) e lo prova in modalità SINGLE e FLOW.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { attrDiff, defaultTest, evaluate, fromBase64, graphOf, sampleFromBytes, type HwTest } from '../../src/model/highway.ts';
import { leftoverGroups, planRun, removeTestGroup, runHighway, type RunPlan } from '../../src/model/highway-run.ts';
import { parseRuntimeManifest, type ProcDef } from '../../src/nifi/catalog.ts';
import { fetchSnapshot } from '../../src/nifi/snapshot.ts';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const port = process.argv[2] ?? '9443';
const env = Object.fromEntries(
  readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l: string) => l.includes('='))
    .map((l: string) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const base = `https://localhost:${port}/nifi-api`;
const token = await (
  await fetch(`${base}/access/token`, { method: 'POST', body: new URLSearchParams({ username: env.NIFI_USERNAME, password: env.NIFI_PASSWORD }) })
).text();
const clientId = crypto.randomUUID();
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
}
const api: any = {
  clientId,
  get: (p: string) => request('GET', p),
  post: (p: string, b: unknown) => request('POST', p, b),
  put: (p: string, b: unknown) => request('PUT', p, b),
  delete: (p: string) => request('DELETE', p),
  bytes: async (p: string) => {
    const res = await fetch(base + p, { headers });
    if (!res.ok) throw new Error(`GET ${p} -> ${res.status}`);
    return res.arrayBuffer();
  },
  revision: () => ({ version: 0, clientId }),
  deleteComponent: async (p: string) => {
    const cur = await request('GET', p);
    await request('DELETE', `${p}?version=${cur.revision.version}&clientId=${clientId}`);
  },
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log('NiFi', (await api.get('/flow/about')).about.version);
const catalog = parseRuntimeManifest(await api.get('/flow/runtime-manifest'));
const root = (await api.get('/flow/process-groups/root')).processGroupFlow.id as string;
const DEMO = 'StraNiFi highway demo';

// ---- pulizia di una corsa precedente
for (const g of (await api.get(`/flow/process-groups/${root}`)).processGroupFlow.flow.processGroups) {
  if (g.component.name !== DEMO) continue;
  for (const left of await leftoverGroups(api, g.id)) await removeTestGroup(api, left.id);
  await api.put(`/flow/process-groups/${g.id}`, { id: g.id, state: 'STOPPED' });
  const svcs = (await api.get(`/flow/process-groups/${g.id}/controller-services?includeAncestorGroups=false`)).controllerServices;
  for (const s of svcs)
    if (s.component.state !== 'DISABLED') await api.put(`/controller-services/${s.id}/run-status`, { revision: { ...s.revision, clientId }, state: 'DISABLED' });
  await sleep(1500);
  const flow = (await api.get(`/flow/process-groups/${g.id}`)).processGroupFlow.flow;
  for (const c of flow.connections) if (c.status.aggregateSnapshot.flowFilesQueued > 0) await api.post(`/flowfile-queues/${c.id}/drop-requests`, {});
  await sleep(500);
  await api.deleteComponent(`/process-groups/${g.id}`);
}

// ---- flusso di prova
const gid = (await api.post(`/process-groups/${root}/process-groups`, { revision: api.revision(), component: { name: DEMO, position: { x: -2400, y: 0 } } })).id as string;
const def = (short: string): ProcDef => catalog.processors.filter((p) => p.shortName === short && p.type.startsWith('org.apache.nifi.')).at(-1)!;
const pn = (d: { propertyDescriptors: { name: string; displayName: string }[] }, display: string) =>
  d.propertyDescriptors.find((x) => x.displayName === display)?.name ?? display;
async function proc(short: string, name: string, y: number, props: Record<string, string> = {}, auto: string[] = [], x = 0) {
  const d = def(short);
  const p = await api.post(`/process-groups/${gid}/processors`, {
    revision: api.revision(),
    component: { type: d.type, bundle: d.bundle, name, position: { x, y }, config: { properties: props, autoTerminatedRelationships: auto } },
  });
  return p.id as string;
}
async function funnel(x: number, y: number) {
  return (await api.post(`/process-groups/${gid}/funnels`, { revision: api.revision(), component: { position: { x, y } } })).id as string;
}
async function connect(from: string, to: string, rels: string[], toType = 'PROCESSOR') {
  await api.post(`/process-groups/${gid}/connections`, {
    revision: api.revision(),
    component: { source: { id: from, groupId: gid, type: 'PROCESSOR' }, destination: { id: to, groupId: gid, type: toType }, selectedRelationships: rels },
  });
}
async function service(short: string) {
  const s = catalog.services.find((x) => x.shortName === short)!;
  const e = await api.post(`/process-groups/${gid}/controller-services`, { revision: api.revision(), component: { type: s.type, bundle: s.bundle, name: short } });
  return e.id as string;
}

const reader = await service('JsonTreeReader');
const writer = await service('JsonRecordSetWriter');
for (const id of [reader, writer]) {
  const cur = await api.get(`/controller-services/${id}`);
  await api.put(`/controller-services/${id}/run-status`, { revision: cur.revision, state: 'ENABLED' });
}
const gDef = def('GenerateFlowFile');
const GEN = await proc('GenerateFlowFile', 'Sorgente', 0, { [pn(gDef, 'Custom Text')]: '{"msg":"ciao"}', [pn(gDef, 'Batch Size')]: '1' });
const UA = await proc('UpdateAttribute', 'Imposta stato', 200, { stato: 'ok', nome: '${filename}' });
const rDef = def('ReplaceText');
const RT = await proc('ReplaceText', 'Saluta', 400, { [pn(rDef, 'Search Value')]: 'ciao', [pn(rDef, 'Replacement Value')]: 'salve' });
const ROUTE = await proc('RouteOnAttribute', 'Smista', 600, { grande: '${fileSize:gt(1000)}' });
const pDef = def('PutFile');
const PUT = await proc('PutFile', 'Scrive su disco', 800, { [pn(pDef, 'Directory')]: '/tmp/stranifi-hw' }, ['success', 'failure'], 600);
const cDef = def('ConvertRecord');
const CONV = await proc('ConvertRecord', 'Converte', 800, { [pn(cDef, 'Record Reader')]: reader, [pn(cDef, 'Record Writer')]: writer });
const F_OK = await funnel(150, 1050);
const F_ERR = await funnel(600, 450);
await connect(GEN, UA, ['success']);
await connect(UA, RT, ['success']);
await connect(RT, ROUTE, ['success']);
await connect(RT, F_ERR, ['failure'], 'FUNNEL');
await connect(ROUTE, PUT, ['grande']);
await connect(ROUTE, CONV, ['unmatched']);
await connect(CONV, F_OK, ['success'], 'FUNNEL');
await connect(CONV, F_ERR, ['failure'], 'FUNNEL');
// EvaluateJsonPath verso un attributo: una lista con Return Type "scalar" va in failure, con "json" no
const jDef = def('EvaluateJsonPath');
const ejProps = (rt: string) => ({ [pn(jDef, 'Destination')]: 'flowfile-attribute', [pn(jDef, 'Return Type')]: rt, roles: "$['roles']", nome: '$.user.firstName' });
const EJ_SCALAR = await proc('EvaluateJsonPath', 'Json scalar', 1200, ejProps('scalar'), ['matched', 'unmatched', 'failure']);
const EJ_JSON = await proc('EvaluateJsonPath', 'Json json', 1200, ejProps('json'), ['matched', 'unmatched', 'failure'], 600);
// Sottogruppo con porte: "Prima" → [Sotto: dentro → "Interno" → fuori] → "Dopo"
const sub = (await api.post(`/process-groups/${gid}/process-groups`, { revision: api.revision(), component: { name: 'Sotto', position: { x: 1200, y: 1400 } } })).id as string;
const PORT_IN = (await api.post(`/process-groups/${sub}/input-ports`, { revision: api.revision(), component: { name: 'dentro', position: { x: 0, y: 0 } } })).id as string;
const PORT_OUT = (await api.post(`/process-groups/${sub}/output-ports`, { revision: api.revision(), component: { name: 'fuori', position: { x: 0, y: 400 } } })).id as string;
const uDef = def('UpdateAttribute');
const INNER = (
  await api.post(`/process-groups/${sub}/processors`, {
    revision: api.revision(),
    component: { type: uDef.type, bundle: uDef.bundle, name: 'Interno', position: { x: 0, y: 200 }, config: { properties: { livello: '2' } } },
  })
).id as string;
const subConn = async (src: any, dst: any, rels: string[] = []) =>
  api.post(`/process-groups/${sub}/connections`, { revision: api.revision(), component: { source: src, destination: dst, selectedRelationships: rels } });
await subConn({ id: PORT_IN, groupId: sub, type: 'INPUT_PORT' }, { id: INNER, groupId: sub, type: 'PROCESSOR' });
await subConn({ id: INNER, groupId: sub, type: 'PROCESSOR' }, { id: PORT_OUT, groupId: sub, type: 'OUTPUT_PORT' }, ['success']);
const BEFORE = await proc('UpdateAttribute', 'Prima', 1400, { livello: '1' });
const AFTER = await proc('LogAttribute', 'Dopo', 1800, {}, ['success']);
await api.post(`/process-groups/${gid}/connections`, {
  revision: api.revision(),
  component: { source: { id: BEFORE, groupId: gid, type: 'PROCESSOR' }, destination: { id: PORT_IN, groupId: sub, type: 'INPUT_PORT' }, selectedRelationships: ['success'] },
});
await api.post(`/process-groups/${gid}/connections`, {
  revision: api.revision(),
  component: { source: { id: PORT_OUT, groupId: sub, type: 'OUTPUT_PORT' }, destination: { id: AFTER, groupId: gid, type: 'PROCESSOR' }, selectedRelationships: [] },
});
await sleep(1500);

const graph = graphOf(await fetchSnapshot(api, gid), catalog);
const run = async (test: HwTest, single?: string, g = graph) => {
  const plan = planRun(g, test, single);
  if ('error' in plan) throw new Error(plan.error);
  const res = await runHighway(api, catalog, plan as RunPlan, () => {}, { cancelled: false });
  if (res.error) throw new Error(res.error);
  return { plan: plan as RunPlan, res };
};
const exit = (res: any, key: string) => res.exits.find((e: any) => e.key === key);

// ---- SINGLE: UpdateAttribute con due campioni (uno in 2 copie)
{
  const t = defaultTest();
  t.samples = [
    { content: '{"a":1}', attributes: [{ name: 'cliente', value: 'Ada' }], copies: 2 },
    { content: 'testo ${non_el}', attributes: [], copies: 1 },
  ];
  t.expect.counts[`${UA}|success`] = { min: 3, max: 3 };
  t.expect.attrs = [
    { name: 'stato', op: 'equals', value: 'ok' },
    { name: 'cliente', op: 'equals', value: 'Ada' },
  ];
  const { plan, res } = await run(t, UA);
  console.log('SINGLE UA:', res.exits.map((e) => `${e.label}=${e.count}`), res.stop, `${res.durationMs} ms`);
  assert.deepEqual(plan.exits.map((e) => e.key), [`${UA}|success`]);
  const ex = exit(res, `${UA}|success`);
  assert.equal(ex.count, 3);
  const contents = ex.flowfiles.map((f: any) => f.content).sort();
  assert.deepEqual(contents, ['testo ${non_el}', '{"a":1}', '{"a":1}'], 'contenuto letterale, senza EL');
  const out = evaluate(t.expect, res);
  console.log('  controlli:', out.map((o) => `${o.ok === true ? '✓' : o.ok === false ? '✗' : '–'} ${o.label} (${o.detail})`));
  assert.equal(out.find((o) => o.label.startsWith('stato'))!.ok, true);
  assert.equal(out.find((o) => o.label.startsWith('cliente'))!.ok, false, 'il secondo campione non ha cliente');
  const ada = ex.flowfiles.find((f: any) => f.attributes.cliente === 'Ada');
  const diff = attrDiff(ada.attributes, t.samples);
  assert.equal(diff.find((d) => d.name === 'stato')!.change, 'new');
  assert.equal(diff.find((d) => d.name === 'cliente')!.change, 'same');
}

// ---- SINGLE: EvaluateJsonPath con una lista, Return Type scalar e json
{
  const t = defaultTest();
  t.samples = [{ content: JSON.stringify({ id: 1042, user: { firstName: 'Elena' }, roles: ['admin', 'editor'] }), attributes: [], copies: 1 }];
  const sc = (await run(t, EJ_SCALAR)).res;
  const js = (await run(t, EJ_JSON)).res;
  console.log('JsonPath scalar:', sc.exits.map((e) => `${e.label}=${e.count}`), '· json:', js.exits.map((e) => `${e.label}=${e.count}`));
  assert.equal(exit(sc, `${EJ_SCALAR}|failure`).count, 1, 'scalar: la lista manda in failure (comportamento di NiFi)');
  const m = exit(js, `${EJ_JSON}|matched`);
  assert.equal(m.count, 1, 'json: matched');
  console.log('  roles =', m.flowfiles[0].attributes.roles, '· nome =', m.flowfiles[0].attributes.nome);
  assert.equal(m.flowfiles[0].attributes.nome, 'Elena', 'i valori semplici restano testo');
  assert.match(m.flowfiles[0].attributes.roles, /^\["admin",\s*"editor"\]$/);
}

// ---- SINGLE: processor sorgente eseguito 2 volte
{
  const t = defaultTest();
  t.sourceRuns = 2;
  const { res } = await run(t, GEN);
  const ex = exit(res, `${GEN}|success`);
  console.log('SINGLE sorgente:', ex.count, res.stop);
  assert.equal(ex.count, 2);
  assert.equal(ex.flowfiles[0].content, '{"msg":"ciao"}');
}

// ---- FLOW: da UpdateAttribute in giù, PutFile escluso; ConvertRecord usa i servizi del gruppo
{
  const t = defaultTest();
  t.sel = { start: UA, ends: [], excluded: [PUT] };
  t.samples = [
    { content: '{"msg":"ciao mondo"}', attributes: [], copies: 1 },
    { content: JSON.stringify({ msg: 'x'.repeat(1500) }), attributes: [], copies: 1 },
  ];
  t.expect.content = [{ op: 'json', value: '[{"msg":"salve mondo"}]', exit: `${CONV}|success` }];
  const { plan, res } = await run(t);
  console.log('FLOW:', plan.nodes.map((n) => n.name), '→', res.exits.map((e) => `${e.label}=${e.count}`), res.stop);
  assert.deepEqual(plan.nodes.map((n) => n.name).sort(), ['Converte', 'Imposta stato', 'Saluta', 'Smista']);
  assert.deepEqual(
    plan.exits.map((e) => e.key).sort(),
    [`${RT}|failure`, `${ROUTE}|grande`, `${CONV}|success`, `${CONV}|failure`].sort(),
  );
  assert.equal(exit(res, `${CONV}|success`).count, 1);
  assert.equal(exit(res, `${ROUTE}|grande`).count, 1, 'il campione grande si ferma prima di PutFile');
  assert.equal(res.stuck.length, 0);
  const out = evaluate(t.expect, res);
  console.log('  controlli:', out.map((o) => `${o.ok ? '✓' : '✗'} ${o.label}`));
  assert.ok(out.every((o) => o.ok), 'contenuto convertito');
}

// ---- FLOW con fine: solo fino a "Saluta"; gruppo lasciato sul canvas e poi rimosso
{
  const t = defaultTest();
  t.sel = { start: UA, ends: [RT], excluded: [] };
  t.samples = [{ content: 'ciao', attributes: [], copies: 3 }];
  t.keep = true;
  const { plan, res } = await run(t);
  assert.deepEqual(plan.nodes.map((n) => n.name), ['Imposta stato', 'Saluta']);
  assert.equal(exit(res, `${RT}|success`).count, 3);
  assert.equal(exit(res, `${RT}|success`).flowfiles[0].content, 'salve');
  assert.ok(res.keptGroupId);
  const left = await leftoverGroups(api, gid);
  assert.equal(left.length, 1, 'gruppo di test rimasto');
  await removeTestGroup(api, left[0].id);
}

// ---- SINGLE con un campione binario: i byte arrivano intatti (base64 → EncodeContent → processor)
{
  const t = defaultTest();
  const bytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255, 0, 66]);
  t.samples = [{ ...sampleFromBytes(bytes, 'dati.bin'), copies: 2 }];
  const { res } = await run(t, UA);
  const ex = exit(res, `${UA}|success`);
  console.log('SINGLE binario:', ex.count, ex.flowfiles[0]?.size, 'byte');
  assert.equal(ex.count, 2);
  assert.equal(ex.flowfiles[0].binary, true);
  assert.deepEqual([...fromBase64(ex.flowfiles[0].base64)], [...bytes], 'contenuto binario intatto');
  assert.equal(ex.flowfiles[0].attributes.filename, 'dati.bin');
}

// ---- SINGLE con property cambiate solo per il test: il processor vero non cambia
{
  const t = defaultTest();
  t.samples = [{ content: 'x', attributes: [], copies: 1 }];
  t.props = { stato: 'provvisorio', extra: 'sì' };
  const { res } = await run(t, UA);
  const f = exit(res, `${UA}|success`).flowfiles[0];
  assert.equal(f.attributes.stato, 'provvisorio');
  assert.equal(f.attributes.extra, 'sì');
  const real = await api.get(`/processors/${UA}`);
  assert.equal(real.component.config.properties.stato, 'ok', 'il processor vero resta invariato');
  assert.equal(real.component.config.properties.extra, undefined);
}

// ---- FLOW che attraversa un sottogruppo aperto: Prima → Interno (dentro "Sotto") → Dopo escluso
{
  const open = graphOf(await fetchSnapshot(api, gid), catalog, [sub]);
  const t = defaultTest();
  t.sel = { start: BEFORE, ends: [], excluded: [AFTER] };
  t.samples = [{ content: 'a', attributes: [], copies: 2 }];
  const { plan, res } = await run(t, undefined, open);
  console.log('FLOW su due livelli:', plan.nodes.map((n) => n.name), '→', res.exits.map((e) => `${e.label}=${e.count}`));
  assert.deepEqual(plan.nodes.map((n) => n.name), ['Prima', 'Interno']);
  const ex = exit(res, `${INNER}|success`);
  assert.equal(ex.count, 2);
  assert.equal(ex.flowfiles[0].attributes.livello, '2');
  assert.equal(res.stuck.length, 0);
}

// ---- FLOW che parte da un sottogruppo chiuso: i campioni entrano dalla sua porta e escono da "fuori"
{
  const t = defaultTest();
  t.sel = { start: sub, ends: [sub], excluded: [] };
  t.samples = [{ content: 'b', attributes: [], copies: 1 }];
  const { res } = await run(t);
  const ex = exit(res, `${sub}|fuori`);
  console.log('FLOW da un sottogruppo:', res.exits.map((e) => `${e.label}=${e.count}`));
  assert.equal(ex.count, 1);
  assert.equal(ex.flowfiles[0].attributes.livello, '2');
}

// ---- il flusso vero è intatto
assert.equal((await leftoverGroups(api, gid)).length, 0, 'nessun gruppo di test rimasto');
const after = (await api.get(`/flow/process-groups/${gid}`)).processGroupFlow.flow;
assert.ok(after.processors.every((p: any) => p.component.state === 'STOPPED'), 'nessun processor avviato');
assert.ok(after.connections.every((c: any) => c.status.aggregateSnapshot.flowFilesQueued === 0), 'code vuote');
assert.equal(after.processGroups.filter((g: any) => g.component.name.startsWith('StraNiFi Highway')).length, 0);
console.log('HIGHWAY OK');
