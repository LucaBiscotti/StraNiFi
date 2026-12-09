// Lettore Parquet senza dipendenze, per vedere il contenuto di un flowfile come tabella o JSON.
//
// Copre quello che scrivono NiFi (ParquetRecordSetWriter, PutParquet: parquet-avro), Spark, pandas/pyarrow:
// - metadati Thrift compact (footer e intestazioni delle pagine);
// - pagine dati v1 e v2, dizionari;
// - codifiche PLAIN, RLE/bit-packed, dizionario, DELTA_BINARY_PACKED, DELTA_LENGTH_BYTE_ARRAY, DELTA_BYTE_ARRAY,
//   BYTE_STREAM_SPLIT;
// - compressione assente, SNAPPY, GZIP, LZ4, LZ4_RAW (ZSTD, BROTLI e LZO no: errore chiaro);
// - strutture annidate (liste, mappe, gruppi) ricostruite dai livelli di ripetizione e definizione;
// - tipi logici: stringhe, decimali, date, orari, timestamp (anche INT96), UUID, JSON.

import { inflate, lz4BlockUncompress, lz4HadoopUncompress, snappyUncompress } from './compress.ts';

const MAGIC = [0x50, 0x41, 0x52, 0x31]; // "PAR1"

export function isParquet(b: Uint8Array): boolean {
  if (b.length < 12) return false;
  for (let i = 0; i < 4; i++) if (b[i] !== MAGIC[i] || b[b.length - 4 + i] !== MAGIC[i]) return false;
  return true;
}

// ---------------------------------------------------------------- Thrift compact

/** Struttura Thrift letta in modo generico: id del campo → valore. */
type TStruct = Record<number, any>;

class Thrift {
  pos = 0;
  private b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
  }

  private byte(): number {
    if (this.pos >= this.b.length) throw new Error('Parquet: metadati troncati');
    return this.b[this.pos++];
  }
  varint(): number {
    let r = 0;
    for (let shift = 0; ; shift += 7) {
      const x = this.byte();
      r += (x & 0x7f) * 2 ** shift;
      if (!(x & 0x80)) return r;
    }
  }
  private zigzag(): number {
    const n = this.varint();
    return n % 2 ? -(n + 1) / 2 : n / 2;
  }
  private value(type: number): any {
    switch (type) {
      case 1:
        return true;
      case 2:
        return false;
      case 3:
        return (this.byte() << 24) >> 24;
      case 4:
      case 5:
      case 6:
        return this.zigzag();
      case 7: {
        const v = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 8).getFloat64(0, true);
        this.pos += 8;
        return v;
      }
      case 8: {
        const n = this.varint();
        const v = this.b.subarray(this.pos, this.pos + n);
        this.pos += n;
        return v;
      }
      case 9:
      case 10:
        return this.list();
      case 11:
        return this.map();
      case 12:
        return this.struct();
      default:
        throw new Error(`Parquet: tipo Thrift sconosciuto (${type})`);
    }
  }
  private list(): any[] {
    const h = this.byte();
    let n = h >> 4;
    const t = h & 15;
    if (n === 15) n = this.varint();
    const out: any[] = [];
    for (let i = 0; i < n; i++) out.push(t === 1 || t === 2 ? this.byte() === 1 : this.value(t));
    return out;
  }
  private map(): Map<any, any> {
    const n = this.varint();
    const m = new Map();
    if (!n) return m;
    const kv = this.byte();
    for (let i = 0; i < n; i++) m.set(this.value(kv >> 4), this.value(kv & 15));
    return m;
  }
  struct(): TStruct {
    const o: TStruct = {};
    let last = 0;
    for (;;) {
      const h = this.byte();
      if (h === 0) return o;
      const t = h & 15;
      const d = h >> 4;
      const id = d ? last + d : this.zigzag();
      last = id;
      o[id] = this.value(t);
    }
  }
}

const utf8 = new TextDecoder();
const str = (v: unknown) => (v instanceof Uint8Array ? utf8.decode(v) : v === undefined ? undefined : String(v));

// ---------------------------------------------------------------- schema

