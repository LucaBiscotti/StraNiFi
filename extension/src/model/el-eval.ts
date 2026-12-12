// Tester dell'Expression Language: valutatore locale delle espressioni di NiFi (`${filename:toUpper()}`), per
// vedere subito il risultato su attributi di esempio. Copre le funzioni più usate; quelle che non sa calcolare le
// segnala (`unsupported`) e la verifica vera si fa con NiFi (`nifiCheckSpec`, tramite il Jolt della 1.x e 2.x).
// Logica pura: nessun accesso a NiFi né al DOM.

import { evalJsonPath } from './life.ts';

// ---------------------------------------------------------------------------------------------- valori

export type ElValue =
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'whole'; v: number }
  | { t: 'dec'; v: number }
  | { t: 'date'; v: Date }
  | { t: 'null' };

export interface ElContext {
  attributes: Record<string, string>;
  /** Valori dei parametri (`#{nome}`), se noti. */
  parameters?: Record<string, string>;
  /** Per i test: ora fissa, fuso orario, generatori. */
  now?: Date;
  timeZone?: string;
  random?: () => number;
  uuid?: () => string;
}

export type ElType = 'string' | 'boolean' | 'number' | 'decimal' | 'date' | 'null';

export interface ElResult {
  ok: boolean;
  /** Il risultato come lo scriverebbe NiFi in un attributo (null diventa testo vuoto). */
  value: string;
  type: ElType;
  error?: string;
  /** Funzioni (o parametri) che qui non si possono calcolare: il risultato non è affidabile. */
  unsupported: string[];
  /** Usa funzioni che cambiano a ogni valutazione (now, UUID, random…). */
  volatile: boolean;
}

class ElError extends Error {}

// ---------------------------------------------------------------------------------------------- sintassi

type Arg = { k: 'str'; v: string } | { k: 'num'; v: number; dec: boolean } | { k: 'bool'; v: boolean } | { k: 'expr'; e: Expr };
interface Call {
  name: string;
  args: Arg[];
}
interface Expr {
  subject: { k: 'attr'; name: string } | { k: 'fn'; call: Call };
  chain: Call[];
  /** Posizione nel testo sorgente, `${` compreso e `}` escluso. */
  start: number;
  end: number;
}
type Part = { k: 'text'; v: string; src: string } | { k: 'expr'; e: Expr } | { k: 'param'; name: string; src: string };

const NAME_CHAR = /[^\s${}()[\],:;/*'"]/;
const FN_CHAR = /[A-Za-z0-9_]/;

class Parser {
  i = 0;
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  fail(msg: string): never {
    throw new ElError(`${msg} (posizione ${this.i + 1})`);
  }
  ws() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++;
  }
  /** Dopo `${`: soggetto, catena di funzioni, `}`. */
  expr(start: number): Expr {
    this.ws();
    let subject: Expr['subject'];
    const c = this.s[this.i];
    if (c === "'" || c === '"') subject = { k: 'attr', name: this.str() };
    else {
      const from = this.i;
      while (this.i < this.s.length && NAME_CHAR.test(this.s[this.i])) this.i++;
      const name = this.s.slice(from, this.i);
      if (!name) this.fail(this.i >= this.s.length ? 'Manca la chiusura "}"' : `Carattere inatteso "${this.s[this.i]}"`);
      this.ws();
      if (this.s[this.i] === '(') subject = { k: 'fn', call: { name, args: this.args() } };
      else subject = { k: 'attr', name };
    }
    const chain: Call[] = [];
    for (;;) {
      this.ws();
      const ch = this.s[this.i];
      if (ch === '}') {
        const end = this.i;
        this.i++;
        return { subject, chain, start, end };
      }
      if (ch !== ':') this.fail(ch === undefined ? 'Manca la chiusura "}"' : `Atteso ":" o "}", trovato "${ch}"`);
      this.i++;
      this.ws();
      const from = this.i;
      while (this.i < this.s.length && FN_CHAR.test(this.s[this.i])) this.i++;
      const name = this.s.slice(from, this.i);
      if (!name) this.fail('Manca il nome della funzione dopo ":"');
      this.ws();
      if (this.s[this.i] !== '(') this.fail(`Mancano le parentesi dopo "${name}"`);
      chain.push({ name, args: this.args() });
    }
  }
  args(): Arg[] {
    this.i++; // (
    const out: Arg[] = [];
    this.ws();
    if (this.s[this.i] === ')') {
      this.i++;
      return out;
    }
    for (;;) {
      this.ws();
      out.push(this.arg());
      this.ws();
      const c = this.s[this.i];
      if (c === ',') {
        this.i++;
        continue;
      }
      if (c === ')') {
        this.i++;
        return out;
      }
      this.fail(c === undefined ? 'Manca la parentesi ")"' : `Atteso "," o ")", trovato "${c}"`);
    }
  }
  arg(): Arg {
    const c = this.s[this.i];
    if (c === "'" || c === '"') return { k: 'str', v: this.str() };
    if (this.s.startsWith('${', this.i)) {
      const start = this.i;
      this.i += 2;
      return { k: 'expr', e: this.expr(start) };
    }
    const num = this.s.slice(this.i).match(/^-?\d+(\.\d+)?([eE][+-]?\d+)?/);
    if (num) {
      this.i += num[0].length;
      return { k: 'num', v: Number(num[0]), dec: !!(num[1] || num[2]) };
    }
    const b = this.s.slice(this.i).match(/^(true|false)\b/);
    if (b) {
      this.i += b[0].length;
      return { k: 'bool', v: b[0] === 'true' };
    }
    this.fail(c === undefined ? 'Argomento mancante' : `Argomento non valido "${c}" (i testi vanno tra apici)`);
  }
  str(): string {
    const q = this.s[this.i++];
    let out = '';
    while (this.i < this.s.length) {
      const c = this.s[this.i++];
      if (c === q) return out;
      if (c === '\\' && this.i < this.s.length) {
        const n = this.s[this.i++];
        // Come il lexer di NiFi: le sequenze sconosciute (\d, \.) restano, così le regex si scrivono come in Java.
        out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n === "'" || n === '"' || n === '\\' ? n : '\\' + n;
      } else out += c;
    }
    this.fail(`Testo tra apici non chiuso (${q})`);
  }
}

