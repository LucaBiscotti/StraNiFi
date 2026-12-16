import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactLogRows,
  computeProgress,
  filterLogEntries,
  formatLogJson,
  formatLogText,
  formatNiFiProvDate,
  matchesScope,
  mergeLogEntries,
  parseBulletinEntries,
  parseStatusSnapshot,
  provenanceToLogEntries,
} from '../src/model/live-log.ts';
import type { ProvEvent } from '../src/model/provenance.ts';

function prov(over: Partial<ProvEvent> = {}): ProvEvent {
  return {
    id: String(over.eventId ?? 1),
    eventId: over.eventId ?? 1,
    time: over.time ?? Date.UTC(2026, 11, 16, 12, 0, 1, 0),
    timeText: over.timeText ?? '12/16/2026 12:00:01.000 UTC',
    type: over.type ?? 'ROUTE',
    flowFileUuid: over.flowFileUuid ?? 'ff-1',
    componentId: over.componentId ?? 'proc-1',
    componentName: over.componentName ?? 'ExecuteScript',
    componentType: over.componentType ?? 'ExecuteScript',
    groupId: over.groupId ?? 'grp-1',
    relationship: over.relationship,
    details: over.details,
    parents: over.parents ?? [],
    children: over.children ?? [],
    attributes: over.attributes ?? [],
    inputAvailable: true,
    outputAvailable: true,
    contentEqual: true,
    ...over,
  };
}

test('parseBulletinEntries legge i bulletin NiFi e normalizza i livelli', () => {
  const json = {
    bulletinBoard: {
      bulletins: [
        {
          id: 10,
          groupId: 'grp-1',
          sourceId: 'proc-1',
          bulletin: {
            id: 10,
            groupId: 'grp-1',
            sourceId: 'proc-1',
            sourceName: 'GroovyStep',
            level: 'INFO',
            category: 'Log Message',
            message: 'Elaborati 42 record',
            timestamp: '12:00:02.100 UTC',
          },
        },
        {
          id: 11,
          bulletin: {
            id: 11,
            groupId: 'grp-2',
            sourceId: 'proc-2',
            sourceName: 'PutSQL',
            level: 'SEVERE',
            message: 'Connection refused',
            timestamp: '12:00:03.000 UTC',
          },
        },
      ],
    },
  };
  const entries = parseBulletinEntries(json, Date.UTC(2026, 11, 16, 12, 0, 0));
  assert.equal(entries.length, 2, 'devono esserci 2 bulletin');
  assert.equal(entries[0].level, 'INFO');
  assert.equal(entries[0].componentName, 'GroovyStep');
  assert.equal(entries[1].level, 'ERROR', 'SEVERE va normalizzato in ERROR');
  assert.equal(entries[1].key, 'bul:11');
});

test('mergeLogEntries deduplica, ordina cronologicamente e applica il limite massimo', () => {
  const p1 = provenanceToLogEntries([
    prov({ eventId: 1, time: 1000, componentName: 'A' }),
    prov({ eventId: 2, time: 3000, componentName: 'C' }),
  ]);
  const b1 = parseBulletinEntries(
    {
      bulletinBoard: {
        bulletins: [
          { id: 5, bulletin: { id: 5, sourceName: 'B', level: 'WARN', message: 'attesa', timestamp: '00:00:02.000' } },
        ],
      },
    },
    0,
  );
  const merged = mergeLogEntries(p1, [...b1, ...p1], 10);
  assert.equal(merged.length, 3, 'i duplicati vanno rimossi');
  assert.deepEqual(
    merged.map((x) => x.componentName),
    ['A', 'B', 'C'],
    'ordinamento cronologico tra provenance e bulletin',
  );

  const capped = mergeLogEntries(merged, [], 2);
  assert.equal(capped.length, 2, 'mantiene solo le ultime N righe');
  assert.deepEqual(
    capped.map((x) => x.componentName),
    ['B', 'C'],
  );
});

test('matchesScope filtra per gruppo, selezione o tutto NiFi', () => {
  const [e1, e2] = provenanceToLogEntries([
    prov({ eventId: 1, groupId: 'g-child', componentId: 'p-1' }),
    prov({ eventId: 2, groupId: 'g-other', componentId: 'p-2' }),
  ]);
  const groups = new Set(['g-root', 'g-child']);
  const sel = new Set(['p-2']);

  assert.equal(matchesScope(e1, 'group', groups, sel), true);
  assert.equal(matchesScope(e2, 'group', groups, new Set()), false);
  assert.equal(matchesScope(e2, 'selection', new Set(), sel), true);
  assert.equal(matchesScope(e1, 'selection', new Set(), sel), false);
  assert.equal(matchesScope(e2, 'all', groups, sel), true);
});

