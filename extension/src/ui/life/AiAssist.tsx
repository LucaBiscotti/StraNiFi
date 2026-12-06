// Life: "Fatti aiutare dall'AI". Esempio in ingresso e uscita attesa → richiesta da copiare; la risposta incollata
// cambia le property del processor e gli editor di Life (Jolt, JsonPath, regex) la provano subito sull'esempio.

import { useState } from 'preact/hooks';
import type { SpecialEditor } from '../../model/life.ts';
import { lifeAnswer, lifePrompt } from '../../model/ai-prompts.ts';
import type { ImportResult } from '../../model/ai-format.ts';
import { findNode, type ProcessorNode, type StructureDraft } from '../../model/structure.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import { copyText } from '../nifai/NifaiTab.tsx';

const val = (e: Event) => (e.target as HTMLTextAreaElement).value;

/** Dove l'editor di Life tiene il suo esempio: lì mettiamo quello dato all'AI, così il controllo è immediato. */
const SAMPLE_KEYS: Partial<Record<SpecialEditor, [string, string?]>> = {
  jolt: ['joltInput', 'joltExpected'],
  jsonpath: ['sample'],
  regex: ['sample'],
  xpath: ['sample'],
};

export function AiAssist({ draft, node, catalog, update, special, onApplied }: {
  draft: StructureDraft;
  node: ProcessorNode;
  catalog: Catalog;
  update: (fn: (d: StructureDraft) => void) => void;
  special?: SpecialEditor;
  /** Dopo aver applicato la risposta (per mostrare l'editor che la prova). */
  onApplied: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [anonymize, setAnonymize] = useState(false);
  const [answer, setAnswer] = useState('');
  const [checked, setChecked] = useState<(ImportResult & { node?: ProcessorNode }) | null>(null);
  const [note, setNote] = useState('');
  const keys = special ? SAMPLE_KEYS[special] : undefined;
  const m = node.meta ?? {};
  const input = m.aiInput ?? (keys ? (m[keys[0]] ?? '') : '');
  const expected = m.aiExpected ?? (keys?.[1] ? (m[keys[1]] ?? '') : '');
  const ask = m.aiAsk ?? '';
  const setMeta = (k: string, v: string) =>
    update((d) => {
      const n = findNode(d, node.uid)?.node;
      if (n?.kind !== 'processor') return;
      n.meta ??= {};
      n.meta[k] = v;
    });

  const copy = async () => {
    const { text, ai } = lifePrompt(draft, node, catalog, { input, expected, ask, anonymize });
    try {
      await copyText(text);
      update((d) => (d.ai = ai));
      setNote('Richiesta copiata: incollala nella chat del tuo assistente AI, poi incolla qui sotto la risposta.');
    } catch {
      setNote('Non riesco a copiare negli appunti.');
    }
  };

  const apply = () => {
    const res = checked;
    if (!res?.node || !res.draft) return;
    const fresh = res.node;
    update((d) => {
      const n = findNode(d, node.uid)?.node;
      if (n?.kind !== 'processor') return;
      n.properties = fresh.properties;
      n.touched = fresh.touched;
      n.extraRels = fresh.extraRels;
      if (keys) {
        n.meta ??= {};
        if (input.trim()) n.meta[keys[0]] = input;
        if (keys[1] && expected.trim()) n.meta[keys[1]] = expected;
      }
      d.ai = res.draft!.ai;
    });
    setChecked(null);
    setAnswer('');
    setNote(
      keys
        ? "Applicato. Qui sopra l'editor prova la nuova configurazione sull'esempio."
        : 'Applicato. Per provarlo con flowfile veri: "Applica modifiche", poi Autostrade sul processor.',
    );
    if (keys) onApplied();
  };

  return (
    <div class="ai-assist" data-el-ignore>
      <h3 class="toggle" onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} Fatti aiutare dall'AI
      </h3>
      {open && (
        <>
          <p class="muted">
            Descrivi cosa deve fare il processor e, se serve, un esempio in ingresso e l'uscita attesa. Copia la richiesta nella
            chat del tuo assistente AI e incolla qui la risposta: le property vengono controllate e applicate alla bozza.
          </p>
          <label class="field">
            <span>Cosa deve fare</span>
            <textarea rows={2} value={ask} placeholder="es. estrai codice fiscale e data di nascita dal testo" onInput={(e) => setMeta('aiAsk', val(e))} />
          </label>
          <div class="ai-io">
            <label class="field">
              <span>Esempio in ingresso</span>
              <textarea class="mono" rows={6} value={input} onInput={(e) => setMeta('aiInput', val(e))} />
            </label>
            <label class="field">
              <span>Uscita attesa</span>
              <textarea class="mono" rows={6} value={expected} onInput={(e) => setMeta('aiExpected', val(e))} />
            </label>
          </div>
          <label class="check">
            <input type="checkbox" checked={anonymize} onChange={() => setAnonymize(!anonymize)} />
            Anonimizza gli esempi (lettere → x/X, cifre → 9: resta la forma, non i dati) e gli host
          </label>
          <div class="row">
            <button class="btn primary" disabled={!ask.trim() && !input.trim()} onClick={copy}>
              Copia richiesta
            </button>
            {note && <span class="muted">{note}</span>}
          </div>
          <label class="field">
            <span>Risposta dell'AI</span>
            <textarea
              class="mono"
              rows={6}
              placeholder={'```json\n{"properties": { … }}\n```'}
              value={answer}
              onInput={(e) => {
                setAnswer(val(e));
                setChecked(null);
              }}
            />
          </label>
          <div class="row">
            <button class="btn" disabled={!answer.trim()} onClick={() => setChecked(lifeAnswer(answer, draft, node, catalog))}>
              Controlla
            </button>
            {checked?.node && checked.changes.length > 0 && (
              <button class="btn primary" onClick={apply}>
                Applica al processor
              </button>
            )}
          </div>
          {checked && (
            <div class="nifai-check">
              {checked.errors.length > 0 && (
                <div class="box error">
                  <ul>
                    {checked.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
              {checked.warnings.length > 0 && (
                <div class="validation">
                  <ul>
                    {checked.warnings.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
              {checked.node &&
                (checked.changes.length ? (
                  <ul class="nifai-changes">
                    {checked.changes.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                ) : (
                  <div class="muted">Nessuna differenza con la configurazione attuale.</div>
                ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