const PHYS = ['BOOLEAN', 'INT32', 'INT64', 'INT96', 'FLOAT', 'DOUBLE', 'BYTE_ARRAY', 'FIXED_LEN_BYTE_ARRAY'];
const CONVERTED = [
  'UTF8', 'MAP', 'MAP_KEY_VALUE', 'LIST', 'ENUM', 'DECIMAL', 'DATE', 'TIME_MILLIS', 'TIME_MICROS', 'TIMESTAMP_MILLIS',
  'TIMESTAMP_MICROS', 'UINT_8', 'UINT_16', 'UINT_32', 'UINT_64', 'INT_8', 'INT_16', 'INT_32', 'INT_64', 'JSON', 'BSON', 'INTERVAL',
];
const CODECS = ['UNCOMPRESSED', 'SNAPPY', 'GZIP', 'LZO', 'BROTLI', 'LZ4', 'ZSTD', 'LZ4_RAW'];
const REQUIRED = 0;
const OPTIONAL = 1;
const REPEATED = 2;

/** Come interpretare i valori di una colonna. */
type Kind =
  | 'string' | 'json' | 'enum' | 'decimal' | 'date' | 'uuid' | 'float16' | 'unsigned' | 'bson' | 'interval'
  | 'time-ms' | 'time-us' | 'time-ns' | 'ts-ms' | 'ts-us' | 'ts-ns' | 'lts-ms' | 'lts-us' | 'lts-ns';

interface SchemaNode {
  name: string;
  rep: number;
  /** Tipo fisico (solo foglie). */
  type?: number;
  typeLength?: number;
  converted?: number;
  logical?: TStruct;
  scale: number;
  precision?: number;
  kind?: Kind;
  children?: SchemaNode[];
  /** Annotazione LIST / MAP (gruppi). */
  wrap?: 'list' | 'map';
  path: string[];
  maxDef: number;
  maxRep: number;
}

function kindOf(n: SchemaNode): Kind | undefined {
  const l = n.logical;
  if (l) {
    if (l[1]) return 'string';
    if (l[4]) return 'enum';
    if (l[5]) return 'decimal';
    if (l[6]) return 'date';
    const unit = (u: TStruct | undefined) => (u?.[2] ? 'us' : u?.[3] ? 'ns' : 'ms');
    if (l[7]) return `time-${unit(l[7][2])}` as Kind;
    if (l[8]) return `${l[8][1] === false ? 'lts' : 'ts'}-${unit(l[8][2])}` as Kind;
    if (l[10] && l[10][2] === false) return 'unsigned';
    if (l[12]) return 'json';
    if (l[13]) return 'bson';
    if (l[14]) return 'uuid';
    if (l[15]) return 'float16';
  }
  switch (n.converted) {
    case 0:
      return 'string';
    case 4:
      return 'enum';
    case 5:
      return 'decimal';
    case 6:
      return 'date';
    case 7:
      return 'time-ms';
    case 8:
      return 'time-us';
    case 9:
      return 'ts-ms';
    case 10:
      return 'ts-us';
    case 11:
    case 12:
    case 13:
    case 14:
      return 'unsigned';
    case 19:
      return 'json';
    case 20:
      return 'bson';
    case 21:
      return 'interval';
  }
  return undefined;
}

function buildSchema(elements: TStruct[]): SchemaNode {
  let i = 0;
  const node = (parent: SchemaNode | null): SchemaNode => {
    const e = elements[i++];
    if (!e) throw new Error('Parquet: schema incompleto');
    const rep = parent ? (e[3] ?? REQUIRED) : REQUIRED;
    const n: SchemaNode = {
      name: str(e[4]) ?? '',
      rep,
      type: e[1],
      typeLength: e[2],
      converted: e[6],
      logical: e[10],
      scale: e[7] ?? e[10]?.[5]?.[1] ?? 0,
      precision: e[8] ?? e[10]?.[5]?.[2],
      path: parent ? [...parent.path, str(e[4]) ?? ''] : [],
      maxDef: (parent?.maxDef ?? 0) + (parent && rep !== REQUIRED ? 1 : 0),
      maxRep: (parent?.maxRep ?? 0) + (parent && rep === REPEATED ? 1 : 0),
    };
    if (e[5] !== undefined && e[1] === undefined) {
      n.children = [];
      for (let k = 0; k < e[5]; k++) n.children.push(node(n));
      if (n.converted === 3 || e[10]?.[3]) n.wrap = 'list';
      else if (n.converted === 1 || n.converted === 2 || e[10]?.[2]) n.wrap = 'map';
    } else {
      n.kind = kindOf(n);
    }
    return n;
  };
  return node(null);
}

