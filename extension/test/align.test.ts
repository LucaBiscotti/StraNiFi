import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignBoxes, type Box } from '../src/model/align.ts';

const box = (id: string, x: number, y: number, w = 352, h = 128): Box => ({ id, x, y, w, h });
const byId = (moves: { id: string; x: number; y: number }[]) => Object.fromEntries(moves.map((m) => [m.id, [m.x, m.y]]));

test('allinea a sinistra sulla x più piccola e lascia fermi gli altri assi', () => {
  const moves = alignBoxes([box('a', 300, 10), box('b', 100, 200), box('c', 180, 50)], 'left');
  assert.deepEqual(byId(moves), { a: [100, 10], c: [100, 50] });
});

test('allinea in alto sulla y più piccola', () => {
  const moves = alignBoxes([box('a', 300, 40), box('b', 100, 200)], 'top');
  assert.deepEqual(byId(moves), { b: [100, 40] });
});

test('allinea al centro sul centro del box di insieme (e tiene conto della larghezza)', () => {
  // Insieme: da x=0 a x=600+352=952 → centro 476. Il box largo 352 va a 476-176 = 300.
  const moves = alignBoxes([box('a', 0, 0), box('b', 600, 0)], 'centerX');
  assert.deepEqual(byId(moves), { a: [300, 0], b: [300, 0] });
});

test('distribuisce in orizzontale: primo e ultimo fermi, gli altri in parti uguali', () => {
  const boxes = [box('a', 0, 0), box('b', 10, 0), box('c', 1000, 0), box('d', 500, 0)];
  // Centri: a=176, b=186, c=1176, d=676. Ordinati a,b,d,c; primo 176, ultimo 1176, passo 333.33.
  // b va al centro 509.33 (x 333), d al centro 842.67 (x 667). a e c restano dove sono.
  assert.deepEqual(byId(alignBoxes(boxes, 'distributeX')), { b: [333, 0], d: [667, 0] });
});

test('distribuisce in verticale tenendo fermi il primo e l\'ultimo', () => {
  const boxes = [box('a', 0, 0, 352, 128), box('b', 0, 100, 352, 128), box('c', 0, 600, 352, 128)];
  // Centri y: 64, 164, 664. Passo (664-64)/2 = 300: b va al centro 364 → y = 364-64 = 300.
  assert.deepEqual(byId(alignBoxes(boxes, 'distributeY')), { b: [0, 300] });
});

test('distribuire con meno di 3 componenti non fa nulla; con meno di 2 non fa nulla', () => {
  assert.deepEqual(alignBoxes([box('a', 0, 0), box('b', 500, 0)], 'distributeX'), []);
  assert.deepEqual(alignBoxes([box('a', 0, 0)], 'left'), []);
});

test('non restituisce i componenti che sono già al loro posto', () => {
  assert.deepEqual(alignBoxes([box('a', 50, 50), box('b', 50, 300)], 'left'), []);
});
