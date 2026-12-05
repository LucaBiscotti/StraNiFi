// Punto d'ingresso: riconosce NiFi e la sua versione, poi aggiunge i bottoni e la UI.

import { render } from 'preact';
import { createAdapter } from './adapters/adapter.ts';
import { NiFiApi } from './nifi/api.ts';
import { loadSettings } from './settings.ts';
import { detectNiFi, type Detection } from './nifi/detect.ts';
import { App, type DialogKind } from './ui/App.tsx';
import { HIGHWAY_SVG, makeToolbarButton, X_SVG } from './ui/icons.tsx';
import { css } from './ui/styles.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (document.getElementById('stranifi-root')) return;
  const api = new NiFiApi();

  // Sulla pagina di login aspettiamo che l'utente entri.
  let det: Detection = await detectNiFi(api);
  while (det.state === 'login') {
    await sleep(3000);
    det = await detectNiFi(api);
  }
  if (det.state !== 'ready') return;

  await loadSettings();
  const info = det.info;
  const adapter = createAdapter(info, api);
  console.info(`[StraNiFi] NiFi ${info.version} → ${adapter.label}${adapter.supported ? '' : ' (sperimentale)'}`);

  // UI isolata in uno shadow DOM.
  const host = document.createElement('div');
  host.id = 'stranifi-root';
  document.body.appendChild(host);
  // NiFi ascolta la tastiera su tutta la pagina (Canc cancella la selezione del canvas, Ctrl+A, copia/incolla…):
  // quello che si digita nella nostra UI non deve arrivargli.
  for (const type of ['keydown', 'keyup', 'keypress', 'copy', 'cut', 'paste']) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css;
  const mount = document.createElement('div');
  mount.className = 'sn';
  shadow.append(style, mount);

  let open: (k: DialogKind) => void = () => {};
  render(<App api={api} adapter={adapter} info={info} bindOpen={(fn) => (open = fn)} />, mount);

  adapter.mountButtons([
    makeToolbarButton('Processor X — costruisci un flusso', X_SVG, () => open('x')),
    makeToolbarButton('Highway — prova un flusso', HIGHWAY_SVG, () => open('highway')),
  ]);
}

main().catch((e) => console.error('[StraNiFi]', e));
