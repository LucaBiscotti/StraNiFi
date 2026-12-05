// Motore Jolt in TypeScript, per provare una spec dentro StraNiFi senza uscire dal browser.
// Copre le operazioni che si usano in NiFi (shift, default, remove, cardinality, sort, modify-*), con le regole
// principali di Jolt: chiavi letterali e con jolly ("*", "a*b", "a|b"), "&n" e "&(n,m)", "$", "#", "@", indici "[]",
// "[&n]" e "[#n]", funzioni di modify più comuni. Quello che non è coperto dà un errore chiaro (si prova nel playground).

export class JoltError extends Error {}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** Nomi delle operazioni: valori della property "Jolt Transform" di NiFi e nomi dentro una chain. */
const DSL: Record<string, string> = {
  'jolt-transform-shift': 'shift',
  'jolt-transform-default': 'default',
  'jolt-transform-remove': 'remove',
  'jolt-transform-card': 'cardinality',
  'jolt-transform-sort': 'sort',
  'jolt-transform-modify-default': 'modify-default-beta',
  'jolt-transform-modify-overwrite': 'modify-overwrite-beta',
  'jolt-transform-modify-define': 'modify-define-beta',
};

/** Esegue una trasformazione come JoltTransformJSON: `dsl` è il valore NiFi ("jolt-transform-chain", ...). */
export function joltTransform(dsl: string, spec: unknown, input: unknown): unknown {
  if (dsl === 'jolt-transform-chain') {
    if (!Array.isArray(spec)) throw new JoltError('Con "Chain" la spec deve essere un array di operazioni.');
    let cur = clone(input);
    for (const [i, step] of spec.entries()) {
      if (!isObj(step) || typeof step.operation !== 'string') throw new JoltError(`Operazione ${i + 1}: manca "operation".`);
      cur = applyOp(step.operation, step.spec, cur, i + 1);
    }
    return cur;
  }
  if (dsl === 'jolt-transform-custom') throw new JoltError('Le trasformazioni "Custom" (classi Java) non si possono provare in StraNiFi.');
  const op = DSL[dsl];
  if (!op) throw new JoltError(`Tipo di trasformazione sconosciuto: ${dsl}`);
  return applyOp(op, spec, clone(input), 0);
}

function applyOp(op: string, spec: unknown, input: unknown, n: number): unknown {
  const where = n ? `Operazione ${n} (${op}): ` : '';
  const name = op.replace(/^com\.bazaarvoice\.jolt\./, '').toLowerCase();
  try {
    switch (name) {
      case 'shift':
      case 'shiftr':
        return shift(spec, input);
      case 'default':
      case 'defaultr':
        return defaults(spec, input);
      case 'remove':
      case 'removr':
        return remove(spec, input);
      case 'cardinality':
      case 'cardinalitytransform':
        return cardinality(spec, input);
      case 'sort':
      case 'sortr':
        return sortKeys(input);
      case 'modify-overwrite-beta':
        return modify(spec, input, 'overwrite');
      case 'modify-default-beta':
        return modify(spec, input, 'default');
      case 'modify-define-beta':
        return modify(spec, input, 'define');
      default:
        throw new JoltError(`operazione "${op}" non supportata in StraNiFi (provala nel playground).`);
    }
  } catch (e) {
    if (e instanceof JoltError && where && !e.message.startsWith('Operazione')) throw new JoltError(where + e.message);
    throw e;
  }
}

// ---------------------------------------------------------------- chiavi a sinistra (LHS)

