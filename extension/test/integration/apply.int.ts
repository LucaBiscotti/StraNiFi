// Prova d'integrazione contro un NiFi vero (Docker locale).
// Uso: node test/integration/apply.int.ts <porta>      (es. 9443 per 1.x, 8443 per 2.x)
// Legge le credenziali da ../.env. Lascia sul canvas i flussi "StraNiFi demo" e "StraNiFi gestori".

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoLink, detachService, parametrize, removeParam, removeService, serviceNodeFromSnap } from '../../src/model/boring.ts';
import { createControllerService, deleteServiceNow, fetchControllerServices, switchServiceNow, updateServiceNow } from '../../src/model/services-admin.ts';
import { compile, DIM } from '../../src/model/compile.ts';
import { lineHits } from '../../src/model/route.ts';
import { importSnapshot } from '../../src/model/importer.ts';
import { prepareRelayout } from '../../src/model/relayout.ts';
import {
  addCopyBranch,
  processorsInOrder,
  relsOf,
  defaultDraft,
  DYNAMIC_REL_PLACEHOLDER,
  groupNodes,
  newProcessorNode,
  removeNode,
  setProp,
  setRelTarget,
  markDelivered,
  type ProcessorNode,
  type StructureDraft,
} from '../../src/model/structure.ts';
import { prepareSync } from '../../src/model/sync.ts';
import { parseRuntimeManifest } from '../../src/nifi/catalog.ts';
import { allSnapshots, fetchBoring, fetchSnapshot } from '../../src/nifi/snapshot.ts';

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
  await fetch(`${base}/access/token`, {
    method: 'POST',
    body: new URLSearchParams({ username: env.NIFI_USERNAME, password: env.NIFI_PASSWORD }),
  })
).text();
const clientId = crypto.randomUUID();

async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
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
  revision: () => ({ version: 0, clientId }),
  deleteComponent: async (p: string) => {
    const cur = await request('GET', p);
    await request('DELETE', `${p}?version=${cur.revision.version}&clientId=${clientId}`);
  },
};

const version = (await api.get('/flow/about')).about.version as string;
console.log('NiFi', version);
const catalog = parseRuntimeManifest(await api.get('/flow/runtime-manifest'));
const root = (await api.get('/flow/process-groups/root')).processGroupFlow.id as string;
const ctx = { parentGroupId: root, nifiVersion: version };

/** Svuota tutte le code di un gruppo (e sottogruppi): NiFi non cancella gruppi con dati in coda. */
async function drainGroup(groupId: string) {
  const flow = (await api.get(`/flow/process-groups/${groupId}`)).processGroupFlow.flow;
  for (const c of flow.connections) if (c.status.aggregateSnapshot.flowFilesQueued > 0) await api.post(`/flowfile-queues/${c.id}/drop-requests`, {});
  for (const g of flow.processGroups) await drainGroup(g.id);
}
for (const g of (await api.get(`/flow/process-groups/${root}`)).processGroupFlow.flow.processGroups) {
  if (!['StraNiFi demo', 'StraNiFi rollback', 'StraNiFi gestori', 'StraNiFi sposta', 'StraNiFi porte', 'StraNiFi variabili', 'StraNiFi eredita'].includes(g.component.name)) continue;
  await drainGroup(g.id);
  // NiFi non cancella un gruppo con servizi attivi.
  const svcs = (await api.get(`/flow/process-groups/${g.id}/controller-services?includeAncestorGroups=false&includeDescendantGroups=true`)).controllerServices;
  for (const s of svcs)
    if (s.component.state !== 'DISABLED') await api.put(`/controller-services/${s.id}/run-status`, { revision: { ...s.revision, clientId }, state: 'DISABLED' });
  await new Promise((r) => setTimeout(r, 1500));
  await api.deleteComponent(`/process-groups/${g.id}`);
}
for (const c of (await api.get('/flow/parameter-contexts')).parameterContexts ?? [])
  if (c.component?.name === 'StraNiFi demo parametri') await api.deleteComponent(`/parameter-contexts/${c.id}`);

