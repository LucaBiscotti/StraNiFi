import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { isAvroFile, readAvroFile } from '../src/model/avro-file.ts';
import { inflate } from '../src/model/compress.ts';
import {
  decodeText,
  detectFormat,
  downloadName,
  findMatches,
  firstMatchAfter,
  guessDelimiter,
  guessEncoding,
  hexDump,
  isWellFormedXml,
  lineEnd,
  lineOf,
  looksBinary,
  matchRows,
  parseCsv,
  prettyJson,
  prettyNdjson,
  prettyXml,
  safeOpenType,
  splitLines,
  tableFromCsv,
  tableFromRecords,
  tableText,
} from '../src/model/content-view.ts';
import { parseRef, siblingRef, sortAttributes, viewerTarget, withRef } from '../src/nifi/content-ref.ts';
import { snappyLiteral } from './helpers/parquet-writer.ts';

const enc = (s: string) => new TextEncoder().encode(s);

// ---------------------------------------------------------------- Avro (scrittore minimo per i test)

function avroWriter() {
  const out: number[] = [];
  const w = {
    out,
    long(n: number | bigint) {
      let v = BigInt(n);
      v = v >= 0n ? v << 1n : (-v << 1n) - 1n;
      do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v > 0n) b |= 0x80;
        out.push(b);
      } while (v > 0n);
    },
    bytes(b: Uint8Array) {
      w.long(b.length);
      out.push(...b);
    },
    str(s: string) {
      w.bytes(enc(s));
    },
    double(n: number) {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, n, true);
      out.push(...b);
    },
  };
  return w;
}

const avroSchema = {
  type: 'record',
  name: 'Ordine',
  namespace: 'it.test',
  fields: [
    { name: 'id', type: 'long' },
    { name: 'cliente', type: ['null', 'string'] },
    { name: 'importo', type: { type: 'bytes', logicalType: 'decimal', precision: 9, scale: 2 } },
    { name: 'quando', type: { type: 'long', logicalType: 'timestamp-millis' } },
    { name: 'giorno', type: { type: 'int', logicalType: 'date' } },
    { name: 'stato', type: { type: 'enum', name: 'Stato', symbols: ['NUOVO', 'SPEDITO'] } },
    { name: 'righe', type: { type: 'array', items: { type: 'record', name: 'Riga', fields: [{ name: 'sku', type: 'string' }, { name: 'q', type: 'int' }] } } },
    { name: 'extra', type: { type: 'map', values: 'double' } },
    { name: 'altra', type: ['null', 'Riga'] },
  ],
};

function avroRecords(): number[] {
  const w = avroWriter();
  // record 1
  w.long(1);
  w.long(1);
  w.str('Rossi');
  w.bytes(Uint8Array.of(0x04, 0xd2)); // 1234 → 12.34
  w.long(1700000000123);
  w.long(19000);
  w.long(1);
  w.long(2); // 2 righe
  w.str('A1');
  w.long(3);
  w.str('B2');
  w.long(1);
  w.long(0);
  w.long(1); // mappa con una voce
  w.str('sconto');
  w.double(0.5);
  w.long(0);
  w.long(1); // altra: Riga
  w.str('C3');
  w.long(7);
  // record 2
  w.long(2 ** 60);
  w.long(0); // cliente null
  w.bytes(Uint8Array.of(0xff)); // -1 → -0.01
  w.long(0);
  w.long(0);
  w.long(0);
  w.long(-1); // blocco con dimensione in byte
  w.long(4);
  w.str('Z9');
  w.long(2);
  w.long(0);
  w.long(0);
  w.long(0);
  return w.out;
}

function avroFile(codec: 'null' | 'deflate' | 'snappy'): Uint8Array {
  const w = avroWriter();
  w.out.push(0x4f, 0x62, 0x6a, 1);
  w.long(2);
  w.str('avro.schema');
  w.str(JSON.stringify(avroSchema));
  w.str('avro.codec');
  w.str(codec);
  w.long(0);
  const sync = Array.from({ length: 16 }, (_, i) => i * 7);
  w.out.push(...sync);
  const data = Uint8Array.from(avroRecords());
  const block = codec === 'deflate' ? new Uint8Array(deflateRawSync(data)) : codec === 'snappy' ? Uint8Array.from([...snappyLiteral(data), 0, 0, 0, 0]) : data;
  w.long(2);
  w.long(block.length);
  w.out.push(...block, ...sync);
  return Uint8Array.from(w.out);
}

