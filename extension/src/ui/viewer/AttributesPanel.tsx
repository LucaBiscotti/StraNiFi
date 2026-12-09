// Attributi del flowfile in un pannello laterale richiudibile e allargabile: filtro, copia di un valore con un clic,
// copia di tutti (JSON o nome=valore), dettagli della coda o dell'evento di provenance.

import { useState } from 'preact/hooks';
import type { AttributeRow, ContentDetails } from '../../nifi/content-ref.ts';

export function AttributesPanel({
  details,
  wide,
  onWide,
  onClose,
  onCopy,
}: {
  details: ContentDetails;
  wide: boolean;
  onWide: () => void;
  onClose: () => void;
  onCopy: (text: string, what: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [showInfo, setShowInfo] = useState(true);
  const f = filter.trim().toLowerCase();
  const rows = details.attributes.filter((a) => !f || a.name.toLowerCase().includes(f) || (a.value ?? '').toLowerCase().includes(f));
  const asJson = () => JSON.stringify(Object.fromEntries(details.attributes.map((a) => [a.name, a.value])), null, 2);
  const asText = () => details.attributes.map((a) => `${a.name}=${a.value ?? ''}`).join('\n');
  const changed = details.attributes.some((a) => 'previous' in a);
  return (
    <aside class={'attrs' + (wide ? ' wide' : '')}>
      <div class="attrs-head row">
        <b class="grow">Attributi ({details.attributes.length})</b>
        <button class="btn small" title={wide ? 'Stringi il pannello' : 'Allarga il pannello'} onClick={onWide}>
          {wide ? '⇥' : '⇤'}
        </button>
        <button class="btn small" title="Chiudi il pannello degli attributi" onClick={onClose}>
          ×
        </button>
      </div>
      <div class="attrs-tools row">
        <input type="text" value={filter} placeholder="Filtra per nome o valore" onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
        <button class="btn small" title="Copia tutti gli attributi come oggetto JSON" onClick={() => onCopy(asJson(), 'attributi (JSON)')}>
          JSON
        </button>
        <button class="btn small" title="Copia tutti gli attributi, uno per riga: nome=valore" onClick={() => onCopy(asText(), 'attributi')}>
          Testo
        </button>
      </div>
      {changed && <div class="muted attrs-note">Barrato: il valore dall'altra parte dell'evento (prima o dopo).</div>}
      <div class="attrs-list">
        {rows.map((a) => (
          <Attr key={a.name} a={a} onCopy={onCopy} />
        ))}
        {rows.length === 0 && <div class="muted">{details.attributes.length ? 'Nessun attributo corrisponde al filtro.' : 'Nessun attributo disponibile.'}</div>}
        {details.info.length > 0 && (
          <div class="attrs-info">
            <button class="link-btn" onClick={() => setShowInfo(!showInfo)}>
              {showInfo ? '▾' : '▸'} Dettagli
            </button>
            {showInfo && (
              <dl>
                {details.info.map(([k, v]) => (
                  <>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </>
                ))}
              </dl>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

function Attr({ a, onCopy }: { a: AttributeRow; onCopy: (text: string, what: string) => void }) {
  return (
    <div class="attr">
      <div class="attr-name" data-no-tr title="Copia il nome" onClick={() => onCopy(a.name, `nome "${a.name}"`)}>
        {a.name}
      </div>
      <div class="attr-val" title="Clic per copiare il valore" onClick={() => onCopy(a.value ?? '', `valore di "${a.name}"`)}>
        {a.value === null ? <i class="muted">null</i> : a.value === '' ? <i class="muted">(vuoto)</i> : <span data-no-tr>{a.value}</span>}
      </div>
      {'previous' in a && (
        <div class="attr-prev" data-no-tr title="Valore dall'altra parte dell'evento">
          {a.previous ?? 'null'}
        </div>
      )}
    </div>
  );
}