interface KeyMatcher {
  key: string;
  /** 0 = letterale, 1 = con jolly e testo, 2 = solo "*". */
  rank: number;
  match: (k: string) => string[] | undefined;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "a|b*|*": ritorna le catture ([chiave intera, ...parti dei jolly]) della prima alternativa che corrisponde. */
function matcher(key: string): KeyMatcher {
  const alts = key.split('|').map((a) => a.trim());
  const res = alts.map((a) => (a.includes('*') ? new RegExp('^' + a.split('*').map(escapeRe).join('(.*?)') + '$') : undefined));
  const rank = alts.every((a) => !a.includes('*')) ? 0 : alts.some((a) => a === '*') ? 2 : 1;
  return {
    key,
    rank,
    match: (k) => {
      for (const [i, a] of alts.entries()) {
        if (!res[i]) {
          if (a === k) return [k];
          continue;
        }
        const m = res[i]!.exec(k);
        if (m) return [k, ...m.slice(1)];
      }
      return undefined;
    },
  };
}

const special = (k: string) => k.startsWith('@') || k.startsWith('$') || k.startsWith('#');

// ---------------------------------------------------------------- shift

interface Level {
  /** Chiave trovata a questo livello e catture dei jolly (indice 0 = chiave intera). */
  captures: string[];
  value: unknown;
  /** Quante chiavi ha già fatto corrispondere lo stesso pezzo di spec (per "[#n]"). */
  index: number;
}

function entriesOf(v: unknown): [string, unknown][] {
  if (Array.isArray(v)) return v.map((x, i) => [String(i), x]);
  if (isObj(v)) return Object.entries(v);
  return [];
}

function shift(spec: unknown, input: unknown): unknown {
  if (!isObj(spec)) throw new JoltError('la spec di shift deve essere un oggetto.');
  const out: { root?: Json } = {};
  shiftLevel(spec, input, [{ captures: ['root'], value: input, index: 0 }], out);
  return out.root === undefined ? null : out.root;
}

/** Riferimento "&", "&n", "&(n,m)". */
function amp(ref: string, stack: Level[]): string {
  const m = ref.match(/^&(?:(\d+)|\((\d+)(?:,(\d+))?\))?$/);
  if (!m) throw new JoltError(`riferimento non valido: ${ref}`);
  const up = Number(m[1] ?? m[2] ?? 0);
  const group = Number(m[3] ?? 0);
  const lvl = stack[stack.length - 1 - up];
  if (!lvl) throw new JoltError(`${ref}: non ci sono ${up} livelli sopra.`);
  return lvl.captures[group] ?? '';
}

/** "@", "@n", "@(n,a.b)", "@a.b": valore preso dall'input. */
function at(ref: string, stack: Level[]): unknown {
  let up = 0;
  let path = '';
  const m = ref.match(/^@\((\d+)(?:,(.*))?\)$/);
  if (m) {
    up = Number(m[1]);
    path = (m[2] ?? '').trim();
  } else if (/^@\d+$/.test(ref)) up = Number(ref.slice(1));
  else path = ref.slice(1);
  const lvl = stack[stack.length - 1 - up];
  if (!lvl) throw new JoltError(`${ref}: non ci sono ${up} livelli sopra.`);
  let v: unknown = lvl.value;
  if (path) for (const p of splitPath(path)) v = isObj(v) || Array.isArray(v) ? (v as any)[evalSegmentText(p, stack)] : undefined;
  return v;
}

/** Divide un percorso sui punti, senza spezzare "@(1,a.b)". */
function splitPath(p: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of p) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === '.' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Un pezzo di percorso a destra: testo con "&..." dentro (es. "id-&1"), oppure "@(...)". */
function evalSegmentText(seg: string, stack: Level[]): string {
  if (seg.startsWith('@')) {
    const v = at(seg, stack);
    return v === undefined || v === null ? '' : String(v);
  }
  return seg.replace(/&(?:\d+|\(\d+(?:,\d+)?\))?/g, (r) => amp(r, stack));
}

type Step = { key: string } | { index: number | 'append' };

function parsePath(path: string, stack: Level[]): Step[] {
  const steps: Step[] = [];
  for (const raw of splitPath(path)) {
    if (raw === '') continue;
    const m = raw.match(/^(.*?)((?:\[[^\]]*\])*)$/)!;
    if (m[1]) steps.push({ key: evalSegmentText(m[1], stack) });
    for (const b of m[2].match(/\[[^\]]*\]/g) ?? []) {
      const inner = b.slice(1, -1);
      if (inner === '') steps.push({ index: 'append' });
      else if (/^#\d+$/.test(inner)) {
        // "#n": quante corrispondenze ha avuto il livello n sopra, cioè l'indice del livello appena sotto di lui.
        const n = Number(inner.slice(1));
        const lvl = stack[stack.length - Math.max(1, n)];
        steps.push({ index: lvl?.index ?? 0 });
      } else {
        const n = Number(evalSegmentText(inner, stack));
        if (!Number.isInteger(n) || n < 0) throw new JoltError(`indice non valido in "${raw}"`);
        steps.push({ index: n });
      }
    }
  }
  return steps;
}

