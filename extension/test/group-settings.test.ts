import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../src/model/compile.ts';
import { importSnapshot } from '../src/model/importer.ts';
import { defaultDraft, markDelivered, newGroupNode, newProcessorNode, type GroupNode } from '../src/model/structure.ts';
import { groupSettingsBody, prepareSync } from '../src/model/sync.ts';
import type { CatalogLike } from '../src/nifi/catalog.ts';
import { groupSettingsOf, parseFlow } from '../src/nifi/snapshot.ts';

const P = 'org.apache.nifi.processors.standard.';
const catalog: CatalogLike = {
  processor: (ref) => (ref.type === P + 'LogAttribute' ? { type: ref.type, relationships: [{ name: 'success' }], supportsDynamicRelationships: false } : undefined),
};

/** Un ProcessGroupDTO come lo manda NiFi 1.27. */
const DTO = {
  name: 'Fascicolo',
  position: { x: 0, y: 0 },
  comments: 'Ingestion a blocchi',
  parameterContext: { id: 'ctx1', component: { name: 'Collaudo' } },
  flowfileConcurrency: 'SINGLE_FLOWFILE_PER_NODE',
  flowfileOutboundPolicy: 'BATCH_OUTPUT',
  defaultFlowFileExpiration: '0 sec',
  defaultBackPressureObjectThreshold: 10000,
  defaultBackPressureDataSizeThreshold: '1 GB',
  runningCount: 3,
};

test('impostazioni di un process group lette da NiFi: solo i campi che conosciamo', () => {
  const s = groupSettingsOf(DTO);
  assert.deepEqual(s, {
    comments: 'Ingestion a blocchi',
    parameterContext: { id: 'ctx1', name: 'Collaudo' },
    flowfileConcurrency: 'SINGLE_FLOWFILE_PER_NODE',
    flowfileOutboundPolicy: 'BATCH_OUTPUT',
    defaultFlowFileExpiration: '0 sec',
    defaultBackPressureObjectThreshold: 10000,
    defaultBackPressureDataSizeThreshold: '1 GB',
  });
  // senza parameter context: nessuno (la versione li conosce); NiFi vecchio senza concurrency: non letto
  assert.equal(groupSettingsOf({ ...DTO, parameterContext: undefined }).parameterContext, null);
  assert.equal('parameterContext' in groupSettingsOf({ name: 'x' }), false);
});

test('import: le impostazioni del gruppo entrano nella bozza; il piano le porta, da scrivere solo se cambiate', () => {
  const flow = parseFlow('root', 'Flusso', {
    processGroups: [{ id: 'g1', component: { id: 'g1', ...DTO } }],
  });
  flow.children.g1 = parseFlow('g1', 'Fascicolo', {});
  const { draft } = importSnapshot(flow, catalog, { nifiVersion: 'test' });
  const g = draft.chain.find((n) => n.kind === 'group') as GroupNode;
  assert.equal(g.settings?.parameterContext?.name, 'Collaudo');
  assert.equal(g.settings?.flowfileConcurrency, 'SINGLE_FLOWFILE_PER_NODE');
  assert.equal(g.settingsTouched, undefined, 'appena importato: niente da applicare');

  g.settings!.flowfileConcurrency = 'UNBOUNDED';
  g.settingsTouched = ['flowfileConcurrency'];
  const c = compile(draft, catalog).components.find((x) => x.key === g.uid)!;
  assert.equal(c.groupSettings?.flowfileConcurrency, 'UNBOUNDED');
  assert.deepEqual(c.groupTouched, ['flowfileConcurrency']);

  markDelivered(draft);
  assert.equal(g.settingsTouched, undefined, 'dopo la sincronizzazione non resta niente da applicare');
});

test('corpo della richiesta: solo le impostazioni scelte; parameter context come riferimento o tolto', () => {
  const s = { comments: 'x', parameterContext: { id: 'ctx2', name: 'Prod' }, flowfileConcurrency: 'UNBOUNDED' };
  assert.deepEqual(groupSettingsBody(s, ['parameterContext', 'flowfileConcurrency']), {
    parameterContext: { id: 'ctx2' },
    flowfileConcurrency: 'UNBOUNDED',
  });
  assert.deepEqual(groupSettingsBody({ parameterContext: null }, ['parameterContext']), { parameterContext: { id: null } });
  assert.deepEqual(groupSettingsBody({}, ['logFileSuffix']), {}, 'un campo non impostato non si manda');
});

