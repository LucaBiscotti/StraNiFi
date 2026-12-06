// Editor dedicati per i processor che in NiFi si configurano a colpi di Expression Language o JSON.

import { useEffect, useMemo, useState } from 'preact/hooks';
import { fromEL, OPS, toEL, type Condition, type ConditionSet, type Op } from '../../model/el.ts';
import { playgroundLink, readPlaygroundLink, runOnNiFi, PLAYGROUND_URL } from '../../model/jolt.ts';
import { joltTransform, sameJson } from '../../model/jolt-engine.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { evalJsonPath, joltKeys, jsonPathNeedsJson, jsonPaths, valueFromEL, valueToEL, type ValueSpec } from '../../model/life.ts';
import {
  DYNAMIC_REL_PLACEHOLDER,
  setProp,
  newRelBranch,
  setRelTarget,
  type ProcessorNode,
} from '../../model/structure.ts';
import type { ProcDef } from '../../nifi/catalog.ts';
import { DynamicTable, PropField, type EditNode } from './fields.tsx';

const val = (e: Event) => (e.target as HTMLInputElement).value;

interface EditorProps {
  node: ProcessorNode;
  def: ProcDef;
  edit: EditNode;
}

const dynamicKeys = (node: ProcessorNode, def: ProcDef) => {
  const known = new Set(def.propertyDescriptors.map((d) => d.name));
  return Object.keys(node.properties).filter((k) => !known.has(k));
};
const descriptor = (def: ProcDef, name: string) => def.propertyDescriptors.find((d) => d.name === name);
const setMeta = (n: ProcessorNode, key: string, value: string) => {
  n.meta ??= {};
  n.meta[key] = value;
};

const COMMON_ATTRS = ['filename', 'path', 'mime.type', 'uuid', 'fileSize', 'entryDate', 'http.status.code', 'invokehttp.status.code'];

// ---------------------------------------------------------------- RouteOnAttribute

