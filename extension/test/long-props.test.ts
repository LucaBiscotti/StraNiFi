import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CatalogLike, PropDesc } from '../src/nifi/catalog.ts';
import { longProperties, LONG_PROPERTY_CHARS, processorsUnder } from '../src/model/long-props.ts';
import { defaultDraft, newGroupNode, newProcessorNode, type ProcessorNode } from '../src/model/structure.ts';

const desc = (name: string, o: Partial<PropDesc> = {}): PropDesc => ({ name, displayName: name, required: false, sensitive: false, ...o });
const catalog = {
  processor: (ref: { type: string }) =>
    ref.type === 'Jolt'
      ? {
          type: 'Jolt',
          relationships: [],
          inputRequirement: undefined,
          supportsDynamicRelationships: false,
          propertyDescriptors: [desc('Spec', { displayName: 'Jolt specification' }), desc('Password', { sensitive: true }), desc('Mode', { defaultValue: 'x'.repeat(3000) })],
        }
      : undefined,
} as unknown as CatalogLike;

const proc = (name: string, type: string, properties: Record<string, string>): ProcessorNode => ({
  ...newProcessorNode({ type }, [], name),
  properties,
});

test('longProperties segnala solo i valori oltre il limite, con il nome del processor', () => {
  const big = 'a'.repeat(LONG_PROPERTY_CHARS + 1);
  const r = longProperties([proc('Trasforma', 'Jolt', { Spec: big, Password: 'z'.repeat(9000) })], catalog);
  assert.deepEqual(r, [{ processor: 'Trasforma', property: 'Jolt specification', chars: LONG_PROPERTY_CHARS + 1 }]);
});

test('longProperties non conta i valori sensibili, i default e i valori al limite esatto', () => {
  const r = longProperties(
    [
      proc('A', 'Jolt', { Password: 'p'.repeat(5000), Mode: 'x'.repeat(3000) }), // sensibile, default: non escono
      proc('B', 'Jolt', { Spec: 'b'.repeat(LONG_PROPERTY_CHARS) }), // esattamente al limite: ok
      proc('C', 'Sconosciuto', { Qualcosa: 'c'.repeat(9999) }), // catalogo sconosciuto: conta comunque
    ],
    catalog,
    LONG_PROPERTY_CHARS,
  );
  assert.deepEqual(
    r.map((x) => x.processor),
    ['C'],
  );
});

test('longProperties ordina dal valore più lungo e accetta un limite diverso', () => {
  const r = longProperties([proc('P', 'Jolt', { Spec: 'a'.repeat(50) }), proc('Q', 'Jolt', { Spec: 'a'.repeat(80) })], catalog, 10);
  assert.deepEqual(
    r.map((x) => [x.processor, x.chars]),
    [
      ['Q', 80],
      ['P', 50],
    ],
  );
});

test('processorsUnder prende i processor di un gruppo, anche annidati', () => {
  const d = defaultDraft();
  const inner = proc('dentro', 'Jolt', {});
  const g = newGroupNode('G', [inner]);
  d.chain.push(g, proc('fuori', 'Jolt', {}));
  assert.deepEqual(
    processorsUnder(g).map((p) => p.name),
    ['dentro'],
  );
});
