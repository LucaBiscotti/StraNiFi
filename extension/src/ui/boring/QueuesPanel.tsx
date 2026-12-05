// Code: impostazioni generali (back pressure, priorità, scadenza, bilanciamento) ed eccezioni per connessione.

import { useState } from 'preact/hooks';
import { PRIORITIZERS, queueFor } from '../../model/boring.ts';
import { connKey, type Plan } from '../../model/compile.ts';
import type { Compression, LoadBalance, QueueSettings, StructureDraft } from '../../model/structure.ts';
import type { SnapConnection } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';

type Update = (fn: (d: StructureDraft) => void) => void;

const val = (e: Event) => (e.target as HTMLInputElement).value;

const LB: { v: LoadBalance; label: string }[] = [
  { v: 'DO_NOT_LOAD_BALANCE', label: 'Nessuno' },
  { v: 'ROUND_ROBIN', label: 'Round robin (a turno sui nodi)' },
  { v: 'PARTITION_BY_ATTRIBUTE', label: 'Per attributo (stesso valore, stesso nodo)' },
  { v: 'SINGLE_NODE', label: 'Tutto su un nodo' },
];
const COMP: { v: Compression; label: string }[] = [
  { v: 'DO_NOT_COMPRESS', label: 'Nessuna' },
  { v: 'COMPRESS_ATTRIBUTES_ONLY', label: 'Solo attributi' },
  { v: 'COMPRESS_ATTRIBUTES_AND_CONTENT', label: 'Attributi e contenuto' },
];

