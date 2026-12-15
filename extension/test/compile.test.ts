import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile, type Plan } from '../src/model/compile.ts';
import {
  defaultDraft,
  groupNodes,
  matchPattern,
  newProcessorNode,
  newRelBranch,
  pickMainRels,
  setRelTarget,
  toggleBranchRel,
  type StructureDraft,
} from '../src/model/structure.ts';
import type { CatalogLike } from '../src/nifi/catalog.ts';

const P = 'org.apache.nifi.processors.standard.';
const defs: Record<string, { rels: string[]; input?: 'INPUT_REQUIRED' | 'INPUT_FORBIDDEN' }> = {
  GenerateFlowFile: { rels: ['success'], input: 'INPUT_FORBIDDEN' },
  InvokeHTTP: { rels: ['Original', 'Failure', 'Retry', 'No Retry', 'Response'], input: 'INPUT_ALLOWED' as any },
  RouteOnAttribute: { rels: ['unmatched'], input: 'INPUT_REQUIRED' },
  UpdateAttribute: { rels: ['success'], input: 'INPUT_REQUIRED' },
  LogAttribute: { rels: ['success'], input: 'INPUT_REQUIRED' },
  PutFile: { rels: ['success', 'failure'], input: 'INPUT_REQUIRED' },
};
const catalog: CatalogLike = {
  processor(ref) {
    const d = defs[ref.type.replace(P, '')];
    if (!d) return undefined;
    return {
      type: ref.type,
      relationships: d.rels.map((name) => ({ name })),
      inputRequirement: d.input,
      supportsDynamicRelationships: ref.type.endsWith('RouteOnAttribute'),
      bundle: { group: 'g', artifact: 'a', version: '1' },
    };
  },
};
const proc = (short: string, name = short) => newProcessorNode({ type: P + short }, defs[short].rels, name);
const comp = (plan: Plan, name: string) => plan.components.find((c) => c.name === name)!;
const conns = (plan: Plan, from: string, to: string) => {
  const f = comp(plan, from).key;
  const t = comp(plan, to).key;
  return plan.connections.filter((c) => c.from === f && c.to === t);
};

test('pattern e relationship principali', () => {
  assert.ok(matchPattern('*failure*', 'comms.failure'));
  assert.ok(matchPattern('no retry', 'No Retry'));
  assert.ok(!matchPattern('retry', 'No Retry'));
  assert.deepEqual(pickMainRels(defs.InvokeHTTP.rels), ['Response']);
  assert.deepEqual(pickMainRels(['unmatched']), ['unmatched']);
});

test('catena lineare con regole di default', () => {
  const d: StructureDraft = defaultDraft();
  d.chain = [proc('GenerateFlowFile'), proc('InvokeHTTP'), proc('PutFile')];
  const plan = compile(d, catalog);

  assert.deepEqual(plan.warnings, []);
  // allineati in verticale
  const xs = d.chain.map((n) => comp(plan, n.name).position.x);
  assert.equal(new Set(xs).size, 1);
  assert.deepEqual(conns(plan, 'GenerateFlowFile', 'InvokeHTTP')[0].rels, ['success']);
  assert.deepEqual(conns(plan, 'InvokeHTTP', 'PutFile')[0].rels, ['Response']);
  // failure e no retry finiscono nel gestore condiviso, uno solo
  const errors = plan.components.filter((c) => c.name === 'Errori');
  assert.equal(errors.length, 1);
  assert.deepEqual(conns(plan, 'InvokeHTTP', 'Errori')[0].rels, ['Failure', 'No Retry']);
  assert.deepEqual(conns(plan, 'PutFile', 'Errori')[0].rels, ['failure']);
  assert.deepEqual(errors[0].autoTerminate, ['success']);
  // retry in loop su se stesso, con le pieghe
  const loop = conns(plan, 'InvokeHTTP', 'InvokeHTTP')[0];
  assert.deepEqual(loop.rels, ['Retry']);
  assert.equal(loop.bends.length, 2);
  // original terminato
  assert.deepEqual(comp(plan, 'InvokeHTTP').autoTerminate, ['Original']);
  // fine catena: funnel dopo PutFile
  assert.deepEqual(conns(plan, 'PutFile', 'fine')[0].rels, ['success']);
  assert.ok(comp(plan, 'fine').position.y > comp(plan, 'PutFile').position.y);
  // gestore condiviso a sinistra
  assert.ok(comp(plan, 'Errori').position.x < comp(plan, 'PutFile').position.x);
});

