// Ingresso del test: flowfile di esempio (contenuto + attributi), oppure esecuzioni di un processor sorgente.

import { useState } from 'preact/hooks';
import { emptySample, prettyContent, SAMPLE_ATTR, type HwEdge, type HwNode, type HwTest, type Sample } from '../../model/highway.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { flowFileAttributes, flowFileContent, listQueue } from '../../nifi/queues.ts';

type UpdateTest = (fn: (t: HwTest) => void) => void;
const val = (e: Event) => (e.target as HTMLInputElement).value;
const num = (e: Event) => (val(e) === '' ? undefined : Math.max(0, Math.floor(+val(e))));

function SampleCard({ sample, index, onChange, onRemove }: { sample: Sample; index: number; onChange: (s: Sample) => void; onRemove?: () => void }) {
  const [newAttr, setNewAttr] = useState('');
  const setAttr = (i: number, patch: Partial<Sample['attributes'][number]>) =>
    onChange({ ...sample, attributes: sample.attributes.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const add = () => {
    const name = newAttr.trim();
    if (!name) return;
    onChange({ ...sample, attributes: [...sample.attributes, { name, value: '' }] });
    setNewAttr('');
  };
  return (
    <div class="sample">
      <div class="row">
        <b class="grow">Esempio {index + 1}</b>
        <label class="row muted">
          copie
          <input type="number" min={1} max={10000} value={sample.copies} onInput={(e) => onChange({ ...sample, copies: Math.max(1, num(e) ?? 1) })} />
        </label>
        <button class="btn small" title="Indenta il JSON" onClick={() => onChange({ ...sample, content: prettyContent(sample.content) })}>
          {'{ }'}
        </button>
        {onRemove && (
          <button class="btn small danger" onClick={onRemove} title="Togli questo esempio">
            ×
          </button>
        )}
      </div>
      <textarea class="mono" rows={6} placeholder="Contenuto del flowfile (JSON, CSV, testo…)" value={sample.content} onInput={(e) => onChange({ ...sample, content: val(e) })} />
      <div class="attr-grid">
        {sample.attributes.map((a, i) => (
          <div class="attr-row" key={i}>
            <input type="text" class="mono" value={a.name} onInput={(e) => setAttr(i, { name: val(e) })} />
            <input type="text" class="mono" value={a.value} placeholder="valore (anche EL)" onInput={(e) => setAttr(i, { value: val(e) })} />
            <button class="btn small" onClick={() => onChange({ ...sample, attributes: sample.attributes.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        <div class="attr-row">
          <input type="text" class="mono" placeholder="nuovo attributo (es. mime.type)" value={newAttr} onInput={(e) => setNewAttr(val(e))} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <span />
          <button class="btn small" onClick={add} disabled={!newAttr.trim()}>
            + Attributo
          </button>
        </div>
      </div>
    </div>
  );
}

export function InputEditor({ test, update, start, incoming, api, flow }: {
  test: HwTest;
  update: UpdateTest;
  start?: HwNode;
  /** Connessioni che entrano nell'inizio nel flusso vero (per prendere flowfile già in coda). */
  incoming: HwEdge[];
  api: NiFiApi;
  flow: boolean;
}) {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  if (!start) return <div class="hint">{flow ? 'Scegli prima da dove parte il test (scheda Percorso o elenco a sinistra).' : 'Scegli un processor a sinistra.'}</div>;
  const queued = incoming.filter((e) => e.queued > 0);
  const take = async () => {
    setBusy('Leggo la coda…');
    setMsg('');
    try {
      const picked: Sample[] = [];
      for (const e of queued) {
        for (const f of (await listQueue(api, e.id)).slice(0, 5 - picked.length)) {
          const { attributes, size } = await flowFileAttributes(api, e.id, f.uuid);
          const c = await flowFileContent(api, e.id, f.uuid, size);
          if (c.content === undefined) continue;
          picked.push({
            content: c.content,
            attributes: Object.entries(attributes)
              .filter(([k]) => k !== 'uuid' && k !== SAMPLE_ATTR)
              .map(([name, value]) => ({ name, value })),
            copies: 1,
          });
        }
        if (picked.length >= 5) break;
      }
      update((t) => {
        const kept = t.samples.filter((s) => s.content || s.attributes.length);
        t.samples = [...kept, ...picked];
        if (!t.samples.length) t.samples = [emptySample()];
      });
      setMsg(picked.length ? `Presi ${picked.length} flowfile dalla coda (restano in coda, non vengono toccati).` : 'Nessun flowfile di testo leggibile in coda.');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <div class="hw-input">
      {start.source ? (
        <div class="box">
          <p style={{ marginTop: 0 }}>
            <b>{start.name}</b> non riceve flowfile: li genera da solo. Nel test viene eseguito con <i>Run Once</i>.
          </p>
          <label class="row">
            Esecuzioni
            <input type="number" min={1} max={100} value={test.sourceRuns} onInput={(e) => update((t) => (t.sourceRuns = Math.max(1, num(e) ?? 1)))} />
          </label>
        </div>
      ) : (
        <>
          <p class="muted" style={{ marginTop: 0 }}>
            Questi flowfile entrano in <b>{start.name}</b> al posto di quelli veri: niente prima di lui viene avviato. L'Expression Language funziona negli
            attributi, non nel contenuto.
          </p>
          {test.samples.map((s, i) => (
            <SampleCard
              key={i}
              sample={s}
              index={i}
              onChange={(next) => update((t) => (t.samples[i] = next))}
              onRemove={test.samples.length > 1 ? () => update((t) => t.samples.splice(i, 1)) : undefined}
            />
          ))}
          <div class="row">
            <button class="btn" onClick={() => update((t) => t.samples.push(emptySample()))}>
              + Esempio
            </button>
            {queued.length > 0 && (
              <button class="btn" disabled={!!busy} onClick={take} title="Copia fino a 5 flowfile dalla coda in ingresso (la coda resta com'è)">
                {busy || `Prendi dalla coda in ingresso (${queued.reduce((n, e) => n + e.queued, 0)})`}
              </button>
            )}
            <span class="muted">{msg}</span>
          </div>
        </>
      )}
      {flow && (
        <>
          <h3>Quanti flowfile far passare</h3>
          <div class="row">
            <label class="row">
              almeno
              <input type="number" min={0} value={test.minOut ?? ''} placeholder="—" onInput={(e) => update((t) => (t.minOut = num(e)))} />
            </label>
            <label class="row">
              al massimo
              <input type="number" min={1} value={test.maxOut ?? ''} placeholder="—" onInput={(e) => update((t) => (t.maxOut = num(e) || undefined))} />
            </label>
          </div>
          <p class="muted">
            Conta i flowfile che escono dal tratto. Al massimo: il test si ferma appena li raggiunge. Almeno: diventa un controllo
            {start.source ? ' e, se non bastano, il processor iniziale viene rieseguito' : ''}.
          </p>
        </>
      )}
    </div>
  );
}