/** Testo con espressioni: pezzi di testo, `${…}` e `#{parametro}`. `$${` è un "${" letterale. */
function parseTemplate(src: string): Part[] {
  const parts: Part[] = [];
  let text = '';
  let textFrom = 0;
  const flush = (to: number) => {
    if (text) parts.push({ k: 'text', v: text, src: src.slice(textFrom, to) });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    if (src[i] === '$') {
      let n = 0;
      while (src[i + n] === '$') n++;
      if (src[i + n] === '{') {
        text += '$'.repeat(Math.floor(n / 2));
        if (n % 2 === 0) {
          // $${ → "${" letterale
          text += '{';
          i += n + 1;
          continue;
        }
        flush(i + n - 1);
        const p = new Parser(src);
        p.i = i + n + 1;
        const e = p.expr(i + n - 1);
        parts.push({ k: 'expr', e });
        i = p.i;
        textFrom = i;
        continue;
      }
      text += '$'.repeat(n);
      i += n;
      continue;
    }
    if (src.startsWith('#{', i)) {
      const end = src.indexOf('}', i);
      if (end > i) {
        flush(i);
        const raw = src.slice(i + 2, end).trim();
        parts.push({ k: 'param', name: raw.replace(/^'(.*)'$/, '$1'), src: src.slice(i, end + 1) });
        i = end + 1;
        textFrom = i;
        continue;
      }
    }
    text += src[i++];
  }
  flush(src.length);
  return parts;
}

// ---------------------------------------------------------------------------------------------- conversioni

const S = (v: string | null | undefined): ElValue => (v === null || v === undefined ? { t: 'null' } : { t: 'str', v });
const B = (v: boolean): ElValue => ({ t: 'bool', v });
const W = (v: number): ElValue => ({ t: 'whole', v: Math.trunc(v) });
const D = (v: number): ElValue => ({ t: 'dec', v });
const NULL: ElValue = { t: 'null' };

/** Come Java stampa un double (3.0, 2.5, 1.0E10). */
export function javaDouble(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : '-Infinity';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e7 || a < 1e-3)) {
    const [m, e] = v.toExponential().split('e');
    return `${m.includes('.') ? m : m + '.0'}E${Number(e)}`;
  }
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}

function asString(v: ElValue, ctx: Ctx): string | null {
  switch (v.t) {
    case 'str':
      return v.v;
    case 'bool':
      return String(v.v);
    case 'whole':
      return String(v.v);
    case 'dec':
      return javaDouble(v.v);
    case 'date':
      return formatDate(v.v, 'EEE MMM dd HH:mm:ss zzz yyyy', ctx.tz);
    case 'null':
      return null;
  }
}

function asNumber(v: ElValue, fn: string): ElValue {
  switch (v.t) {
    case 'whole':
    case 'dec':
    case 'null':
      return v;
    case 'date':
      return W(v.v.getTime());
    case 'bool':
      throw new ElError(`${fn}: il valore è vero/falso, non un numero`);
    case 'str': {
      const t = v.v.trim();
      if (/^[+-]?\d+$/.test(t)) return W(Number(t));
      if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return D(Number(t));
      throw new ElError(`${fn}: "${v.v}" non è un numero`);
    }
  }
}

function asBool(v: ElValue): boolean {
  if (v.t === 'bool') return v.v;
  if (v.t === 'str') return v.v.trim().toLowerCase() === 'true';
  return false;
}

function typeOf(v: ElValue): ElType {
  return v.t === 'str' ? 'string' : v.t === 'bool' ? 'boolean' : v.t === 'whole' ? 'number' : v.t === 'dec' ? 'decimal' : v.t;
}

// ---------------------------------------------------------------------------------------------- date (SimpleDateFormat)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface Fields {
  y: number;
  M: number; // 1-12
  d: number;
  H: number;
  m: number;
  s: number;
  S: number;
  dow: number; // 0 = domenica
  offsetMin: number;
  zone: string;
}

function zoneFields(date: Date, tz?: string): Fields {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
    timeZoneName: 'short',
  });
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(date)) p[x.type] = x.value;
  const y = Number(p.year);
  const M = Number(p.month);
  const d = Number(p.day);
  const H = Number(p.hour) % 24;
  const m = Number(p.minute);
  const s = Number(p.second);
  const wall = Date.UTC(y, M - 1, d, H, m, s);
  const offsetMin = Math.round((wall - Math.floor(date.getTime() / 1000) * 1000) / 60000);
  // Java scrive l'abbreviazione (CET, EST): en-US la conosce per l'America, en-GB per l'Europa.
  let zone = p.timeZoneName ?? 'GMT';
  if (/^GMT[+-]/.test(zone)) {
    const gb = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' }).formatToParts(date).find((x) => x.type === 'timeZoneName')?.value;
    if (gb && !/^GMT[+-]/.test(gb)) zone = gb;
  }
  return { y, M, d, H, m, s, S: ((date.getTime() % 1000) + 1000) % 1000, dow: DAYS.findIndex((x) => x.startsWith(p.weekday ?? '')), offsetMin, zone };
}

function checkTz(tz: string | undefined): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    throw new ElError(`Fuso orario sconosciuto: "${tz}"`);
  }
}

