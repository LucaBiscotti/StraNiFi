import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile, connKey, type Plan } from '../src/model/compile.ts';
import { importSnapshot } from '../src/model/importer.ts';
import { sinkUsers, topology } from '../src/model/handlers.ts';
import {
  addCopyBranch,
  defaultDraft,
  groupNodes,
  newProcessorNode,
  resolveRel,
  ruleUsers,
  setRelTarget,
  type FlowNode,
  type FunnelNode,
  type ProcessorNode,
  type SinkStage,
  type StructureDraft,
} from '../src/model/structure.ts';
import type { CatalogLike } from '../src/nifi/catalog.ts';
import { DEFAULT_QUEUE, type SnapComponent, type SnapConnection, type Snapshot } from '../src/nifi/snapshot.ts';

const P = 'org.apache.nifi.processors.standard.';
const defs: Record<string, string[]> = {
  GenerateFlowFile: ['success'],
  InvokeHTTP: ['Original', 'Failure', 'Retry', 'No Retry', 'Response'],
  RouteOnAttribute: ['unmatched'],
  UpdateAttribute: ['success'],
  LogAttribute: ['success'],
  PutFile: ['success', 'failure'],
};
const catalog: CatalogLike = {
  processor(ref) {
    const rels = defs[ref.type.replace(P, '')];
    return rels ? { type: ref.type, relationships: rels.map((name) => ({ name })), supportsDynamicRelationships: false } : undefined;
  },
};
const proc = (short: string, name = short) => newProcessorNode({ type: P + short }, defs[short], name);

const TYPE: Record<string, string> = { processor: 'PROCESSOR', funnel: 'FUNNEL', 'input-port': 'INPUT_PORT', 'output-port': 'OUTPUT_PORT' };

/** Simula quello che NiFi conterrebbe dopo aver eseguito il piano. Gli id NiFi sono "id:" + chiave. */
function simulate(plan: Plan): Snapshot {
  const groups = new Map<string, Snapshot>();
  const groupId = (scope: string) => (scope === '' ? 'root' : `id:${scope}`);
  const snapOf = (scope: string) => {
    const id = groupId(scope);
    if (!groups.has(id)) groups.set(id, { groupId: id, name: scope || 'root', components: [], connections: [], children: {} });
    return groups.get(id)!;
  };
  for (const c of plan.components) {
    const s = snapOf(c.scope);
    const id = `id:${c.key}`;
    let comp: SnapComponent;
    if (c.kind === 'processor') {
      const dyn = c.ref!.type.endsWith('RouteOnAttribute') ? Object.keys(c.properties ?? {}) : [];
      const rels = [...(catalog.processor(c.ref!)?.relationships.map((r) => r.name) ?? []), ...dyn];
      comp = {
        id,
        kind: 'processor',
        name: c.name,
        type: c.ref!.type,
        properties: { ...(c.properties ?? {}) },
        relationships: rels.map((name) => ({ name, autoTerminate: (c.autoTerminate ?? []).includes(name) })),
        scheduling: { strategy: 'TIMER_DRIVEN', period: '0 sec', concurrentTasks: 1 },
        state: 'STOPPED',
        position: c.position,
        validationErrors: [],
      };
    } else comp = { id, kind: c.kind, name: c.name, position: c.position };
    s.components.push(comp);
    if (c.kind === 'group') {
      const child = snapOf(c.key);
      s.children[id] = child;
    }
  }
  const byKey = new Map(plan.components.map((c) => [c.key, c]));
  for (const p of plan.connections) {
    const from = byKey.get(p.from)!;
    const to = byKey.get(p.to)!;
    const conn: SnapConnection = {
      id: `id:${connKey(p)}`,
      source: { id: `id:${from.key}`, groupId: groupId(from.scope), type: TYPE[from.kind] },
      destination: { id: `id:${to.key}`, groupId: groupId(to.scope), type: TYPE[to.kind] },
      rels: p.rels,
      bends: p.bends,
      queued: 0,
      settings: { ...DEFAULT_QUEUE },
    };
    snapOf(p.scope).connections.push(conn);
  }
  return snapOf('');
}

