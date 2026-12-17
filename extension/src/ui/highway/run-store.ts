// Stato dei test di Autostrade in corso: vive fuori dalla finestra, così chiudendola il test va avanti
// (e riaprendola si ritrovano avanzamento e risultati). Ricaricare la pagina invece lo interrompe:
// finché un test gira, il browser chiede conferma prima di uscire.

import { useEffect, useState } from 'preact/hooks';
import type { HwNode, HwTest, LiveView, RunResult } from '../../model/highway.ts';
import type { Cancel } from '../../model/highway-run.ts';
import { loadHighwayTests, saveHighwayTests } from '../../storage.ts';
import type { SuiteRow } from './Suite.tsx';

/** L'ultimo test lanciato, con il process group in cui è partito: si vede anche aprendo Autostrade da un altro gruppo. */
export interface LastRun {
  key: string;
  groupId: string;
  groupName: string;
  /** Processor o tratto provato. */
  title: string;
  test: HwTest;
  start?: HwNode;
  flow?: boolean;
  /** Assente finché il test gira. */
  result?: RunResult;
}

export interface HwRunState {
  /** Testo di avanzamento; null se non gira niente. */
  running: string | null;
  cancel: Cancel;
  results: Record<string, RunResult>;
  suite: SuiteRow[];
  /** TEMPO: dove sta il flusso, aggiornato a ogni controllo (solo mentre gira). `liveKey`: il test a cui si riferisce. */
  live?: LiveView;
  liveKey?: string;
  /** Un test è finito mentre la finestra era chiusa: da segnalare finché non la si riapre. */
  doneUnseen?: { ok: boolean; text: string };
  last?: LastRun;
}

let state: HwRunState = { running: null, cancel: { cancelled: false }, results: {}, suite: [] };
const subs = new Set<() => void>();
let dialogOpen = false;

export const hwRun = () => state;

export function setHwRun(patch: Partial<HwRunState>) {
  state = { ...state, ...patch };
  syncUnload();
  for (const s of subs) s();
}

/** Lo stato aggiornato a ogni cambio; `dialog` dice se chi lo usa è la finestra di Autostrade. */
export function useHwRun(dialog = false): HwRunState {
  const [, tick] = useState(0);
  useEffect(() => {
    const s = () => tick((n) => n + 1);
    subs.add(s);
    if (dialog) {
      dialogOpen = true;
      if (state.doneUnseen) setHwRun({ doneUnseen: undefined });
    }
    return () => {
      subs.delete(s);
      if (dialog) dialogOpen = false;
    };
  }, []);
  return state;
}

export const isHwDialogOpen = () => dialogOpen;

/** Fine di un test: se la finestra è chiusa resta un avviso sulla pagina finché non la si riapre. */
export function finishedUnseen(ok: boolean, text: string) {
  if (!dialogOpen) setHwRun({ doneUnseen: { ok, text } });
}

/** Aggiorna un test salvato anche a finestra chiusa (la finestra aperta registra il suo aggiornatore). */
let liveUpdater: ((k: string, fn: (t: HwTest) => void) => void) | undefined;
export function bindTestUpdater(fn: typeof liveUpdater) {
  liveUpdater = fn;
}
export async function updateSavedTest(k: string, fn: (t: HwTest) => void) {
  if (liveUpdater) return liveUpdater(k, fn);
  const all = await loadHighwayTests();
  if (!all[k]) return;
  fn(all[k]);
  saveHighwayTests(all);
}

const onBeforeUnload = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = '';
};
let unloadBound = false;
function syncUnload() {
  const want = !!state.running;
  if (want === unloadBound) return;
  unloadBound = want;
  if (want) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
}
