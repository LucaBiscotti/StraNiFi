// NiFi 2.x: UI Angular moderna, senza oggetti globali. Supporto sperimentale:
// le API REST sono le stesse della 1.x, cambia solo l'integrazione con la pagina (vedi TODO.md).

import type { NiFiApi } from '../nifi/api.ts';
import type { CanvasSelection, UiAdapter } from './adapter.ts';
import { mountFloating, rootGroupId } from './common.ts';

export class V2Adapter implements UiAdapter {
  readonly label = 'NiFi 2.x';
  readonly supported = false;

  constructor(private api: NiFiApi) {}

  mountButtons(buttons: HTMLElement[]) {
    mountFloating(buttons);
  }

  async currentGroupId(): Promise<string> {
    const m = location.hash.match(/process-groups\/([0-9a-f-]{36})/i);
    return m ? m[1] : rootGroupId(this.api);
  }

  async refreshCanvas() {
    // La UI 2.x ricarica il canvas da sola a intervalli regolari.
  }

  async selection(): Promise<CanvasSelection[]> {
    return []; // la UI 2.x non espone la selezione: si importa il gruppo aperto
  }

  async showComponent(groupId: string, componentId: string) {
    location.hash = `#/process-groups/${groupId}/Processor/${componentId}`;
  }
}