function leaves(n: SchemaNode, out: SchemaNode[] = []): SchemaNode[] {
  if (n.children) for (const c of n.children) leaves(c, out);
  else out.push(n);
  return out;
}

const REP_NAMES = ['required', 'optional', 'repeated'];

/** Tipo fisico come lo scrive parquet-tools: binary, fixed_len_byte_array(16), int64… */
function physText(n: SchemaNode): string {
  if (n.type === 6) return 'binary';
  if (n.type === 7) return `fixed_len_byte_array(${n.typeLength})`;
  return (PHYS[n.type ?? 0] ?? String(n.type)).toLowerCase();
}

function typeText(n: SchemaNode): string {
  if (n.converted !== undefined) {
    const c = CONVERTED[n.converted] ?? String(n.converted);
    return ` (${c === 'DECIMAL' ? `DECIMAL(${n.precision ?? '?'},${n.scale})` : c})`;
  }
  if (n.kind) return ` (${n.kind.toUpperCase()})`;
  return '';
}

/** Schema leggibile, nello stile di parquet-tools. */
export function schemaText(root: SchemaNode): string {
  const lines: string[] = [];
  const walk = (n: SchemaNode, depth: number) => {
    const pad = '  '.repeat(depth);
    if (n.children) {
      lines.push(`${pad}${REP_NAMES[n.rep]} group ${n.name}${typeText(n)} {`);
      for (const c of n.children) walk(c, depth + 1);
      lines.push(`${pad}}`);
    } else {
      lines.push(`${pad}${REP_NAMES[n.rep]} ${physText(n)} ${n.name}${typeText(n)};`);
    }
  };
  lines.push(`message ${root.name || 'schema'} {`);
  for (const c of root.children ?? []) walk(c, 1);
  lines.push('}');
  return lines.join('\n');
}

// ---------------------------------------------------------------- codifiche

const bitWidth = (max: number) => (max <= 0 ? 0 : Math.ceil(Math.log2(max + 1)));

class Bytes {
  pos: number;
  readonly b: Uint8Array;
  readonly dv: DataView;
  constructor(b: Uint8Array, pos = 0) {
    this.b = b;
    this.pos = pos;
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  varint(): number {
    let r = 0;
    for (let shift = 0; ; shift += 7) {
      const x = this.b[this.pos++];
      if (x === undefined) throw new Error('Parquet: pagina troncata');
      r += (x & 0x7f) * 2 ** shift;
      if (!(x & 0x80)) return r;
    }
  }
  varBig(): bigint {
    let r = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const x = this.b[this.pos++];
      if (x === undefined) throw new Error('Parquet: pagina troncata');
      r |= BigInt(x & 0x7f) << shift;
      if (!(x & 0x80)) return r;
    }
  }
  zigBig(): bigint {
    const n = this.varBig();
    return n & 1n ? -((n + 1n) >> 1n) : n >> 1n;
  }
}

/** Ibrido RLE / bit-packed (livelli, indici del dizionario, booleani RLE). */
function readHybrid(r: Bytes, width: number, count: number, end = r.b.length): number[] {
  const out: number[] = [];
  const byteW = Math.ceil(width / 8);
  while (out.length < count && r.pos < end) {
    const h = r.varint();
    if (h & 1) {
      const n = (h >> 1) * 8;
      const start = r.pos;
      let acc = 0;
      let bits = 0;
      let p = start;
      const mask = width >= 32 ? 0xffffffff : (1 << width) - 1;
      for (let i = 0; i < n; i++) {
        while (bits < width) {
          acc += (r.b[p++] ?? 0) * 2 ** bits;
          bits += 8;
        }
        const v = width === 0 ? 0 : acc % 2 ** width;
        if (out.length < count) out.push(width >= 32 ? v : v & mask);
        acc = Math.floor(acc / 2 ** width);
        bits -= width;
      }
      r.pos = start + (n * width) / 8;
    } else {
      const n = h >> 1;
      let v = 0;
      for (let i = 0; i < byteW; i++) v += r.b[r.pos++] * 2 ** (8 * i);
      for (let i = 0; i < n && out.length < count; i++) out.push(v);
    }
  }
  while (out.length < count) out.push(0);
  return out;
}