const node = (short: string, name: string) => {
  const def = catalog.processors.find((p) => p.shortName === short)!;
  assert.ok(def, short);
  return newProcessorNode({ type: def.type, bundle: def.bundle }, def.relationships.map((r) => r.name), name);
};
const plan = (d: StructureDraft) => compile(d, catalog);
const sync = async (d: StructureDraft, label: string) => {
  const p = await prepareSync(api, d, plan(d), ctx);
  console.log(`\n[${label}] ${p.ops.length} operazioni${p.blockers.length ? ', BLOCCHI: ' + p.blockers.join(' | ') : ''}`);
  for (const o of p.ops) console.log(`  ${o.kind.padEnd(6)} ${o.label}${o.detail ? '  — ' + o.detail : ''}`);
  for (const n of p.notes) console.log(`  nota: ${n}`);
  return p;
};
const apply = async (d: StructureDraft, label: string) => {
  const p = await sync(d, label);
  assert.deepEqual(p.blockers, [], 'nessun blocco');
  const out = await p.execute();
  assert.equal(out.error, undefined, out.error);
  d.bindings = out.bindings;
  d.target = out.target;
  if (out.warnings?.length) console.log('  avvisi:', out.warnings);
  // Dopo una sincronizzazione riuscita le modifiche sono "consegnate".
  markDelivered(d);
  return out;
};
const expectNoop = async (d: StructureDraft, label: string) => {
  const p = await sync(d, label);
  assert.deepEqual(p.ops, [], `${label}: nessuna operazione attesa`);
};

// ---- 1. creazione
const d = defaultDraft();
d.name = 'StraNiFi demo';
const gen = node('GenerateFlowFile', 'Genera');
const http = node('InvokeHTTP', 'Chiama API');
const route = node('RouteOnAttribute', 'Smista');
route.extraRels.push('json');
route.properties.json = DYNAMIC_REL_PLACEHOLDER;
setRelTarget(route, 'json', { kind: 'branch', branchUid: 'new' });
route.branches[0].chain.push(node('UpdateAttribute', 'Segna JSON'));
const a = node('UpdateAttribute', 'Arricchisci');
const b = node('LogAttribute', 'Log intermedio');
const put = node('PutFile', 'Scrivi su disco');
d.chain = [gen, http, route, a, b, put];
assert.equal(groupNodes(d, [a.uid, b.uid], 'Arricchimento'), undefined);
const created = await apply(d, 'creazione');
assert.ok(created.target.groupId !== root);

// ---- 2. idempotenza
await expectNoop(d, 'di nuovo, senza modifiche');

// ---- 3. import da NiFi: stessa struttura, nessuna modifica
const snap = await fetchSnapshot(api, d.target!.groupId);
const imp = importSnapshot(snap, catalog, { nifiVersion: version });
console.log('\nimport, avvisi:', imp.warnings);
assert.deepEqual(imp.draft.chain.map((n) => n.name), ['Genera', 'Chiama API', 'Smista', 'Arricchimento', 'Scrivi su disco', 'Funnel']);
await expectNoop(imp.draft, 'bozza importata, senza modifiche');

// ---- 4. modifiche sulla bozza importata
const e = imp.draft;
e.relayout = true;
const http2 = e.chain[1] as ProcessorNode;
// Le property si scrivono col nome vero, non con quello visualizzato ("HTTP URL" è il displayName).
const keyOf = (n: ProcessorNode, display: string) => catalog.processor(n.ref)!.propertyDescriptors.find((p) => p.displayName === display)!.name;
const urlKey = keyOf(http2, 'HTTP URL');
setProp(http2, urlKey, 'https://example.org/api');
setProp(http2, 'HTTP Method', 'POST');
http2.scheduling = { strategy: 'CRON_DRIVEN', period: '0 30 8 ? * MON-FRI', concurrentTasks: 2 };
http2.schedulingTouched = true;
setProp(e.chain[4] as ProcessorNode, keyOf(e.chain[4] as ProcessorNode, 'Directory'), '/tmp/stranifi');
// inserisco un processor tra "Smista" e il gruppo, tolgo il log dal gruppo
e.chain.splice(3, 0, node('UpdateAttribute', 'Nuovo passo'));
const group = e.chain[4];
assert.equal(group.kind, 'group');
if (group.kind === 'group') removeNode(e, group.chain[1].uid);
await apply(e, 'modifiche');
await expectNoop(e, 'dopo le modifiche');

