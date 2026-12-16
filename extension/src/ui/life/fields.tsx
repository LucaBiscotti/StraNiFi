// Campi della scheda Life: una property guidata dal suo descrittore, tabelle per le property dinamiche.

import { Fragment, type ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { propView } from '../../model/life.ts';
import { serviceRefUid, setProp, touchProps, type ProcessorNode, type PropsHolder } from '../../model/structure.ts';
import type { ProcDef, PropDesc } from '../../nifi/catalog.ts';
import { MASK } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';

export type EditNode = (fn: (n: ProcessorNode) => void) => void;
/** Modifica di qualcosa con property (processor o controller service). */
export type EditProps = (fn: (n: PropsHolder) => void) => void;

const val = (e: Event) => (e.target as HTMLInputElement).value;
const LONG = /spec|script|query|body|template|sql|schema|json|xml|text|expression|regex|pattern/i;

/** Prima frase della descrizione (le descrizioni di NiFi sono lunghe). */
const firstSentence = (s?: string) => {
  if (!s) return '';
  const m = s.match(/^.*?[.!?](\s|$)/);
  return (m ? m[0] : s).trim();
};

export function PropField({ desc, node, edit }: { desc: PropDesc; node: PropsHolder; edit: EditProps }) {
  const value = node.properties[desc.name];
  const touched = node.touched?.includes(desc.name);
  const set = (v: string | undefined) => edit((n) => setProp(n, desc.name, v === '' ? undefined : v));
  const el = desc.expressionLanguageScope && desc.expressionLanguageScope !== 'NONE';
  const reset =
    value !== undefined ? (
      <button class="btn small" title={desc.defaultValue !== undefined ? `Torna al default (${desc.defaultValue})` : 'Svuota'} onClick={() => set(undefined)}>
        ↺
      </button>
    ) : null;

  let input;
  if (desc.allowableValues?.length) {
    input = (
      <select class="grow" value={value ?? ''} onChange={(e) => set(val(e))}>
        <option value="">
          {desc.defaultValue !== undefined
            ? `(default: ${desc.allowableValues.find((a) => a.value === desc.defaultValue)?.displayName ?? desc.defaultValue})`
            : '(non impostata)'}
        </option>
        {desc.allowableValues.map((a) => (
          <option value={a.value} key={a.value} title={a.description}>
            {a.displayName ?? a.value}
          </option>
        ))}
      </select>
    );
  } else if (desc.sensitive) {
    input = (
      <input
        class="grow"
        type="password"
        value={value === MASK ? '' : (value ?? '')}
        placeholder={value === MASK ? 'già impostata (nascosta): scrivi per cambiarla' : 'valore sensibile'}
        onInput={(e) => set(val(e))}
      />
    );
  } else if (LONG.test(desc.name) || LONG.test(desc.displayName) || (value ?? '').includes('\n')) {
    input = (
      <textarea spellcheck={false}
        class="grow mono"
        rows={Math.min(10, Math.max(2, (value ?? '').split('\n').length))}
        value={value ?? ''}
        placeholder={desc.defaultValue !== undefined ? `default: ${desc.defaultValue}` : ''}
        onInput={(e) => set(val(e))}
      />
    );
  } else {
    input = (
      <input
        class="grow"
        type="text"
        value={value ?? ''}
        placeholder={desc.defaultValue !== undefined ? `default: ${desc.defaultValue}` : ''}
        onInput={(e) => set(val(e))}
      />
    );
  }

  return (
    <div class={'prop' + (touched ? ' touched' : '')}>
      <div class="prop-name" title={desc.description}>
        {desc.displayName}
        {desc.required && <span class="req">*</span>}
        {el && (
          <span class="el" title="Accetta Expression Language">
            EL
          </span>
        )}
        {touched && <span class="mod"> · modificata</span>}
      </div>
      <div class="row">
        {input}
        {reset}
      </div>
      {desc.description && <div class="prop-help">{firstSentence(desc.description)}</div>}
    </div>
  );
}

/** Tabella chiave/valore per le property dinamiche (header HTTP, attributi, percorsi...). */
export function DynamicTable({
  node,
  edit,
  keys,
  keyLabel,
  valueLabel,
  addLabel,
  renderValue,
  onAdded,
}: {
  node: PropsHolder;
  edit: EditProps;
  keys: string[];
  keyLabel: string;
  valueLabel: string;
  addLabel: string;
  renderValue?: (key: string, value: string, set: (v: string) => void) => preact.ComponentChildren;
  onAdded?: (key: string) => void;
}) {
  const [newKey, setNewKey] = useState('');
  const rename = (from: string, to: string) =>
    edit((n) => {
      to = to.trim();
      if (!to || to === from || to in n.properties) return;
      // Preserva l'ordine: ricostruisco l'oggetto.
      n.properties = Object.fromEntries(Object.entries(n.properties).map(([k, v]) => [k === from ? to : k, v]));
      touchProps(n, from, to);
    });
  const add = () => {
    const k = newKey.trim();
    if (!k || k in node.properties) return;
    edit((n) => setProp(n, k, ''));
    setNewKey('');
    onAdded?.(k);
  };
  return (
    <div class="dyn">
      <div class="dyn-head">
        <span>{keyLabel}</span>
        <span>{valueLabel}</span>
      </div>
      {keys.map((k) => {
        const v = node.properties[k] ?? '';
        const set = (x: string) => edit((n) => setProp(n, k, x));
        return (
          <div class="dyn-row" key={k}>
            <input type="text" value={k} onChange={(e) => rename(k, val(e))} />
            <div class="row">
              {renderValue ? renderValue(k, v, set) : <input class="grow" type="text" value={v} onInput={(e) => set(val(e))} />}
              <button class="btn small danger" title="Rimuovi" onClick={() => edit((n) => setProp(n, k, undefined))}>
                ✕
              </button>
            </div>
          </div>
        );
      })}
      <div class="row" style={{ marginTop: '6px' }}>
        <input
          class="grow"
          type="text"
          placeholder={keyLabel.toLowerCase()}
          value={newKey}
          onInput={(e) => setNewKey(val(e))}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button class="btn small" onClick={add}>
          {addLabel}
        </button>
      </div>
    </div>
  );
}

/** Tutte le property del processor: obbligatorie, facoltative (richiudibili), servizi, dinamiche. */
export function PropertyForm({
  node,
  def,
  edit,
  dynamicElsewhere,
  renderService,
}: {
  node: ProcessorNode;
  def: ProcDef | undefined;
  edit: EditNode;
  /** Property di tipo controller service: chi la mostra (Life la rende modificabile). */
  renderService?: (d: PropDesc) => ComponentChildren;
  /** Le property dinamiche hanno un editor dedicato (nome della scheda). */
  dynamicElsewhere?: string;
}) {
  const [showOptional, setShowOptional] = useState(false);
  if (!def) {
    return (
      <>
        <div class="error">
          Il tipo {shortType(node.ref.type)} non è disponibile in questo NiFi: posso mostrare solo le property già impostate.
        </div>
        <DynamicTable node={node} edit={edit} keys={Object.keys(node.properties)} keyLabel="Property" valueLabel="Valore" addLabel="Aggiungi" />
      </>
    );
  }
  const view = propView(def.propertyDescriptors, node);
  const setOptional = view.optional.filter((d) => node.properties[d.name] !== undefined).length;
  return (
    <>
      {view.required.length > 0 && (
        <>
          <h3>{view.required.some((d) => !d.required || d.defaultValue !== undefined) ? 'Principali' : 'Da compilare'}</h3>
          {view.required.map((d) => (
            <PropField key={d.name} desc={d} node={node} edit={edit} />
          ))}
        </>
      )}
      {view.optional.length > 0 && (
        <>
          <h3 class="toggle" onClick={() => setShowOptional(!showOptional)}>
            {showOptional ? '▾' : '▸'} Facoltative e con default ({view.optional.length}
            {setOptional ? `, ${setOptional} cambiate` : ''})
          </h3>
          {(showOptional ? view.optional : view.optional.filter((d) => node.properties[d.name] !== undefined)).map((d) => (
            <PropField key={d.name} desc={d} node={node} edit={edit} />
          ))}
        </>
      )}
      {view.services.length > 0 && (
        <>
          <h3>Controller service</h3>
          {view.services.map((d) =>
            renderService ? (
              <Fragment key={d.name}>{renderService(d)}</Fragment>
            ) : (
            <div class="prop" key={d.name}>
              <div class="prop-name" title={d.description}>
                {d.displayName}
                {d.required && <span class="req">*</span>}
              </div>
              <div class="muted">
                {serviceRefUid(node.properties[d.name])
                  ? 'Collegato a un servizio della bozza: si configura in Boring stuff.'
                  : node.properties[d.name]
                    ? `Collegato a un servizio esistente (${node.properties[d.name].slice(0, 8)}…).`
                    : `Serve un ${d.typeProvidedByValue!.type.split('.').pop()}: lo crea e collega Boring stuff.`}
              </div>
            </div>
            ),
          )}
        </>
      )}
      {def.supportsDynamicProperties && (
        <>
          <h3>Property dinamiche</h3>
          {dynamicElsewhere ? (
            <div class="muted">Si gestiscono nella scheda "{dynamicElsewhere}".</div>
          ) : (
            <DynamicTable
              node={node}
              edit={edit}
              keys={view.dynamic.map(([k]) => k)}
              keyLabel="Nome"
              valueLabel="Valore"
              addLabel="Aggiungi"
            />
          )}
        </>
      )}
    </>
  );
}