/** Pezzi di un formato SimpleDateFormat: lettere ripetute o testo letterale. */
function tokens(pattern: string): { field?: string; n: number; text?: string }[] {
  const out: { field?: string; n: number; text?: string }[] = [];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === "'") {
      if (pattern[i + 1] === "'") {
        out.push({ text: "'", n: 0 });
        i += 2;
        continue;
      }
      let j = i + 1;
      let lit = '';
      while (j < pattern.length) {
        if (pattern[j] === "'" && pattern[j + 1] === "'") {
          lit += "'";
          j += 2;
        } else if (pattern[j] === "'") break;
        else lit += pattern[j++];
      }
      out.push({ text: lit, n: 0 });
      i = j + 1;
    } else if (/[A-Za-z]/.test(c)) {
      let n = 1;
      while (pattern[i + n] === c) n++;
      if (!/[GyYMLwWDdFEuaHkKhmsSzZX]/.test(c)) throw new ElError(`Lettera "${c}" non valida nel formato della data`);
      out.push({ field: c, n });
      i += n;
    } else {
      out.push({ text: c, n: 0 });
      i++;
    }
  }
  return out;
}

const pad = (v: number, n: number) => String(Math.abs(v)).padStart(n, '0');
const offsetText = (min: number, colon: boolean, short = false) => {
  const sign = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  return sign + pad(Math.floor(a / 60), 2) + (short ? '' : (colon ? ':' : '') + pad(a % 60, 2));
};

export function formatDate(date: Date, pattern: string, tz?: string): string {
  const f = zoneFields(date, tz);
  const doy = Math.round((Date.UTC(f.y, f.M - 1, f.d) - Date.UTC(f.y, 0, 1)) / 86400000) + 1;
  return tokens(pattern)
    .map((t) => {
      if (t.text !== undefined) return t.text;
      const n = t.n;
      switch (t.field) {
        case 'G':
          return 'AD';
        case 'y':
        case 'Y':
          return n === 2 ? pad(f.y % 100, 2) : pad(f.y, n);
        case 'M':
        case 'L':
          return n >= 4 ? MONTHS[f.M - 1] : n === 3 ? MONTHS[f.M - 1].slice(0, 3) : pad(f.M, n);
        case 'd':
          return pad(f.d, n);
        case 'D':
          return pad(doy, n);
        case 'E':
          return n >= 4 ? DAYS[f.dow] : DAYS[f.dow].slice(0, 3);
        case 'u':
          return String(f.dow === 0 ? 7 : f.dow);
        case 'a':
          return f.H < 12 ? 'AM' : 'PM';
        case 'H':
          return pad(f.H, n);
        case 'k':
          return pad(f.H === 0 ? 24 : f.H, n);
        case 'K':
          return pad(f.H % 12, n);
        case 'h':
          return pad(f.H % 12 === 0 ? 12 : f.H % 12, n);
        case 'm':
          return pad(f.m, n);
        case 's':
          return pad(f.s, n);
        case 'S':
          return pad(f.S, n);
        case 'z':
          return f.zone;
        case 'Z':
          return offsetText(f.offsetMin, false);
        case 'X':
          return f.offsetMin === 0 ? 'Z' : offsetText(f.offsetMin, n >= 3, n === 1);
        case 'w':
        case 'W':
        case 'F':
          throw new ElError(`Formato con "${t.field}" (settimane) non supportato qui: usa Verifica con NiFi`);
      }
      return '';
    })
    .join('');
}

/** Millisecondi UTC di un'ora "da orologio" in un fuso. */
function wallToUtc(y: number, M: number, d: number, H: number, m: number, s: number, S: number, tz?: string): number {
  const guess = Date.UTC(y, M - 1, d, H, m, s, S);
  let t = guess - zoneFields(new Date(guess), tz).offsetMin * 60000;
  t = guess - zoneFields(new Date(t), tz).offsetMin * 60000;
  return t;
}

export function parseDate(text: string, pattern: string, tz?: string): Date {
  const toks = tokens(pattern);
  const groups: string[] = [];
  let re = '^\\s*';
  const numeric = (f?: string) => !!f && /[yYMLdDHkKhmsSu]/.test(f);
  toks.forEach((t, k) => {
    if (t.text !== undefined) {
      re += t.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return;
    }
    const f = t.field!;
    const next = toks[k + 1];
    const adjacent = next && next.text === undefined && numeric(next.field);
    groups.push(f);
    if ((f === 'M' || f === 'L') && t.n >= 3) re += `([A-Za-z]{3,9})`;
    else if (f === 'E') re += '([A-Za-z]{3,9})';
    else if (f === 'a') re += '([AaPp][Mm])';
    else if (f === 'z') re += '([A-Za-z]{1,5}(?:[+-]\\d{1,2}(?::?\\d{2})?)?)';
    else if (f === 'Z') re += '([+-]\\d{4})';
    else if (f === 'X') re += '(Z|[+-]\\d{2}(?::?\\d{2})?)';
    else if (numeric(f)) re += adjacent ? `(\\d{${t.n}})` : f === 'y' && t.n === 2 ? '(\\d{2})' : '(\\d+)';
    else re += '(\\S+)';
  });
  const m = text.match(new RegExp(re));
  if (!m) throw new ElError(`Non riesco a leggere la data "${text}" con il formato "${pattern}"`);
  let y = 1970,
    M = 1,
    d = 1,
    H = 0,
    mi = 0,
    s = 0,
    S = 0,
    pm: boolean | undefined,
    h12: number | undefined,
    offset: number | undefined;
  groups.forEach((f, k) => {
    const v = m[k + 1];
    const n = Number(v);
    switch (f) {
      case 'y':
      case 'Y':
        y = v.length === 2 && toks.find((t) => t.field === f)!.n === 2 ? 2000 + n - (2000 + n > new Date().getFullYear() + 20 ? 100 : 0) : n;
        break;
      case 'M':
      case 'L':
        if (/^\d+$/.test(v)) M = n;
        else {
          const i = MONTHS.findIndex((x) => x.toLowerCase().startsWith(v.toLowerCase().slice(0, 3)));
          if (i < 0) throw new ElError(`Mese sconosciuto: "${v}"`);
          M = i + 1;
        }
        break;
      case 'd':
        d = n;
        break;
      case 'H':
      case 'k':
        H = n % 24;
        break;
      case 'h':
      case 'K':
        h12 = n % 12;
        break;
      case 'a':
        pm = v.toLowerCase() === 'pm';
        break;
      case 'm':
        mi = n;
        break;
      case 's':
        s = n;
        break;
      case 'S':
        S = n;
        break;
      case 'Z':
        offset = (v[0] === '-' ? -1 : 1) * (Number(v.slice(1, 3)) * 60 + Number(v.slice(3, 5)));
        break;
      case 'X':
        offset = v === 'Z' ? 0 : (v[0] === '-' ? -1 : 1) * (Number(v.slice(1, 3)) * 60 + Number(v.replace(':', '').slice(3, 5) || 0));
        break;
      case 'z': {
        const g = v.match(/^(?:GMT|UTC)([+-])(\d{1,2}):?(\d{2})?$/);
        if (g) offset = (g[1] === '-' ? -1 : 1) * (Number(g[2]) * 60 + Number(g[3] ?? 0));
        else if (/^(UTC|GMT|Z)$/i.test(v)) offset = 0;
        break;
      }
    }
  });
  if (h12 !== undefined) H = h12 + (pm ? 12 : 0);
  else if (pm !== undefined && H < 12 && pm) H += 12;
  if (M < 1 || M > 12 || d < 1 || d > 31 || H > 23 || mi > 59 || s > 60)
    throw new ElError(`Data non valida: "${text}" con il formato "${pattern}"`);
  const t = offset !== undefined ? Date.UTC(y, M - 1, d, H, mi, s, S) - offset * 60000 : wallToUtc(y, M, d, H, mi, s, S, tz);
  return new Date(t);
}