/** Scrive un valore nell'output; se c'è già qualcosa nello stesso punto, diventa una lista (come Jolt). */
function write(out: { root?: Json }, steps: Step[], value: unknown) {
  if (value === undefined) return;
  const v = clone(value) as Json;
  if (!steps.length) {
    out.root = out.root === undefined ? v : merge(out.root, v);
    return;
  }
  let parent: any = out;
  let key: string | number = 'root';
  for (const [i, st] of steps.entries()) {
    const last = i === steps.length - 1;
    const wantArray = 'index' in st;
    let cur: any = parent[key];
    if (cur === undefined || cur === null) {
      cur = wantArray ? [] : {};
      parent[key] = cur;
    } else if (wantArray && !Array.isArray(cur)) {
      cur = [cur];
      parent[key] = cur;
    } else if (!wantArray && !isObj(cur)) {
      throw new JoltError(`non posso scrivere "${(st as { key: string }).key}" dentro un valore che non è un oggetto.`);
    }
    const k: string | number = 'key' in st ? st.key : st.index === 'append' ? cur.length : st.index;
    if (last) {
      if ('index' in st && st.index === 'append') cur.push(v);
      else cur[k] = cur[k] === undefined || cur[k] === null ? v : merge(cur[k], v);
      return;
    }
    if ('index' in st && st.index === 'append') {
      cur.push(undefined);
    }
    parent = cur;
    key = k;
  }
}

/** Due valori nello stesso punto: Jolt li mette in una lista. */
function merge(a: Json, b: Json): Json {
  return Array.isArray(a) ? [...a, ...(Array.isArray(b) ? [b] : [b])] : [a, b];
}

function writeAll(out: { root?: Json }, target: unknown, value: unknown, stack: Level[]) {
  if (target === null || target === undefined) return;
  if (Array.isArray(target)) {
    for (const t of target) writeAll(out, t, value, stack);
    return;
  }
  if (typeof target !== 'string') throw new JoltError(`destinazione non valida: ${JSON.stringify(target)}`);
  write(out, parsePath(target, stack), value);
}

function shiftLevel(spec: Obj, input: unknown, stack: Level[], out: { root?: Json }) {
  const here = stack[stack.length - 1];
  // Chiavi speciali: valgono una volta per livello.
  for (const [k, target] of Object.entries(spec)) {
    if (!special(k)) continue;
    const level: Level = { captures: here.captures, value: input, index: here.index };
    if (k.startsWith('@')) {
      const v = k === '@' ? input : at(k, stack);
      if (isObj(target)) shiftLevel(target, v, [...stack, { ...level, value: v }], out);
      else writeAll(out, target, v, [...stack, { ...level, value: v }]);
    } else if (k.startsWith('$')) {
      const m = k.match(/^\$(?:(\d+)|\((\d+)(?:,(\d+))?\))?$/);
      if (!m) throw new JoltError(`chiave non valida: ${k}`);
      const up = Number(m[1] ?? m[2] ?? 0);
      const lvl = stack[stack.length - 1 - up];
      const v = lvl?.captures[Number(m[3] ?? 0)];
      writeAll(out, target, v === 'root' && stack.length - 1 - up === 0 ? undefined : v, [...stack, level]);
    } else {
      writeAll(out, target, k.slice(1), [...stack, level]);
    }
  }
  const matchers = Object.keys(spec)
    .filter((k) => !special(k))
    .map(matcher)
    .sort((a, b) => a.rank - b.rank);
  if (!matchers.length) return;
  // Un valore semplice: le chiavi della spec si confrontano con il valore stesso.
  const entries: [string, unknown][] =
    isObj(input) || Array.isArray(input) ? entriesOf(input) : input === null || input === undefined ? [] : [[String(input), undefined]];
  const counters = new Map<string, number>();
  for (const [k, v] of entries) {
    for (const m of matchers) {
      const caps = m.match(k);
      if (!caps) continue;
      const index = counters.get(m.key) ?? 0;
      counters.set(m.key, index + 1);
      const level: Level = { captures: caps, value: v, index: Array.isArray(input) ? Number(k) : index };
      const sub = spec[m.key];
      if (isObj(sub)) shiftLevel(sub, v, [...stack, level], out);
      else writeAll(out, sub, v === undefined ? k : v, [...stack, level]);
      break; // una chiave dell'input corrisponde a una sola chiave della spec (la più specifica)
    }
  }
}

// ---------------------------------------------------------------- default

function defaults(spec: unknown, input: unknown): unknown {
  if (!isObj(spec)) throw new JoltError('la spec di default deve essere un oggetto.');
  const root = input === null || input === undefined ? {} : input;
  defaultLevel(spec, root);
  return root;
}

