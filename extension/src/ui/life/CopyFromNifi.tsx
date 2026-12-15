// Life, "Copia da un processor su NiFi": property (e, se si vuole, scheduling) di un processor che esiste già,
// in qualunque process group, copiate sul processor della bozza. Solo processor dello stesso tipo.

import { useState } from 'preact/hooks';
import type { Catalog } from '../../nifi/catalog.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { shortType } from '../../nifi/types.ts';
import { copyFromNifi, nifiCopyKeys, nifiProcOf, type NifiProc, type NifiProcRef } from '../../model/copy-props.ts';
import { NifiProcList } from '../NifiProcList.tsx';
import { findNode, type ProcessorNode, type StructureDraft } from '../../model/structure.ts';

interface Props {
  api: NiFiApi;
  catalog: Catalog;
  node: ProcessorNode;
  update: (fn: (d: StructureDraft) => void) => void;
}

export function CopyFromNifi({ api, catalog, node, update }: Props) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [src, setSrc] = useState<NifiProc | undefined>();
  const [offKeys, setOffKeys] = useState<string[]>([]);
  const [sched, setSched] = useState(true);
  const [done, setDone] = useState<number | null>(null);
  const type = shortType(node.ref.type);

  const pick = async (r: NifiProcRef) => {
    setError('');
    setDone(null);
    setBusy('Leggo la configurazione…');
    try {
      const p = nifiProcOf(await api.get(`/processors/${r.id}`));
      if (!p) setError('Non hai il permesso di leggere questo processor.');
      else if (p.type !== node.ref.type) setError(`«${p.name}» è di un altro tipo (${shortType(p.type)}).`);
      else {
        setSrc(p);
        setOffKeys([]);
      }
    } catch (e) {
      setError(`Impossibile leggere il processor: ${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  if (!choosing && !src)
    return (
      <div class="copy-props">
        <h3>Copia da un processor su NiFi</h3>
        <p class="muted">{`Prendi property e scheduling da un ${type} che esiste già, in qualunque process group.`}</p>
        <button class="btn small" onClick={() => setChoosing(true)}>
          Cerca su NiFi
        </button>
        {busy && <div class="muted">{busy}</div>}
        {error && <div class="error">{error}</div>}
      </div>
    );

  if (!src)
    return (
      <div class="copy-props">
        <h3>Copia da un processor su NiFi</h3>
        <NifiProcList api={api} type={type} onPick={(r) => !busy && pick(r)}>
          <button class="btn small" onClick={() => setChoosing(false)}>
            Annulla
          </button>
        </NifiProcList>
        {busy && <div class="muted">{busy}</div>}
        {error && <div class="error">{error}</div>}
      </div>
    );

  const keys = nifiCopyKeys(src, node, catalog);
  const toCopy = keys.filter((k) => !k.sensitive && !k.same && !offKeys.includes(k.key)).map((k) => k.key);
  const s = src.scheduling;
  const schedSame = !!node.scheduling && node.scheduling.strategy === s.strategy && node.scheduling.period === s.period && node.scheduling.concurrentTasks === s.concurrentTasks;
  const toggle = (k: string) => setOffKeys((l) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]));

  return (
    <div class="copy-props">
      <h3>Copia da un processor su NiFi</h3>
      <div class="row">
        <span class="grow">{`Sorgente: ${src.name}`}</span>
        <button class="btn small" onClick={() => setSrc(undefined)}>
          Cambia
        </button>
      </div>
      <div class="muted">Property da copiare</div>
      {keys.length === 0 && <div class="hint">Nessuna property impostata.</div>}
      {keys.map((k) => {
        const off = k.sensitive || k.same;
        return (
          <label class="check" key={k.key} title={k.value ?? '(default)'}>
            <input type="checkbox" disabled={off} checked={!off && !offKeys.includes(k.key)} onChange={() => toggle(k.key)} />
            {k.key}
            {k.sensitive ? (
              <span class="muted"> · sensibile: non si copia</span>
            ) : k.same ? (
              <span class="muted"> · già uguale</span>
            ) : k.value === undefined ? (
              <span class="muted"> · torna al default</span>
            ) : null}
          </label>
        );
      })}
      <label class="check">
        <input type="checkbox" disabled={schedSame} checked={sched && !schedSame} onChange={() => setSched(!sched)} />
        {`Scheduling: ${s.strategy === 'CRON_DRIVEN' ? 'cron ' : ''}${s.period}, ${s.concurrentTasks} task`}
        {schedSame && <span class="muted"> · già uguale</span>}
      </label>
      <div class="row">
        <button
          class="btn primary small"
          disabled={!toCopy.length && !(sched && !schedSame)}
          onClick={() => {
            let n = 0;
            update((d) => {
              const t = findNode(d, node.uid)?.node;
              if (t?.kind === 'processor') n = copyFromNifi(t, src, catalog, toCopy, sched && !schedSame);
            });
            setDone(n);
          }}
        >
          {`Copia su «${node.name}»`}
        </button>
      </div>
      {done !== null && <div class="muted">Copiato: da applicare con la sincronizzazione.</div>}
      {keys.some((k) => k.sensitive) && <div class="hint">Le property sensibili non escono da NiFi: vanno reinserite a mano.</div>}
    </div>
  );
}
