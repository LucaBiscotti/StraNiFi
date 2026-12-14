// Riquadro di consultazione dell'Expression Language: funzioni per categoria, con ricerca. "Inserisci" mette
// l'esempio nell'ultimo campo di testo usato, dove c'era il cursore.

import { useEffect, useState } from 'preact/hooks';
import { getLang, onLang, type Lang } from '../../i18n/i18n.ts';
import { EL_CATEGORIES, searchEl, type ElFn } from '../../model/el-functions.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { ElTester } from './ElTester.tsx';

export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Il campo di testo (input o textarea) in cui si trova un evento, se è uno in cui ha senso scrivere EL. */
export function textFieldOf(e: Event): TextField | undefined {
  const el = e.target as HTMLElement | null;
  if (!el || el.closest('[data-el-ignore]')) return undefined;
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && el.type === 'text') return el;
  return undefined;
}

export function ElHelp({ field, api, version, embedded }: { field: () => TextField | undefined; api?: NiFiApi; version?: string; embedded?: boolean }) {
  const [open, setOpen] = useState(!!embedded);
  const [query, setQuery] = useState('');
  const [shut, setShut] = useState<Set<string>>(() => new Set(EL_CATEGORIES.slice(1).map((c) => c.id)));
  const [lang, setLang] = useState<Lang>(getLang());
  const [note, setNote] = useState('');
  useEffect(() => {
    const off = onLang(setLang);
    return () => void off();
  }, []);

  const insert = (fn: ElFn) => {
    const el = field();
    if (!el || !el.isConnected) {
      setNote('Clicca prima nel campo in cui vuoi inserirla.');
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    el.focus();
    el.setRangeText(fn.insert, start, end, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    setNote('');
  };
  const copy = (fn: ElFn) =>
    navigator.clipboard.writeText(fn.insert).then(
      () => setNote('Copiato negli appunti.'),
      () => setNote('Non riesco a copiare negli appunti.'),
    );
  const toggle = (id: string) =>
    setShut((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const cats = searchEl(query, lang);
  const searching = query.trim() !== '';
  return (
    <div class={embedded ? 'el-help embedded' : 'el-help'} data-el-ignore>
      {!embedded && (
        <h3 class="toggle" onClick={() => setOpen(!open)}>
          {open ? '▾' : '▸'} Expression Language: prova e funzioni
        </h3>
      )}
      {open && (
        <>
          <ElTester field={field} api={api} version={version} />
          <div class="muted" style={{ marginBottom: '6px' }}>
            Clicca in un campo, poi su una funzione: viene inserita dove c'è il cursore.
          </div>
          <input
            type="text"
            placeholder="cerca una funzione (es. data, maiuscolo, json)"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          {note && <div class="muted el-note">{note}</div>}
          {!cats.length && <div class="muted el-note">Nessuna funzione trovata.</div>}
          {cats.map((c) => {
            const isOpen = searching || !shut.has(c.id);
            return (
              <div class="el-cat" key={c.id}>
                <div class="el-cat-head" onClick={() => toggle(c.id)}>
                  {isOpen ? '▾' : '▸'} <span data-no-tr>{c[lang]}</span> <span class="muted">({c.fns.length})</span>
                </div>
                {isOpen &&
                  c.fns.map((fn) => (
                    <div class="el-fn" key={fn.name}>
                      <div class="grow">
                        <code>{fn.name}</code>
                        <div class="muted" data-no-tr>
                          {fn[lang]}
                        </div>
                        <code class="el-ex">{fn.insert}</code>
                      </div>
                      <button class="btn small" title="Inserisci nel campo" onClick={() => insert(fn)}>
                        Inserisci
                      </button>
                      <button class="btn small" title="Copia negli appunti" onClick={() => copy(fn)}>
                        Copia
                      </button>
                    </div>
                  ))}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