const check = await fetchSnapshot(api, e.target!.groupId);
const byName = (n: string) => check.components.find((c) => c.name === n) as any;
assert.equal(byName('Chiama API').properties[urlKey], 'https://example.org/api');
assert.deepEqual(byName('Chiama API').validationErrors, [], 'InvokeHTTP valido con URL');
assert.equal(byName('Chiama API').scheduling.period, '0 30 8 ? * MON-FRI');
assert.equal(byName('Chiama API').scheduling.concurrentTasks, 2);
assert.ok(byName('Nuovo passo'), 'processor inserito');
const inner = Object.values(check.children)[0];
assert.deepEqual(inner.components.filter((c) => c.kind === 'processor').map((c) => c.name), ['Arricchisci']);
for (const c of [...check.components, ...inner.components]) {
  if (c.kind !== 'processor') continue;
  console.log(`  ${c.validationErrors.length ? 'INVALID' : 'VALID  '} ${c.name}  ${c.validationErrors.join(' | ').slice(0, 120)}`);
}

// ---- 5. un processor in esecuzione blocca le modifiche che lo riguardano
const genId = e.bindings[e.chain[0].uid];
const runStatus = async (state: string) => {
  const cur = await api.get(`/processors/${genId}`);
  await api.put(`/processors/${genId}/run-status`, { revision: { ...cur.revision, clientId }, state });
};
await runStatus('RUNNING');
try {
  setProp(e.chain[0] as ProcessorNode, 'File Size', '1 KB');
  const p = await sync(e, 'con Genera in esecuzione');
  assert.ok(p.blockers.some((x) => x.includes('Genera')), 'blocco atteso');
} finally {
  await runStatus('STOPPED');
}
// La coda dopo Genera può essersi riempita: la svuoto prima di continuare.
await drainGroup(e.target!.groupId);
await new Promise((r) => setTimeout(r, 1000));
await apply(e, 'dopo lo stop');

// ---- 5b. Boring stuff: servizi collegati e attivati, parametri, code
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const conv = node('ConvertRecord', 'Converti');
e.lanes.push({ uid: 'lane-json', chain: [node('GenerateFlowFile', 'Sorgente JSON'), conv] });
const linked = autoLink(e, catalog, (await fetchBoring(api, e.target!.groupId)).services);
console.log('\nservizi creati:', linked.created, 'ambigui:', linked.ambiguous);
assert.deepEqual(linked.created.sort(), ['JsonRecordSetWriter', 'JsonTreeReader']);
const writer = e.services.find((s) => s.name === 'JsonRecordSetWriter')!;
const prettyKey = catalog.service(writer.ref)!.propertyDescriptors.find((p) => p.displayName === 'Pretty Print JSON')!.name;
setProp(writer, prettyKey, 'true');
e.parameters.contextName = 'StraNiFi demo parametri';
const httpNode = e.chain[1] as ProcessorNode;
parametrize(e, httpNode, urlKey, 'api.url', false);
e.parameters.params.push({ name: 'da.togliere', value: 'x', sensitive: false, touched: true });
e.queues.defaults = { objectThreshold: 5000, prioritizers: ['org.apache.nifi.prioritizer.OldestFlowFileFirstPrioritizer'] };
await apply(e, 'boring stuff');
await expectNoop(e, 'boring stuff, di nuovo');

const pollValid = async (name: string) => {
  for (let i = 0; i < 20; i++) {
    const s = await fetchSnapshot(api, e.target!.groupId);
    const p = s.components.find((c) => c.name === name) as any;
    if (p && !p.validationErrors.length) return p;
    await wait(500);
  }
  const s = await fetchSnapshot(api, e.target!.groupId);
  return s.components.find((c) => c.name === name) as any;
};
const boringNow = await fetchBoring(api, e.target!.groupId);
const own = boringNow.services.filter((s) => s.groupId === e.target!.groupId);
console.log('servizi su NiFi:', own.map((s) => `${s.name} ${s.state}`));
assert.equal(own.length, 2);
assert.ok(own.every((s) => s.state === 'ENABLED' || s.state === 'ENABLING'), 'servizi attivati');
assert.equal(own.find((s) => s.name === 'JsonRecordSetWriter')!.properties[prettyKey], 'true');
assert.deepEqual((await pollValid('Converti')).validationErrors, [], 'ConvertRecord valido con i servizi');
const httpNow = await pollValid('Chiama API');
assert.equal(httpNow.properties[urlKey], '#{api.url}');
assert.deepEqual(httpNow.validationErrors, [], 'InvokeHTTP valido con il parametro');
assert.equal(boringNow.parameterContext?.name, 'StraNiFi demo parametri');
assert.deepEqual(boringNow.parameterContext!.params.map((p) => p.name).sort(), ['api.url', 'da.togliere']);
const connsNow = allSnapshots(await fetchSnapshot(api, e.target!.groupId)).flatMap((s) => s.connections);
assert.ok(connsNow.every((c) => c.settings.objectThreshold === 5000), 'back pressure su tutte le code');

