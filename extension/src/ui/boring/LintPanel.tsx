// Controllo del flusso: legge il process group (sottogruppi, servizi, parametri) e mostra i problemi trovati da
// lintFlow, raggruppati per tipo, con il clic per andare al componente.

import { useEffect, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { LINT_KINDS, lintFlow, lintSummary, type LintIssue, type LintKind, type LintSeverity } from '../../model/lint.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { fetchBoring, fetchSnapshot, fetchSubtreeServices } from '../../nifi/snapshot.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  groupId?: string;
}

const SEV_LABEL: Record<LintSeverity, string> = { error: 'Errori', warn: 'Avvisi', info: 'Suggerimenti' };

export function LintPanel({ api, adapter, groupId }: Props) {
  const [state, setState] = useState<{ loading: boolean; error?: string; issues: LintIssue[]; name?: string }>({ loading: true, issues: [] });
  const [hidden, setHidden] = useState<Set<LintSeverity>>(new Set());

  const run = async () => {
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const gid = groupId ?? (await adapter.currentGroupId());
      const [snapshot, services, boring] = await Promise.all([fetchSnapshot(api, gid), fetchSubtreeServices(api, gid), fetchBoring(api, gid)]);
      setState({ loading: false, issues: lintFlow({ snapshot, services, parameterContext: boring.parameterContext }), name: snapshot.name });
    } catch (e) {
      setState({ loading: false, issues: [], error: (e as Error).message });
    }
  };
  useEffect(() => {
    run();
  }, [groupId]);

  const sum = lintSummary(state.issues);
  const shown = state.issues.filter((i) => !hidden.has(i.severity));
  const kinds = [...new Set(shown.map((i) => i.kind))] as LintKind[];
  const toggle = (s: LintSeverity) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });

  return (
    <div class="lint">
      <div class="row wrap lint-bar">
        <button class="btn small" disabled={state.loading} onClick={run}>
          {state.loading ? 'Controllo in corso…' : 'Controlla di nuovo'}
        </button>
        {(['error', 'warn', 'info'] as LintSeverity[]).map((s) => (
          <button key={s} class={`chip sev-${s}` + (hidden.has(s) ? '' : ' on')} onClick={() => toggle(s)} title="Mostra o nascondi">
            {SEV_LABEL[s]} <span class="count">{sum[s]}</span>
          </button>
        ))}
        <span class="muted">
          Process group <span data-no-tr>{state.name ?? ''}</span> e sottogruppi: segreti in chiaro, nomi di default, componenti inutili o scollegati.
        </span>
      </div>
      {state.error && <div class="error">Non riesco a leggere il flusso: {state.error}</div>}
      {!state.loading && !state.error && !state.issues.length && <div class="empty">Nessun problema trovato: il flusso è in ordine.</div>}
      {kinds.map((k) => (
        <div class="lint-kind" key={k}>
          <h3>
            {LINT_KINDS[k]} <span class="count">{shown.filter((i) => i.kind === k).length}</span>
          </h3>
          {shown
            .filter((i) => i.kind === k)
            .map((i, n) => (
              <div class={`lint-item ${i.severity}`} key={`${i.componentId}:${n}`}>
                <div class="row">
                  <b data-no-tr>{i.name}</b>
                  <span class="muted" data-no-tr>
                    {i.where}
                  </span>
                  <div class="grow" />
                  {i.onCanvas && (
                    <button class="btn small" title="Mostra il componente sul canvas di NiFi" onClick={() => adapter.showComponent(i.groupId, i.componentId)}>
                      Apri sul canvas
                    </button>
                  )}
                </div>
                <div>{i.message}</div>
                {i.hint && <div class="lint-hint">{i.hint}</div>}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