test('filterLogEntries filtra per UUID con lineage FORK/CLONE, livello e testo', () => {
  const events = provenanceToLogEntries([
    prov({ eventId: 1, time: 100, flowFileUuid: 'ff-parent', type: 'CREATE', children: ['ff-child'] }),
    prov({ eventId: 2, time: 200, flowFileUuid: 'ff-child', type: 'FORK', parents: ['ff-parent'], relationship: 'split' }),
    prov({ eventId: 3, time: 300, flowFileUuid: 'ff-unrelated', type: 'DROP' }),
  ]);
  const bulletins = parseBulletinEntries(
    {
      bulletinBoard: {
        bulletins: [
          { id: 1, bulletin: { id: 1, sourceId: 'proc-1', sourceName: 'Groovy', level: 'ERROR', message: 'boom', timestamp: '00:00:00.400' } },
          { id: 2, bulletin: { id: 2, sourceId: 'proc-1', sourceName: 'Groovy', level: 'INFO', message: 'ok', timestamp: '00:00:00.500' } },
        ],
      },
    },
    0,
  );
  const all = mergeLogEntries(events, bulletins);

  const onlyChild = filterLogEntries(all, { flowFileUuid: 'ff-child', includeLineage: false });
  assert.equal(onlyChild.length, 1);

  const withLineage = filterLogEntries(all, { flowFileUuid: 'ff-child', includeLineage: true });
  assert.equal(withLineage.length, 2, 'include il flowfile padre collegato');

  const onlyErrors = filterLogEntries(all, { kind: 'bulletin', levels: ['ERROR'] });
  assert.equal(onlyErrors.length, 1);
  assert.equal(onlyErrors[0].kind, 'bulletin');

  const byText = filterLogEntries(all, { text: 'boom' });
  assert.equal(byText.length, 1);
});

test('formatLogText, formatLogJson e formatNiFiProvDate producono output validi', () => {
  const entries = provenanceToLogEntries([
    prov({ eventId: 7, relationship: 'success', details: '10 ms' }),
    prov({ eventId: 8, flowFileUuid: 'ff-2', relationship: 'success', details: '10 ms' }),
  ]);
  const txt = formatLogText(entries);
  assert.match(txt, /righe=2 .* flowfile=2/);
  assert.match(txt, /\[Instradato\] ExecuteScript \(x2\) \| ff=ff-2 -> success \(10 ms\)/);
  const parsed = JSON.parse(formatLogJson(entries));
  assert.equal(parsed[0].eventId, 7);
  assert.equal(formatNiFiProvDate(Date.UTC(2026, 0, 5, 8, 9, 10)), '01/05/2026 08:09:10 UTC');
});

test('compactLogRows e hideAutoDrop riducono il rumore di eventi consecutivi uguali', () => {
  const events = provenanceToLogEntries([
    prov({ eventId: 1, type: 'SEND', componentName: 'PutDB', flowFileUuid: 'ff-1' }),
    prov({ eventId: 2, type: 'DROP', componentName: 'PutDB', flowFileUuid: 'ff-1', details: 'Auto-Terminated by success Relationship' }),
    prov({ eventId: 3, type: 'SEND', componentName: 'PutDB', flowFileUuid: 'ff-2' }),
    prov({ eventId: 4, type: 'DROP', componentName: 'PutDB', flowFileUuid: 'ff-2', details: 'Auto-Terminated by success Relationship' }),
  ]);
  const clean = filterLogEntries(events, { hideAutoDrop: true });
  assert.equal(clean.length, 2, 'DROP auto-terminated nascosti');
  const rows = compactLogRows(clean);
  assert.equal(rows.length, 1, 'due SEND consecutivi sullo stesso processor vengono compattati');
  assert.equal(rows[0].count, 2);
});

test('parseStatusSnapshot e computeProgress calcolano code in ingresso, delta e ordine per attività', () => {
  const statusJson = {
    processGroupStatus: {
      aggregateSnapshot: {
        id: 'g-1',
        name: 'RootFlow',
        connectionStatusSnapshots: [
          { connectionStatusSnapshot: { id: 'c1', destinationId: 'p-groovy', flowFilesQueued: 12000 } },
        ],
        processorStatusSnapshots: [
          {
            processorStatusSnapshot: {
              id: 'p-split',
              name: 'SplitXml',
              runStatus: 'Running',
              activeThreadCount: 0,
              flowFilesIn: 11,
              flowFilesOut: 12010,
              taskCount: 1,
            },
          },
          {
            processorStatusSnapshot: {
              id: 'p-groovy',
              name: 'GroovyTransform',
              runStatus: 'Running',
              activeThreadCount: 2,
              flowFilesIn: 500,
              flowFilesOut: 500,
              taskCount: 500,
            },
          },
        ],
      },
    },
  };
  const snap = parseStatusSnapshot(statusJson);
  assert.equal(snap.procs.length, 2);
  const baseline = new Map([
    ['p-split', { in: 10, out: 10 }],
    ['p-groovy', { in: 0, out: 0 }],
  ]);
  const progress = computeProgress(snap.procs, baseline);
  assert.equal(progress[0].proc.id, 'p-groovy', 'chi ha thread attivi e coda va in cima');
  assert.equal(progress[0].proc.queuedIn, 12000);
  assert.equal(progress[0].deltaIn, 500);
  assert.equal(progress[1].deltaIn, 1);
  assert.equal(progress[1].deltaOut, 12000);
});
