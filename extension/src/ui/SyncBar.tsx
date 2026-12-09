// Bottone "Crea / Applica" con anteprima delle operazioni: nessuna modifica parte senza conferma.

import { useState } from 'preact/hooks';
import type { UiAdapter } from '../adapters/adapter.ts';
import type { Plan } from '../model/compile.ts';
import { markDelivered, type StructureDraft } from '../model/structure.ts';
import { prepareSync, type PreparedSync } from '../model/sync.ts';
import type { NiFiApi } from '../nifi/api.ts';
import type { NiFiInfo } from '../nifi/detect.ts';
import { getSettings } from '../settings.ts';
import { closeDialog } from './dialog.ts';
import { EscClose } from './EscClose.tsx';

interface Props {
  draft: StructureDraft;
  plan: Plan;
  update: (fn: (d: StructureDraft) => void) => void;
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  disabled?: boolean;
  /** Dopo una sincronizzazione (per rileggere lo stato da NiFi). */
  onDone?: () => void;
}

const KIND_LABEL = { create: 'crea', update: 'modifica', delete: 'elimina' } as const;

export function SyncBar({ draft, plan, update, api, adapter, info, disabled, onDone }: Props) {
  const [prepared, setPrepared] = useState<PreparedSync | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const open = async () => {
    setMessage(null);
    setBusy('Confronto con NiFi…');
    try {
      const parentGroupId = await adapter.currentGroupId();
      setPrepared(await prepareSync(api, draft, plan, { parentGroupId, nifiVersion: info.version }));
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy('');
    }
  };

  const run = async () => {
    const p = prepared!;
    setPrepared(null);
    setProgress({ done: 0, total: p.ops.length, label: '' });
    const out = await p.execute((done, total, label) => setProgress({ done, total, label }));
    setProgress(null);
    update((d) => {
      d.bindings = out.bindings;
      if (Object.keys(out.bindings).length) d.target = out.target;
      // Consegnate: da ora property, servizi e parametri non risultano più "modificati".
      if (!out.error) markDelivered(d);
    });
    const extra = out.warnings?.length ? '\n' + out.warnings.map((w) => '⚠ ' + w).join('\n') : '';
    if (out.error) setMessage({ ok: false, text: out.error + extra });
    else setMessage({ ok: !extra, text: `Fatto: ${p.ops.length} operazioni applicate.${extra}` });
    await adapter.refreshCanvas();
    if (out.focus) await adapter.showComponent(out.focus.groupId, out.focus.componentId);
    onDone?.();
    if (!out.error && !extra && getSettings().autoClose) closeDialog();
  };

  const label = draft.target ? 'Applica modifiche…' : 'Crea sul canvas…';
  return (
    <>
      {message && <div class={message.ok ? 'ok small-msg' : 'error small-msg'}>{message.text}</div>}
      {progress && (
        <div class="row">
          <div class="progress">
            <div style={{ width: `${(100 * progress.done) / Math.max(1, progress.total)}%` }} />
          </div>
          <span class="muted">{progress.label}</span>
        </div>
      )}
      <button class="btn primary" disabled={disabled || !!busy || !!progress} onClick={open}>
        {busy || label}
      </button>
      {prepared && (
        <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && setPrepared(null)}>
          <EscClose onClose={() => setPrepared(null)} />
          <div class="picker preview">
            <header>
              <b>{draft.target ? `Modifiche a "${draft.target.name}"` : `Nuovo flusso "${draft.name}"`}</b>
              <div class="muted">
                {prepared.ops.length
                  ? `${prepared.ops.length} operazioni su NiFi ${info.version}. Controlla e conferma.`
                  : 'NiFi è già allineato alla bozza: niente da fare.'}
              </div>
            </header>
            <ul class="ops">
              {prepared.blockers.map((b, i) => (
                <li key={'b' + i} class="blocker">
                  ⛔ {b}
                </li>
              ))}
              {prepared.notes.map((n, i) => (
                <li key={'n' + i} class="note-line">
                  ℹ {n}
                </li>
              ))}
              {plan.warnings.map((w, i) => (
                <li key={'w' + i} class="warn-line">
                  ⚠ {w}
                </li>
              ))}
              {prepared.ops.map((o, i) => (
                <li key={i} class={'op ' + o.kind}>
                  <span class="tag">{KIND_LABEL[o.kind]}</span> {o.label}
                  {o.detail && <span class="muted"> — {o.detail}</span>}
                </li>
              ))}
            </ul>
            <footer class="row">
              <div class="grow" />
              <button class="btn" onClick={() => setPrepared(null)}>
                Annulla
              </button>
              <button class="btn primary" disabled={!prepared.ops.length || prepared.blockers.length > 0} onClick={run}>
                Conferma
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
