// Finestra delle impostazioni di StraNiFi (⚙ nell'intestazione).

import { useState } from 'preact/hooks';
import { blockedReason, listModels } from '../model/ai-connect.ts';
import { pageFetch } from '../nifi/api.ts';
import { DEFAULT_SETTINGS, saveSettings, useSettings, type AiOpen, type Lang } from '../settings.ts';
import { EscClose } from './EscClose.tsx';

const val = (e: Event) => (e.target as HTMLInputElement).value;

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const s = useSettings();
  return (
    <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <EscClose onClose={onClose} />
      <div class="picker settings">
        <header>
          <b>Impostazioni di StraNiFi</b>
          <div class="muted">Valgono per tutte le istanze di NiFi aperte in questo browser.</div>
        </header>
        <div class="settings-body">
          <label class="field">
            <span>Lingua</span>
            <select value={s.lang} onChange={(e) => saveSettings({ lang: val(e) as Lang })}>
              <option value="it">Italiano</option>
              <option value="en">English</option>
            </select>
          </label>
          <label class="check">
            <input type="checkbox" checked={s.autoClose} onChange={() => saveSettings({ autoClose: !s.autoClose })} />
            Chiudi Processor X dopo una creazione o un aggiornamento riusciti
          </label>
          <label class="check">
            <input type="checkbox" checked={s.viewer} onChange={() => saveSettings({ viewer: !s.viewer })} />
            Apri "View content" di NiFi con il visualizzatore di StraNiFi (ricerca, attributi, Parquet e Avro leggibili)
          </label>
          <label class="check">
            <input type="checkbox" checked={s.showRunState} onChange={() => saveSettings({ showRunState: !s.showRunState })} />
            Structure: mostra sui processor lo stato su NiFi (avviato, fermo, disabilitato)
          </label>
          <label class="check">
            <input type="checkbox" checked={s.hideDisabled} onChange={() => saveSettings({ hideDisabled: !s.hideDisabled })} />
            Nascondi i processor disabilitati (Structure, Autostrade, Processor e code)
          </label>
          <label class="field">
            <span>Autostrade: processor provati di recente in cima all'elenco (0 = nessuno)</span>
            <input type="number" min={0} max={50} value={s.recentCount} onInput={(e) => saveSettings({ recentCount: Number(val(e)) })} />
          </label>
          <label class="field">
            <span>Autostrade: tempo massimo di un test nuovo (secondi)</span>
            <input type="number" min={5} max={600} value={s.defaultTimeoutSec} onInput={(e) => saveSettings({ defaultTimeoutSec: Number(val(e)) })} />
          </label>
          <h3>nifAI: chat di Claude, ChatGPT e Gemini</h3>
          <label class="field">
            <span>"Apri in…" apre la chat</span>
            <select value={s.aiOpen} onChange={(e) => saveSettings({ aiOpen: val(e) as AiOpen })}>
              <option value="tab">in una scheda nuova (stessa finestra)</option>
              <option value="window">in una finestra normale, fuori dall'incognito</option>
              <option value="link">non aprire niente: mostra il collegamento da copiare</option>
            </select>
          </label>
          <p class="muted">
            In incognito non sei collegato al tuo account dell'AI: la finestra normale usa quello del browser. In ogni caso
            il collegamento resta sotto i pulsanti, da copiare. Per la finestra normale l'estensione deve poter funzionare
            in incognito (scheda dell'estensione → "Consenti in modalità in incognito").
          </p>
          <h3>nifAI: modello AI collegato (facoltativo)</h3>
          <p class="muted">
            Con un modello collegato, nifAI manda la richiesta e riceve la risposta da solo, senza copia e incolla. Va bene un
            modello locale (Ollama, LM Studio) o un servizio interno compatibile con l'API di OpenAI. Lascia vuoto per usare solo
            copia e incolla.
          </p>
          <AiLinkFields />
        </div>
        <footer class="row">
          <button class="btn small" onClick={() => saveSettings(DEFAULT_SETTINGS)}>
            Ripristina predefinite
          </button>
          <div class="grow" />
          <button class="btn primary" onClick={onClose}>
            Chiudi
          </button>
        </footer>
      </div>
    </div>
  );
}

function AiLinkFields() {
  const s = useSettings();
  const [models, setModels] = useState<string[]>([]);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const blocked = s.aiUrl ? blockedReason(s.aiUrl, location.protocol) : undefined;
  const probe = async () => {
    setBusy(true);
    setTest(null);
    try {
      const list = await listModels({ url: s.aiUrl, model: s.aiModel, key: s.aiKey }, pageFetch);
      setModels(list);
      const found = !s.aiModel || list.includes(s.aiModel);
      setTest({
        ok: found,
        text: found
          ? list.length === 1
            ? 'Connessione riuscita: 1 modello disponibile.'
            : `Connessione riuscita: ${list.length} modelli disponibili.`
          : `Connessione riuscita, ma il modello "${s.aiModel}" non c'è: scegline uno dall'elenco.`,
      });
      if (!s.aiModel && list.length) saveSettings({ aiModel: list[0] });
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="ai-link">
      <label class="field">
        <span>Indirizzo</span>
        <input
          type="text"
          class="ai-url"
          value={s.aiUrl}
          placeholder="es. http://localhost:11434 (Ollama) oppure http://localhost:1234 (LM Studio)"
          onInput={(e) => {
            saveSettings({ aiUrl: val(e) });
            setTest(null);
          }}
        />
      </label>
      <label class="field">
        <span>Modello</span>
        <input type="text" class="ai-model" list="stranifi-ai-models" value={s.aiModel} placeholder="es. qwen2.5-coder:7b" onInput={(e) => saveSettings({ aiModel: val(e) })} />
        <datalist id="stranifi-ai-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </label>
      <label class="field">
        <span>Chiave (solo se il servizio la chiede)</span>
        <input type="password" autoComplete="off" value={s.aiKey} onInput={(e) => saveSettings({ aiKey: val(e) })} />
      </label>
      {blocked && <div class="error">{blocked}</div>}
      <div class="row">
        <button class="btn small" disabled={!s.aiUrl || busy || !!blocked} onClick={probe}>
          {busy ? 'Provo…' : 'Prova la connessione'}
        </button>
        {test && <span class={test.ok ? 'ok ai-test' : 'error ai-test'}>{test.text}</span>}
      </div>
      <p class="muted">
        Per Ollama: imposta la variabile OLLAMA_ORIGINS con l'indirizzo di questa pagina di NiFi ({location.origin}), poi
        riavvia Ollama. Una macchina condivisa dal team va bene, ma con NiFi in https serve un indirizzo https.
      </p>
    </div>
  );
}
