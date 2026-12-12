// Structure, "Rinomina in blocco": prefisso, suffisso o regex sui nomi dei processor scelti, con anteprima e conferma.
// Lavora sulla bozza (come il campo nome di Life): su NiFi i nomi cambiano alla prossima sincronizzazione.

import { useMemo, useState } from 'preact/hooks';
import { EscClose } from '../EscClose.tsx';
import { previewRename, type RenameOp } from '../../model/rename.ts';
import { findNode, processorsInOrder, type StructureDraft } from '../../model/structure.ts';

interface Props {
  draft: StructureDraft;
  update: (fn: (d: StructureDraft) => void) => void;
  /** Processor già selezionati nella Structure (uid). */
  preselect: string[];
  onClose: () => void;
}

type Kind = RenameOp['kind'];
const val = (e: Event) => (e.target as HTMLInputElement).value;

export function RenamePanel({ draft, update, preselect, onClose }: Props) {
  const procs = useMemo(() => processorsInOrder(draft), [draft]);
  const all = useMemo(() => procs.map((p) => ({ uid: p.uid, name: p.name })), [procs]);
  const [sel, setSel] = useState<Set<string>>(() => new Set(preselect.filter((u) => procs.some((p) => p.uid === u))));
  const [kind, setKind] = useState<Kind>('prefix');
  const [text, setText] = useState('');
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const op: RenameOp = kind === 'regex' ? { kind, pattern, replacement } : { kind, text };
  const prev = previewRename(all, sel, op);

  const toggle = (uid: string) => {
    const next = new Set(sel);
    if (next.has(uid)) next.delete(uid);
    else next.add(uid);
    setSel(next);
  };
  const apply = () => {
    if (!prev.canApply) return;
    update((d) => {
      for (const it of prev.items) {
        if (!it.changed) continue;
        const n = findNode(d, it.uid)?.node;
        if (n?.kind === 'processor') n.name = it.after;
      }
    });
    onClose();
  };

  return (
    <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <EscClose onClose={onClose} />
      <div class="picker rename-panel">
        <header>
          <b>Rinomina in blocco</b>
        </header>
        <div class="rename-body">
          <div class="row">
            <span class="grow muted">{`Processor selezionati: ${sel.size} di ${procs.length}`}</span>
            <button class="btn small" onClick={() => setSel(new Set(all.map((p) => p.uid)))}>
              Tutti
            </button>
            <button class="btn small" onClick={() => setSel(new Set())}>
              Nessuno
            </button>
          </div>
          <ul class="rename-procs">
            {procs.map((p) => (
              <li key={p.uid}>
                <label class="check">
                  <input type="checkbox" checked={sel.has(p.uid)} onChange={() => toggle(p.uid)} />
                  {p.name}
                </label>
              </li>
            ))}
          </ul>
          <label class="field">
            <span>Regola</span>
            <select value={kind} onChange={(e) => setKind(val(e) as Kind)}>
              <option value="prefix">Aggiungi prefisso</option>
              <option value="suffix">Aggiungi suffisso</option>
              <option value="regex">Sostituisci (espressione regolare)</option>
            </select>
          </label>
          {kind === 'regex' ? (
            <>
              <label class="field">
                <span>Trova (regex)</span>
                <input type="text" value={pattern} onInput={(e) => setPattern(val(e))} placeholder="es. ^Log (\w+)$" />
              </label>
              <label class="field">
                <span>Sostituisci con</span>
                <input type="text" value={replacement} onInput={(e) => setReplacement(val(e))} placeholder="es. Evento $1" />
              </label>
            </>
          ) : (
            <label class="field">
              <span>{kind === 'prefix' ? 'Prefisso' : 'Suffisso'}</span>
              <input type="text" value={text} onInput={(e) => setText(val(e))} />
            </label>
          )}
          {prev.error && <div class="error">{prev.error}</div>}
          {prev.items.length > 0 && (
            <table class="rename-preview">
              <thead>
                <tr>
                  <th>Prima</th>
                  <th>Dopo</th>
                </tr>
              </thead>
              <tbody>
                {prev.items.map((i) => (
                    <tr key={i.uid} class={i.duplicate || i.empty ? 'bad' : ''}>
                      <td data-no-tr>{i.before}</td>
                      <td data-no-tr>
                        {i.after}
                        {i.duplicate && <span class="muted"> · nome già usato</span>}
                        {i.empty && <span class="muted"> · nome vuoto</span>}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
          {prev.duplicates > 0 && <div class="validation">{`Nomi duplicati: ${prev.duplicates}. Cambia la regola o deseleziona i processor.`}</div>}
        </div>
        <footer class="row">
          <span class="grow" />
          <button class="btn" onClick={onClose}>
            Annulla
          </button>
          <button class="btn primary" disabled={!prev.canApply} onClick={apply}>
            {`Applica a ${prev.items.filter((i) => i.changed).length} processor`}
          </button>
        </footer>
      </div>
    </div>
  );
}
