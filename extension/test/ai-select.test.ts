import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportAi, type AiCatalog } from '../src/model/ai-format.ts';
import { applySel, includeOnly, NO_AI_SEL, onlyThese, pruneSel, selectedUids, selectionRows, type AiSel } from '../src/model/ai-select.ts';
import { defaultDraft, newGroupNode, newProcessorNode, setRelTarget, walkDraft, type FlowNode, type ProcessorNode, type StructureDraft } from '../src/model/structure.ts';

const P = 'org.apache.nifi.processors.standard.';
const proc = (short: string, name: string, rels = ['success', 'failure']) => newProcessorNode({ type: P + short }, rels, name);
const catalog: AiCatalog = { processor: () => undefined };

/** Genera → Chiama (ramo Response: Log risposta) → gruppo Trasformazioni [Trasforma, Converti] → Fine. */
function sample(): StructureDraft {
  const d = defaultDraft();
  const gen = proc('GenerateFlowFile', 'Genera', ['success']);
  const http = proc('InvokeHTTP', 'Chiama', ['Original', 'Failure', 'Response']);
  setRelTarget(http, 'Response', { kind: 'branch', branchUid: 'new' });
  http.branches[0].chain.push(proc('LogAttribute', 'Log risposta', ['success']));
  const g = newGroupNode('Trasformazioni', [proc('JoltTransformJSON', 'Trasforma'), proc('ConvertRecord', 'Converti')]);
  d.chain = [gen, http, g, proc('LogAttribute', 'Fine', ['success'])];
  return d;
}

const uidOf = (d: StructureDraft, name: string) => {
  let hit: FlowNode | undefined;
  walkDraft(d, (n) => n.name === name && (hit = n));
  return hit!.uid;
};
/** Nomi inclusi, nell'ordine della lista. */
const names = (d: StructureDraft, sel: AiSel) => {
  const inc = selectedUids(d, sel);
  return selectionRows(d)
    .filter((r) => inc.has(r.uid))
    .map((r) => r.name);
};

test('selezione nifAI: righe nell\'ordine del flusso, con rientro e gruppi', () => {
  const d = sample();
  const rows = selectionRows(d);
  assert.deepEqual(
    rows.map((r) => [r.name, r.depth]),
    [
      ['Genera', 0],
      ['Chiama', 0],
      ['Log risposta', 1],
      ['Trasformazioni', 0],
      ['Trasforma', 1],
      ['Converti', 1],
      ['Fine', 0],
    ],
  );
  assert.deepEqual(rows.find((r) => r.name === 'Converti')!.groups, ['Trasformazioni']);
  assert.deepEqual(rows.find((r) => r.name === 'Log risposta')!.parents, [], 'un ramo non è un contenitore');
});

test('selezione nifAI: senza inizio tutto, meno gli esclusi (un gruppo escluso con il suo contenuto)', () => {
  const d = sample();
  assert.equal(names(d, NO_AI_SEL).length, 7);
  const sel = applySel(NO_AI_SEL, 'exclude', uidOf(d, 'Trasformazioni'));
  assert.deepEqual(names(d, sel), ['Genera', 'Chiama', 'Log risposta', 'Fine']);
  // Un processor escluso non si porta dietro i suoi rami.
  assert.deepEqual(names(d, applySel(NO_AI_SEL, 'exclude', uidOf(d, 'Chiama'))), ['Genera', 'Log risposta', 'Trasformazioni', 'Trasforma', 'Converti', 'Fine']);
});