// ---------------------------------------------------------------------------------------------- testo

/** URLEncoder di Java: spazio → "+", restano solo lettere, cifre e . - * _ */
function urlEncode(s: string): string {
  return Array.from(new TextEncoder().encode(s))
    .map((b) => {
      const c = String.fromCharCode(b);
      if (/[A-Za-z0-9.\-*_]/.test(c)) return c;
      if (c === ' ') return '+';
      return '%' + b.toString(16).toUpperCase().padStart(2, '0');
    })
    .join('');
}

function utf8ToBase64(s: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToUtf8(s: string): string {
  try {
    const bin = atob(s.trim());
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    throw new ElError('base64Decode: il testo non è base64 valido');
  }
}

/** StringEscapeUtils.escapeJson di Apache Commons (usato da NiFi): anche "/" diventa "\/". */
export function escapeJson(s: string): string {
  return s.replace(/["\\/\b\f\n\r\t]|[\u0000-\u001f\u007f-\u009f]/g, (c) => {
    switch (c) {
      case '"':
        return '\\"';
      case '\\':
        return '\\\\';
      case '/':
        return '\\/';
      case '\b':
        return '\\b';
      case '\f':
        return '\\f';
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\t':
        return '\\t';
    }
    return '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
  });
}

function unescapeJson(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c: string) => {
    if (c.length === 5) return String.fromCharCode(parseInt(c.slice(1), 16));
    return ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[c] ?? c;
  });
}

const XML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const unescapeEntities = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (m, e: string) =>
    e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : e[1] === 'x' ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(Number(e.slice(1))),
  );

function escapeCsv(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function unescapeCsv(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') && /[",\r\n]/.test(s.slice(1, -1).replace(/""/g, '"')) ? s.slice(1, -1).replace(/""/g, '"') : s;
}

/** Regex Java → JavaScript (le differenze più comuni: gruppi con nome, \A \Z). */
function regex(src: string, flags = ''): RegExp {
  try {
    return new RegExp(src.replace(/\(\?<([A-Za-z][A-Za-z0-9]*)>/g, '(?<$1>').replace(/\\A/g, '^').replace(/\\[Zz]/g, '$'), flags);
  } catch (e) {
    throw new ElError(`Regex non valida "${src}": ${(e as Error).message}`);
  }
}

/** Sostituzione Java ($1, ${nome}, \$) → JavaScript. */
function javaReplacement(r: string): string {
  return r.replace(/\\\$/g, '$$$$').replace(/\$\{([A-Za-z][A-Za-z0-9]*)\}/g, '$<$1>');
}

function delimitedField(s: string, index: number, delim = ',', quote = '"', escape = '\\', strip = false): string {
  if (index < 1) throw new ElError('getDelimitedField: l\'indice parte da 1');
  const fields: string[] = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === escape && i + 1 < s.length) {
      cur += strip ? s[++i] : c + s[++i];
    } else if (c === quote) {
      inQuote = !inQuote;
      if (!strip) cur += c;
    } else if (!inQuote && s.startsWith(delim, i)) {
      fields.push(cur);
      cur = '';
      i += delim.length - 1;
    } else cur += c;
  }
  fields.push(cur);
  return fields[index - 1] ?? '';
}

// ---------------------------------------------------------------------------------------------- valutazione

interface Ctx {
  attrs: Record<string, string>;
  params?: Record<string, string>;
  now: () => Date;
  tz?: string;
  random: () => number;
  uuid: () => string;
  counter: number;
  unsupported: Set<string>;
  volatile: boolean;
}

/** Funzioni dell'Expression Language che esistono ma qui non si calcolano. */
const UNSUPPORTED = new Set([
  'hash',
  'evaluateELString',
  'getUri',
  'UUID3',
  'UUID5',
  'jsonPathDelete',
  'jsonPathSet',
  'jsonPathAdd',
  'jsonPathPut',
  'toInstant',
  'formatInstant',
  'toMicros',
  'toNanos',
  'thread',
  'ip',
  'hostname',
  'getStateValue',
  'uuid3',
  'uuid5',
]);

