// Logica pura della scheda Life: come presentare le property di un processor e gli aiuti degli editor speciali.

import type { PropDesc } from '../nifi/catalog.ts';
import type { ProcessorNode, Scheduling } from './structure.ts';

// ---------------------------------------------------------------- property

/** La property conta, viste le altre? (es. "Schema Text" solo se la strategia è "schema-text-property"). */
export function isActive(desc: PropDesc, properties: Record<string, string>, descriptors: PropDesc[], depth = 0): boolean {
  if (!desc.dependencies?.length || depth > 10) return true;
  return desc.dependencies.every((dep) => {
    const other = descriptors.find((d) => d.name === dep.name);
    if (other && !isActive(other, properties, descriptors, depth + 1)) return false;
    const value = properties[dep.name] ?? other?.defaultValue;
    if (value === undefined || value === '') return false;
    return !dep.values || dep.values.includes(value);
  });
}

export interface PropView {
  /** Obbligatorie (senza controller service). */
  required: PropDesc[];
  /** Facoltative / con default. */
  optional: PropDesc[];
  /** Property che puntano a un controller service: si configurano in Boring stuff. */
  services: PropDesc[];
  /** Property dinamiche presenti sul processor (nome -> valore). */
  dynamic: [string, string][];
}

/** Property facoltative che stanno comunque tra le principali, perché sono quelle che si usano sempre. */
const MAIN_PROPS: Record<string, string[]> = {
  GenerateFlowFile: ['generate-ff-custom-text', 'Custom Text'],
};

export const mainProps = (type: string | undefined) => (type ? (MAIN_PROPS[type.slice(type.lastIndexOf('.') + 1)] ?? []) : []);

export function propView(descriptors: PropDesc[], node: Pick<ProcessorNode, 'properties'> & { ref?: { type: string } }): PropView {
  const known = new Set(descriptors.map((d) => d.name));
  const main = new Set(mainProps(node.ref?.type));
  const view: PropView = { required: [], optional: [], services: [], dynamic: [] };
  for (const d of descriptors) {
    // Le property che non contano (dipendono da altre) si nascondono, a meno che abbiano già un valore.
    if (!isActive(d, node.properties, descriptors) && node.properties[d.name] === undefined) continue;
    if (d.typeProvidedByValue) view.services.push(d);
    else if ((d.required && d.defaultValue === undefined) || main.has(d.name) || main.has(d.displayName)) view.required.push(d);
    else view.optional.push(d);
  }
  for (const [k, v] of Object.entries(node.properties)) if (!known.has(k)) view.dynamic.push([k, v]);
  return view;
}

/** Valori diversi dal default (null e default non servono nella bozza). */
export function nonDefault(props: Record<string, string | null>, descriptors: PropDesc[]): Record<string, string> {
  const defaults = new Map(descriptors.map((d) => [d.name, d.defaultValue]));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined) continue;
    if (defaults.has(k) && defaults.get(k) === v) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Riporta nella bozza quello che c'è adesso su NiFi, senza perdere le modifiche fatte in StraNiFi
 * (property "touched" e scheduling toccato restano come sono). Ritorna true se qualcosa è cambiato.
 */
export function mergeFresh(
  node: ProcessorNode,
  fresh: { properties: Record<string, string | null>; scheduling: Scheduling },
  descriptors: PropDesc[],
): boolean {
  const touched = new Set(node.touched ?? []);
  const now = nonDefault(fresh.properties, descriptors);
  let changed = false;
  for (const k of new Set([...Object.keys(node.properties), ...Object.keys(now)])) {
    if (touched.has(k)) continue;
    // Le relationship dinamiche aggiunte in Structure hanno già la loro property nella bozza.
    if (!(k in now) && node.extraRels.includes(k)) continue;
    if (node.properties[k] !== now[k]) {
      if (k in now) node.properties[k] = now[k];
      else delete node.properties[k];
      changed = true;
    }
  }
  if (!node.schedulingTouched) {
    const s = node.scheduling;
    const f = fresh.scheduling;
    if (!s || s.strategy !== f.strategy || s.period !== f.period || s.concurrentTasks !== f.concurrentTasks) {
      node.scheduling = { ...f };
      changed = true;
    }
  }
  return changed;
}