test('gestore individuale con segnaposto', () => {
  const d = defaultDraft();
  d.sinks.push({
    id: 'mark',
    name: 'Marca errore',
    stages: [{ id: 's1', grouping: 'individual', handler: { kind: 'processor', ref: { type: P + 'UpdateAttribute' }, properties: { 'failed.at': '{{processor}}/{{relationship}}' } } }],
  });
  d.rules[0].action = { kind: 'sink', sinkId: 'mark' };
  d.chain = [proc('GenerateFlowFile'), proc('PutFile', 'Scrivi'), proc('PutFile', 'Scrivi ancora')];
  const plan = compile(d, catalog);
  const a = comp(plan, 'Marca errore · Scrivi');
  const b = comp(plan, 'Marca errore · Scrivi ancora');
  assert.equal(a.properties!['failed.at'], 'Scrivi/failure');
  assert.equal(a.position.y, comp(plan, 'Scrivi').position.y); // stessa riga
  assert.ok(a.position.x < comp(plan, 'Scrivi').position.x);
  assert.notEqual(a.key, b.key);
  // niente gestore condiviso "Errori" perché failure va al gestore individuale
  assert.equal(plan.components.filter((c) => c.name === 'Errori').length, 0);
});

test('rami: RouteOnAttribute con relationship dinamica', () => {
  const d = defaultDraft();
  const route = proc('RouteOnAttribute', 'Smista');
  route.extraRels.push('json');
  setRelTarget(route, 'json', { kind: 'branch', branchUid: 'new' });
  route.branches[0].chain.push(proc('UpdateAttribute', 'Ramo JSON'));
  d.chain = [proc('GenerateFlowFile'), route, proc('LogAttribute', 'Dopo')];
  const plan = compile(d, catalog);

  assert.deepEqual(conns(plan, 'Smista', 'Dopo')[0].rels, ['unmatched']);
  const toBranch = conns(plan, 'Smista', 'Ramo JSON')[0];
  assert.deepEqual(toBranch.rels, ['json']);
  // a due: il seguito a sinistra e il ramo a destra, sulla riga sotto, con Smista al centro sopra di loro
  assert.equal(toBranch.bends.length, 0);
  const [s, dopo, ramo] = ['Smista', 'Dopo', 'Ramo JSON'].map((n) => comp(plan, n));
  assert.equal(ramo.position.y, dopo.position.y, 'i due figli sulla stessa riga');
  assert.ok(dopo.position.y > s.position.y, 'sotto al padre');
  assert.ok(dopo.position.x < ramo.position.x, 'il seguito a sinistra, il ramo a destra');
  assert.equal(s.position.x, (dopo.position.x + ramo.position.x) / 2, 'il padre al centro');
  assert.equal(comp(plan, 'GenerateFlowFile').position.x, s.position.x, 'il tratto sopra resta dritto sul padre');
  // ogni catena ha il suo funnel di fine
  assert.equal(plan.components.filter((c) => c.name === 'fine').length, 2);
});

