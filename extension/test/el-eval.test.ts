import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeJson, evaluateEl, formatDate, javaDouble, nifiCheckSpec, parseAttributes, parseDate, readNifiCheck } from '../src/model/el-eval.ts';

const attributes = { filename: 'report_2026-12-12.csv', size: '1500', 'my attr': 'Ciao', empty: '  ', list: 'a,b,c', json: '{"user":{"name":"Ada","tags":["x","y"]}}', flag: 'true', when: '2026-12-12 19:25:01' };
const now = new Date(Date.UTC(2026, 11, 12, 18, 25, 1, 123));
const ev = (expr: string) => evaluateEl(expr, { attributes, now, timeZone: 'UTC', uuid: () => 'u-1', random: () => 0.5 });
const val = (expr: string) => {
  const r = ev(expr);
  assert.ok(r.ok, `${expr}: errore inatteso ${r.error}`);
  return r.value;
};

test('attributi, testo libero e più espressioni', () => {
  assert.equal(val('${filename}'), 'report_2026-12-12.csv');
  assert.equal(val("${'my attr'}"), 'Ciao');
  assert.equal(val('nome: ${filename:substringBefore(".")} (${size} byte)'), 'nome: report_2026-12-12 (1500 byte)');
  assert.equal(val('${missing}'), '', 'un attributo che manca diventa testo vuoto');
  assert.equal(val('costa $${size}'), 'costa ${size}', '$${ è un ${ letterale');
  assert.equal(val('$$$${size}'), '$${size}');
  assert.equal(val('$${size} e ${size}'), '${size} e 1500');
  assert.equal(val('prezzo $5'), 'prezzo $5');
});

test('funzioni di testo', () => {
  assert.equal(val('${filename:toUpper()}'), 'REPORT_2026-12-12.CSV');
  assert.equal(val('${filename:substring(0, 6)}'), 'report');
  assert.equal(val('${filename:substring(7)}'), '2026-12-12.csv');
  assert.equal(val("${filename:substringAfterLast('.')}"), 'csv');
  assert.equal(val("${filename:substringAfter('zzz')}"), 'report_2026-12-12.csv', 'separatore assente: tutto il soggetto');
  assert.equal(val("${filename:replace('-', '/')}"), 'report_2026/12/12.csv');
  assert.equal(val("${filename:replaceAll('(\\d{4})-(\\d{2})-(\\d{2})', '$3.$2.$1')}"), 'report_12.12.2026.csv');
  assert.equal(val("${filename:replaceFirst('\\d', 'X')}"), 'report_X026-12-12.csv');
  assert.equal(val("${missing:replaceNull('def')}"), 'def');
  assert.equal(val("${empty:replaceEmpty('vuoto')}"), 'vuoto');
  assert.equal(val("${size:padLeft(8, '0')}"), '00001500');
  assert.equal(val('${size:padRight(6)}'), '1500__', 'carattere predefinito: _');
  assert.equal(val("${'my attr':append('!'):prepend('>')}"), '>Ciao!');
  assert.equal(val('${empty:trim():length()}'), '0');
  assert.equal(val("${list:getDelimitedField(2)}"), 'b');
  assert.equal(val("${literal('a b&c'):urlEncode()}"), 'a+b%26c');
  assert.equal(val("${literal('a+b%26c'):urlDecode()}"), 'a b&c');
  assert.equal(val("${literal('Ciao è'):base64Encode()}"), 'Q2lhbyDDqA==');
  assert.equal(val("${literal('Q2lhbyDDqA=='):base64Decode()}"), 'Ciao è');
  assert.equal(val("${literal('<a href=\"x\">'):escapeXml()}"), '&lt;a href=&quot;x&quot;&gt;');
  assert.equal(val("${literal('a,b'):escapeCsv()}"), '"a,b"');
  assert.equal(val("${json:jsonPath('$.user.name')}"), 'Ada');
  assert.equal(val("${json:jsonPath('$.user.tags')}"), '["x","y"]');
  assert.equal(val("${json:jsonPath('$.nessuno')}"), '');
  assert.equal(val('${literal("x"):repeat(3)}'), 'xxx');
});

