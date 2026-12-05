import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromEL, toEL, type ConditionSet } from '../src/model/el.ts';
import { playgroundLink, readPlaygroundLink } from '../src/model/jolt.ts';
import { describe as describeSchedule, fromNiFi, parseText, toNiFi, type Schedule } from '../src/model/schedule.ts';

test('scheduling: testo libero', () => {
  assert.deepEqual(parseText('ogni 5 minuti'), { mode: 'every', amount: 5, unit: 'min' });
  assert.deepEqual(parseText('ogni ora'), { mode: 'every', amount: 1, unit: 'hour' });
  assert.deepEqual(parseText('30s'), { mode: 'every', amount: 30, unit: 'sec' });
  assert.deepEqual(parseText('continuo'), { mode: 'continuous' });
  assert.deepEqual(parseText('alle 8:30'), { mode: 'at', times: ['08:30'], days: [] });
  assert.deepEqual(parseText('nei giorni feriali alle 8.30'), { mode: 'at', times: ['08:30'], days: ['MON', 'TUE', 'WED', 'THU', 'FRI'] });
  assert.deepEqual(parseText('lunedì e mercoledì alle 9 e alle 17'), { mode: 'at', times: ['09:00', '17:00'], days: ['MON', 'WED'] });
  assert.deepEqual(parseText('0 0/5 * * * ?'), { mode: 'cron', expr: '0 0/5 * * * ?' });
  assert.equal(parseText('boh'), undefined);
});

test('scheduling: verso NiFi e ritorno', () => {
  assert.deepEqual(toNiFi({ mode: 'every', amount: 5, unit: 'min' }), { strategy: 'TIMER_DRIVEN', period: '5 min' });
  assert.deepEqual(toNiFi({ mode: 'continuous' }), { strategy: 'TIMER_DRIVEN', period: '0 sec' });
  assert.deepEqual(toNiFi({ mode: 'at', times: ['08:30'], days: [] }), { strategy: 'CRON_DRIVEN', period: '0 30 8 * * ?' });
  assert.deepEqual(toNiFi({ mode: 'at', times: ['08:30', '17:30'], days: ['MON', 'TUE', 'WED', 'THU', 'FRI'] }), {
    strategy: 'CRON_DRIVEN',
    period: '0 30 8,17 ? * MON-FRI',
  });
  assert.deepEqual(toNiFi({ mode: 'at', times: ['09:00'], days: ['MON', 'WED'] }), { strategy: 'CRON_DRIVEN', period: '0 0 9 ? * MON,WED' });
  assert.ok('error' in toNiFi({ mode: 'at', times: ['08:30', '17:15'], days: [] }));

  const cases: Schedule[] = [
    { mode: 'every', amount: 5, unit: 'min' },
    { mode: 'at', times: ['08:30', '17:30'], days: ['MON', 'TUE', 'WED', 'THU', 'FRI'] },
    { mode: 'at', times: ['09:00'], days: ['MON', 'WED'] },
    { mode: 'at', times: ['06:00'], days: [] },
  ];
  for (const s of cases) {
    const n = toNiFi(s);
    assert.ok(!('error' in n));
    assert.deepEqual(fromNiFi(n as any), s);
  }
  assert.deepEqual(fromNiFi({ strategy: 'TIMER_DRIVEN', period: '1 hour' }), { mode: 'every', amount: 1, unit: 'hour' });
  assert.deepEqual(fromNiFi({ strategy: 'TIMER_DRIVEN', period: '0 sec' }), { mode: 'continuous' });
  assert.deepEqual(fromNiFi({ strategy: 'CRON_DRIVEN', period: '0 0/5 * * * ?' }), { mode: 'cron', expr: '0 0/5 * * * ?' });
  assert.equal(describeSchedule({ mode: 'at', times: ['08:30'], days: ['MON', 'TUE', 'WED', 'THU', 'FRI'] }), 'nei giorni feriali alle 08:30');
});

test('RouteOnAttribute: condizioni <-> EL', () => {
  const set: ConditionSet = {
    join: 'and',
    conditions: [
      { attribute: 'mime.type', op: 'equals', value: 'application/json' },
      { attribute: 'http status', op: 'ge', value: '400' },
      { attribute: 'note', op: 'contains', value: "l'ultimo" },
    ],
  };
  const el = toEL(set);
  assert.equal(el, "${mime.type:equals('application/json'):and(${'http status':toNumber():ge(400)}):and(${note:contains('l\\'ultimo')})}");
  assert.deepEqual(fromEL(el), set);
  const single = toEL({ join: 'or', conditions: [{ attribute: 'x', op: 'exists', value: '' }] });
  assert.equal(single, '${x:isNull():not()}');
  assert.deepEqual(fromEL(single), { join: 'and', conditions: [{ attribute: 'x', op: 'exists', value: '' }] });
  assert.equal(fromEL("${x:equals('a'):and(${y:equals('b')}):or(${z:isNull()})}"), undefined); // and+or misti: editor avanzato
  assert.equal(fromEL('${literal(true)}'), undefined);
});

test('Jolt playground: link andata e ritorno', () => {
  const st = { dsl: 'jolt-transform-card', spec: '[{"operation":"shift","spec":{"a":"b"}}]', input: '{"a":"è"}', expected: '' };
  const link = playgroundLink(st);
  assert.match(link, /playground\.html#s=/);
  const back = readPlaygroundLink(link)!;
  assert.deepEqual(back, st);
  assert.equal(readPlaygroundLink('https://example.com'), undefined);
});