test('rami: una regola tolta e rimessa torna nel suo ramo; scelta dalla etichetta', () => {
  const d = defaultDraft();
  const route = proc('RouteOnAttribute', 'Smista');
  route.extraRels.push('json');
  setRelTarget(route, 'json', { kind: 'branch', branchUid: 'new' });
  route.branches[0].chain.push(proc('UpdateAttribute', 'Ramo JSON'));
  const branch = route.branches[0].uid;
  // Regola tolta in Life: il ramo resta (ha dei nodi) ma senza relationship.
  setRelTarget(route, 'json', { kind: 'rule' });
  route.extraRels = [];
  assert.deepEqual(route.branches.map((b) => b.rels), [[]]);
  // Rimessa: va nel ramo rimasto senza relationship, non in uno nuovo.
  route.extraRels.push('json');
  setRelTarget(route, 'json', newRelBranch(route));
  assert.equal(route.branches.length, 1);
  assert.deepEqual(route.branches[0].rels, ['json']);
  // Dall'etichetta del ramo: anche unmatched va lì, poi torna alla catena principale con la regola globale.
  route.mainRels = ['unmatched'];
  toggleBranchRel(route, branch, 'unmatched', true);
  assert.deepEqual(route.branches[0].rels, ['json', 'unmatched']);
  assert.deepEqual(route.mainRels, []);
  toggleBranchRel(route, branch, 'unmatched', false);
  assert.deepEqual(route.branches[0].rels, ['json']);
  d.chain = [proc('GenerateFlowFile'), route];
  assert.deepEqual(conns(compile(d, catalog), 'Smista', 'Ramo JSON')[0].rels, ['json']);
});

test('ramo vuoto: funnel creato al posto del +', () => {
  const d = defaultDraft();
  const route = proc('RouteOnAttribute', 'Smista');
  route.extraRels.push('json');
  setRelTarget(route, 'json', { kind: 'branch', branchUid: 'new' });
  d.chain = [proc('GenerateFlowFile'), route];
  const plan = compile(d, catalog);
  const keys = new Set(plan.components.map((c) => c.key));
  for (const c of plan.connections) {
    assert.ok(keys.has(c.from), `manca ${c.from}`);
    assert.ok(keys.has(c.to), `manca ${c.to}`);
  }
  assert.equal(plan.components.filter((c) => c.kind === 'funnel').length, 2);
});

test('process group con porte gestite', () => {
  const d = defaultDraft();
  const a = proc('UpdateAttribute', 'A');
  const b = proc('UpdateAttribute', 'B');
  d.chain = [proc('GenerateFlowFile'), a, b, proc('PutFile')];
  assert.equal(groupNodes(d, [a.uid, b.uid], 'Arricchimento'), undefined);
  const plan = compile(d, catalog);

  const group = comp(plan, 'Arricchimento');
  assert.equal(group.kind, 'group');
  const inPort = plan.components.find((c) => c.kind === 'input-port')!;
  const outPort = plan.components.find((c) => c.kind === 'output-port')!;
  assert.equal(inPort.scope, group.key);
  assert.equal(outPort.scope, group.key);
  // fuori: Generate -> porta in (connessione nello scope esterno)
  const intoGroup = plan.connections.find((c) => c.to === inPort.key)!;
  assert.equal(intoGroup.scope, '');
  assert.deepEqual(intoGroup.rels, ['success']);
  // dentro: in -> A -> B -> out
  assert.ok(plan.connections.find((c) => c.from === inPort.key && c.to === a.uid && c.scope === group.key));
  assert.ok(plan.connections.find((c) => c.from === b.uid && c.to === outPort.key));
  // fuori: out -> PutFile
  assert.ok(plan.connections.find((c) => c.from === outPort.key && c.scope === ''));
  // il gruppo viene prima dei suoi componenti (per apply)
  const order = plan.components.map((c) => c.key);
  assert.ok(order.indexOf(group.key) < order.indexOf(a.uid));
  // B non ha failure: nessun gestore dentro il gruppo; il gruppo non si porta dietro quello esterno
  assert.equal(plan.components.filter((c) => c.scope === group.key && c.name === 'Errori').length, 0);
});