/** DELTA_BINARY_PACKED: interi (anche a 64 bit, per questo BigInt). */
function readDeltaBinary(r: Bytes, count?: number): bigint[] {
  const blockSize = r.varint();
  const miniBlocks = r.varint();
  const total = r.varint();
  let value = r.zigBig();
  const out: bigint[] = [];
  const want = count ?? total;
  if (total > 0) out.push(value);
  const perMini = miniBlocks ? blockSize / miniBlocks : 0;
  while (out.length < total) {
    const minDelta = r.zigBig();
    const widths = Array.from(r.b.subarray(r.pos, r.pos + miniBlocks));
    r.pos += miniBlocks;
    for (let m = 0; m < miniBlocks; m++) {
      const w = widths[m];
      if (out.length >= total) {
        // Mini-blocchi vuoti: nessun byte, si saltano.
        continue;
      }
      let acc = 0n;
      let bits = 0n;
      const W = BigInt(w);
      const mask = (1n << W) - 1n;
      let p = r.pos;
      for (let i = 0; i < perMini; i++) {
        while (bits < W) {
          acc |= BigInt(r.b[p++] ?? 0) << bits;
          bits += 8n;
        }
        const d = w ? acc & mask : 0n;
        acc = w ? acc >> W : acc;
        bits -= W;
        if (out.length < total) {
          value += minDelta + d;
          out.push(value);
        }
      }
      r.pos += (perMini * w) / 8;
    }
  }
  return out.slice(0, want);
}

function readPlain(r: Bytes, node: SchemaNode, count: number): unknown[] {
  const out: unknown[] = new Array(count);
  const { dv, b } = r;
  switch (node.type) {
    case 0:
      for (let i = 0; i < count; i++) out[i] = ((b[r.pos + (i >> 3)] >> (i & 7)) & 1) === 1;
      r.pos += Math.ceil(count / 8);
      break;
    case 1:
      for (let i = 0; i < count; i++, r.pos += 4) out[i] = dv.getInt32(r.pos, true);
      break;
    case 2:
      for (let i = 0; i < count; i++, r.pos += 8) out[i] = dv.getBigInt64(r.pos, true);
      break;
    case 3:
      for (let i = 0; i < count; i++, r.pos += 12) out[i] = b.subarray(r.pos, r.pos + 12);
      break;
    case 4:
      for (let i = 0; i < count; i++, r.pos += 4) out[i] = dv.getFloat32(r.pos, true);
      break;
    case 5:
      for (let i = 0; i < count; i++, r.pos += 8) out[i] = dv.getFloat64(r.pos, true);
      break;
    case 6:
      for (let i = 0; i < count; i++) {
        const n = dv.getUint32(r.pos, true);
        r.pos += 4;
        out[i] = b.subarray(r.pos, r.pos + n);
        r.pos += n;
      }
      break;
    case 7: {
      const n = node.typeLength ?? 0;
      for (let i = 0; i < count; i++, r.pos += n) out[i] = b.subarray(r.pos, r.pos + n);
      break;
    }
    default:
      throw new Error(`Parquet: tipo fisico sconosciuto (${node.type})`);
  }
  return out;
}

function readValues(r: Bytes, node: SchemaNode, encoding: number, count: number, dict: unknown[] | undefined): unknown[] {
  switch (encoding) {
    case 0:
      return readPlain(r, node, count);
    case 2:
    case 8: {
      if (!dict) throw new Error('Parquet: pagina con dizionario ma dizionario mancante');
      const w = r.b[r.pos++];
      return readHybrid(r, w, count).map((i) => dict[i]);
    }
    case 3: {
      // RLE: solo per i booleani (pagine v2), con la lunghezza davanti.
      const len = r.dv.getUint32(r.pos, true);
      r.pos += 4;
      const end = r.pos + len;
      const v = readHybrid(r, 1, count, end).map((x) => x === 1);
      r.pos = end;
      return v;
    }
    case 5: {
      const v = readDeltaBinary(r, count);
      return node.type === 1 ? v.map((x) => Number(BigInt.asIntN(32, x))) : v.map((x) => BigInt.asIntN(64, x));
    }
    case 6: {
      const lens = readDeltaBinary(r).map(Number);
      return lens.slice(0, count).map((n) => {
        const v = r.b.subarray(r.pos, r.pos + n);
        r.pos += n;
        return v;
      });
    }
    case 7: {
      const prefixes = readDeltaBinary(r).map(Number);
      const lens = readDeltaBinary(r).map(Number);
      let prev = new Uint8Array(0);
      const out: Uint8Array[] = [];
      for (let i = 0; i < Math.min(count, lens.length); i++) {
        const suffix = r.b.subarray(r.pos, r.pos + lens[i]);
        r.pos += lens[i];
        const v = new Uint8Array(prefixes[i] + suffix.length);
        v.set(prev.subarray(0, prefixes[i]));
        v.set(suffix, prefixes[i]);
        out.push(v);
        prev = v;
      }
      return out;
    }
    case 9: {
      const width = node.type === 4 || node.type === 1 ? 4 : node.type === 7 ? (node.typeLength ?? 0) : 8;
      const raw = new Uint8Array(count * width);
      for (let i = 0; i < count; i++) for (let k = 0; k < width; k++) raw[i * width + k] = r.b[r.pos + k * count + i];
      r.pos += count * width;
      return readPlain(new Bytes(raw), node, count);
    }
    default:
      throw new Error(`Parquet: codifica ${encoding} non supportata`);
  }
}

