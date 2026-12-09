// Visualizzatore dei contenuti: riconoscimento del formato, testo, JSON / XML indentati, CSV, esadecimale, ricerca.
// Tutto puro (niente DOM né NiFi), così si prova con i test unitari.

import { isGzip } from './compress.ts';
import { isAvroFile } from './avro-file.ts';
import { isParquet } from './parquet.ts';

export type Format =
  | 'empty' | 'parquet' | 'avro' | 'gzip' | 'zip' | 'pdf' | 'image' | 'json' | 'ndjson' | 'xml' | 'csv' | 'yaml' | 'html'
  | 'text' | 'binary';

export const FORMAT_LABEL: Record<Format, string> = {
  empty: 'vuoto',
  parquet: 'Parquet',
  avro: 'Avro',
  gzip: 'gzip',
  zip: 'ZIP',
  pdf: 'PDF',
  image: 'immagine',
  json: 'JSON',
  ndjson: 'JSON a righe',
  xml: 'XML',
  csv: 'CSV',
  yaml: 'YAML',
  html: 'HTML',
  text: 'testo',
  binary: 'binario',
};

const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);

/** Tipo MIME di un'immagine dai primi byte (niente SVG: è testo, e va trattato come tale). */
export function imageMime(b: Uint8Array): string | undefined {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (starts(b, [0x42, 0x4d]) && b.length > 26) return 'image/bmp';
  return undefined;
}

/** Testo o binario: zeri o troppi caratteri di controllo nei primi 8 KB. */
export function looksBinary(b: Uint8Array): boolean {
  const head = b.subarray(0, 8192);
  if (head.length === 0) return false;
  // UTF-16 con BOM: testo.
  if (starts(head, [0xff, 0xfe]) || starts(head, [0xfe, 0xff])) return false;
  let ctrl = 0;
  for (const x of head) {
    if (x === 0) return true;
    if (x < 9 || (x > 13 && x < 32)) ctrl++;
  }
  return ctrl / head.length > 0.1;
}

export interface Hints {
  /** Attributo mime.type o parametro mimeType della pagina di NiFi. */
  mime?: string;
  filename?: string;
}

/** Formato del contenuto: prima i byte (firme), poi il testo, poi le indicazioni di NiFi. */
export function detectFormat(b: Uint8Array, text: string | undefined, hints: Hints = {}): Format {
  if (b.length === 0) return 'empty';
  if (isParquet(b)) return 'parquet';
  if (isAvroFile(b)) return 'avro';
  if (isGzip(b)) return 'gzip';
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  if (starts(b, [0x25, 0x50, 0x44, 0x46])) return 'pdf';
  if (imageMime(b)) return 'image';
  if (text === undefined) return 'binary';
  const mime = (hints.mime ?? '').toLowerCase();
  const ext = (hints.filename ?? '').toLowerCase().split('.').pop() ?? '';
  // trimStart toglie anche il BOM (U+FEFF).
  const t = text.trimStart();
  if ((t.startsWith('{') || t.startsWith('[')) && isJson(t)) return 'json';
  if (t.startsWith('{') && isNdjson(t)) return 'ndjson';
  if (/^<!doctype html|^<html[\s>]/i.test(t) || mime.includes('html') || ext === 'html' || ext === 'htm') return 'html';
  if (t.startsWith('<') && /^<(\?xml|[A-Za-z_][\w.:-]*[\s>/]|!--)/.test(t)) return 'xml';
  if (mime.includes('csv') || ext === 'csv' || ext === 'tsv' || mime.includes('tab-separated')) return 'csv';
  if (mime.includes('yaml') || ext === 'yaml' || ext === 'yml') return 'yaml';
  if (looksCsv(t)) return 'csv';
  return 'text';
}

