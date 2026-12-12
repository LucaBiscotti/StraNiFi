import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attributeChanges,
  bytesToText,
  contentRef,
  diffHunks,
  eventsOf,
  flowFilesIn,
  guessField,
  lifeline,
  lineDiff,
  parseProvTime,
  pathOf,
  provenanceRequest,
  searchFields,
  viewerUrl,
} from '../src/model/provenance.ts';

const ev = (o: Record<string, unknown>) => ({
  id: String(o.eventId),
  eventTime: '12/12/2026 19:25:01.000 CET',
  eventType: 'ATTRIBUTES_MODIFIED',
  flowFileUuid: 'aaa',
  componentId: 'c1',
  componentName: 'Proc',
  componentType: 'UpdateAttribute',
  groupId: 'g1',
  attributes: [],
  parentUuids: [],
  childUuids: [],
  ...o,
});

// Risposta di GET /provenance/{id} come la dà NiFi, in disordine.
const response = {
  provenance: {
    finished: true,
    results: {
      provenanceEvents: [
        ev({ eventId: 12, eventTime: '12/12/2026 19:25:03.500 CET', eventType: 'DROP', componentName: 'Scrivi', attributes: [{ name: 'filename', value: 'a.csv', previousValue: 'a.csv' }] }),
        ev({
          eventId: 10,
          eventTime: '12/12/2026 19:25:01.000 CET',
          eventType: 'CREATE',
          componentName: 'Genera',
          componentType: 'GenerateFlowFile',
          attributes: [{ name: 'filename', value: 'a.csv', previousValue: null }],
        }),
        ev({
          eventId: 11,
          eventTime: '12/12/2026 19:25:02.250 CET',
          eventType: 'CONTENT_MODIFIED',
          componentName: 'Trasforma',
          inputContentAvailable: true,
          outputContentAvailable: true,
          contentEqual: false,
          attributes: [
            { name: 'filename', value: 'a.csv', previousValue: 'a.csv' },
            { name: 'mime.type', value: 'application/json', previousValue: 'text/csv' },
            { name: 'stato', value: 'ok', previousValue: null },
            { name: 'tmp', value: null, previousValue: 'x' },
          ],
        }),
        ev({ eventId: 13, flowFileUuid: 'bbb', eventTime: '12/12/2026 19:26:00.000 CET', eventType: 'CREATE', componentName: 'Genera', attributes: [{ name: 'filename', value: 'a.csv', previousValue: null }] }),
      ],
    },
  },
};

test('campi di ricerca e scelta automatica', () => {
  const fields = searchFields({ provenanceOptions: { searchableFields: [{ id: 'EventType', label: 'Event Type' }, { id: 'FlowFileUUID', label: 'FlowFile UUID' }, { id: 'Filename', label: 'Filename' }] } });
  assert.equal(fields.length, 3);
  assert.equal(guessField('7a1f3c2e-1b2d-4e5f-8a9b-0c1d2e3f4a5b', fields), 'FlowFileUUID');
  assert.equal(guessField('report.csv', fields), 'Filename');
  assert.deepEqual(provenanceRequest('Filename', ' a.csv ').provenance.request.searchTerms, { Filename: { value: 'a.csv', inverse: false } });
});

test('ora degli eventi nel formato di NiFi', () => {
  assert.equal(parseProvTime('12/12/2026 19:25:01.5 CET'), Date.UTC(2026, 11, 12, 19, 25, 1, 500));
  assert.ok(isNaN(parseProvTime('ieri')));
});

test('flowfile trovati e linea di vita in ordine', () => {
  const events = eventsOf(response);
  const hits = flowFilesIn(events);
  assert.deepEqual(
    hits.map((h) => [h.uuid, h.events, h.filename, h.lastType]),
    [
      ['bbb', 1, 'a.csv', 'CREATE'],
      ['aaa', 3, 'a.csv', 'DROP'],
    ],
    'prima il flowfile visto più di recente',
  );
  const steps = lifeline(events, 'aaa');
  assert.deepEqual(
    steps.map((s) => s.event.eventId),
    [10, 11, 12],
  );
  assert.deepEqual(pathOf(steps), ['Genera', 'Trasforma', 'Scrivi']);
  assert.equal(steps[0].label, 'creato');
  assert.equal(steps[1].waitMs, 1250);
  assert.equal(steps[1].canCompare, true, 'contenuto cambiato e disponibile prima e dopo');
  assert.equal(steps[2].canCompare, false);
  assert.deepEqual(attributeChanges(steps[1].event), [
    { name: 'mime.type', kind: 'changed', before: 'text/csv', after: 'application/json' },
    { name: 'stato', kind: 'added', before: null, after: 'ok' },
    { name: 'tmp', kind: 'removed', before: 'x', after: null },
  ]);
});

test('indirizzi del contenuto e del visualizzatore', () => {
  const ref = contentRef('https://h:8443', { id: '11', clusterNodeId: 'n 1' }, 'output');
  assert.equal(ref, 'https://h:8443/nifi-api/provenance-events/11/content/output?clusterNodeId=n%201');
  assert.equal(viewerUrl('https://h:8443', 2, ref), `https://h:8443/nifi/#/content-viewer?ref=${encodeURIComponent(ref)}`);
  assert.ok(viewerUrl('https://h:9443', 1, ref).startsWith('https://h:9443/nifi-content-viewer/?ref='));
});

test('confronto del contenuto riga per riga', () => {
  const d = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne')!;
  assert.deepEqual(
    d.map((l) => `${l.kind === 'same' ? ' ' : l.kind === 'add' ? '+' : '-'}${l.text}`),
    [' a', '-b', '+B', ' c', ' d', '+e'],
  );
  assert.deepEqual(lineDiff('x', 'x'), [{ kind: 'same', text: 'x', a: 1, b: 1 }]);
  const long = Array.from({ length: 50 }, (_, i) => `r${i}`);
  const changed = [...long];
  changed[25] = 'cambiata';
  const hunks = diffHunks(lineDiff(long.join('\n'), changed.join('\n'))!, 2);
  assert.equal(hunks[0], null, 'tratto uguale iniziale nascosto');
  assert.deepEqual(
    hunks.filter((h) => h).map((h) => h!.text),
    ['r23', 'r24', 'r25', 'cambiata', 'r26', 'r27'],
  );
  assert.equal(bytesToText(new Uint8Array([104, 105])), 'hi');
  assert.equal(bytesToText(new Uint8Array([0, 1, 2])), undefined, 'binario');
});
