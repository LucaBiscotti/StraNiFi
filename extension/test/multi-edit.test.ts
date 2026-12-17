import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relTargetKey, setRelOnAll, sharedRels } from '../src/model/multi-edit.ts';
import { defaultDraft, newProcessorNode, type ProcessorNode } from '../src/model/structure.ts';

const RELS: Record<string, string[]> = { 'x.Http': ['Response', 'Failure', 'Retry', 'No Retry', 'Original'], 'x.Put': ['success', 'failure', 'retry'] };
const catalog = { processor: (ref: { type: string }) => ({ type: ref.type, relationships: (RELS[ref.type] ?? []).map((name) => ({ name, description: '' })), inputRequirement: 'INPUT_REQUIRED', supportsDynamicRelationships: false }) } as any;

function draft() {
  const d = defaultDraft();
  const a = newProcessorNode({ type: 'x.Http' }, RELS['x.Http'], 'A');
  const b = newProcessorNode({ type: 'x.Http' }, RELS['x.Http'], 'B');
  const c = newProcessorNode({ type: 'x.Put' }, RELS['x.Put'], 'C');
  d.chain.push(a, b, c);
  return { d, a, b, c };
}

test('relTargetKey: principale, regola globale e azioni', () => {
  const { d, a } = draft();
  assert.equal(relTargetKey(d, a, 'Response'), 'main', 'Response prosegue il flusso');
  assert.equal(relTargetKey(d, a, 'Failure'), 'rule', 'failure segue la regola globale');
  a.overrides['Retry'] = { kind: 'self' };
  assert.equal(relTargetKey(d, a, 'Retry'), 'self', 'override di riprova');
  a.overrides['Original'] = { kind: 'sink', sinkId: 'errors' };
  assert.equal(relTargetKey(d, a, 'Original'), 'sink:errors', 'override verso il gestore');
});

test('sharedRels: prima quelle di tutti, valore comune o diverso', () => {
  const { d, a, b, c } = draft();
  b.overrides['Retry'] = { kind: 'terminate' };
  const two = sharedRels(d, [a.uid, b.uid], catalog);
  assert.deepEqual(two.map((r) => [r.rel, r.count, r.key]), [
    ['Failure', 2, 'rule'],
    ['No Retry', 2, 'rule'],
    ['Original', 2, 'rule'],
    ['Response', 2, 'main'],
    ['Retry', 2, undefined],
  ], 'stesso tipo: tutte in comune, Retry diversa');
  const mixed = sharedRels(d, [a.uid, c.uid], catalog);
  assert.deepEqual(mixed, [], 'tipi diversi senza nomi uguali: nessuna in comune (i nomi distinguono le maiuscole)');
  const one = sharedRels(d, [a.uid, 'non-esiste'], catalog);
  assert.equal(one.length, 5, 'con un solo processor valido si vedono tutte le sue');
});

test('setRelOnAll: stessa destinazione su tutti quelli che hanno la relationship', () => {
  const { d, a, b, c } = draft();
  const n = setRelOnAll(d, [a.uid, b.uid, c.uid], 'Retry', 'sink:errors', catalog);
  assert.equal(n, 2, 'C non ha Retry');
  assert.deepEqual([a, b].map((p: ProcessorNode) => p.overrides['Retry']), [{ kind: 'sink', sinkId: 'errors' }, { kind: 'sink', sinkId: 'errors' }], 'verso il gestore');
  assert.equal(c.overrides['Retry'], undefined, 'C resta com\'era');
  setRelOnAll(d, [a.uid, b.uid], 'Retry', 'rule', catalog);
  assert.equal(a.overrides['Retry'], undefined, 'torna alla regola globale');
  setRelOnAll(d, [a.uid, b.uid], 'Original', 'main', catalog);
  assert.ok(a.mainRels.includes('Original') && b.mainRels.includes('Original'), 'nel flusso principale');
  assert.equal(setRelOnAll(d, [a.uid], 'Original', 'branch', catalog), 0, 'il ramo è di ogni processor: non si imposta insieme');
});