// reimport: servizi e parametri tornano nella bozza, nessuna differenza
const re = importSnapshot(await fetchSnapshot(api, e.target!.groupId), catalog, { nifiVersion: version, boring: await fetchBoring(api, e.target!.groupId) });
assert.equal(re.draft.services.length, 2);
assert.equal(re.draft.parameters.params.length, 2);
await expectNoop(re.draft, 'reimport con servizi e parametri');

// modifica di un servizio attivo (si disattiva, si modifica, si riattiva) e dei parametri
const r = re.draft;
const w2 = r.services.find((s) => s.name === 'JsonRecordSetWriter')!;
setProp(w2, prettyKey, 'false');
w2.name = 'Scrittore JSON';
const pu = r.parameters.params.find((p) => p.name === 'api.url')!;
pu.value = 'https://example.org/v2';
pu.touched = true;
removeParam(r, 'da.togliere');
r.queues.overrides[Object.keys(r.bindings).find((k) => k.startsWith('conn:'))!] = { objectThreshold: 123 };
await apply(r, 'modifica servizio e parametri');
await expectNoop(r, 'dopo la modifica di servizio e parametri');
const b2 = await fetchBoring(api, r.target!.groupId);
const w2now = b2.services.find((s) => s.name === 'Scrittore JSON')!;
assert.equal(w2now.properties[prettyKey], 'false');
await wait(1000);
assert.equal((await fetchBoring(api, r.target!.groupId)).services.find((s) => s.name === 'Scrittore JSON')!.state, 'ENABLED', 'riattivato');
assert.deepEqual(b2.parameterContext!.params.map((p) => [p.name, p.value]), [['api.url', 'https://example.org/v2']]);

// via il ramo con ConvertRecord e i suoi servizi: i servizi spariscono da NiFi
const lane = r.lanes.find((l) => l.chain.some((n) => n.name === 'Converti'))!;
for (const n of [...lane.chain]) removeNode(r, n.uid);
for (const s of [...r.services]) removeService(r, s.uid);
await drainGroup(r.target!.groupId);
await wait(1000);
await apply(r, 'tolti servizi');
const b3 = await fetchBoring(api, r.target!.groupId);
assert.equal(b3.services.filter((s) => s.groupId === r.target!.groupId).length, 0, 'servizi eliminati');
await expectNoop(r, 'dopo aver tolto i servizi');

