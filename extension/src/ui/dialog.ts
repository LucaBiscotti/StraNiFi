// Chiusura della finestra aperta da un punto qualsiasi dell'interfaccia (es. dopo una sincronizzazione riuscita).

let closer: () => void = () => {};

export const setDialogCloser = (fn: () => void) => {
  closer = fn;
};

export const closeDialog = () => closer();
