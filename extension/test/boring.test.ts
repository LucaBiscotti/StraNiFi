import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferAvro, parseSample } from '../src/model/avro.ts';
import {
  autoLink,
  copyServiceNode,
  paramUsages,
  parametrize,
  preferredImplementation,
  queueDiff,
  queueFor,
  removeService,
  servicesInDependencyOrder,
  slotTarget,
} from '../src/model/boring.ts';
import { defaultDraft, newProcessorNode, serviceRef, serviceRefUid, type ServiceNode } from '../src/model/structure.ts';
import { parseRuntimeManifest } from '../src/nifi/catalog.ts';
import { DEFAULT_QUEUE, type SnapService } from '../src/nifi/snapshot.ts';

// ---------------------------------------------------------------- Avro

test('Avro: da JSON, con campi facoltativi, numeri misti, record e array annidati', () => {
  const r = inferAvro(
    JSON.stringify([
      { id: 1, prezzo: 10, cliente: { nome: 'Ada', vip: true }, righe: [{ sku: 'A', qty: 2 }], note: null },
      { id: 2, prezzo: 9.5, cliente: { nome: 'Bob', vip: false }, righe: [], extra: 'x' },
    ]),
    'Ordine',
  );
  assert.ok(!('error' in r));
  const s = r.schema;
  assert.equal(s.type, 'record');
  assert.equal(s.name, 'Ordine');
  const f = Object.fromEntries(s.fields.map((x: any) => [x.name, x]));
  assert.equal(f.id.type, 'long');
  assert.equal(f.prezzo.type, 'double');
  assert.equal(f.cliente.type.type, 'record');
  assert.deepEqual(f.cliente.type.fields.map((x: any) => [x.name, x.type]), [['nome', 'string'], ['vip', 'boolean']]);
  assert.equal(f.righe.type.type, 'array');
  assert.equal(f.righe.type.items.type, 'record');
  assert.deepEqual(f.extra.type, ['null', 'string'], 'presente in un solo record -> facoltativo');
  assert.equal(f.extra.default, null);
  assert.deepEqual(f.note.type, ['null', 'string'], 'sempre null -> testo facoltativo');
  assert.ok(r.warnings.some((w) => w.includes('note')));
});

test('Avro: nomi non validi, CSV e JSON per riga', () => {
  const r = inferAvro('{"nome completo": "x", "1a": 1}');
  assert.ok(!('error' in r));
  assert.deepEqual(r.schema.fields.map((x: any) => x.name), ['nome_completo', '_1a']);
  assert.equal(r.warnings.length, 2);

  const csv = inferAvro('id;nome;attivo;saldo\n1;Ada;true;10.5\n2;;false;3');
  assert.ok(!('error' in csv));
  assert.deepEqual(
    csv.schema.fields.map((x: any) => [x.name, x.type]),
    [['id', 'long'], ['nome', ['null', 'string']], ['attivo', 'boolean'], ['saldo', 'double']],
  );
  assert.equal(parseSample('{"a":1}\n{"a":2}').hasOwnProperty('error'), false);
  assert.equal((parseSample('{"a":1}\n{"a":2}') as any).kind, 'ndjson');
  assert.ok('error' in inferAvro('{rotto'));
});

// ---------------------------------------------------------------- servizi

