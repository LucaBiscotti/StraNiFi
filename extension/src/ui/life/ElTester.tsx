// Tester dell'Expression Language: espressione + attributi di esempio → risultato calcolato subito in locale
// (model/el-eval.ts), con "Verifica con NiFi" tramite l'interfaccia Advanced di JoltTransformJSON.

import { useEffect, useState } from 'preact/hooks';
import { evaluateEl, nifiCheckSpec, parseAttributes, readNifiCheck } from '../../model/el-eval.ts';
import { runOnNiFi } from '../../model/jolt.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { TextField } from './ElHelp.tsx';

const STORE = 'stranifi:el-tester';
const TYPE_LABEL = { string: 'testo', boolean: 'vero/falso', number: 'numero intero', decimal: 'numero decimale', date: 'data', null: 'vuoto' } as const;

function loadSaved(): { expr: string; attrs: string } {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    return { expr: typeof v.expr === 'string' ? v.expr : '', attrs: typeof v.attrs === 'string' ? v.attrs : 'filename=report_2026-12-12.csv\nmime.type=text/csv\nfileSize=1500' };
  } catch {
    return { expr: '', attrs: '' };
  }
}

export function ElTester({ field, api, version }: { field: () => TextField | undefined; api?: NiFiApi; version?: string }) {
  const [saved] = useState(loadSaved);
  const [expr, setExpr] = useState(saved.expr);
  const [attrs, setAttrs] = useState(saved.attrs);
  const [nifi, setNifi] = useState<{ ok: boolean; text: string; same?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem(STORE, JSON.stringify({ expr, attrs }));
    } catch {
      /* localStorage pieno o non disponibile: non importa */
    }
    setNifi(null);
  }, [expr, attrs]);

  const parsed = parseAttributes(attrs);
  const res = expr.trim() ? evaluateEl(expr, { attributes: parsed.attributes }) : null;

  const take = () => {
    const el = field();
    if (!el || !el.isConnected) return setNote('Clicca prima nel campo da provare.');
    setExpr(el.value);
    setNote('');
  };
  const put = () => {
    const el = field();
    if (!el || !el.isConnected) return setNote('Clicca prima nel campo in cui vuoi metterla.');
    el.focus();
    el.setRangeText(expr, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    setNote('');
  };
  const verify = async () => {
    const spec = nifiCheckSpec(expr);
    if (!api || !version || !spec) return;
    setBusy(true);
    try {
      const out = readNifiCheck(await runOnNiFi(api, version, 'jolt-transform-chain', spec, '{}', parsed.attributes));
      if (out === undefined) setNifi({ ok: false, text: 'Risposta di NiFi inattesa.' });
      else setNifi({ ok: true, text: out, same: res?.ok && !res.volatile && !res.unsupported.length ? out === res.value : undefined });
    } catch (e) {
      setNifi({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="el-tester">
      <div class="row">
        <b class="grow">Prova un'espressione</b>
        <button class="btn small" onClick={take} title="Copia qui il valore dell'ultimo campo in cui hai cliccato">
          Prendi dal campo
        </button>
        <button class="btn small" disabled={!expr} onClick={put} title="Inserisce l'espressione nell'ultimo campo in cui hai cliccato">
          Metti nel campo
        </button>
      </div>
      <textarea class="mono" rows={2} spellcheck={false} value={expr} placeholder="${filename:substringBefore('.'):toUpper()}" onInput={(e) => setExpr((e.target as HTMLTextAreaElement).value)} />
      <label class="field">
        <span>Attributi di esempio (nome=valore, uno per riga, o un JSON)</span>
        <textarea class="mono" rows={3} spellcheck={false} value={attrs} onInput={(e) => setAttrs((e.target as HTMLTextAreaElement).value)} />
      </label>
      {parsed.errors.map((e) => (
        <div class="error" key={e}>
          {e}
        </div>
      ))}
      {note && <div class="muted">{note}</div>}
      {res && (
        <div class="el-result">
          {res.ok ? (
            <>
              <div class="row">
                <span class="muted">Risultato ({TYPE_LABEL[res.type]})</span>
                {res.volatile && <span class="muted">· cambia a ogni valutazione (now, UUID, random)</span>}
              </div>
              <pre class="mono el-value">{res.value === '' ? ' ' : res.value}</pre>
            </>
          ) : (
            <div class="error">{res.error}</div>
          )}
          {res.unsupported.length > 0 && (
            <div class="warn-text">
              Qui non si calcola: <span class="mono">{res.unsupported.join(', ')}</span>. Il risultato non è affidabile: usa Verifica con NiFi.
            </div>
          )}
        </div>
      )}
      {api && version && expr.trim() && (
        <div class="row" style={{ marginTop: '6px' }}>
          <button class="btn small" disabled={busy || !nifiCheckSpec(expr)} onClick={verify} title="Fa calcolare l'espressione a questo NiFi con gli stessi attributi (nessun flowfile, niente viene modificato)">
            {busy ? 'Verifico…' : 'Verifica con NiFi'}
          </button>
          {nifi && (
            <span class={nifi.ok ? (nifi.same === false ? 'error' : 'ok') : 'error'}>
              {!nifi.ok ? 'NiFi segnala un errore' : nifi.same === false ? 'NiFi dà un risultato diverso: fa fede NiFi' : nifi.same ? 'NiFi dà lo stesso risultato ✓' : 'Risultato di NiFi'}
            </span>
          )}
        </div>
      )}
      {nifi && (nifi.same === false || !nifi.ok || nifi.same === undefined) && <pre class="mono el-value">{nifi.text}</pre>}
    </div>
  );
}
