// Risultati di un test: controlli, poi per ogni uscita i flowfile con attributi evidenziati e contenuto.

import { useState } from 'preact/hooks';
import { debugPack } from '../../model/ai-prompts.ts';
import { withExpected } from '../../model/ai-texts.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import { aiTextsNow, setAiTexts } from '../../storage.ts';
import { AiSend } from '../nifai/AiSend.tsx';
import { ProcStats } from '../ProcStats.tsx';
import { ReportBar } from './ReportBar.tsx';
import {
  attrDiff,
  checkAttr,
  durationText,
  evaluate,
  prettyContent,
  SAMPLE_ATTR,
  type CapturedFlowFile,
  type ExitResult,
  type HwNode,
  type HwTest,
  type Outcome,
  type RunResult,
  type Sample,
  type Timing,
} from '../../model/highway.ts';

const STOP: Record<RunResult['stop'], string> = {
  done: 'tutti i flowfile sono usciti dal tratto',
  idle: 'il tratto si è fermato con flowfile ancora dentro',
  max: 'raggiunto il massimo di flowfile in uscita',
  timeout: 'tempo scaduto',
  cancelled: 'interrotto',
};

/** TEMPO: il cronometro, e chi non è arrivato al traguardo. */
function TimingPanel({ t, stop, keepSchedule, original }: { t: Timing; stop: RunResult['stop']; keepSchedule?: boolean; original?: boolean }) {
  const arrived = t.arrived.reduce((n, a) => n + a.count, 0);
  const lost = t.elsewhere.filter((e) => !e.terminated);
  const dropped = t.elsewhere.filter((e) => e.terminated);
  return (
    <div class={'timing ' + (t.complete ? 'good' : 'bad')}>
      <div class="timing-main">
        <span class="timing-clock">⏱ {t.totalMs !== undefined ? (t.how === 'poll' ? '~' : '') + durationText(t.totalMs) : '—'}</span>
        <span class="muted">dalla partenza all'ultimo flowfile arrivato al traguardo</span>
      </div>
      {t.totalMs !== undefined && (
        <div class="muted">
          {arrived} flowfile arrivati
          {t.firstMs !== undefined ? ` · primo arrivo dopo ${durationText(t.firstMs)}` : ''}
          {t.totalMs > 0 ? ` · ${((arrived * 1000) / t.totalMs).toFixed(1).replace('.', ',')} al secondo` : ''}
        </div>
      )}
      {t.arrived.length > 1 && (
        <ul>
          {t.arrived.map((a, i) => (
            <li key={i}>
              {a.label}: {a.count}
            </li>
          ))}
        </ul>
      )}
      <div>{t.complete ? '✓ Tutti i flowfile partiti sono arrivati al traguardo.' : '⚠ Non tutti i flowfile partiti sono arrivati al traguardo: il tempo è parziale.'}</div>
      {stop !== 'done' && <div class="muted">Il test si è fermato prima della fine: {STOP[stop]}.</div>}
      {lost.length > 0 && (
        <div>
          Usciti dal percorso senza arrivare:
          <ul>
            {lost.map((e, i) => (
              <li key={i}>
                {e.label}: {e.count}
              </li>
            ))}
          </ul>
        </div>
      )}
      {t.stuck > 0 && <div>Rimasti dentro il percorso: {t.stuck}</div>}
      {dropped.length > 0 && (
        <div class="muted">
          Finiti per strada su relationship terminate (nel flusso vero si fermano lì):{' '}
          {dropped.map((e) => `${e.label} (${e.count})`).join(', ')}
        </div>
      )}
      <div class="muted">
        {original
          ? `Sui processor originali: l'ultimo arrivo è quello visto dal controllo periodico dei contatori del traguardo (± ${durationText(t.precisionMs ?? 0)}). Chi esce dal percorso senza arrivare non si vede.`
          : t.how === 'nifi'
            ? 'Misurato con i tempi di coda di NiFi, al millisecondo.'
            : `Misura approssimata (± ${durationText(t.precisionMs ?? 0)}): più di 100 flowfile al traguardo, l'ultimo arrivo è quello visto dal controllo periodico.`}{' '}
        {original ? '' : keepSchedule ? 'I processor hanno girato con lo scheduling del flusso vero.' : 'Nella copia i processor girano senza attese di scheduling (0 s).'}
      </div>
    </div>
  );
}

const mark = (ok: boolean | null) => (ok === true ? '✓' : ok === false ? '✗' : '–');

