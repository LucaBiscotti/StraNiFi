// Finestra di ricerca dei tipi di processor (stile "Add Processor" di NiFi, ma da tastiera).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Catalog, ProcDef } from '../nifi/catalog.ts';
import type { NifiProcRef } from '../model/copy-props.ts';
import type { NiFiApi } from '../nifi/api.ts';
import { EscClose } from './EscClose.tsx';
import { NifiProcList } from './NifiProcList.tsx';

export type PickResult = { kind: 'processor'; def: ProcDef } | { kind: 'funnel' } | { kind: 'group' } | { kind: 'copy'; ref: NifiProcRef };

interface Props {
  catalog: Catalog;
  title: string;
  allowFunnel?: boolean;
  allowGroup?: boolean;
  /** Offre "Copia da un processor su NiFi" (serve il client). */
  copyFrom?: NiFiApi;
  onPick: (r: PickResult) => void;
  onClose: () => void;
}

type Item =
  | { kind: 'copy'; label: string; help: string }
  | { kind: 'funnel'; label: string; help: string }
  | { kind: 'group'; label: string; help: string }
  | { kind: 'processor'; def: ProcDef };

export function TypePicker({ catalog, title, allowFunnel, allowGroup, copyFrom, onPick, onClose }: Props) {
  const [q, setQ] = useState('');
  const [copying, setCopying] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => input.current?.focus(), []);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const ql = q.trim().toLowerCase();
    if (copyFrom && (!ql || 'copia da nifi esistente copy'.includes(ql)))
      out.push({
        kind: 'copy',
        label: 'Copia un processor da NiFi…',
        help: 'Aggiunge una copia di un processor che esiste già su NiFi, in qualunque process group: stesso tipo, property e scheduling.',
      });
    if (allowFunnel && (!ql || 'funnel'.includes(ql)))
      out.push({ kind: 'funnel', label: 'Funnel', help: 'Punto di raccolta: unisce più ingressi in un\'unica coda.' });
    if (allowGroup && (!ql || 'process group gruppo'.includes(ql)))
      out.push({ kind: 'group', label: 'Process Group', help: 'Gruppo vuoto con porte di ingresso e uscita gestite in automatico.' });
    for (const def of catalog.searchProcessors(q)) out.push({ kind: 'processor', def });
    return out;
  }, [q, catalog, allowFunnel, allowGroup, copyFrom]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (it: Item | undefined) => {
    if (!it) return;
    if (it.kind === 'copy') return setCopying(true);
    onPick(it.kind === 'processor' ? { kind: 'processor', def: it.def } : { kind: it.kind as 'funnel' | 'group' });
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      setActive((a) => Math.min(items.length - 1, a + 1));
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      setActive((a) => Math.max(0, a - 1));
      e.preventDefault();
    } else if (e.key === 'Enter') pick(items[active]);
    else if (e.key === 'Escape') {
      onClose();
      e.stopPropagation();
    }
  };

  const cur = items[active];
  if (copying && copyFrom)
    return (
      <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <EscClose onClose={onClose} />
        <div class="picker">
          <header>
            <div class="muted" style={{ marginBottom: '6px' }}>
              Copia un processor che esiste già su NiFi
            </div>
            <NifiProcList api={copyFrom} onPick={(ref) => onPick({ kind: 'copy', ref })}>
              <button class="btn small" onClick={() => setCopying(false)} title="Torna ai tipi">
                ←
              </button>
            </NifiProcList>
          </header>
          <footer>Le property sensibili non escono da NiFi: vanno reinserite a mano.</footer>
        </div>
      </div>
    );
  return (
    <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <EscClose onClose={onClose} />
      <div class="picker" onKeyDown={onKey}>
        <header>
          <div class="muted" style={{ marginBottom: '6px' }}>
            {title}
          </div>
          <input
            ref={input}
            type="text"
            placeholder="Cerca per nome, tag o descrizione (es. json, http, kafka)…"
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          />
        </header>
        <ul ref={list}>
          {items.map((it, i) => (
            <li
              key={it.kind === 'processor' ? it.def.type + it.def.bundle.version + it.def.bundle.artifact : it.kind}
              class={(i === active ? 'on ' : '') + (it.kind !== 'processor' ? 'special' : '')}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(it)}
            >
              {it.kind === 'processor' ? (
                <>
                  <span class="t">{it.def.shortName}</span>
                  <span class="b">
                    {it.def.bundle.artifact}
                    {catalog.isAmbiguous(it.def.type) ? ` ${it.def.bundle.version}` : ''}
                  </span>
                </>
              ) : (
                <span class="t">{it.label}</span>
              )}
            </li>
          ))}
          {!items.length && <li class="muted">Nessun risultato.</li>}
        </ul>
        <footer>{cur ? (cur.kind === 'processor' ? cur.def.description : cur.help) : ''}</footer>
      </div>
    </div>
  );
}
