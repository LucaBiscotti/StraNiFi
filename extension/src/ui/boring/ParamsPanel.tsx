// Parametri: il parameter context del flusso, i suoi parametri e le property da trasformare in parametri.

import { useState } from 'preact/hooks';
import { paramUsages, parametrize, removeParam, suggestParamName } from '../../model/boring.ts';
import { processorsInOrder, serviceRefUid, type PropsHolder, type StructureDraft } from '../../model/structure.ts';
import type { Catalog, PropDesc } from '../../nifi/catalog.ts';
import { MASK, type SnapParamContext } from '../../nifi/snapshot.ts';

type Update = (fn: (d: StructureDraft) => void) => void;

const val = (e: Event) => (e.target as HTMLInputElement).value;

interface Candidate {
  owner: string;
  ownerUid: string;
  kind: 'processor' | 'service';
  desc?: PropDesc;
  key: string;
  value: string;
}

export function ParamsPanel({ draft, update, catalog, groupContext }: { draft: StructureDraft; update: Update; catalog: Catalog; groupContext?: SnapParamContext }) {
  const [filter, setFilter] = useState('');
  const [newName, setNewName] = useState('');
  const P = draft.parameters;
  const usages = paramUsages(draft, catalog);
  const onNiFi = new Set((groupContext?.params ?? []).map((p) => p.name));
  const editParam = (name: string, fn: (p: (typeof P.params)[number]) => void) =>
    update((d) => {
      const p = d.parameters.params.find((x) => x.name === name);
      if (p) {
        fn(p);
        p.touched = true;
      }
    });

  // Property con un valore "da parametrizzare": non vuote, non già parametri, non servizi.
  const candidates: Candidate[] = [];
  const scan = (owner: string, ownerUid: string, kind: Candidate['kind'], h: PropsHolder, descs: PropDesc[]) => {
    for (const [k, v] of Object.entries(h.properties)) {
      const desc = descs.find((d) => d.name === k);
      if (!v || v.includes('#{') || serviceRefUid(v) || desc?.typeProvidedByValue) continue;
      candidates.push({ owner, ownerUid, kind, desc, key: k, value: v });
    }
  };
  for (const p of processorsInOrder(draft)) scan(p.name, p.uid, 'processor', p, catalog.processor(p.ref)?.propertyDescriptors ?? []);
  for (const s of draft.services) scan(s.name, s.uid, 'service', s, catalog.service(s.ref)?.propertyDescriptors ?? []);
  const q = filter.trim().toLowerCase();
  const shown = candidates.filter((c) => !q || `${c.owner} ${c.desc?.displayName ?? c.key} ${c.value}`.toLowerCase().includes(q));

  const toParam = (c: Candidate) =>
    update((d) => {
      const holder: PropsHolder | undefined =
        c.kind === 'processor' ? processorsInOrder(d).find((p) => p.uid === c.ownerUid) : d.services.find((s) => s.uid === c.ownerUid);
      if (!holder) return;
      const name = suggestParamName(c.owner, c.desc?.displayName ?? c.key, d.parameters.params.map((p) => p.name));
      parametrize(d, holder, c.key, name, !!c.desc?.sensitive);
    });

  const add = () => {
    const name = newName.trim();
    if (!name || P.params.some((p) => p.name === name)) return;
    update((d) => {
      d.parameters.params.push({ name, value: '', sensitive: false, touched: true });
      d.parameters.removed = d.parameters.removed.filter((r) => r !== name);
    });
    setNewName('');
  };

  return (
    <div class="boring-grid">
      <div class="col">
        <h3>Parameter context</h3>
        {draft.bindings.params || groupContext ? (
          <div class="box linked">
            Il flusso usa il contesto <b>{groupContext?.name ?? P.contextName}</b>: le modifiche ai parametri vanno lì (NiFi ferma e
            riavvia da solo i componenti che li usano).
          </div>
        ) : (
          <label class="field">
            <span>Nome del contesto (creato quando applichi e assegnato al process group; se esiste già con questo nome, viene riusato)</span>
            <input type="text" value={P.contextName} placeholder={`${draft.name} parametri`} onInput={(e) => update((d) => (d.parameters.contextName = val(e)))} />
          </label>
        )}

        <h3>Parametri</h3>
        {!P.params.length && <div class="muted">Nessun parametro. Aggiungine uno o trasforma una property qui a destra.</div>}
        {P.params.map((p) => {
          const exists = onNiFi.has(p.name);
          const used = usages.get(p.name) ?? [];
          return (
            <div class="param" key={p.name}>
              <div class="row">
                <code class="pname">#{'{'}{p.name}{'}'}</code>
                <span class="grow muted">{used.length ? `usato da ${used.join(', ')}` : 'non usato'}</span>
                {p.touched && <span class="chg" title="Da applicare" />}
                <button class="btn small danger" title="Togli (anche da NiFi)" onClick={() => update((d) => removeParam(d, p.name))}>
                  ✕
                </button>
              </div>
              <div class="row">
                <input
                  class="grow"
                  type={p.sensitive ? 'password' : 'text'}
                  value={p.value === MASK ? '' : p.value}
                  placeholder={p.sensitive ? (exists ? 'impostato (nascosto): scrivi per cambiarlo' : 'valore sensibile') : 'valore'}
                  onInput={(e) => editParam(p.name, (x) => (x.value = val(e)))}
                />
                <label class="check" style={{ margin: 0 }} title={exists ? 'NiFi non permette di cambiarlo dopo la creazione' : ''}>
                  <input type="checkbox" disabled={exists} checked={p.sensitive} onChange={(e) => editParam(p.name, (x) => (x.sensitive = (e.target as HTMLInputElement).checked))} />
                  sensibile
                </label>
              </div>
              <input
                type="text"
                class="pdesc"
                value={p.description ?? ''}
                placeholder="descrizione (facoltativa)"
                onInput={(e) => editParam(p.name, (x) => (x.description = val(e) || undefined))}
              />
            </div>
          );
        })}
        <div class="row" style={{ marginTop: '8px' }}>
          <input class="grow" type="text" placeholder="nome del nuovo parametro (es. api.url)" value={newName} onInput={(e) => setNewName(val(e))} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <button class="btn small" onClick={add}>
            + Parametro
          </button>
        </div>
        {P.removed.length > 0 && <div class="muted" style={{ marginTop: '6px' }}>Da togliere su NiFi: {P.removed.join(', ')}</div>}
      </div>
      <div class="col">
        <h3>Trasforma una property in parametro</h3>
        <p class="muted" style={{ marginTop: 0 }}>
          Il valore passa nel parametro e la property diventa <code>#{'{nome}'}</code>: lo cambi in un posto solo, anche tra ambienti
          diversi. Le property sensibili diventano parametri sensibili (il valore va reinserito).
        </p>
        <input type="text" placeholder="filtra…" value={filter} onInput={(e) => setFilter(val(e))} style={{ marginBottom: '8px' }} />
        <div class="cands">
          {!shown.length && <div class="muted">Nessuna property con un valore da parametrizzare.</div>}
          {shown.slice(0, 200).map((c) => (
            <div class="cand" key={c.ownerUid + c.key}>
              <div class="grow">
                <b>{c.owner}</b> · {c.desc?.displayName ?? c.key}
                <div class="muted mono">{c.desc?.sensitive ? '(sensibile)' : c.value.length > 80 ? c.value.slice(0, 77) + '…' : c.value}</div>
              </div>
              <button class="btn small" onClick={() => toParam(c)}>
                → parametro
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