test('un gruppo nuovo con impostazioni: il piano le porta per la creazione', () => {
  const d = defaultDraft();
  const g = newGroupNode('Nuovo', [newProcessorNode({ type: P + 'LogAttribute' }, ['success'], 'Log')]);
  g.settings = { flowfileConcurrency: 'SINGLE_BATCH_PER_NODE' };
  d.chain = [g];
  const c = compile(d, catalog).components.find((x) => x.key === g.uid)!;
  assert.deepEqual(c.groupSettings, { flowfileConcurrency: 'SINGLE_BATCH_PER_NODE' });
});

/** NiFi finto: il gruppo del flusso g1, vuoto; registra le PUT. */
function homeApi(component: Record<string, unknown>) {
  const puts: [string, any][] = [];
  const api = {
    clientId: 'c',
    revision: () => ({ version: 0, clientId: 'c' }),
    get: async (p: string) => {
      if (p === '/flow/process-groups/g1') return { processGroupFlow: { id: 'g1', breadcrumb: { breadcrumb: { name: 'Ingestion' } }, flow: {} } };
      if (p === '/process-groups/g1') return { revision: { version: 4 }, component: { id: 'g1', name: 'Ingestion', ...component } };
      return {};
    },
    put: async (p: string, body: unknown) => {
      puts.push([p, body]);
      return {};
    },
  } as any;
  return { api, puts };
}

test('gruppo del flusso: nome e impostazioni cambiati in Life arrivano su NiFi, solo se diversi', async () => {
  const d = defaultDraft();
  d.target = { groupId: 'g1', name: 'Ingestion', nifiVersion: 'test' };
  d.home = {
    name: 'Ingestion ordini',
    nameTouched: true,
    settings: { parameterContext: { id: 'ctx2', name: 'Prod' }, flowfileConcurrency: 'UNBOUNDED' },
    settingsTouched: ['parameterContext', 'flowfileConcurrency'],
  };
  const { api, puts } = homeApi({ parameterContext: { id: 'ctx1', component: { name: 'Collaudo' } }, flowfileConcurrency: 'UNBOUNDED' });
  const prep = await prepareSync(api, d, compile(d, catalog), { parentGroupId: 'root', nifiVersion: 'test' });
  assert.deepEqual(prep.blockers, []);
  const op = prep.ops.find((o) => o.label.includes('quello del flusso'));
  assert.ok(op, "l'anteprima mostra il gruppo del flusso");
  assert.equal(op!.detail, 'nome: Ingestion → Ingestion ordini · parameter context: Collaudo → Prod', 'concurrency uguale: non compare');
  const out = await prep.execute();
  assert.equal(out.error, undefined);
  assert.deepEqual(puts, [['/process-groups/g1', { revision: { version: 4, clientId: 'c' }, component: { id: 'g1', parameterContext: { id: 'ctx2' }, name: 'Ingestion ordini' } }]]);
  assert.equal(out.target.name, 'Ingestion ordini', 'la bozza resta legata col nome nuovo');
  markDelivered(d);
  assert.deepEqual(d.home, { name: 'Ingestion ordini', settings: d.home!.settings }, 'dopo la consegna niente da applicare');
});

test('gruppo del flusso: parameter context scelto in Life e parametri da assegnare in Boring stuff si escludono', async () => {
  const d = defaultDraft();
  d.target = { groupId: 'g1', name: 'Ingestion', nifiVersion: 'test' };
  d.home = { settings: { parameterContext: { id: 'ctx2', name: 'Prod' } }, settingsTouched: ['parameterContext'] };
  d.parameters.params = [{ name: 'host', value: 'x', sensitive: false, touched: true }];
  const { api } = homeApi({ flowfileConcurrency: 'UNBOUNDED' });
  const prep = await prepareSync(api, d, compile(d, catalog), { parentGroupId: 'root', nifiVersion: 'test' });
  assert.equal(prep.blockers.length, 1);
  assert.match(prep.blockers[0], /parameter context "Prod"/);
});
