// Percorso delle connessioni: se una coda passa sopra a un altro componente, la si fa girare al largo
// con delle pieghe, lungo i corridoi liberi tra colonne e righe (dove ci sta anche l'etichetta della coda).
// Se non c'è un percorso pulito, la connessione resta com'era.

import type { Position } from '../nifi/types.ts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Margine attorno ai componenti che una linea non deve toccare. */
const MARGIN = 10;
/** Distanza dei corridoi dai componenti: metà dello spazio tra due colonne (o due righe) del piano. */
const LANE_X = 144;
const LANE_Y = 55;
/** Peso di una piega (meglio una linea un po' più lunga che una con tante pieghe). */
const BEND_COST = 120;

const center = (r: Rect): Position => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Il segmento a-b attraversa il rettangolo r (allargato del margine)? Liang-Barsky. */
function crosses(a: Position, b: Position, r: Rect): boolean {
  const x0 = r.x - MARGIN,
    y0 = r.y - MARGIN,
    x1 = r.x + r.w + MARGIN,
    y1 = r.y + r.h + MARGIN;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  let t0 = 0,
    t1 = 1;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a.x - x0) && clip(dx, x1 - a.x) && clip(-dy, a.y - y0) && clip(dy, y1 - a.y) && t0 < t1;
}

/** Quanti componenti tocca la linea. Sorgente e destinazione contano solo per i tratti in mezzo. */
function hits(pts: Position[], obstacles: Rect[], from: Rect, to: Rect, stopAt = Infinity): number {
  let n = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const own = [...(i > 0 ? [from] : []), ...(i + 2 < pts.length ? [to] : [])];
    for (const r of [...obstacles, ...own]) {
      if (crosses(pts[i], pts[i + 1], r)) n++;
      if (n >= stopAt) return n;
    }
  }
  return n;
}

const length = (pts: Position[]) => pts.slice(1).reduce((a, p, i) => a + Math.abs(p.x - pts[i].x) + Math.abs(p.y - pts[i].y), 0);

/**
 * Pieghe per andare da `from` a `to` senza passare sopra agli ostacoli.
 * Tiene quelle attuali se sono già pulite; altrimenti prova una, due o tre pieghe lungo i corridoi.
 */
export function routeAround(from: Rect, to: Rect, bends: Position[], obstacles: Rect[]): Position[] {
  const s = center(from);
  const d = center(to);
  const now = hits([s, ...bends, d], obstacles, from, to);
  if (!now) return bends;

  // Solo gli ostacoli nei dintorni contano per i corridoi.
  const box = { x0: Math.min(s.x, d.x) - 1200, x1: Math.max(s.x, d.x) + 1200, y0: Math.min(s.y, d.y) - 800, y1: Math.max(s.y, d.y) + 800 };
  const near = obstacles.filter((o) => o.x + o.w > box.x0 && o.x < box.x1 && o.y + o.h > box.y0 && o.y < box.y1);
  const xs = new Set([s.x, d.x]);
  const ys = new Set([s.y, d.y]);
  for (const o of [...near, from, to]) {
    xs.add(o.x - LANE_X);
    xs.add(o.x + o.w + LANE_X);
    ys.add(o.y - LANE_Y);
    ys.add(o.y + o.h + LANE_Y);
  }

  const cands: Position[][] = [[], [{ x: d.x, y: s.y }], [{ x: s.x, y: d.y }]];
  for (const x of xs) cands.push([{ x, y: s.y }, { x, y: d.y }]);
  for (const y of ys) cands.push([{ x: s.x, y }, { x: d.x, y }]);
  const tryAll = (list: Position[][]) => {
    const scored = list
      .map((b) => ({ b, cost: length([s, ...b, d]) + BEND_COST * b.length }))
      .sort((a, b) => a.cost - b.cost);
    return scored.find((c) => hits([s, ...c.b, d], near, from, to, 1) === 0)?.b;
  };
  let best = tryAll(cands);
  if (!best) {
    const three: Position[][] = [];
    for (const x of xs)
      for (const y of ys) {
        three.push([{ x, y: s.y }, { x, y }, { x: d.x, y }]);
        three.push([{ x: s.x, y }, { x, y }, { x, y: d.y }]);
      }
    best = tryAll(three);
  }
  if (!best) return bends;
  // Le pieghe che non cambiano direzione non servono.
  const pts = [s, ...best.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })), d];
  return pts.slice(1, -1).filter((p, i) => {
    const a = pts[i],
      b = pts[i + 2];
    return !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
  });
}

/** Quanti componenti tocca una connessione (per i test e i controlli). */
export const lineHits = (from: Rect, to: Rect, bends: Position[], obstacles: Rect[]) => hits([center(from), ...bends, center(to)], obstacles, from, to);