function ConditionBuilder({ set, onChange }: { set: ConditionSet; onChange: (s: ConditionSet) => void }) {
  const change = (i: number, patch: Partial<Condition>) =>
    onChange({ ...set, conditions: set.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  return (
    <div class="conds">
      {set.conditions.map((c, i) => {
        const op = OPS.find((o) => o.op === c.op)!;
        return (
          <div class="cond" key={i}>
            {i > 0 ? (
              <select class="join" value={set.join} onChange={(e) => onChange({ ...set, join: val(e) as 'and' | 'or' })}>
                <option value="and">e</option>
                <option value="or">oppure</option>
              </select>
            ) : (
              <span class="join">se</span>
            )}
            <input type="text" list="sn-attrs" placeholder="attributo" value={c.attribute} onInput={(e) => change(i, { attribute: val(e) })} />
            <select value={c.op} onChange={(e) => change(i, { op: val(e) as Op })}>
              {OPS.map((o) => (
                <option value={o.op} key={o.op}>
                  {o.label}
                </option>
              ))}
            </select>
            {op.needsValue ? (
              <input type="text" placeholder="valore" value={c.value} onInput={(e) => change(i, { value: val(e) })} />
            ) : (
              <span />
            )}
            <button
              class="btn small"
              title="Togli condizione"
              disabled={set.conditions.length === 1}
              onClick={() => onChange({ ...set, conditions: set.conditions.filter((_, j) => j !== i) })}
            >
              ✕
            </button>
          </div>
        );
      })}
      <button class="btn small" onClick={() => onChange({ ...set, conditions: [...set.conditions, { attribute: '', op: 'equals', value: '' }] })}>
        + condizione
      </button>
      <datalist id="sn-attrs">
        {COMMON_ATTRS.map((a) => (
          <option value={a} key={a} />
        ))}
      </datalist>
    </div>
  );
}

function RouteRule({ name, value, onChange, onRemove }: { name: string; value: string; onChange: (v: string) => void; onRemove: () => void }) {
  const parsed = value === DYNAMIC_REL_PLACEHOLDER || !value.trim() ? undefined : fromEL(value);
  const blank = value === DYNAMIC_REL_PLACEHOLDER || !value.trim();
  const [advanced, setAdvanced] = useState(!blank && !parsed);
  // Le condizioni in lavorazione stanno qui: finché non sono complete la property tiene l'ultima espressione
  // valida, ma l'editor mostra quello che l'utente sta scrivendo (non torna indietro a ogni modifica).
  const [draftSet, setDraftSet] = useState<ConditionSet>(parsed ?? { join: 'and', conditions: [{ attribute: '', op: 'equals', value: '' }] });
  const [written, setWritten] = useState(value);
  let set = draftSet;
  if (value !== written) {
    // La property è cambiata da fuori (altro editor, aggiornamento da NiFi): si riparte da lì.
    setWritten(value);
    if (parsed) {
      setDraftSet(parsed);
      set = parsed;
    }
  }
  const complete = (s: ConditionSet) => s.conditions.every((c) => c.attribute.trim() && (!OPS.find((o) => o.op === c.op)!.needsValue || c.value !== ''));
  const pending = !complete(set) || (!blank && toEL(set) !== value);
  const onSet = (s: ConditionSet) => {
    setDraftSet(s);
    // Scrivo l'EL solo quando le condizioni sono complete.
    if (complete(s)) {
      const el = toEL(s);
      setWritten(el);
      onChange(el);
    }
  };
  return (
    <div class="box route">
      <div class="row" style={{ marginBottom: '8px' }}>
        <b class="grow">→ {name}</b>
        <label class="check" style={{ margin: 0 }}>
          <input
            type="checkbox"
            checked={advanced}
            onChange={() => {
              if (advanced && !blank && !fromEL(value) && !confirm("L'espressione attuale non si può mostrare come condizioni semplici: ricominciare da zero?")) return;
              setAdvanced(!advanced);
            }}
          />
          Expression Language
        </label>
        <button class="btn small danger" title="Elimina la regola (e la sua relationship)" onClick={onRemove}>
          ✕
        </button>
      </div>
      {advanced ? (
        <textarea spellcheck={false} class="mono" rows={3} value={blank ? '' : value} placeholder="${attributo:equals('valore')}" onInput={(e) => onChange(val(e))} />
      ) : (
        <ConditionBuilder set={set} onChange={onSet} />
      )}
      {!advanced && !blank && (
        <div class="muted" style={{ marginTop: '6px' }}>
          <code>{value}</code>
        </div>
      )}
      {!advanced && !blank && pending && (
        <div class="muted" style={{ marginTop: '4px' }}>
          Condizioni da completare: finché mancano dei campi resta valida l'espressione qui sopra.
        </div>
      )}
      {blank && <div class="muted" style={{ marginTop: '6px' }}>Ancora da configurare: finché è così la regola non è mai vera.</div>}
    </div>
  );
}

export function RouteEditor({ node, def, edit }: EditorProps) {
  const [newName, setNewName] = useState('');
  const strategy = descriptor(def, 'Routing Strategy');
  const byName = (node.properties['Routing Strategy'] ?? strategy?.defaultValue ?? '') === 'Route to Property name';
  const routes = dynamicKeys(node, def);
  const add = () => {
    const name = newName.trim();
    if (!name || name in node.properties || ['unmatched', 'matched'].includes(name)) return;
    edit((n) => {
      setProp(n, name, DYNAMIC_REL_PLACEHOLDER);
      if (byName && !n.extraRels.includes(name)) {
        n.extraRels.push(name);
        setRelTarget(n, name, newRelBranch(n));
      }
    });
    setNewName('');
  };
  const remove = (name: string) =>
    edit((n) => {
      setProp(n, name, undefined);
      if (n.extraRels.includes(name)) {
        setRelTarget(n, name, { kind: 'rule' });
        n.extraRels = n.extraRels.filter((r) => r !== name);
        n.branches = n.branches.filter((b) => b.rels.length || b.chain.length);
      }
    });
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Ogni regola è una strada: i flowfile che la soddisfano escono dalla relationship con il suo nome (in Structure diventa
        un ramo). Quelli che non ne soddisfano nessuna escono da <b>unmatched</b>.
      </p>
      {strategy && <PropField desc={strategy} node={node} edit={edit} />}
      {routes.map((name) => (
        <RouteRule
          key={name}
          name={name}
          value={node.properties[name] ?? ''}
          onChange={(v) => edit((n) => setProp(n, name, v))}
          onRemove={() => remove(name)}
        />
      ))}
      <div class="row">
        <input
          class="grow"
          type="text"
          placeholder="nome della nuova strada (es. json, errori, urgenti)"
          value={newName}
          onInput={(e) => setNewName(val(e))}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button class="btn small" onClick={add}>
          + Regola
        </button>
      </div>
      {!byName && (
        <div class="muted" style={{ marginTop: '6px' }}>
          Con questa strategia le regole non creano relationship proprie: escono tutte da <b>matched</b>.
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- UpdateAttribute

const VALUE_MODES: { mode: ValueSpec['mode']; label: string }[] = [
  { mode: 'text', label: 'testo' },
  { mode: 'copy', label: 'copia attributo' },
  { mode: 'now', label: 'data e ora' },
  { mode: 'uuid', label: 'UUID nuovo' },
  { mode: 'expr', label: 'espressione' },
];

function ValueEditor({ value, set }: { value: string; set: (v: string) => void }) {
  // "espressione" si sceglie a mano: un'espressione semplice (${filename}, ${UUID()}…) altrimenti verrebbe
  // riconosciuta come un'altra modalità e la tendina tornerebbe indietro.
  const [asExpr, setAsExpr] = useState(false);
  const parsed = valueFromEL(value);
  const spec: ValueSpec = asExpr && parsed.mode !== 'expr' ? { mode: 'expr', expr: value } : parsed;
  const change = (s: ValueSpec) => set(valueToEL(s));
  const switchTo = (mode: ValueSpec['mode']) => {
    setAsExpr(mode === 'expr');
    const s: ValueSpec =
      mode === 'text'
        ? { mode, text: '' }
        : mode === 'copy'
          ? { mode, attribute: 'filename' }
          : mode === 'now'
            ? { mode, format: "yyyy-MM-dd'T'HH:mm:ss" }
            : mode === 'uuid'
              ? { mode }
              : { mode, expr: value || '${}' };
    change(s);
  };
  return (
    <div class="row grow">
      <select style={{ width: '130px', flex: 'none' }} value={spec.mode} onChange={(e) => switchTo(val(e) as ValueSpec['mode'])}>
        {VALUE_MODES.map((m) => (
          <option value={m.mode} key={m.mode}>
            {m.label}
          </option>
        ))}
      </select>
      {spec.mode === 'text' && <input class="grow" type="text" value={spec.text} onInput={(e) => change({ mode: 'text', text: val(e) })} />}
      {spec.mode === 'copy' && (
        <input class="grow" type="text" list="sn-attrs-u" value={spec.attribute} onInput={(e) => change({ mode: 'copy', attribute: val(e) })} />
      )}
      {spec.mode === 'now' && (
        <input class="grow" type="text" title="Formato Java (SimpleDateFormat)" value={spec.format} onInput={(e) => change({ mode: 'now', format: val(e) })} />
      )}
      {spec.mode === 'uuid' && <span class="grow muted">un identificativo nuovo per ogni flowfile</span>}
      {spec.mode === 'expr' && <input class="grow mono" type="text" value={spec.expr} onInput={(e) => change({ mode: 'expr', expr: val(e) })} />}
    </div>
  );
}

export function UpdateEditor({ node, def, edit }: EditorProps) {
  const del = descriptor(def, 'Delete Attributes Expression');
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Imposta o sovrascrive attributi su ogni flowfile che passa.
      </p>
      <DynamicTable
        node={node}
        edit={edit}
        keys={dynamicKeys(node, def)}
        keyLabel="Attributo"
        valueLabel="Valore"
        addLabel="+ Attributo"
        renderValue={(_k, v, set) => <ValueEditor value={v} set={set} />}
      />
      <datalist id="sn-attrs-u">
        {COMMON_ATTRS.map((a) => (
          <option value={a} key={a} />
        ))}
      </datalist>
      {del && (
        <>
          <h3>Attributi da togliere</h3>
          <PropField desc={del} node={node} edit={edit} />
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- EvaluateJsonPath

function SampleBox({ node, edit, metaKey, label, placeholder }: { node: ProcessorNode; edit: EditNode; metaKey: string; label: string; placeholder: string }) {
  return (
    <label class="field">
      <span>{label}</span>
      <textarea spellcheck={false}
        class="mono"
        rows={6}
        placeholder={placeholder}
        value={node.meta?.[metaKey] ?? ''}
        onInput={(e) => edit((n) => setMeta(n, metaKey, val(e)))}
      />
    </label>
  );
}

const fmt = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function JsonPathEditor({ node, def, edit }: EditorProps) {
  const sampleText = node.meta?.sample ?? '';
  const sample = useMemo(() => {
    try {
      return sampleText.trim() ? { ok: true as const, value: JSON.parse(sampleText) } : undefined;
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  }, [sampleText]);
  const keys = dynamicKeys(node, def);
  const toAttr = descriptor(def, 'Destination');
  const destination = node.properties.Destination ?? toAttr?.defaultValue;
  const rtDesc = descriptor(def, 'Return Type');
  const returnType = node.properties['Return Type'] ?? rtDesc?.defaultValue ?? 'auto-detect';
  // auto-detect vuol dire json verso il contenuto, scalar verso gli attributi
  const scalar = returnType === 'scalar' || (returnType === 'auto-detect' && destination !== 'flowfile-content');
  const needJson = sample?.ok ? keys.filter((k) => jsonPathNeedsJson(sample.value, node.properties[k] ?? '')) : [];
  const pick = (path: string, kind: string) =>
    edit((n) => {
      // Una lista o un oggetto in un attributo: con "scalar" NiFi manderebbe il flowfile in failure.
      if (kind !== 'value' && rtDesc && (n.properties['Return Type'] ?? rtDesc.defaultValue) !== 'json') setProp(n, 'Return Type', 'json');
      const base = (path.match(/[\w$]+(?=[^\w$]*$)/)?.[0] ?? 'valore').replace(/^\$$/, 'valore');
      let name = base;
      for (let i = 2; name in n.properties; i++) name = `${base}.${i}`;
      setProp(n, name, path);
      // Più percorsi ha senso solo verso gli attributi.
      if (Object.keys(n.properties).filter((k) => !descriptor(def, k)).length > 1 && (n.properties.Destination ?? toAttr?.defaultValue) !== 'flowfile-attribute')
        setProp(n, 'Destination', 'flowfile-attribute');
    });
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Incolla un JSON di esempio e clicca i campi che ti servono: diventano attributi del flowfile.
      </p>
      {toAttr && <PropField desc={toAttr} node={node} edit={edit} />}
      {rtDesc && <PropField desc={rtDesc} node={node} edit={edit} />}
      {destination === 'flowfile-content' && keys.length > 1 && (
        <div class="error">Con destinazione "flowfile-content" NiFi accetta un solo percorso.</div>
      )}
      {scalar && needJson.length > 0 && (
        <div class="error">
          {needJson.join(', ')}: {needJson.length > 1 ? 'danno' : 'dà'} una lista o un oggetto, ma Return Type è "{returnType}": NiFi
          manderebbe il flowfile in failure ("Unable to return a scalar value"). Con "json" l'attributo riceve il JSON, es.{' '}
          <code>["admin","editor"]</code>.{' '}
          {rtDesc && (
            <button class="btn small" onClick={() => edit((n) => setProp(n, 'Return Type', 'json'))}>
              Usa json
            </button>
          )}
        </div>
      )}
      <DynamicTable
        node={node}
        edit={edit}
        keys={keys}
        keyLabel="Attributo"
        valueLabel="JsonPath"
        addLabel="+ Percorso"
        renderValue={(_k, v, set) => {
          const res = sample?.ok ? evalJsonPath(sample.value, v) : undefined;
          return (
            <div class="grow">
              <input class="mono" type="text" value={v} onInput={(e) => set(val(e))} />
              {sample?.ok && (
                <div class="preview-val">
                  {res === undefined ? 'anteprima non disponibile per questa sintassi' : res.length ? res.map(fmt).join(' | ') : '(nessun valore)'}
                </div>
              )}
            </div>
          );
        }}
      />
      <SampleBox node={node} edit={edit} metaKey="sample" label="JSON di esempio (resta solo in StraNiFi)" placeholder='{"id": 1, "cliente": {"nome": "Ada"}}' />
      {sample && !sample.ok && <div class="error">JSON non valido: {sample.error}</div>}
      {sample?.ok && (
        <div class="tree">
          {jsonPaths(sample.value).map((p) => (
            <div key={p.path} class={'leaf ' + p.kind} onClick={() => pick(p.path, p.kind)} title="Aggiungi come attributo">
              <code>{p.path}</code> <span class="muted">{p.preview}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- ExtractText

function testRegex(pattern: string, sample: string, flags: string): { groups: string[]; named: Record<string, string> } | { error: string } | undefined {
  if (!pattern) return undefined;
  try {
    const m = new RegExp(pattern, flags).exec(sample);
    if (!m) return { groups: [], named: {} };
    return { groups: [...m].map((x) => x ?? ''), named: { ...(m.groups ?? {}) } };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function RegexEditor({ node, def, edit }: EditorProps) {
  const sample = node.meta?.sample ?? '';
  const flag = (name: string) => (node.properties[name] ?? descriptor(def, name)?.defaultValue) === 'true';
  const flags = (flag('Enable Case-insensitive Matching') ? 'i' : '') + (flag('Enable DOTALL Mode') ? 's' : '') + (flag('Enable Multiline Mode') ? 'm' : '');
  const group0 = flag('Include Capture Group 0');
  const toggles = ['Enable Case-insensitive Matching', 'Enable DOTALL Mode', 'Enable Multiline Mode', 'Include Capture Group 0']
    .map((n) => descriptor(def, n))
    .filter((d) => !!d);
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Ogni regola cerca un'espressione regolare nel contenuto: il primo gruppo tra parentesi finisce nell'attributo col nome
        della regola, gli altri in <code>nome.1</code>, <code>nome.2</code>…
      </p>
      <DynamicTable
        node={node}
        edit={edit}
        keys={dynamicKeys(node, def)}
        keyLabel="Attributo"
        valueLabel="Regex"
        addLabel="+ Regola"
        renderValue={(k, v, set) => {
          const r = sample ? testRegex(v, sample, flags) : undefined;
          return (
            <div class="grow">
              <input class="mono" type="text" value={v} placeholder="es. ordine n\. (\d+)" onInput={(e) => set(val(e))} />
              {r && (
                <div class="preview-val">
                  {'error' in r
                    ? `regex non valida: ${r.error}`
                    : !r.groups.length
                      ? 'nessuna corrispondenza nel testo di esempio'
                      : [
                          r.groups.length > 1 ? `${k} = ${r.groups[1]}` : `${k} = ${r.groups[0]}`,
                          ...(group0 ? [`${k}.0 = ${r.groups[0]}`] : []),
                          ...r.groups.slice(1).map((g, i) => `${k}.${i + 1} = ${g}`),
                          ...Object.entries(r.named).map(([n, g]) => `${k}.${n} = ${g}`),
                        ].join('   ')}
                </div>
              )}
            </div>
          );
        }}
      />
      <SampleBox node={node} edit={edit} metaKey="sample" label="Testo di esempio (resta solo in StraNiFi)" placeholder="Incolla qui un contenuto tipico" />
      <div class="muted">L'anteprima usa le regex di JavaScript: quasi sempre uguali a quelle Java di NiFi.</div>
      <h3>Opzioni</h3>
      {toggles.map((d) => (
        <label class="check" key={d.name}>
          <input type="checkbox" checked={flag(d.name)} onChange={(e) => edit((n) => setProp(n, d.name, (e.target as HTMLInputElement).checked ? 'true' : 'false'))} />
          {d.displayName}
        </label>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- JoltTransformJSON

/** Prova della spec dentro StraNiFi (motore Jolt locale), con verifica facoltativa sul Jolt vero di NiFi. */
function JoltTry({ dsl, spec, input, expected, setExpected, api, version }: {
  dsl: string;
  spec: string;
  input: string;
  expected: string;
  setExpected: (v: string) => void;
  api?: NiFiApi;
  version?: string;
}) {
  const [nifi, setNifi] = useState<{ ok: boolean; text: string; same?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setNifi(null), [dsl, spec, input]);
  if (!spec.trim() || !input.trim()) return <div class="muted">Scrivi la spec e un JSON di input: il risultato compare qui, mentre scrivi.</div>;
  let out: unknown;
  let error = '';
  if (spec.includes('${')) error = "La spec usa l'Expression Language: la valuta NiFi, qui non si può provare. Usa \"Verifica con NiFi\" o il playground.";
  else {
    try {
      out = joltTransform(dsl, JSON.parse(spec), JSON.parse(input));
    } catch (e) {
      error = e instanceof SyntaxError ? `JSON non valido (spec o input): ${e.message}` : (e as Error).message;
    }
  }
  let check: boolean | undefined;
  let expError = '';
  if (expected.trim() && !error) {
    try {
      check = sameJson(out, JSON.parse(expected));
    } catch (e) {
      expError = `Output atteso: JSON non valido (${(e as Error).message})`;
    }
  }
  const verify = async () => {
    if (!api || !version) return;
    setBusy(true);
    try {
      const real = await runOnNiFi(api, version, dsl, spec, input);
      setNifi({ ok: true, text: JSON.stringify(real, null, 2), same: !error ? sameJson(real, out) : undefined });
    } catch (e) {
      setNifi({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="jolt-try">
      <div class="jolt-cols">
        <div>
          <div class="prop-name">Risultato {check === true ? <span class="ok">✓ uguale all'atteso</span> : check === false ? <span class="error">✗ diverso dall'atteso</span> : null}</div>
          {error ? <div class="error">{error}</div> : <pre class="mono jolt-out">{JSON.stringify(out, null, 2)}</pre>}
        </div>
        <div>
          <label class="field">
            <span>Output atteso (facoltativo, resta solo in StraNiFi)</span>
            <textarea spellcheck={false} class="mono" rows={8} value={expected} placeholder='{"b": 1}' onInput={(e) => setExpected(val(e))} />
          </label>
          {expError && <div class="error">{expError}</div>}
        </div>
      </div>
      {api && version && (
        <div class="row" style={{ marginTop: '6px' }}>
          <button class="btn small" disabled={busy} onClick={verify} title="Esegue la spec con il Jolt di questo NiFi (nessun flowfile, niente viene modificato)">
            {busy ? 'Verifico…' : 'Verifica con NiFi'}
          </button>
          {nifi && (
            <span class={nifi.ok ? (nifi.same === false ? 'error' : 'ok') : 'error'}>
              {!nifi.ok ? 'NiFi segnala un errore' : nifi.same === false ? 'NiFi dà un risultato diverso: fa fede NiFi' : nifi.same ? 'NiFi dà lo stesso risultato ✓' : 'Risultato di NiFi'}
            </span>
          )}
        </div>
      )}
      {nifi && (nifi.same === false || !nifi.ok || nifi.same === undefined) && <pre class="mono jolt-out">{nifi.text}</pre>}
    </div>
  );
}

export function JoltEditor({ node, def, edit, api, version }: EditorProps & { api?: NiFiApi; version?: string }) {
  const keys = joltKeys(def.propertyDescriptors);
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState('');
  const [embedded, setEmbedded] = useState(false);
  if (!keys.spec || !keys.dsl) return <div class="error">Non trovo le property Jolt in questa versione di NiFi.</div>;
  const dslDesc = descriptor(def, keys.dsl)!;
  const dsl = node.properties[keys.dsl] ?? dslDesc.defaultValue ?? 'jolt-transform-chain';
  const spec = node.properties[keys.spec] ?? '';
  const input = node.meta?.joltInput ?? '';
  const expected = node.meta?.joltExpected ?? '';
  let specError = '';
  if (spec.trim() && !spec.includes('${')) {
    try {
      const parsed = JSON.parse(spec);
      if (dsl === 'jolt-transform-chain' && !Array.isArray(parsed)) specError = 'Con "Chain" la spec deve essere un array di operazioni.';
    } catch (e) {
      specError = `JSON non valido: ${(e as Error).message}`;
    }
  }
  const link = playgroundLink({ dsl, spec, input, expected });
  const importLink = () => {
    const st = readPlaygroundLink(paste.trim());
    if (!st) {
      setPasteError('Non è un link del playground (deve contenere #s=…). Nel playground usa "Copy link".');
      return;
    }
    edit((n) => {
      setProp(n, keys.spec!, st.spec);
      if (st.dsl !== (n.properties[keys.dsl!] ?? dslDesc.defaultValue)) setProp(n, keys.dsl!, st.dsl);
      setMeta(n, 'joltInput', st.input ?? '');
      setMeta(n, 'joltExpected', st.expected ?? '');
    });
    setPaste('');
    setPasteError('');
  };
  return (
    <>
      <PropField desc={dslDesc} node={node} edit={edit} />
      <label class="field">
        <span>Specifica Jolt</span>
        <textarea spellcheck={false}
          class="mono"
          rows={10}
          value={spec}
          placeholder='[{"operation": "shift", "spec": {"a": "b"}}]'
          onInput={(e) => edit((n) => setProp(n, keys.spec!, val(e) || undefined))}
        />
      </label>
      {specError && <div class="error">{specError}</div>}
      <SampleBox node={node} edit={edit} metaKey="joltInput" label="JSON di input per le prove (resta solo in StraNiFi)" placeholder='{"a": 1}' />

      <h3>Prova</h3>
      <JoltTry dsl={dsl} spec={spec} input={input} expected={expected} setExpected={(v) => edit((n) => setMeta(n, 'joltExpected', v))} api={api} version={version} />

      <h3>Jolt playground</h3>
      <p class="muted" style={{ marginTop: 0 }}>
        In alternativa, prova la spec nel playground di jolt-guide (sito esterno: non usarlo con dati riservati). Quando sei soddisfatto, premi "Copy link" nel playground e incolla il link
        qui sotto: spec e input tornano in StraNiFi.
      </p>
      <div class="row" style={{ marginBottom: '8px' }}>
        <a class="btn" href={link} target="_blank" rel="noopener">
          Apri nel playground ↗
        </a>
        <button class="btn" onClick={() => setEmbedded(!embedded)}>
          {embedded ? 'Chiudi qui' : 'Apri qui sotto'}
        </button>
      </div>
      <div class="row">
        <input class="grow" type="text" placeholder={PLAYGROUND_URL + '#s=…'} value={paste} onInput={(e) => setPaste(val(e))} onKeyDown={(e) => e.key === 'Enter' && importLink()} />
        <button class="btn small" disabled={!paste.trim()} onClick={importLink}>
          Importa
        </button>
      </div>
      {pasteError && <div class="error">{pasteError}</div>}
      {embedded && <iframe class="playground" src={link} title="Jolt playground" />}
    </>
  );
}

// ---------------------------------------------------------------- EvaluateXPath / XQuery

export function XPathEditor({ node, def, edit }: EditorProps) {
  const toAttr = descriptor(def, 'Destination');
  return (
    <>
      <p class="muted" style={{ marginTop: 0 }}>
        Ogni riga estrae un valore dall'XML: il nome è l'attributo, il valore l'espressione (es. <code>/ordine/@id</code>).
      </p>
      {toAttr && <PropField desc={toAttr} node={node} edit={edit} />}
      <DynamicTable node={node} edit={edit} keys={dynamicKeys(node, def)} keyLabel="Attributo" valueLabel="Espressione" addLabel="+ Espressione" />
    </>
  );
}
