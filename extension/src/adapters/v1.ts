// NiFi 1.x: UI jQuery/D3/Angular 1, con oggetti globali window.nf.* raggiungibili dal MAIN world.

import { callPage } from '../bridge.ts';
import type { NiFiApi } from '../nifi/api.ts';
import type { CanvasSelection, UiAdapter } from './adapter.ts';
import { mountFloating, rootGroupId } from './common.ts';

export class V1Adapter implements UiAdapter {
  readonly label = 'NiFi 1.x';
  readonly supported = true;

  constructor(private api: NiFiApi) {}

  mountButtons(buttons: HTMLElement[]) {
    const tryMount = () => {
      const container = document.getElementById('component-container');
      if (!container) return false;
      const sep = document.createElement('span');
      sep.className = 'stranifi-sep';
      Object.assign(sep.style, {
        display: 'inline-block',
        width: '1px',
        height: '32px',
        background: '#728e9b',
        margin: '0 4px 0 12px',
        verticalAlign: 'middle',
      });
      container.appendChild(sep);
      for (const b of buttons) {
        b.classList.add('component-button');
        container.appendChild(b);
      }
      return true;
    };
    if (tryMount()) return;
    // La barra viene creata da Angular dopo il caricamento: aspettiamola, poi ripieghiamo sui flottanti.
    const obs = new MutationObserver(() => {
      if (tryMount()) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => {
      if (!document.getElementById('component-container')) {
        obs.disconnect();
        mountFloating(buttons);
      }
    }, 15000);
  }

  async currentGroupId(): Promise<string> {
    try {
      const id = await callPage<string>('v1.getGroupId');
      if (id) return id;
    } catch {
      /* ponte non disponibile */
    }
    const fromUrl = new URLSearchParams(location.search).get('processGroupId');
    return fromUrl || rootGroupId(this.api);
  }

  async refreshCanvas() {
    try {
      await callPage('v1.reload');
    } catch {
      /* il canvas si aggiorna comunque al prossimo polling di NiFi */
    }
  }

  async selection(): Promise<CanvasSelection[]> {
    try {
      return await callPage<CanvasSelection[]>('v1.selection');
    } catch {
      return [];
    }
  }

  async showComponent(groupId: string, componentId: string) {
    try {
      await callPage('v1.showComponent', groupId, componentId);
    } catch {
      /* non bloccante */
    }
  }
}
