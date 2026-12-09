// Scrittore Parquet minimo, solo per i test del lettore: costruisce i byte seguendo la specifica (Thrift compact,
// pagine v1/v2, dizionario, livelli RLE o bit-packed, DELTA_BINARY_PACKED, snappy/gzip) senza librerie esterne.

import { gzipSync } from 'node:zlib';

const te = new TextEncoder();

class W {
  out: number[] = [];
  byte(b: number) {
    this.out.push(b & 0xff);
  }
  raw(b: Uint8Array | number[]) {
    for (const x of b) this.out.push(x);
  }
  varint(n: number | bigint) {
    let v = BigInt(n);
    do {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if (v > 0n) b |= 0x80;
      this.byte(b);
    } while (v > 0n);
  }
  zz(n: number | bigint) {
    const v = BigInt(n);
    this.varint(v >= 0n ? v << 1n : (-v << 1n) - 1n);
  }
  bytes() {
    return Uint8Array.from(this.out);
  }
}

// ---------------------------------------------------------------- Thrift compact

export interface TV {
  type: number;
  write(w: W): void;
}
export const i32 = (n: number): TV => ({ type: 5, write: (w) => w.zz(n) });
export const i64 = (n: number | bigint): TV => ({ type: 6, write: (w) => w.zz(n) });
export const bin = (s: string | Uint8Array): TV => ({
  type: 8,
  write: (w) => {
    const b = typeof s === 'string' ? te.encode(s) : s;
    w.varint(b.length);
    w.raw(b);
  },
});
export const bool = (b: boolean): TV => ({ type: b ? 1 : 2, write: () => {} });
export const list = (elemType: number, items: TV[]): TV => ({
  type: 9,
  write: (w) => {
    if (items.length < 15) w.byte((items.length << 4) | elemType);
    else {
      w.byte(0xf0 | elemType);
      w.varint(items.length);
    }
    for (const it of items) it.write(w);
  },
});
export const struct = (fields: [number, TV | undefined][]): TV => ({
  type: 12,
  write: (w) => {
    let last = 0;
    for (const [id, v] of fields) {
      if (!v) continue;
      const d = id - last;
      if (d > 0 && d <= 15) w.byte((d << 4) | v.type);
      else {
        w.byte(v.type);
        w.zz(id);
      }
      last = id;
      v.write(w);
    }
    w.byte(0);
  },
});
const thrift = (v: TV) => {
  const w = new W();
  v.write(w);
  return w.bytes();
};

// ---------------------------------------------------------------- codifiche

/** Ibrido RLE: solo sequenze RLE (valori uguali consecutivi). */
export function rleRuns(values: number[], width: number): Uint8Array {
  const w = new W();
  const bw = Math.ceil(width / 8);
  for (let i = 0; i < values.length; ) {
    let j = i;
    while (j < values.length && values[j] === values[i]) j++;
    w.varint((j - i) << 1);
    for (let k = 0; k < bw; k++) w.byte(values[i] >> (8 * k));
    i = j;
  }
  return w.bytes();
}

/** Ibrido RLE: tutto bit-packed (gruppi da 8, LSB prima). */
export function bitPacked(values: number[], width: number): Uint8Array {
  const w = new W();
  const groups = Math.ceil(values.length / 8);
  w.varint((groups << 1) | 1);
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < groups * 8; i++) {
    acc |= (values[i] ?? 0) << bits;
    bits += width;
    while (bits >= 8) {
      w.byte(acc & 0xff);
      acc >>>= 8;
      bits -= 8;
    }
  }
  if (bits > 0) w.byte(acc);
  return w.bytes();
}