// ---- 5c. stessa relationship verso più destinazioni, poi "Riallinea"
{
  const src = processorsInOrder(r).find((n) => relsOf(n, catalog).includes('success') && n.mainRels.includes('success'))!;
  addCopyBranch(src, 'success').chain.push(node('LogAttribute', 'Copia di success'));
  await apply(r, 'uscita in più');
  const pid = r.bindings[src.uid];
  const flowNow = (await api.get(`/flow/process-groups/${r.target!.groupId}`)).processGroupFlow.flow;
  const outs = flowNow.connections.filter((c: any) => c.component.source.id === pid && c.component.selectedRelationships.includes('success'));
  console.log(`  "${src.name}" success → ${outs.length} connessioni`);
  assert.ok(outs.length >= 2, 'success verso due destinazioni');
  await expectNoop(r, 'dopo uscita in più');
  const cur = await api.get(`/processors/${pid}`);
  await api.put(`/processors/${pid}`, { revision: cur.revision, component: { id: pid, position: { x: cur.component.position.x + 777, y: cur.component.position.y + 333 } } });
  const rl = await prepareRelayout(api, r, plan(r));
  console.log(`  riallinea: ${rl.count} spostamenti`);
  assert.ok(rl.count >= 1);
  await rl.run();
  assert.equal((await prepareRelayout(api, r, plan(r))).count, 0, 'già in ordine dopo il riallineamento');

  // Un processor che non è nella bozza, messo in mezzo a una coda: dopo "Riallinea" la coda gli gira intorno.
  const gidR = r.target!.groupId;
  const rectsOf = async () => {
    const sn = await fetchSnapshot(api, gidR);
    const rects = new Map(sn.components.map((c) => [c.id, { x: c.position.x, y: c.position.y, ...DIM[c.kind] }]));
    return { sn, rects };
  };
  const crossing = async () => {
    const { sn, rects } = await rectsOf();
    const ids = new Set(Object.values(r.bindings));
    const bad: string[] = [];
    for (const c of sn.connections) {
      if (!ids.has(c.id) || c.source.id === c.destination.id) continue;
      const end = (e: typeof c.source) => rects.get(e.groupId === gidR ? e.id : e.groupId)!;
      const a = end(c.source);
      const b = end(c.destination);
      const others = [...rects.values()].filter((x) => x !== a && x !== b);
      if (lineHits(a, b, c.bends, others)) bad.push(`${c.source.id} -> ${c.destination.id}`);
    }
    return bad;
  };
  const before = await crossing();
  console.log('  code che passano sopra a qualcosa, prima:', before.length);
  const { sn: snR, rects: rR } = await rectsOf();
  const straight = snR.connections.find((c) => Object.values(r.bindings).includes(c.id) && !c.bends.length && c.source.groupId === gidR && c.destination.groupId === gidR && c.source.id !== c.destination.id)!;
  const ra = rR.get(straight.source.id)!;
  const rb = rR.get(straight.destination.id)!;
  const mid = { x: (ra.x + ra.w / 2 + rb.x + rb.w / 2) / 2 - DIM.processor.w / 2, y: (ra.y + ra.h / 2 + rb.y + rb.h / 2) / 2 - DIM.processor.h / 2 };
  const ua = catalog.processors.find((p) => p.shortName === 'UpdateAttribute')!;
  const intruder = await api.post(`/process-groups/${gidR}/processors`, { revision: api.revision(), component: { type: ua.type, bundle: ua.bundle, name: 'Intruso', position: mid } });
  assert.ok((await crossing()).length > before.length, "l'intruso sta sopra una coda");
  const rl2 = await prepareRelayout(api, r, plan(r));
  console.log(`  riallinea con l'intruso: ${rl2.count} spostamenti`);
  await rl2.run();
  const after = await crossing();
  console.log('  code che passano sopra a qualcosa, dopo:', after);
  assert.deepEqual(after, [], 'nessuna coda passa sopra a un componente');
  await api.deleteComponent(`/processors/${intruder.id}`);
}

// ---- 5d. gestore a tappe: UpdateAttribute uno per processor → PutFile a gruppi (A, B) → LogAttribute uno per tutti
{
  const h = defaultDraft();
  h.name = 'StraNiFi gestori';
  const ps = ['P1', 'P2', 'P3', 'P4'].map((n) => node('PutFile', n));
  h.chain = [node('GenerateFlowFile', 'Sorgente'), ...ps];
  h.endOfChain = 'terminate';
  const ref = (short: string) => {
    const def = catalog.processors.find((p) => p.shortName === short)!;
    return { type: def.type, bundle: def.bundle };
  };
  h.sinks[0].stages = [
    { id: 's1', grouping: 'individual', handler: { kind: 'processor', ref: ref('UpdateAttribute'), properties: { 'errore.da': '{{processor}}' } } },
    {
      id: 's2',
      name: 'Scrivi errori',
      grouping: 'custom',
      groups: [{ id: 'ga', name: 'A' }, { id: 'gb', name: 'B' }],
      assign: { [ps[2].uid]: 'gb', [ps[3].uid]: 'gb' },
      handler: { kind: 'processor', ref: ref('PutFile'), properties: { Directory: '/tmp/errori/{{group}}' } },
    },
    { id: 's3', name: 'Log errori', grouping: 'shared', handler: { kind: 'processor', ref: ref('LogAttribute'), properties: {} } },
  ];
  await apply(h, 'gestore a tappe');
  const flowH = (await api.get(`/flow/process-groups/${h.target!.groupId}`)).processGroupFlow.flow;
  const names = flowH.processors.map((p: any) => p.component.name).sort();
  console.log('  componenti:', names.join(', '));
  for (const n of ['Errori · P1', 'Errori · P4', 'Scrivi errori · A', 'Scrivi errori · B', 'Log errori']) assert.ok(names.includes(n), n);
  const ua = flowH.processors.find((p: any) => p.component.name === 'Errori · P1');
  assert.equal(ua.component.config.properties['errore.da'], 'P1');
  assert.deepEqual(ua.component.config.autoTerminatedRelationships ?? [], [], 'success passa alla tappa dopo');
  await expectNoop(h, 'gestore a tappe, di nuovo');
  // da NiFi torna lo stesso gestore
  const hi = importSnapshot(await fetchSnapshot(api, h.target!.groupId), catalog, { nifiVersion: version });
  console.log('  import, avvisi:', hi.warnings);
  assert.equal(hi.draft.sinks.length, 1);
  assert.deepEqual(hi.draft.sinks[0].stages.map((x) => x.grouping), ['individual', 'custom', 'shared']);
  await expectNoop(hi.draft, 'gestore a tappe importato');
  // P2 passa al gruppo B: cambia solo una connessione
  const st2 = hi.draft.sinks[0].stages[1];
  const p2 = processorsInOrder(hi.draft).find((n) => n.name === 'P2')!;
  const gb = st2.groups!.find((g) => g.name === 'B')!;
  st2.assign![p2.uid] = gb.id;
  const pc = await sync(hi.draft, 'P2 nel gruppo B');
  assert.ok(pc.ops.length === 2 && pc.ops.every((o) => o.label.startsWith('Connessione')), 'si sposta solo un collegamento');
  await apply(hi.draft, 'P2 nel gruppo B');
  await expectNoop(hi.draft, 'dopo lo spostamento');
}

