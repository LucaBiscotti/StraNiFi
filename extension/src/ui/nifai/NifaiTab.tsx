// nifAI: la bozza in formato compatto per un assistente AI (copia), e la sua risposta di nuovo nella bozza (incolla).
// Niente viene mandato da solo a un servizio esterno: si copia e si incolla dove si vuole.

import { useEffect, useMemo, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { NO_AI_SEL, pruneSel, selectedUids, selectionRows, type AiSel } from '../../model/ai-select.ts';
import { buildPrompt, exportAi, importAi, PROMPT_KINDS, promptExpectsJson, type AiScope, type ImportResult, type PromptKind } from '../../model/ai-format.ts';
import type { Plan } from '../../model/compile.ts';
import { LONG_PROPERTY_CHARS, longProperties, processorsUnder } from '../../model/long-props.ts';
import { withAnswer, withRequest } from '../../model/ai-texts.ts';
import { aiTextsNow, setAiTexts } from '../../storage.ts';
import { processorsInOrder, walkDraft, type GroupNode, type StructureDraft } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { SyncBar } from '../SyncBar.tsx';
import { LogButton } from '../LogButton.tsx';
import { AiSend } from './AiSend.tsx';
import { SelPicker } from './SelPicker.tsx';

interface Props {
  draft: StructureDraft;
  plan: Plan;
  update: (fn: (d: StructureDraft) => void) => void;
  replace: (d: StructureDraft) => void;
  catalog: Catalog;
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  onBack: () => void;
  onStructure: () => void;
}

const val = (e: Event) => (e.target as HTMLInputElement).value;
/** Stima grossolana: il JSON compatto sta sui 3-4 caratteri per token. */
export const estimateTokens = (chars: number) => Math.round(chars / 3.5);

export function NifaiTab({ draft, plan, update, replace, catalog, api, adapter, info, onBack, onStructure }: Props) {
  const groups: GroupNode[] = [];
  walkDraft(draft, (n) => n.kind === 'group' && groups.push(n));
  const procs = processorsInOrder(draft);
  const [scopeSel, setScopeSel] = useState<string>('flow');
  const [sel0, setSel] = useState<AiSel>(NO_AI_SEL);
  const [anonymize, setAnonymize] = useState(false);
  const [kind, setKind] = useState<PromptKind>('edit');
  // Richiesta e risposta restano salvate: chiudere la finestra non le cancella.
  const [request, setRequestState] = useState(() => aiTextsNow().request ?? '');
  const [show, setShow] = useState(false);
  const [answer, setAnswerState] = useState(() => aiTextsNow().answer ?? '');
  const setRequest = (v: string) => {
    setRequestState(v);
    setAiTexts(withRequest(aiTextsNow(), v));
  };
  const setAnswer = (v: string) => {
    setAnswerState(v);
    setAiTexts(withAnswer(aiTextsNow(), v));
  };
  const [checked, setChecked] = useState<ImportResult | null>(null);
  const [undo, setUndo] = useState<StructureDraft | null>(null);
  const [loaded, setLoaded] = useState('');
  const [autoCheck, setAutoCheck] = useState(false);

  // Selezione come il tratto di Autostrade: nel documento vanno i processor inclusi.
  const rows = useMemo(() => selectionRows(draft), [draft]);
  const sel = useMemo(() => pruneSel(draft, sel0), [draft, sel0]);
  const included = useMemo(() => selectedUids(draft, sel), [draft, sel]);
  const picked = rows.filter((r) => r.kind === 'processor' && included.has(r.uid)).map((r) => r.uid);
  const scope: AiScope =
    scopeSel === 'processors' ? { kind: 'processors', uids: picked } : scopeSel.startsWith('g:') ? { kind: 'group', uid: scopeSel.slice(2) } : { kind: 'flow' };
  const exp = useMemo(() => {
    try {
      return exportAi(draft, catalog, { scope, anonymize });
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [draft, catalog, scopeSel, picked.join(), anonymize]);
  const empty = !procs.length && !groups.length && !draft.chain.length;
  const noPick = scope.kind === 'processors' && !picked.length;
  // Property troppo lunghe tra quelle che finiscono nel documento (stesso criterio dell'esportazione).
  const longs = useMemo(() => {
    const g = scopeSel.startsWith('g:') ? groups.find((x) => x.uid === scopeSel.slice(2)) : undefined;
    const inScope = scopeSel === 'processors' ? procs.filter((p) => included.has(p.uid)) : g ? processorsUnder(g) : scopeSel === 'flow' ? procs : [];
    return longProperties(inScope, catalog);
  }, [draft, catalog, scopeSel, included]);

  /** Il testo da mandare; gli id brevi (ed eventuali segnaposto) restano nella bozza per riconoscere la risposta. */
  const make = (what: 'prompt' | 'doc') => () => {
    if ('error' in exp) return null;
    update((d) => (d.ai = exp.ai));
    return what === 'prompt' ? buildPrompt(kind, exp.text, request) : exp.text;
  };

  const check = () => {
    setLoaded('');
    setChecked(importAi(answer, draft, catalog));
  };
  // Risposta del modello collegato: si controlla subito (dopo il ridisegno, con la bozza che ha già gli id brevi).
  useEffect(() => {
    if (!autoCheck) return;
    setAutoCheck(false);
    if (promptExpectsJson(kind)) check();
  }, [autoCheck]);
  const load = () => {
    if (!checked?.draft) return;
    setUndo(draft);
    replace(checked.draft);
    setLoaded(`${checked.changes.length}`);
    setChecked(null);
    setAnswer('');
  };

  return (
    <>
      <div class="nifai">
        <section class="nifai-col">
          <h3>1. Copia per l'AI</h3>
          <p class="muted">
            Il flusso in un formato compatto pensato per un assistente AI (ChatGPT, Claude, un modello locale…): niente UUID,
            posizioni né valori predefiniti. I valori sensibili non escono mai.
          </p>
          {empty ? (
            <div class="hint">La bozza è vuota: costruisci o importa un flusso in Structure.</div>
          ) : (
            <>
              <label class="field">
                <span>Cosa mandare</span>
                <select value={scopeSel} onChange={(e) => setScopeSel(val(e))}>
                  <option value="flow">Tutto il flusso</option>
                  {groups.map((g) => (
                    <option key={g.uid} value={`g:${g.uid}`}>
                      {`Process group "${g.name}"`}
                    </option>
                  ))}
                  <option value="processors">Solo una parte (scegli i componenti)</option>
                </select>
              </label>
              {scope.kind === 'processors' && (
                <SelPicker draft={draft} rows={rows} sel={sel} included={included} onChange={setSel} adapter={adapter} />
              )}
              <label class="check">
                <input type="checkbox" checked={anonymize} onChange={() => setAnonymize(!anonymize)} />
                Anonimizza: host, indirizzi IP, email e valori dei parametri diventano segnaposto (HOST_1, VALUE_1…), rimessi al
                ritorno
              </label>
              <label class="field">
                <span>Cosa chiedere</span>
                <select value={kind} onChange={(e) => setKind(val(e) as PromptKind)}>
                  {PROMPT_KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </label>
              {kind === 'edit' && (
                <textarea
                  class="nifai-request"
                  rows={3}
                  placeholder="es. dopo InvokeHTTP aggiungi un controllo sullo status code e manda gli errori nel gestore Errori"
                  value={request}
                  onInput={(e) => setRequest(val(e))}
                />
              )}
              {!('error' in exp) && longs.length > 0 && (
                <div class="validation nifai-long">
                  <b>{`Property molto lunghe: ${longs.length}`}</b>
                  <div>{`Oltre ${LONG_PROPERTY_CHARS} caratteri, nel documento occupano molto spazio e la risposta dell'assistente può essere tagliata. Accorciale o manda solo la parte che ti serve.`}</div>
                  <ul>
                    {longs.map((l, i) => (
                      <li key={i}>{`${l.processor} · ${l.property}: ${l.chars} caratteri`}</li>
                    ))}
                  </ul>
                </div>
              )}
              {'error' in exp ? (
                <div class="error">{exp.error}</div>
              ) : (
                <>
                  <AiSend
                    build={make('prompt')}
                    copyLabel="Copia richiesta e flusso"
                    copiedNote="Richiesta copiata: incollala nella chat del tuo assistente AI."
                    copyOnly={{ label: 'Copia solo il flusso', build: make('doc'), note: 'Flusso copiato negli appunti.' }}
                    disabled={noPick}
                    onAnswer={(text) => {
                      setAnswer(text);
                      setChecked(null);
                      setAutoCheck(true);
                    }}
                  />
                  <div class="muted nifai-size">
                    {exp.text.length} caratteri · circa {estimateTokens(exp.text.length)} token
                  </div>
                  <h3 class="toggle" onClick={() => setShow(!show)}>
                    {show ? '▾' : '▸'} Documento
                  </h3>
                  {show && (
                    <pre class="nifai-doc" data-no-tr>
                      {exp.text}
                    </pre>
                  )}
                </>
              )}
            </>
          )}
        </section>
        <section class="nifai-col">
          <h3>2. Incolla la risposta</h3>
          {promptExpectsJson(kind) ? (
            <p class="muted">
              Incolla qui tutta la risposta (anche con il testo intorno): StraNiFi cerca il JSON, lo controlla e ti mostra cosa
              cambierebbe. Niente arriva su NiFi senza passare dall'anteprima di "Applica modifiche".
            </p>
          ) : (
            <p class="muted">Per questa richiesta la risposta è un testo da leggere: non c'è niente da importare.</p>
          )}
          <textarea
            class="nifai-answer mono"
            rows={14}
            placeholder={'```json\n{ "format": "stranifi-ai/1", … }\n```'}
            value={answer}
            onInput={(e) => {
              setAnswer(val(e));
              setChecked(null);
            }}
          />
          <div class="row">
            <button class="btn" disabled={!answer.trim()} onClick={check}>
              Controlla
            </button>
            {checked?.draft && (
              <button class="btn primary" disabled={!checked.changes.length} onClick={load}>
                Carica nella bozza
              </button>
            )}
            {undo && (
              <button
                class="btn small"
                onClick={() => {
                  replace(undo);
                  setUndo(null);
                  setLoaded('');
                }}
              >
                Annulla il caricamento
              </button>
            )}
          </div>
          {loaded && (
            <div class="box ok nifai-loaded">
              <div>{`Bozza aggiornata: ${loaded} modifiche.`}</div>
              <div>Controlla in Structure e in Life, poi "Applica modifiche": l'anteprima mostra cosa cambia su NiFi.</div>
              <button class="btn small" onClick={onStructure}>
                Vai a Structure
              </button>
            </div>
          )}
          {checked && (
            <div class="nifai-check">
              {checked.errors.length > 0 && (
                <div class="box error">
                  <b>Da correggere (la bozza non cambia):</b>
                  <ul>
                    {checked.errors.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
              {checked.warnings.length > 0 && (
                <div class="validation">
                  <b>Avvisi</b>
                  <ul>
                    {checked.warnings.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
              {checked.draft &&
                (checked.changes.length ? (
                  <div class="box">
                    <b>Modifiche alla bozza</b>
                    <ul class="nifai-changes">
                      {checked.changes.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div class="muted">Nessuna differenza con la bozza attuale.</div>
                ))}
            </div>
          )}
        </section>
      </div>
      <div class="footer">
        <button class="btn" onClick={onBack}>
          ← Boring stuff
        </button>
        <LogButton warnings={plan.warnings} />
        <SyncBar draft={draft} plan={plan} update={update} api={api} adapter={adapter} info={info} disabled={!plan.components.length} />
      </div>
    </>
  );
}