const avroExpected = [
  {
    id: 1,
    cliente: 'Rossi',
    importo: 12.34,
    quando: '2023-11-14T22:13:20.123Z',
    giorno: '2022-01-08',
    stato: 'SPEDITO',
    righe: [
      { sku: 'A1', q: 3 },
      { sku: 'B2', q: 1 },
    ],
    extra: { sconto: 0.5 },
    altra: { sku: 'C3', q: 7 },
  },
  {
    id: String(2n ** 60n),
    cliente: null,
    importo: -0.01,
    quando: '1970-01-01T00:00:00.000Z',
    giorno: '1970-01-01',
    stato: 'NUOVO',
    righe: [{ sku: 'Z9', q: 2 }],
    extra: {},
    altra: null,
  },
];

test('avro: file con schema incorporato, senza compressione, deflate e snappy', async () => {
  for (const codec of ['null', 'deflate', 'snappy'] as const) {
    const f = avroFile(codec);
    assert.ok(isAvroFile(f));
    const r = await readAvroFile(f);
    assert.equal(r.codec, codec);
    assert.deepEqual(r.records, avroExpected, codec);
    assert.equal(r.blocks, 1);
  }
  const few = await readAvroFile(avroFile('null'), { maxRows: 1 });
  assert.equal(few.records.length, 1);
  assert.equal(few.truncated, true);
  const broken = avroFile('null');
  broken[broken.length - 1] ^= 0xff;
  await assert.rejects(readAvroFile(broken), /sincronizzazione/);
});

// ---------------------------------------------------------------- formati

test('formato: firme dei file, testo, JSON, XML, CSV', async () => {
  assert.equal(detectFormat(new Uint8Array(0), ''), 'empty');
  assert.equal(detectFormat(avroFile('null'), undefined), 'avro');
  assert.equal(detectFormat(new Uint8Array(gzipSync(enc('ciao'))), undefined), 'gzip');
  assert.equal(detectFormat(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0, 0), undefined), 'image');
  assert.equal(detectFormat(enc('%PDF-1.7'), '%PDF-1.7'), 'pdf');
  const t = (s: string, hints = {}) => detectFormat(enc(s), s, hints);
  assert.equal(t('{"a": 1}'), 'json');
  assert.equal(t('  [1, 2]'), 'json');
  assert.equal(t('{"a":1}\n{"a":2}\n'), 'ndjson');
  assert.equal(t('{"a":1'), 'text');
  assert.equal(t('<?xml version="1.0"?><a/>'), 'xml');
  assert.equal(t('<root><a>1</a></root>'), 'xml');
  assert.equal(t('<!DOCTYPE html><html></html>'), 'html');
  assert.equal(t('id;nome\n1;"Rossi; Mario"\n2;Bianchi\n'), 'csv');
  assert.equal(t('una riga di testo\nun\'altra'), 'text');
  assert.equal(t('a: 1', { mime: 'application/yaml' }), 'yaml');
  assert.equal(t('x', { filename: 'dati.csv' }), 'csv');
  assert.equal(looksBinary(Uint8Array.of(1, 2, 0, 3)), true);
  assert.equal(looksBinary(enc('àèìòù\n\t')), false);
  // gzip si decomprime e poi si riconosce il contenuto.
  assert.equal(new TextDecoder().decode(await inflate(new Uint8Array(gzipSync(enc('{"x":1}'))), 'gzip')), '{"x":1}');
});

test('testo: codifiche', () => {
  assert.equal(guessEncoding(enc('città')), 'utf-8');
  assert.equal(guessEncoding(Uint8Array.of(0x63, 0xe0)), 'windows-1252');
  assert.equal(decodeText(Uint8Array.of(0x63, 0xe0), 'windows-1252'), 'cà');
  assert.equal(guessEncoding(Uint8Array.of(0xff, 0xfe, 0x61, 0)), 'utf-16le');
  assert.equal(decodeText(Uint8Array.of(0xff, 0xfe, 0x61, 0), 'utf-16le'), 'a');
});