/** Connessioni come coppie di id NiFi con relationship, per confrontare due piani. */
function wiring(plan: Plan, ids: (key: string) => string) {
  return plan.connections.map((c) => `${ids(c.from)} -> ${ids(c.to)} [${[...c.rels].sort().join(',')}]`).sort();
}

function roundTrip(d: StructureDraft) {
  const plan = compile(d, catalog);
  const snap = simulate(plan);
  const { draft: imported, warnings } = importSnapshot(snap, catalog, { nifiVersion: 'test' });
  const plan2 = compile(imported, catalog);
  const idOf = (key: string) => imported.bindings[key] ?? `NEW:${key}`;
  assert.deepEqual(wiring(plan2, idOf), wiring(plan, (k) => `id:${k}`), 'stesse connessioni');
  const keys2 = new Set(plan2.components.map((c) => c.key));
  const conns2 = new Set(plan2.connections.map(connKey));
  for (const k of Object.keys(imported.bindings)) {
    if (k.startsWith('conn:')) assert.ok(conns2.has(k), `connessione legata ma non nel piano: ${k}`);
    else assert.ok(keys2.has(k), `componente legato ma non nel piano: ${k}`);
  }
  assert.equal(plan2.components.length, plan.components.length, 'stessi componenti');
  // Stessi terminate per ogni processor
  for (const c of plan2.components.filter((x) => x.kind === 'processor' && !x.key.includes(':sink:'))) {
    const orig = plan.components.find((x) => `id:${x.key}` === imported.bindings[c.key])!;
    assert.deepEqual([...(c.autoTerminate ?? [])].sort(), [...(orig.autoTerminate ?? [])].sort(), c.name);
  }
  return { imported, warnings };
}

test('import: catena lineare con gestore condiviso e retry', () => {
  const d = defaultDraft();
  d.chain = [proc('GenerateFlowFile'), proc('InvokeHTTP'), proc('PutFile')];
  const { imported } = roundTrip(d);
  // il funnel di fine catena torna come nodo Funnel esplicito
  assert.deepEqual(imported.chain.map((n) => n.name), ['GenerateFlowFile', 'InvokeHTTP', 'PutFile', 'Funnel']);
  assert.ok(imported.sinks.some((s) => s.name === 'Errori'));
});

test('import: rami, gruppo con porte e ingresso aggiuntivo', () => {
  const d = defaultDraft();
  const route = proc('RouteOnAttribute', 'Smista');
  route.extraRels.push('json');
  route.properties.json = "${x:equals('1')}";
  setRelTarget(route, 'json', { kind: 'branch', branchUid: 'new' });
  route.branches[0].chain.push(proc('UpdateAttribute', 'Ramo'));
  const a = proc('UpdateAttribute', 'A');
  const b = proc('LogAttribute', 'B');
  d.chain = [proc('GenerateFlowFile'), route, a, b, proc('PutFile')];
  groupNodes(d, [a.uid, b.uid], 'Gruppo');
  d.lanes.push({ uid: 'lane1', chain: [proc('GenerateFlowFile', 'Seconda sorgente')] });
  const { imported } = roundTrip(d);
  assert.equal(imported.lanes.length, 1);
  assert.equal(imported.chain[2].kind, 'group');
});

