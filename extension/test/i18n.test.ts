import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dictionarySize, setLang, tr, trLines } from '../src/i18n/i18n.ts';
import { EN } from '../src/i18n/en.ts';

test('i18n: in italiano il testo resta com\'è', () => {
  setLang('it');
  assert.equal(tr('Annulla'), 'Annulla');
  assert.equal(trLines('Annulla\nChiudi'), 'Annulla\nChiudi');
});

test('i18n: frasi esatte, spazi intorno conservati', () => {
  setLang('en');
  try {
    assert.equal(tr('Annulla'), 'Cancel');
    assert.equal(tr('  Chiudi '), '  Close ');
    assert.equal(tr('testo che non esiste nel dizionario'), 'testo che non esiste nel dizionario');
  } finally {
    setLang('it');
  }
});

test('i18n: segnaposto, anche in ordine diverso e con parte variabile tradotta', () => {
  setLang('en');
  try {
    assert.equal(tr('servizio Pippo aggiornato'), 'service Pippo updated');
    assert.equal(tr('nome "a" → "b"'), 'name "a" → "b"');
    assert.equal(tr('ogni 5 minuti'), 'every 5 minutes');
    assert.equal(trLines('Annulla\nservizio X eliminato'), 'Cancel\nservice X deleted');
  } finally {
    setLang('it');
  }
});

test('i18n: il dizionario non ha chiavi doppie con traduzioni diverse', () => {
  const seen = new Map<string, string>();
  const clash: string[] = [];
  for (const [it, en] of EN) {
    const k = it.replace(/\s+/g, ' ').trim();
    if (seen.has(k) && seen.get(k) !== en) clash.push(k);
    seen.set(k, en);
  }
  assert.deepEqual(clash, []);
  assert.ok(dictionarySize() > 700);
});
