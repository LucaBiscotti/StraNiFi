// Decompressione senza dipendenze, per il visualizzatore dei contenuti (Parquet, Avro, gzip).
// - snappy e LZ4 scritti qui (sono formati semplici);
// - gzip / deflate con DecompressionStream, che c'è nei browser e in Node.

/** Snappy "raw" (quello di Parquet e, con 4 byte di CRC in fondo, di Avro). */
export function snappyUncompress(input: Uint8Array): Uint8Array {
  let pos = 0;
  let len = 0;
  for (let shift = 0; ; shift += 7) {
    const b = input[pos++];
    if (b === undefined) throw new Error('snappy: lunghezza mancante');
    len += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) break;
  }
  const out = new Uint8Array(len);
  let o = 0;
  while (pos < input.length) {
    const tag = input[pos++];
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) {
        const bytes = n - 59;
        n = 0;
        for (let i = 0; i < bytes; i++) n |= input[pos++] << (8 * i);
        n >>>= 0;
      }
      n += 1;
      if (pos + n > input.length || o + n > len) throw new Error('snappy: dati troncati');
      out.set(input.subarray(pos, pos + n), o);
      pos += n;
      o += n;
      continue;
    }
    let n: number;
    let offset: number;
    if (kind === 1) {
      n = ((tag >> 2) & 7) + 4;
      offset = ((tag >> 5) << 8) | input[pos++];
    } else if (kind === 2) {
      n = (tag >> 2) + 1;
      offset = input[pos] | (input[pos + 1] << 8);
      pos += 2;
    } else {
      n = (tag >> 2) + 1;
      offset = (input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24)) >>> 0;
      pos += 4;
    }
    if (offset === 0 || offset > o || o + n > len) throw new Error('snappy: riferimento non valido');
    // Le copie possono sovrapporsi (offset < n): byte per byte.
    for (let i = 0; i < n; i++, o++) out[o] = out[o - offset];
  }
  if (o !== len) throw new Error('snappy: lunghezza diversa da quella dichiarata');
  return out;
}

/** Un blocco LZ4 senza cornice ("LZ4_RAW" di Parquet). */
export function lz4BlockUncompress(input: Uint8Array, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  let pos = 0;
  let o = 0;
  while (pos < input.length) {
    const token = input[pos++];
    let lit = token >> 4;
    if (lit === 15) {
      let b: number;
      do {
        b = input[pos++];
        lit += b;
      } while (b === 255);
    }
    if (o + lit > outLen || pos + lit > input.length) throw new Error('lz4: dati troncati');
    out.set(input.subarray(pos, pos + lit), o);
    pos += lit;
    o += lit;
    if (pos >= input.length) break; // l'ultima sequenza ha solo letterali
    const offset = input[pos] | (input[pos + 1] << 8);
    pos += 2;
    let n = (token & 15) + 4;
    if ((token & 15) === 15) {
      let b: number;
      do {
        b = input[pos++];
        n += b;
      } while (b === 255);
    }
    if (offset === 0 || offset > o || o + n > outLen) throw new Error('lz4: riferimento non valido');
    for (let i = 0; i < n; i++, o++) out[o] = out[o - offset];
  }
  return o === outLen ? out : out.subarray(0, o);
}

/**
 * LZ4 di Parquet (codec 5): storicamente con la cornice di Hadoop (lunghezze big-endian davanti a ogni blocco);
 * alcuni scrittori mettono il blocco nudo. Si prova la prima, poi il secondo.
 */
export function lz4HadoopUncompress(input: Uint8Array, outLen: number): Uint8Array {
  try {
    const out = new Uint8Array(outLen);
    let pos = 0;
    let o = 0;
    while (pos < input.length) {
      const dv = new DataView(input.buffer, input.byteOffset + pos, 8);
      const total = dv.getUint32(0);
      const clen = dv.getUint32(4);
      pos += 8;
      if (total > outLen - o || pos + clen > input.length) throw new Error('cornice');
      out.set(lz4BlockUncompress(input.subarray(pos, pos + clen), total), o);
      pos += clen;
      o += total;
    }
    if (o !== outLen) throw new Error('cornice');
    return out;
  } catch {
    return lz4BlockUncompress(input, outLen);
  }
}

export type InflateFormat = 'gzip' | 'deflate' | 'deflate-raw';

/** gzip, zlib o deflate puro con DecompressionStream. */
export async function inflate(input: Uint8Array, format: InflateFormat): Promise<Uint8Array> {
  const DS = (globalThis as any).DecompressionStream;
  if (!DS) throw new Error('Il browser non sa decomprimere (DecompressionStream assente).');
  const stream = new Blob([input as BlobPart]).stream().pipeThrough(new DS(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
