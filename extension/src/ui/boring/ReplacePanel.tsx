// Cerca e sostituisci nelle property di tutto il process group (sottogruppi e controller service compresi):
// risultati con il valore evidenziato, anteprima del nuovo valore, scelta di cosa cambiare e conferma.

import { useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { applyReplace, findInProperties, highlight, previewReplace, type ApplyResult, type FindResult, type PropQuery } from '../../model/replace.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { fetchSnapshot, fetchSubtreeServices } from '../../nifi/snapshot.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  groupId?: string;
}

const id = (m: { componentId: string; key: string }) => `${m.componentId}\u0000${m.key}`;

function Marked({ parts }: { parts: string[] }) {
  return (
    <>
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </>
  );
}

export function ReplacePanel({ api, adapter, groupId }: Props) {
  const [q, setQ] = useState<PropQuery>({ text: '', regex: false, caseSensitive: false, whole: false });
  const [replacement, setReplacement] = useState('');
  const [found, setFound] = useState<(FindResult & { query: PropQuery }) | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ApplyResult | null>(null);

  const search = async (query = q) => {
    if (!query.text) return;
    setBusy('Ricerca…');
    setError('');
    try {
      const gid = groupId ?? (await adapter.currentGroupId());
      const [snap, services] = await Promise.all([fetchSnapshot(api, gid), fetchSubtreeServices(api, gid)]);
      setFound({ ...findInProperties(snap, services, query), query });
      setOff(new Set());
    } catch (e) {
      setError(`Non riesco a leggere il flusso: ${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  const matches = found?.matches ?? [];
  // L'anteprima usa la ricerca fatta (non quella che si sta scrivendo), così i risultati restano coerenti.
  let preview: Map<string, string> = new Map();
  let previewError = '';
  if (found && !found.error) {
    try {
      preview = new Map(previewReplace(matches, found.query, replacement).map((r) => [id(r.match), r.after]));
    } catch (e) {
      previewError = (e as Error).message;
    }
  }
  const chosen = matches.filter((m) => !m.blocked && !off.has(id(m)) && preview.has(id(m)));
  const blocked = matches.filter((m) => m.blocked).length;
  const components = new Set(matches.map((m) => m.componentId)).size;

  const replace = async () => {
    if (!found || !chosen.length) return;
    if (!confirm(`Sostituire il valore di ${chosen.length} property in ${new Set(chosen.map((m) => m.componentId)).size} componenti?`)) return;
    setBusy('Scrittura su NiFi…');
    setResult(null);
    try {
      const res = await applyReplace(api, previewReplace(chosen, found.query, replacement), (n, t) => setBusy(`Scrittura su NiFi… ${n}/${t}`));
      setResult(res);
      await adapter.refreshCanvas();
      await search(found.query);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const set = (patch: Partial<PropQuery>) => setQ((x) => ({ ...x, ...patch }));
  const toggle = (k: string) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div class="repl">
      <div class="repl-form">
        <label class="field">
          <span>Cerca nelle property</span>
          <input
            type="text"
            class="mono"
            value={q.text}
            placeholder="es. db-old.local, /data/in, ordini_2025"
            onInput={(e) => set({ text: (e.target as HTMLInputElement).value })}
            onKeyDown={(e) => e.key === 'Enter' && search()}
          />
        </label>
        <label class="field">
          <span>{q.regex ? 'Sostituisci con ($1, $2… per i gruppi della regex)' : 'Sostituisci con'}</span>
          <input type="text" class="mono" value={replacement} placeholder="nuovo testo (vuoto = cancella)" onInput={(e) => setReplacement((e.target as HTMLInputElement).value)} />
        </label>
        <div class="row wrap">
          <label class="check">
            <input type="checkbox" checked={q.regex} onChange={(e) => set({ regex: (e.target as HTMLInputElement).checked })} /> Regex
          </label>
          <label class="check">
            <input type="checkbox" checked={q.caseSensitive} onChange={(e) => set({ caseSensitive: (e.target as HTMLInputElement).checked })} /> Maiuscole/minuscole
          </label>
          <label class="check">
            <input type="checkbox" checked={!!q.whole} onChange={(e) => set({ whole: (e.target as HTMLInputElement).checked })} /> Solo valore intero
          </label>
          <div class="grow" />
          <button class="btn" disabled={!!busy || !q.text} onClick={() => search()}>
            Cerca
          </button>
          <button class="btn primary" disabled={!!busy || !chosen.length} onClick={replace} title="Scrive i nuovi valori su NiFi, dopo una conferma">
            Sostituisci ({chosen.length})
          </button>
        </div>
      </div>
      {busy && <div class="muted">{busy}</div>}
      {error && <div class="error">{error}</div>}
      {found?.error && <div class="error">{found.error}</div>}
      {previewError && <div class="error">{previewError}</div>}
      {result && (
        <div class="repl-result">
          <div class={result.failed.length ? 'error' : 'ok'}>{result.done} property aggiornate.</div>
          {[...result.failed.map((f) => [f.name, f.error]), ...result.skipped.map((s) => [s.name, s.reason])].map(([name, why]) => (
            <div class="warn-text" key={name + why}>
              <span data-no-tr>{name}</span>: <span>{why}</span>
            </div>
          ))}
        </div>
      )}
      {found && !found.error && (
        <div class="muted repl-sum">
          <span>{matches.length ? `${matches.length} property in ${components} componenti.` : 'Nessuna property contiene il testo cercato.'}</span>{' '}
          {blocked > 0 && <span>{`${blocked} non modificabili adesso (processor in esecuzione o servizi attivi).`}</span>}{' '}
          {found.sensitiveSkipped > 0 && <span>{`${found.sensitiveSkipped} property sensibili non controllate (il valore non si vede).`}</span>}
        </div>
      )}
      {matches.length > 0 && (
        <table class="repl-table">
          <thead>
            <tr>
              <th />
              <th>Componente</th>
              <th>Property</th>
              <th>Valore</th>
            </tr>
          </thead>
          <tbody>
            {matches.map((m) => {
              const k = id(m);
              const after = preview.get(k);
              return (
                <tr key={k} class={m.blocked ? 'blocked' : off.has(k) ? 'off' : ''}>
                  <td>
                    <input type="checkbox" disabled={!!m.blocked || after === undefined} checked={!m.blocked && !off.has(k) && after !== undefined} onChange={() => toggle(k)} />
                  </td>
                  <td>
                    {m.kind === 'processor' ? (
                      <a class="link" title="Mostra il componente sul canvas di NiFi" onClick={() => adapter.showComponent(m.groupId, m.componentId)} data-no-tr>
                        {m.name}
                      </a>
                    ) : (
                      <span data-no-tr>{m.name}</span>
                    )}
                    <div class="muted">
                      {m.kind === 'service' ? 'servizio ' : ''}
                      <span data-no-tr>
                        {m.type} · {m.where}
                      </span>
                    </div>
                    {m.blocked && <div class="warn-text">{m.blocked}</div>}
                  </td>
                  <td class="mono">{m.label}</td>
                  <td class="mono repl-val" data-no-tr>
                    <div>
                      <Marked parts={highlight(m.value, found!.query)} />
                    </div>
                    {after !== undefined && <div class="repl-after">→ {after}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