function isJson(t: string): boolean {
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

/** JSON a righe (NDJSON / JSON Lines): ogni riga non vuota è un JSON. Si controllano le prime 50. */
export function isNdjson(t: string): boolean {
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return false;
  return lines.slice(0, 50).every((l) => isJson(l.trim()));
}

/** CSV se almeno 2 righe e lo stesso numero (> 1) di colonne nelle prime. */
function looksCsv(t: string): boolean {
  const sample = t.slice(0, 20000);
  const d = guessDelimiter(sample);
  if (!d) return false;
  const rows = parseCsv(sample, d, 20).filter((r) => r.length > 1 || r[0] !== '');
  if (rows.length < 2) return false;
  const n = rows[0].length;
  return n > 1 && rows.slice(1, -1).every((r) => r.length === n);
}

// ---------------------------------------------------------------- testo

export type TextEncoding = 'utf-8' | 'windows-1252' | 'utf-16le' | 'utf-16be';

export const ENCODINGS: { v: TextEncoding; label: string }[] = [
  { v: 'utf-8', label: 'UTF-8' },
  { v: 'windows-1252', label: 'Latin-1 (Windows-1252)' },
  { v: 'utf-16le', label: 'UTF-16 LE' },
  { v: 'utf-16be', label: 'UTF-16 BE' },
];

/** Codifica dal BOM, altrimenti UTF-8 se valido, altrimenti Latin-1. */
export function guessEncoding(b: Uint8Array): TextEncoding {
  if (starts(b, [0xff, 0xfe])) return 'utf-16le';
  if (starts(b, [0xfe, 0xff])) return 'utf-16be';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b);
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

export function decodeText(b: Uint8Array, enc: TextEncoding): string {
  return new TextDecoder(enc).decode(b); // il BOM viene tolto da TextDecoder
}

// ---------------------------------------------------------------- JSON e XML indentati

/**
 * JSON indentato senza passare da JSON.parse per i valori: i numeri restano come sono scritti (un id a 19 cifre non
 * diventa ...000). Il testo deve essere JSON valido (lo si controlla prima).
 */
export function prettyJson(text: string, indent = 2): string {
  const out: string[] = [];
  let depth = 0;
  const nl = () => '\n' + ' '.repeat(depth * indent);
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out.push(text.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (c === ' ' || c === '\n' || c === '\r' || c === '\t') {
      i++;
      continue;
    }
    if (c === '{' || c === '[') {
      // Oggetti e liste vuoti su una riga.
      let j = i + 1;
      while (j < n && /\s/.test(text[j])) j++;
      if (text[j] === (c === '{' ? '}' : ']')) {
        out.push(c + text[j]);
        i = j + 1;
        continue;
      }
      depth++;
      out.push(c + nl());
      i++;
      continue;
    }
    if (c === '}' || c === ']') {
      depth--;
      out.push(nl() + c);
      i++;
      continue;
    }
    if (c === ',') {
      out.push(',' + nl());
      i++;
      continue;
    }
    if (c === ':') {
      out.push(': ');
      i++;
      continue;
    }
    let j = i;
    while (j < n && !/[\s,:{}[\]"]/.test(text[j])) j++;
    out.push(text.slice(i, j));
    i = j;
  }
  return out.join('');
}

/** JSON a righe: ogni riga indentata, separate da una riga vuota. */
export function prettyNdjson(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => (isJson(l) ? prettyJson(l) : l))
    .join('\n\n');
}

/** XML indentato: un elemento per riga, il testo breve resta sulla riga del suo elemento. */
export function prettyXml(text: string, indent = 2): string {
  const tokens = text.match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>|<[^>]+>|[^<]+/gi) ?? [];
  const lines: string[] = [];
  let depth = 0;
  const pad = () => ' '.repeat(depth * indent);
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.startsWith('</')) {
      depth = Math.max(0, depth - 1);
      lines.push(pad() + t);
    } else if (t.startsWith('<') && !t.startsWith('<!') && !t.startsWith('<?') && !t.endsWith('/>')) {
      // <a>testo</a> su una riga sola.
      const next = tokens[k + 1];
      const close = tokens[k + 2];
      if (next !== undefined && !next.startsWith('<') && close?.startsWith('</')) {
        lines.push(pad() + t + next.trim() + close);
        k += 2;
        continue;
      }
      if (next?.startsWith('</')) {
        lines.push(pad() + t + next);
        k += 1;
        continue;
      }
      lines.push(pad() + t);
      depth++;
    } else if (t.startsWith('<')) {
      lines.push(pad() + t);
    } else if (t.trim()) {
      lines.push(pad() + t.trim());
    }
  }
  return lines.join('\n');
}

export function isWellFormedXml(text: string): boolean {
  const stack: string[] = [];
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>|<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (!m[2]) continue;
    if (m[3]) continue;
    if (m[1]) {
      if (stack.pop() !== m[2]) return false;
    } else stack.push(m[2]);
  }
  return stack.length === 0;
}

// ---------------------------------------------------------------- CSV

