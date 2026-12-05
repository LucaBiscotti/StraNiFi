// Condizioni "senza Expression Language" per RouteOnAttribute: attributo + operatore + valore <-> EL di NiFi.

export type Op =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'matches'
  | 'exists'
  | 'notExists'
  | 'isEmpty'
  | 'notEmpty'
  | 'gt'
  | 'ge'
  | 'lt'
  | 'le'
  | 'equalsIgnoreCase';

export interface Condition {
  attribute: string;
  op: Op;
  value: string;
}

export interface ConditionSet {
  join: 'and' | 'or';
  conditions: Condition[];
}

export const OPS: { op: Op; label: string; needsValue: boolean }[] = [
  { op: 'equals', label: 'è uguale a', needsValue: true },
  { op: 'notEquals', label: 'è diverso da', needsValue: true },
  { op: 'equalsIgnoreCase', label: 'è uguale (maiusc. indifferenti) a', needsValue: true },
  { op: 'contains', label: 'contiene', needsValue: true },
  { op: 'startsWith', label: 'inizia con', needsValue: true },
  { op: 'endsWith', label: 'finisce con', needsValue: true },
  { op: 'matches', label: 'corrisponde alla regex', needsValue: true },
  { op: 'gt', label: 'è maggiore di', needsValue: true },
  { op: 'ge', label: 'è maggiore o uguale a', needsValue: true },
  { op: 'lt', label: 'è minore di', needsValue: true },
  { op: 'le', label: 'è minore o uguale a', needsValue: true },
  { op: 'exists', label: 'esiste', needsValue: false },
  { op: 'notExists', label: 'non esiste', needsValue: false },
  { op: 'notEmpty', label: 'non è vuoto', needsValue: false },
  { op: 'isEmpty', label: 'è vuoto o manca', needsValue: false },
];

const SIMPLE_NAME = /^[A-Za-z_][A-Za-z0-9_.\-]*$/;
const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const unquote = (s: string) => s.slice(1, -1).replace(/\\(.)/g, '$1');
const subject = (attr: string) => (SIMPLE_NAME.test(attr) ? attr : quote(attr));

/** Il pezzo di funzione EL per una condizione, senza ${ }: es. "status:equals('ok')". */
function fn(c: Condition): string {
  const s = subject(c.attribute);
  const v = quote(c.value);
  const num = c.value.trim() !== '' && !isNaN(Number(c.value)) ? c.value.trim() : v;
  switch (c.op) {
    case 'equals':
      return `${s}:equals(${v})`;
    case 'notEquals':
      return `${s}:equals(${v}):not()`;
    case 'equalsIgnoreCase':
      return `${s}:equalsIgnoreCase(${v})`;
    case 'contains':
      return `${s}:contains(${v})`;
    case 'startsWith':
      return `${s}:startsWith(${v})`;
    case 'endsWith':
      return `${s}:endsWith(${v})`;
    case 'matches':
      return `${s}:matches(${v})`;
    case 'gt':
      return `${s}:toNumber():gt(${num})`;
    case 'ge':
      return `${s}:toNumber():ge(${num})`;
    case 'lt':
      return `${s}:toNumber():lt(${num})`;
    case 'le':
      return `${s}:toNumber():le(${num})`;
    case 'exists':
      return `${s}:isNull():not()`;
    case 'notExists':
      return `${s}:isNull()`;
    case 'notEmpty':
      return `${s}:isEmpty():not()`;
    case 'isEmpty':
      return `${s}:isEmpty()`;
  }
}

export function toEL(set: ConditionSet): string {
  const parts = set.conditions.filter((c) => c.attribute.trim()).map(fn);
  if (!parts.length) return '';
  let out = parts[0];
  for (const p of parts.slice(1)) out += `:${set.join}(\${${p}})`;
  return `\${${out}}`;
}

// ---------------------------------------------------------------- lettura (solo per le espressioni generate da noi)

const SUBJ = String.raw`([A-Za-z_][A-Za-z0-9_.\-]*|'(?:[^'\\]|\\.)*')`;
const STR = String.raw`'(?:[^'\\]|\\.)*'`;
const NUM = String.raw`-?\d+(?:\.\d+)?`;
const PATTERNS: [RegExp, Op][] = [
  [new RegExp(`^${SUBJ}:equals\\((${STR})\\):not\\(\\)`), 'notEquals'],
  [new RegExp(`^${SUBJ}:equals\\((${STR})\\)`), 'equals'],
  [new RegExp(`^${SUBJ}:equalsIgnoreCase\\((${STR})\\)`), 'equalsIgnoreCase'],
  [new RegExp(`^${SUBJ}:contains\\((${STR})\\)`), 'contains'],
  [new RegExp(`^${SUBJ}:startsWith\\((${STR})\\)`), 'startsWith'],
  [new RegExp(`^${SUBJ}:endsWith\\((${STR})\\)`), 'endsWith'],
  [new RegExp(`^${SUBJ}:matches\\((${STR})\\)`), 'matches'],
  [new RegExp(`^${SUBJ}:toNumber\\(\\):gt\\((${NUM}|${STR})\\)`), 'gt'],
  [new RegExp(`^${SUBJ}:toNumber\\(\\):ge\\((${NUM}|${STR})\\)`), 'ge'],
  [new RegExp(`^${SUBJ}:toNumber\\(\\):lt\\((${NUM}|${STR})\\)`), 'lt'],
  [new RegExp(`^${SUBJ}:toNumber\\(\\):le\\((${NUM}|${STR})\\)`), 'le'],
  [new RegExp(`^${SUBJ}:isNull\\(\\):not\\(\\)`), 'exists'],
  [new RegExp(`^${SUBJ}:isNull\\(\\)`), 'notExists'],
  [new RegExp(`^${SUBJ}:isEmpty\\(\\):not\\(\\)`), 'notEmpty'],
  [new RegExp(`^${SUBJ}:isEmpty\\(\\)`), 'isEmpty'],
];

function readOne(s: string): { cond: Condition; rest: string } | undefined {
  for (const [re, op] of PATTERNS) {
    const m = s.match(re);
    if (!m) continue;
    const attr = m[1].startsWith("'") ? unquote(m[1]) : m[1];
    const raw = m[2];
    const value = raw === undefined ? '' : raw.startsWith("'") ? unquote(raw) : raw;
    return { cond: { attribute: attr, op, value }, rest: s.slice(m[0].length) };
  }
  return undefined;
}

/** Riconosce le espressioni prodotte da toEL; per tutto il resto ritorna undefined (editor avanzato). */
export function fromEL(el: string): ConditionSet | undefined {
  const t = el.trim();
  if (!t.startsWith('${') || !t.endsWith('}')) return undefined;
  let body = t.slice(2, -1);
  const first = readOne(body);
  if (!first) return undefined;
  const conditions = [first.cond];
  body = first.rest;
  let join: 'and' | 'or' | undefined;
  while (body) {
    const m = body.match(/^:(and|or)\(\$\{/);
    if (!m) return undefined;
    if (join && join !== m[1]) return undefined;
    join = m[1] as 'and' | 'or';
    const inner = readOne(body.slice(m[0].length));
    if (!inner || !inner.rest.startsWith('})')) return undefined;
    conditions.push(inner.cond);
    body = inner.rest.slice(2);
  }
  return { join: join ?? 'and', conditions };
}
