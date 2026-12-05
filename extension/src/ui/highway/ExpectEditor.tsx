// Output atteso: quanti flowfile per uscita, attributi da evidenziare o controllare, contenuto.

import { useState } from 'preact/hooks';
import { ATTR_OPS, CONTENT_OPS, type AttrOp, type ContentOp, type ExitDef, type HwTest } from '../../model/highway.ts';

type UpdateTest = (fn: (t: HwTest) => void) => void;
const val = (e: Event) => (e.target as HTMLInputElement).value;
const num = (e: Event) => (val(e) === '' ? undefined : Math.max(0, Math.floor(+val(e))));

function ExitSelect({ exits, value, onChange }: { exits: ExitDef[]; value?: string; onChange: (v?: string) => void }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(val(e) || undefined)}>
      <option value="">tutte le uscite</option>
      {exits.map((x) => (
        <option key={x.key} value={x.key}>
          {x.label}
        </option>
      ))}
    </select>
  );
}

export function ExpectEditor({ test, update, exits, suggestions }: { test: HwTest; update: UpdateTest; exits: ExitDef[]; suggestions: string[] }) {
  const [name, setName] = useState('');
  const exp = test.expect;
  const addAttr = (n: string) => {
    const v = n.trim();
    if (!v || exp.attrs.some((a) => a.name === v && a.op === 'show')) return;
    update((t) => t.expect.attrs.push({ name: v, op: 'show' }));
    setName('');
  };
  const unused = suggestions.filter((s) => !exp.attrs.some((a) => a.name === s));
  return (
    <div class="hw-expect">
      <h3>Flowfile attesi per uscita</h3>
      {!exits.length ? (
        <p class="muted">Nessuna uscita: scegli il tratto da provare.</p>
      ) : (
        <div class="exp-exits">
          {exits.map((x) => {
            const r = exp.counts[x.key] ?? {};
            const set = (k: 'min' | 'max', v?: number) =>
              update((t) => {
                const next = { ...(t.expect.counts[x.key] ?? {}), [k]: v };
                if (v === undefined) delete next[k];
                if (next.min === undefined && next.max === undefined) delete t.expect.counts[x.key];
                else t.expect.counts[x.key] = next;
              });
            return (
              <div class="exp-exit" key={x.key}>
                <span class="grow">
                  {x.label}{' '}
                  <span class="muted">{x.terminated ? '(terminata nel flusso)' : x.to.length ? `→ ${x.to.join(', ')}` : ''}</span>
                </span>
                <input type="number" min={0} placeholder="min" value={r.min ?? ''} onInput={(e) => set('min', num(e))} />
                <input type="number" min={0} placeholder="max" value={r.max ?? ''} onInput={(e) => set('max', num(e))} />
                <button class="btn small" title="Esattamente zero" onClick={() => update((t) => (t.expect.counts[x.key] = { min: 0, max: 0 }))}>
                  0
                </button>
              </div>
            );
          })}
        </div>
      )}

      <h3>Attributi da evidenziare</h3>
      <p class="muted" style={{ marginTop: 0 }}>
        Compaiono in cima a ogni flowfile nei risultati. Con una condizione diventano anche un controllo.
      </p>
      {exp.attrs.map((a, i) => {
        const op = ATTR_OPS.find((o) => o.v === a.op)!;
        return (
          <div class="exp-attr" key={i}>
            <input type="text" class="mono" value={a.name} onInput={(e) => update((t) => (t.expect.attrs[i].name = val(e)))} />
            <select value={a.op} onChange={(e) => update((t) => (t.expect.attrs[i].op = val(e) as AttrOp))}>
              {ATTR_OPS.map((o) => (
                <option key={o.v} value={o.v}>
                  {o.label}
                </option>
              ))}
            </select>
            {op.needsValue ? (
              <input type="text" class="mono" value={a.value ?? ''} placeholder={a.op === 'matches' ? 'regex' : 'valore'} onInput={(e) => update((t) => (t.expect.attrs[i].value = val(e)))} />
            ) : (
              <span />
            )}
            {a.op !== 'show' ? <ExitSelect exits={exits} value={a.exit} onChange={(v) => update((t) => (t.expect.attrs[i].exit = v))} /> : <span />}
            <button class="btn small" onClick={() => update((t) => t.expect.attrs.splice(i, 1))}>
              ×
            </button>
          </div>
        );
      })}
      <div class="row">
        <input type="text" class="mono" style={{ maxWidth: '280px' }} placeholder="nome attributo" value={name} onInput={(e) => setName(val(e))} onKeyDown={(e) => e.key === 'Enter' && addAttr(name)} />
        <button class="btn small" disabled={!name.trim()} onClick={() => addAttr(name)}>
          + Evidenzia
        </button>
      </div>
      {unused.length > 0 && (
        <div class="chips" style={{ marginTop: '8px' }}>
          <span class="muted">Suggeriti:</span>
          {unused.slice(0, 20).map((s) => (
            <button key={s} class="chip" onClick={() => addAttr(s)}>
              + {s}
            </button>
          ))}
        </div>
      )}

      <h3>Contenuto</h3>
      <label class="check">
        <input type="checkbox" checked={exp.showContent} onChange={() => update((t) => (t.expect.showContent = !t.expect.showContent))} />
        Mostra il contenuto dei flowfile nei risultati
      </label>
      {exp.content.map((c, i) => (
        <div class="exp-content" key={i}>
          <div class="row">
            <span class="muted">Il contenuto</span>
            <select style={{ width: 'auto' }} value={c.op} onChange={(e) => update((t) => (t.expect.content[i].op = val(e) as ContentOp))}>
              {CONTENT_OPS.map((o) => (
                <option key={o.v} value={o.v}>
                  {o.label}
                </option>
              ))}
            </select>
            <span class="muted">su</span>
            <ExitSelect exits={exits} value={c.exit} onChange={(v) => update((t) => (t.expect.content[i].exit = v))} />
            <button class="btn small" onClick={() => update((t) => t.expect.content.splice(i, 1))}>
              ×
            </button>
          </div>
          <textarea class="mono" rows={3} value={c.value} onInput={(e) => update((t) => (t.expect.content[i].value = val(e)))} />
        </div>
      ))}
      <button class="btn small" onClick={() => update((t) => t.expect.content.push({ op: 'contains', value: '', exit: exits[0]?.key }))}>
        + Controllo sul contenuto
      </button>
    </div>
  );
}