test('selezione nifAI: inizio, fini ed esclusi come il tratto di Autostrade', () => {
  const d = sample();
  const start = applySel(NO_AI_SEL, 'start', uidOf(d, 'Chiama'));
  assert.deepEqual(names(d, start), ['Chiama', 'Log risposta', 'Trasformazioni', 'Trasforma', 'Converti', 'Fine']);
  // Fine su un gruppo: il contenuto resta, quello che viene dopo no.
  assert.deepEqual(names(d, applySel(start, 'end', uidOf(d, 'Trasformazioni'))), ['Chiama', 'Log risposta', 'Trasformazioni', 'Trasforma', 'Converti']);
  // Fine sul processor di partenza: solo lui (i rami vengono dopo).
  assert.deepEqual(names(d, applySel(start, 'end', uidOf(d, 'Chiama'))), ['Chiama']);
  // Escluso: non ci si passa, e quello che c'è dopo non si raggiunge.
  assert.deepEqual(names(d, applySel(start, 'exclude', uidOf(d, 'Trasformazioni'))), ['Chiama', 'Log risposta']);
  // L'inizio non si esclude; un secondo clic su ▶ lo toglie.
  assert.equal(applySel(start, 'exclude', uidOf(d, 'Chiama')), start);
  assert.equal(applySel(start, 'start', uidOf(d, 'Chiama')).start, undefined);
});

test('selezione nifAI: i "vai a" portano avanti il tratto', () => {
  const d = sample();
  const log = (d.chain[1] as ProcessorNode).branches[0].chain[0] as ProcessorNode;
  log.overrides = { success: { kind: 'link', uid: uidOf(d, 'Fine') } };
  assert.deepEqual(names(d, applySel(NO_AI_SEL, 'start', log.uid)), ['Log risposta', 'Fine']);
});

test('selezione nifAI: spuntare dentro un gruppo escluso riapre solo quel componente', () => {
  const d = sample();
  const sel = includeOnly(d, applySel(NO_AI_SEL, 'exclude', uidOf(d, 'Trasformazioni')), uidOf(d, 'Converti'));
  assert.deepEqual(names(d, sel), ['Genera', 'Chiama', 'Log risposta', 'Trasformazioni', 'Converti', 'Fine']);
  // Riaprire un gruppo intero lo riporta con tutto il contenuto.
  const back = includeOnly(d, onlyThese(d, []), uidOf(d, 'Trasformazioni'));
  assert.deepEqual(names(d, back), ['Trasformazioni', 'Trasforma', 'Converti']);
});

test('selezione nifAI: solo alcuni componenti (es. la selezione del canvas)', () => {
  const d = sample();
  assert.deepEqual(names(d, onlyThese(d, [])), []);
  assert.deepEqual(names(d, onlyThese(d, [uidOf(d, 'Converti')])), ['Trasformazioni', 'Converti']);
  assert.deepEqual(names(d, onlyThese(d, [uidOf(d, 'Trasformazioni'), uidOf(d, 'Genera')])), ['Genera', 'Trasformazioni', 'Trasforma', 'Converti']);
  assert.deepEqual(names(d, onlyThese(d, [uidOf(d, 'Log risposta')])), ['Log risposta'], 'il processor del ramo non serve');
});

test('selezione nifAI: i componenti tolti dalla bozza spariscono dalla selezione', () => {
  const d = sample();
  const sel: AiSel = { start: 'via', ends: ['via', uidOf(d, 'Fine')], excluded: ['via'] };
  assert.deepEqual(pruneSel(d, sel), { start: undefined, ends: [uidOf(d, 'Fine')], excluded: [] });
});

test('selezione nifAI: nel documento i processor scelti, con il loro process group', () => {
  const d = sample();
  const inc = selectedUids(d, applySel(applySel(NO_AI_SEL, 'start', uidOf(d, 'Chiama')), 'end', uidOf(d, 'Trasformazioni')));
  const uids = selectionRows(d)
    .filter((r) => r.kind === 'processor' && inc.has(r.uid))
    .map((r) => r.uid);
  const { doc } = exportAi(d, catalog, { scope: { kind: 'processors', uids } });
  assert.deepEqual(
    doc.processors.map((p: any) => [p.name, p.group]),
    [
      ['Chiama', undefined],
      ['Log risposta', undefined],
      ['Trasforma', 'Trasformazioni'],
      ['Converti', 'Trasformazioni'],
    ],
  );
});
