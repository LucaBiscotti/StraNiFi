// Ctrl+F in Structure e Life: cerca un processor o un process group per nome o tipo e ci porta sopra.

import { useEffect, useRef, useState } from 'preact/hooks';
import { matches } from '../model/state-rows.ts';
import { EscClose } from './EscClose.tsx';

export interface FindItem {
  uid: string;
  name: string;
  /** Tipo (o "Process group"), cercato insieme al nome. */
  sub: string;
  /** Dove sta (process group che lo contiene). */
  where?: string;
}

/**
 * Apre la ricerca con Ctrl+F (⌘F sul Mac) mentre la scheda è aperta, al posto della ricerca del browser.
 * L'ascolto è in cattura su window: arriva prima che la pagina di NiFi (o il browser) lo usi.
 */
export function useFindShortcut(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return [open, setOpen];
}

const MAX = 50;

export function FindBar({ items, onPick, onClose }: { items: FindItem[]; onPick: (uid: string) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const found = items.filter((it) => matches(text, it.name, it.sub, it.where ?? ''));
  const shown = found.slice(0, MAX);
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const pick = (i: number) => shown[i] && onPick(shown[i].uid);

  return (
    <div class="find-bar" role="search">
      <EscClose onClose={onClose} />
      <div class="row">
        <input
          ref={input}
          type="text"
          value={text}
          placeholder="Cerca un processor o un process group (nome o tipo)"
          onInput={(e) => {
            setText((e.target as HTMLInputElement).value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setActive(Math.min(at + 1, shown.length - 1));
            else if (e.key === 'ArrowUp') setActive(Math.max(at - 1, 0));
            else if (e.key === 'Enter') pick(at);
            else return;
            e.preventDefault();
          }}
        />
        <span class="muted find-count">{text ? `${found.length} trovati` : `${items.length} in tutto`}</span>
        <button class="btn small" title="Chiudi (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>
      {text && (
        <ul class="find-list">
          {shown.map((it, i) => (
            <li key={it.uid} class={i === at ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => pick(i)}>
              <span class="grow" data-no-tr>
                {it.name}
              </span>
              <span class="muted" data-no-tr>
                {it.sub}
                {it.where ? ` · ${it.where}` : ''}
              </span>
            </li>
          ))}
          {!found.length && <li class="muted">Nessun risultato.</li>}
          {found.length > MAX && <li class="muted">{`Altri ${found.length - MAX}: scrivi qualcosa in più.`}</li>}
        </ul>
      )}
    </div>
  );
}