function QueueForm({ value, onChange, inherit }: { value: QueueSettings; onChange: (q: QueueSettings) => void; inherit: string }) {
  const set = <K extends keyof QueueSettings>(k: K, v: QueueSettings[K] | undefined) => {
    const next = { ...value };
    if (v === undefined || (v as any) === '') delete next[k];
    else next[k] = v;
    onChange(next);
  };
  const prios = value.prioritizers;
  return (
    <div class="qform">
      <label class="field">
        <span>Back pressure: flowfile in coda</span>
        <input type="number" min={0} value={value.objectThreshold ?? ''} placeholder={inherit === 'NiFi' ? '10000' : inherit} onInput={(e) => set('objectThreshold', val(e) === '' ? undefined : Math.max(0, Math.floor(+val(e))))} />
      </label>
      <label class="field">
        <span>Back pressure: dimensione</span>
        <input type="text" value={value.sizeThreshold ?? ''} placeholder={inherit === 'NiFi' ? '1 GB' : inherit} onInput={(e) => set('sizeThreshold', val(e).trim() || undefined)} />
      </label>
      <label class="field">
        <span>Scadenza dei flowfile (0 sec = mai)</span>
        <input type="text" value={value.expiration ?? ''} placeholder={inherit === 'NiFi' ? '0 sec' : inherit} onInput={(e) => set('expiration', val(e).trim() || undefined)} />
      </label>
      <div class="field">
        <span>Priorità (nell'ordine indicato)</span>
        <div class="prios">
          {PRIORITIZERS.map((p) => {
            const i = prios?.indexOf(p.type) ?? -1;
            return (
              <label key={p.type} class={'check' + (i >= 0 ? ' on' : '')}>
                <input
                  type="checkbox"
                  checked={i >= 0}
                  onChange={() => {
                    const cur = prios ?? [];
                    const next = i >= 0 ? cur.filter((x) => x !== p.type) : [...cur, p.type];
                    set('prioritizers', next.length ? next : undefined);
                  }}
                />
                {i >= 0 && <span class="ord">{i + 1}</span>} {p.label}
              </label>
            );
          })}
        </div>
      </div>
      <label class="field">
        <span>Bilanciamento nel cluster</span>
        <select value={value.loadBalance ?? ''} onChange={(e) => set('loadBalance', (val(e) || undefined) as LoadBalance | undefined)}>
          <option value="">come {inherit}</option>
          {LB.map((o) => (
            <option key={o.v} value={o.v}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {value.loadBalance === 'PARTITION_BY_ATTRIBUTE' && (
        <label class="field">
          <span>Attributo di partizione</span>
          <input type="text" value={value.partitionAttribute ?? ''} placeholder="es. cliente.id" onInput={(e) => set('partitionAttribute', val(e).trim() || undefined)} />
        </label>
      )}
      {value.loadBalance && value.loadBalance !== 'DO_NOT_LOAD_BALANCE' && (
        <label class="field">
          <span>Compressione durante il bilanciamento</span>
          <select value={value.compression ?? ''} onChange={(e) => set('compression', (val(e) || undefined) as Compression | undefined)}>
            <option value="">come {inherit}</option>
            {COMP.map((o) => (
              <option key={o.v} value={o.v}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

function summary(q: QueueSettings | SnapConnection['settings']): string {
  const parts: string[] = [];
  if (q.objectThreshold !== undefined) parts.push(`${q.objectThreshold} ff`);
  if (q.sizeThreshold !== undefined) parts.push(q.sizeThreshold);
  if (q.expiration !== undefined && q.expiration !== '0 sec') parts.push(`scade ${q.expiration}`);
  if (q.prioritizers?.length) parts.push(q.prioritizers.map((p) => shortType(p).replace('Prioritizer', '')).join(' > '));
  if (q.loadBalance && q.loadBalance !== 'DO_NOT_LOAD_BALANCE') parts.push(q.loadBalance.toLowerCase().replace(/_/g, ' '));
  return parts.join(' · ');
}

export function QueuesPanel({
  draft,
  update,
  plan,
  current,
}: {
  draft: StructureDraft;
  update: Update;
  plan: Plan;
  /** Connessioni attuali su NiFi, per id. */
  current: Map<string, SnapConnection>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const comp = new Map(plan.components.map((c) => [c.key, c]));
  const label = (key: string) => {
    const c = comp.get(key);
    return !c ? key : c.kind === 'funnel' ? 'funnel' : c.kind === 'input-port' ? 'ingresso' : c.kind === 'output-port' ? 'uscita' : c.name;
  };
  return (
    <div class="boring-grid">
      <div class="col">
        <h3>Per tutte le code del flusso</h3>
        <p class="muted" style={{ marginTop: 0 }}>
          I campi vuoti restano come sono su NiFi. Il bilanciamento conta solo in un cluster.
        </p>
        <QueueForm value={draft.queues.defaults} inherit="NiFi" onChange={(q) => update((d) => (d.queues.defaults = q))} />
      </div>
      <div class="col">
        <h3>Eccezioni per singola coda ({plan.connections.length})</h3>
        {plan.connections.map((p) => {
          const key = connKey(p);
          const own = draft.queues.overrides[key];
          const nifi = current.get(draft.bindings[key] ?? '');
          const want = summary(queueFor(draft, key));
          return (
            <div class={'queue' + (open === key ? ' open' : '')} key={key}>
              <div class="row" onClick={() => setOpen(open === key ? null : key)}>
                <span class="grow">
                  {label(p.from)} → {label(p.to)} <span class="muted">{p.rels.join(', ')}</span>
                </span>
                {own && Object.keys(own).length > 0 && <span class="tag-own">eccezione</span>}
                <span class="muted">{open === key ? '▾' : '▸'}</span>
              </div>
              <div class="muted qsum">
                {nifi ? `ora: ${summary(nifi.settings)}` : 'nuova'}
                {want ? ` · voluto: ${want}` : ''}
              </div>
              {open === key && (
                <>
                  <QueueForm
                    value={own ?? {}}
                    inherit="generale"
                    onChange={(q) =>
                      update((d) => {
                        if (Object.keys(q).length) d.queues.overrides[key] = q;
                        else delete d.queues.overrides[key];
                      })
                    }
                  />
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
