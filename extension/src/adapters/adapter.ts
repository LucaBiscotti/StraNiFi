import type { NiFiApi } from '../nifi/api.ts';
import type { NiFiInfo } from '../nifi/detect.ts';
import { V1Adapter } from './v1.ts';
import { V2Adapter } from './v2.ts';

export interface CanvasSelection {
  id: string;
  kind: 'processor' | 'funnel' | 'process-group' | 'input-port' | 'output-port' | 'connection' | 'label' | 'other';
}

/** Tutto ciò che dipende dalla UI di una specifica versione di NiFi. Le API REST invece sono comuni. */
export interface UiAdapter {
  readonly label: string;
  /** true se la versione è supportata pienamente; false = modalità sperimentale. */
  readonly supported: boolean;
  /** Inserisce i bottoni StraNiFi nella barra di NiFi (o li fa fluttuare se la barra non c'è). */
  mountButtons(buttons: HTMLElement[]): void;
  /** Process group aperto in questo momento sul canvas. */
  currentGroupId(): Promise<string>;
  /** Ridisegna il canvas dopo modifiche fatte via API. */
  refreshCanvas(): Promise<void>;
  /** Porta la vista sul componente indicato e lo seleziona. */
  showComponent(groupId: string, componentId: string): Promise<void>;
  /** Componenti selezionati sul canvas (vuoto se la versione non lo permette). */
  selection(): Promise<CanvasSelection[]>;
}

export function createAdapter(info: NiFiInfo, api: NiFiApi): UiAdapter {
  return info.major >= 2 ? new V2Adapter(api) : new V1Adapter(api);
}
