// nifAI: scelta dei componenti da mettere nel documento, come il tratto di Autostrade (FLOW):
// spunta per includere/escludere, ▶ per partire da un componente, ■ per fermarsi dopo un componente.

import { useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { applySel, includeOnly, NO_AI_SEL, onlyThese, type AiSel, type SelRow } from '../../model/ai-select.ts';
import type { StructureDraft } from '../../model/structure.ts';
import { shortType } from '../../nifi/types.ts';

interface Props {
  draft: StructureDraft;
  rows: SelRow[];
  sel: AiSel;
  /** uid dei componenti inclusi (calcolati da sel). */
  included: Set<string>;
  onChange: (s: AiSel) => void;
  adapter: UiAdapter;
}

export function SelPicker({ draft, rows, sel, included, onChange, adapter }: Props) {
  const [note, setNote] = useState('');
  const excluded = new Set(sel.excluded);
  const ends = new Set(sel.ends);
  const procs = rows.filter((r) => r.kind === 'processor');
  const picked = procs.filter((r) => included.has(r.uid)).length;
  const bound = Object.keys(draft.bindings ?? {}).length > 0;

  const fromCanvas = async () => {
    setNote('');
    const canvas = new Set((await adapter.selection().catch(() => [])).map((s) => s.id));
    const uids = rows.filter((r) => canvas.has(draft.bindings[r.uid])).map((r) => r.uid);
    if (!uids.length) {
      setNote('Sul canvas non è selezionato niente che sia nella bozza.');
      return;
    }
    onChange(onlyThese(draft, uids));
  };

  return (
    <div class="nifai-sel">
      <p class="muted">Spunta i componenti da includere, ▶ per partire da un componente, ■ per fermarti dopo un componente.</p>
      <div class="row">
        <button class="btn small" onClick={() => onChange(NO_AI_SEL)} title="Toglie inizio, fini ed esclusioni">
          Tutti
        </button>
        <button class="btn small" onClick={() => onChange(onlyThese(draft, []))}>
          Nessuno
        </button>
        {bound && (
          <button class="btn small" onClick={fromCanvas} title="Solo i componenti selezionati sul canvas di NiFi (un gruppo con tutto il suo contenuto)">
            Dalla selezione del canvas
          </button>
        )}
        <span class="muted nifai-sel-count">{`Nel documento: ${picked} processor su ${procs.length}`}</span>
      </div>
      {note && <div class="muted">{note}</div>}
      <ul class="node-list nifai-pick">
        {rows.map((r) => {
          const off = excluded.has(r.uid) || r.parents.some((p) => excluded.has(p));
          const isStart = sel.start === r.uid;
          const isEnd = ends.has(r.uid);
          return (
            <li key={r.uid} class={(included.has(r.uid) ? 'in' : 'off') + (off ? ' ex' : '')} style={{ paddingLeft: `${4 + r.depth * 14}px` }}>
              <input
                type="checkbox"
                checked={!off}
                disabled={isStart}
                title={off ? 'Escluso dal documento' : 'Incluso (se raggiungibile dall\'inizio)'}
                onChange={() => onChange(off ? includeOnly(draft, sel, r.uid) : applySel(sel, 'exclude', r.uid))}
              />
              <span class="grow nm" title={r.type ? shortType(r.type) : r.kind}>
                <span data-no-tr>{r.kind === 'funnel' && !r.name ? 'Funnel' : r.name}</span>
                {r.kind === 'processor' && r.type && <span class="muted" data-no-tr>{` ${shortType(r.type)}`}</span>}
                {r.kind === 'group' && <span class="muted"> (gruppo)</span>}
                {r.kind === 'funnel' && <span class="muted"> (funnel)</span>}
              </span>
              <button class={'role-btn' + (isStart ? ' on' : '')} title="Il documento parte da qui" onClick={() => onChange(applySel(sel, 'start', r.uid))}>
                ▶
              </button>
              <button class={'role-btn' + (isEnd ? ' on' : '')} title="Il documento si ferma dopo questo" onClick={() => onChange(applySel(sel, 'end', r.uid))}>
                ■
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
