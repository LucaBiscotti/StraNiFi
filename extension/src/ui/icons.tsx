// Icone SVG pensate per la barra di NiFi (32px, colore del testo corrente).
// Sono stringhe perché servono anche fuori da Preact, nei bottoni aggiunti alla barra nativa.

// Processor X: due nastri che si incrociano (uno passa sopra l'altro), in stile con le icone a contorno di NiFi.
export const X_SVG = `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
  <defs><mask id="stranifi-x-cut"><rect width="32" height="32" fill="#fff"/><path d="M2.00 13.50 L8.07 13.50 L22.17 30.89 L26.83 27.11 L10.93 7.50 L2.00 7.50 Z" fill="#000" stroke="#000" stroke-width="3.2"/></mask></defs>
  <path d="M10.03 30.61 L23.15 10.00 L30.00 10.00 L30.00 4.00 L19.85 4.00 L4.97 27.39 Z" mask="url(#stranifi-x-cut)"/>
  <path d="M2.00 13.50 L8.07 13.50 L22.17 30.89 L26.83 27.11 L10.93 7.50 L2.00 7.50 Z"/></svg>`;

export const HIGHWAY_SVG = `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
  <path d="M12 4L4 28M20 4l8 24"/><path d="M16 6v3M16 13v4M16 21v5" stroke-width="2.6"/></svg>`;

export const Icon = ({ svg }: { svg: string }) => (
  <span style={{ display: 'inline-flex', width: '24px', height: '24px' }} dangerouslySetInnerHTML={{ __html: svg }} />
);

export function makeToolbarButton(title: string, svg: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.title = title;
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