test('gruppo con più porte: ingresso in più, uscita in più, andata e ritorno', () => {
  const d = defaultDraft();
  const a = proc('UpdateAttribute', 'A');
  d.chain = [proc('GenerateFlowFile'), a, proc('PutFile')];
  groupNodes(d, [a.uid], 'Multi');
  const g = d.chain[1];
  assert.equal(g.kind, 'group');
  if (g.kind !== 'group') return;
  // Dentro: B parte dalla porta "secondo" e va alla porta di uscita "scarti".
  const b = proc('UpdateAttribute', 'B');
  b.mainRels = [];
  g.outs = [{ uid: 'x1', name: 'scarti' }];
  b.overrides.success = { kind: 'link', uid: 'x1' };
  g.lanes.push({ uid: 'l1', port: 'secondo', chain: [b] });
  // Fuori: una seconda sorgente entra dalla porta "secondo"; "scarti" va a un LogAttribute.
  const gen2 = proc('GenerateFlowFile', 'Sorgente 2');
  gen2.mainRels = [];
  gen2.overrides.success = { kind: 'link', uid: 'l1' };
  const log = proc('LogAttribute', 'Scarti');
  g.outs[0].goto = log.uid;
  d.lanes.push({ uid: 'lane1', chain: [gen2] }, { uid: 'lane2', chain: [log] });

  const plan = compile(d, catalog);
  const ports = plan.components.filter((c) => c.kind.endsWith('-port')).map((c) => `${c.kind}:${c.name}`).sort();
  assert.deepEqual(ports, ['input-port:in', 'input-port:secondo', 'output-port:out', 'output-port:scarti']);
  const { imported, warnings } = roundTrip(d);
  assert.deepEqual(warnings, []);
  const g2 = imported.chain[1];
  assert.equal(g2.kind, 'group');
  if (g2.kind !== 'group') return;
  assert.deepEqual(g2.lanes.map((l) => l.port), ['secondo']);
  assert.deepEqual(g2.outs?.map((x) => x.name), ['scarti']);
  assert.ok(g2.outs?.[0].goto, 'la porta di uscita in più prosegue fuori');
});

test('import: flusso che si ricongiunge diventa un "vai a"', () => {
  const d = defaultDraft();
  const route = proc('RouteOnAttribute', 'Smista');
  route.extraRels.push('a');
  route.properties.a = "${x:equals('1')}";
  const after = proc('PutFile', 'Dopo');
  setRelTarget(route, 'a', { kind: 'branch', branchUid: 'new' });
  const side = proc('UpdateAttribute', 'Laterale');
  side.mainRels = [];
  side.overrides.success = { kind: 'link', uid: after.uid };
  route.branches[0].chain.push(side);
  d.chain = [proc('GenerateFlowFile'), route, after];
  const { imported } = roundTrip(d);
  const smista = imported.chain[1];
  assert.equal(smista.kind, 'processor');
});

test('import: connessione verso un componente non selezionato resta "gestita fuori"', () => {
  const d = defaultDraft();
  d.chain = [proc('GenerateFlowFile', 'G'), proc('UpdateAttribute', 'U'), proc('PutFile', 'F')];
  d.endOfChain = 'terminate';
  const snap = simulate(compile(d, catalog));
  const only = new Set(snap.components.filter((c) => c.name !== 'F' && c.name !== 'Errori').map((c) => c.id));
  const { draft: imported } = importSnapshot(snap, catalog, { nifiVersion: 't', only });
  const u = imported.chain.find((n) => n.name === 'U');
  assert.equal(u?.kind, 'processor');
  if (u?.kind === 'processor') assert.deepEqual(u.overrides.success, { kind: 'keep' });
  const plan2 = compile(imported, catalog);
  assert.ok(!plan2.components.some((c) => c.name === 'F'), 'F non entra nella bozza');
});

test('import: un gestore usato da un solo processor resta un gestore, uno solo per tutti i gruppi', () => {
  const d = defaultDraft();
  const put = proc('PutFile');
  d.chain = [proc('GenerateFlowFile'), proc('InvokeHTTP'), put];
  groupNodes(d, [put.uid], 'Scrittura');
  const { imported } = roundTrip(d);
  assert.deepEqual(imported.sinks.map((s) => s.name), ['Errori'], 'il gestore di default viene riusato');
  const sinkKeys = Object.keys(imported.bindings).filter((k) => k.includes(':sink:') && !k.startsWith('conn:'));
  assert.equal(sinkKeys.length, 2, 'legato nella radice e nel gruppo');
  assert.deepEqual(imported.chain.map((n) => n.name), ['GenerateFlowFile', 'InvokeHTTP', 'Scrittura']);
});