const api = (t: string) => `org.apache.nifi.${t}`;
const manifest = {
  bundles: [
    {
      group: 'g',
      artifact: 'a',
      version: '1',
      componentManifest: {
        processors: [
          {
            type: 'org.apache.nifi.processors.standard.ConvertRecord',
            supportedRelationships: [{ name: 'success' }, { name: 'failure' }],
            propertyDescriptors: {
              'record-reader': { name: 'record-reader', displayName: 'Record Reader', required: true, typeProvidedByValue: { type: api('serialization.RecordReaderFactory') } },
              'record-writer': { name: 'record-writer', displayName: 'Record Writer', required: true, typeProvidedByValue: { type: api('serialization.RecordSetWriterFactory') } },
            },
          },
          {
            type: 'org.apache.nifi.processors.standard.InvokeHTTP',
            supportedRelationships: [{ name: 'Response' }],
            propertyDescriptors: {
              ssl: { name: 'SSL Context Service', displayName: 'SSL Context Service', required: false, typeProvidedByValue: { type: api('ssl.SSLContextService') } },
            },
          },
        ],
        controllerServices: [
          { type: api('json.JsonTreeReader'), providedApiImplementations: [{ type: api('serialization.RecordReaderFactory') }], propertyDescriptors: {} },
          { type: api('csv.CSVReader'), providedApiImplementations: [{ type: api('serialization.RecordReaderFactory') }], propertyDescriptors: {} },
          {
            type: api('json.JsonRecordSetWriter'),
            providedApiImplementations: [{ type: api('serialization.RecordSetWriterFactory') }],
            propertyDescriptors: {
              'schema-registry': { name: 'schema-registry', displayName: 'Schema Registry', required: true, typeProvidedByValue: { type: api('schemaregistry.services.SchemaRegistry') } },
            },
          },
          { type: api('lookup.RecordSetWriterLookup'), providedApiImplementations: [{ type: api('serialization.RecordSetWriterFactory') }], propertyDescriptors: {} },
          { type: api('schemaregistry.services.AvroSchemaRegistry'), providedApiImplementations: [{ type: api('schemaregistry.services.SchemaRegistry') }], propertyDescriptors: {} },
        ],
      },
    },
  ],
};
const catalog = parseRuntimeManifest(manifest);
const proc = (short: string, name = short) => {
  const def = catalog.processors.find((p) => p.shortName === short)!;
  return newProcessorNode({ type: def.type, bundle: def.bundle }, def.relationships.map((r) => r.name), name);
};

test('servizi: implementazione preferita', () => {
  assert.equal(preferredImplementation(api('serialization.RecordReaderFactory'), catalog)?.shortName, 'JsonTreeReader');
  assert.equal(preferredImplementation(api('serialization.RecordSetWriterFactory'), catalog)?.shortName, 'JsonRecordSetWriter');
});

test('servizi: collegamento automatico, anche a catena, senza duplicati', () => {
  const d = defaultDraft();
  const c1 = proc('ConvertRecord', 'Converti 1');
  const c2 = proc('ConvertRecord', 'Converti 2');
  const http = proc('InvokeHTTP');
  d.chain = [c1, c2, http];
  const res = autoLink(d, catalog, []);
  assert.deepEqual(d.services.map((s) => s.name), ['JsonTreeReader', 'JsonRecordSetWriter', 'AvroSchemaRegistry']);
  assert.equal(serviceRefUid(c1.properties['record-reader']), d.services[0].uid);
  assert.equal(c2.properties['record-reader'], c1.properties['record-reader'], 'servizio condiviso');
  assert.equal(serviceRefUid(d.services[1].properties['schema-registry']), d.services[2].uid, 'servizio che ne vuole un altro');
  assert.equal(http.properties['SSL Context Service'], undefined, 'facoltativa: non si tocca');
  assert.deepEqual(c1.touched, ['record-reader', 'record-writer']);
  assert.deepEqual(res.ambiguous, []);
  // ordine di creazione: il registry prima del writer
  const order = servicesInDependencyOrder(d.services).map((s) => s.name);
  assert.ok(order.indexOf('AvroSchemaRegistry') < order.indexOf('JsonRecordSetWriter'));

  removeService(d, d.services[0].uid);
  assert.equal(c1.properties['record-reader'], undefined);
});