// ---- 5e. processor esistenti spostati in un nuovo process group (e fuori di nuovo) senza ricrearli
{
  const m = defaultDraft();
  m.name = 'StraNiFi sposta';
  const a = node('UpdateAttribute', 'Primo');
  const b = node('UpdateAttribute', 'Secondo');
  const c2 = node('LogAttribute', 'Terzo');
  m.chain = [node('GenerateFlowFile', 'Sorgente'), a, b, c2];
  await apply(m, 'sposta: creazione');
  const ids = { a: m.bindings[a.uid], b: m.bindings[b.uid] };
  setProp(a, 'segreto', 'resta');
  await apply(m, 'sposta: una property');
  assert.equal(groupNodes(m, [a.uid, b.uid], 'Dentro'), undefined);
  const p = await sync(m, 'sposta: dentro un gruppo nuovo');
  assert.deepEqual(p.blockers, []);
  assert.ok(!p.ops.some((o) => o.kind === 'create' && !o.label.startsWith('Connessione') && /Primo|Secondo/.test(o.label)), 'niente ricreato');
  assert.ok(p.ops.some((o) => o.kind === 'update' && o.label.startsWith('Primo') && /spostato/.test(o.detail ?? '')));
  await apply(m, 'sposta: applico');
  assert.equal(m.bindings[a.uid], ids.a, 'stesso processor');
  assert.equal(m.bindings[b.uid], ids.b, 'stesso processor');
  const inside = (await api.get(`/processors/${ids.a}`)).component;
  const groupUid = m.chain[1].uid;
  assert.equal(inside.parentGroupId, m.bindings[groupUid], 'ora sta nel gruppo nuovo');
  assert.equal(inside.config.properties.segreto, 'resta');
  await expectNoop(m, 'sposta: di nuovo');
  const back = importSnapshot(await fetchSnapshot(api, m.target!.groupId), catalog, { nifiVersion: version });
  await expectNoop(back.draft, 'sposta: reimportato');
  // e fuori di nuovo
  const { ungroup } = await import('../../src/model/structure.ts');
  ungroup(m, groupUid);
  await apply(m, 'sposta: fuori dal gruppo');
  assert.equal(m.bindings[a.uid], ids.a);
  assert.equal((await api.get(`/processors/${ids.a}`)).component.parentGroupId, m.target!.groupId);
  await expectNoop(m, 'sposta: fuori, di nuovo');
}