function defaultLevel(spec: Obj, target: unknown) {
  if (!isObj(target) && !Array.isArray(target)) return;
  const keys = Object.keys(spec).sort((a, b) => matcher(a).rank - matcher(b).rank);
  for (const raw of keys) {
    const arrayKey = raw.endsWith('[]');
    const key = arrayKey ? raw.slice(0, -2) : raw;
    const sv = spec[raw];
    const m = matcher(key);
    if (m.rank > 0) {
      for (const [k, v] of entriesOf(target)) if (m.match(k) && isObj(sv)) defaultLevel(sv, v);
      continue;
    }
    for (const k of key.split('|')) {
      const t = target as any;
      // Come Jolt: "chiave" vale per un oggetto, "chiave[]" per una lista; se il tipo non corrisponde non si fa niente.
      if (isObj(sv) && !arrayKey) {
        if (Array.isArray(t[k])) continue;
        if (t[k] === undefined || t[k] === null) t[k] = {};
        defaultLevel(sv, t[k]);
      } else if (arrayKey && isObj(sv)) {
        if (isObj(t[k])) continue;
        if (t[k] === undefined || t[k] === null) t[k] = [];
        defaultLevel(sv, t[k]);
      } else if (t[k] === undefined || t[k] === null) t[k] = clone(sv);
    }
  }
}

// ---------------------------------------------------------------- remove

function remove(spec: unknown, input: unknown): unknown {
  if (!isObj(spec)) throw new JoltError('la spec di remove deve essere un oggetto.');
  removeLevel(spec, input);
  return input;
}

function removeLevel(spec: Obj, target: unknown) {
  if (!isObj(target) && !Array.isArray(target)) return;
  for (const [key, sv] of Object.entries(spec)) {
    const m = matcher(key);
    const hits = entriesOf(target).filter(([k]) => m.match(k));
    if (isObj(sv)) {
      for (const [, v] of hits) removeLevel(sv, v);
      continue;
    }
    if (Array.isArray(target)) {
      const drop = new Set(hits.map(([k]) => Number(k)));
      const keep = target.filter((_, i) => !drop.has(i));
      target.splice(0, target.length, ...keep);
    } else for (const [k] of hits) delete (target as Obj)[k];
  }
}

// ---------------------------------------------------------------- cardinality

function cardinality(spec: unknown, input: unknown): unknown {
  if (!isObj(spec)) throw new JoltError('la spec di cardinality deve essere un oggetto.');
  return cardLevel(spec, input);
}

function applyCard(mode: unknown, v: unknown): unknown {
  if (mode === 'ONE') return Array.isArray(v) ? (v.length ? v[0] : null) : v;
  if (mode === 'MANY') return Array.isArray(v) ? v : v === undefined ? v : [v];
  throw new JoltError(`cardinality: valore "${String(mode)}" non valido (ONE o MANY).`);
}

function cardLevel(spec: Obj, value: unknown): unknown {
  if ('@' in spec) value = applyCard(spec['@'], value);
  if (Array.isArray(value) && Object.keys(spec).some((k) => k !== '@' && !/^\d+$/.test(k) && k !== '*')) {
    return value.map((x) => cardLevel(spec, x));
  }
  if (!isObj(value) && !Array.isArray(value)) return value;
  for (const [key, sv] of Object.entries(spec)) {
    if (key === '@') continue;
    const m = matcher(key);
    for (const [k, v] of entriesOf(value)) {
      if (!m.match(k)) continue;
      const next = isObj(sv) ? cardLevel(sv, v) : applyCard(sv, v);
      (value as any)[Array.isArray(value) ? Number(k) : k] = next;
    }
  }
  return value;
}

// ---------------------------------------------------------------- sort

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (!isObj(v)) return v;
  const keys = Object.keys(v).sort((a, b) => {
    const ta = a.startsWith('~') ? 0 : 1;
    const tb = b.startsWith('~') ? 0 : 1;
    return ta - tb || (a < b ? -1 : a > b ? 1 : 0);
  });
  return Object.fromEntries(keys.map((k) => [k, sortKeys(v[k])]));
}

// ---------------------------------------------------------------- modify

type ModMode = 'overwrite' | 'default' | 'define';

function modify(spec: unknown, input: unknown, mode: ModMode): unknown {
  if (!isObj(spec)) throw new JoltError('la spec di modify deve essere un oggetto.');
  const root = input === null || input === undefined ? {} : input;
  modLevel(spec, root, [{ captures: ['root'], value: root, index: 0 }], mode);
  return root;
}