/** Separatore più probabile tra , ; tab | (stesso numero di occorrenze nelle prime righe, fuori dalle virgolette). */
export function guessDelimiter(text: string): string | undefined {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  if (lines.length === 0) return undefined;
  let best: string | undefined;
  let bestScore = 0;
  for (const d of [',', ';', '\t', '|']) {
    const counts = lines.map((l) => {
      let n = 0;
      let q = false;
      for (const c of l) {
        if (c === '"') q = !q;
        else if (c === d && !q) n++;
      }
      return n;
    });
    if (counts[0] === 0) continue;
    const same = counts.filter((n) => n === counts[0]).length;
    const score = same * 1000 + counts[0];
    if (same >= Math.ceil(lines.length * 0.8) && score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** CSV secondo RFC 4180: virgolette doppie, "" dentro le virgolette, a capo nei campi tra virgolette. */
export function parseCsv(text: string, delim: string, maxRows = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  let i = 0;
  const n = text.length;
  while (i < n && rows.length < maxRows) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        q = false;
      } else field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      q = true;
    } else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else field += c;
    i++;
  }
  if (rows.length < maxRows && (field !== '' || row.length)) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------- tabelle

export interface Table {
  columns: string[];
  rows: string[][];
}

/** Testo di una cella: stringhe così come sono, il resto in JSON compatto. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

/** Tabella da una lista di record (Parquet, Avro, JSON a righe): colonne nell'ordine in cui compaiono. */
export function tableFromRecords(records: unknown[], columns?: string[]): Table {
  const cols = columns ? [...columns] : [];
  const seen = new Set(cols);
  if (!columns) {
    for (const r of records.slice(0, 1000)) {
      if (r && typeof r === 'object' && !Array.isArray(r)) {
        for (const k of Object.keys(r)) if (!seen.has(k)) seen.add(k), cols.push(k);
      }
    }
  }
  if (cols.length === 0) return { columns: ['valore'], rows: records.map((r) => [cellText(r)]) };
  return {
    columns: cols,
    rows: records.map((r) => cols.map((c) => (r && typeof r === 'object' ? cellText((r as any)[c]) : ''))),
  };
}

/** Tabella da un CSV: la prima riga è l'intestazione se nessuna cella è vuota o un numero. */
export function tableFromCsv(text: string, delim: string): Table {
  const rows = parseCsv(text, delim).filter((r) => r.length > 1 || r[0] !== '');
  if (rows.length === 0) return { columns: [], rows: [] };
  const width = Math.max(...rows.map((r) => r.length));
  const head = rows[0];
  const isHeader = head.every((c) => c.trim() !== '' && !/^-?\d+([.,]\d+)?$/.test(c.trim()));
  const columns = isHeader ? head.map((c, i) => c || `colonna ${i + 1}`) : Array.from({ length: width }, (_, i) => `colonna ${i + 1}`);
  while (columns.length < width) columns.push(`colonna ${columns.length + 1}`);
  return { columns, rows: isHeader ? rows.slice(1) : rows };
}

/** Tabella come testo separato da tab (si incolla in Excel) o CSV. */
export function tableText(t: Table, delim: '\t' | ',' | ';' = '\t'): string {
  const cell = (c: string) => (/["\r\n]/.test(c) || c.includes(delim) ? `"${c.replace(/"/g, '""')}"` : c);
  return [t.columns, ...t.rows].map((r) => r.map(cell).join(delim)).join('\r\n');
}

/** Record come JSON leggibile (lista), con i BigInt come testo. */
export function recordsJson(records: unknown[]): string {
  return JSON.stringify(records, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
}

// ---------------------------------------------------------------- esadecimale

/** Vista esadecimale: offset, 16 byte, caratteri stampabili. */
export function hexDump(b: Uint8Array, max = 1024 * 1024): string {
  const n = Math.min(b.length, max);
  const lines: string[] = [];
  for (let off = 0; off < n; off += 16) {
    const row = b.subarray(off, Math.min(off + 16, n));
    let hex = '';
    let asc = '';
    for (let i = 0; i < 16; i++) {
      if (i < row.length) {
        hex += row[i].toString(16).padStart(2, '0') + ' ';
        asc += row[i] >= 32 && row[i] < 127 ? String.fromCharCode(row[i]) : '.';
      } else hex += '   ';
      if (i === 7) hex += ' ';
    }
    lines.push(`${off.toString(16).padStart(8, '0')}  ${hex} |${asc}|`);
  }
  if (b.length > n) lines.push(`… altri ${b.length - n} byte non mostrati`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- righe e ricerca

export interface Lines {
  /** Inizio (offset nel testo) di ogni riga mostrata. */
  starts: number[];
  /** Numero della riga vera (da 1) di ogni riga mostrata; 0 = continuazione di una riga spezzata. */
  numbers: number[];
  /** Lunghezza della riga mostrata più lunga. */
  maxLen: number;
  /** Righe vere nel testo. */
  count: number;
}

/**
 * Righe da mostrare: una per riga del testo, spezzata ogni `width` caratteri (a capo automatico o righe enormi, così
 * anche un JSON minificato da 10 MB si scorre senza bloccare la pagina).
 */
export function splitLines(text: string, width: number): Lines {
  const starts: number[] = [];
  const numbers: number[] = [];
  let maxLen = 0;
  let line = 1;
  let s = 0;
  const n = text.length;
  const push = (from: number, to: number) => {
    let first = true;
    for (let p = from; first || p < to; p += width) {
      starts.push(p);
      numbers.push(first ? line : 0);
      maxLen = Math.max(maxLen, Math.min(width, to - p));
      first = false;
    }
  };
  for (let i = 0; i < n; i++) {
    if (text.charCodeAt(i) === 10) {
      push(s, i > s && text.charCodeAt(i - 1) === 13 ? i - 1 : i);
      s = i + 1;
      line++;
    }
  }
  push(s, n);
  return { starts, numbers, maxLen, count: line };
}

/** Fine (esclusa) della riga mostrata k: inizio della successiva senza l'a capo. */
export function lineEnd(text: string, lines: Lines, k: number): number {
  const next = lines.starts[k + 1];
  if (next === undefined) return text.length;
  if (lines.numbers[k + 1] === 0) return next; // continuazione: niente a capo in mezzo
  let e = next - 1; // \n
  if (e > 0 && text.charCodeAt(e - 1) === 13) e--;
  return Math.max(lines.starts[k], e);
}

export interface SearchOpts {
  caseSensitive?: boolean;
  regex?: boolean;
  wholeWord?: boolean;
}

export interface Match {
  start: number;
  end: number;
}

export const MAX_MATCHES = 100000;

/** Occorrenze nel testo (offset assoluti, in ordine). Lancia un errore se l'espressione regolare non è valida. */
export function findMatches(text: string, query: string, o: SearchOpts = {}): Match[] {
  if (!query) return [];
  const out: Match[] = [];
  if (!o.regex && !o.wholeWord) {
    const hay = o.caseSensitive ? text : text.toLowerCase();
    const needle = o.caseSensitive ? query : query.toLowerCase();
    // toLowerCase può cambiare la lunghezza solo per pochi caratteri speciali: in quel caso si passa alla regex.
    if (hay.length === text.length && needle.length === query.length) {
      let i = hay.indexOf(needle);
      while (i >= 0 && out.length < MAX_MATCHES) {
        out.push({ start: i, end: i + needle.length });
        i = hay.indexOf(needle, i + needle.length);
      }
      return out;
    }
  }
  const src = o.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // "u" solo per la parola intera (serve per \p{L}): con "u" alcune regex scritte a mano diventerebbero non valide.
  const flags = `g${o.caseSensitive ? '' : 'i'}${o.wholeWord ? 'u' : ''}`;
  const re = new RegExp(o.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])` : src, flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < MAX_MATCHES) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Prima occorrenza che finisce dopo `pos` (ricerca binaria): per disegnare solo le righe visibili. */
export function firstMatchAfter(matches: Match[], pos: number): number {
  let lo = 0;
  let hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid].end <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Riga mostrata che contiene l'offset. */
export function lineOf(lines: Lines, pos: number): number {
  let lo = 0;
  let hi = lines.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines.starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Righe di una tabella che contengono la ricerca (in qualsiasi cella). */
export function matchRows(t: Table, query: string, o: SearchOpts = {}): number[] {
  if (!query) return [];
  const out: number[] = [];
  for (let i = 0; i < t.rows.length; i++) {
    if (findMatches(t.rows[i].join('\u0000'), query, o).length) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------- file

const EXT: Partial<Record<Format, string>> = {
  parquet: 'parquet', avro: 'avro', gzip: 'gz', zip: 'zip', pdf: 'pdf', json: 'json', ndjson: 'jsonl', xml: 'xml',
  csv: 'csv', yaml: 'yaml', html: 'html', text: 'txt', binary: 'bin',
};

/** Nome del file da scaricare: quello del flowfile, con l'estensione del formato se non ne ha una. */
export function downloadName(filename: string | undefined, format: Format, imageType?: string): string {
  const base = (filename || 'flowfile').replace(/[\\/:*?"<>|]+/g, '_');
  if (/\.[A-Za-z0-9]{1,8}$/.test(base)) return base;
  const ext = format === 'image' ? (imageType?.split('/')[1] ?? 'img').replace('jpeg', 'jpg') : (EXT[format] ?? 'bin');
  return `${base}.${ext}`;
}

/**
 * Tipo con cui aprire il contenuto in una scheda nuova. La scheda ha l'origine di NiFi: niente HTML, SVG o XML
 * interpretati (potrebbero eseguire script con la sessione dell'utente), solo immagini, PDF e testo semplice.
 */
export function safeOpenType(format: Format, imageType?: string): string {
  if (format === 'image' && imageType) return imageType;
  if (format === 'pdf') return 'application/pdf';
  // Il JSON il browser lo mostra come testo (Chrome con "Stampa elegante"): niente script.
  if (format === 'json') return 'application/json;charset=utf-8';
  return 'text/plain;charset=utf-8';
}