// ---- 5f. process group con più porte di ingresso e di uscita
{
  const m = defaultDraft();
  m.name = 'StraNiFi porte';
  const a = node('UpdateAttribute', 'Principale');
  m.chain = [node('GenerateFlowFile', 'Sorgente A'), a, node('LogAttribute', 'Dopo')];
  assert.equal(groupNodes(m, [a.uid], 'Multi'), undefined);
  const g = m.chain[1];
  assert.ok(g.kind === 'group');
  const side = node('UpdateAttribute', 'Laterale');
  side.mainRels = [];
  g.outs = [{ uid: 'x-scarti', name: 'scarti' }];
  side.overrides.success = { kind: 'link', uid: 'x-scarti' };
  g.lanes.push({ uid: 'l-secondo', port: 'secondo', chain: [side] });
  const gen2 = node('GenerateFlowFile', 'Sorgente B');
  gen2.mainRels = [];
  gen2.overrides.success = { kind: 'link', uid: 'l-secondo' };
  const log = node('LogAttribute', 'Scarti');
  g.outs[0].goto = log.uid;
  m.lanes.push({ uid: 'lb', chain: [gen2] }, { uid: 'lc', chain: [log] });
  await apply(m, 'porte: creazione');
  await expectNoop(m, 'porte: di nuovo');
  const inner = await fetchSnapshot(api, m.bindings[g.uid]);
  const names = (kind: string) => inner.components.filter((c) => c.kind === kind).map((c) => c.name).sort();
  assert.deepEqual(names('input-port'), ['in', 'secondo']);
  assert.deepEqual(names('output-port'), ['out', 'scarti']);
  const back = importSnapshot(await fetchSnapshot(api, m.target!.groupId), catalog, { nifiVersion: version });
  assert.ok(!back.warnings.some((w) => /porte|porta/.test(w)), back.warnings.join(' | '));
  const g2 = back.draft.chain.find((n) => n.kind === 'group');
  assert.ok(g2 && g2.kind === 'group');
  assert.deepEqual(g2.lanes.map((l) => l.port), ['secondo']);
  assert.deepEqual(g2.outs?.map((x) => x.name), ['scarti']);
  await expectNoop(back.draft, 'porte: reimportato');
  // una porta di uscita nuova sul gruppo importato, collegata al LogAttribute "Dopo"
  const dopo = back.draft.chain.find((n) => n.name === 'Dopo')!;
  (g2.outs ??= []).push({ uid: 'x-nuova', name: 'nuova', goto: dopo.uid });
  await apply(back.draft, 'porte: porta di uscita nuova');
  const inner2 = await fetchSnapshot(api, back.draft.bindings[g2.uid]);
  assert.ok(inner2.components.some((c) => c.kind === 'output-port' && c.name === 'nuova'));
  await expectNoop(back.draft, 'porte: nuova, di nuovo');
}