function modLevel(spec: Obj, target: unknown, stack: Level[], mode: ModMode) {
  if (!isObj(target) && !Array.isArray(target)) return;
  const keys = Object.keys(spec).sort((a, b) => matcher(a).rank - matcher(b).rank);
  for (const key of keys) {
    const sv = spec[key];
    const m = matcher(key);
    const existing = entriesOf(target).filter(([k]) => m.match(k));
    const names: string[] = m.rank > 0 ? existing.map(([k]) => k) : key.split('|');
    for (const k of names) {
      const t = target as any;
      const idx = Array.isArray(t) ? Number(k) : k;
      const cur = t[idx];
      const level: Level = { captures: m.match(k) ?? [k], value: cur, index: 0 };
      const here = [...stack, level];
      if (isObj(sv)) {
        if (cur === undefined || cur === null) {
          if (mode === 'define' && cur !== undefined) continue;
          t[idx] = {};
        }
        modLevel(sv, t[idx], [...stack, { ...level, value: t[idx] }], mode);
        continue;
      }
      if (mode === 'define' && cur !== undefined) continue;
      if (mode === 'default' && cur !== undefined && cur !== null) continue;
      const v = modValue(sv, cur, here);
      if (v !== undefined) t[idx] = v;
    }
  }
}

function modValue(sv: Json, cur: unknown, stack: Level[]): unknown {
  if (typeof sv !== 'string') return clone(sv);
  if (sv.startsWith('@')) return clone(at(sv, stack));
  if (!sv.startsWith('=')) return sv;
  const m = sv.match(/^=(\w+)(?:\((.*)\))?$/s);
  if (!m) throw new JoltError(`funzione non valida: ${sv}`);
  const fn = FUNCTIONS[m[1]];
  if (!fn) throw new JoltError(`funzione "${m[1]}" non supportata in StraNiFi (provala nel playground).`);
  const args = m[2] === undefined ? [cur] : splitArgs(m[2]).map((a) => argValue(a, stack));
  return fn(args);
}

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = '';
  for (const ch of s) {
    if (ch === "'") quote = !quote;
    if (!quote && ch === '(') depth++;
    if (!quote && ch === ')') depth--;
    if (!quote && depth === 0 && ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim() !== '' || out.length) out.push(cur.trim());
  return out;
}

function argValue(a: string, stack: Level[]): unknown {
  if (a.startsWith("'") && a.endsWith("'") && a.length >= 2) return a.slice(1, -1);
  if (a.startsWith('@')) return at(a, stack);
  if (a.startsWith('=')) return modValue(a, undefined, stack);
  if (a !== '' && !isNaN(Number(a))) return Number(a);
  if (a === 'true' || a === 'false') return a === 'true';
  if (a === 'null') return null;
  return a;
}

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) return Number(v);
  return undefined;
};
const nums = (args: unknown[]) => args.flatMap((a) => (Array.isArray(a) ? a : [a])).map(num);
const str = (v: unknown) => (v === null || v === undefined ? undefined : typeof v === 'object' ? JSON.stringify(v) : String(v));
const ifTrue = (ok: boolean, v: unknown) => (ok ? v : undefined);
const flat = (args: unknown[]) => args.flatMap((a) => (Array.isArray(a) ? a : [a]));