/** Funzioni che non hanno bisogno di un soggetto. */
const SUBJECTLESS = new Set([
  'now',
  'UUID',
  'random',
  'nextInt',
  'literal',
  'math',
  'allAttributes',
  'anyAttribute',
  'allMatchingAttributes',
  'anyMatchingAttribute',
  'allDelineatedValues',
  'anyDelineatedValue',
]);

type Multi = { multi: ElValue[]; mode: 'all' | 'any' };

function evalArg(a: Arg, ctx: Ctx): ElValue {
  if (a.k === 'str') return S(a.v);
  if (a.k === 'num') return a.dec ? D(a.v) : W(a.v);
  if (a.k === 'bool') return B(a.v);
  const v = evalExpr(a.e, ctx);
  if ('multi' in v) throw new ElError('Le funzioni su più attributi vanno chiuse (count, join o una condizione)');
  return v;
}

function need(call: Call, min: number, max = min) {
  if (call.args.length < min || call.args.length > max) {
    const exp = min === max ? `${min}` : `da ${min} a ${max}`;
    throw new ElError(`${call.name}: servono ${exp} argomenti, ne ha ${call.args.length}`);
  }
}

function subjectless(call: Call, ctx: Ctx): ElValue | Multi {
  const args = () => call.args.map((a) => evalArg(a, ctx));
  const strArgs = () => args().map((v) => asString(v, ctx) ?? '');
  switch (call.name) {
    case 'now':
      need(call, 0);
      ctx.volatile = true;
      return { t: 'date', v: ctx.now() };
    case 'UUID':
      need(call, 0);
      ctx.volatile = true;
      return S(ctx.uuid());
    case 'random':
      need(call, 0);
      ctx.volatile = true;
      return W(Math.floor(ctx.random() * Number.MAX_SAFE_INTEGER));
    case 'nextInt':
      need(call, 0);
      ctx.volatile = true;
      return W(ctx.counter++);
    case 'literal':
      need(call, 1);
      return args()[0];
    case 'math': {
      need(call, 1, 2);
      const [name, arg] = args();
      return math(asString(name, ctx) ?? '', undefined, arg, ctx);
    }
    case 'allAttributes':
    case 'anyAttribute':
      if (!call.args.length) throw new ElError(`${call.name}: indica almeno un attributo`);
      return { multi: strArgs().map((n) => S(ctx.attrs[n])), mode: call.name.startsWith('all') ? 'all' : 'any' };
    case 'allMatchingAttributes':
    case 'anyMatchingAttribute': {
      if (!call.args.length) throw new ElError(`${call.name}: indica almeno una regex`);
      const res = strArgs().map((r) => regex(`^(?:${r})$`));
      const names = Object.keys(ctx.attrs).filter((n) => res.some((r) => r.test(n)));
      return { multi: names.map((n) => S(ctx.attrs[n])), mode: call.name.startsWith('all') ? 'all' : 'any' };
    }
    case 'allDelineatedValues':
    case 'anyDelineatedValue': {
      need(call, 2);
      const [value, delim] = strArgs();
      return { multi: value.split(delim).map((v) => S(v)), mode: call.name.startsWith('all') ? 'all' : 'any' };
    }
  }
  if (UNSUPPORTED.has(call.name)) {
    ctx.unsupported.add(call.name);
    return S('');
  }
  throw new ElError(`Funzione sconosciuta: ${call.name}() (o non usabile senza un soggetto)`);
}

function math(name: string, subject: ElValue | undefined, arg: ElValue | undefined, ctx: Ctx): ElValue {
  const x = subject ? asNumber(subject, 'math') : undefined;
  const y = arg ? asNumber(arg, 'math') : undefined;
  const xv = x && x.t !== 'null' ? (x as { v: number }).v : undefined;
  const yv = y && y.t !== 'null' ? (y as { v: number }).v : undefined;
  const whole = (v?: ElValue) => v?.t === 'whole';
  switch (name) {
    case 'random':
      ctx.volatile = true;
      return D(ctx.random());
    case 'abs':
      return whole(x) ? W(Math.abs(xv!)) : D(Math.abs(xv!));
    case 'max':
    case 'min':
      return whole(x) && whole(y) ? W(Math[name](xv!, yv!)) : D(Math[name](xv!, yv!));
    case 'round':
      return W(Math.floor(xv! + 0.5));
    case 'ceil':
    case 'floor':
    case 'sqrt':
    case 'cbrt':
    case 'exp':
    case 'log':
    case 'log10':
    case 'sin':
    case 'cos':
    case 'tan':
    case 'asin':
    case 'acos':
    case 'atan':
      if (xv === undefined) throw new ElError(`math('${name}') ha bisogno di un numero come soggetto`);
      return D(Math[name](xv));
    case 'signum':
      return D(Math.sign(xv!));
    case 'pow':
      return D(Math.pow(xv!, yv!));
    case 'toDegrees':
      return D((xv! * 180) / Math.PI);
    case 'toRadians':
      return D((xv! * Math.PI) / 180);
  }
  ctx.unsupported.add(`math('${name}')`);
  return NULL;
}

function arith(name: string, a: ElValue, b: ElValue): ElValue {
  const x = asNumber(a, name);
  const y = asNumber(b, name);
  if (x.t === 'null' || y.t === 'null') return NULL;
  const xv = (x as { v: number }).v;
  const yv = (y as { v: number }).v;
  const whole = x.t === 'whole' && y.t === 'whole';
  switch (name) {
    case 'plus':
      return whole ? W(xv + yv) : D(xv + yv);
    case 'minus':
      return whole ? W(xv - yv) : D(xv - yv);
    case 'multiply':
      return whole ? W(xv * yv) : D(xv * yv);
    case 'divide':
      if (whole && yv === 0) throw new ElError('divide: divisione per zero');
      return whole ? W(Math.trunc(xv / yv)) : D(xv / yv);
    default:
      if (whole && yv === 0) throw new ElError('mod: divisione per zero');
      return whole ? W(xv % yv) : D(xv % yv);
  }
}

