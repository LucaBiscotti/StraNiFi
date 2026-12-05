// Controller service a livello di controller (impostazioni di NiFi → Management Controller Services):
// li usano reporting task, registry client e regole di analisi, non i processor dei gruppi.
// Non fanno parte della bozza: ogni azione va subito su NiFi, dopo una conferma.

import { useEffect, useState } from 'preact/hooks';
import { isActive } from '../../model/life.ts';
import {
  createControllerService,
  deleteServiceNow,
  fetchControllerServices,
  switchServiceNow,
  updateServiceNow,
} from '../../model/services-admin.ts';
import type { PropsHolder } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog, PropDesc } from '../../nifi/catalog.ts';
import type { SnapService } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';
import { PropField, type EditProps } from '../life/fields.tsx';

const STATE_LABEL: Record<string, string> = { ENABLED: 'attivo', DISABLED: 'disattivato', ENABLING: 'in attivazione', DISABLING: 'in disattivazione' };
const val = (e: Event) => (e.target as HTMLInputElement).value;

function Editor({ svc, catalog, api, onSaved }: { svc: SnapService; catalog: Catalog; api: NiFiApi; onSaved: (msg: string) => void }) {
  const def = catalog.service({ type: svc.type, bundle: svc.bundle });
  const descs = def?.propertyDescriptors ?? [];
  const [name, setName] = useState(svc.name);
  const [holder, setHolder] = useState<PropsHolder>(() => ({
    properties: Object.fromEntries(Object.entries(svc.properties).filter(([, v]) => v !== null) as [string, string][]),
    touched: [],
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const edit: EditProps = (fn) =>
    setHolder((h) => {
      const next = { properties: { ...h.properties }, touched: [...(h.touched ?? [])] };
      fn(next);
      return next;
    });
  const active = descs.filter((d) => isActive(d, holder.properties, descs));
  const changed = (holder.touched?.length ?? 0) > 0 || name !== svc.name;
  const save = async () => {
    const what = svc.state === 'DISABLED' ? '' : '\nIl servizio è attivo: viene disattivato, aggiornato e riattivato.';
    if (!confirm(`Salvare le modifiche a "${svc.name}" su NiFi?${what}`)) return;
    setBusy(true);
    setError('');
    try {
      const properties: Record<string, string | null> = {};
      for (const k of holder.touched ?? []) properties[k] = holder.properties[k] ?? null;
      await updateServiceNow(api, svc.id, { name: name !== svc.name ? name : undefined, properties });
      onSaved(`"${name}" aggiornato.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="svc-editor">
      <div class="row" style={{ marginBottom: '8px' }}>
        <input class="grow name-input left" type="text" value={name} onInput={(e) => setName(val(e))} />
        <button class="btn small primary" disabled={!changed || busy} onClick={save}>
          {busy ? 'Salvo…' : 'Salva su NiFi'}
        </button>
      </div>
      <div class="muted">
        {def?.shortName ?? shortType(svc.type)} {def ? `· ${def.bundle.artifact} ${def.bundle.version}` : '· non disponibile in questo NiFi'}
      </div>
      <div class={'svc-state ' + svc.state.toLowerCase()}>
        Su NiFi: {STATE_LABEL[svc.state] ?? svc.state}
        {svc.validationErrors.length > 0 && <div class="muted">{svc.validationErrors[0]}</div>}
      </div>
      {error && <div class="error">{error}</div>}
      {svc.referencing.length > 0 && <div class="muted">Usato da: {svc.referencing.map((r) => r.name).join(', ')}</div>}
      {active.map((d: PropDesc) => (
        <PropField key={d.name} desc={d} node={holder} edit={edit} />
      ))}
    </div>
  );
}

export function ControllerPanel({ api, catalog }: { api: NiFiApi; catalog: Catalog }) {
  const [list, setList] = useState<SnapService[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [selected, setSelected] = useState<string | undefined>();
  const [newType, setNewType] = useState('');
  const load = async () => {
    try {
      setList(await fetchControllerServices(api));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, []);
  const act = async (what: string, fn: () => Promise<string | undefined | void>) => {
    setMsg('');
    try {
      const why = await fn();
      setMsg(why ? `${what}: ${why}` : `${what}: fatto.`);
    } catch (e) {
      setMsg(`${what}: ${(e as Error).message}`);
    }
    await load();
  };
  const svc = list?.find((s) => s.id === selected);
  return (
    <div class="boring-grid">
      <div class="col">
        <div class="muted" style={{ marginBottom: '8px' }}>
          Servizi del controller di NiFi (non di un process group): li usano reporting task, registry client e regole di analisi.
          Le modifiche qui vanno subito su NiFi, non passano dalla bozza.
        </div>
        {error && <div class="error">Non riesco a leggerli: {error}</div>}
        {msg && <div class="box result">{msg}</div>}
        <div class="ctrl-list">
          {list?.length === 0 && <div class="muted">Nessun servizio a livello di controller.</div>}
          {list?.map((s) => (
            <div class="row" key={s.id}>
              <button class={'chip' + (s.id === selected ? ' on' : '')} onClick={() => setSelected(s.id)}>
                {s.name}
              </button>
              <span class="grow muted">
                {shortType(s.type)} · {STATE_LABEL[s.state] ?? s.state}
              </span>
              {s.state === 'DISABLED' ? (
                <button class="btn small" onClick={() => act(`Attivo "${s.name}"`, () => switchServiceNow(api, s.id, true))}>
                  Attiva
                </button>
              ) : (
                <button class="btn small" onClick={() => act(`Disattivo "${s.name}"`, () => switchServiceNow(api, s.id, false))}>
                  Disattiva
                </button>
              )}
              <button
                class="btn small danger"
                onClick={() =>
                  confirm(`Eliminare "${s.name}" da NiFi?`) &&
                  act(`Elimino "${s.name}"`, async () => {
                    await deleteServiceNow(api, s.id);
                    if (selected === s.id) setSelected(undefined);
                  })
                }
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <h3>Nuovo servizio del controller</h3>
        <div class="row">
          <select class="grow" value={newType} onChange={(e) => setNewType(val(e))}>
            <option value="">— tipo —</option>
            {catalog.services.map((s) => (
              <option key={s.type + s.bundle.version} value={s.type}>
                {s.shortName}
              </option>
            ))}
          </select>
          <button
            class="btn small primary"
            disabled={!newType}
            onClick={() => {
              const def = catalog.service({ type: newType })!;
              act(`Creo "${def.shortName}"`, async () => {
                const id = await createControllerService(api, { type: def.type, bundle: def.bundle }, def.shortName);
                setSelected(id);
                setNewType('');
              });
            }}
          >
            Crea su NiFi
          </button>
        </div>
      </div>
      <div class="col">
        {svc ? (
          <Editor key={svc.id + svc.state} svc={svc} catalog={catalog} api={api} onSaved={(m) => act(m, async () => undefined)} />
        ) : (
          <div class="muted hint">Scegli un servizio a sinistra per vederne e modificarne le property.</div>
        )}
      </div>
    </div>
  );
}
