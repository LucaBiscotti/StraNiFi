// Ingresso del test: flowfile di esempio (contenuto + attributi), oppure esecuzioni di un processor sorgente.

import { useRef, useState } from 'preact/hooks';
import {
  emptySample,
  fromBase64,
  MAX_SAMPLE,
  prettyContent,
  SAMPLE_ATTR,
  sampleFromBytes,
  sizeText,
  type HwEdge,
  type HwNode,
  type HwTest,
  type Sample,
} from '../../model/highway.ts';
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
  const fileRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState('');
  const load = async (f: File) => {
    setErr('');
    if (f.size > MAX_SAMPLE) return setErr(`File troppo grande (${sizeText(f.size)}): al massimo ${sizeText(MAX_SAMPLE)}.`);
    const s = sampleFromBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    onChange({ ...s, copies: sample.copies, attributes: [...sample.attributes.filter((a) => a.name !== 'filename'), ...s.attributes] });
  };
  const fromFile = sample.encoding === 'base64' || sample.dropped;
  return (
    <div class="sample">
      <div class="row">
        <b class="grow">Esempio {index + 1}</b>
        <input type="file" ref={fileRef} style={{ display: 'none' }} onChange={(e) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          if (f) load(f);
          (e.target as HTMLInputElement).value = '';
        }} />
        <button class="btn small" title="Carica il contenuto da un file (anche binario)" onClick={() => fileRef.current?.click()}>
          📂 File
        </button>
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
      {err && <div class="error">{err}</div>}
      {fromFile ? (
        <div class="file-sample row">
          <span class="grow">
            📄 <b>{sample.fileName ?? 'contenuto binario'}</b>
            <span class="muted">
              {' '}
              · {sizeText(sample.size ?? (sample.encoding === 'base64' ? fromBase64(sample.content).length : sample.content.length))}
              {sample.encoding === 'base64' ? ' · binario' : ''}
            </span>
            {sample.dropped && !sample.content && <div class="error">Troppo grande per essere salvato nel browser: ricarica il file.</div>}
          </span>
          {sample.encoding !== 'base64' && sample.content && (
            <button class="btn small" title="Mostra e modifica il testo" onClick={() => onChange({ ...sample, dropped: undefined, fileName: undefined, size: undefined })}>
              Modifica testo
            </button>
          )}
          <button class="btn small" onClick={() => onChange({ ...emptySample(), copies: sample.copies, attributes: sample.attributes })}>
            Svuota
          </button>
        </div>
      ) : sample.content.length > 200_000 ? (
        <div class="file-sample row">
          <span class="grow">
            Testo grande: <b>{sizeText(sample.content.length)}</b> <span class="muted">(non mostrato per non rallentare la pagina)</span>
          </span>
          <button class="btn small" onClick={() => onChange({ ...sample, content: '' })}>
            Svuota
          </button>
        </div>
      ) : (
        <textarea class="mono" rows={6} placeholder="Contenuto del flowfile (JSON, CSV, testo…), oppure 📂 File" value={sample.content} onInput={(e) => onChange({ ...sample, content: val(e) })} />
      )}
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

export function InputEditor({ test, update, start, incoming, api, flow, timing, params = [] }: {
  test: HwTest;
  update: UpdateTest;
  start?: HwNode;
  /** Connessioni che entrano nell'inizio nel flusso vero (per prendere flowfile già in coda). */
  incoming: HwEdge[];
  api: NiFiApi;
  flow: boolean;
  /** TEMPO: si aspetta che arrivino tutti, niente minimo né massimo. */
  timing?: boolean;
  /** Parametri #{…} del tratto da valorizzare per il test (solo se il parameter context vero non si legge). */
  params?: { name: string; sensitive: boolean }[];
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
          const { attributes, size } = await flowFileAttributes(api, e.id, f.uuid, f.clusterNodeId);
          const c = await flowFileContent(api, e.id, f.uuid, size, MAX_SAMPLE, f.clusterNodeId);
          if (c.content === undefined && c.base64 === undefined) continue;
          picked.push({
            content: c.content ?? c.base64!,
            ...(c.base64 !== undefined ? { encoding: 'base64' as const, fileName: attributes.filename, size } : {}),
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
      setMsg(picked.length ? `Presi ${picked.length} flowfile dalla coda (restano in coda, non vengono toccati).` : 'Nessun flowfile leggibile in coda (troppo grandi?).');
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
          {start.kind === 'group' && (start.inPorts?.length ?? 0) > 1 && (
            <label class="field">
              <span>Porta d'ingresso del gruppo</span>
              <select value={test.startPort ?? start.inPorts![0]} onChange={(e) => update((t) => (t.startPort = val(e)))}>
                {start.inPorts!.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          )}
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
      {params.length > 0 && (
        <>
          <h3>Parametri per il test</h3>
          <p class="muted">
            Non puoi vedere il parameter context del gruppo, e NiFi non lascia copiare i processor che lo usano: il test li
            ricrea in un gruppo con un parameter context temporaneo, con questi valori (cancellato alla fine). I valori
            sensibili non vengono salvati.
          </p>
          <div class="param-grid">
            {params.map((p) => (
              <label key={p.name} class="row">
                <code class="grow">
                  {'#{'}
                  {p.name}
                  {'}'}
                </code>
                {p.sensitive && <span class="muted" title="Sensibile">🔒</span>}
                <input
                  type={p.sensitive ? 'password' : 'text'}
                  value={test.params?.find((x) => x.name === p.name)?.value ?? ''}
                  placeholder="valore per il test"
                  onInput={(e) =>
                    update((t) => {
                      const v = (e.target as HTMLInputElement).value;
                      t.params = [...(t.params ?? []).filter((x) => x.name !== p.name), { name: p.name, value: v, ...(p.sensitive ? { sensitive: true } : {}) }];
                    })
                  }
                />
              </label>
            ))}
          </div>
        </>
      )}
      {flow && !timing && (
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
