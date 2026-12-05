// Schema Avro ricavato da un payload di esempio (JSON, JSON per riga o CSV con intestazione).
//
// Regole: interi -> long, decimali -> double (se convivono vince double), campi null o assenti in qualche
// record -> unione con "null" e default null, oggetti -> record annidati, array -> array degli elementi uniti.

type Prim = 'boolean' | 'long' | 'double' | 'string';

interface Shape {
  nullable: boolean;
  prims: Set<Prim>;
  /** Quanti oggetti sono confluiti in questa forma (per capire se un campo manca in qualcuno). */
  objects: number;
  fields?: Map<string, { shape: Shape; seen: number }>;
  items?: Shape;
}

const empty = (): Shape => ({ nullable: false, prims: new Set(), objects: 0 });

function infer(v: unknown): Shape {
  const s = empty();
  if (v === null || v === undefined) s.nullable = true;
  else if (typeof v === 'boolean') s.prims.add('boolean');
  else if (typeof v === 'number') s.prims.add(Number.isInteger(v) ? 'long' : 'double');
  else if (typeof v === 'string') s.prims.add('string');
  else if (Array.isArray(v)) s.items = v.map(infer).reduce(merge, empty());
  else if (typeof v === 'object') {
    s.objects = 1;
    s.fields = new Map(Object.entries(v as object).map(([k, x]) => [k, { shape: infer(x), seen: 1 }]));
  }
  return s;
}

function merge(a: Shape, b: Shape): Shape {
  const out: Shape = { nullable: a.nullable || b.nullable, prims: new Set([...a.prims, ...b.prims]), objects: a.objects + b.objects };
  if (a.items || b.items) out.items = merge(a.items ?? empty(), b.items ?? empty());
  if (a.fields || b.fields) {
    out.fields = new Map();
    for (const src of [a.fields, b.fields])
      for (const [k, f] of src ?? []) {
        const cur = out.fields.get(k);
        out.fields.set(k, cur ? { shape: merge(cur.shape, f.shape), seen: cur.seen + f.seen } : { shape: f.shape, seen: f.seen });
      }
  }
  return out;
}

const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function avroName(raw: string): string {
  let n = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_]/g, '_');
  if (!n || /^[0-9]/.test(n)) n = '_' + n;
  return n;
}

const typeName = (field: string) => {
  const n = avroName(field);
  return n.charAt(0).toUpperCase() + n.slice(1);
};

export interface AvroResult {
  schema: any;
  text: string;
  warnings: string[];
}

function toAvro(shape: Shape, name: string, names: Set<string>, warnings: string[], path: string): any {
  const branches: any[] = [];
  const prims = new Set(shape.prims);
  if (prims.has('long') && prims.has('double')) prims.delete('long');
  for (const p of ['boolean', 'long', 'double', 'string'] as Prim[]) if (prims.has(p)) branches.push(p);
  if (shape.fields) {
    let rec = typeName(name);
    for (let i = 2; names.has(rec); i++) rec = `${typeName(name)}${i}`;
    names.add(rec);
    const fields = [...shape.fields].map(([k, f]) => {
      const fname = avroName(k);
      if (fname !== k) warnings.push(`Il campo "${path}${k}" non è un nome Avro valido: diventa "${fname}" (aggiungi un alias o rinomina il dato).`);
      const optional = f.seen < shape.objects;
      const s = optional ? { ...f.shape, nullable: true } : f.shape;
      const type = toAvro(s, k, names, warnings, `${path}${k}.`);
      const field: any = { name: fname, type };
      if (Array.isArray(type) && type[0] === 'null') field.default = null;
      return field;
    });
    branches.push({ type: 'record', name: rec, fields });
  }
  if (shape.items) {
    const items = toAvro(shape.items, name.endsWith('s') ? name.slice(0, -1) : name + 'Item', names, warnings, `${path}[].`);
    branches.push({ type: 'array', items });
  }
  if (!branches.length) {
    warnings.push(`Il campo "${path.replace(/\.$/, '') || name}" è sempre vuoto nell'esempio: lo considero testo.`);
    branches.push('string');
  }
  if (shape.nullable) return ['null', ...branches];
  return branches.length === 1 ? branches[0] : branches;
}

// ---------------------------------------------------------------- input

function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function csvValue(v: string): unknown {
  const t = v.trim();
  if (t === '') return null;
  if (/^-?\d+$/.test(t) && Math.abs(Number(t)) <= Number.MAX_SAFE_INTEGER) return Number(t);
  if (/^-?\d*\.\d+(e-?\d+)?$/i.test(t)) return Number(t);
  if (/^(true|false)$/i.test(t)) return t.toLowerCase() === 'true';
  return v;
}

/** Righe di un CSV come oggetti (intestazione nella prima riga, separatore indovinato). */
export function parseCsv(text: string): Record<string, unknown>[] | undefined {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 1) return undefined;
  const sep = [',', ';', '\t', '|'].map((s) => [s, lines[0].split(s).length] as const).sort((a, b) => b[1] - a[1])[0];
  if (sep[1] < 2) return undefined;
  const head = splitCsvLine(lines[0], sep[0]).map((h) => h.trim());
  return lines.slice(1).map((l) => {
    const cells = splitCsvLine(l, sep[0]);
    return Object.fromEntries(head.map((h, i) => [h, csvValue(cells[i] ?? '')]));
  });
}

/** Legge l'esempio: JSON, JSON per riga, oppure CSV. */
export function parseSample(text: string): { kind: 'json' | 'ndjson' | 'csv'; records: unknown[] } | { error: string } {
  const t = text.trim();
  if (!t) return { error: 'Incolla un esempio.' };
  try {
    const v = JSON.parse(t);
    return { kind: 'json', records: Array.isArray(v) ? v : [v] };
  } catch {
    /* proviamo gli altri formati */
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1 && lines.every((l) => /^\s*[{[]/.test(l))) {
    try {
      return { kind: 'ndjson', records: lines.map((l) => JSON.parse(l)) };
    } catch {
      /* non è JSON per riga */
    }
  }
  if (/^\s*[{[]/.test(t)) return { error: 'Sembra JSON ma non è valido.' };
  const rows = parseCsv(t);
  if (rows) return { kind: 'csv', records: rows.length ? rows : [{}] };
  return { error: 'Formato non riconosciuto: usa JSON, JSON per riga o CSV con intestazione.' };
}

export function inferAvro(text: string, recordName = 'Record', namespace = ''): AvroResult | { error: string } {
  const sample = parseSample(text);
  if ('error' in sample) return sample;
  const records = sample.records;
  if (records.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) return { error: 'Ogni record deve essere un oggetto JSON.' };
  const warnings: string[] = [];
  const shape = records.map(infer).reduce(merge, empty());
  const name = VALID_NAME.test(recordName) ? recordName : avroName(recordName);
  const schema = toAvro({ ...shape, nullable: false }, name, new Set(), warnings, '');
  if (namespace) schema.namespace = namespace;
  return { schema, text: JSON.stringify(schema, null, 2), warnings };
}