async function decompress(codec: number, data: Uint8Array, size: number): Promise<Uint8Array> {
  switch (codec) {
    case 0:
      return data;
    case 1:
      return snappyUncompress(data);
    case 2:
      return inflate(data, 'gzip');
    case 5:
      return lz4HadoopUncompress(data, size);
    case 7:
      return lz4BlockUncompress(data, size);
    default:
      throw new Error(`Compressione ${CODECS[codec] ?? codec} non supportata dal visualizzatore: scarica il file e aprilo con uno strumento Parquet.`);
  }
}

interface ColumnData {
  rep: number[];
  def: number[];
  values: unknown[];
}

async function readColumn(file: Uint8Array, node: SchemaNode, meta: TStruct): Promise<ColumnData> {
  const codec = meta[4] ?? 0;
  const numValues = Number(meta[5]);
  const dataOff = Number(meta[9]);
  const dictOff = meta[11] !== undefined ? Number(meta[11]) : undefined;
  let pos = dictOff !== undefined && dictOff > 0 && dictOff < dataOff ? dictOff : dataOff;
  const end = pos + Number(meta[7]);
  const col: ColumnData = { rep: [], def: [], values: [] };
  let dict: unknown[] | undefined;
  while (col.def.length < numValues && pos < end) {
    const t = new Thrift(file.subarray(pos));
    const h = t.struct();
    pos += t.pos;
    const csize = h[3];
    const usize = h[2];
    const raw = file.subarray(pos, pos + csize);
    pos += csize;
    const type = h[1];
    if (type === 2) {
      const data = await decompress(codec, raw, usize);
      dict = readPlain(new Bytes(data), node, h[7][1]);
    } else if (type === 0) {
      const ph = h[5];
      const n = ph[1];
      const r = new Bytes(await decompress(codec, raw, usize));
      let rep: number[] = new Array(n).fill(0);
      let def: number[] = new Array(n).fill(node.maxDef);
      if (node.maxRep > 0) {
        const len = r.dv.getUint32(r.pos, true);
        r.pos += 4;
        const endL = r.pos + len;
        rep = readHybrid(r, bitWidth(node.maxRep), n, endL);
        r.pos = endL;
      }
      if (node.maxDef > 0) {
        const len = r.dv.getUint32(r.pos, true);
        r.pos += 4;
        const endL = r.pos + len;
        def = readHybrid(r, bitWidth(node.maxDef), n, endL);
        r.pos = endL;
      }
      const present = def.filter((d) => d === node.maxDef).length;
      col.values.push(...readValues(r, node, ph[2], present, dict));
      col.rep.push(...rep);
      col.def.push(...def);
    } else if (type === 3) {
      const ph = h[8];
      const n = ph[1];
      const defLen = ph[5] ?? 0;
      const repLen = ph[6] ?? 0;
      const lv = new Bytes(raw);
      const rep = node.maxRep > 0 ? readHybrid(lv, bitWidth(node.maxRep), n, repLen) : new Array(n).fill(0);
      lv.pos = repLen;
      const def = node.maxDef > 0 ? readHybrid(lv, bitWidth(node.maxDef), n, repLen + defLen) : new Array(n).fill(node.maxDef);
      const body = raw.subarray(repLen + defLen);
      const compressed = ph[7] !== false;
      const data = compressed ? await decompress(codec, body, usize - repLen - defLen) : body;
      const present = def.filter((d) => d === node.maxDef).length;
      col.values.push(...readValues(new Bytes(data), node, ph[4], present, dict));
      col.rep.push(...rep);
      col.def.push(...def);
    }
    // Pagine indice (1) e sconosciute: si saltano.
  }
  return col;
}

