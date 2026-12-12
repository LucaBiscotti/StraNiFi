import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CatalogLike, PropDesc } from '../src/nifi/catalog.ts';
import { copyKeys, copyProps, sameTypeTargets } from '../src/model/copy-props.ts';
import { defaultDraft, newProcessorNode, type ProcessorNode, type StructureDraft } from '../src/model/structure.ts';

const desc = (name: string, o: Partial<PropDesc> = {}): PropDesc => ({ name, displayName: name, required: false, sensitive: false, ...o });
const catalog = {
  processor: () => ({
    type: 'Invoke',
    relationships: [],
    inputRequirement: undefined,
    supportsDynamicRelationships: false,
    propertyDescriptors: [desc('URL'), desc('Token', { sensitive: true })],
  }),
} as unknown as CatalogLike;

function draftWith(...procs: ProcessorNode[]): StructureDraft {
  const d = defaultDraft();
  d.chain.push(...procs);
  return d;
}
const proc = (name: string, type: string, properties: Record<string, string>) => ({ ...newProcessorNode({ type }, [], name), properties });

test('sameTypeTargets: solo i processor dello stesso tipo, senza il sorgente', () => {
  const src = proc('Chiama 1', 'Invoke', { URL: 'a' });
  const d = draftWith(src, proc('Chiama 2', 'Invoke', {}), proc('Log', 'Log', {}), proc('Chiama 3', 'Invoke', {}));
  assert.deepEqual(
    sameTypeTargets(d, src).map((p) => p.name),
    ['Chiama 2', 'Chiama 3'],
  );
});

test('copyKeys: marca sensibili e già uguali', () => {
  const src = proc('S', 'Invoke', { URL: 'https://x', Token: 'segreto' });
  const tgt = proc('T', 'Invoke', { URL: 'https://x' });
  assert.deepEqual(copyKeys(src, tgt, catalog), [
    { key: 'URL', value: 'https://x', sensitive: false, same: true },
    { key: 'Token', value: 'segreto', sensitive: true, same: false },
  ]);
});

test('copyProps copia le property scelte sui destinatari dello stesso tipo, senza sensibili né uguali', () => {
  const src = proc('S', 'Invoke', { URL: 'https://nuovo', Timeout: '30 s', Token: 'segreto' });
  const other = proc('Altro', 'Invoke', { URL: 'https://vecchio' });
  const wrong = proc('Diverso', 'Log', {});
  const d = draftWith(src, other, wrong);
  const n = copyProps(d, catalog, src.uid, [other.uid, wrong.uid], ['URL', 'Timeout', 'Token']);
  assert.equal(n, 2);
  assert.equal(other.properties.URL, 'https://nuovo');
  assert.equal(other.properties.Timeout, '30 s');
  assert.equal(other.properties.Token, undefined);
  assert.deepEqual(wrong.properties, {});
  assert.deepEqual(other.touched, ['URL', 'Timeout']);
});

test('copyProps: sorgente sconosciuto o senza quella property non scrive niente', () => {
  const src = proc('S', 'Invoke', { URL: 'x' });
  const other = proc('O', 'Invoke', {});
  const d = draftWith(src, other);
  assert.equal(copyProps(d, catalog, 'inesistente', [other.uid], ['URL']), 0);
  assert.equal(copyProps(d, catalog, src.uid, [other.uid], ['Timeout']), 0);
  assert.deepEqual(other.properties, {});
});