test('JSON e XML indentati', () => {
  const big = '{"id":12345678901234567890,"a":[1,{"b":"x, y: {z}"}],"e":{},"l":[ ],"s":"q\\"uote"}';
  assert.equal(
    prettyJson(big),
    '{\n  "id": 12345678901234567890,\n  "a": [\n    1,\n    {\n      "b": "x, y: {z}"\n    }\n  ],\n  "e": {},\n  "l": [],\n  "s": "q\\"uote"\n}',
  );
  assert.deepEqual(JSON.parse(prettyJson('[1,2]')), [1, 2]);
  assert.equal(prettyNdjson('{"a":1}\n\n{"b":2}'), '{\n  "a": 1\n}\n\n{\n  "b": 2\n}');
  assert.equal(
    prettyXml('<?xml version="1.0"?><a x="1"><b>testo</b><c/><d><e></e></d><!-- nota --></a>'),
    '<?xml version="1.0"?>\n<a x="1">\n  <b>testo</b>\n  <c/>\n  <d>\n    <e></e>\n  </d>\n  <!-- nota -->\n</a>',
  );
  assert.equal(isWellFormedXml('<a><b/></a>'), true);
  assert.equal(isWellFormedXml('<a><b></a>'), false);
});

test('CSV: separatore, virgolette, intestazione, tabella come testo', () => {
  assert.equal(guessDelimiter('a,b,c\n1,2,3'), ',');
  assert.equal(guessDelimiter('a;b\n"1;5";2'), ';');
  assert.equal(guessDelimiter('a\tb\n1\t2'), '\t');
  assert.equal(guessDelimiter('solo testo'), undefined);
  assert.deepEqual(parseCsv('a,"b ""c""",d\r\n1,"x\ny",3', ','), [
    ['a', 'b "c"', 'd'],
    ['1', 'x\ny', '3'],
  ]);
  const t = tableFromCsv('nome;età\nRossi;40\n', ';');
  assert.deepEqual(t, { columns: ['nome', 'età'], rows: [['Rossi', '40']] });
  assert.deepEqual(tableFromCsv('1,2\n3,4', ',').columns, ['colonna 1', 'colonna 2']);
  assert.equal(tableText({ columns: ['a', 'b'], rows: [['1', 'x\ty']] }), 'a\tb\r\n1\t"x\ty"');
  const r = tableFromRecords([{ a: 1, b: { c: 2 } }, { a: null, d: [1] }]);
  assert.deepEqual(r, { columns: ['a', 'b', 'd'], rows: [['1', '{"c":2}', ''], ['', '', '[1]']] });
  assert.deepEqual(matchRows(r, 'C":2'), [0]);
  assert.deepEqual(matchRows(r, 'C":2', { caseSensitive: true }), []);
});

test('esadecimale', () => {
  const h = hexDump(enc('Ciao, NiFi!\n\u0000AB'));
  assert.equal(h, '00000000  43 69 61 6f 2c 20 4e 69  46 69 21 0a 00 41 42     |Ciao, NiFi!..AB|');
  assert.match(hexDump(new Uint8Array(40), 16), /altri 24 byte/);
});

test('righe: spezzate oltre la larghezza, numeri di riga, \\r\\n', () => {
  const text = 'abcdefgh\r\nxy\n\nz';
  const l = splitLines(text, 3);
  assert.deepEqual(l.starts, [0, 3, 6, 10, 13, 14]);
  assert.deepEqual(l.numbers, [1, 0, 0, 2, 3, 4]);
  assert.equal(l.count, 4);
  assert.equal(l.maxLen, 3);
  const seg = (k: number) => text.slice(l.starts[k], lineEnd(text, l, k));
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(seg), ['abc', 'def', 'gh', 'xy', '', 'z']);
  assert.equal(lineOf(l, 7), 2);
  assert.equal(lineOf(l, 14), 5);
});

