// Da mettere dentro una sottofinestra: mentre è aperta, Esc chiude lei e non la finestra di StraNiFi.

import { useEffect, useRef } from 'preact/hooks';
import { pushSubWindow } from './dialog.ts';

export function EscClose({ onClose }: { onClose: () => void }) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => pushSubWindow(() => ref.current()), []);
  return null;
}
