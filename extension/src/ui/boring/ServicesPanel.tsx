// Controller service: ogni property che ne vuole uno, a cosa è collegata, e l'editor dei servizi della bozza.

import { useState } from 'preact/hooks';
import {
  autoLink,
  detachService,
  draftProvides,
  linkSlot,
  newServiceNode,
  removeService,
  serviceNodeFromSnap,
  serviceSlots,
  slotTarget,
  type AutoLinkResult,
  type ServiceSlot,
} from '../../model/boring.ts';
import { isActive } from '../../model/life.ts';
import { serviceRef, type PropsHolder, type ServiceNode, type StructureDraft } from '../../model/structure.ts';
import type { Catalog, PropDesc } from '../../nifi/catalog.ts';
import type { SnapService } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';
import { DynamicTable, PropField, type EditProps } from '../life/fields.tsx';
import type { NiFiApi } from '../../nifi/api.ts';
import { ServiceAdd } from './ServiceAdd.tsx';

type Update = (fn: (d: StructureDraft) => void) => void;

export interface ServicesProps {
  api: NiFiApi;
  draft: StructureDraft;
  update: Update;
  catalog: Catalog;
  existing: SnapService[];
  /** Gruppo del flusso: i servizi definiti altrove vengono dai gruppi superiori. */
  home?: string;
  groupNames: Record<string, string>;
  selected?: string;
  setSelected: (uid: string | undefined) => void;
}

const val = (e: Event) => (e.target as HTMLInputElement).value;
const STATE_LABEL: Record<string, string> = { ENABLED: 'attivo', DISABLED: 'disattivato', ENABLING: 'in attivazione', DISABLING: 'in disattivazione' };