test('uscite in più: stessa relationship verso tre destinazioni, funnel con più uscite', () => {
  const d = defaultDraft();
  const ua = proc('UpdateAttribute', 'Prepara');
  const f: FlowNode = { uid: 'f1', kind: 'funnel', name: 'Smistamento' };
  d.chain = [proc('GenerateFlowFile'), ua, f, proc('LogAttribute', 'Dopo funnel')];
  // success di "Prepara" va avanti nella catena e in due rami in copia
  addCopyBranch(ua, 'success').chain.push(proc('PutFile', 'Copia 1'));
  addCopyBranch(ua, 'success').chain.push(proc('LogAttribute', 'Copia 2'));
  // il funnel manda tutto anche a un'altra uscita
  addCopyBranch(f as FunnelNode).chain.push(proc('UpdateAttribute', 'Dal funnel'));
  const plan = compile(d, catalog);
  const from = (k: string) => plan.connections.filter((c) => c.from === k).map((c) => c.to).sort();
  assert.equal(from(ua.uid).length, 3, 'success verso 3 destinazioni');
  assert.ok(plan.connections.filter((c) => c.from === ua.uid).every((c) => c.rels.join() === 'success'));
  assert.equal(from('f1').length, 2, 'funnel con due uscite');
  const pa = plan.components.find((c) => c.key === ua.uid)!;
  assert.deepEqual(pa.autoTerminate, [], 'success collegata, non terminata');
  assert.deepEqual(plan.warnings, []);
  // da NiFi tornano come rami in copia
  const { imported, warnings } = roundTrip(d);
  assert.deepEqual(warnings, []);
  const ua2 = imported.chain.find((n) => n.name === 'Prepara') as ProcessorNode;
  assert.equal(ua2.branches.filter((b) => b.copy).length, 2);
  const f2 = imported.chain.find((n) => n.kind === 'funnel') as FunnelNode;
  assert.equal(f2.branches?.length, 1);
});

test('una relationship in copia resta quando cambia la destinazione principale', () => {
  const ua = proc('UpdateAttribute');
  addCopyBranch(ua, 'success');
  setRelTarget(ua, 'success', { kind: 'action', action: { kind: 'terminate' } });
  assert.equal(ua.branches.length, 1);
  assert.equal(resolveRel(defaultDraft(), ua, 'success').kind, 'action');
  const d = defaultDraft();
  d.chain = [proc('GenerateFlowFile'), ua];
  const p = compile(d, catalog).components.find((c) => c.key === ua.uid)!;
  assert.deepEqual(p.autoTerminate, [], 'collegata alla copia: non va terminata');
});

test("import: le regole usano il gestore che c'è già e le scelte uguali alle regole diventano 'segue la regola'", () => {
  const d = defaultDraft();
  d.sinks[0].name = 'Errori del flusso';
  d.chain = [proc('GenerateFlowFile'), proc('InvokeHTTP'), proc('PutFile')];
  const { imported } = roundTrip(d);
  assert.equal(imported.sinks.length, 1, 'niente doppione del gestore di default');
  assert.equal(imported.sinks[0].name, 'Errori del flusso');
  const failureRule = imported.rules.find((r) => r.pattern === '*failure*')!;
  assert.deepEqual(failureRule.action, { kind: 'sink', sinkId: imported.sinks[0].id });
  const users = ruleUsers(imported, catalog).get(failureRule.id)!;
  assert.ok(users.length >= 2);
  assert.ok(users.every((u) => u.follows), 'tutti seguono la regola');
  // un processor nuovo aggiunto dopo l'import usa lo stesso gestore (stessa chiave = stesso componente su NiFi)
  imported.chain.push(proc('PutFile', 'Nuovo'));
  const plan = compile(imported, catalog);
  assert.equal(plan.components.filter((c) => c.key.includes(':sink:')).length, 1);
});

// ---------------------------------------------------------------- gestori a tappe

const UA = { type: P + 'UpdateAttribute' };
const PUT = { type: P + 'PutFile' };

/** 4 processor che scrivono; failure va al gestore "Errori" con le tappe date. */
function fourWriters(stages: (ps: ProcessorNode[]) => SinkStage[]) {
  const d = defaultDraft();
  const ps = ['P1', 'P2', 'P3', 'P4'].map((n) => proc('PutFile', n));
  d.sinks[0].stages = stages(ps);
  d.chain = [proc('GenerateFlowFile'), ...ps];
  d.endOfChain = 'terminate';
  return { d, ps };
}
const names = (plan: Plan) => plan.components.map((c) => c.name);
const linksFrom = (plan: Plan, name: string) => {
  const c = plan.components.find((x) => x.name === name)!;
  return plan.connections.filter((x) => x.from === c.key).map((x) => `${plan.components.find((y) => y.key === x.to)!.name} [${x.rels.join(',')}]`).sort();
};