/** DELTA_BINARY_PACKED: blocchi da 128 valori, 4 mini-blocchi. */
export function deltaBinary(values: bigint[]): Uint8Array {
  const w = new W();
  const block = 128;
  const minis = 4;
  const per = block / minis;
  w.varint(block);
  w.varint(minis);
  w.varint(values.length);
  w.zz(values[0] ?? 0n);
  const deltas: bigint[] = [];
  for (let i = 1; i < values.length; i++) deltas.push(values[i] - values[i - 1]);
  for (let b = 0; b < deltas.length; b += block) {
    const chunk = deltas.slice(b, b + block);
    const min = chunk.reduce((m, x) => (x < m ? x : m), chunk[0]);
    w.zz(min);
    const widths: number[] = [];
    const packs: Uint8Array[] = [];
    for (let m = 0; m < minis; m++) {
      const part = chunk.slice(m * per, m * per + per).map((x) => x - min);
      if (part.length === 0) {
        widths.push(0);
        continue;
      }
      while (part.length < per) part.push(0n);
      const max = part.reduce((a, x) => (x > a ? x : a), 0n);
      const width = max === 0n ? 0 : max.toString(2).length;
      widths.push(width);
      let acc = 0n;
      let bits = 0;
      const bytes: number[] = [];
      for (const x of part) {
        acc |= x << BigInt(bits);
        bits += width;
        while (bits >= 8) {
          bytes.push(Number(acc & 0xffn));
          acc >>= 8n;
          bits -= 8;
        }
      }
      packs.push(Uint8Array.from(bytes));
    }
    for (const x of widths) w.byte(x);
    for (const p of packs) w.raw(p);
  }
  return w.bytes();
}

/** Snappy con soli letterali (valido, non compresso). */
export function snappyLiteral(data: Uint8Array): Uint8Array {
  const w = new W();
  w.varint(data.length);
  for (let i = 0; i < data.length; i += 256) {
    const part = data.subarray(i, i + 256);
    w.byte(60 << 2);
    w.byte(part.length - 1);
    w.raw(part);
  }
  return w.bytes();
}

// ---------------------------------------------------------------- colonne e file

export type Phys = 'BOOLEAN' | 'INT32' | 'INT64' | 'INT96' | 'FLOAT' | 'DOUBLE' | 'BYTE_ARRAY' | 'FIXED_LEN_BYTE_ARRAY';
const PHYS: Phys[] = ['BOOLEAN', 'INT32', 'INT64', 'INT96', 'FLOAT', 'DOUBLE', 'BYTE_ARRAY', 'FIXED_LEN_BYTE_ARRAY'];

export interface SchemaEl {
  name: string;
  rep?: 'required' | 'optional' | 'repeated';
  type?: Phys;
  typeLength?: number;
  converted?: number;
  logical?: TV;
  scale?: number;
  precision?: number;
  children?: SchemaEl[];
}

function flatten(el: SchemaEl, root = false): TV[] {
  const rep = { required: 0, optional: 1, repeated: 2 }[el.rep ?? 'required'];
  const me = struct([
    [1, el.type ? i32(PHYS.indexOf(el.type)) : undefined],
    [2, el.typeLength !== undefined ? i32(el.typeLength) : undefined],
    [3, root ? undefined : i32(rep)],
    [4, bin(el.name)],
    [5, el.children ? i32(el.children.length) : undefined],
    [6, el.converted !== undefined ? i32(el.converted) : undefined],
    [7, el.scale !== undefined ? i32(el.scale) : undefined],
    [8, el.precision !== undefined ? i32(el.precision) : undefined],
    [10, el.logical],
  ]);
  return [me, ...(el.children ?? []).flatMap((c) => flatten(c))];
}

