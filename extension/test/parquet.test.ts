import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lz4BlockUncompress, snappyUncompress } from '../src/model/compress.ts';
import { decimalValue, instantText, isParquet, readParquet } from '../src/model/parquet.ts';
import { struct, writeParquet, type ColumnSpec, type SchemaEl } from './helpers/parquet-writer.ts';

const UTF8 = 0;
const LIST = 3;
const MAP = 1;
const DECIMAL = 5;
const DATE = 6;
const TS_MILLIS = 9;

/** Schema come lo scrive parquet-avro / Spark: lista a tre livelli, decimali, timestamp. */
const schema: SchemaEl = {
  name: 'record',
  children: [
    { name: 'id', type: 'INT64' },
    { name: 'name', rep: 'optional', type: 'BYTE_ARRAY', converted: UTF8 },
    { name: 'price', rep: 'optional', type: 'INT32', converted: DECIMAL, scale: 2, precision: 9 },
    { name: 'ts', rep: 'optional', type: 'INT64', converted: TS_MILLIS },
    {
      name: 'tags',
      rep: 'optional',
      converted: LIST,
      children: [{ name: 'list', rep: 'repeated', children: [{ name: 'element', rep: 'optional', type: 'BYTE_ARRAY', converted: UTF8 }] }],
    },
    { name: 'active', type: 'BOOLEAN' },
    { name: 'score', type: 'DOUBLE' },
  ],
};

function columns(opts: Partial<ColumnSpec> = {}): ColumnSpec[] {
  return [
    { path: ['id'], type: 'INT64', maxDef: 0, maxRep: 0, values: [1n, 2n, 9007199254740993n, 4n], ...opts },
    { path: ['name'], type: 'BYTE_ARRAY', maxDef: 1, maxRep: 0, def: [1, 0, 1, 1], count: 4, values: ['alpha', 'alpha', 'beta'], encoding: 'dict', ...opts },
    { path: ['price'], type: 'INT32', maxDef: 1, maxRep: 0, def: [1, 0, 1, 1], count: 4, values: [1234, -5, 100], ...opts },
    { path: ['ts'], type: 'INT64', maxDef: 1, maxRep: 0, def: [1, 0, 1, 0], count: 4, values: [1700000000123n, 0n], ...opts },
    {
      path: ['tags', 'list', 'element'],
      type: 'BYTE_ARRAY',
      maxDef: 3,
      maxRep: 1,
      // ['a','b'] · [] · null · ['c', null]
      def: [3, 3, 1, 0, 3, 2],
      rep: [0, 1, 0, 0, 0, 1],
      count: 6,
      values: ['a', 'b', 'c'],
      ...opts,
    },
    { path: ['active'], type: 'BOOLEAN', maxDef: 0, maxRep: 0, values: [true, false, true, true], ...opts },
    { path: ['score'], type: 'DOUBLE', maxDef: 0, maxRep: 0, values: [1.5, -2, 0.25, 1e300], ...opts },
  ];
}

const expected = [
  { id: 1, name: 'alpha', price: 12.34, ts: '2023-11-14T22:13:20.123Z', tags: ['a', 'b'], active: true, score: 1.5 },
  { id: 2, name: null, price: null, ts: null, tags: [], active: false, score: -2 },
  { id: '9007199254740993', name: 'alpha', price: -0.05, ts: '1970-01-01T00:00:00.000Z', tags: null, active: true, score: 0.25 },
  { id: 4, name: 'beta', price: 1, ts: null, tags: ['c', null], active: true, score: 1e300 },
];

