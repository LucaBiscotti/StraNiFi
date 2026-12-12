import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewRename, renameOne } from '../src/model/rename.ts';

const all = [
  { uid: 'a', name: 'Invia dati' },
  { uid: 'b', name: 'Log errori' },
  { uid: 'c', name: 'Log ok' },
  { uid: 'd', name: 'Altro' },
];
const sel = (...uids: string[]) => new Set(uids);

test('renameOne: prefisso, suffisso e regex (sostituzione globale)', () => {
  assert.equal(renameOne('Invia', { kind: 'prefix', text: 'PRD_' }), 'PRD_Invia');
  assert.equal(renameOne('Invia', { kind: 'suffix', text: '_v2' }), 'Invia_v2');
  assert.equal(renameOne('a-b-c', { kind: 'regex', pattern: '-', replacement: '_' }), 'a_b_c');
  assert.equal(renameOne('Log errori', { kind: 'regex', pattern: '^Log (\\w+)$', replacement: 'Evento $1' }), 'Evento errori');
});

test('previewRename: anteprima prima/dopo solo per i selezionati', () => {
  const p = previewRename(all, sel('a', 'd'), { kind: 'prefix', text: 'X ' });
  assert.deepEqual(
    p.items.map((i) => [i.uid, i.before, i.after, i.changed]),
    [
      ['a', 'Invia dati', 'X Invia dati', true],
      ['d', 'Altro', 'X Altro', true],
    ],
  );
  assert.equal(p.canApply, true);
  assert.equal(p.duplicates, 0);
});

test('previewRename segnala il duplicato con un processor non selezionato e blocca l\'applicazione', () => {
  // "Log ok" → "Log errori" collide con il processor "Log errori" (b), che non è selezionato.
  const p = previewRename(all, sel('c'), { kind: 'regex', pattern: 'ok', replacement: 'errori' });
  assert.equal(p.items[0].duplicate, true);
  assert.equal(p.duplicates, 1);
  assert.equal(p.canApply, false);
});

test('previewRename segnala due selezionati che finiscono uguali', () => {
  const p = previewRename(all, sel('b', 'c'), { kind: 'regex', pattern: '^Log.*', replacement: 'Log' });
  assert.deepEqual(
    p.items.map((i) => i.duplicate),
    [true, true],
  );
  assert.equal(p.canApply, false);
});

test('previewRename non blocca per duplicati che c\'erano già e non cambiano', () => {
  const dup = [
    { uid: 'x', name: 'Uguale' },
    { uid: 'y', name: 'Uguale' },
    { uid: 'z', name: 'Diverso' },
  ];
  const p = previewRename(dup, sel('x', 'z'), { kind: 'suffix', text: '!' });
  assert.equal(p.duplicates, 0);
  assert.equal(p.canApply, true);
});

test('previewRename: regex non valida, nome vuoto, nessun cambio', () => {
  const bad = previewRename(all, sel('a'), { kind: 'regex', pattern: '(', replacement: '' });
  assert.match(bad.error ?? '', /Espressione regolare non valida/);
  assert.equal(bad.canApply, false);

  const empty = previewRename(all, sel('a'), { kind: 'regex', pattern: '.*', replacement: '' });
  assert.equal(empty.items[0].empty, true);
  assert.equal(empty.canApply, false);

  const none = previewRename(all, sel('a'), { kind: 'prefix', text: '' });
  assert.equal(none.items[0].changed, false);
  assert.equal(none.canApply, false);
});