test('gestore a tappe: uno per processor, poi a gruppi (2 + 2)', () => {
  const { d } = fourWriters((ps): SinkStage[] => [
    { id: 's1', grouping: 'individual', handler: { kind: 'processor', ref: UA, properties: { 'errore.da': '{{processor}}' } } },
    {
      id: 's2',
      name: 'Scrivi errori',
      grouping: 'custom',
      groups: [{ id: 'ga', name: 'A' }, { id: 'gb', name: 'B' }],
      assign: { [ps[2].uid]: 'gb', [ps[3].uid]: 'gb' },
      handler: { kind: 'processor', ref: PUT, properties: { Directory: '/errori/{{group}}' } },
    },
  ]);
  const plan = compile(d, catalog);
  assert.deepEqual(plan.warnings, []);
  for (const p of ['P1', 'P2', 'P3', 'P4']) assert.ok(names(plan).includes(`Errori · ${p}`), p);
  assert.ok(names(plan).includes('Scrivi errori · A') && names(plan).includes('Scrivi errori · B'));
  assert.equal(plan.components.filter((c) => c.handler).length, 6);
  assert.deepEqual(linksFrom(plan, 'P3'), ['Errori · P3 [failure]', 'P4 [success]']);
  assert.deepEqual(linksFrom(plan, 'Errori · P1'), ['Scrivi errori · A [success]']);
  assert.deepEqual(linksFrom(plan, 'Errori · P4'), ['Scrivi errori · B [success]']);
  const ua1 = plan.components.find((c) => c.name === 'Errori · P1')!;
  assert.equal(ua1.properties!['errore.da'], 'P1');
  assert.deepEqual(ua1.autoTerminate, [], 'success passa alla tappa dopo');
  const b = plan.components.find((c) => c.name === 'Scrivi errori · B')!;
  assert.equal(b.properties!.Directory, '/errori/B');
  assert.deepEqual([...b.autoTerminate!].sort(), ['failure', 'success'], "l'ultima tappa termina tutto");
  // la tappa "uno per processor" sta sulla riga del processor, quelle a gruppi più a sinistra
  assert.equal(ua1.position.y + 64, plan.components.find((c) => c.name === 'P1')!.position.y + 64);
  assert.ok(b.position.x < ua1.position.x);

  // da NiFi torna lo stesso gestore
  const { imported, warnings } = roundTrip(d);
  assert.deepEqual(warnings, []);
  assert.equal(imported.sinks.length, 1, JSON.stringify(imported.sinks, null, 1));
  const sk = imported.sinks[0];
  assert.equal(sk.name, 'Errori');
  assert.deepEqual(sk.stages.map((x) => x.grouping), ['individual', 'custom']);
  assert.equal((sk.stages[0].handler as any).properties['errore.da'], '{{processor}}');
  assert.equal((sk.stages[1].handler as any).properties.Directory, '/errori/{{group}}');
  assert.deepEqual(sk.stages[1].groups!.map((g) => g.name).sort(), ['A', 'B']);
});

test('gestore a tappe: uno per tutti poi uno per tutti; una tappa non separa quello che è già unito', () => {
  const { d } = fourWriters((): SinkStage[] => [
    { id: 's1', grouping: 'shared', handler: { kind: 'processor', ref: UA, properties: {} } },
    { id: 's2', name: 'Archivio', grouping: 'individual', handler: { kind: 'processor', ref: PUT, properties: {} } },
  ]);
  const plan = compile(d, catalog);
  assert.equal(plan.components.filter((c) => c.handler).length, 2, 'dopo un componente unico non si torna a uno per processor');
  assert.deepEqual(linksFrom(plan, 'Errori'), ['Archivio [success]']);
  const { imported } = roundTrip(d);
  assert.deepEqual(imported.sinks[0].stages.map((x) => x.grouping), ['shared', 'shared']);
});