/** Tendina per scegliere il servizio di una property: della bozza, già su NiFi, o nuovo di un certo tipo. */
export function ServiceSelect({ slot, props }: { slot: Pick<ServiceSlot, 'owner' | 'ownerUid' | 'desc' | 'api' | 'value'>; props: ServicesProps }) {
  const { draft, update, catalog, existing } = props;
  const target = slotTarget(slot.value, draft, existing);
  const current =
    target.kind === 'draft' ? `draft:${target.service.uid}` : target.kind === 'existing' ? `nifi:${target.service.id}` : target.kind === 'unknown' ? `nifi:${target.id}` : '';
  const mine = draft.services.filter((s) => s.uid !== slot.ownerUid && draftProvides(s, slot.api, catalog));
  const bound = new Set(Object.values(draft.bindings));
  const theirs = existing.filter((s) => s.apis.includes(slot.api) && !bound.has(s.id));
  const impls = catalog.servicesProviding(slot.api);
  const onChange = (v: string) => {
    let select: string | undefined;
    update((d) => {
      if (!v) linkSlot(d, slot, undefined);
      else if (v.startsWith('draft:')) linkSlot(d, slot, serviceRef(v.slice(6)));
      else if (v.startsWith('nifi:')) linkSlot(d, slot, v.slice(5));
      else if (v.startsWith('new:')) {
        const def = catalog.service({ type: v.slice(4) });
        if (!def) return;
        const svc = newServiceNode(def, d);
        d.services.push(svc);
        linkSlot(d, slot, serviceRef(svc.uid));
        select = svc.uid;
      }
    });
    if (select) props.setSelected(select);
  };
  return (
    <select class={'grow' + (!current && slot.desc.required ? ' missing' : '')} value={current} onChange={(e) => onChange(val(e))}>
      <option value="">{slot.desc.required ? '— da scegliere —' : '— nessuno —'}</option>
      {mine.length > 0 && (
        <optgroup label="Nella bozza">
          {mine.map((s) => (
            <option key={s.uid} value={`draft:${s.uid}`}>
              {s.name} ({shortType(s.ref.type)})
            </option>
          ))}
        </optgroup>
      )}
      {(theirs.length > 0 || target.kind === 'unknown') && (
        <optgroup label="Già su NiFi">
          {theirs.map((s) => (
            <option key={s.id} value={`nifi:${s.id}`}>
              {s.name} ({shortType(s.type)}) · {STATE_LABEL[s.state] ?? s.state}
            </option>
          ))}
          {target.kind === 'unknown' && <option value={`nifi:${target.id}`}>servizio {target.id.slice(0, 8)}… (non visibile da qui)</option>}
        </optgroup>
      )}
      {impls.length > 0 && (
        <optgroup label="Crea nuovo">
          {impls.map((s) => (
            <option key={s.type} value={`new:${s.type}`}>
              + {s.shortName}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** Le property di un servizio della bozza. */
export function ServiceEditor({ svc, props }: { svc: ServiceNode; props: ServicesProps }) {
  const { draft, update, catalog, existing } = props;
  const [showOptional, setShowOptional] = useState(false);
  const def = catalog.service(svc.ref);
  const edit: EditProps = (fn) =>
    update((d) => {
      const s = d.services.find((x) => x.uid === svc.uid);
      if (s) fn(s);
    });
  const onNiFi = existing.find((s) => s.id === draft.bindings[`svc:${svc.uid}`]);
  const descs = def?.propertyDescriptors ?? [];
  const active = descs.filter((d) => isActive(d, svc.properties, descs) || svc.properties[d.name] !== undefined);
  const required = active.filter((d) => d.required && d.defaultValue === undefined);
  const optional = active.filter((d) => !required.includes(d));
  const known = new Set(descs.map((d) => d.name));
  const field = (d: PropDesc) =>
    d.typeProvidedByValue ? (
      <div class="prop" key={d.name}>
        <div class="prop-name" title={d.description}>
          {d.displayName}
          {d.required && <span class="req">*</span>}
        </div>
        <ServiceSelect slot={{ owner: 'service', ownerUid: svc.uid, desc: d, api: d.typeProvidedByValue.type, value: svc.properties[d.name] }} props={props} />
      </div>
    ) : (
      <PropField key={d.name} desc={d} node={svc} edit={edit} />
    );
  const users = serviceSlots(draft, catalog).filter((s) => {
    const t = slotTarget(s.value, draft, existing);
    return t.kind === 'draft' && t.service.uid === svc.uid;
  });
  return (
    <div class="svc-editor">
      <div class="row" style={{ marginBottom: '8px' }}>
        <input class="grow name-input left" type="text" value={svc.name} onInput={(e) => edit((s) => ((s as ServiceNode).name = val(e)))} />
        {svc.inherited !== undefined ? (
          <button
            class="btn small"
            title="Il servizio resta su NiFi com'è: le modifiche non ancora applicate si perdono"
            onClick={() => {
              update((d) => detachService(d, svc.uid));
              props.setSelected(undefined);
            }}
          >
            Togli dalla bozza
          </button>
        ) : (
          <button
            class="btn small danger"
            title={onNiFi ? 'Verrà eliminato anche da NiFi (se nessuno lo usa più)' : ''}
            onClick={() => {
              update((d) => removeService(d, svc.uid));
              props.setSelected(undefined);
            }}
          >
            Elimina
          </button>
        )}
      </div>
      <div class="muted">
        {def?.shortName ?? shortType(svc.ref.type)} {def ? `· ${def.bundle.artifact} ${def.bundle.version}` : '· non disponibile in questo NiFi'}
      </div>
      {svc.inherited !== undefined && (
        <div class="svc-state inherited">
          Definito nel gruppo superiore "{svc.inherited}": le modifiche valgono per tutti i flussi che lo usano.
        </div>
      )}
      {onNiFi ? (
        <div class={'svc-state ' + onNiFi.state.toLowerCase()}>
          Su NiFi: {STATE_LABEL[onNiFi.state] ?? onNiFi.state}
          {onNiFi.validationErrors.length > 0 && <div class="muted">{onNiFi.validationErrors[0]}</div>}
        </div>
      ) : (
        <div class="svc-state new">Verrà creato nel process group del flusso.</div>
      )}
      <label class="check">
        <input type="checkbox" checked={svc.enable} onChange={(e) => edit((s) => ((s as ServiceNode).enable = (e.target as HTMLInputElement).checked))} />
        Attivalo quando applichi (se NiFi lo considera valido)
      </label>
      {users.length > 0 && <div class="muted" style={{ marginBottom: '8px' }}>Usato da: {users.map((u) => `${u.ownerName} · ${u.desc.displayName}`).join(', ')}</div>}
      {def?.description && <div class="desc">{def.description}</div>}
      {required.length > 0 && <h3>Da compilare</h3>}
      {required.map(field)}
      {optional.length > 0 && (
        <h3 class="toggle" onClick={() => setShowOptional(!showOptional)}>
          {showOptional ? '▾' : '▸'} Facoltative e con default ({optional.length})
        </h3>
      )}
      {(showOptional ? optional : optional.filter((d) => svc.properties[d.name] !== undefined)).map(field)}
      {def?.supportsDynamicProperties && (
        <>
          <h3>Property dinamiche</h3>
          <DynamicTable
            node={svc as PropsHolder}
            edit={edit}
            keys={Object.keys(svc.properties).filter((k) => !known.has(k))}
            keyLabel="Nome"
            valueLabel="Valore"
            addLabel="Aggiungi"
          />
        </>
      )}
    </div>
  );
}

/** Servizi dei gruppi superiori: si possono portare nella bozza per modificarli. */
function InheritedList(props: ServicesProps) {
  const { draft, update, catalog, existing, home, groupNames } = props;
  const bound = new Set(Object.values(draft.bindings));
  const list = existing.filter((s) => s.groupId !== home && !bound.has(s.id));
  if (!list.length) return null;
  return (
    <>
      <h3>Dai gruppi superiori</h3>
      <div class="muted" style={{ marginBottom: '6px' }}>
        Servizi definiti più in alto e visibili dal flusso. "Modifica" li porta nella bozza: le modifiche vanno su NiFi con "Applica",
        ma non vengono mai creati né eliminati da qui.
      </div>
      {list.map((s) => (
        <div class="row inherited-row" key={s.id}>
          <span class="grow">
            {s.name} <span class="muted">({shortType(s.type)}) · {groupNames[s.groupId] ?? 'gruppo superiore'} · {STATE_LABEL[s.state] ?? s.state}</span>
          </span>
          <button
            class="btn small"
            onClick={() => {
              let uid = '';
              update((d) => {
                const node = serviceNodeFromSnap(d, s, catalog, groupNames[s.groupId] ?? 'superiore');
                d.services.push(node);
                uid = node.uid;
              });
              props.setSelected(uid);
            }}
          >
            Modifica
          </button>
        </div>
      ))}
    </>
  );
}

export function ServicesPanel(props: ServicesProps) {
  const { draft, update, catalog, existing, selected } = props;
  const [result, setResult] = useState<AutoLinkResult | null>(null);
  const slots = serviceSlots(draft, catalog).filter((s) => s.owner === 'processor');
  const missing = serviceSlots(draft, catalog).filter((s) => s.desc.required && slotTarget(s.value, draft, existing).kind === 'none');
  const svc = draft.services.find((s) => s.uid === selected);
  const byOwner = new Map<string, ServiceSlot[]>();
  for (const s of slots) byOwner.set(s.ownerUid, [...(byOwner.get(s.ownerUid) ?? []), s]);

  return (
    <div class="boring-grid">
      <div class="col">
        <div class="row" style={{ marginBottom: '10px' }}>
          <div class="grow muted">
            {missing.length
              ? `${missing.length} property obbligatorie senza servizio.`
              : slots.length
                ? 'Tutte le property obbligatorie hanno un servizio.'
                : 'Nessun processor della bozza usa controller service.'}
          </div>
          <button
            class="btn primary small"
            disabled={!missing.length}
            onClick={() => {
              let res: AutoLinkResult | undefined;
              update((d) => (res = autoLink(d, catalog, existing)));
              setResult(res!);
            }}
          >
            Collega in automatico
          </button>
        </div>
        {result && (
          <div class="box result">
            {result.created.length > 0 && <div>Creati: {result.created.join(', ')}.</div>}
            {result.linked.length > 0 && <div>Collegati: {result.linked.length}.</div>}
            {result.ambiguous.length > 0 && <div class="warn-text">Scegli tu (ci sono più servizi adatti): {result.ambiguous.join('; ')}.</div>}
            {!result.linked.length && !result.ambiguous.length && <div>Niente da collegare.</div>}
          </div>
        )}
        {[...byOwner.values()].map((list) => (
          <div class="slot-group" key={list[0].ownerUid}>
            <div class="slot-owner">{list[0].ownerName}</div>
            {list.map((slot) => {
              const t = slotTarget(slot.value, draft, existing);
              return (
                <div class="slot" key={slot.desc.name}>
                  <span class="slot-name" title={slot.desc.description}>
                    {slot.desc.displayName}
                    {slot.desc.required && <span class="req">*</span>}
                  </span>
                  <div class="row">
                    <ServiceSelect slot={slot} props={props} />
                    {t.kind === 'draft' && (
                      <button class={'btn small' + (selected === t.service.uid ? ' on' : '')} onClick={() => props.setSelected(t.service.uid)}>
                        Configura
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        <InheritedList {...props} />
        <h3>Servizi della bozza</h3>
        <ServiceAdd api={props.api} catalog={catalog} update={update} onAdded={(uid) => props.setSelected(uid)} />
        {draft.services.length > 0 && (
          <>
            <div class="chips">
              {draft.services.map((s) => (
                <button key={s.uid} class={'chip' + (s.uid === selected ? ' on' : '')} onClick={() => props.setSelected(s.uid)}>
                  {draft.bindings[`svc:${s.uid}`] ? <span class="nifi-dot" /> : <span class="new-dot" />} {s.name}
                  {s.inherited !== undefined ? ' ↑' : ''}
                  {(s.touched?.length ?? 0) > 0 ? ' *' : ''}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <div class="col">
        {svc ? (
          <ServiceEditor key={svc.uid} svc={svc} props={props} />
        ) : (
          <div class="muted hint">
            Scegli un servizio per ogni property a sinistra (o premi "Collega in automatico"), poi "Configura" per le sue
            property. I servizi nuovi vengono creati nel process group del flusso e attivati quando applichi.
          </div>
        )}
      </div>
    </div>
  );
}