// ---- 5g. Boring: variabili (1.x), servizio di un gruppo superiore modificato dalla bozza, servizi del controller
if (parseInt(version, 10) < 2) {
  const v = defaultDraft();
  v.name = 'StraNiFi variabili';
  const ua = node('UpdateAttribute', 'Usa variabile');
  setProp(ua, 'saluto', '${saluto}');
  v.chain = [node('GenerateFlowFile', 'Sorgente'), ua];
  v.variables = { vars: [{ name: 'saluto', value: 'ciao', touched: true }], removed: [] };
  await apply(v, 'variabili: creazione');
  const reg = async () =>
    Object.fromEntries(
      (await api.get(`/process-groups/${v.target!.groupId}/variable-registry`)).variableRegistry.variables.map((x: any) => [x.variable.name, x.variable.value]),
    );
  assert.deepEqual(await reg(), { saluto: 'ciao' });
  await expectNoop(v, 'variabili: di nuovo');
  const back = importSnapshot(await fetchSnapshot(api, v.target!.groupId), catalog, { nifiVersion: version, boring: await fetchBoring(api, v.target!.groupId) });
  assert.deepEqual(back.draft.variables?.vars.map((x) => [x.name, x.value]), [['saluto', 'ciao']]);
  await expectNoop(back.draft, 'variabili: reimportato');
  v.variables.vars[0].value = 'buongiorno';
  v.variables.vars[0].touched = true;
  v.variables.vars.push({ name: 'altra', value: '1', touched: true });
  await apply(v, 'variabili: modifica e aggiunta');
  assert.deepEqual(await reg(), { saluto: 'buongiorno', altra: '1' });
  v.variables.vars = v.variables.vars.filter((x) => x.name !== 'altra');
  v.variables.removed.push('altra');
  await apply(v, 'variabili: tolta');
  assert.deepEqual(await reg(), { saluto: 'buongiorno' });
}
{
  // Gruppo "superiore" con un servizio, creato via API; il flusso nasce dentro di lui.
  const parent = await api.post(`/process-groups/${root}/process-groups`, { revision: api.revision(), component: { name: 'StraNiFi eredita', position: { x: 0, y: 3000 } } });
  const reader = catalog.services.find((x) => x.shortName === 'JsonTreeReader')!;
  const svc = await api.post(`/process-groups/${parent.id}/controller-services`, {
    revision: api.revision(),
    component: { name: 'Lettore comune', type: reader.type, bundle: reader.bundle },
  });
  const f = defaultDraft();
  f.name = 'Figlio';
  f.chain = [node('GenerateFlowFile', 'Sorgente')];
  const ctxIn = { parentGroupId: parent.id, nifiVersion: version };
  const go = async (label: string) => {
    const p = await prepareSync(api, f, plan(f), ctxIn);
    console.log(`[${label}] ${p.ops.length} operazioni`);
    for (const o of p.ops) console.log(`  ${o.kind.padEnd(6)} ${o.label}${o.detail ? '  — ' + o.detail : ''}`);
    return p;
  };
  const created = await (await go('eredita: creazione')).execute();
  assert.equal(created.error, undefined, created.error);
  f.bindings = created.bindings;
  f.target = created.target;
  markDelivered(f);
  const visible = (await fetchBoring(api, f.target!.groupId)).services.find((x) => x.id === svc.id)!;
  assert.ok(visible, 'il servizio del gruppo superiore si vede dal flusso');
  const node2 = serviceNodeFromSnap(f, visible, catalog, 'StraNiFi eredita');
  f.services.push(node2);
  assert.deepEqual((await go('eredita: aggiunto alla bozza')).ops, [], 'aggiungerlo non cambia niente');
  const dateKey = reader.propertyDescriptors.find((d) => d.displayName === 'Date Format')!.name;
  setProp(node2, dateKey, 'yyyy-MM-dd');
  const p = await go('eredita: modifica');
  assert.equal(p.ops.length, 1);
  assert.match(p.ops[0].label, /del gruppo "StraNiFi eredita"/);
  const out = await p.execute();
  assert.equal(out.error, undefined, out.error);
  f.bindings = out.bindings;
  markDelivered(f);
  assert.equal((await api.get(`/controller-services/${svc.id}`)).component.properties[dateKey], 'yyyy-MM-dd');
  assert.deepEqual((await go('eredita: di nuovo')).ops, []);
  detachService(f, node2.uid);
  assert.deepEqual((await go('eredita: tolto dalla bozza')).ops, [], 'togliere un servizio ereditato non lo elimina');
  assert.ok((await api.get(`/controller-services/${svc.id}`)).component, 'ancora su NiFi');
}
{
  // Servizi a livello di controller: crea, modifica, attiva, disattiva, elimina.
  const before = (await fetchControllerServices(api)).length;
  const reader = catalog.services.find((x) => x.shortName === 'JsonTreeReader')!;
  const id = await createControllerService(api, { type: reader.type, bundle: reader.bundle }, 'StraNiFi controller test');
  try {
    assert.equal((await fetchControllerServices(api)).length, before + 1);
    const dateKey = reader.propertyDescriptors.find((d) => d.displayName === 'Date Format')!.name;
    assert.equal(await switchServiceNow(api, id, true), undefined, 'attivato');
    await updateServiceNow(api, id, { properties: { [dateKey]: 'dd/MM/yyyy' } });
    const now = (await api.get(`/controller-services/${id}`)).component;
    assert.equal(now.properties[dateKey], 'dd/MM/yyyy');
    assert.equal(now.state, 'ENABLED', 'riattivato dopo la modifica');
    assert.equal(await switchServiceNow(api, id, false), undefined);
    console.log('[controller] servizio creato, modificato da attivo, disattivato');
  } finally {
    await deleteServiceNow(api, id);
  }
  assert.equal((await fetchControllerServices(api)).length, before);
}

// ---- 6. rollback in creazione
const bad = defaultDraft();
bad.name = 'StraNiFi rollback';
bad.chain = [node('GenerateFlowFile', 'G'), node('UpdateAttribute', 'U')];
const badPlan = plan(bad);
badPlan.components.push({ key: 'non-collegabile', scope: '', kind: 'group', name: 'x', position: { x: 0, y: 0 } });
badPlan.connections[0].to = 'non-collegabile';
const before = (await api.get(`/flow/process-groups/${root}`)).processGroupFlow.flow.processGroups.length;
const out = await (await prepareSync(api, bad, badPlan, ctx)).execute();
assert.ok(out.error, 'errore atteso');
const after = (await api.get(`/flow/process-groups/${root}`)).processGroupFlow.flow.processGroups.length;
assert.equal(after, before, 'il rollback deve rimuovere tutto');
console.log('\nrollback ok\nTUTTO OK');
