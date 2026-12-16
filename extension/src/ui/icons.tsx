// Icone SVG pensate per la barra di NiFi (32px, colore del testo corrente).
// Sono stringhe perché servono anche fuori da Preact, nei bottoni aggiunti alla barra nativa.

// Processor X: due nastri che si incrociano (uno passa sopra l'altro), in stile con le icone a contorno di NiFi.
export const X_SVG = `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
  <defs><mask id="stranifi-x-cut"><rect width="32" height="32" fill="#fff"/><path d="M2.00 13.50 L8.07 13.50 L22.17 30.89 L26.83 27.11 L10.93 7.50 L2.00 7.50 Z" fill="#000" stroke="#000" stroke-width="3.2"/></mask></defs>
  <path d="M10.03 30.61 L23.15 10.00 L30.00 10.00 L30.00 4.00 L19.85 4.00 L4.97 27.39 Z" mask="url(#stranifi-x-cut)"/>
  <path d="M2.00 13.50 L8.07 13.50 L22.17 30.89 L26.83 27.11 L10.93 7.50 L2.00 7.50 Z"/></svg>`;

export const HIGHWAY_SVG = `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
  <path d="M12 4L4 28M20 4l8 24"/><path d="M16 6v3M16 13v4M16 21v5" stroke-width="2.6"/></svg>`;

export const LIVE_LOG_SVG = `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
  <rect x="4" y="5" width="24" height="22" rx="3"/>
  <path d="M9 12l4 4-4 4M15 20h8"/>
  <circle cx="24" cy="9" r="1.5" fill="currentColor" stroke="none"/></svg>`;

export const Icon = ({ svg }: { svg: string }) => (
  <span style={{ display: 'inline-flex', width: '24px', height: '24px' }} dangerouslySetInnerHTML={{ __html: svg }} />
);

export type TipStyle = 'v1' | 'v2';

/**
 * Tooltip come quelli della barra di NiFi: un riquadro sotto al pulsante, centrato.
 * Sulla 1.x è il qtip scuro di NiFi (stile copiato); sulla 2.x si usa la classe "tooltip" di NiFi, che segue il tema.
 */
export function attachTooltip(b: HTMLElement, label: () => string, style: TipStyle) {
  let tip: HTMLDivElement | undefined;
  const hide = () => {
    tip?.remove();
    tip = undefined;
  };
  b.addEventListener('mouseenter', () => {
    hide();
    tip = document.createElement('div');
    tip.className = style === 'v2' ? 'tooltip stranifi-tip' : 'stranifi-tip';
    tip.textContent = label();
    Object.assign(tip.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483000', pointerEvents: 'none', whiteSpace: 'nowrap', visibility: 'hidden' });
    if (style === 'v1')
      Object.assign(tip.style, {
        background: 'rgba(0,0,0,.8)',
        color: '#fff',
        font: '500 13px/12px Roboto, sans-serif',
        padding: '5px 9px',
        borderRadius: '2px',
        boxShadow: 'rgba(0,0,0,.25) 0 2px 5px',
      });
    document.body.appendChild(tip);
    const r = b.getBoundingClientRect();
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(window.innerWidth - w - 4, r.left + r.width / 2 - w / 2))}px`;
    tip.style.top = `${r.bottom + (style === 'v1' ? 11 : 8)}px`;
    tip.style.visibility = '';
  });
  b.addEventListener('mouseleave', hide);
  b.addEventListener('click', hide);
}

export function makeToolbarButton(id: string, svg: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.stranifi = id;
  b.className = 'stranifi-btn';
  Object.assign(b.style, {
    width: '56px',
    height: '56px',
    background: 'none',
    border: '0',
    cursor: 'pointer',
    color: '#004849',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    verticalAlign: 'top',
    padding: '0',
  });
  b.innerHTML = svg;
  const el = b.querySelector('svg');
  if (el) Object.assign(el.style, { width: '30px', height: '30px' });
  b.addEventListener('mouseenter', () => (b.style.background = 'rgba(0,72,73,.08)'));
  b.addEventListener('mouseleave', () => (b.style.background = 'none'));
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** "Importa dal canvas": una freccia che scende dal canvas (i riquadri) nella bozza. */
export function ImportIcon() {
  return (
    <svg class="btn-ico" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="6" height="4" rx="1" />
      <rect x="12" y="2" width="6" height="4" rx="1" />
      <path d="M8 4h4" />
      <path d="M10 8v8" />
      <path d="M6.5 12.5 10 16l3.5-3.5" />
    </svg>
  );
}