test('condizioni e ifElse', () => {
  assert.equal(val("${filename:endsWith('.csv')}"), 'true');
  assert.equal(val("${filename:contains('2026'):and(${size:gt(1000)})}"), 'true');
  assert.equal(val("${filename:startsWith('x'):or(${missing:isNull()})}"), 'true');
  assert.equal(val("${filename:matches('report_.*\\.csv')}"), 'true');
  assert.equal(val("${filename:matches('report')}"), 'false', 'matches vuole tutto il testo');
  assert.equal(val("${filename:find('\\d{4}')}"), 'true');
  assert.equal(val('${empty:isEmpty()}'), 'true');
  assert.equal(val('${missing:isEmpty()}'), 'true');
  assert.equal(val('${size:notNull():not()}'), 'false');
  assert.equal(val("${size:gt(2000):ifElse('grande', 'piccolo')}"), 'piccolo');
  assert.equal(val("${flag:ifElse('sì', 'no')}"), 'sì');
  assert.equal(val("${size:equals('1500')}"), 'true');
  assert.equal(val("${size:equals(1500)}"), 'true');
  assert.equal(val("${'my attr':equalsIgnoreCase('CIAO')}"), 'true');
  assert.equal(val("${size:in('1', '1500')}"), 'true');
  assert.equal(val("${filename:indexOf('_')}"), '6');
  assert.equal(ev('${filename:endsWith(".csv")}').type, 'boolean');
});

test('numeri: interi e decimali come in Java', () => {
  assert.equal(val('${size:plus(1)}'), '1501');
  assert.equal(val('${size:divide(1000)}'), '1', 'divisione intera');
  assert.equal(val('${size:toDecimal():divide(1000)}'), '1.5');
  assert.equal(val('${size:divide(1000.0)}'), '1.5');
  assert.equal(val('${size:multiply(2):minus(1)}'), '2999');
  assert.equal(val('${size:mod(7)}'), '2');
  assert.equal(val('${size:toNumber():toDecimal()}'), '1500.0');
  assert.equal(val('${size:toRadix(16)}'), '5dc');
  assert.equal(val("${literal('ff'):fromRadix(16)}"), '255');
  assert.equal(val("${literal(2):math('pow', 10)}"), '1024.0');
  assert.equal(val("${literal(-3):math('abs')}"), '3');
  assert.equal(ev('${size:plus(1)}').type, 'number');
  const bad = ev('${filename:plus(1)}');
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /non è un numero/);
  assert.equal(javaDouble(3), '3.0');
  assert.equal(javaDouble(12345678), '1.2345678E7');
});

test('date: now, format, toDate con fuso orario', () => {
  assert.equal(val("${now():format('yyyy-MM-dd HH:mm:ss.SSS')}"), '2026-12-12 18:25:01.123');
  assert.equal(val("${now():format('dd/MM/yy HH:mm', 'Europe/Rome')}"), '12/12/26 19:25');
  assert.equal(val("${now():format(\"EEE, d MMM yyyy hh:mm a z\")}"), 'Sat, 12 Dec 2026 06:25 PM UTC');
  assert.equal(val("${now():format(\"yyyy-MM-dd'T'HH:mm:ssXXX\")}"), '2026-12-12T18:25:01Z');
  assert.equal(val("${when:toDate('yyyy-MM-dd HH:mm:ss', 'Europe/Rome'):toNumber()}"), String(Date.UTC(2026, 11, 12, 18, 25, 1)));
  assert.equal(val("${when:toDate('yyyy-MM-dd HH:mm:ss'):format('yyyyMMdd')}"), '20261212');
  assert.equal(val("${literal('20261212'):toDate('yyyyMMdd'):format('dd.MM.yyyy')}"), '12.12.2026');
  assert.equal(val("${now():toNumber():format('yyyy')}"), '2026', 'i millisecondi si formattano come date');
  assert.equal(val("${now():minus(86400000):format('yyyy-MM-dd')}"), '2026-12-11');
  const r = ev('${now()}');
  assert.equal(r.type, 'date');
  assert.equal(r.value, 'Sat Dec 12 18:25:01 UTC 2026');
  assert.ok(r.volatile, 'now() cambia a ogni valutazione');
  const bad = ev("${filename:toDate('yyyy-MM-dd')}");
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /Non riesco a leggere la data/);
  assert.equal(formatDate(new Date(Date.UTC(2026, 6, 1, 0, 0)), 'Z', 'Europe/Rome'), '+0200', 'ora legale');
  assert.equal(parseDate('2026-07-01 02:00', 'yyyy-MM-dd HH:mm', 'Europe/Rome').toISOString(), '2026-07-01T00:00:00.000Z');
  assert.equal(parseDate('01/02/2026 10:00 +0100', 'dd/MM/yyyy HH:mm Z').toISOString(), '2026-02-01T09:00:00.000Z');
});