test('parquet: file piatto con nulli, dizionario, decimali, timestamp e lista a tre livelli', async () => {
  const file = writeParquet({ schema, groups: [{ rows: 4, columns: columns() }], kv: { 'parquet.avro.schema': '{}' } });
  assert.ok(isParquet(file));
  const r = await readParquet(file);
  assert.deepEqual(r.rows, expected);
  assert.equal(r.numRows, 4);
  assert.equal(r.truncated, false);
  assert.deepEqual(r.codecs, ['UNCOMPRESSED']);
  assert.equal(r.meta['parquet.avro.schema'], '{}');
  assert.deepEqual(r.columns.map((c) => c.name), ['id', 'name', 'price', 'ts', 'tags', 'active', 'score']);
  assert.match(r.schema, /optional binary name \(UTF8\);/);
  assert.match(r.schema, /optional group tags \(LIST\) \{/);
  assert.match(r.schema, /optional int32 price \(DECIMAL\(9,2\)\);/);
});

test('parquet: snappy e gzip, livelli bit-packed, pagine v2, più pagine e più gruppi di righe', async () => {
  for (const codec of ['snappy', 'gzip'] as const) {
    const file = writeParquet({ schema, codec, groups: [{ rows: 4, columns: columns({ levels: 'bitpacked' }) }] });
    assert.deepEqual((await readParquet(file)).rows, expected, codec);
  }
  const v2 = writeParquet({ schema, codec: 'gzip', groups: [{ rows: 4, columns: columns({ page: 'v2' }) }] });
  const r2 = await readParquet(v2);
  assert.deepEqual(r2.rows, expected);
  assert.deepEqual(r2.codecs, ['GZIP']);

  // La lista spezzata su due pagine (la seconda inizia con la riga 3), due gruppi di righe uguali.
  const cols = columns();
  cols[4] = { ...cols[4], splitAt: [3] };
  cols[1] = { ...cols[1], splitAt: [2] };
  const file = writeParquet({ schema, groups: [{ rows: 4, columns: cols }, { rows: 4, columns: columns({ page: 'v2' }) }] });
  const r = await readParquet(file);
  assert.equal(r.rowGroups, 2);
  assert.deepEqual(r.rows, [...expected, ...expected]);
  // Limite di righe: si ferma al primo gruppo.
  const few = await readParquet(file, { maxRows: 3 });
  assert.equal(few.rows.length, 3);
  assert.equal(few.truncated, true);
});

test('parquet: DELTA_BINARY_PACKED, mappe, liste a due livelli, date e tipi logici', async () => {
  const n = 300;
  const ints = Array.from({ length: n }, (_, i) => (i % 7 === 0 && i ? -i * 1000 : i * i));
  const s: SchemaEl = {
    name: 'schema',
    children: [
      { name: 'n', type: 'INT32' },
      { name: 'big', type: 'INT64' },
      {
        name: 'm',
        rep: 'optional',
        converted: MAP,
        children: [
          {
            name: 'key_value',
            rep: 'repeated',
            children: [
              { name: 'key', type: 'BYTE_ARRAY', converted: UTF8 },
              { name: 'value', rep: 'optional', type: 'INT32' },
            ],
          },
        ],
      },
      { name: 'legacy', converted: LIST, children: [{ name: 'array', rep: 'repeated', type: 'INT32' }] },
      { name: 'day', rep: 'optional', type: 'INT32', converted: DATE },
      { name: 'uuid', rep: 'optional', type: 'FIXED_LEN_BYTE_ARRAY', typeLength: 16, logical: struct([[14, struct([])]]) },
      { name: 'when', rep: 'optional', type: 'INT64', logical: struct([[8, struct([[1, { type: 1, write: () => {} }], [2, struct([[2, struct([])]])]])]]) },
      { name: 'raw', rep: 'optional', type: 'BYTE_ARRAY' },
    ],
  };
  const rows = 3;
  const uuid = Uint8Array.from([0x12, 0x3e, 0x45, 0x67, 0xe8, 0x9b, 0x12, 0xd3, 0xa4, 0x56, 0x42, 0x66, 0x14, 0x17, 0x40, 0x00]);
  const file = writeParquet({
    schema: s,
    groups: [
      {
        rows,
        columns: [
          { path: ['n'], type: 'INT32', maxDef: 0, maxRep: 0, values: ints.slice(0, rows), encoding: 'delta' },
          { path: ['big'], type: 'INT64', maxDef: 0, maxRep: 0, values: [-(2n ** 40n), 5n, 2n ** 40n], encoding: 'delta' },
          // {a:1, b:null} · null · {}
          { path: ['m', 'key_value', 'key'], type: 'BYTE_ARRAY', maxDef: 2, maxRep: 1, def: [2, 2, 0, 1], rep: [0, 1, 0, 0], count: 4, values: ['a', 'b'] },
          { path: ['m', 'key_value', 'value'], type: 'INT32', maxDef: 3, maxRep: 1, def: [3, 2, 0, 1], rep: [0, 1, 0, 0], count: 4, values: [1] },
          // [1,2] · [] · [3]
          { path: ['legacy', 'array'], type: 'INT32', maxDef: 1, maxRep: 1, def: [1, 1, 0, 1], rep: [0, 1, 0, 0], count: 4, values: [1, 2, 3] },
          { path: ['day'], type: 'INT32', maxDef: 1, maxRep: 0, def: [1, 0, 1], count: 3, values: [19000, -1] },
          { path: ['uuid'], type: 'FIXED_LEN_BYTE_ARRAY', typeLength: 16, maxDef: 1, maxRep: 0, def: [1, 0, 0], count: 3, values: [uuid] },
          { path: ['when'], type: 'INT64', maxDef: 1, maxRep: 0, def: [1, 1, 0], count: 3, values: [1700000000123456n, -1n] },
          { path: ['raw'], type: 'BYTE_ARRAY', maxDef: 1, maxRep: 0, def: [1, 1, 0], count: 3, values: ['testo', Uint8Array.of(0, 1, 2)] },
        ],
      },
    ],
  });
  const r = await readParquet(file);
  assert.deepEqual(r.rows, [
    { n: ints[0], big: -(2 ** 40), m: { a: 1, b: null }, legacy: [1, 2], day: '2022-01-08', uuid: '123e4567-e89b-12d3-a456-426614174000', when: '2023-11-14T22:13:20.123456Z', raw: 'testo' },
    { n: ints[1], big: 5, m: null, legacy: [], day: null, uuid: null, when: '1969-12-31T23:59:59.999999Z', raw: 'base64:AAEC' },
    { n: ints[2], big: 2 ** 40, m: {}, legacy: [3], day: '1969-12-31', uuid: null, when: null, raw: null },
  ]);

  // Più blocchi di DELTA_BINARY_PACKED (300 valori, blocchi da 128).
  const many = writeParquet({
    schema: { name: 's', children: [{ name: 'n', type: 'INT32' }] },
    groups: [{ rows: n, columns: [{ path: ['n'], type: 'INT32', maxDef: 0, maxRep: 0, values: ints, encoding: 'delta' }] }],
  });
  assert.deepEqual((await readParquet(many)).rows.map((x) => x.n), ints);
});

test('parquet: errori chiari', async () => {
  await assert.rejects(readParquet(new TextEncoder().encode('non parquet')), /Non è un file Parquet/);
  const file = writeParquet({ schema, codec: 'snappy', groups: [{ rows: 4, columns: columns() }] });
  // Codec ZSTD (6) al posto di SNAPPY (1): la colonna non si legge, ma il messaggio lo dice.
  const meta = file.slice();
  // Il codec sta nei metadati della colonna (campo 4, i32 zigzag 1 → 2): si cerca la sequenza "campo 4 = 1" dopo il path.
  let patched = 0;
  for (let i = file.length - 8 - new DataView(file.buffer).getUint32(file.length - 8, true); i < file.length - 8; i++) {
    if (meta[i] === 0x15 && meta[i + 1] === 0x02 && meta[i + 2] === 0x16) {
      meta[i + 1] = 0x0c; // zigzag(6)
      patched++;
    }
  }
  assert.ok(patched > 0);
  await assert.rejects(readParquet(meta), /ZSTD non supportata/);
});

test('parquet: valori', () => {
  assert.equal(decimalValue(12345n, 2), 123.45);
  assert.equal(decimalValue(-5n, 3), -0.005);
  assert.equal(decimalValue(12345678901234567890n, 2), '123456789012345678.90');
  assert.equal(decimalValue(7n, -2), 700);
  assert.equal(instantText(1n, 'ns'), '1970-01-01T00:00:00.000000001Z');
  assert.equal(instantText(1500n, 'us', false), '1970-01-01T00:00:00.001500');
});

test('compressione: snappy e lz4', () => {
  const abc = (s: string) => new TextEncoder().encode(s);
  // "abc" letterale + copia di 9 byte all'indietro di 3 (sovrapposta).
  assert.deepEqual(snappyUncompress(Uint8Array.of(12, 0x08, 97, 98, 99, 0x15, 3)), abc('abcabcabcabc'));
  assert.throws(() => snappyUncompress(Uint8Array.of(12, 0x08, 97, 98, 99)), /lunghezza/);
  assert.deepEqual(lz4BlockUncompress(Uint8Array.of(0x35, 97, 98, 99, 3, 0), 12), abc('abcabcabcabc'));
});
