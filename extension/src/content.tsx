// Punto d'ingresso: riconosce NiFi e la sua versione, poi aggiunge i bottoni e la UI.

import { render } from 'preact';
import { createAdapter } from './adapters/adapter.ts';
import { NiFiApi } from './nifi/api.ts';
import { getSettings, loadSettings, onSettings } from './settings.ts';
import { onLang, setLang, tr, trLines } from './i18n/i18n.ts';
import { translateTree } from './i18n/dom.ts';
import { detectNiFi, type Detection } from './nifi/detect.ts';
import { App, type DialogKind } from './ui/App.tsx';
import { attachTooltip, HIGHWAY_SVG, LIVE_LOG_SVG, makeToolbarButton, X_SVG } from './ui/icons.tsx';
import { css } from './ui/styles.ts';
import { ViewerRoot } from './ui/viewer/ViewerRoot.tsx';
import { viewerTarget } from './nifi/content-ref.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (document.getElementById('stranifi-root') || document.getElementById('stranifi-viewer')) return;
  const api = new NiFiApi();

  // Sulla pagina di login aspettiamo che l'utente entri.
  let det: Detection = await detectNiFi(api);
  while (det.state === 'login') {
    await sleep(3000);
    det = await detectNiFi(api);
  }
  if (det.state !== 'ready') return;

  await loadSettings();
  setLang(getSettings().lang);
  onSettings((s) => setLang(s.lang));
  // Le finestre del browser (conferme, avvisi, domande) passano dal dizionario come il resto della UI.
  // Nel content script queste sostituzioni valgono solo per il nostro codice, non per la pagina di NiFi.
  const { confirm, alert, prompt } = window;
  window.confirm = (m?: string) => confirm.call(window, trLines(String(m ?? '')));
  window.alert = (m?: unknown) => alert.call(window, trLines(String(m ?? '')));
  window.prompt = (m?: string, d?: string) => prompt.call(window, trLines(String(m ?? '')), d);
  const info = det.info;

  // Pagina "View content" (1.x: /nifi-content-viewer/, 2.x: #/content-viewer): solo il visualizzatore.
  const viewing = viewerTarget(location);
  if (viewing) {
    console.info(`[StraNiFi] NiFi ${info.version} → visualizzatore dei contenuti`);
    mountViewer(api, viewing);
    return;
  }

  const adapter = createAdapter(info, api);
  console.info(`[StraNiFi] NiFi ${info.version} → ${adapter.label}${adapter.supported ? '' : ' (sperimentale)'}`);

  const mount = shadowMount('stranifi-root');

  // 2.x: il visualizzatore può aprirsi anche nella stessa scheda, cambiando rotta. Il router di Angular usa
  // history.pushState, che non genera "hashchange": si controlla anche l'indirizzo ogni tanto.
  let closeViewer: (() => void) | null = null;
  let lastHref = location.href;
  const followRoute = () => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    const t = viewerTarget(location);
    if (t && !closeViewer) closeViewer = mountViewer(api, t);
    else if (!t && closeViewer) {
      closeViewer();
      closeViewer = null;
    }
  };
  window.addEventListener('hashchange', followRoute);
  window.addEventListener('popstate', followRoute);
  setInterval(followRoute, 700);

  let open: (k: DialogKind) => void = () => {};
  render(<App api={api} adapter={adapter} info={info} bindOpen={(fn) => (open = fn)} />, mount);

  // Come i pulsanti di NiFi: niente title del browser, un tooltip con il solo nome.
  const buttons: [HTMLButtonElement, string][] = [
    [makeToolbarButton('x', X_SVG, () => open('x')), 'Processor X'],
    [makeToolbarButton('highway', HIGHWAY_SVG, () => open('highway')), 'Autostrade'],
    [makeToolbarButton('livelog', LIVE_LOG_SVG, () => open('livelog')), 'Live Log'],
  ];
  const tipStyle = info.major >= 2 ? 'v2' : 'v1';
  for (const [b, t] of buttons) attachTooltip(b, () => tr(t), tipStyle);
  const labels = () => buttons.forEach(([b, t]) => b.setAttribute('aria-label', tr(t)));
  labels();
  onLang(labels);
  adapter.mountButtons(buttons.map(([b]) => b));
}

/** UI isolata in uno shadow DOM, con gli stili e la traduzione. Ritorna il nodo dove montare Preact. */
function shadowMount(id: string): HTMLDivElement {
  const host = document.createElement('div');
  host.id = id;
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
  translateTree(shadow);
  return mount;
}

function mountViewer(api: NiFiApi, target: { ref: string; mimeType?: string }): () => void {
  const mount = shadowMount('stranifi-viewer');
  render(<ViewerRoot api={api} target={target} />, mount);
  return () => {
    render(null, mount);
    document.getElementById('stranifi-viewer')?.remove();
  };
}

main().catch((e) => console.error('[StraNiFi]', e));
