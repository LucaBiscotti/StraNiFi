// Resoconto del test in Markdown: scaricalo, copialo o salvalo nel browser; i salvati si riscaricano da qui.

import { useEffect, useState } from 'preact/hooks';
import type { HwTest, RunResult } from '../../model/highway.ts';
import { reportFileName, reportMarkdown, stampText } from '../../model/highway-report.ts';
import { loadHwReports, saveHwReports, type HwReport } from '../../storage.ts';

function downloadText(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportBar({ result, test, title, flow }: { result: RunResult; test: HwTest; title: string; flow?: boolean }) {
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState<HwReport[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void loadHwReports().then(setSaved);
  }, []);
  const at = result.endedAt ?? Date.now();
  const make = () => reportMarkdown(result, test, { title, at, flow, origin: location.origin });
  const id = `${location.origin}|${title}|${at}`;
  const isSaved = saved.some((r) => r.id === id);

  const save = async () => {
    const list = [{ id, title, at, origin: location.origin, md: make() }, ...(await loadHwReports()).filter((r) => r.id !== id)];
    await saveHwReports(list);
    setSaved(await loadHwReports());
    setMessage('Resoconto salvato.');
  };
  const remove = async (rid: string) => {
    await saveHwReports((await loadHwReports()).filter((r) => r.id !== rid));
    setSaved(await loadHwReports());
  };

  return (
    <div class="hw-report">
      <div class="row">
        <b>Resoconto</b>
        <button class="btn small" title="Scarica il resoconto del test come file Markdown" onClick={() => downloadText(reportFileName(title, at), make())}>
          Scarica .md
        </button>
        <button
          class="btn small"
          onClick={() =>
            void navigator.clipboard.writeText(make()).then(
              () => setMessage('Markdown copiato.'),
              () => setMessage('Copia non riuscita.'),
            )
          }
        >
          Copia Markdown
        </button>
        <button class="btn small" disabled={isSaved} title="Lo tiene nel browser, per riscaricarlo più tardi" onClick={() => void save()}>
          {isSaved ? 'Salvato' : 'Salva'}
        </button>
        {saved.length > 0 && (
          <button class="btn small" onClick={() => setOpen(!open)}>
            {`Resoconti salvati (${saved.length})`}
          </button>
        )}
        {message && <span class="muted">{message}</span>}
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
