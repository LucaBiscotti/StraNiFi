// Sulla pagina "View content" di NiFi: il visualizzatore di StraNiFi a tutta pagina, sopra quello di NiFi.
// "Visualizzatore di NiFi" lo nasconde e lascia un bottone per riaprirlo. Dalle impostazioni si può partire nascosti.

import { useState } from 'preact/hooks';
import type { NiFiApi } from '../../nifi/api.ts';
import { getSettings } from '../../settings.ts';
import { ContentViewer } from './ContentViewer.tsx';

export function ViewerRoot({ api, target }: { api: NiFiApi; target: { ref: string; mimeType?: string } }) {
  const [visible, setVisible] = useState(getSettings().viewer);
  if (!visible) {
    return (
      <button class="viewer-fab" title="Apri questo contenuto con il visualizzatore di StraNiFi (ricerca, attributi, Parquet, copia)" onClick={() => setVisible(true)}>
        Apri con StraNiFi
      </button>
    );
  }
  return (
    <div class="viewer-overlay">
      <ContentViewer api={api} initialRef={target.ref} mimeType={target.mimeType} onHide={() => setVisible(false)} />
    </div>
  );
}
