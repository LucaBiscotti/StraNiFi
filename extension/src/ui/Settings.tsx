// Finestra delle impostazioni di StraNiFi (⚙ nell'intestazione).

import { DEFAULT_SETTINGS, saveSettings, useSettings, type Lang } from '../settings.ts';

const val = (e: Event) => (e.target as HTMLInputElement).value;

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const s = useSettings();
  return (
    <div class="picker-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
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
          <label class="field">
            <span>Autostrade: processor provati di recente in cima all'elenco (0 = nessuno)</span>
            <input type="number" min={0} max={50} value={s.recentCount} onInput={(e) => saveSettings({ recentCount: Number(val(e)) })} />
          </label>
          <label class="field">
            <span>Autostrade: tempo massimo di un test nuovo (secondi)</span>
            <input type="number" min={5} max={600} value={s.defaultTimeoutSec} onInput={(e) => saveSettings({ defaultTimeoutSec: Number(val(e)) })} />
          </label>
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
