// Avvisi ed errori di Processor X: un pulsante con il numero di avvisi che apre una finestra con l'elenco completo
// (al posto della striscia in fondo, troppo bassa per leggerli). Un errore resta anche visibile accanto, in breve.

import { useState } from 'preact/hooks';
import { EscClose } from './EscClose.tsx';

export function LogButton({ warnings, errors = [] }: { warnings: string[]; errors?: string[] }) {
  const [open, setOpen] = useState(false);
  const n = warnings.length + errors.length;
  return (
    <>
      <div class="log-inline">{errors[0] && <span class="error" title={errors[0]}>{errors[0]}</span>}</div>
      <button
        class={'btn log-btn' + (errors.length ? ' has-err' : warnings.length ? ' has-warn' : '')}
        disabled={!n}
        onClick={() => setOpen(true)}
        title={n ? 'Mostra avvisi ed errori' : 'Nessun avviso'}
      >
        ⚠ Avvisi
        {n > 0 && <span class="badge">{warnings.length || errors.length}</span>}
      </button>
      {open && (
        <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <EscClose onClose={() => setOpen(false)} />
          <div class="picker log-panel">
            <header>
              <b>Avvisi di Processor X</b>
              <div class="muted">
                {warnings.length} avvisi{errors.length ? ` · ${errors.length} errori` : ''}
              </div>
            </header>
            <ul class="log-list">
              {errors.map((e, i) => (
                <li key={'e' + i} class="err">
                  {e}
                </li>
              ))}
              {warnings.map((w, i) => (
                <li key={'w' + i} class="warn">
                  {w}
                </li>
              ))}
            </ul>
            <footer class="state-actions">
              <div class="state-buttons">
                <span class="spacer" />
                <button class="btn" onClick={() => setOpen(false)}>
                  Chiudi
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
