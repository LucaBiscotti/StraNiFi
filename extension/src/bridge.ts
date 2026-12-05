// Lato content script del ponte verso il MAIN world (vedi main-world.ts).

let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

window.addEventListener('stranifi:response', (e) => {
  const msg = JSON.parse((e as CustomEvent<string>).detail);
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.ok) p.resolve(msg.result);
  else p.reject(new Error(msg.error));
});

export function callPage<T = unknown>(op: string, ...args: unknown[]): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    window.dispatchEvent(new CustomEvent('stranifi:request', { detail: JSON.stringify({ id, op, args }) }));
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`timeout: ${op}`));
    }, 10000);
  });
}