// ---------------------------------------------------------------- JsonPath

export interface JsonLeaf {
  path: string;
  /** Anteprima del valore. */
  preview: string;
  kind: 'object' | 'array' | 'value';
}

const SIMPLE_KEY = /^[A-Za-z_$][\w$]*$/;
const step = (key: string | number) =>
  typeof key === 'number' ? `[${key}]` : SIMPLE_KEY.test(key) ? `.${key}` : `['${key.replace(/'/g, "\\'")}']`;

function short(v: unknown): string {
  const s = JSON.stringify(v);
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

/** Tutti i percorsi di un JSON di esempio, per sceglierli con un clic (al massimo 400). */
export function jsonPaths(sample: unknown, max = 400): JsonLeaf[] {
  const out: JsonLeaf[] = [];
  const visit = (v: unknown, path: string) => {
    if (out.length >= max) return;
    if (Array.isArray(v)) {
      if (path !== '$') out.push({ path, preview: `[${v.length} elementi]`, kind: 'array' });
      v.slice(0, 3).forEach((x, i) => visit(x, path + step(i)));
    } else if (v && typeof v === 'object') {
      if (path !== '$') out.push({ path, preview: '{…}', kind: 'object' });
      for (const [k, x] of Object.entries(v)) visit(x, path + step(k));
    } else out.push({ path, preview: short(v), kind: 'value' });
  };
  visit(sample, '$');
  return out;
}

/**
 * Il percorso dà una lista o un oggetto (non un valore semplice)? In NiFi, con Return Type "scalar"
 * (o "auto-detect" verso gli attributi) quei flowfile finiscono in failure: serve "json".
 * I percorsi con jolly, filtri o ".." danno sempre una lista.
 */
export function jsonPathNeedsJson(sample: unknown, path: string): boolean {
  if (/\[\*\]|\.\*|\.\.|\[\?|\[[^\]]*[,:][^\]]*\]/.test(path)) return true;
  const res = evalJsonPath(sample, path);
  return !!res && res.length === 1 && res[0] !== null && typeof res[0] === 'object';
}

/**
 * Valuta i JsonPath più comuni ($.a.b, $['a b'], [0], [*], ..chiave) per l'anteprima.
 * Ritorna undefined se il percorso usa sintassi che qui non gestiamo (filtri, slice...).
 */
export function evalJsonPath(sample: unknown, path: string): unknown[] | undefined {
  const p = path.trim();
  if (!p.startsWith('$')) return undefined;
  let cur: unknown[] = [sample];
  let i = 1;
  const children = (v: unknown): unknown[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);
  const deep = (v: unknown, key: string, acc: unknown[]) => {
    if (v && typeof v === 'object') {
      if (!Array.isArray(v) && key in (v as object)) acc.push((v as any)[key]);
      for (const c of children(v)) deep(c, key, acc);
    }
  };
  while (i < p.length) {
    if (p.startsWith('..', i)) {
      const m = p.slice(i + 2).match(/^[A-Za-z_$][\w$]*/);
      if (!m) return undefined;
      const acc: unknown[] = [];
      for (const v of cur) deep(v, m[0], acc);
      cur = acc;
      i += 2 + m[0].length;
    } else if (p[i] === '.') {
      const rest = p.slice(i + 1);
      if (rest.startsWith('*')) {
        cur = cur.flatMap(children);
        i += 2;
        continue;
      }
      const m = rest.match(/^[^.[\]]+/);
      if (!m) return undefined;
      cur = cur.flatMap((v) => (v && typeof v === 'object' && m[0] in (v as object) ? [(v as any)[m[0]]] : []));
      i += 1 + m[0].length;
    } else if (p[i] === '[') {
      const end = p.indexOf(']', i);
      if (end < 0) return undefined;
      const inner = p.slice(i + 1, end).trim();
      i = end + 1;
      if (inner === '*') cur = cur.flatMap(children);
      else if (/^-?\d+$/.test(inner)) {
        const n = +inner;
        cur = cur.flatMap((v) => (Array.isArray(v) ? (n < 0 ? v.slice(n, n + 1 || undefined) : n < v.length ? [v[n]] : []) : []));
      } else {
        const q = inner.match(/^'((?:[^'\\]|\\.)*)'$|^"((?:[^"\\]|\\.)*)"$/);
        if (!q) return undefined;
        const key = (q[1] ?? q[2]).replace(/\\(.)/g, '$1');
        cur = cur.flatMap((v) => (v && typeof v === 'object' && key in (v as object) ? [(v as any)[key]] : []));
      }
    } else return undefined;
  }
  return cur;
}

