// Tabella (CSV, Parquet, Avro, JSON a righe): righe visibili soltanto, intestazione fissa, clic su una riga per
// vederla per intero. La ricerca evidenzia le righe che contengono il testo e, a scelta, mostra solo quelle.

import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { tr } from '../../i18n/i18n.ts';
import { findMatches, prettyJson, type SearchOpts, type Table } from '../../model/content-view.ts';

const ROW_H = 24;
const OVERSCAN = 20;

function highlight(text: string, query: string, opts: SearchOpts): ComponentChildren {
  if (!query) return text;
  let ms;
  try {
    ms = findMatches(text, query, opts);
  } catch {
    return text;
  }
  if (!ms.length) return text;
  const out: ComponentChildren[] = [];
  let p = 0;
  for (const m of ms) {
    if (m.start > p) out.push(text.slice(p, m.start));
    out.push(<mark>{text.slice(m.start, m.end)}</mark>);
    p = m.end;
  }
  if (p < text.length) out.push(text.slice(p));
  return out;
}

export function TableView({
  table,
  records,
  hits,
  current,
  onlyHits,
  query,
  opts,
  onCopy,
}: {
  table: Table;
  /** Record originali (Parquet, Avro, JSON): il dettaglio della riga li mostra come JSON. */
  records?: unknown[];
  /** Righe che contengono la ricerca (indici in table.rows). */
  hits: number[];
  current: number;
  onlyHits: boolean;
  query: string;
  opts: SearchOpts;
  onCopy: (text: string, what: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);
  const [sel, setSel] = useState<number | null>(null);

  const order = useMemo(() => (onlyHits && query ? hits : table.rows.map((_, i) => i)), [table, hits, onlyHits, query]);
  const hitSet = useMemo(() => new Set(hits), [hits]);
  const widths = useMemo(
    () =>
      table.columns.map((c, i) => {
        let len = c.length;
        for (const r of table.rows.slice(0, 200)) len = Math.max(len, (r[i] ?? '').length);
        return Math.max(70, Math.min(320, len * 7.4 + 18));
      }),
    [table],
  );
  const numW = String(table.rows.length).length * 8 + 22;
  const total = numW + widths.reduce((a, b) => a + b, 0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  // Porta in vista la riga trovata corrente.
  useEffect(() => {
    const el = box.current;
    const row = hits[current];
    if (!el || row === undefined) return;
    const pos = order.indexOf(row);
    if (pos < 0) return;
    const y = (pos + 1) * ROW_H;
    if (y < el.scrollTop + ROW_H || y > el.scrollTop + el.clientHeight - ROW_H) el.scrollTop = Math.max(0, y - el.clientHeight / 2);
  }, [current, hits, order]);

  const first = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
  const last = Math.min(order.length, Math.ceil((top + height) / ROW_H) + OVERSCAN);
  const cur = hits[current];
  const detail = sel === null ? null : records ? prettyJson(JSON.stringify(records[sel], (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? 'null') : table.columns.map((c, i) => `${c}: ${table.rows[sel]?.[i] ?? ''}`).join('\n');

  return (
    <div class="tb-wrap">
      <div class="tb" ref={box} onScroll={(e) => setTop((e.currentTarget as HTMLDivElement).scrollTop)} data-no-tr>
        <div class="tb-inner" style={{ height: (order.length + 1) * ROW_H, width: total }}>
          <div class="tb-head" style={{ width: total }}>
            <span class="tb-num" style={{ width: numW }}>
              #
            </span>
            {table.columns.map((c, i) => (
              <span class="tb-cell" style={{ width: widths[i] }} title={c}>
                {/^(colonna \d+|valore)$/.test(c) ? tr(c) : c}
              </span>
            ))}
          </div>
          {order.slice(first, last).map((ri, j) => {
            const row = table.rows[ri];
            const cls = 'tb-row' + (ri === sel ? ' sel' : '') + (ri === cur ? ' cur' : hitSet.has(ri) && query ? ' hit' : '');
            return (
              <div class={cls} key={ri} style={{ top: (first + j + 1) * ROW_H, width: total }} onClick={() => setSel(ri === sel ? null : ri)}>
                <span class="tb-num" style={{ width: numW }}>
                  {ri + 1}
                </span>
                {row.map((v, i) => (
                  <span class="tb-cell" style={{ width: widths[i] }} title={v.length > 40 ? v.slice(0, 2000) : undefined}>
                    {query && hitSet.has(ri) ? highlight(v, query, opts) : v}
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      {detail !== null && sel !== null && (
        <div class="tb-detail">
          <div class="row">
            <b>Riga {sel + 1}</b>
            <div class="grow" />
            <button class="btn small" onClick={() => onCopy(detail, 'riga')}>
              Copia la riga
            </button>
            <button class="btn small" onClick={() => setSel(null)}>
              Chiudi
            </button>
          </div>
          <pre data-no-tr>{detail}</pre>
        </div>
      )}
    </div>
  );
}
