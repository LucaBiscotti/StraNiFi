import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeAiTexts, withAnswer, withExpected, withRequest } from '../src/model/ai-texts.ts';

test('i setter non modificano l\'oggetto di partenza', () => {
  const base = { request: 'a' };
  const next = withRequest(base, 'b');
  assert.equal(base.request, 'a', 'l\'originale non deve cambiare');
  assert.equal(next.request, 'b');
});

test('withAnswer e withExpected tengono gli altri campi', () => {
  let t = withRequest({}, 'richiesta');
  t = withAnswer(t, 'risposta');
  t = withExpected(t, 'p1', 'atteso 1');
  t = withExpected(t, 'p2', 'atteso 2');
  t = withExpected(t, 'p1', 'atteso 1 bis');
  assert.deepEqual(t, { request: 'richiesta', answer: 'risposta', expected: { p1: 'atteso 1 bis', p2: 'atteso 2' } });
});

test('sanitizeAiTexts: forma sconosciuta = nessun testo', () => {
  assert.deepEqual(sanitizeAiTexts(undefined), {});
  assert.deepEqual(sanitizeAiTexts('stringa'), {});
  assert.deepEqual(sanitizeAiTexts(42), {});
});

test('sanitizeAiTexts: scarta i valori non stringa', () => {
  const t = sanitizeAiTexts({ request: 7, answer: 'ok', expected: { p1: 'x', p2: null, p3: 'y' } });
  assert.deepEqual(t, { answer: 'ok', expected: { p1: 'x', p3: 'y' } });
});

test('sanitizeAiTexts: round trip con i setter', () => {
  const t = withExpected(withAnswer(withRequest({}, 'r'), 'a'), 'n', 'e');
  assert.deepEqual(sanitizeAiTexts(JSON.parse(JSON.stringify(t))), t);
});
