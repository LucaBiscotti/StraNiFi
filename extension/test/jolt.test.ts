import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joltTransform, JoltError, sameJson } from '../src/model/jolt-engine.ts';
import { JOLT_CASES } from './jolt-cases.ts';

for (const c of JOLT_CASES) {
  test(`Jolt: ${c.name}`, () => {
    const out = joltTransform(c.dsl, c.spec, c.input);
    assert.ok(sameJson(out, c.expected), `atteso ${JSON.stringify(c.expected)}, ottenuto ${JSON.stringify(out)}`);
  });
}

test('Jolt: errori chiari per quello che non è supportato', () => {
  assert.throws(() => joltTransform('jolt-transform-custom', {}, {}), JoltError);
  assert.throws(() => joltTransform('jolt-transform-chain', { a: 1 }, {}), /array/);
  assert.throws(() => joltTransform('jolt-transform-chain', [{ operation: 'boh', spec: {} }], {}), /Operazione 1.*non supportata/);
  assert.throws(() => joltTransform('jolt-transform-chain', [{ operation: 'modify-overwrite-beta', spec: { a: '=inventata(1)' } }], {}), /inventata/);
});

test('Jolt: l\'input non viene modificato', () => {
  const input = { a: 1, b: { c: 2 } };
  joltTransform('jolt-transform-chain', [{ operation: 'remove', spec: { a: '' } }, { operation: 'default', spec: { z: 1 } }], input);
  assert.deepEqual(input, { a: 1, b: { c: 2 } });
});