test('servizi: preferisce quelli che ci sono già, chiede se ce ne sono più di uno', () => {
  const existing = (id: string, short: string, apis: string[]): SnapService => ({
    id,
    name: short,
    type: api(short),
    groupId: 'root',
    properties: {},
    state: 'ENABLED',
    validationStatus: 'VALID',
    validationErrors: [],
    apis,
    referencing: [],
  });
  const d = defaultDraft();
  const c = proc('ConvertRecord');
  d.chain = [c];
  const res = autoLink(d, catalog, [
    existing('r1', 'json.JsonTreeReader', [api('serialization.RecordReaderFactory')]),
    existing('w1', 'json.JsonRecordSetWriter', [api('serialization.RecordSetWriterFactory')]),
    existing('w2', 'csv.CSVRecordSetWriter', [api('serialization.RecordSetWriterFactory')]),
  ]);
  assert.equal(c.properties['record-reader'], 'r1');
  assert.equal(c.properties['record-writer'], undefined);
  assert.deepEqual(res.ambiguous, ['ConvertRecord · Record Writer']);
  assert.equal(d.services.length, 0);
  assert.equal(slotTarget('r1', d, [existing('r1', 'json.JsonTreeReader', [])]).kind, 'existing');
  const svc: ServiceNode = { uid: 'u', name: 'S', ref: { type: 'x' }, properties: {}, enable: true };
  d.services.push(svc);
  d.bindings['svc:u'] = 'nifi-id';
  assert.equal(slotTarget('nifi-id', d, []).kind, 'draft', 'servizio importato: id NiFi = servizio della bozza');
  assert.equal(slotTarget(serviceRef('u'), d, []).kind, 'draft');
});

// ---------------------------------------------------------------- parametri e code

test('parametri: trasforma una property in parametro e trova dove è usato', () => {
  const d = defaultDraft();
  const http = proc('InvokeHTTP', 'Chiama API');
  http.properties['Remote URL'] = 'https://example.org';
  d.chain = [http];
  parametrize(d, http, 'Remote URL', 'api.url', false);
  assert.equal(http.properties['Remote URL'], '#{api.url}');
  assert.deepEqual(d.parameters.params, [{ name: 'api.url', value: 'https://example.org', sensitive: false, touched: true }]);
  assert.deepEqual(paramUsages(d, catalog).get('api.url'), ['Chiama API · Remote URL']);
});

test('code: impostazioni generali + eccezioni, solo le differenze', () => {
  const d = defaultDraft();
  d.queues.defaults = { objectThreshold: 5000, prioritizers: ['org.apache.nifi.prioritizer.OldestFlowFileFirstPrioritizer'] };
  d.queues.overrides['conn:a->b'] = { loadBalance: 'ROUND_ROBIN', objectThreshold: 100 };
  assert.deepEqual(queueFor(d, 'conn:a->b'), { objectThreshold: 100, prioritizers: ['org.apache.nifi.prioritizer.OldestFlowFileFirstPrioritizer'], loadBalance: 'ROUND_ROBIN' });
  const diff = queueDiff(queueFor(d, 'conn:x->y'), { ...DEFAULT_QUEUE });
  assert.deepEqual(diff.fields, { prioritizers: ['org.apache.nifi.prioritizer.OldestFlowFileFirstPrioritizer'], backPressureObjectThreshold: 5000 });
  assert.deepEqual(queueDiff({ sizeThreshold: '1 gb' }, { ...DEFAULT_QUEUE }).fields, {}, 'stessa dimensione scritta diversa');
});

test('copyServiceNode: servizio nuovo con le property del servizio su NiFi, senza le sensibili', () => {
  const d = defaultDraft();
  const sv: SnapService = {
    id: 'svc-1',
    name: 'Lettore',
    type: api('json.JsonTreeReader'),
    groupId: 'altro',
    properties: { 'Date Format': 'yyyy-MM-dd', Password: '********', Vuota: null },
    sensitive: ['Password'],
    state: 'ENABLED',
    validationStatus: 'VALID',
    validationErrors: [],
    apis: [api('serialization.RecordReaderFactory')],
    referencing: [],
  };
  const a = copyServiceNode(d, sv, catalog);
  d.services.push(a);
  assert.equal(a.name, 'Lettore (copia)');
  assert.deepEqual(a.properties, { 'Date Format': 'yyyy-MM-dd' }, 'niente sensibili né vuote');
  assert.deepEqual(a.touched, ['Date Format']);
  assert.equal(d.bindings[`svc:${a.uid}`], undefined, 'è un servizio nuovo, non legato a quello copiato');
  assert.equal(copyServiceNode(d, sv, catalog).name, 'Lettore (copia 2)', 'nome unico');
});