export function plainValues(type: Phys, values: unknown[], typeLength = 0): Uint8Array {
  const w = new W();
  if (type === 'BOOLEAN') {
    const bytes = new Uint8Array(Math.ceil(values.length / 8));
    values.forEach((v, i) => v && (bytes[i >> 3] |= 1 << (i & 7)));
    w.raw(bytes);
    return w.bytes();
  }
  for (const v of values) {
    const b = new Uint8Array(type === 'INT32' || type === 'FLOAT' ? 4 : type === 'INT96' ? 12 : 8);
    const dv = new DataView(b.buffer);
    switch (type) {
      case 'INT32':
        dv.setInt32(0, v as number, true);
        w.raw(b);
        break;
      case 'INT64':
        dv.setBigInt64(0, BigInt(v as number), true);
        w.raw(b);
        break;
      case 'INT96':
        w.raw(v as Uint8Array);
        break;
      case 'FLOAT':
        dv.setFloat32(0, v as number, true);
        w.raw(b);
        break;
      case 'DOUBLE':
        dv.setFloat64(0, v as number, true);
        w.raw(b);
        break;
      case 'BYTE_ARRAY': {
        const s = typeof v === 'string' ? te.encode(v) : (v as Uint8Array);
        const len = new Uint8Array(4);
        new DataView(len.buffer).setUint32(0, s.length, true);
        w.raw(len);
        w.raw(s);
        break;
      }
      case 'FIXED_LEN_BYTE_ARRAY':
        w.raw((v as Uint8Array).subarray(0, typeLength));
        break;
    }
  }
  return w.bytes();
}

export interface ColumnSpec {
  path: string[];
  type: Phys;
  typeLength?: number;
  maxDef: number;
  maxRep: number;
  /** Livelli e valori (solo quelli presenti, cioè con def = maxDef). */
  def?: number[];
  rep?: number[];
  values: unknown[];
  /** Quante voci (livelli) ha la colonna; senza livelli = values.length. */
  count?: number;
  encoding?: 'plain' | 'dict' | 'delta';
  levels?: 'rle' | 'bitpacked';
  page?: 'v1' | 'v2';
  /** Righe del gruppo divise in più pagine: indici delle voci dove inizia ogni pagina successiva. */
  splitAt?: number[];
}

const CODEC = { none: 0, snappy: 1, gzip: 2 } as const;

function compress(codec: keyof typeof CODEC, data: Uint8Array): Uint8Array {
  if (codec === 'snappy') return snappyLiteral(data);
  if (codec === 'gzip') return new Uint8Array(gzipSync(data));
  return data;
}

const bw = (max: number) => (max <= 0 ? 0 : Math.ceil(Math.log2(max + 1)));
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

function encodeValues(c: ColumnSpec, values: unknown[], dict: unknown[] | null): { enc: number; data: Uint8Array } {
  if (dict) {
    const idx = values.map((v) => dict.indexOf(v));
    const width = bw(dict.length - 1);
    return { enc: 8, data: cat(Uint8Array.of(width), (c.levels === 'bitpacked' ? bitPacked : rleRuns)(idx, width)) };
  }
  if (c.encoding === 'delta') return { enc: 5, data: deltaBinary(values.map((v) => BigInt(v as number))) };
  return { enc: 0, data: plainValues(c.type, values, c.typeLength) };
}

export interface FileSpec {
  schema: SchemaEl;
  /** Gruppi di righe: per ognuno il numero di righe e le colonne. */
  groups: { rows: number; columns: ColumnSpec[] }[];
  codec?: keyof typeof CODEC;
  kv?: Record<string, string>;
}