test('funzioni senza soggetto e su più attributi', () => {
  assert.equal(val('${UUID()}'), 'u-1');
  assert.equal(val("${literal('x'):toUpper()}"), 'X');
  assert.equal(val("${allAttributes('size', 'flag'):notNull()}"), 'true');
  assert.equal(val("${allAttributes('size', 'missing'):notNull()}"), 'false');
  assert.equal(val("${anyAttribute('size', 'missing'):isNull()}"), 'true');
  assert.equal(val("${allMatchingAttributes('fil.*', 'si.*'):isEmpty()}"), 'false');
  assert.equal(val("${allDelineatedValues(${list}, ','):join('|')}"), 'a|b|c');
  assert.equal(val("${anyDelineatedValue(${list}, ','):equals('b')}"), 'true');
  assert.equal(val("${allAttributes('size', 'flag'):isEmpty():count()}"), '0');
});

test('parametri, errori di sintassi e funzioni non supportate', () => {
  const p = evaluateEl('#{host}:${size}', { attributes, parameters: { host: 'db1' } });
  assert.equal(p.value, 'db1:1500');
  const unknownParam = ev('#{host}');
  assert.deepEqual(unknownParam.unsupported, ['#{host}']);
  const syntax = ev('${filename:toUpper(}');
  assert.equal(syntax.ok, false);
  assert.match(syntax.error!, /posizione/);
  assert.equal(ev('${filename').ok, false, 'manca la }');
  assert.match(ev("${filename:toUpper('x')}").error!, /servono 0 argomenti/);
  assert.match(ev('${filename:toupper()}').error!, /Funzione sconosciuta: toupper/);
  const hash = ev("${filename:hash('SHA-256')}");
  assert.ok(hash.ok);
  assert.deepEqual(hash.unsupported, ['hash'], 'hash esiste in NiFi ma qui non si calcola');
  assert.match(ev("${filename:substring(50)}").error!, /fuori dal testo/);
});

test('attributi di esempio da righe o da JSON', () => {
  assert.deepEqual(parseAttributes('filename=a.csv\n# commento\nmime.type: text/csv\nvuoto='), { attributes: { filename: 'a.csv', 'mime.type': 'text/csv', vuoto: '' }, errors: [] });
  assert.deepEqual(parseAttributes('{"a": 1, "b": null}').attributes, { a: '1', b: '' });
  assert.equal(parseAttributes('solo testo').errors.length, 1);
});

test('verifica con NiFi: la spec Jolt protegge testo e risultati', () => {
  const spec = nifiCheckSpec('Ciao "${filename:toUpper()}"\n');
  assert.ok(spec);
  assert.equal(spec, '[{"operation":"default","spec":{"r":"Ciao \\"${filename:toUpper():escapeJson()}\\"\\n"}}]');
  assert.equal(nifiCheckSpec("${allAttributes('a','b'):isEmpty()}"), '[{"operation":"default","spec":{"r":"${allAttributes(\'a\',\'b\'):isEmpty()}"}}]', 'condizione su più attributi: niente escapeJson');
  assert.equal(nifiCheckSpec('${a'), undefined);
  // Il testo valutato con i valori resta un JSON valido anche con virgolette e a capo nel risultato.
  const evaluated = spec.replace('${filename:toUpper():escapeJson()}', escapeJson('A"B\nC'));
  assert.equal(readNifiCheck(JSON.parse(evaluated)[0].spec), 'Ciao "A"B\nC"\n');
  assert.equal(readNifiCheck({ r: 5 }), '5');
  assert.equal(readNifiCheck('x'), undefined);
});
