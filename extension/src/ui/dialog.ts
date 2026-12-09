// Chiusura della finestra aperta da un punto qualsiasi dell'interfaccia (es. dopo una sincronizzazione riuscita),
// e pila delle sottofinestre (avvisi, Processor e code, impostazioni, scelta del tipo…): Esc chiude solo l'ultima.

let closer: () => void = () => {};

export const setDialogCloser = (fn: () => void) => {
  closer = fn;
};

export const closeDialog = () => closer();

const subWindows: (() => void)[] = [];

export function pushSubWindow(close: () => void): () => void {
  subWindows.push(close);
  return () => {
    const i = subWindows.lastIndexOf(close);
    if (i >= 0) subWindows.splice(i, 1);
  };
}

/** Chiude l'ultima sottofinestra aperta. False se non ce n'è nessuna (allora Esc chiude la finestra principale). */
export function closeTopSubWindow(): boolean {
  const top = subWindows[subWindows.length - 1];
  if (!top) return false;
  top();
  return true;
}

export const hasSubWindow = () => subWindows.length > 0;
