// Lettore dei file Avro (Object Container File, quello che scrivono AvroRecordSetWriter e ConvertRecord con lo
// schema incorporato): schema dall'intestazione, blocchi compressi con null, deflate o snappy, record in JSON.

import { bytesText, decimalValue, instantText } from './parquet.ts';
import { inflate, snappyUncompress } from './compress.ts';

export function isAvroFile(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === 0x4f && b[1] === 0x62 && b[2] === 0x6a && b[3] === 1;
}

class Reader {
  pos = 0;
  readonly b: Uint8Array;
  readonly dv: DataView;
  constructor(b: Uint8Array) {
    this.b = b;
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  get done() {
    return this.pos >= this.b.length;
  }
  /** long a zigzag; oltre 2^53 resta BigInt. */
  long(): number | bigint {
    let r = 0n;
    let shift = 0n;
    for (;;) {
      const x = this.b[this.pos++];
      if (x === undefined) throw new Error('Avro: dati troncati');
      r |= BigInt(x & 0x7f) << shift;
      shift += 7n;
      if (!(x & 0x80)) break;
    }
    const v = r & 1n ? -((r + 1n) >> 1n) : r >> 1n;
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
  }
  int(): number {
    return Number(this.long());
  }
  bytes(n = this.int()): Uint8Array {
    if (n < 0 || this.pos + n > this.b.length) throw new Error('Avro: dati troncati');
    const v = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  string(): string {
    return utf8.decode(this.bytes());
  }
}

const utf8 = new TextDecoder();

type Schema = any;

class Decoder {
  private named = new Map<string, Schema>();

  constructor(schema: Schema) {
    this.register(schema, '');
  }

  /** Registra i tipi con nome (record, enum, fixed), anche dentro unioni, array e mappe. */
  private register(s: Schema, ns: string) {
    if (Array.isArray(s)) return s.forEach((x) => this.register(x, ns));
    if (!s || typeof s !== 'object') return;
    if (s.name && (s.type === 'record' || s.type === 'error' || s.type === 'enum' || s.type === 'fixed')) {
      const space = s.name.includes('.') ? s.name.slice(0, s.name.lastIndexOf('.')) : (s.namespace ?? ns);
      const short = s.name.includes('.') ? s.name.slice(s.name.lastIndexOf('.') + 1) : s.name;
      this.named.set(space ? `${space}.${short}` : short, s);
      if (!this.named.has(short)) this.named.set(short, s);
      ns = space;
    }
    if (s.fields) for (const f of s.fields) this.register(f.type, ns);
    if (s.items) this.register(s.items, ns);
    if (s.values) this.register(s.values, ns);
  }

  read(r: Reader, s: Schema): unknown {
    if (typeof s === 'string') {
      switch (s) {
        case 'null':
          return null;
        case 'boolean':
          return r.b[r.pos++] === 1;
        case 'int':
          return r.int();
        case 'long':
          return big(r.long());
        case 'float': {
          const v = r.dv.getFloat32(r.pos, true);
          r.pos += 4;
          return finite(v);
        }
        case 'double': {
          const v = r.dv.getFloat64(r.pos, true);
          r.pos += 8;
          return finite(v);
        }
        case 'bytes':
          return bytesText(r.bytes());
        case 'string':
          return r.string();
      }
      const t = this.named.get(s);
      if (!t) throw new Error(`Avro: tipo sconosciuto "${s}"`);
      return this.read(r, t);
    }
    if (Array.isArray(s)) {
      const i = r.int();
      if (i < 0 || i >= s.length) throw new Error('Avro: indice di unione non valido');
      return this.read(r, s[i]);
    }
    const logical = s.logicalType;
    switch (s.type) {
      case 'record':
      case 'error': {
        const o: Record<string, unknown> = {};
        for (const f of s.fields) o[f.name] = this.read(r, f.type);
        return o;
      }
      case 'enum':
        return s.symbols[r.int()];
      case 'array': {
        const out: unknown[] = [];
        for (;;) {
          let n = r.int();
          if (n === 0) break;
          if (n < 0) {
            n = -n;
            r.long(); // dimensione del blocco in byte
          }
          for (let i = 0; i < n; i++) out.push(this.read(r, s.items));
        }
        return out;
      }
      case 'map': {
        const out: Record<string, unknown> = {};
        for (;;) {
          let n = r.int();
          if (n === 0) break;
          if (n < 0) {
            n = -n;
            r.long();
          }
          for (let i = 0; i < n; i++) {
            const k = r.string();
            out[k] = this.read(r, s.values);
          }
        }
        return out;
      }
      case 'fixed': {
        const b = r.bytes(s.size);
        if (logical === 'decimal') return decimalValue(signed(b), s.scale ?? 0);
        return bytesText(b);
      }
      case 'bytes':
        if (logical === 'decimal') return decimalValue(signed(r.bytes()), s.scale ?? 0);
        return bytesText(r.bytes());
      case 'int': {
        const v = r.int();
        if (logical === 'date') return new Date(v * 86400000).toISOString().slice(0, 10);
        if (logical === 'time-millis') return timeOfDay(BigInt(v) * 1000n);
        return v;
      }
      case 'long': {
        const v = r.long();
        const b = BigInt(v);
        switch (logical) {
          case 'timestamp-millis':
            return instantText(b, 'ms');
          case 'timestamp-micros':
            return instantText(b, 'us');
          case 'timestamp-nanos':
            return instantText(b, 'ns');
          case 'local-timestamp-millis':
            return instantText(b, 'ms', false);
          case 'local-timestamp-micros':
            return instantText(b, 'us', false);
          case 'local-timestamp-nanos':
            return instantText(b, 'ns', false);
          case 'time-micros':
            return timeOfDay(b);
        }
        return big(v);
      }
      default:
        // { "type": "string", "logicalType": "uuid" } e simili: il tipo è un primitivo con attributi.
        return this.read(r, s.type);
    }
  }
}

const big = (v: number | bigint) => (typeof v === 'bigint' ? v.toString() : v);
const finite = (n: number) => (Number.isFinite(n) ? n : String(n));

function signed(b: Uint8Array): bigint {
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  if (b.length && b[0] & 0x80) v -= 1n << BigInt(b.length * 8);
  return v;
}

function timeOfDay(us: bigint): string {
  const ms = Number(us / 1000n);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const rest = Number(us % 1000n);
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor((ms % 3600000) / 60000))}:${p(Math.floor((ms % 60000) / 1000))}.${p(ms % 1000, 3)}${rest ? p(rest, 3) : ''}`;
}

export interface AvroFileResult {
  schema: unknown;
  codec: string;
  records: unknown[];
  /** Record letti (anche oltre maxRows non si legge). */
  truncated: boolean;
  blocks: number;
  /** Metadati dell'intestazione diversi da schema e codec. */
  meta: Record<string, string>;
}

export async function readAvroFile(file: Uint8Array, opts: { maxRows?: number } = {}): Promise<AvroFileResult> {
  if (!isAvroFile(file)) throw new Error('Non è un file Avro (manca "Obj" in testa).');
  const maxRows = opts.maxRows ?? 100000;
  const r = new Reader(file);
  r.pos = 4;
  const meta: Record<string, string> = {};
  for (;;) {
    let n = r.int();
    if (n === 0) break;
    if (n < 0) {
      n = -n;
      r.long();
    }
    for (let i = 0; i < n; i++) {
      const k = r.string();
      meta[k] = utf8.decode(r.bytes());
    }
  }
  const sync = r.bytes(16);
  if (!meta['avro.schema']) throw new Error('Avro: schema mancante nell\'intestazione');
  const schema = JSON.parse(meta['avro.schema']);
  const codec = meta['avro.codec'] || 'null';
  const dec = new Decoder(schema);
  const records: unknown[] = [];
  let blocks = 0;
  let truncated = false;
  while (!r.done) {
    const count = r.int();
    const size = r.int();
    const raw = r.bytes(size);
    const mark = r.bytes(16);
    if (mark.some((x, i) => x !== sync[i])) throw new Error('Avro: marcatore di sincronizzazione sbagliato (file rovinato?)');
    blocks++;
    let data: Uint8Array;
    if (codec === 'null') data = raw;
    else if (codec === 'deflate') data = await inflate(raw, 'deflate-raw');
    else if (codec === 'snappy') data = snappyUncompress(raw.subarray(0, raw.length - 4));
    else throw new Error(`Compressione Avro "${codec}" non supportata dal visualizzatore: scarica il file e aprilo con avro-tools.`);
    const br = new Reader(data);
    for (let i = 0; i < count; i++) {
      if (records.length >= maxRows) {
        truncated = true;
        break;
      }
      records.push(dec.read(br, schema));
    }
    if (truncated) break;
  }
  const extra = Object.fromEntries(Object.entries(meta).filter(([k]) => k !== 'avro.schema' && k !== 'avro.codec'));
  return { schema, codec, records, truncated, blocks, meta: extra };
}