function FlowFileCard({ ff, n, test, samples, onUseAsSample }: { ff: CapturedFlowFile; n: number; test: HwTest; samples: Sample[]; onUseAsSample?: (s: Sample) => void }) {
  const [all, setAll] = useState(false);
  const [full, setFull] = useState(false);
  const diff = attrDiff(ff.attributes, samples);
  const hl = test.expect.attrs.filter((a) => a.name.trim());
  const hlNames = new Set(hl.map((a) => a.name));
  const changed = diff.filter((d) => d.change !== 'same' && !hlNames.has(d.name));
  const from = ff.attributes[SAMPLE_ATTR];
  const text = ff.content !== undefined ? prettyContent(ff.content) : undefined;
  const LIMIT = 4000;
  return (
    <div class="ff">
      <div class="row ff-head">
        <b>#{n}</b>
        <span class="muted grow">
          {ff.size} byte{from ? ` · dall'esempio ${from}` : ''}
        </span>
        {onUseAsSample && <button
          class="btn small"
          title="Usa questo flowfile come esempio in ingresso"
          disabled={ff.content === undefined && ff.base64 === undefined}
          onClick={() =>
            onUseAsSample({
              content: ff.content ?? ff.base64 ?? '',
              ...(ff.content === undefined ? { encoding: 'base64' as const, fileName: ff.attributes.filename, size: ff.size } : {}),
              attributes: Object.entries(ff.attributes)
                .filter(([k]) => k !== 'uuid' && k !== SAMPLE_ATTR)
                .map(([name, value]) => ({ name, value })),
              copies: 1,
            })
          }
        >
          → esempio
        </button>}
      </div>
      {hl.length > 0 && (
        <table class="attrs hl">
          <tbody>
            {hl.map((r, i) => {
              const ok = checkAttr(r, ff.attributes);
              const v = ff.attributes[r.name];
              return (
                <tr key={i} class={ok === false ? 'bad' : ok === true ? 'good' : ''}>
                  <td class="mk">{r.op === 'show' ? '★' : mark(ok)}</td>
                  <th>{r.name}</th>
                  <td class="mono">{v === undefined ? <span class="muted">(assente)</span> : v}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {changed.length > 0 && (
        <table class="attrs">
          <tbody>
            {changed.map((d) => (
              <tr key={d.name} class={d.change}>
                <td class="mk">{d.change === 'new' ? '+' : '~'}</td>
                <th>{d.name}</th>
                <td class="mono">
                  {d.value}
                  {d.before !== undefined && <span class="muted"> (era {d.before})</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button class="link-btn" onClick={() => setAll(!all)}>
        {all ? '▾' : '▸'} tutti gli attributi ({diff.length})
      </button>
      {all && (
        <table class="attrs all">
          <tbody>
            {diff.map((d) => (
              <tr key={d.name}>
                <td class="mk" />
                <th>{d.name}</th>
                <td class="mono">{d.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {test.expect.showContent &&
        (ff.tooBig ? (
          <div class="muted">Contenuto troppo grande per l'anteprima.</div>
        ) : ff.binary ? (
          <div class="muted row">
            Contenuto binario.
            {ff.base64 && (
              <a class="btn small" download={ff.attributes.filename || `flowfile-${n}.bin`} href={`data:application/octet-stream;base64,${ff.base64}`}>
                ⬇ Scarica
              </a>
            )}
          </div>
        ) : text === '' ? (
          <div class="muted">Contenuto vuoto.</div>
        ) : (
          text !== undefined && (
            <>
              <pre class="content">{full || text.length <= LIMIT ? text : text.slice(0, LIMIT) + '\n…'}</pre>
              {text.length > LIMIT && (
                <button class="link-btn" onClick={() => setFull(!full)}>
                  {full ? 'accorcia' : `mostra tutto (${text.length} caratteri)`}
                </button>
              )}
            </>
          )
        ))}
    </div>
  );
}

function ExitBlock({ ex, test, samples, onUseAsSample }: { ex: ExitResult; test: HwTest; samples: Sample[]; onUseAsSample?: (s: Sample) => void }) {
  const [open, setOpen] = useState(ex.count > 0);
  const want = test.expect.counts[ex.key];
  return (
    <div class={'exit-block' + (ex.count ? '' : ' empty-exit')}>
      <div class="row exit-head" onClick={() => setOpen(!open)}>
        <span class="muted">{ex.count ? (open ? '▾' : '▸') : ' '}</span>
        <b class="grow">
          {ex.label}{' '}
          <span class="muted">{ex.terminated ? '· terminata nel flusso' : ex.to.length ? `· nel flusso andrebbe a ${ex.to.join(', ')}` : ''}</span>
        </b>
        <span class="count big">{ex.count}</span>
        {want && <span class="muted">attesi {want.min ?? 0}{want.max !== want.min ? `–${want.max ?? '∞'}` : ''}</span>}
      </div>
      {open && ex.count > 0 && (
        <div class="ffs">
          {ex.flowfiles.map((f, i) => (
            <FlowFileCard key={f.uuid} ff={f} n={i + 1} test={test} samples={samples} onUseAsSample={onUseAsSample} />
          ))}
          {ex.count > ex.flowfiles.length && <div class="muted">Mostrati {ex.flowfiles.length} flowfile su {ex.count}.</div>}
        </div>
      )}
    </div>
  );
}

/** "Perché fallisce?": tutto quello che serve a un assistente AI, da copiare. */
function AiDebug({ start, catalog, test, result, outcomes, flow }: {
  start: HwNode;
  catalog?: Catalog | null;
  test: HwTest;
  result: RunResult;
  outcomes: Outcome[];
  flow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // "Cosa ti aspettavi" resta salvato per processor: chiudere la finestra non lo cancella.
  const [expected, setExpectedState] = useState(() => aiTextsNow().expected?.[start.id] ?? '');
  const setExpected = (v: string) => {
    setExpectedState(v);
    setAiTexts(withExpected(aiTextsNow(), start.id, v));
  };
  const [anonymize, setAnonymize] = useState(false);
  const [reply, setReply] = useState('');
  const make = () => {
    const descs = start.type ? catalog?.processor({ type: start.type, bundle: start.bundle })?.propertyDescriptors : undefined;
    return debugPack({ node: start, descs, test, result, outcomes, expected, anonymize, flow });
  };
  return (
    <div class="ai-debug">
      <h3 class="toggle" onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} Chiedi all'AI perché non va
      </h3>
      {open && (
        <>
          <p class="muted">
            Processor (in formato compatto), flowfile in ingresso, uscite, messaggi di errore e controlli non rispettati, in un
            testo da incollare nella chat del tuo assistente AI.
          </p>
          <label class="field">
            <span>Cosa ti aspettavi (facoltativo)</span>
            <textarea rows={2} value={expected} placeholder="es. il campo data dovrebbe uscire come 2024-01-31" onInput={(e) => setExpected((e.target as HTMLTextAreaElement).value)} />
          </label>
          <label class="check">
            <input type="checkbox" checked={anonymize} onChange={() => setAnonymize(!anonymize)} />
            Anonimizza contenuti, attributi e host (resta la forma dei dati, non i valori)
          </label>
          <AiSend build={make} copyLabel="Copia per l'AI" copiedNote="Copiato: incollalo nella chat del tuo assistente AI." onAnswer={setReply} />
          {reply && (
            <div class="ai-reply" data-no-tr>
              {reply}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function Results({ result, test, onUseAsSample, onRemoveKept, start, catalog, flow }: {
  result?: RunResult;
  test: HwTest;
  /** Assente per un test di un altro process group: il flowfile non si può usare come esempio qui. */
  onUseAsSample?: (s: Sample) => void;
  onRemoveKept: (id: string) => void;
  /** Processor provato (o primo del tratto): per il pacchetto da dare all'AI. */
  start?: HwNode;
  catalog?: Catalog | null;
  flow?: boolean;
}) {
  if (!result) return <div class="hint">Esegui il test per vedere qui i flowfile in uscita.</div>;
  const outcomes = result.error ? [] : evaluate(test.expect, result, test);
  const bad = outcomes.filter((o) => o.ok === false).length;
  const good = outcomes.filter((o) => o.ok === true).length;
  const total = result.exits.reduce((n, e) => n + e.count, 0);
  const errors = result.bulletins.filter((b) => b.level === 'ERROR' || b.level === 'WARNING');
  return (
    <div class="hw-results">
      {result.error ? (
        <div class="verdict bad">Il test non è andato a buon fine.</div>
      ) : (
        <div class={'verdict ' + (bad ? 'bad' : good ? 'good' : '')}>
          {bad ? `${bad} controlli non rispettati` : good ? 'Tutti i controlli rispettati' : 'Test eseguito'} · {total} flowfile in uscita ·{' '}
          {(result.durationMs / 1000).toFixed(1)} s · {STOP[result.stop]}
        </div>
      )}
      {result.error && <div class="error">{result.error}</div>}
      {result.timing && <TimingPanel t={result.timing} stop={result.stop} keepSchedule={test.keepSchedule} original={result.timing.original} />}
      {result.procStats && <ProcStats stats={result.procStats} title="Processor eseguiti" />}
      <ReportBar key={result.endedAt} result={result} test={test} title={start ? [...start.path, start.name].join(' / ') : 'test'} flow={flow} />
      {start && <AiDebug key={start.id} start={start} catalog={catalog} test={test} result={result} outcomes={outcomes} flow={flow} />}
      {outcomes.length > 0 && (
        <ul class="outcomes">
          {outcomes.map((o, i) => (
            <li key={i} class={o.ok === true ? 'good' : o.ok === false ? 'bad' : 'na'}>
              <span class="mk">{mark(o.ok)}</span> {o.label} {o.detail && <span class="muted">— {o.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      {errors.length > 0 && (
        <div class="validation">
          <b>Messaggi dei processor</b>
          <ul>
            {errors.map((b, i) => (
              <li key={i}>
                <b>{b.source}</b>: {b.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.stuck.length > 0 && (
        <div class="validation">
          <b>Flowfile rimasti dentro il tratto</b>
          <ul>
            {result.stuck.map((s, i) => (
              <li key={i}>
                {s.label}: {s.count}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.notes.map((n, i) => (
        <div key={i} class="muted note-line">
          ℹ {n}
        </div>
      ))}
      {result.keptGroupId && (
        <button class="btn small" onClick={() => onRemoveKept(result.keptGroupId!)}>
          Rimuovi il gruppo di test
        </button>
      )}
      {result.exits.map((ex) => (
        <ExitBlock key={ex.key} ex={ex} test={test} samples={result.samples} onUseAsSample={onUseAsSample} />
      ))}
    </div>
  );
}
