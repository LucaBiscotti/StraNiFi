// Boring stuff: aggiunge un controller service alla bozza, nuovo (di un tipo scelto) o copiato da uno che esiste
// già su NiFi in qualunque process group. Verrà creato nel gruppo del flusso con "Applica".

import { useEffect, useMemo, useState } from 'preact/hooks';
import { copyServiceNode, newServiceNode } from '../../model/boring.ts';
import { groupPathsOfStatus } from '../../model/copy-props.ts';
import type { StructureDraft } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import { fetchSubtreeServices, type SnapService } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';
import { loadNifiStatus } from '../NifiProcList.tsx';

interface Props {
  api: NiFiApi;
  catalog: Catalog;
  update: (fn: (d: StructureDraft) => void) => void;
  onAdded: (uid: string) => void;
}

const matches = (q: string, ...texts: string[]) => {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = texts.join(' ').toLowerCase();
  return terms.every((t) => all.includes(t));
};

function NewList({ catalog, update, onAdded }: Props) {
  const [q, setQ] = useState('');
  const list = catalog.services.filter((s) => matches(q, s.shortName, s.type, s.bundle.artifact, ...(s.tags ?? [])));
  return (
    <>
      <input autoFocus class="grow" type="text" placeholder="Cerca il tipo (es. json, csv, dbcp)" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
      <ul class="copy-nifi-list">
        {list.slice(0, 200).map((s) => (
          <li
            key={s.type + s.bundle.version}
            title={s.description}
            onClick={() => {
              let uid = '';
              update((d) => {
                const svc = newServiceNode(s, d);
                d.services.push(svc);
                uid = svc.uid;
              });
              onAdded(uid);
            }}
          >
            <span class="t">{s.shortName}</span>
            <span class="b">{s.bundle.artifact}</span>
          </li>
        ))}
        {!list.length && <li class="muted">Nessun risultato.</li>}
      </ul>
    </>
  );
}

let copyCache: { services: SnapService[]; paths: Record<string, string[]> } | undefined;

function CopyList({ api, catalog, update, onAdded }: Props) {
  const [data, setData] = useState(copyCache);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const load = async (fresh = false) => {
    setBusy(true);
    setError('');
    try {
      const [services, status] = await Promise.all([fetchSubtreeServices(api, 'root'), loadNifiStatus(api, fresh)]);
      copyCache = { services, paths: groupPathsOfStatus(status) };
      setData(copyCache);
    } catch (e) {
      setError(`Impossibile leggere i controller service di NiFi: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!copyCache) load();
  }, []);
  const list = useMemo(
    () => (data?.services ?? []).filter((s) => matches(q, s.name, shortType(s.type), ...(data!.paths[s.groupId] ?? []))),
    [data, q],
  );
  return (
    <>
      <div class="row">
        <input autoFocus class="grow" type="text" placeholder="Cerca per nome, tipo o gruppo" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <button class="btn small" disabled={busy} onClick={() => load(true)} title="Rilegge l'elenco da NiFi">
          Aggiorna
        </button>
      </div>
      {busy && <div class="muted">Leggo i controller service di NiFi…</div>}
      {error && <div class="error">{error}</div>}
      <ul class="copy-nifi-list">
        {list.slice(0, 200).map((s) => {
          const path = data!.paths[s.groupId];
          return (
            <li
              key={s.id}
              title={[...(path ?? []), s.name].join(' / ')}
              onClick={() => {
                let uid = '';
                update((d) => {
                  const svc = copyServiceNode(d, s, catalog);
                  d.services.push(svc);
                  uid = svc.uid;
                });
                onAdded(uid);
              }}
            >
              <span class="t">{s.name}</span>
              <span class="b">{shortType(s.type)}</span>
              <span class="b">{path === undefined ? '' : path.length ? path.join(' / ') : '(radice)'}</span>
            </li>
          );
        })}
        {data && !list.length && <li class="muted">Nessun controller service trovato.</li>}
      </ul>
      <div class="muted">Le property sensibili (password, token) non escono da NiFi: vanno reinserite a mano.</div>
    </>
  );
}

export function ServiceAdd(props: Props) {
  const [mode, setMode] = useState<'new' | 'copy' | null>(null);
  const done = (uid: string) => {
    setMode(null);
    props.onAdded(uid);
  };
  return (
    <div class="svc-add">
      <div class="row">
        <button class={'btn small' + (mode === 'new' ? ' on' : '')} onClick={() => setMode(mode === 'new' ? null : 'new')}>
          + Nuovo controller service
        </button>
        <button class={'btn small' + (mode === 'copy' ? ' on' : '')} onClick={() => setMode(mode === 'copy' ? null : 'copy')}>
          Copia da NiFi…
        </button>
      </div>
      {mode === 'new' && <NewList {...props} onAdded={done} />}
      {mode === 'copy' && <CopyList {...props} onAdded={done} />}
    </div>
  );
}
