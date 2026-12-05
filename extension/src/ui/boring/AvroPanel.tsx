// Schema Avro da un payload di esempio, da usare in un reader/writer o in un AvroSchemaRegistry.

import { useEffect, useMemo, useState } from 'preact/hooks';
import { inferAvro, avroName } from '../../model/avro.ts';
import { paramRef } from '../../model/boring.ts';
import { setProp, type ServiceNode, type StructureDraft } from '../../model/structure.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import { shortType } from '../../nifi/types.ts';

type Update = (fn: (d: StructureDraft) => void) => void;

const val = (e: Event) => (e.target as HTMLInputElement).value;

/** Dove si può mettere uno schema: reader/writer con "Schema Text" o un AvroSchemaRegistry. */
function schemaTargets(draft: StructureDraft, catalog: Catalog) {
  return draft.services
    .map((s) => {
      const descs = catalog.service(s.ref)?.propertyDescriptors ?? [];
      const text = descs.find((d) => d.displayName === 'Schema Text');
      const strategy = descs.find((d) => d.displayName === 'Schema Access Strategy');
      const registry = shortType(s.ref.type) === 'AvroSchemaRegistry';
      return { s, text: text?.name, strategy: strategy?.name, registry };
    })
    .filter((t) => (t.text && t.strategy) || t.registry);
}

export function AvroPanel({ draft, update, catalog }: { draft: StructureDraft; update: Update; catalog: Catalog }) {
  const [sample, setSample] = useState(() => sessionStorage.getItem('stranifi:avro-sample') ?? '');
  const [name, setName] = useState('Record');
  const [namespace, setNamespace] = useState('');
  const [edited, setEdited] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [paramName, setParamName] = useState('');
  useEffect(() => sessionStorage.setItem('stranifi:avro-sample', sample), [sample]);

  const result = useMemo(() => (sample.trim() ? inferAvro(sample, name || 'Record', namespace.trim()) : undefined), [sample, name, namespace]);
  useEffect(() => setEdited(null), [result]);
  const schema = edited ?? (result && !('error' in result) ? result.text : '');
  let schemaError = '';
  if (schema)
    try {
      JSON.parse(schema);
    } catch (e) {
      schemaError = `Lo schema non è JSON valido: ${(e as Error).message}`;
    }
  const targets = schemaTargets(draft, catalog);
  const pName = paramName.trim() || `schema.${avroName(name || 'record').toLowerCase()}`;
  const ok = !!schema && !schemaError;

  const saveParam = () => {
    update((d) => {
      const p = d.parameters.params.find((x) => x.name === pName);
      if (p) {
        p.value = schema;
        p.touched = true;
      } else d.parameters.params.push({ name: pName, value: schema, sensitive: false, description: 'Schema Avro generato da StraNiFi', touched: true });
      d.parameters.removed = d.parameters.removed.filter((r) => r !== pName);
    });
    setMessage(`Salvato nel parametro #{${pName}}.`);
  };
  const useIn = (uid: string, asParam: boolean) => {
    const value = asParam ? paramRef(pName) : schema;
    if (asParam) saveParam();
    update((d) => {
      const s = d.services.find((x) => x.uid === uid) as ServiceNode | undefined;
      const t = schemaTargets(d, catalog).find((x) => x.s.uid === uid);
      if (!s || !t) return;
      if (t.registry) setProp(s, avroName(name || 'record'), value);
      else {
        setProp(s, t.strategy!, 'schema-text-property');
        setProp(s, t.text!, value);
      }
    });
    const t = targets.find((x) => x.s.uid === uid)!;
    setMessage(
      t.registry
        ? `Aggiunto a ${t.s.name} come schema "${avroName(name || 'record')}".`
        : `${t.s.name} ora usa questo schema (Schema Access Strategy = Schema Text).`,
    );
  };

  return (
    <div class="boring-grid">
      <div class="col">
        <h3>Esempio</h3>
        <p class="muted" style={{ marginTop: 0 }}>Incolla un JSON (anche un array o un record per riga) o un CSV con intestazione.</p>
        <textarea spellcheck={false} class="mono" rows={14} value={sample} placeholder='[{"id": 1, "cliente": {"nome": "Ada"}, "righe": [{"sku": "A1", "qty": 2}]}]' onInput={(e) => setSample(val(e))} />
        <div class="row" style={{ marginTop: '8px' }}>
          <label class="field grow">
            <span>Nome del record</span>
            <input type="text" value={name} onInput={(e) => setName(val(e))} />
          </label>
          <label class="field grow">
            <span>Namespace (facoltativo)</span>
            <input type="text" value={namespace} placeholder="it.azienda.ordini" onInput={(e) => setNamespace(val(e))} />
          </label>
        </div>
        {result && 'error' in result && <div class="error">{result.error}</div>}
        {result && !('error' in result) && result.warnings.length > 0 && (
          <div class="validation">
            <ul>
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div class="col">
        <h3>Schema Avro</h3>
        <textarea spellcheck={false} class="mono" rows={16} value={schema} placeholder="Lo schema compare qui (puoi ritoccarlo)." onInput={(e) => setEdited(val(e))} />
        {schemaError && <div class="error">{schemaError}</div>}
        <div class="row" style={{ marginTop: '8px' }}>
          <button class="btn small" disabled={!ok} onClick={() => navigator.clipboard.writeText(schema).then(() => setMessage('Copiato.'))}>
            Copia
          </button>
          <input class="grow" type="text" value={paramName} placeholder={pName} onInput={(e) => setParamName(val(e))} />
          <button class="btn small" disabled={!ok} onClick={saveParam}>
            Salva come parametro
          </button>
        </div>
        <h3>Usalo in un servizio</h3>
        {!targets.length && (
          <div class="muted">Nessun reader/writer o AvroSchemaRegistry nella bozza: aggiungili da "Controller service".</div>
        )}
        {targets.map((t) => (
          <div class="row cand" key={t.s.uid}>
            <div class="grow">
              <b>{t.s.name}</b> <span class="muted">{shortType(t.s.ref.type)}</span>
            </div>
            <button class="btn small" disabled={!ok} onClick={() => useIn(t.s.uid, false)}>
              Usa lo schema
            </button>
            <button class="btn small" disabled={!ok} onClick={() => useIn(t.s.uid, true)} title={`Salva nel parametro #{${pName}} e usa quello`}>
              Usa via parametro
            </button>
          </div>
        ))}
        {message && <div class="ok small-msg" style={{ marginTop: '8px' }}>{message}</div>}
      </div>
    </div>
  );
}
