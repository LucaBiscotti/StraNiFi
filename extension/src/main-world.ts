// Gira nel "MAIN world" della pagina, dove esistono gli oggetti JS di NiFi (window.nf in 1.x).
// Il content script non li vede: gli parla con CustomEvent e payload JSON (stringhe, così passano tra i due mondi).

type Handler = (...args: any[]) => unknown;

const nf = () => (window as any).nf;

const ops: Record<string, Handler> = {
  'v1.available': () => !!nf()?.CanvasUtils,
  'v1.getGroupId': () => nf().CanvasUtils.getGroupId(),
  'v1.reload': () =>
    new Promise<void>((resolve) => {
      const r = nf().CanvasUtils.reload?.() ?? nf().Actions.reload();
      if (r && typeof r.always === 'function') r.always(() => resolve());
      else resolve();
    }),
  'v1.showComponent': (groupId: string, componentId: string) => {
    nf().CanvasUtils.showComponent(groupId, componentId);
  },
  // Selezione sul canvas: id e tipo (dalla classe SVG: processor, funnel, process-group, input-port, ...).
  'v1.selection': () => {
    const out: { id: string; kind: string }[] = [];
    nf()
      .CanvasUtils.getSelection()
      .each(function (this: SVGGElement, d: any) {
        const kind = ['processor', 'funnel', 'process-group', 'input-port', 'output-port', 'connection', 'label'].find((k) =>
          this.classList.contains(k),
        );
        out.push({ id: d.id, kind: kind ?? 'other' });
      });
    return out;
  },
};

window.addEventListener('stranifi:request', async (e) => {
  const { id, op, args } = JSON.parse((e as CustomEvent<string>).detail);
  let reply: object;
  try {
    const handler = ops[op];
    if (!handler) throw new Error(`operazione sconosciuta: ${op}`);
    reply = { id, ok: true, result: await handler(...(args ?? [])) };
  } catch (err) {
    reply = { id, ok: false, error: String((err as Error)?.message ?? err) };
  }
  window.dispatchEvent(new CustomEvent('stranifi:response', { detail: JSON.stringify(reply) }));
});
