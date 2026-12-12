// Colli di bottiglia: legge lo status del process group (e la storia delle code piene) e classifica cosa rallenta il flusso.

import { useEffect, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { findBottlenecks, queuedHistory, statsFromStatus, type Bottleneck } from '../../model/bottleneck.ts';
import type { NiFiApi } from '../../nifi/api.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  groupId?: string;
}

const LABEL = { high: 'Alta', medium: 'Media', low: 'Bassa' } as const;

export function BottleneckPanel({ api, adapter, groupId }: Props) {
  const [state, setState] = useState<{ loading: boolean; error?: string; items: Bottleneck[] }>({ loading: true, items: [] });

  const run = async () => {
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const gid = groupId ?? (await adapter.currentGroupId());
      const input = statsFromStatus(await api.get(`/flow/process-groups/${gid}/status?recursive=true`));
      // La storia serve solo per le code piene a metà: poche richieste, in parallelo, e se falliscono si va avanti senza.
      const pending = input.connections.filter((c) => c.percentUse >= 10 && c.percentUse < 100).slice(0, 20);
      await Promise.all(
        pending.map(async (c) => {
          try {
            c.history = queuedHistory(await api.get(`/flow/connections/${c.id}/status/history`));
          } catch {
            /* senza storia si usano solo i dati dell'ultimo status */
          }
        }),
      );
      const clustered = await api.get('/flow/cluster/summary').then((r) => !!r?.clusterSummary?.clustered, () => false);
      setState({ loading: false, items: findBottlenecks({ ...input, clustered }) });
    } catch (e) {
      setState({ loading: false, items: [], error: (e as Error).message });
    }
  };
  useEffect(() => {
    run();
  }, [groupId]);

  return (
    <div class="bottle">
      <div class="bottle-bar">
        <button class="btn small" disabled={state.loading} onClick={run}>
          {state.loading ? 'Analisi in corso…' : 'Analizza di nuovo'}
        </button>
        <span class="muted">Statistiche degli ultimi 5 minuti: lascia girare il flusso prima di analizzare.</span>
      </div>
      {state.error && <div class="error">Non riesco a leggere le statistiche: {state.error}</div>}
      {!state.loading && !state.error && !state.items.length && <div class="empty">Nessun collo di bottiglia: le code sono sotto controllo.</div>}
      {state.items.map((b, i) => (
        <div class={`bottle-item ${b.severity}`} key={b.id}>
          <div class="bottle-head">
            <span class="bottle-rank">{i + 1}</span>
            <b>{b.name}</b>
            {b.type && <span class="muted">{b.type}</span>}
            <span class={`bottle-sev ${b.severity}`}>
              {LABEL[b.severity]} · {b.score}
            </span>
            <div class="grow" />
            <button class="btn small" title="Mostra il componente sul canvas di NiFi" onClick={() => adapter.showComponent(b.groupId, b.id)}>
              Apri sul canvas
            </button>
          </div>
          <ul class="bottle-reasons" data-no-tr>
            {b.reasons.map((r) => (
              <li>{r}</li>
            ))}
          </ul>
          {b.suggestions.length > 0 && (
            <ul class="bottle-tips" data-no-tr>
              {b.suggestions.map((r) => (
                <li>{r}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
