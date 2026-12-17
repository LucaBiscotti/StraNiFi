// Resoconto del test in Markdown: scaricalo, copialo o salvalo nel browser; i salvati si riscaricano da qui.

import { useEffect, useState } from 'preact/hooks';
import type { HwTest, RunResult } from '../../model/highway.ts';
import { reportFileName, reportMarkdown, stampText } from '../../model/highway-report.ts';
import { loadHwReports, saveHwReports, type HwReport } from '../../storage.ts';

// Il link sta nella pagina durante il clic e l'indirizzo del file resta valido a lungo: revocarlo subito a volte
// faceva perdere il download.
function downloadText(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Lascia disegnare l'attesa prima del lavoro. */
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 30));

type Busy = 'download' | 'copy' | 'save' | null;

export function ReportBar({ result, test, title, flow }: { result: RunResult; test: HwTest; title: string; flow?: boolean }) {
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState<HwReport[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  useEffect(() => {
    void loadHwReports().then(setSaved);
  }, []);
  const at = result.endedAt ?? Date.now();
  const make = () => reportMarkdown(result, test, { title, at, flow, origin: location.origin });
  const id = `${location.origin}|${title}|${at}`;
  const isSaved = saved.some((r) => r.id === id);

  /** Crea il Markdown mostrando l'attesa; un errore si vede invece di sparire. */
  const run = async (what: Exclude<Busy, null>, use: (md: string) => Promise<string>) => {
    if (busy) return;
    setBusy(what);
    setMessage('');
    try {
      await nextFrame();
      setMessage(await use(make()));
    } catch (e) {
      setMessage(`Resoconto non creato: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };
  const download = () =>
    run('download', async (md) => {
      downloadText(reportFileName(title, at), md);
      return 'Resoconto scaricato.';
    });
  const copy = () =>
    run('copy', async (md) => {
      await navigator.clipboard.writeText(md);
      return 'Markdown copiato.';
    });
  const save = () =>
    run('save', async (md) => {
      const list = [{ id, title, at, origin: location.origin, md }, ...(await loadHwReports()).filter((r) => r.id !== id)];
      await saveHwReports(list);
      setSaved(await loadHwReports());
      return 'Resoconto salvato.';
    });
  const remove = async (rid: string) => {
    await saveHwReports((await loadHwReports()).filter((r) => r.id !== rid));
    setSaved(await loadHwReports());
  };

  return (
    <div class="hw-report">
      <div class="row">
        <b>Resoconto</b>
        <button class="btn small" disabled={!!busy} title="Scarica il resoconto del test come file Markdown" onClick={() => void download()}>
          Scarica .md
        </button>
        <button class="btn small" disabled={!!busy} onClick={() => void copy()}>
          Copia Markdown
        </button>
        <button class="btn small" disabled={isSaved || !!busy} title="Lo tiene nel browser, per riscaricarlo più tardi" onClick={() => void save()}>
          {isSaved ? 'Salvato' : 'Salva'}
        </button>
        {saved.length > 0 && (
          <button class="btn small" onClick={() => setOpen(!open)}>
            {`Resoconti salvati (${saved.length})`}
          </button>
        )}
        {busy ? (
          <span class="hw-report-busy">
            <span class="spinner" />
            Creo il resoconto…
          </span>
        ) : (
          message && <span class={message.startsWith('Resoconto non creato') ? 'error-text' : 'muted'}>{message}</span>
        )}
      </div>
      {open && saved.length > 0 && (
        <ul class="hw-report-list">
          {saved.map((r) => (
            <li key={r.id}>
              <span data-no-tr>{r.title}</span>
              <span class="muted" data-no-tr>
                {stampText(r.at)} · {r.origin}
              </span>
              <button class="btn small" onClick={() => downloadText(reportFileName(r.title, r.at), r.md)}>
                Scarica
              </button>
              <button class="btn small" onClick={() => void remove(r.id)}>
                Elimina
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
