// Come far arrivare una richiesta all'AI: copia negli appunti, chat di Claude o ChatGPT aperta con la richiesta già
// scritta (con il proprio abbonamento), oppure il modello collegato nelle impostazioni, che risponde da solo.

import { useEffect, useRef, useState } from 'preact/hooks';
import { askModel, blockedReason, CHAT_SITES, chatUrl, type ChatSite } from '../../model/ai-connect.ts';
import { pageFetch } from '../../nifi/api.ts';
import { aiLinkOf, useSettings } from '../../settings.ts';

export function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text).catch(() => {
    // Ripiego per le pagine in cui le API degli appunti non sono permesse.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('copy');
  });
}

interface Props {
  /** Prepara la richiesta e salva nella bozza quello che serve a riconoscere la risposta. null = niente da mandare. */
  build: () => string | null;
  copyLabel: string;
  /** Messaggio dopo la copia. */
  copiedNote: string;
  disabled?: boolean;
  /** La risposta del modello collegato. */
  onAnswer: (text: string) => void;
  /** Un secondo pulsante di sola copia (es. "Copia solo il flusso"). */
  copyOnly?: { label: string; build: () => string | null; note: string };
}

export function AiSend({ build, copyLabel, copiedNote, disabled, onAnswer, copyOnly }: Props) {
  const settings = useSettings();
  const link = aiLinkOf(settings);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState<AbortController | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(0);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const copy = async (make: () => string | null, done: string) => {
    const text = make();
    if (text === null) return;
    try {
      await copyText(text);
      setNote({ text: done });
    } catch {
      setNote({ text: 'Non riesco a copiare negli appunti.', error: true });
    }
  };

  const open = async (site: ChatSite) => {
    const text = build();
    if (text === null) return;
    // Prima negli appunti (la pagina deve avere il focus), poi la chat in una scheda nuova.
    const copied = await copyText(text).then(
      () => true,
      () => false,
    );
    const { url, prefilled } = chatUrl(site, text);
    window.open(url, '_blank', 'noopener');
    setNote({
      text: prefilled
        ? `Aperta la chat di ${site.label} con la richiesta già scritta: controllala e inviala, poi incolla qui la risposta.`
        : copied
          ? `Aperta la chat di ${site.label}: la richiesta è lunga, incollala con Ctrl+V (è negli appunti), poi incolla qui la risposta.`
          : `Aperta la chat di ${site.label}, ma non riesco a copiare la richiesta negli appunti: usa il pulsante di copia.`,
    });
  };

  const send = async () => {
    if (!link) return;
    const blocked = blockedReason(link.url, location.protocol);
    if (blocked) return setNote({ text: blocked, error: true });
    const text = build();
    if (text === null) return;
    const ctrl = new AbortController();
    started.current = Date.now();
    setElapsed(0);
    setBusy(ctrl);
    setNote(null);
    try {
      const reply = await askModel(link, text, { signal: ctrl.signal, doFetch: pageFetch });
      onAnswer(reply.text);
      setNote(
        reply.truncated
          ? { text: 'La risposta si è fermata per lunghezza: probabilmente è incompleta (aumenta il contesto del modello).', error: true }
          : { text: `Risposta di ${link.model} arrivata.` },
      );
    } catch (e) {
      if ((e as Error).name === 'AbortError') setNote({ text: 'Richiesta interrotta.' });
      else setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="ai-send">
      <div class="row">
        <button class="btn primary" disabled={disabled} onClick={() => copy(build, copiedNote)}>
          {copyLabel}
        </button>
        {copyOnly && (
          <button class="btn" disabled={disabled} onClick={() => copy(copyOnly.build, copyOnly.note)}>
            {copyOnly.label}
          </button>
        )}
        {CHAT_SITES.map((s) => (
          <button key={s.id} class={`btn small ai-open-${s.id}`} disabled={disabled} title="Si apre in una scheda nuova, con il tuo account" onClick={() => open(s)}>
            {`Apri in ${s.label} ↗`}
          </button>
        ))}
        {link && (
          <button class="btn ai-send-model" disabled={disabled || !!busy} onClick={send}>
            {`Invia a ${link.model}`}
          </button>
        )}
      </div>
      {busy && (
        <div class="row ai-wait">
          <span class="spinner" />
          <span class="muted">{`In attesa della risposta di ${link?.model ?? ''}… ${elapsed} s`}</span>
          <button class="btn small" onClick={() => busy.abort()}>
            Interrompi
          </button>
        </div>
      )}
      {note && <div class={note.error ? 'error ai-note' : 'muted ai-note'}>{note.text}</div>}
    </div>
  );
}
