// Posizionamento sul canvas: primo punto libero in un process group.

import type { NiFiApi } from '../nifi/api.ts';
import type { Position } from '../nifi/types.ts';
import { DIM, type ComponentKind } from './compile.ts';

/** Primo punto libero a destra di quello che c'è già nel process group. */
export async function freeOrigin(api: NiFiApi, groupId: string): Promise<Position> {
  const res = await api.get(`/flow/process-groups/${groupId}`);
  const flow = res.processGroupFlow.flow;
  const items: { position: Position; w: number; h: number }[] = [];
  const push = (list: any[] | undefined, kind: ComponentKind | 'label' | 'rpg') => {
    for (const e of list ?? []) {
      const pos = e.position ?? e.component?.position;
      if (!pos) continue;
      const d =
        kind === 'label'
          ? { w: e.dimensions?.width ?? 150, h: e.dimensions?.height ?? 150 }
          : kind === 'rpg'
            ? { w: 384, h: 176 }
            : DIM[kind];
      items.push({ position: pos, ...d });
    }
  };
  push(flow.processors, 'processor');
  push(flow.funnels, 'funnel');
  push(flow.processGroups, 'group');
  push(flow.inputPorts, 'input-port');
  push(flow.outputPorts, 'output-port');
  push(flow.labels, 'label');
  push(flow.remoteProcessGroups, 'rpg');
  if (!items.length) return { x: 0, y: 0 };
  const maxX = Math.max(...items.map((i) => i.position.x + i.w));
  const minY = Math.min(...items.map((i) => i.position.y));
  return { x: Math.round(maxX + 400), y: Math.round(minY) };
}