function compare(a: ElValue, b: ElValue, name: string): number | undefined {
  const x = asNumber(a, name);
  const y = asNumber(b, name);
  if (x.t === 'null' || y.t === 'null') return undefined;
  return (x as { v: number }).v - (y as { v: number }).v;
}

function dateOf(v: ElValue, ctx: Ctx, fn: string): Date | undefined {
  if (v.t === 'date') return v.v;
  if (v.t === 'null') return undefined;
  if (v.t === 'whole' || v.t === 'dec') return new Date(v.v);
  const s = asString(v, ctx)!;
  if (/^-?\d+$/.test(s.trim())) return new Date(Number(s.trim()));
  throw new ElError(`${fn}: "${s}" non è una data (usa prima toDate('formato'))`);
}

/** Una funzione della catena applicata a un soggetto. */
function apply(subject: ElValue, call: Call, ctx: Ctx): ElValue {
  const a = (i: number) => evalArg(call.args[i], ctx);
  const as = (i: number) => asString(a(i), ctx) ?? '';
  const str = () => asString(subject, ctx);
  const s = str();
  const onStr = (fn: (x: string) => string | null): ElValue => (s === null ? NULL : S(fn(s)));
  switch (call.name) {
    // --- testo
    case 'toUpper':
      need(call, 0);
      return onStr((x) => x.toUpperCase());
    case 'toLower':
      need(call, 0);
      return onStr((x) => x.toLowerCase());
    case 'trim':
      need(call, 0);
      return onStr((x) => x.trim());
    case 'length':
      need(call, 0);
      return W(s === null ? 0 : s.length);
    case 'toString':
      need(call, 0);
      return S(s);
    case 'substring': {
      need(call, 1, 2);
      if (s === null) return NULL;
      const start = Number(asString(asNumber(a(0), 'substring'), ctx));
      const end = call.args.length > 1 ? Number(asString(asNumber(a(1), 'substring'), ctx)) : s.length;
      if (start < 0 || end > s.length || start > end) throw new ElError(`substring(${start}${call.args.length > 1 ? ', ' + end : ''}): indici fuori dal testo (lungo ${s.length})`);
      return S(s.slice(start, end));
    }
    case 'substringBefore':
    case 'substringBeforeLast':
    case 'substringAfter':
    case 'substringAfterLast': {
      need(call, 1);
      if (s === null) return NULL;
      const needle = as(0);
      const last = call.name.endsWith('Last');
      const i = last ? s.lastIndexOf(needle) : s.indexOf(needle);
      if (i < 0) return S(s);
      return S(call.name.startsWith('substringBefore') ? s.slice(0, i) : s.slice(i + needle.length));
    }
    case 'getDelimitedField': {
      need(call, 1, 5);
      if (s === null) return NULL;
      const idx = Number(asString(asNumber(a(0), call.name), ctx));
      return S(delimitedField(s, idx, call.args.length > 1 ? as(1) : ',', call.args.length > 2 ? as(2) : '"', call.args.length > 3 ? as(3) : '\\', call.args.length > 4 ? asBool(a(4)) : false));
    }
    case 'append':
      need(call, 1);
      return S((s ?? '') + as(0));
    case 'prepend':
      need(call, 1);
      return S(as(0) + (s ?? ''));
    case 'replace':
      need(call, 2);
      return onStr((x) => x.split(as(0)).join(as(1)));
    case 'replaceFirst':
      need(call, 2);
      return onStr((x) => x.replace(regex(as(0)), javaReplacement(as(1))));
    case 'replaceAll':
      need(call, 2);
      return onStr((x) => x.replace(regex(as(0), 'g'), javaReplacement(as(1))));
    case 'replaceNull':
      need(call, 1);
      return subject.t === 'null' ? a(0) : subject;
    case 'replaceEmpty':
      need(call, 1);
      return s === null || s.trim() === '' ? a(0) : subject;
    case 'padLeft':
    case 'padRight': {
      need(call, 1, 2);
      if (s === null) return NULL;
      const len = Number(asString(asNumber(a(0), call.name), ctx));
      const ch = call.args.length > 1 ? as(1) : '_';
      if (!ch) return S(s);
      let fill = '';
      while (fill.length + s.length < len) fill += ch;
      fill = fill.slice(0, Math.max(0, len - s.length));
      return S(call.name === 'padLeft' ? fill + s : s + fill);
    }
    case 'repeat': {
      need(call, 1, 2);
      if (s === null) return NULL;
      const min = Number(asString(asNumber(a(0), 'repeat'), ctx));
      let times = min;
      if (call.args.length > 1) {
        const max = Number(asString(asNumber(a(1), 'repeat'), ctx));
        ctx.volatile = true;
        times = min + Math.floor(ctx.random() * (max - min + 1));
      }
      if (times < 0) throw new ElError('repeat: il numero di ripetizioni non può essere negativo');
      return S(s.repeat(times));
    }
    case 'urlEncode':
      need(call, 0);
      return onStr(urlEncode);
    case 'urlDecode':
      need(call, 0);
      return onStr((x) => {
        try {
          return decodeURIComponent(x.replace(/\+/g, ' '));
        } catch {
          throw new ElError('urlDecode: sequenza % non valida');
        }
      });
    case 'base64Encode':
      need(call, 0);
      return onStr(utf8ToBase64);
    case 'base64Decode':
      need(call, 0);
      return onStr(base64ToUtf8);
    case 'escapeJson':
      need(call, 0);
      return onStr(escapeJson);
    case 'unescapeJson':
      need(call, 0);
      return onStr(unescapeJson);
    case 'escapeXml':
      need(call, 0);
      return onStr((x) => x.replace(/[&<>"']/g, (c) => XML_ESC[c]));
    case 'escapeHtml3':
    case 'escapeHtml4':
      need(call, 0);
      return onStr((x) => x.replace(/[&<>"]/g, (c) => HTML_ESC[c]));
    case 'unescapeXml':
    case 'unescapeHtml3':
    case 'unescapeHtml4':
      need(call, 0);
      return onStr(unescapeEntities);
    case 'escapeCsv':
      need(call, 0);
      return onStr(escapeCsv);
    case 'unescapeCsv':
      need(call, 0);
      return onStr(unescapeCsv);
    case 'jsonPath': {
      need(call, 1);
      if (s === null) return NULL;
      let json: unknown;
      try {
        json = JSON.parse(s);
      } catch {
        throw new ElError('jsonPath: il soggetto non è un JSON valido');
      }
      const res = evalJsonPath(json, as(0));
      if (!res) {
        ctx.unsupported.add(`jsonPath('${as(0)}')`);
        return S('');
      }
      if (!res.length) return S('');
      const one = res.length === 1 ? res[0] : res;
      return S(one === null ? '' : typeof one === 'object' ? JSON.stringify(one) : String(one));
    }
    case 'isJson': {
      need(call, 0);
      if (s === null) return B(false);
      const t = s.trim();
      if (!/^[{["]/.test(t)) return B(false);
      try {
        JSON.parse(t);
        return B(true);
      } catch {
        return B(false);
      }
    }
    // --- ricerca
    case 'startsWith':
      need(call, 1);
      return B(s !== null && s.startsWith(as(0)));
    case 'endsWith':
      need(call, 1);
      return B(s !== null && s.endsWith(as(0)));
    case 'contains':
      need(call, 1);
      return B(s !== null && s.includes(as(0)));
    case 'in':
      if (!call.args.length) throw new ElError('in: indica almeno un valore');
      return B(s !== null && call.args.some((_, i) => as(i) === s));
    case 'find':
      need(call, 1);
      return B(s !== null && regex(as(0)).test(s));
    case 'matches':
      need(call, 1);
      return B(s !== null && regex(`^(?:${as(0)})$`).test(s));
    case 'indexOf':
      need(call, 1);
      return W(s === null ? -1 : s.indexOf(as(0)));
    case 'lastIndexOf':
      need(call, 1);
      return W(s === null ? -1 : s.lastIndexOf(as(0)));
    // --- condizioni
    case 'isNull':
      need(call, 0);
      return B(subject.t === 'null');
    case 'notNull':
      need(call, 0);
      return B(subject.t !== 'null');
    case 'isEmpty':
      need(call, 0);
      return B(s === null || s.trim() === '');
    case 'equals': {
      need(call, 1);
      const other = a(0);
      if (subject.t === 'null' || other.t === 'null') return B(subject.t === other.t);
      return B(s === asString(other, ctx));
    }
    case 'equalsIgnoreCase':
      need(call, 1);
      return B(s !== null && s.toLowerCase() === as(0).toLowerCase());
    case 'gt':
    case 'ge':
    case 'lt':
    case 'le': {
      need(call, 1);
      const c = compare(subject, a(0), call.name);
      if (c === undefined) return B(false);
      return B(call.name === 'gt' ? c > 0 : call.name === 'ge' ? c >= 0 : call.name === 'lt' ? c < 0 : c <= 0);
    }
    case 'and':
      need(call, 1);
      return B(asBool(subject) && asBool(a(0)));
    case 'or':
      need(call, 1);
      return B(asBool(subject) || asBool(a(0)));
    case 'not':
      need(call, 0);
      return B(!asBool(subject));
    case 'ifElse':
      need(call, 2);
      return asBool(subject) ? a(0) : a(1);
    // --- numeri
    case 'plus':
    case 'minus':
    case 'multiply':
    case 'divide':
    case 'mod':
      need(call, 1);
      return arith(call.name, subject, a(0));
    case 'toNumber': {
      need(call, 0);
      if (subject.t === 'date') return W(subject.v.getTime());
      const n = asNumber(subject, 'toNumber');
      return n.t === 'dec' ? W(n.v) : n;
    }
    case 'toDecimal': {
      need(call, 0);
      const n = asNumber(subject, 'toDecimal');
      return n.t === 'null' ? n : D((n as { v: number }).v);
    }
    case 'toRadix': {
      need(call, 1, 2);
      const n = asNumber(subject, 'toRadix');
      if (n.t === 'null') return NULL;
      const radix = Number(asString(asNumber(a(0), 'toRadix'), ctx));
      let out = Math.trunc((n as { v: number }).v).toString(radix);
      if (call.args.length > 1) out = out.padStart(Number(asString(asNumber(a(1), 'toRadix'), ctx)), '0');
      return S(out);
    }
    case 'fromRadix': {
      need(call, 1);
      if (s === null) return NULL;
      const radix = Number(asString(asNumber(a(0), 'fromRadix'), ctx));
      const v = parseInt(s.trim(), radix);
      if (Number.isNaN(v)) throw new ElError(`fromRadix: "${s}" non è un numero in base ${radix}`);
      return W(v);
    }
    case 'math':
      need(call, 1, 2);
      return math(as(0), subject, call.args.length > 1 ? a(1) : undefined, ctx);
    // --- date
    case 'format': {
      need(call, 1, 2);
      const d = dateOf(subject, ctx, 'format');
      if (!d) return NULL;
      return S(formatDate(d, as(0), checkTz(call.args.length > 1 ? as(1) : ctx.tz)));
    }
    case 'toDate': {
      need(call, 0, 2);
      if (subject.t === 'null') return NULL;
      if (!call.args.length) {
        const d = dateOf(subject, ctx, 'toDate');
        return d ? { t: 'date', v: d } : NULL;
      }
      if (subject.t === 'date') return subject;
      return { t: 'date', v: parseDate(s ?? '', as(0), checkTz(call.args.length > 1 ? as(1) : ctx.tz)) };
    }
  }
  if (UNSUPPORTED.has(call.name) || SUBJECTLESS.has(call.name)) {
    ctx.unsupported.add(call.name);
    return S('');
  }
  throw new ElError(`Funzione sconosciuta: ${call.name}() (controlla il nome: maiuscole e minuscole contano)`);
}

function evalExpr(e: Expr, ctx: Ctx): ElValue | Multi {
  let cur: ElValue | Multi = e.subject.k === 'attr' ? S(ctx.attrs[e.subject.name]) : subjectless(e.subject.call, ctx);
  for (const call of e.chain) {
    if ('multi' in cur) {
      if (call.name === 'count') {
        need(call, 0);
        cur = W(cur.multi.filter((v) => asBool(v)).length);
      } else if (call.name === 'join') {
        need(call, 1);
        const sep = asString(evalArg(call.args[0], ctx), ctx) ?? '';
        cur = S(cur.multi.map((v) => asString(v, ctx) ?? '').join(sep));
      } else cur = { multi: cur.multi.map((v) => apply(v, call, ctx)), mode: cur.mode };
    } else {
      if (call.name === 'count' || call.name === 'join') throw new ElError(`${call.name}() si usa dopo allAttributes, allMatchingAttributes o allDelineatedValues`);
      cur = apply(cur, call, ctx);
    }
  }
  return cur;
}

/** Risultato finale di un'espressione su più attributi (all → tutti veri, any → almeno uno). */
function settle(v: ElValue | Multi): ElValue {
  if (!('multi' in v)) return v;
  return B(v.mode === 'all' ? v.multi.length > 0 && v.multi.every(asBool) : v.multi.some(asBool));
}

// ---------------------------------------------------------------------------------------------- uso

/** Valuta un testo con espressioni (anche più `${…}` e testo libero) sugli attributi di esempio. */
export function evaluateEl(source: string, context: ElContext): ElResult {
  const ctx: Ctx = {
    attrs: context.attributes,
    params: context.parameters,
    now: () => context.now ?? new Date(),
    tz: context.timeZone,
    random: context.random ?? Math.random,
    uuid: context.uuid ?? (() => crypto.randomUUID()),
    counter: 0,
    unsupported: new Set(),
    volatile: false,
  };
  try {
    const parts = parseTemplate(source);
    const values: ElValue[] = [];
    for (const p of parts) {
      if (p.k === 'text') values.push(S(p.v));
      else if (p.k === 'param') {
        const v = ctx.params?.[p.name];
        if (v === undefined) ctx.unsupported.add(`#{${p.name}}`);
        values.push(S(v ?? ''));
      } else values.push(settle(evalExpr(p.e, ctx)));
    }
    const single = values.length === 1 ? values[0] : undefined;
    const value = single ? (asString(single, ctx) ?? '') : values.map((v) => asString(v, ctx) ?? '').join('');
    return {
      ok: true,
      value,
      type: single ? typeOf(single) : 'string',
      unsupported: [...ctx.unsupported],
      volatile: ctx.volatile,
    };
  } catch (e) {
    if (!(e instanceof ElError)) throw e;
    return { ok: false, value: '', type: 'null', error: e.message, unsupported: [...ctx.unsupported], volatile: ctx.volatile };
  }
}

/** Attributi di esempio da testo: un JSON `{"nome": "valore"}` oppure righe `nome=valore` (o `nome: valore`). */
export function parseAttributes(text: string): { attributes: Record<string, string>; errors: string[] } {
  const t = text.trim();
  const attributes: Record<string, string> = {};
  const errors: string[] = [];
  if (!t) return { attributes, errors };
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t);
      for (const [k, v] of Object.entries(o)) attributes[k] = v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return { attributes, errors };
    } catch (e) {
      return { attributes, errors: [`JSON non valido: ${(e as Error).message}`] };
    }
  }
  t.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith('#')) return;
    const m = line.match(/^\s*([^=:]+?)\s*[=:]\s?(.*)$/);
    if (!m) errors.push(`Riga ${i + 1}: scrivi nome=valore`);
    else attributes[m[1]] = m[2];
  });
  return { attributes, errors };
}

// ---------------------------------------------------------------------------------------------- verifica con NiFi

/**
 * Spec Jolt che fa valutare l'espressione a NiFi: l'interfaccia "Advanced" di JoltTransformJSON valuta l'Expression
 * Language della spec con gli attributi passati, poi l'operazione `default` mette il risultato in `{"r": …}`.
 * Il testo fuori dalle espressioni viene messo nel JSON con l'escape; il risultato di ogni `${…}` passa da
 * `escapeJson()` così virgolette e a capo non rompono la spec. `undefined` se l'espressione non si legge.
 */
export function nifiCheckSpec(source: string): string | undefined {
  let parts: Part[];
  try {
    parts = parseTemplate(source);
  } catch {
    return undefined;
  }
  const body = parts
    .map((p) => {
      if (p.k === 'text') return JSON.stringify(p.src).slice(1, -1);
      if (p.k === 'param') return p.src;
      const inner = source.slice(p.e.start, p.e.end);
      const multi = p.e.subject.k === 'fn' && SUBJECTLESS.has(p.e.subject.call.name) && /^(all|any)/.test(p.e.subject.call.name);
      const aggregated = p.e.chain.some((c) => c.name === 'count' || c.name === 'join');
      return multi && !aggregated ? `${inner}}` : `${inner}:escapeJson()}`;
    })
    .join('');
  return `[{"operation":"default","spec":{"r":"${body}"}}]`;
}

/** Il risultato della verifica con NiFi (output di Jolt `{"r": …}`). */
export function readNifiCheck(output: unknown): string | undefined {
  if (output && typeof output === 'object' && 'r' in output) {
    const r = (output as { r: unknown }).r;
    return r === null ? '' : typeof r === 'string' ? r : JSON.stringify(r);
  }
  return undefined;
}