// ---------------------------------------------------------------- UpdateAttribute

export type ValueSpec =
  | { mode: 'text'; text: string }
  | { mode: 'copy'; attribute: string }
  | { mode: 'now'; format: string }
  | { mode: 'uuid' }
  | { mode: 'expr'; expr: string };

const attrRef = (a: string) => (/^[\w.\-]+$/.test(a) ? a : `'${a.replace(/'/g, "\\'")}'`);

export function valueToEL(v: ValueSpec): string {
  switch (v.mode) {
    case 'text':
      return v.text;
    case 'copy':
      return '${' + attrRef(v.attribute) + '}';
    case 'now':
      return "${now():format('" + v.format.replace(/'/g, "\\'") + "')}";
    case 'uuid':
      return '${UUID()}';
    case 'expr':
      return v.expr;
  }
}

export function valueFromEL(s: string): ValueSpec {
  if (!s.includes('${')) return { mode: 'text', text: s };
  if (s === '${UUID()}') return { mode: 'uuid' };
  const now = s.match(/^\$\{now\(\):format\('((?:[^'\\]|\\.)*)'\)\}$/);
  if (now) return { mode: 'now', format: now[1].replace(/\\'/g, "'") };
  const copy = s.match(/^\$\{([\w.\-]+)\}$/) ?? s.match(/^\$\{'((?:[^'\\]|\\.)*)'\}$/);
  if (copy) return { mode: 'copy', attribute: copy[1].replace(/\\'/g, "'") };
  return { mode: 'expr', expr: s };
}

// ---------------------------------------------------------------- Jolt

/** Nomi delle property Jolt (cambiano tra NiFi 1.x e 2.x). */
export function joltKeys(descriptors: PropDesc[]): { spec?: string; dsl?: string } {
  const spec = descriptors.find((d) => /^jolt[\s-]?spec/i.test(d.name) || d.displayName === 'Jolt Specification');
  const dsl = descriptors.find((d) => d.allowableValues?.some((a) => a.value === 'jolt-transform-chain'));
  return { spec: spec?.name, dsl: dsl?.name };
}

// ---------------------------------------------------------------- processor speciali

export type SpecialEditor = 'route' | 'update' | 'jsonpath' | 'regex' | 'jolt' | 'xpath';

export function specialEditor(type: string): SpecialEditor | undefined {
  const short = type.slice(type.lastIndexOf('.') + 1);
  switch (short) {
    case 'RouteOnAttribute':
      return 'route';
    case 'UpdateAttribute':
      return 'update';
    case 'EvaluateJsonPath':
      return 'jsonpath';
    case 'ExtractText':
      return 'regex';
    case 'JoltTransformJSON':
      return 'jolt';
    case 'EvaluateXPath':
    case 'EvaluateXQuery':
      return 'xpath';
  }
  return undefined;
}
