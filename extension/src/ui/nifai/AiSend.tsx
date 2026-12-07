// Come far arrivare una richiesta all'AI: copia negli appunti, chat di Claude o ChatGPT aperta con la richiesta già
// scritta (con il proprio abbonamento), oppure il modello collegato nelle impostazioni, che risponde da solo.

import { useEffect, useRef, useState } from 'preact/hooks';
import { askModel, blockedReason, CHAT_SITES, chatUrl, type ChatSite } from '../../model/ai-connect.ts';
import { pageFetch } from '../../nifi/api.ts';
import { aiLinkOf, useSettings } from '../../settings.ts';

/** Chiede al background di aprire l'indirizzo in una finestra normale (anche da una finestra in incognito). */
function openNormalWindow(url: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'stranifi:open-chat-window', url }, (r?: { ok: boolean; error?: string }) => {
        const err = chrome.runtime.lastError?.message;
        resolve(err ? { ok: false, error: err } : (r ?? { ok: false, error: 'nessuna risposta' }));
      });
    } catch (e) {
      resolve({ ok: false, error: (e as Error).message });
    }
  });
}

/** Il collegamento alla chat, selezionabile e copiabile a mano o con un clic. */
function ChatLinkBox({ url, label }: { url: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div class="row ai-chat-link">
      <span class="muted">{`Collegamento a ${label}:`}</span>
      <input type="text" readOnly value={url} data-no-tr onFocus={(e) => (e.target as HTMLInputElement).select()} />
      <button
        class="btn small"
        onClick={() =>
          copyText(url).then(
            () => setDone(true),
            () => setDone(false),
          )
        }
      >
        {done ? 'Copiato ✓' : 'Copia collegamento'}
      </button>
    </div>
  );
}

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
  /** Ultimo collegamento a una chat: resta visibile per copiarlo (incognito, finestra bloccata…). */
  const [chatLink, setChatLink] = useState<{ url: string; label: string } | null>(null);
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
    setChatLink({ url, label: site.label });
    const mode = settings.aiOpen;
    if (mode === 'window') {
      const r = await openNormalWindow(url);
      if (!r.ok) return setNote({ text: `Non riesco ad aprire una finestra normale (${r.error}): usa il collegamento qui sotto.`, error: true });
      return setNote({
        text: prefilled
          ? `Aperta la chat di ${site.label} in una finestra normale con la richiesta già scritta: controllala e inviala, poi incolla qui la risposta.`
          : copied
            ? `Aperta la chat di ${site.label} in una finestra normale: la richiesta è lunga, incollala con Ctrl+V (è negli appunti), poi incolla qui la risposta.`
            : `Aperta la chat di ${site.label} in una finestra normale, ma non riesco a copiare la richiesta negli appunti: usa il pulsante di copia.`,
      });
    }
    if (mode === 'link') {
      return setNote({
        text: prefilled
          ? `Collegamento alla chat di ${site.label} qui sotto, con la richiesta già scritta: aprilo dove sei collegato al tuo account, poi incolla qui la risposta.`
          : copied
            ? `Collegamento alla chat di ${site.label} qui sotto: la richiesta è lunga, è negli appunti da incollare nella chat; poi incolla qui la risposta.`
            : `Collegamento alla chat di ${site.label} qui sotto, ma non riesco a copiare la richiesta negli appunti: usa il pulsante di copia.`,
      });
    }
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
          <button key={s.id} class={`btn small ai-open-${s.id}`} disabled={disabled} title={settings.aiOpen === 'window' ? 'Si apre in una finestra normale, con il tuo account' : settings.aiOpen === 'link' ? 'Prepara il collegamento da copiare (impostazioni ⚙)' : 'Si apre in una scheda nuova, con il tuo account'} onClick={() => open(s)}>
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
      {chatLink && <ChatLinkBox url={chatLink.url} label={chatLink.label} />}
    </div>
  );
}
