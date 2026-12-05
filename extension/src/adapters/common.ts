import type { NiFiApi } from "../nifi/api.ts";

/** Fallback comune: id del root process group. */
export async function rootGroupId(api: NiFiApi): Promise<string> {
  const res = await api.get<{ processGroupFlow: { id: string } }>('/flow/process-groups/root');
  return res.processGroupFlow.id;
}

/** Bottoni flottanti, usati quando non si trova la barra nativa. */
export function mountFloating(buttons: HTMLElement[]) {
  let bar = document.getElementById('stranifi-floating');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'stranifi-floating';
    Object.assign(bar.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '2147483000',
      display: 'flex',
      gap: '8px',
      background: '#004849',
      padding: '6px',
      borderRadius: '6px',
      boxShadow: '0 2px 8px rgba(0,0,0,.3)',
    });
    document.body.appendChild(bar);
  }
  for (const b of buttons) {
    b.style.color = '#fff';
    bar.appendChild(b);
  }
}