export function writeParquet(spec: FileSpec): Uint8Array {
  const codec = spec.codec ?? 'none';
  const parts: Uint8Array[] = [te.encode('PAR1')];
  let offset = 4;
  const push = (b: Uint8Array) => {
    parts.push(b);
    offset += b.length;
  };
  const rowGroups: TV[] = [];
  let totalRows = 0;
  for (const g of spec.groups) {
    const chunks: TV[] = [];
    for (const c of g.columns) {
      const count = c.count ?? c.values.length;
      const def = c.def ?? new Array(count).fill(c.maxDef);
      const rep = c.rep ?? new Array(count).fill(0);
      const start = offset;
      let dictOffset: number | undefined;
      let dict: unknown[] | null = null;
      if (c.encoding === 'dict') {
        dict = [...new Set(c.values.map((v) => v))];
        const body = plainValues(c.type, dict, c.typeLength);
        const comp = compress(codec, body);
        dictOffset = offset;
        push(thrift(struct([[1, i32(2)], [2, i32(body.length)], [3, i32(comp.length)], [7, struct([[1, i32(dict.length)], [2, i32(0)]])]])));
        push(comp);
      }
      const dataOffset = offset;
      const bounds = [0, ...(c.splitAt ?? []), count];
      let vi = 0;
      for (let p = 0; p + 1 < bounds.length; p++) {
        const from = bounds[p];
        const to = bounds[p + 1];
        const d = def.slice(from, to);
        const r = rep.slice(from, to);
        const present = d.filter((x) => x === c.maxDef).length;
        const vals = c.values.slice(vi, vi + present);
        vi += present;
        const { enc, data } = encodeValues(c, vals, dict);
        const lv = c.levels === 'bitpacked' ? bitPacked : rleRuns;
        if ((c.page ?? 'v1') === 'v1') {
          const repB = c.maxRep > 0 ? (() => { const x = lv(r, bw(c.maxRep)); return cat(u32(x.length), x); })() : new Uint8Array(0);
          const defB = c.maxDef > 0 ? (() => { const x = lv(d, bw(c.maxDef)); return cat(u32(x.length), x); })() : new Uint8Array(0);
          const body = cat(repB, defB, data);
          const comp = compress(codec, body);
          push(thrift(struct([[1, i32(0)], [2, i32(body.length)], [3, i32(comp.length)], [5, struct([[1, i32(to - from)], [2, i32(enc)], [3, i32(3)], [4, i32(3)]])]])));
          push(comp);
        } else {
          const repB = c.maxRep > 0 ? lv(r, bw(c.maxRep)) : new Uint8Array(0);
          const defB = c.maxDef > 0 ? lv(d, bw(c.maxDef)) : new Uint8Array(0);
          const comp = compress(codec, data);
          const rows = r.filter((x) => x === 0).length;
          push(
            thrift(
              struct([
                [1, i32(3)],
                [2, i32(repB.length + defB.length + data.length)],
                [3, i32(repB.length + defB.length + comp.length)],
                [8, struct([[1, i32(to - from)], [2, i32(to - from - present)], [3, i32(rows)], [4, i32(enc)], [5, i32(defB.length)], [6, i32(repB.length)], [7, bool(codec !== 'none')]])],
              ]),
            ),
          );
          push(cat(repB, defB, comp));
        }
      }
      const size = offset - start;
      chunks.push(
        struct([
          [2, i64(start)],
          [
            3,
            struct([
              [1, i32(PHYS.indexOf(c.type))],
              [2, list(5, [i32(0), i32(3)])],
              [3, list(8, c.path.map((p) => bin(p)))],
              [4, i32(CODEC[codec])],
              [5, i64(count)],
              [6, i64(size)],
              [7, i64(size)],
              [9, i64(dataOffset)],
              [11, dictOffset !== undefined ? i64(dictOffset) : undefined],
            ]),
          ],
        ]),
      );
    }
    rowGroups.push(struct([[1, list(12, chunks)], [2, i64(0)], [3, i64(g.rows)]]));
    totalRows += g.rows;
  }
  const meta = thrift(
    struct([
      [1, i32(1)],
      [2, list(12, flatten(spec.schema, true))],
      [3, i64(totalRows)],
      [4, list(12, rowGroups)],
      [5, spec.kv ? list(12, Object.entries(spec.kv).map(([k, v]) => struct([[1, bin(k)], [2, bin(v)]]))) : undefined],
      [6, bin('stranifi test writer')],
    ]),
  );
  push(meta);
  push(u32(meta.length));
  push(te.encode('PAR1'));
  return cat(...parts);
}
