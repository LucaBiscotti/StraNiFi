// NiFi 2.x: UI Angular moderna, senza oggetti globali. Tutto passa dal DOM (che il content script vede)
// e dalle rotte della pagina: le API REST sono le stesse della 1.x.
//
// - barra: i bottoni vanno accanto ai "new-canvas-item" (Processor, Input Port, ...) dell'intestazione;
//   Angular la ricrea quando si cambia pagina, quindi un MutationObserver li rimette a posto;
// - selezione: i componenti del canvas sono <g id="id-<uuid>" class="processor component ... selected">;
// - refresh: la scorciatoia Ctrl+R del canvas (la voce "Refresh" del menu contestuale);
// - centratura: la rotta #/process-groups/<gruppo>/<Tipo>/<id> entra nel gruppo, seleziona e centra il componente.

import type { NiFiApi } from '../nifi/api.ts';
import type { CanvasSelection, UiAdapter } from './adapter.ts';
import { mountFloating, rootGroupId } from './common.ts';

const KINDS: CanvasSelection['kind'][] = ['processor', 'funnel', 'process-group', 'input-port', 'output-port', 'connection', 'label'];

/** Tipo del componente nella rotta della UI 2.x, per collezione del flow REST. */
const ROUTE_TYPE: Record<string, string> = {
  processors: 'Processor',
  funnels: 'Funnel',
  inputPorts: 'InputPort',
  outputPorts: 'OutputPort',
  processGroups: 'ProcessGroup',
  remoteProcessGroups: 'RemoteProcessGroup',
  connections: 'Connection',
  labels: 'Label',
};

export class V2Adapter implements UiAdapter {
  readonly label = 'NiFi 2.x';
  readonly supported = true;

  constructor(private api: NiFiApi) {}

  mountButtons(buttons: HTMLElement[]) {
    let floating = false;
    const place = () => {
      const items = document.querySelectorAll('new-canvas-item');
      const last = items[items.length - 1];
      if (!last?.parentElement) return false;
      if (buttons[0].parentElement === last.parentElement) return true;
      // Stesso colore e stessa misura delle icone native.
      const icon = last.querySelector('.icon');
      const color = icon ? getComputedStyle(icon).color : '';
      const sep = document.createElement('span');
      sep.className = 'stranifi-sep';
      Object.assign(sep.style, { width: '1px', height: '40px', background: color || '#728e9b', opacity: '.5', margin: '12px 6px 0 10px' });
      document.querySelectorAll('.stranifi-sep').forEach((s) => s.remove());
      last.parentElement.append(sep, ...buttons);
      for (const b of buttons) {
        Object.assign(b.style, { width: '64px', height: '64px' });
        if (color) b.style.color = color;
      }
      if (floating) document.getElementById('stranifi-floating')?.remove();
      floating = false;
      return true;
    };
    place();
    // Angular ricrea l'intestazione cambiando pagina (impostazioni, provenance, ...): i bottoni tornano al loro posto.
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        place();
      });
    }).observe(document.body, { childList: true, subtree: true });
    setTimeout(() => {
      if (!buttons[0].isConnected) {
        floating = true;
        mountFloating(buttons);
      }
    }, 15000);
  }

  async currentGroupId(): Promise<string> {
    const m = location.hash.match(/process-groups\/([0-9a-f-]{36})/i);
    return m ? m[1] : rootGroupId(this.api);
  }

  async refreshCanvas() {
    // La scorciatoia "Refresh" del canvas (Ctrl+R). Un evento sintetico non ricarica la pagina: lo sente solo NiFi.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true }));
  }

  async selection(): Promise<CanvasSelection[]> {
    const out: CanvasSelection[] = [];
    document.querySelectorAll<SVGGElement>('g.selected[id^="id-"]').forEach((el) => {
      out.push({ id: el.id.slice(3), kind: KINDS.find((k) => el.classList.contains(k)) ?? 'other' });
    });
    return out;
  }

  async showComponent(groupId: string, componentId: string) {
    let type = 'Processor';
    try {
      const flow = (await this.api.get<any>(`/flow/process-groups/${groupId}`)).processGroupFlow.flow;
      for (const [coll, t] of Object.entries(ROUTE_TYPE)) if ((flow[coll] ?? []).some((c: any) => c.id === componentId)) type = t;
    } catch {
      /* si prova comunque come processor */
    }
    // Il refresh è asincrono: se il componente sta nel gruppo aperto, aspetto che compaia prima di selezionarlo.
    const here = (await this.currentGroupId()) === groupId;
    for (let i = 0; here && i < 50 && !document.getElementById(`id-${componentId}`); i++) await new Promise((r) => setTimeout(r, 100));
    location.hash = `#/process-groups/${groupId}/${type}/${componentId}`;
  }
}
