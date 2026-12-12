// Allinea e distribuisci i componenti selezionati sul canvas di NiFi. Cambiano solo le posizioni (come "Riallinea").
// La parte pura è `alignBoxes`; `alignCanvas` legge le posizioni da NiFi e le scrive.

import type { NiFiApi } from '../nifi/api.ts';
import type { ComponentKind } from './compile.ts';
import { DIM } from './compile.ts';

export type AlignMode = 'left' | 'centerX' | 'top' | 'distributeX' | 'distributeY';

export const ALIGN_LABEL: Record<AlignMode, string> = {
  left: 'Allinea a sinistra',
  centerX: 'Allinea al centro',
  top: 'Allinea in alto',
  distributeX: 'Distribuisci in orizzontale',
  distributeY: 'Distribuisci in verticale',
};

/** Etichette brevi dei bottoni nella Structure. */
export const ALIGN_SHORT: Record<AlignMode, string> = {
  left: '⇤ Sinistra',
  centerX: '⇔ Centro',
  top: '⤒ Alto',
  distributeX: '↔ Distribuisci',
  distributeY: '↕ Distribuisci',
};

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Nuove posizioni (angolo in alto a sinistra, interi) dei box. Allinea rispetto al box di insieme della selezione;
 * distribuisce tenendo fermi il primo e l'ultimo (sull'asse scelto) e spaziando gli altri in parti uguali.
 * Restituisce solo i box che cambiano. Distribuire richiede almeno 3 componenti.
 */
export function alignBoxes(boxes: Box[], mode: AlignMode): { id: string; x: number; y: number }[] {
  if (boxes.length < 2) return [];
  const minX = Math.min(...boxes.map((b) => b.x));
  const maxR = Math.max(...boxes.map((b) => b.x + b.w));
  const minY = Math.min(...boxes.map((b) => b.y));
  const next = new Map<string, { x: number; y: number }>();
  const put = (b: Box, x: number, y: number) => next.set(b.id, { x: Math.round(x), y: Math.round(y) });

  switch (mode) {
    case 'left':
      for (const b of boxes) put(b, minX, b.y);
      break;
    case 'top':
      for (const b of boxes) put(b, b.x, minY);
      break;
    case 'centerX': {
      const mid = (minX + maxR) / 2;
      for (const b of boxes) put(b, mid - b.w / 2, b.y);
      break;
    }
    case 'distributeX':
    case 'distributeY': {
      if (boxes.length < 3) return [];
      const horiz = mode === 'distributeX';
      const centre = (b: Box) => (horiz ? b.x + b.w / 2 : b.y + b.h / 2);
      const sorted = [...boxes].sort((a, b) => centre(a) - centre(b));
      const first = centre(sorted[0]);
      const last = centre(sorted[sorted.length - 1]);
      sorted.forEach((b, i) => {
        const c = first + (i * (last - first)) / (sorted.length - 1);
        if (horiz) put(b, c - b.w / 2, b.y);
        else put(b, b.x, c - b.h / 2);
      });
      break;
    }
  }
  return boxes
    .map((b) => ({ id: b.id, ...next.get(b.id)! }))
    .filter((p) => {
      const b = boxes.find((x) => x.id === p.id)!;
      return p.x !== b.x || p.y !== b.y;
    });
}

const RESOURCE: Partial<Record<string, string>> = {
  processor: 'processors',
  funnel: 'funnels',
  'process-group': 'process-groups',
  'input-port': 'input-ports',
  'output-port': 'output-ports',
};
const KIND: Partial<Record<string, ComponentKind>> = {
  processor: 'processor',
  funnel: 'funnel',
  'process-group': 'group',
  'input-port': 'input-port',
  'output-port': 'output-port',
};

/** Allinea i componenti selezionati sul canvas (id e tipo come li dà l'adattatore). Ritorna quanti si sono spostati. */
export async function alignCanvas(
  api: NiFiApi,
  selection: { id: string; kind: string }[],
  mode: AlignMode,
): Promise<number> {
  const items = selection.filter((s) => RESOURCE[s.kind]);
  const boxes: Box[] = [];
  const cur = new Map<string, { path: string; revision: unknown }>();
  for (const s of items) {
    const path = `/${RESOURCE[s.kind]}/${s.id}`;
    const entity = await api.get(path);
    const dim = DIM[KIND[s.kind]!];
    boxes.push({ id: s.id, x: entity.component.position.x, y: entity.component.position.y, w: dim.w, h: dim.h });
    cur.set(s.id, { path, revision: entity.revision });
  }
  const moves = alignBoxes(boxes, mode);
  for (const m of moves) {
    const { path, revision } = cur.get(m.id)!;
    await api.put(path, { revision: { ...(revision as object), clientId: api.clientId }, component: { id: m.id, position: { x: m.x, y: m.y } } });
  }
  return moves.length;
}
