// Cerca flowfile: query di provenance per UUID, filename o attributo indicizzato, poi la linea di vita del flowfile
// (eventi in ordine, componenti, attributi cambiati) con apertura del contenuto e confronto prima/dopo.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  bytesToText,
  contentRef,
  diffHunks,
  flowFilesIn,
  fmtWait,
  guessField,
  lifeline,
  lineDiff,
  pathOf,
  viewerUrl,
  type DiffLine,
  type LifeStep,
  type ProvEvent,
  type SearchField,
} from '../../model/provenance.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { fetchEvent, fetchEventContent, fetchSearchFields, searchProvenance } from '../../nifi/provenance.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
}

/** Oltre questa dimensione il confronto non scarica il contenuto (si apre nel visualizzatore). */
const MAX_COMPARE_BYTES = 5 * 1024 * 1024;

const fmtSize = (n?: number) => (n === undefined ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function FlowFilePanel({ api, adapter, info }: Props) {
  const [fields, setFields] = useState<SearchField[]>([]);
  const [field, setField] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [events, setEvents] = useState<ProvEvent[] | null>(null);
  const [uuid, setUuid] = useState<string | undefined>();
  const [history, setHistory] = useState<string[]>([]);
  const abort = useRef({ aborted: false });

  useEffect(() => {
    fetchSearchFields(api).then(setFields, (e) => setError(`Non riesco a leggere i campi di ricerca della provenance: ${(e as Error).message}`));
    return () => void (abort.current.aborted = true);
  }, []);

  const search = async (v = value, f?: string) => {
    const text = v.trim();
    if (!text) return;
    const fid = f ?? (field || guessField(text, fields));
    if (!fid) return;
    abort.current = { aborted: false };
    setBusy(true);
    setError('');
    setNotes([]);
    setEvents(null);
    setUuid(undefined);
    try {
      const res = await searchProvenance(api, { field: fid, value: text, signal: abort.current });
      if (abort.current.aborted) return;
      let evs = res.events;
      // Senza attributi (risposta riassunta di alcune versioni) li leggo evento per evento, fino a 100.
      if (evs.length && evs.length <= 100 && evs.every((e) => !e.attributes.length)) evs = await Promise.all(evs.map((e) => fetchEvent(api, e).catch(() => e)));
      setEvents(evs);
      setNotes(res.errors);
      const hits = flowFilesIn(evs);
      if (hits.length === 1 || fid === 'FlowFileUUID') setUuid(hits.find((h) => h.uuid === text)?.uuid ?? hits[0]?.uuid);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Segue un altro flowfile (figlio di un FORK/CLONE, genitore di un JOIN). */
  const follow = (id: string) => {
    if (uuid) setHistory((h) => [...h, uuid]);
    setField('FlowFileUUID');
    setValue(id);
    search(id, 'FlowFileUUID');
  };
  const back = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    setField('FlowFileUUID');
    setValue(prev);
    search(prev, 'FlowFileUUID');
  };

  const hits = events ? flowFilesIn(events) : [];
  const steps = events && uuid ? lifeline(events, uuid) : [];
  const auto = !field && value.trim() ? guessField(value, fields) : undefined;

  return (
    <div class="ffs">
      <div class="row ffs-bar">
        <select value={field} onChange={(e) => setField((e.target as HTMLSelectElement).value)} title="Su cosa cercare">
          <option value="">Automatico{auto ? ` (${fields.find((f) => f.id === auto)?.label ?? auto})` : ''}</option>
          {fields.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          class="grow mono"
          value={value}
          placeholder="UUID del flowfile, filename o valore di un attributo"
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => e.key === 'Enter' && search()}
        />
        <button class="btn primary" disabled={busy || !value.trim()} onClick={() => search()}>
          {busy ? 'Ricerca…' : 'Cerca'}
        </button>
        {busy && (
          <button class="btn" onClick={() => (abort.current.aborted = true)}>
            Interrompi
          </button>
        )}
      </div>
      <div class="muted">
        NiFi cerca solo nei campi indicizzati della provenance: UUID, filename e gli attributi elencati in
        nifi.provenance.repository.indexed.attributes. Gli eventi più vecchi della retention non ci sono più.
      </div>
      {error && <div class="error">{error}</div>}
      {notes.map((n) => (
        <div class="error" key={n}>
          {n}
        </div>
      ))}
      {events && !events.length && !busy && <div class="empty">Nessun evento trovato.</div>}
      {hits.length > 1 && (
        <>
          <h3>Flowfile trovati ({hits.length})</h3>
          <div class="ffs-hits">
            {hits.map((h) => (
              <button key={h.uuid} class={'ffs-hit' + (h.uuid === uuid ? ' on' : '')} onClick={() => setUuid(h.uuid)}>
                <span class="mono">{h.uuid}</span>
                <span class="grow" data-no-tr>
                  {h.filename ?? ''}
                </span>
                <span class="muted">
                  {h.events} eventi · ultimo: {h.lastType} su {h.lastComponent}
                </span>
                <span class="muted mono">{h.last}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {uuid && steps.length > 0 && (
        <>
          <h3>Linea di vita</h3>
          <div class="row wrap ffs-path">
            {history.length > 0 && (
              <button class="btn small" onClick={back} title="Torna al flowfile di prima">
                ← Indietro
              </button>
            )}
            <span class="mono">{uuid}</span>
            <span class="muted">{steps.length} eventi:</span>
            <span data-no-tr>{pathOf(steps).join(' → ')}</span>
          </div>
          <ol class="ffs-life">
            {steps.map((s) => (
              <Step key={s.event.id + (s.event.clusterNodeId ?? '')} step={s} api={api} adapter={adapter} info={info} onFollow={follow} />
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

function Step({ step, api, adapter, info, onFollow }: { step: LifeStep; api: NiFiApi; adapter: UiAdapter; info: NiFiInfo; onFollow: (uuid: string) => void }) {
  const e = step.event;
  const [diff, setDiff] = useState<{ busy?: boolean; error?: string; lines?: (DiffLine | null)[]; same?: boolean } | null>(null);
  const open = (direction: 'input' | 'output') => window.open(viewerUrl(location.origin, info.major, contentRef(location.origin, e, direction)), '_blank');
  const compare = async () => {
    if ((e.inputSize ?? 0) > MAX_COMPARE_BYTES || (e.outputSize ?? 0) > MAX_COMPARE_BYTES) {
      setDiff({ error: 'Contenuti troppo grandi per il confronto qui: aprili nel visualizzatore.' });
      return;
    }
    setDiff({ busy: true });
    try {
      const [a, b] = await Promise.all([fetchEventContent(api, e, 'input'), fetchEventContent(api, e, 'output')]);
      const ta = bytesToText(a);
      const tb = bytesToText(b);
      if (ta === undefined || tb === undefined) return setDiff({ error: 'Contenuto binario: aprilo nel visualizzatore.' });
      const lines = lineDiff(ta, tb);
      if (!lines) return setDiff({ error: 'I due contenuti sono troppo diversi per il confronto riga per riga: aprili nel visualizzatore.' });
      setDiff({ lines: diffHunks(lines), same: lines.every((l) => l.kind === 'same') });
    } catch (err) {
      setDiff({ error: `Non riesco a leggere il contenuto: ${(err as Error).message}` });
    }
  };
  return (
    <li class={'ffs-step ' + e.type.toLowerCase()}>
      <div class="ffs-head">
        <span class="ffs-type">{e.type}</span>
        <span class="muted">{step.label}</span>
        <b data-no-tr>{e.componentName}</b>
        {e.relationship && <span class="chip-rel">{e.relationship}</span>}
        <div class="grow" />
        {step.waitMs !== undefined && step.waitMs > 0 && <span class="muted">+{fmtWait(step.waitMs)}</span>}
        <span class="muted mono">{e.timeText}</span>
      </div>
      <div class="row wrap ffs-actions">
        {e.componentId && e.groupId && (
          <button class="btn small" title="Mostra il componente sul canvas di NiFi" onClick={() => adapter.showComponent(e.groupId, e.componentId)}>
            Apri sul canvas
          </button>
        )}
        {e.inputAvailable && (
          <button class="btn small" title="Contenuto prima dell'evento, nel visualizzatore" onClick={() => open('input')}>
            Contenuto prima
          </button>
        )}
        {e.outputAvailable && (
          <button class="btn small" title="Contenuto dopo l'evento, nel visualizzatore" onClick={() => open('output')}>
            Contenuto dopo
          </button>
        )}
        {step.canCompare && (
          <button class="btn small" disabled={diff?.busy} onClick={compare}>
            {diff?.busy ? 'Confronto…' : 'Confronta prima / dopo'}
          </button>
        )}
        {e.size !== undefined && <span class="muted">{fmtSize(e.size)}</span>}
        {e.clusterNodeAddress && <span class="muted">nodo {e.clusterNodeAddress}</span>}
      </div>
      {(e.details || e.transitUri) && (
        <div class="muted mono ffs-details">
          {e.details}
          {e.details && e.transitUri ? ' · ' : ''}
          {e.transitUri}
        </div>
      )}
      {step.changes.length > 0 && (
        <table class="ffs-attrs">
          <tbody>
            {step.changes.map((c) => (
              <tr key={c.name} class={c.kind}>
                <td class="mono">{c.name}</td>
                <td class="mono old" data-no-tr>
                  {c.before ?? ''}
                </td>
                <td>→</td>
                <td class="mono" data-no-tr>
                  {c.after ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(e.children.length > 0 || (e.parents.length > 0 && e.type === 'JOIN')) && (
        <div class="row wrap ffs-links">
          <span class="muted">{e.children.length ? 'Nuovi flowfile:' : 'Unisce:'}</span>
          {(e.children.length ? e.children : e.parents).map((id) => (
            <button key={id} class="btn small mono" title="Segui questo flowfile" onClick={() => onFollow(id)}>
              {id}
            </button>
          ))}
        </div>
      )}
      {diff?.error && <div class="error">{diff.error}</div>}
      {diff?.same && <div class="muted">Il testo è uguale (cambia solo la codifica o lo spazio a fine file).</div>}
      {diff?.lines && !diff.same && (
        <pre class="mono ffs-diff">
          {diff.lines.map((l, i) =>
            l === null ? (
              <div key={i} class="sep">
                ⋯
              </div>
            ) : (
              <div key={i} class={l.kind}>
                <span class="ln">{l.a ?? ''}</span>
                <span class="ln">{l.b ?? ''}</span>
                {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}
                {l.text}
              </div>
            ),
          )}
        </pre>
      )}
    </li>
  );
}
