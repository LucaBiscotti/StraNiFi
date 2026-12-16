// Elenco dei processor che esistono già su NiFi (in tutti i process group), con filtro per nome, gruppo o tipo.
// Lo usano Structure (aggiungi copiando un processor) e Life (copia la configurazione).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { procsOfStatus, type NifiProcRef } from '../model/copy-props.ts';
import type { NiFiApi } from '../nifi/api.ts';

let cache: NifiProcRef[] | undefined;
let status: any;

/** Lo stato ricorsivo di tutto il flusso (nomi di processor e gruppi), letto una volta; con `fresh` si rilegge. */
export async function loadNifiStatus(api: NiFiApi, fresh = false): Promise<any> {
  if (fresh || !status) {
    status = await api.get('/flow/process-groups/root/status?recursive=true');
    cache = undefined;
  }
  return status;
}

/** I processor di NiFi, letti una volta (con `fresh` si rileggono). */
export async function loadNifiProcs(api: NiFiApi, fresh = false): Promise<NifiProcRef[]> {
  const st = await loadNifiStatus(api, fresh);
  return (cache ??= procsOfStatus(st));
}

interface Props {
  api: NiFiApi;
  /** Solo processor di questo tipo (nome breve). */
  type?: string;
  onPick: (r: NifiProcRef) => void;
  /** Testo sopra la lista (es. un bottone per tornare indietro). */
  children?: preact.ComponentChildren;
}

export function NifiProcList({ api, type, onPick, children }: Props) {
  const [list, setList] = useState<NifiProcRef[] | undefined>(cache);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const ul = useRef<HTMLUListElement>(null);

  const load = async (fresh = false) => {
    setBusy(true);
    setError('');
    try {
      setList(await loadNifiProcs(api, fresh));
    } catch (e) {
      setError(`Impossibile leggere i processor di NiFi: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    input.current?.focus();
    if (!cache) load();
  }, []);

  const matches = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (list ?? [])
      .filter((r) => !type || r.type === type)
      .filter((r) => {
        const text = [r.name, r.type, ...r.path].join(' ').toLowerCase();
        return terms.every((t) => text.includes(t));
      })
      .slice(0, 200);
  }, [list, q, type]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => ul.current?.children[active]?.scrollIntoView({ block: 'nearest' }), [active]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      setActive((a) => Math.min(matches.length - 1, a + 1));
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      setActive((a) => Math.max(0, a - 1));
      e.preventDefault();
    } else if (e.key === 'Enter' && matches[active]) onPick(matches[active]);
  };

  return (
    <div class="nifi-procs" onKeyDown={onKey}>
      <div class="row">
        {children}
        <input
          ref={input}
          class="grow"
          type="text"
          placeholder="Cerca per nome, tipo o gruppo"
          value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        />
        <button class="btn small" disabled={busy} onClick={() => load(true)} title="Rilegge l'elenco da NiFi">
          Aggiorna
        </button>
      </div>
      {busy && <div class="muted">Leggo i processor di NiFi…</div>}
      {error && <div class="error">{error}</div>}
      {list && !matches.length && <div class="hint">{type ? `Nessun ${type} trovato su NiFi.` : 'Nessun processor trovato su NiFi.'}</div>}
      <ul ref={ul} class="copy-nifi-list">
        {matches.map((r, i) => (
          <li key={r.id} class={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => onPick(r)} title={[...r.path, r.name].join(' / ')}>
            <span class="t">{r.name}</span>
            {!type && <span class="b">{r.type}</span>}
            {r.path.length > 0 && <span class="b">{r.path.join(' / ')}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
