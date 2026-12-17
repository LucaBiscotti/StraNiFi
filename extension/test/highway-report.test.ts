import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mdCell, reportFileName, reportMarkdown, stampText } from '../src/model/highway-report.ts';
import type { HwTest, RunResult } from '../src/model/highway.ts';

const hwTest = (counts: HwTest['expect']['counts'] = {}): HwTest =>
  ({ samples: [], sourceRuns: 1, timeoutSec: 30, keep: false, expect: { attrs: [], counts, content: [], showContent: true } }) as HwTest;

const result = (over: Partial<RunResult> = {}): RunResult => ({
  exits: [
    {
      key: 'success',
      label: 'success',
      to: ['Scrivi'],
      terminated: false,
      count: 2,
      flowfiles: [
        { uuid: 'u1', size: 100, attributes: { segreto: 'non-deve-uscire' }, content: 'CONTENUTO-RISERVATO' },
        { uuid: 'u2', size: 50, attributes: {} },
      ],
    },
  ],
  stuck: [],
  bulletins: [{ level: 'ERROR', source: 'Leggi', message: 'rotto\nsu due righe' }],
  notes: ['una nota'],
  stop: 'done',
  durationMs: 1500,
  samples: [],
  ...over,
});

test('resoconto: intestazione, esito, uscite, messaggi e note', () => {
  const md = reportMarkdown(result(), hwTest({ success: { min: 2 } }), { title: 'Leggi | file', at: new Date(2026, 11, 16, 9, 5, 3).getTime(), origin: 'https://nifi:8443' });
  assert.match(md, /^# Test di Autostrade: Leggi \| file/, 'il titolo deve aprire il resoconto');
  assert.match(md, /\*\*Data:\*\* 2026-12-16 09:05:03/, 'deve esserci la data locale');
  assert.match(md, /\*\*NiFi:\*\* https:\/\/nifi:8443/, "deve esserci l'indirizzo di NiFi");
  assert.match(md, /tutti i controlli rispettati/, "l'esito deve dire che i controlli sono rispettati");
  assert.match(md, /✅/, 'il controllo passato deve avere la spunta');
  assert.match(md, /\| success \| Scrivi \| 2 \| 150 B \|/, "l'uscita deve stare in tabella con i dati catturati");
  assert.match(md, /- \*\*ERROR\*\* Leggi: rotto su due righe/, 'il messaggio deve stare su una riga');
  assert.match(md, /- una nota/, 'le note devono esserci');
  assert.doesNotMatch(md, /CONTENUTO-RISERVATO|non-deve-uscire/, 'contenuti e attributi dei flowfile non devono finire nel resoconto');
});

test('resoconto: controllo fallito ed errore del test', () => {
  const md = reportMarkdown(result(), hwTest({ success: { min: 5 } }), { title: 'X', at: 0 });
  assert.match(md, /1 controlli non rispettati/, 'deve contare i controlli falliti');
  assert.match(md, /❌/, 'il controllo fallito deve avere la croce');
  const err = reportMarkdown(result({ error: 'NiFi non risponde' }), hwTest({ success: { min: 5 } }), { title: 'X', at: 0 });
  assert.match(err, /## Errore\n\n```\nNiFi non risponde\n```/, "l'errore deve stare nel suo blocco");
  assert.doesNotMatch(err, /## Controlli/, 'con un errore non si mostrano i controlli');
});

test('resoconto: cronometro e processor eseguiti', () => {
  const md = reportMarkdown(
    result({
      timing: { totalMs: 2500, firstMs: 800, how: 'nifi', arrived: [{ label: 'Fine', count: 2 }], elsewhere: [{ label: 'failure', count: 1, terminated: true }], stuck: 0, complete: false, original: true },
      procStats: [
        { id: 'A', name: 'Leggi', in: 2, out: 2, bytesIn: 10, bytesOut: 20, tasks: 4, workMs: 2000, firstMs: 0, lastMs: 1000, maxThreads: 2, routes: [{ name: 'failure', count: 1, bad: true }], errors: 1, warnings: 0, messages: ['boom'] },
        { id: 'P', name: 'Poco', in: 1, out: 1, bytesIn: 1, bytesOut: 1, tasks: 1, workMs: 5, maxThreads: 1, routes: [], errors: 0, warnings: 0, messages: [] },
        { id: 'B', name: 'Mai', in: 0, out: 0, bytesIn: 0, bytesOut: 0, tasks: 0, workMs: 0, maxThreads: 0, routes: [], errors: 0, warnings: 0, messages: [] },
      ],
    }),
    hwTest(),
    { title: 'Tratto', at: 0, flow: true },
  );
  assert.match(md, /\*\*Tipo:\*\* TEMPO sui processor originali/, 'deve dire che è un TEMPO sugli originali');
  assert.match(md, /\*\*Tempo totale:\*\* 2,50 s/, 'deve esserci il tempo totale');
  assert.match(md, /Usciti altrove \(failure, terminata\): 1/, 'devono esserci gli usciti altrove');
  assert.match(md, /\| Leggi \(più lento\) \| 2,00 s \| 500 ms \|/, 'il processor più lento deve essere segnato con lavoro e tempo a task');
  assert.match(md, /4 \(2 thread\)/, 'devono esserci i thread insieme');
  assert.match(md, /failure: 1 ⚠/, 'la relationship di errore deve essere segnata');
  assert.match(md, /\| Mai \| non eseguito \|/, 'il processor fermo deve risultare non eseguito');
  assert.match(md, /- \*\*Leggi:\*\* boom/, 'i messaggi del processor devono esserci');
});

test('mdCell protegge le barre e gli a capo', () => {
  assert.equal(mdCell('a|b\nc'), 'a\\|b c', 'barra protetta e a capo tolto');
  assert.equal(mdCell(''), ' ', 'una cella vuota resta una cella');
});

test('nome del file: solo caratteri sicuri e data', () => {
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
  assert.equal(stampText(at), '2026-01-02 03:04:05', 'data locale con zeri');
  assert.equal(reportFileName('Città / Leggi file!', at), 'stranifi-test-citta-leggi-file-2026-01-02_03-04-05.md', 'nome pulito');
  assert.equal(reportFileName('///', at), 'stranifi-test-test-2026-01-02_03-04-05.md', 'senza lettere usa "test"');
});

test('resoconto: dati incompleti non lo fanno fallire', () => {
  const r = result({
    bulletins: [{ level: 'WARNING', source: 'X', message: undefined as any }],
    exits: [{ key: 'k', label: 'k', to: undefined as any, terminated: false, count: 1, flowfiles: undefined as any }],
    procStats: [{ id: 'A', name: 'A', in: 1, out: 1, bytesIn: 0, bytesOut: 0, tasks: 1, workMs: 1, maxThreads: 1, routes: undefined as any, errors: 0, warnings: 0, messages: undefined as any }],
  });
  assert.doesNotThrow(() => reportMarkdown(r, hwTest(), { title: 'X', at: 0 }), 'campi mancanti non devono rompere il resoconto');
});