test('ricerca: testo, maiuscole, parola intera, regex, errori', () => {
  const t = 'Errore: errore grave. ERRORE! errori';
  assert.equal(findMatches(t, 'errore').length, 3);
  assert.equal(findMatches(t, 'errore', { caseSensitive: true }).length, 1);
  assert.deepEqual(findMatches(t, 'errore', { wholeWord: true }).map((m) => m.start), [0, 8, 22]);
  assert.equal(findMatches(t, 'err', { wholeWord: true }).length, 0);
  assert.deepEqual(findMatches(t, 'err\\w+i', { regex: true }).map((m) => t.slice(m.start, m.end)), ['errori']);
  assert.deepEqual(findMatches('a.b', '.'), [{ start: 1, end: 2 }]);
  assert.throws(() => findMatches(t, '(', { regex: true }));
  assert.deepEqual(findMatches(t, 'x*', { regex: true }), []);
  const m = findMatches('aaa aaa aaa', 'aaa');
  assert.equal(firstMatchAfter(m, 0), 0);
  assert.equal(firstMatchAfter(m, 3), 1);
  assert.equal(firstMatchAfter(m, 100), 3);
});

test('file: nome da scaricare e tipo sicuro per una scheda nuova', () => {
  assert.equal(downloadName('dati.parquet', 'parquet'), 'dati.parquet');
  assert.equal(downloadName('12345', 'json'), '12345.json');
  assert.equal(downloadName(undefined, 'image', 'image/jpeg'), 'flowfile.jpg');
  assert.equal(downloadName('a/b:c', 'text'), 'a_b_c.txt');
  assert.equal(safeOpenType('html'), 'text/plain;charset=utf-8');
  assert.equal(safeOpenType('xml'), 'text/plain;charset=utf-8');
  assert.equal(safeOpenType('image', 'image/png'), 'image/png');
  assert.equal(safeOpenType('pdf'), 'application/pdf');
  assert.equal(safeOpenType('json'), 'application/json;charset=utf-8');
});

// ---------------------------------------------------------------- pagina di NiFi

test('View content di NiFi: ref della coda e della provenance, pagine 1.x e 2.x', () => {
  const ref = 'https://nifi:8443/nifi-api/flowfile-queues/c-1/flowfiles/f-2/content?clusterNodeId=n1';
  assert.deepEqual(parseRef(ref), {
    kind: 'queue',
    connectionId: 'c-1',
    flowFileId: 'f-2',
    query: '?clusterNodeId=n1',
    contentPath: '/flowfile-queues/c-1/flowfiles/f-2/content?clusterNodeId=n1',
  });
  assert.deepEqual(parseRef('/nifi-api/provenance-events/42/content/input'), {
    kind: 'provenance',
    eventId: '42',
    direction: 'input',
    query: '',
    contentPath: '/provenance-events/42/content/input',
  });
  assert.equal(parseRef('https://altro/sito'), null);

  const enc1 = encodeURIComponent(ref);
  assert.deepEqual(viewerTarget({ pathname: '/nifi-content-viewer/', search: `?ref=${enc1}&clientId=x`, hash: '' }), { ref, mimeType: undefined });
  assert.deepEqual(viewerTarget({ pathname: '/nifi/', search: '', hash: `#/content-viewer?ref=${enc1}&mimeType=application%2Fjson` }), {
    ref,
    mimeType: 'application/json',
  });
  assert.equal(viewerTarget({ pathname: '/nifi/', search: '', hash: '#/process-groups/root' }), null);

  const other = siblingRef(ref, 'f-9');
  assert.equal(other, 'https://nifi:8443/nifi-api/flowfile-queues/c-1/flowfiles/f-9/content?clusterNodeId=n1');
  const page2 = withRef(`https://nifi/nifi/#/content-viewer?ref=${enc1}&mimeType=x`, other);
  assert.equal(viewerTarget(new URL(page2))?.ref, other);
  const page1 = withRef(`https://nifi/nifi-content-viewer/?ref=${enc1}`, other);
  assert.equal(viewerTarget(new URL(page1))?.ref, other);

  assert.deepEqual(
    sortAttributes([{ name: 'z', value: '1' }, { name: 'uuid', value: 'u' }, { name: 'a', value: '2' }, { name: 'filename', value: 'f' }]).map((a) => a.name),
    ['filename', 'uuid', 'a', 'z'],
  );
});