test('avvisi: input vietato e bozza vuota', () => {
  const d = defaultDraft();
  d.chain = [proc('UpdateAttribute'), proc('GenerateFlowFile')];
  const w = compile(d, catalog).warnings.join('\n');
  assert.match(w, /UpdateAttribute" ha bisogno di un ingresso/);
  assert.match(w, /GenerateFlowFile" non accetta flowfile/);
  assert.match(compile(defaultDraft(), catalog).warnings.join(), /vuota/);
});

test('fine catena: terminate', () => {
  const d = defaultDraft();
  d.endOfChain = 'terminate';
  d.chain = [proc('GenerateFlowFile')];
  const plan = compile(d, catalog);
  assert.deepEqual(comp(plan, 'GenerateFlowFile').autoTerminate, ['success']);
  assert.equal(plan.components.length, 1);
});

test('le code girano al largo: nessuna passa sopra a un altro componente', async () => {
  const { lineHits } = await import('../src/model/route.ts');
  const { DIM } = await import('../src/model/compile.ts');
  const d = defaultDraft();
  // InvokeHTTP: Failure a un gestore "uno per processor" (accanto, sulla stessa riga), No Retry al gestore condiviso
  d.sinks.push({ id: 'mark', name: 'Marca', stages: [{ id: 's1', grouping: 'individual', handler: { kind: 'processor', ref: { type: P + 'UpdateAttribute' }, properties: {} } }] });
  const http = proc('InvokeHTTP');
  http.overrides.Failure = { kind: 'sink', sinkId: 'mark' };
  const a = proc('UpdateAttribute', 'A');
  const back = { uid: 'back', kind: 'funnel' as const, name: 'Torna', goto: a.uid };
  d.chain = [proc('GenerateFlowFile'), a, http, proc('PutFile', 'B'), proc('PutFile', 'C'), back];
  const plan = compile(d, catalog);
  const rect = (key: string) => {
    const c = plan.components.find((x) => x.key === key)!;
    return { x: c.position.x, y: c.position.y, ...DIM[c.kind] };
  };

  for (const c of plan.connections) {
    if (c.from === c.to) continue;
    const others = plan.components.filter((x) => x.key !== c.from && x.key !== c.to).map((x) => rect(x.key));
    assert.equal(lineHits(rect(c.from), rect(c.to), c.bends, others), 0, `${c.from} -> ${c.to}`);
  }
  // il "vai a" da Torna ad A risale la catena: gira di lato
  const up = plan.connections.find((c) => c.from === 'back' && c.to === a.uid)!;
  assert.ok(up.bends.length >= 2, 'il ritorno ad A ha le pieghe');
});

const noOverlap = async (plan: Plan) => {
  const { DIM } = await import('../src/model/compile.ts');
  const rs = plan.components.filter((c) => c.scope === '').map((c) => ({ n: c.name, x: c.position.x, y: c.position.y, ...DIM[c.kind] }));
  for (const [i, a] of rs.entries())
    for (const b of rs.slice(i + 1))
      assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `"${a.n}" e "${b.n}" si sovrappongono`);
};

/** Un RouteOnAttribute con `n` rami (uno per regola) e un processor dopo. */
const fan = (n: number) => {
  const d = defaultDraft();
  const route = proc('RouteOnAttribute', 'Smista');
  for (let k = 1; k <= n; k++) {
    route.extraRels.push(`r${k}`);
    setRelTarget(route, `r${k}`, { kind: 'branch', branchUid: 'new' });
    route.branches[k - 1].chain.push(proc('UpdateAttribute', `Ramo ${k}`));
  }
  d.chain = [proc('GenerateFlowFile'), route, proc('LogAttribute', 'Dopo')];
  return compile(d, catalog);
};

test('diramazione a tre: sinistra, centro (il seguito) e destra, il padre sopra al centro', async () => {
  const plan = fan(2);
  const [s, a, dopo, b] = ['Smista', 'Ramo 1', 'Dopo', 'Ramo 2'].map((n) => comp(plan, n));
  assert.ok(a.position.x < dopo.position.x && dopo.position.x < b.position.x, 'ordine: ramo, seguito, ramo');
  assert.equal(new Set([a, dopo, b].map((c) => c.position.y)).size, 1, 'tutti sulla stessa riga');
  assert.equal(s.position.x, dopo.position.x, 'il seguito dritto sotto al padre');
  assert.equal(s.position.x, (a.position.x + b.position.x) / 2, 'il padre al centro');
  await noOverlap(plan);
});

test('diramazione a quattro o più: i figli a ventaglio sulla riga sotto, il padre al centro', async () => {
  const plan = fan(5);
  const kids = plan.components.filter((c) => c.name.startsWith('Ramo ') || c.name === 'Dopo');
  assert.equal(kids.length, 6);
  assert.equal(new Set(kids.map((c) => c.position.y)).size, 1, 'tutti sulla stessa riga');
  const xs = kids.map((c) => c.position.x).sort((x, y) => x - y);
  assert.equal(comp(plan, 'Smista').position.x, (xs[0] + xs[xs.length - 1]) / 2, 'il padre al centro');
  assert.ok(kids.every((c) => c.position.y > comp(plan, 'Smista').position.y), 'sotto al padre');
  await noOverlap(plan);
});

const rowOfBranches = (endOfChain: StructureDraft['endOfChain']) => {
  const d = defaultDraft();
  d.endOfChain = endOfChain;
  const steps = [1, 2, 3, 4].map((i) => {
    const p = proc('PutFile', `Passo ${i}`);
    setRelTarget(p, 'failure', { kind: 'branch', branchUid: 'new' });
    p.branches[0].chain.push(proc('UpdateAttribute', `Errori ${i}`));
    return p;
  });
  d.chain = [proc('GenerateFlowFile'), ...steps];
  return compile(d, catalog);
};

test('diramazioni una dentro l\'altra: ogni ramo sotto al suo processor, niente sovrapposizioni', async () => {
  for (const end of ['terminate', 'funnel'] as const) {
    const plan = rowOfBranches(end);
    for (let i = 1; i <= 4; i++) {
      const p = comp(plan, `Passo ${i}`);
      const e = comp(plan, `Errori ${i}`);
      assert.ok(e.position.y > p.position.y, `ramo ${i} sotto al suo processor`);
      assert.ok(e.position.x >= p.position.x, `ramo ${i} a destra (o dritto sotto)`);
    }
    await noOverlap(plan);
  }
});

test('rami lunghi: il seguito e il ramo non si sovrappongono', async () => {
  const d = defaultDraft();
  const a = proc('PutFile', 'A');
  setRelTarget(a, 'failure', { kind: 'branch', branchUid: 'new' });
  a.branches[0].chain.push(proc('UpdateAttribute', 'Lungo 1'), proc('UpdateAttribute', 'Lungo 2'), proc('UpdateAttribute', 'Lungo 3'));
  const b = proc('PutFile', 'B');
  setRelTarget(b, 'failure', { kind: 'branch', branchUid: 'new' });
  b.branches[0].chain.push(proc('UpdateAttribute', 'Corto'));
  d.chain = [proc('GenerateFlowFile'), a, b];
  const plan = compile(d, catalog);
  assert.ok(comp(plan, 'Corto').position.x < comp(plan, 'Lungo 1').position.x, 'il ramo di B sta sotto al seguito di A, a sinistra del ramo di A');
  await noOverlap(plan);
});

test('porte di uscita: tutte in basso, sotto al resto del flusso', () => {
  const d = defaultDraft();
  d.ports = { in: 'in', outs: [{ uid: 'x1', name: 'errori' }, { uid: 'x2', name: 'scarti' }] };
  d.chain.push(proc('UpdateAttribute', 'Uno'), proc('UpdateAttribute', 'Due'), proc('LogAttribute', 'Tre'));
  const plan = compile(d, catalog);
  const outs = plan.components.filter((c) => c.scope === '' && c.kind === 'output-port');
  assert.equal(outs.length, 2, 'le due porte di uscita ci sono');
  const rest = plan.components.filter((c) => c.scope === '' && c.kind !== 'output-port');
  const bottom = Math.max(...rest.map((c) => c.position.y));
  for (const o of outs) assert.ok(o.position.y > bottom, `«${o.name}» sta sotto a tutto`);
  assert.equal(new Set(outs.map((o) => o.position.y)).size, 1, 'tutte sulla stessa riga');
});