test('gestore a gruppi: i gruppi si uniscono se la tappa prima li ha uniti', () => {
  const { d } = fourWriters((ps): SinkStage[] => [
    {
      id: 's1',
      grouping: 'custom',
      groups: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }],
      assign: { [ps[1].uid]: 'y', [ps[2].uid]: 'y' },
      handler: { kind: 'funnel' },
    },
    {
      id: 's2',
      name: 'Scrivi',
      grouping: 'custom',
      groups: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
      assign: { [ps[0].uid]: 'a', [ps[1].uid]: 'b', [ps[2].uid]: 'c', [ps[3].uid]: 'a' },
      handler: { kind: 'processor', ref: PUT, properties: {} },
    },
  ]);
  const users = sinkUsers(d, catalog).get('errors')!;
  const t = topology(d.sinks[0], users).scopes.get('')!;
  assert.deepEqual(t.classes[0].map((c) => c.users.length), [2, 2]);
  // P2 e P3 sono insieme nel funnel Y: anche in seconda tappa (B e C si uniscono)
  assert.deepEqual(t.classes[1].map((c) => c.suffix), ['A', 'B']);
  assert.deepEqual(t.classes[1][1].merged, ['B', 'C']);
  const plan = compile(d, catalog);
  assert.equal(plan.components.filter((c) => c.kind === 'funnel' && c.handler).length, 2);
  roundTrip(d);
});

test('import: gestori individuali tornano un gestore solo (non uno per processor)', () => {
  const { d } = fourWriters((): SinkStage[] => [{ id: 's1', grouping: 'individual', handler: { kind: 'processor', ref: { type: P + 'LogAttribute' }, properties: { 'Log prefix': '{{processor}}: ' } } }]);
  const { imported } = roundTrip(d);
  assert.equal(imported.sinks.length, 1);
  assert.equal(imported.sinks[0].stages[0].grouping, 'individual');
  assert.equal(imported.sinks[0].name, 'Errori');
  const users = ruleUsers(imported, catalog).get(imported.rules.find((r) => r.pattern === '*failure*')!.id)!;
  assert.ok(users.every((u) => u.follows), 'i processor seguono la regola');
});

test('gestore a tappe: uno per processor anche dopo (4 UpdateAttribute → 4 PutFile, sulla riga del processor)', () => {
  const { d } = fourWriters((): SinkStage[] => [
    { id: 's1', grouping: 'individual', handler: { kind: 'processor', ref: UA, properties: {} } },
    { id: 's2', name: 'Scrivi', grouping: 'individual', handler: { kind: 'processor', ref: PUT, properties: { Directory: '/e/{{processor}}' } } },
  ]);
  const plan = compile(d, catalog);
  assert.equal(plan.components.filter((c) => c.handler).length, 8);
  assert.deepEqual(linksFrom(plan, 'Errori · P2'), ['Scrivi · P2 [success]']);
  const p2 = plan.components.find((c) => c.name === 'P2')!;
  const ua = plan.components.find((c) => c.name === 'Errori · P2')!;
  const put = plan.components.find((c) => c.name === 'Scrivi · P2')!;
  assert.equal(put.position.y, ua.position.y);
  assert.ok(put.position.x < ua.position.x && ua.position.x < p2.position.x, 'in fila verso sinistra');
  assert.equal(put.properties!.Directory, '/e/P2');
  const { imported } = roundTrip(d);
  assert.deepEqual(imported.sinks[0].stages.map((x) => x.grouping), ['individual', 'individual']);
});

/** Un process group come quello di "Ingestion a blocchi": porta Input → processor in fila; i failure vanno a
 * "Errori · <processor>" (uno per processor), poi a un funnel comune e alla porta di uscita OutLog. */
