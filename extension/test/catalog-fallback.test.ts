import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defKey, parseDocPage, parseTypeLists, procDefFromInstance, propsFromDescriptors, serviceDefFromInstance } from '../src/nifi/catalog.ts';
import { collectRefs, pendingDefs } from '../src/nifi/catalog-details.ts';

const B = { group: 'org.apache.nifi', artifact: 'nifi-standard-nar', version: '1.27.0' };
const procTypes = {
  processorTypes: [
    { type: 'org.apache.nifi.processors.standard.RouteOnAttribute', bundle: B, description: 'Routes', tags: ['route'] },
    { type: 'org.apache.nifi.processors.standard.LogAttribute', bundle: B, description: 'Logs', tags: [] },
  ],
};
const svcTypes = {
  controllerServiceTypes: [
    {
      type: 'org.apache.nifi.json.JsonTreeReader',
      bundle: { ...B, artifact: 'nifi-record-serialization-services-nar' },
      controllerServiceApis: [{ type: 'org.apache.nifi.serialization.RecordReaderFactory', bundle: { ...B, artifact: 'nifi-standard-services-api-nar' } }],
    },
  ],
};

test('catalogo di riserva: tipi dagli elenchi, tutti in attesa di dettagli', () => {
  const c = parseTypeLists(procTypes, svcTypes, 'GET /flow/runtime-manifest -> 500');
  assert.equal(c.manifestError, 'GET /flow/runtime-manifest -> 500');
  assert.deepEqual(c.processors.map((p) => p.shortName), ['LogAttribute', 'RouteOnAttribute']);
  assert.ok(c.processors.every((p) => p.pending && p.relationships.length === 0));
  assert.equal(c.searchProcessors('route')[0].shortName, 'RouteOnAttribute');
  assert.deepEqual(c.servicesProviding('org.apache.nifi.serialization.RecordReaderFactory').map((s) => s.shortName), ['JsonTreeReader']);
});

test('catalogo di riserva: descrittori di un componente nel formato del manifest', () => {
  const props = propsFromDescriptors({
    'Log Level': {
      name: 'Log Level',
      displayName: 'Log Level',
      defaultValue: 'info',
      required: true,
      sensitive: false,
      allowableValues: [{ allowableValue: { value: 'info', displayName: 'info' }, canRead: true }],
    },
    'record-reader': {
      name: 'record-reader',
      displayName: 'Record Reader',
      required: true,
      identifiesControllerService: 'org.apache.nifi.serialization.RecordReaderFactory',
      identifiesControllerServiceBundle: { group: 'g', artifact: 'a', version: '1' },
      allowableValues: [{ allowableValue: { value: 'some-service-id', displayName: 'Esistente' } }],
      dependencies: [{ propertyName: 'mode', dependentValues: ['x'] }],
    },
  });
  assert.deepEqual(props[0].allowableValues, [{ value: 'info', displayName: 'info', description: undefined }]);
  assert.equal(props[1].allowableValues, undefined);
  assert.deepEqual(props[1].typeProvidedByValue, { type: 'org.apache.nifi.serialization.RecordReaderFactory', group: 'g', artifact: 'a', version: '1' });
  assert.deepEqual(props[1].dependencies, [{ name: 'mode', values: ['x'] }]);
});

test('catalogo di riserva: property e relationship dinamiche dalla pagina di documentazione', () => {
  const html =
    '<h2>RouteOnAttribute</h2><h3>Relationships: </h3><table><tr><th>Name</th></tr><tr><td>unmatched</td><td>x</td></tr></table>' +
    '<h3>Dynamic Properties: </h3><p>…</p><h3>Dynamic Relationships: </h3><p>A Dynamic Relationship…</p>' +
    '<table><tr><th>Name</th><th>Description</th></tr><tr><td>Name from Dynamic Property</td><td>FlowFiles that match &amp; route</td></tr></table>';
  assert.deepEqual(parseDocPage(html), {
    dynamicProperties: true,
    dynamicRelationship: { name: 'Name from Dynamic Property', description: 'FlowFiles that match & route' },
  });
  assert.deepEqual(parseDocPage('<h3>Relationships: </h3><table><tr><td>success</td><td>ok</td></tr></table>'), { dynamicProperties: false });
});

test('catalogo di riserva: definizione completa da un processor creato e sostituzione nel catalogo', () => {
  const c = parseTypeLists(procTypes, svcTypes, 'errore');
  const base = c.processor({ type: 'org.apache.nifi.processors.standard.RouteOnAttribute' })!;
  const def = procDefFromInstance(
    base,
    {
      inputRequirement: 'INPUT_REQUIRED',
      relationships: [{ name: 'unmatched', description: 'no match', autoTerminate: false }],
      config: {
        descriptors: { 'Routing Strategy': { name: 'Routing Strategy', displayName: 'Routing Strategy', required: true } },
        schedulingStrategy: 'TIMER_DRIVEN',
        defaultSchedulingPeriod: { TIMER_DRIVEN: '0 sec', CRON_DRIVEN: '* * * * * ?' },
      },
    },
    { dynamicProperties: true, dynamicRelationship: { name: 'Name from Dynamic Property' } },
  );
  assert.equal(def.pending, undefined);
  assert.equal(def.supportsDynamicRelationships, true);
  assert.deepEqual(def.relationships, [{ name: 'unmatched', description: 'no match' }]);
  assert.equal(def.defaultSchedulingPeriodBySchedulingStrategy.TIMER_DRIVEN, '0 sec');

  const next = c.withDetails([def], []);
  assert.notEqual(next, c);
  assert.equal(next.manifestError, 'errore');
  assert.equal(next.processor(base)!.relationships[0].name, 'unmatched');
  assert.equal(c.processor(base)!.pending, true, 'il catalogo di partenza non cambia');
  assert.equal(defKey(def), defKey(base));

  const svc = serviceDefFromInstance(c.services[0], { descriptors: { a: { name: 'a', displayName: 'A' } } });
  assert.equal(svc.supportsDynamicProperties, true);
  assert.equal(svc.propertyDescriptors[0].name, 'a');
});

test('catalogo di riserva: tipi usati dalla bozza ancora da leggere', () => {
  const c = parseTypeLists(procTypes, svcTypes, 'errore');
  const draft = {
    chain: [{ kind: 'processor', ref: { type: 'org.apache.nifi.processors.standard.LogAttribute', bundle: B }, branches: [] }],
    sinks: [{ stages: [{ handler: { kind: 'processor', ref: { type: 'org.apache.nifi.processors.standard.LogAttribute' } } }] }],
    services: [{ ref: { type: 'org.apache.nifi.json.JsonTreeReader' } }],
  };
  const refs = collectRefs(draft);
  assert.equal(refs.length, 3);
  const p = pendingDefs(c, refs);
  assert.deepEqual(p.procs.map((x) => x.shortName), ['LogAttribute']);
  assert.deepEqual(p.svcs.map((x) => x.shortName), ['JsonTreeReader']);
});
