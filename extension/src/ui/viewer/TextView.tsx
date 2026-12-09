// Testo grande senza bloccare la pagina: si disegnano solo le righe visibili (altezza fissa), con i numeri di riga
// e le occorrenze della ricerca evidenziate. L'a capo automatico spezza le righe alla larghezza della finestra.

import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { firstMatchAfter, lineEnd, lineOf, type Lines, type Match } from '../../model/content-view.ts';

export const LINE_H = 18;
const OVERSCAN = 30;

export function TextView({
  text,
  lines,
  matches,
  current,
  allSelected,
  onCols,
  gotoLine,
}: {
  /** Ctrl+G: riga vera (da 1) da portare in vista; `n` cambia a ogni richiesta. */
  gotoLine?: { line: number; n: number };
  text: string;
  lines: Lines;
  matches: Match[];
  current: number;
  /** Ctrl+A: tutto il testo selezionato (anche le righe non disegnate). */
  allSelected: boolean;
  /** Colonne che stanno nella finestra (per l'a capo automatico). */
  onCols: (cols: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);
  const [charW, setCharW] = useState(7.2);
  const digits = String(lines.count).length;
  const gutter = Math.max(3, digits) * charW + 18;

  // Larghezza di un carattere e della finestra: per le colonne e per scorrere fino a un'occorrenza.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const w = probe.current ? probe.current.getBoundingClientRect().width / 100 : 7.2;
      if (w > 0) setCharW(w);
      setHeight(el.clientHeight);
      onCols(Math.max(20, Math.floor((el.clientWidth - gutter - 24) / (w || 7.2))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [gutter]);

  // Porta in vista l'occorrenza corrente.
  useEffect(() => {
    const el = box.current;
    const m = matches[current];
    if (!el || !m) return;
    const k = lineOf(lines, m.start);
    const y = k * LINE_H;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - LINE_H * 2) el.scrollTop = Math.max(0, y - el.clientHeight / 2);
    const x = gutter + (m.start - lines.starts[k]) * charW;
    if (x < el.scrollLeft + gutter || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - gutter - el.clientWidth / 3);
  }, [current, matches, lines]);

  const [flash, setFlash] = useState(-1);
  useEffect(() => {
    const el = box.current;
    if (!el || !gotoLine) return;
    const k = lines.numbers.indexOf(Math.max(1, Math.min(lines.count, gotoLine.line)));
    if (k < 0) return;
    el.scrollTop = Math.max(0, k * LINE_H - el.clientHeight / 3);
    el.scrollLeft = 0;
    setFlash(k);
  }, [gotoLine]);

  const first = Math.max(0, Math.floor(top / LINE_H) - OVERSCAN);
  const last = Math.min(lines.starts.length, Math.ceil((top + height) / LINE_H) + OVERSCAN);
  const rows = [];
  let mi = matches.length ? firstMatchAfter(matches, lines.starts[first] ?? 0) : 0;
  for (let k = first; k < last; k++) {
    const s = lines.starts[k];
    const e = lineEnd(text, lines, k);
    const parts: ComponentChildren[] = [];
    let p = s;
    while (mi < matches.length && matches[mi].start < e) {
      const m = matches[mi];
      const a = Math.max(m.start, s);
      const b = Math.min(m.end, e);
      if (a > p) parts.push(text.slice(p, a));
      if (b > a) parts.push(<mark class={mi === current ? 'cur' : undefined}>{text.slice(a, b)}</mark>);
      p = Math.max(p, b);
      if (m.end > e) break; // continua sulla riga dopo
      mi++;
    }
    if (p < e) parts.push(text.slice(p, e));
    const n = lines.numbers[k];
    rows.push(
      <div class={'tv-line' + (k === flash ? ' flash' : '')} key={k} style={{ top: k * LINE_H }}>
        <span class="tv-num" style={{ width: gutter }}>
          {n || '↪'}
        </span>
        <span class="tv-text">{parts.length ? parts : '​'}</span>
      </div>,
    );
  }

  return (
    <div class={'tv' + (allSelected ? ' all' : '')} ref={box} tabIndex={0} onScroll={(e) => setTop((e.currentTarget as HTMLDivElement).scrollTop)} data-no-tr>
      <span class="tv-probe" ref={probe}>
        {'x'.repeat(100)}
      </span>
      <div class="tv-inner" style={{ height: lines.starts.length * LINE_H + 8, width: gutter + lines.maxLen * charW + 40 }}>
        {rows}
      </div>
    </div>
  );
}