const FUNCTIONS: Record<string, (args: unknown[]) => unknown> = {
  toLower: ([v]) => (typeof v === 'string' ? v.toLowerCase() : undefined),
  toUpper: ([v]) => (typeof v === 'string' ? v.toUpperCase() : undefined),
  trim: ([v]) => (typeof v === 'string' ? v.trim() : undefined),
  concat: (args) => flat(args).map((a) => str(a) ?? '').join(''),
  join: ([sep, ...rest]) => flat(rest).filter((x) => x !== null && x !== undefined).map((x) => str(x)).join(String(sep ?? '')),
  split: ([sep, v]) => (typeof v === 'string' ? v.split(new RegExp(String(sep))) : undefined),
  substring: ([v, a, b]) => (typeof v === 'string' && num(a) !== undefined && num(b) !== undefined && num(a)! <= num(b)! && num(b)! <= v.length ? v.substring(num(a)!, num(b)!) : undefined),
  leftPad: ([v, w, c]) => (typeof v === 'string' ? v.padStart(num(w) ?? 0, String(c ?? ' ')) : undefined),
  rightPad: ([v, w, c]) => (typeof v === 'string' ? v.padEnd(num(w) ?? 0, String(c ?? ' ')) : undefined),
  size: ([v]) => (typeof v === 'string' ? v.length : Array.isArray(v) ? v.length : isObj(v) ? Object.keys(v).length : undefined),
  toString: (args: unknown[]) => str(args[0]),
  toInteger: ([v]) => (num(v) !== undefined ? Math.trunc(num(v)!) : undefined),
  toLong: ([v]) => (num(v) !== undefined ? Math.trunc(num(v)!) : undefined),
  toDouble: ([v]) => num(v),
  toBoolean: ([v]) => (typeof v === 'boolean' ? v : typeof v === 'string' && /^(true|false)$/i.test(v.trim()) ? v.trim().toLowerCase() === 'true' : undefined),
  abs: ([v]) => (num(v) !== undefined ? Math.abs(num(v)!) : undefined),
  min: (args) => {
    const n = nums(args).filter((x): x is number => x !== undefined);
    return n.length ? Math.min(...n) : undefined;
  },
  max: (args) => {
    const n = nums(args).filter((x): x is number => x !== undefined);
    return n.length ? Math.max(...n) : undefined;
  },
  avg: (args) => {
    const n = nums(args).filter((x): x is number => x !== undefined);
    return n.length ? n.reduce((a, b) => a + b, 0) / n.length : undefined;
  },
  intSum: (args) => Math.trunc(nums(args).reduce<number>((a, b) => a + (b ?? 0), 0)),
  longSum: (args) => Math.trunc(nums(args).reduce<number>((a, b) => a + (b ?? 0), 0)),
  doubleSum: (args) => nums(args).reduce<number>((a, b) => a + (b ?? 0), 0),
  intSubtract: ([a, b]) => (num(a) !== undefined && num(b) !== undefined ? Math.trunc(num(a)! - num(b)!) : undefined),
  longSubtract: ([a, b]) => (num(a) !== undefined && num(b) !== undefined ? Math.trunc(num(a)! - num(b)!) : undefined),
  doubleSubtract: ([a, b]) => (num(a) !== undefined && num(b) !== undefined ? num(a)! - num(b)! : undefined),
  divide: ([a, b]) => (num(a) !== undefined && num(b) ? num(a)! / num(b)! : undefined),
  divideAndRound: ([d, a, b]) => {
    if (num(d) === undefined || num(a) === undefined || !num(b)) return undefined;
    const f = 10 ** num(d)!;
    return Math.round((num(a)! / num(b)!) * f) / f;
  },
  firstElement: ([v]) => (Array.isArray(v) && v.length ? v[0] : undefined),
  lastElement: ([v]) => (Array.isArray(v) && v.length ? v[v.length - 1] : undefined),
  elementAt: ([a, b]) => {
    const [list, i] = Array.isArray(a) ? [a, b] : [b, a];
    return Array.isArray(list) && num(i) !== undefined ? list[num(i)!] : undefined;
  },
  indexOf: ([a, b]) => (Array.isArray(a) ? a.indexOf(b) : typeof a === 'string' ? a.indexOf(String(b)) : undefined),
  toList: ([v]) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]),
  sort: ([v]) => (Array.isArray(v) ? [...v].sort((x, y) => (String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0)) : undefined),
  squashNulls: ([v]) => (Array.isArray(v) ? v.filter((x) => x !== null) : isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null)) : v),
  recursivelySquashNulls: ([v]) => squash(v),
  squashDuplicates: ([v]) => (Array.isArray(v) ? [...new Map(v.map((x) => [JSON.stringify(x), x])).values()] : v),
  noop: () => undefined,
  isPresent: ([v]) => ifTrue(v !== undefined, v),
  notNull: ([v]) => ifTrue(v !== undefined && v !== null, v),
  isNull: ([v]) => ifTrue(v === null, v),
  isString: ([v]) => ifTrue(typeof v === 'string', v),
  isNumber: ([v]) => ifTrue(typeof v === 'number', v),
  isInteger: ([v]) => ifTrue(Number.isInteger(v), v),
  isLong: ([v]) => ifTrue(Number.isInteger(v), v),
  isBoolean: ([v]) => ifTrue(typeof v === 'boolean', v),
  isList: ([v]) => ifTrue(Array.isArray(v), v),
  isMap: ([v]) => ifTrue(isObj(v), v),
};

function squash(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => x !== null).map(squash);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, squash(x)]));
  return v;
}

/** Confronto tra due JSON (ordine delle chiavi indifferente). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameJson(x, (b as unknown[])[i]));
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => sameJson((a as any)[k], (b as any)[k]));
}