// ---------------------------------------------------------------- valori

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function dateText(days: number): string {
  const d = new Date(days * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Istante in ISO 8601 da un intero in millisecondi / micro / nano, senza perdere le cifre sotto il millisecondo. */
export function instantText(v: bigint, unit: 'ms' | 'us' | 'ns', utc = true): string {
  const per = unit === 'ms' ? 1n : unit === 'us' ? 1000n : 1000000n;
  let ms = v / per;
  let rest = v % per;
  if (rest < 0n) {
    rest += per;
    ms -= 1n;
  }
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return String(v);
  const iso = d.toISOString(); // 2024-01-02T03:04:05.678Z
  const frac = unit === 'ms' ? '' : String(rest).padStart(unit === 'us' ? 3 : 6, '0');
  return iso.slice(0, 23) + frac + (utc ? 'Z' : '');
}

function timeText(v: bigint, unit: 'ms' | 'us' | 'ns'): string {
  const per = unit === 'ms' ? 1n : unit === 'us' ? 1000n : 1000000n;
  const ms = Number(v / per);
  const rest = v % per;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const frac = String(ms % 1000).padStart(3, '0') + (unit === 'ms' ? '' : String(rest).padStart(unit === 'us' ? 3 : 6, '0'));
  return `${pad(h)}:${pad(m)}:${pad(s)}.${frac}`;
}

/** Intero con segno in complemento a due, big-endian (decimali su BYTE_ARRAY / FIXED). */
function bigFromBytes(b: Uint8Array): bigint {
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  if (b.length && b[0] & 0x80) v -= 1n << BigInt(b.length * 8);
  return v;
}

/** Decimale: numero se si può rappresentare esattamente, altrimenti testo. */
export function decimalValue(unscaled: bigint, scale: number): number | string {
  const neg = unscaled < 0n;
  let digits = (neg ? -unscaled : unscaled).toString();
  let text: string;
  if (scale > 0) {
    digits = digits.padStart(scale + 1, '0');
    text = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  } else text = digits + '0'.repeat(-scale);
  text = (neg ? '-' : '') + text;
  const n = Number(text);
  return Number.isFinite(n) && String(n) === text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') ? n : text;
}

/** Testo leggibile se i byte sono UTF-8 valido, altrimenti base64. */
export function bytesText(b: Uint8Array): string {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(b);
    // eslint-disable-next-line no-control-regex
    if (!/[\x00-\x08\x0e-\x1f]/.test(s)) return s;
  } catch {
    /* non è testo */
  }
  let bin = '';
  for (const x of b) bin += String.fromCharCode(x);
  return `base64:${btoa(bin)}`;
}

function half(bits: number): number {
  const s = bits & 0x8000 ? -1 : 1;
  const e = (bits >> 10) & 0x1f;
  const f = bits & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

const safe = (v: bigint): number | string => (v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString());

/** Numeri non finiti non stanno in JSON: diventano testo. */
const finite = (n: number) => (Number.isFinite(n) ? n : String(n));

function convert(n: SchemaNode, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  const big = () => (typeof v === 'bigint' ? v : typeof v === 'number' && Number.isInteger(v) ? BigInt(v) : 0n);
  switch (n.kind) {
    case 'string':
    case 'enum':
      return v instanceof Uint8Array ? utf8.decode(v) : v;
    case 'json':
      if (v instanceof Uint8Array) {
        const s = utf8.decode(v);
        try {
          return JSON.parse(s);
        } catch {
          return s;
        }
      }
      return v;
    case 'decimal':
      return decimalValue(v instanceof Uint8Array ? bigFromBytes(v) : big(), n.scale);
    case 'date':
      return dateText(Number(v));
    case 'time-ms':
    case 'time-us':
    case 'time-ns':
      return timeText(big(), n.kind.slice(5) as 'ms');
    case 'ts-ms':
    case 'ts-us':
    case 'ts-ns':
      return instantText(big(), n.kind.slice(3) as 'ms');
    case 'lts-ms':
    case 'lts-us':
    case 'lts-ns':
      return instantText(big(), n.kind.slice(4) as 'ms', false);
    case 'uuid':
      if (v instanceof Uint8Array && v.length === 16) {
        const h = Array.from(v, (x) => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      }
      break;
    case 'float16':
      if (v instanceof Uint8Array && v.length === 2) return finite(half(v[0] | (v[1] << 8)));
      break;
    case 'unsigned':
      if (typeof v === 'number') return v >>> 0;
      if (typeof v === 'bigint') return safe(BigInt.asUintN(64, v));
      break;
  }
  if (n.type === 3 && v instanceof Uint8Array) {
    // INT96: nanosecondi del giorno (8 byte) + giorno giuliano (4 byte).
    const dv = new DataView(v.buffer, v.byteOffset, 12);
    const nanos = dv.getBigInt64(0, true);
    const day = BigInt(dv.getInt32(8, true));
    return instantText((day - 2440588n) * 86400000000000n + nanos, 'ns');
  }
  if (typeof v === 'bigint') return safe(v);
  if (typeof v === 'number') return finite(v);
  if (v instanceof Uint8Array) return bytesText(v);
  return v;
}

// ---------------------------------------------------------------- ricostruzione dei record

/**
 * Rimette insieme i valori di una colonna nei record (algoritmo di Dremel): per ogni nodo del percorso il livello di
 * definizione dice fin dove il valore esiste, quello di ripetizione a quale lista appartiene il nuovo elemento.
 * Le colonne si leggono una alla volta: gli indici correnti delle liste sono per colonna, gli oggetti condivisi.
 */
function assemble(rows: Record<string, unknown>[], chain: SchemaNode[], col: ColumnData, rowBase: number) {
  let row = rowBase - 1;
  let vi = 0;
  const idx = new WeakMap<unknown[], number>();
  for (let i = 0; i < col.def.length; i++) {
    const r = col.rep[i];
    const d = col.def[i];
    if (r === 0) row++;
    let cur: any = (rows[row] ??= {});
    let defSoFar = 0;
    let repSoFar = 0;
    for (let j = 0; j < chain.length; j++) {
      const n = chain[j];
      const leaf = j === chain.length - 1;
      if (n.rep !== REQUIRED) defSoFar++;
      if (n.rep === REPEATED) repSoFar++;
      if (d < defSoFar) {
        // Il valore si ferma qui: campo assente o lista vuota.
        if (!(n.name in cur)) cur[n.name] = n.rep === REPEATED ? [] : null;
        break;
      }
      if (n.rep === REPEATED) {
        const arr: unknown[] = (cur[n.name] ??= []);
        let k = idx.get(arr) ?? -1;
        // Nuovo elemento se la ripetizione è a questo livello o sopra; se è più in profondità si resta nell'ultimo.
        if (r <= repSoFar || k < 0) k++;
        idx.set(arr, k);
        if (leaf) {
          arr[k] = convert(n, col.values[vi++]);
          break;
        }
        cur = arr[k] ??= {};
      } else if (leaf) {
        cur[n.name] = convert(n, col.values[vi++]);
      } else {
        cur = cur[n.name] ??= {};
      }
    }
  }
}

/** Liste e mappe annotate (LIST, MAP) diventano array e oggetti veri. */
function unwrap(n: SchemaNode, v: unknown): unknown {
  if (v === null || v === undefined || !n.children) return v;
  if (n.rep === REPEATED && Array.isArray(v)) return v.map((x) => unwrapGroup(n, x));
  return unwrapGroup(n, v);
}

function unwrapGroup(n: SchemaNode, v: any): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (n.wrap === 'list' && n.children!.length === 1) {
    const inner = n.children![0];
    const items: unknown[] = v[inner.name] ?? [];
    // Tre livelli: list { element } → l'elemento; due livelli (gruppo ripetuto con più campi, o primitivo): così com'è.
    if (inner.children && inner.children.length === 1 && inner.name !== 'array' && !inner.name.endsWith('_tuple')) {
      const el = inner.children[0];
      return items.map((it: any) => unwrap(el, it?.[el.name] ?? null));
    }
    return items.map((it) => (inner.children ? unwrapFields(inner, it) : it));
  }
  if (n.wrap === 'map' && n.children!.length === 1) {
    const kv = n.children![0];
    const items: any[] = v[kv.name] ?? [];
    const [kn, vn] = kv.children ?? [];
    if (kn) {
      const out: Record<string, unknown> = {};
      for (const it of items) out[String(it?.[kn.name])] = vn ? unwrap(vn, it?.[vn.name] ?? null) : null;
      return out;
    }
  }
  return unwrapFields(n, v);
}

function unwrapFields(n: SchemaNode, v: any): unknown {
  if (v === null || typeof v !== 'object' || !n.children) return v;
  const out: Record<string, unknown> = {};
  for (const c of n.children) out[c.name] = c.name in v ? unwrap(c, v[c.name]) : null;
  return out;
}

// ---------------------------------------------------------------- API

export interface ParquetResult {
  rows: Record<string, unknown>[];
  /** Righe nel file (dai metadati). */
  numRows: number;
  /** Colonne di primo livello, con il tipo leggibile. */
  columns: { name: string; type: string }[];
  schema: string;
  rowGroups: number;
  codecs: string[];
  createdBy?: string;
  /** Metadati chiave-valore (es. lo schema Avro di parquet-avro). */
  meta: Record<string, string>;
  /** true se le righe lette sono meno di quelle del file (limite maxRows). */
  truncated: boolean;
}

export async function readParquet(file: Uint8Array, opts: { maxRows?: number } = {}): Promise<ParquetResult> {
  if (!isParquet(file)) throw new Error('Non è un file Parquet (manca "PAR1" in testa o in coda).');
  const maxRows = opts.maxRows ?? 100000;
  const len = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint32(file.length - 8, true);
  if (len + 12 > file.length) throw new Error('Parquet: footer non valido');
  const fm = new Thrift(file.subarray(file.length - 8 - len, file.length - 8)).struct();
  const root = buildSchema(fm[2] ?? []);
  const leafs = leaves(root);
  const byPath = new Map(leafs.map((l) => [l.path.join('\u0001'), l]));
  const chainOf = (leaf: SchemaNode) => {
    const chain: SchemaNode[] = [];
    let level: SchemaNode[] = root.children ?? [];
    for (const name of leaf.path) {
      const n = level.find((c) => c.name === name)!;
      chain.push(n);
      level = n.children ?? [];
    }
    return chain;
  };
  const rows: Record<string, unknown>[] = [];
  const codecs = new Set<string>();
  const groups: TStruct[] = fm[4] ?? [];
  for (const rg of groups) {
    if (rows.length >= maxRows) break;
    const base = rows.length;
    for (const cc of rg[1] ?? []) {
      const meta = cc[3];
      if (!meta) continue;
      if (cc[1] && str(cc[1])) throw new Error('Parquet con le colonne in file esterni: non si può leggere da qui.');
      codecs.add(CODECS[meta[4] ?? 0] ?? String(meta[4]));
      const path = (meta[3] ?? []).map((p: Uint8Array) => str(p)!);
      const leaf = byPath.get(path.join('\u0001'));
      if (!leaf) continue;
      const col = await readColumn(file, leaf, meta);
      assemble(rows, chainOf(leaf), col, base);
    }
    // Righe del gruppo senza nessuna colonna (schema vuoto): oggetti vuoti.
    for (let i = base; i < base + Number(rg[3] ?? 0); i++) rows[i] ??= {};
  }
  const top = root.children ?? [];
  const out = rows.slice(0, maxRows).map((r) => {
    const o: Record<string, unknown> = {};
    for (const c of top) o[c.name] = c.name in r ? unwrap(c, r[c.name]) : null;
    return o;
  });
  const meta: Record<string, string> = {};
  for (const kv of fm[5] ?? []) meta[str(kv[1]) ?? ''] = str(kv[2]) ?? '';
  const numRows = Number(fm[3] ?? out.length);
  return {
    rows: out,
    numRows,
    columns: top.map((c) => ({
      name: c.name,
      type: c.children ? (c.wrap ?? 'group') : `${physText(c)}${typeText(c)}`,
    })),
    schema: schemaText(root),
    rowGroups: groups.length,
    codecs: [...codecs],
    createdBy: str(fm[6]),
    meta,
    truncated: out.length < numRows,
  };
}
