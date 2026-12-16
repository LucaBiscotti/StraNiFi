import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CatalogLike, PropDesc } from '../src/nifi/catalog.ts';
import { groupPathsOfStatus, copyAllFromNifi, copyFromNifi, copyKeys, copyProps, nifiCopyKeys, nifiProcOf, procsOfStatus, sameTypeTargets } from '../src/model/copy-props.ts';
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

test('procsOfStatus: processor di tutti i gruppi con il percorso', () => {
  const status = {
    processGroupStatus: {
      aggregateSnapshot: {
        name: 'NiFi Flow',
        processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'p1', name: 'Radice', type: 'Invoke' } }],
        processGroupStatusSnapshots: [
          {
            processGroupStatusSnapshot: {
              name: 'A',
              processorStatusSnapshots: [],
              processGroupStatusSnapshots: [
                { processGroupStatusSnapshot: { name: 'B', processorStatusSnapshots: [{ processorStatusSnapshot: { id: 'p2', name: 'Dentro', type: 'Log' } }] } },
              ],
            },
          },
        ],
      },
    },
  };
  assert.deepEqual(procsOfStatus(status), [
    { id: 'p1', name: 'Radice', type: 'Invoke', path: [] },
    { id: 'p2', name: 'Dentro', type: 'Log', path: ['A', 'B'] },
  ]);
});

test('copyFromNifi: copia property e scheduling, salta le sensibili, null torna al default', () => {
  const src = nifiProcOf({
    component: {
      id: 'x',
      name: 'Su NiFi',
      type: 'Invoke',
      config: {
        properties: { URL: 'https://nifi', Token: '********', Extra: 'dinamica', Vecchia: null },
        descriptors: { Token: { sensitive: true } },
        schedulingStrategy: 'TIMER_DRIVEN',
        schedulingPeriod: '5 min',
        concurrentlySchedulableTaskCount: 3,
      },
    },
  })!;
  assert.ok(src, 'il processor si legge');
  assert.equal(nifiProcOf({ id: 'x' }), undefined, 'senza permessi non si legge');
  const tgt = proc('T', 'Invoke', { URL: 'vecchio', Vecchia: 'tolta' });
  const keys = nifiCopyKeys(src, tgt, catalog);
  assert.deepEqual(
    keys.map((k) => [k.key, k.value, k.sensitive, k.same]),
    [
      ['URL', 'https://nifi', false, false],
      ['Token', '********', true, false],
      ['Extra', 'dinamica', false, false],
      ['Vecchia', undefined, false, false],
    ],
  );
  const n = copyFromNifi(tgt, src, catalog, keys.map((k) => k.key), true);
  assert.equal(n, 4, 'tre property più lo scheduling');
  assert.deepEqual(tgt.properties, { URL: 'https://nifi', Extra: 'dinamica' });
  assert.deepEqual(tgt.scheduling, { strategy: 'TIMER_DRIVEN', period: '5 min', concurrentTasks: 3 });
  assert.equal(tgt.schedulingTouched, true);
  assert.ok(tgt.touched?.includes('Vecchia'), 'anche la property tolta va scritta su NiFi');
  assert.equal(copyFromNifi(tgt, src, catalog, ['URL'], true), 0, 'la seconda volta non cambia niente');
});

test('copyAllFromNifi: il nuovo processor prende property, scheduling e relationship dinamiche', () => {
  const src = nifiProcOf({
    component: {
      id: 'r',
      name: 'Smista',
      type: 'Invoke',
      relationships: [{ name: 'grandi' }, { name: 'piccoli' }],
      config: { properties: { URL: 'https://x', Token: '********', grandi: '${size:gt(10)}', piccoli: '${size:le(10)}' }, descriptors: { Token: { sensitive: true } }, schedulingPeriod: '1 min' },
    },
  })!;
  const n = proc('Nuovo', 'Invoke', {});
  copyAllFromNifi(n, src, catalog);
  assert.deepEqual(n.properties, { URL: 'https://x', grandi: '${size:gt(10)}', piccoli: '${size:le(10)}' }, 'tutto tranne la sensibile');
  assert.deepEqual(n.extraRels, ['grandi', 'piccoli'], 'relationship dinamiche (il catalogo finto non ne ha di base)');
  assert.equal(n.scheduling?.period, '1 min');
});

test('groupPathsOfStatus: percorso di ogni process group', () => {
  const status = {
    processGroupStatus: {
      aggregateSnapshot: {
        id: 'root',
        name: 'NiFi Flow',
        processGroupStatusSnapshots: [{ processGroupStatusSnapshot: { id: 'a', name: 'A', processGroupStatusSnapshots: [{ processGroupStatusSnapshot: { id: 'b', name: 'B' } }] } }],
      },
    },
  };
  assert.deepEqual(groupPathsOfStatus(status), { root: [], a: ['A'], b: ['A', 'B'] });
});