function ingestionSnapshot(): Snapshot {
  const comps: SnapComponent[] = [];
  const conns: SnapConnection[] = [];
  const ep = (id: string, type: string) => ({ id, groupId: 'g', type });
  const link = (from: [string, string], to: [string, string], rels: string[]) =>
    conns.push({ id: `c${conns.length}`, source: ep(...from), destination: ep(...to), rels, bends: [], queued: 0, settings: { ...DEFAULT_QUEUE } });
  const processor = (id: string, name: string, short: string, y: number, autoTerminate: string[] = []): SnapComponent => ({
    id,
    kind: 'processor',
    name,
    type: P + short,
    properties: {},
    relationships: defs[short].map((r) => ({ name: r, autoTerminate: autoTerminate.includes(r) })),
    scheduling: { strategy: 'TIMER_DRIVEN', period: '0 sec', concurrentTasks: 1 },
    state: 'STOPPED',
    position: { x: 0, y },
    validationErrors: [],
  });
  comps.push({ id: 'in', kind: 'input-port', name: 'Input', position: { x: 0, y: -200 } });
  comps.push({ id: 'out', kind: 'output-port', name: 'OutLog', position: { x: 1200, y: 100 } });
  comps.push({ id: 'f', kind: 'funnel', name: 'Funnel', position: { x: 900, y: 100 } });
  const names = ['Leggi', 'Scrivi', 'Dividi', 'Estrai'];
  let prev: [string, string] = ['in', 'INPUT_PORT'];
  names.forEach((n, i) => {
    comps.push(processor(`p${i}`, n, 'PutFile', i * 200));
    comps.push(processor(`e${i}`, `Errori · ${n}`, 'UpdateAttribute', i * 200));
    link(prev, [`p${i}`, 'PROCESSOR'], i === 0 ? [] : ['success']);
    link([`p${i}`, 'PROCESSOR'], [`e${i}`, 'PROCESSOR'], ['failure']);
    link([`e${i}`, 'PROCESSOR'], ['f', 'FUNNEL'], ['success']);
    prev = [`p${i}`, 'PROCESSOR'];
  });
  comps.push(processor('last', 'Smista', 'LogAttribute', 800, ['success']));
  link(prev, ['last', 'PROCESSOR'], ['success']);
  link(['f', 'FUNNEL'], ['out', 'OUTPUT_PORT'], []);
  return { groupId: 'g', name: 'Ingestion', components: comps, connections: conns, children: {} };
}

test('import: porte del gruppo importato e gestore che finisce in una porta di uscita', () => {
  const snap = ingestionSnapshot();
  const { draft } = importSnapshot(snap, catalog, { nifiVersion: 'test' });

  // le porte del gruppo entrano nella bozza
  assert.equal(draft.ports?.in, 'Input');
  assert.deepEqual(draft.ports?.outs?.map((x) => x.name), ['OutLog']);
  // la catena è quella vera, senza rami: gli "Errori · …" e il funnel sono un gestore
  assert.deepEqual(draft.chain.map((n) => n.name), ['Leggi', 'Scrivi', 'Dividi', 'Estrai', 'Smista']);
  for (const n of draft.chain) assert.equal(n.kind === 'processor' ? n.branches.length : 0, 0, `${n.name} non ha rami`);
  const sink = draft.sinks.find((s) => s.name === 'Errori')!;
  assert.ok(sink, 'gestore Errori riconosciuto');
  assert.deepEqual(sink.stages.map((st) => [st.handler.kind, st.grouping]), [['processor', 'individual'], ['funnel', 'shared']]);
  assert.equal(sink.goto, draft.ports!.outs![0].uid, 'il gestore prosegue verso la porta OutLog');

  // il piano della bozza importata è esattamente quello che c'è su NiFi: tutto legato, niente da creare
  const plan = compile(draft, catalog);
  assert.equal(plan.components.length, snap.components.length, 'stessi componenti');
  for (const c of plan.components) assert.ok(draft.bindings[c.key], `componente non legato: ${c.key} (${c.name})`);
  for (const c of plan.connections) assert.ok(draft.bindings[connKey(c)], `connessione non legata: ${connKey(c)}`);
  const real = snap.connections.map((c) => `${c.source.id} -> ${c.destination.id} [${[...c.rels].sort().join(',')}]`).sort();
  assert.deepEqual(wiring(plan, (k) => draft.bindings[k]), real, 'stesse connessioni di NiFi');
});

test('import: giro completo di una bozza con porte del gruppo e gestore verso la porta', () => {
  const { draft } = importSnapshot(ingestionSnapshot(), catalog, { nifiVersion: 'test' });
  const { imported } = roundTrip(draft);
  assert.equal(imported.ports?.in, 'Input');
  assert.ok(imported.sinks.find((s) => s.name === 'Errori')?.goto);
});
