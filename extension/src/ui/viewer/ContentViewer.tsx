// Visualizzatore di StraNiFi per "View content": prende il posto della pagina di NiFi (1.x e 2.x).
// - viste secondo il formato: JSON / XML indentati, tabella per CSV, Parquet, Avro e JSON a righe, schema,
//   immagini, PDF, esadecimale; gzip decompresso al volo;
// - Ctrl+F con evidenziazione, conteggio, maiuscole, parola intera, regex; Ctrl+G per andare a una riga;
// - copia di tutto (anche Ctrl+A, Ctrl+C), apertura in una scheda nel formato del file, download;
// - attributi in un pannello richiudibile, flowfile precedente / successivo della stessa coda.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { readAvroFile } from '../../model/avro-file.ts';
import { inflate } from '../../model/compress.ts';
import {
  decodeText,
  detectFormat,
  downloadName,
  ENCODINGS,
  findMatches,
  FORMAT_LABEL,
  MAX_MATCHES,
  guessDelimiter,
  guessEncoding,
  hexDump,
  imageMime,
  isWellFormedXml,
  looksBinary,
  matchRows,
  prettyJson,
  prettyNdjson,
  prettyXml,
  recordsJson,
  safeOpenType,
  splitLines,
  tableFromCsv,
  tableFromRecords,
  tableText,
  type Format,
  type Match,
  type SearchOpts,
  type Table,
  type TextEncoding,
} from '../../model/content-view.ts';
import { sizeText } from '../../model/highway.ts';
import { tr } from '../../i18n/i18n.ts';
import { readParquet } from '../../model/parquet.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import { fetchDetails, parseRef, siblingRef, withRef, type ContentDetails } from '../../nifi/content-ref.ts';
import { listQueue, type QueuedFlowFile } from '../../nifi/queues.ts';
import { AttributesPanel } from './AttributesPanel.tsx';
import { TableView } from './TableView.tsx';
import { TextView } from './TextView.tsx';

/** Oltre questa dimensione si chiede prima di caricare il contenuto nel browser. */
const CONFIRM_SIZE = 50 * 1024 * 1024;
/** Senza a capo automatico le righe più lunghe vengono comunque spezzate qui (un JSON minificato da 10 MB). */
const MAX_COL = 4000;
const MAX_ROWS = 100000;

type ViewId = 'formatted' | 'text' | 'table' | 'json' | 'schema' | 'hex' | 'image' | 'pdf';

const VIEW_LABEL: Record<ViewId, string> = {
  formatted: 'Formattato',
  text: 'Testo',
  table: 'Tabella',
  json: 'JSON',
  schema: 'Schema',
  hex: 'Esadecimale',
  image: 'Immagine',
  pdf: 'PDF',
};

function viewsFor(f: Format): ViewId[] {
  switch (f) {
    case 'json':
    case 'xml':
      return ['formatted', 'text', 'hex'];
    case 'ndjson':
      return ['formatted', 'table', 'text', 'hex'];
    case 'csv':
      return ['table', 'text', 'hex'];
    case 'parquet':
    case 'avro':
      return ['table', 'json', 'schema', 'hex'];
    case 'image':
      return ['image', 'hex'];
    case 'pdf':
      return ['pdf', 'hex'];
    case 'zip':
    case 'binary':
      return ['hex', 'text'];
    case 'empty':
      return [];
    default:
      return ['text', 'hex'];
  }
}

const TEXTUAL = new Set<Format>(['json', 'ndjson', 'xml', 'csv', 'yaml', 'html', 'text']);

interface Analysis {
  /** Byte da mostrare (già decompressi se il contenuto era gzip). */
  data: Uint8Array;
  format: Format;
  /** Formato dei byte originali (es. gzip). */
  original: Format;
  imageType?: string;
  encoding: TextEncoding;
  note?: string;
}

async function analyze(bytes: Uint8Array, hints: { mime?: string; filename?: string }): Promise<Analysis> {
  const sniff = (b: Uint8Array): { format: Format; encoding: TextEncoding } => {
    const encoding = guessEncoding(b);
    const text = looksBinary(b) && !encoding.startsWith('utf-16') ? undefined : decodeText(b.subarray(0, 2 * 1024 * 1024), encoding);
    // Il testo completo serve solo per riconoscere JSON (che si valida tutto): per i file grandi basta l'inizio.
    let format = detectFormat(b, text, hints);
    if (format === 'text' && text !== undefined && b.length > 2 * 1024 * 1024) {
      const full = decodeText(b, encoding);
      format = detectFormat(b, full, hints);
    }
    return { format, encoding };
  };
  const first = sniff(bytes);
  if (first.format === 'gzip') {
    try {
      const inner = await inflate(bytes, 'gzip');
      const s = sniff(inner);
      return { data: inner, format: s.format, original: 'gzip', encoding: s.encoding, imageType: imageMime(inner), note: `decompresso da gzip: ${sizeText(bytes.length)} → ${sizeText(inner.length)}` };
    } catch (e) {
      return { data: bytes, format: 'binary', original: 'gzip', encoding: 'windows-1252', note: `gzip non valido: ${(e as Error).message}` };
    }
  }
  return { data: bytes, format: first.format, original: first.format, encoding: first.encoding, imageType: imageMime(bytes) };
}

interface Decoded {
  records: unknown[];
  columns?: string[];
  schema: string;
  info: string;
}

async function decodeRecords(a: Analysis): Promise<Decoded> {
  if (a.format === 'parquet') {
    const p = await readParquet(a.data, { maxRows: MAX_ROWS });
    const meta = Object.entries(p.meta)
      .map(([k, v]) => `${k}: ${v.length > 2000 ? v.slice(0, 2000) + '…' : v}`)
      .join('\n');
    return {
      records: p.rows,
      columns: p.columns.map((c) => c.name),
      // Lo schema sta in un'area non tradotta (è un dato): le righe di commento passano da tr() qui.
      schema: [
        p.schema,
        '',
        `# ${tr(`righe: ${p.numRows} · gruppi di righe: ${p.rowGroups} · compressione: ${p.codecs.join(', ') || '-'}`)}`,
        ...(p.createdBy ? [`# ${tr(`creato da: ${p.createdBy}`)}`] : []),
        ...(meta ? ['', `# ${tr('metadati')}`, meta] : []),
      ].join('\n'),
      info: `Parquet · ${p.numRows} righe · ${p.columns.length} colonne · ${p.rowGroups} gruppi · ${p.codecs.join(', ') || '-'}${p.truncated ? ` · mostrate le prime ${p.rows.length}` : ''}`,
    };
  }
  const r = await readAvroFile(a.data, { maxRows: MAX_ROWS });
  const meta = Object.entries(r.meta)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  return {
    records: r.records,
    schema: JSON.stringify(r.schema, null, 2) + (meta ? `\n\n// ${tr('metadati')}\n${meta}` : ''),
    info: `Avro · ${r.records.length}${r.truncated ? '+' : ''} record · ${r.blocks} blocchi · compressione ${r.codec}${r.truncated ? ` · mostrati i primi ${r.records.length}` : ''}`,
  };
}

// ---------------------------------------------------------------- preferenze (localStorage della pagina di NiFi)

const pref = <T extends string>(key: string, def: T): T => {
  try {
    return (localStorage.getItem(`stranifi:viewer:${key}`) as T) || def;
  } catch {
    return def;
  }
};
const savePref = (key: string, v: string) => {
  try {
    localStorage.setItem(`stranifi:viewer:${key}`, v);
  } catch {
    /* niente */
  }
};

// ---------------------------------------------------------------- appunti e file

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    /* senza permesso o senza focus: si prova alla vecchia maniera */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  Object.assign(ta.style, { position: 'fixed', left: '-9999px', top: '0' });
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('Il browser non ha permesso la copia negli appunti.');
}

function blobOf(data: Uint8Array | string, type: string): Blob {
  return new Blob([data as BlobPart], { type });
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function openInTab(blob: Blob): boolean {
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  return !!w;
}

// ---------------------------------------------------------------- componente

export function ContentViewer({ api, initialRef, mimeType, onHide }: { api: NiFiApi; initialRef: string; mimeType?: string; onHide: () => void }) {
  const [ref, setRef] = useState(initialRef);
  const parsed = useMemo(() => parseRef(ref), [ref]);
  const [details, setDetails] = useState<ContentDetails | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmBig, setConfirmBig] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [decoded, setDecoded] = useState<Decoded | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [encoding, setEncoding] = useState<TextEncoding>('utf-8');
  const [delim, setDelim] = useState<string>('auto');
  const [view, setView] = useState<ViewId>('text');
  const [wrap, setWrap] = useState(pref<string>('wrap', 'off') === 'on');
  const [cols, setCols] = useState(120);
  const [attrs, setAttrs] = useState(pref<'open' | 'wide' | 'closed'>('attrs', 'open'));
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [allSelected, setAllSelected] = useState(false);
  const [siblings, setSiblings] = useState<QueuedFlowFile[] | null>(null);
  const [gotoLine, setGotoLine] = useState<{ line: number; n: number } | undefined>();

  // ricerca
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [opts, setOpts] = useState<SearchOpts>({});
  const [onlyHits, setOnlyHits] = useState(false);
  const [current, setCurrent] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);

  const say = (text: string, isError = false) => {
    setToast({ text, error: isError });
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 4000);
  };

  // ---- caricamento: dettagli, poi contenuto (chiedendo prima se è enorme)
  const loadContent = async (path: string) => {
    setError(null);
    try {
      setBytes(new Uint8Array(await api.bytes(path)));
    } catch (e) {
      const msg = (e as Error).message;
      setError(/-> 404/.test(msg) ? 'Il contenuto non c\'è più: il flowfile ha lasciato la coda o il contenuto è stato eliminato.' : msg);
    }
  };

  useEffect(() => {
    if (!parsed) {
      setError('Indirizzo del contenuto non riconosciuto.');
      return;
    }
    let stop = false;
    setDetails(null);
    setDetailsError(null);
    setBytes(null);
    setAnalysis(null);
    setDecoded(null);
    setDecodeError(null);
    setError(null);
    setConfirmBig(null);
    setAllSelected(false);
    (async () => {
      let d: ContentDetails;
      try {
        d = await fetchDetails(api, parsed);
      } catch (e) {
        d = { title: '', attributes: [], info: [] };
        if (!stop) setDetailsError((e as Error).message);
      }
      if (stop) return;
      setDetails(d);
      if ((d.size ?? 0) > CONFIRM_SIZE) setConfirmBig(d.size!);
      else await loadContent(parsed.contentPath);
    })();
    return () => {
      stop = true;
    };
  }, [ref]);

  // ---- analisi dei byte: formato, gzip, codifica, vista iniziale
  useEffect(() => {
    if (!bytes || !details) return;
    let stop = false;
    analyze(bytes, { mime: details.mime ?? mimeType, filename: details.filename }).then((a) => {
      if (stop) return;
      setAnalysis(a);
      setEncoding(a.encoding);
      setView(viewsFor(a.format)[0] ?? 'text');
      if (a.format === 'parquet' || a.format === 'avro') {
        decodeRecords(a)
          .then((d) => !stop && setDecoded(d))
          .catch((e) => {
            if (stop) return;
            setDecodeError((e as Error).message);
            setView('hex');
          });
      }
    });
    return () => {
      stop = true;
    };
  }, [bytes, details]);

  // ---- flowfile della stessa coda (◀ ▶)
  useEffect(() => {
    if (parsed?.kind !== 'queue' || siblings) return;
    listQueue(api, parsed.connectionId)
      .then(setSiblings)
      .catch(() => setSiblings([]));
  }, [parsed]);

  // ---- testo e tabella della vista corrente
  const format = analysis?.format ?? 'empty';
  const text = useMemo(() => (analysis && (TEXTUAL.has(format) || view === 'text') ? decodeText(analysis.data, encoding) : ''), [analysis, encoding, view === 'text']);

  const ndRecords = useMemo(() => {
    if (format !== 'ndjson') return undefined;
    return text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return l;
        }
      });
  }, [format, text]);

  const xmlOk = useMemo(() => format !== 'xml' || isWellFormedXml(text), [format, text]);
  const viewText: string | null = useMemo(() => {
    if (!analysis) return null;
    switch (view) {
      case 'formatted':
        if (format === 'json') return prettyJson(text.trimStart());
        if (format === 'ndjson') return prettyNdjson(text);
        if (format === 'xml') return xmlOk ? prettyXml(text) : text;
        return text;
      case 'text':
        return text;
      case 'json':
        return decoded ? recordsJson(decoded.records) : null;
      case 'schema':
        return decoded?.schema ?? null;
      case 'hex':
        return hexDump(analysis.data).replace(/… altri \d+ byte non mostrati$/, (m) => tr(m));
      default:
        return null;
    }
  }, [analysis, view, text, decoded, xmlOk]);

  const table: Table | null = useMemo(() => {
    if (view !== 'table' || !analysis) return null;
    if (format === 'csv') return tableFromCsv(text, delim === 'auto' ? (guessDelimiter(text) ?? ',') : delim === 'tab' ? '\t' : delim);
    if (format === 'ndjson' && ndRecords) return tableFromRecords(ndRecords);
    if (decoded) return tableFromRecords(decoded.records, decoded.columns);
    return null;
  }, [view, analysis, text, delim, decoded, ndRecords]);
  const tableRecords = format === 'ndjson' ? ndRecords : decoded?.records;

  const lines = useMemo(() => (viewText === null ? null : splitLines(viewText, wrap ? Math.max(20, cols) : MAX_COL)), [viewText, wrap, cols]);

  // ---- ricerca
  const search = useMemo((): { matches: Match[]; error: string | null } => {
    if (!searchOpen || !query || viewText === null || view === 'table') return { matches: [], error: null };
    try {
      return { matches: findMatches(viewText, query, opts), error: null };
    } catch {
      return { matches: [], error: 'Espressione regolare non valida' };
    }
  }, [viewText, query, opts, searchOpen, view]);
  const matches = search.matches;
  const searchError = search.error;
  const hits = useMemo(() => {
    if (!searchOpen || !query || !table) return [];
    try {
      return matchRows(table, query, opts);
    } catch {
      return [];
    }
  }, [table, query, opts, searchOpen]);
  const count = view === 'table' ? hits.length : matches.length;
  useEffect(() => setCurrent(0), [query, opts, view, viewText, table]);
  const step = (d: number) => count && setCurrent((c) => (Math.min(c, count - 1) + d + count) % count);
  const cur = count ? Math.min(current, count - 1) : 0;

  // ---- azioni
  const filename = details?.filename;
  const copyView = async (what?: string) => {
    const t = view === 'table' && table ? tableText(table) : viewText;
    if (t === null || t === undefined) return;
    try {
      await copyText(t);
      say(`Copiato: ${what ?? 'tutto il contenuto'} (${t.length} caratteri). Incollalo dove vuoi, ad esempio in Notepad++ con Ctrl+V.`);
    } catch (e) {
      say((e as Error).message, true);
    }
  };
  const copySome = async (t: string, what: string) => {
    try {
      await copyText(t);
      say(`Copiato: ${what}`);
    } catch (e) {
      say((e as Error).message, true);
    }
  };
  const viewBlob = (): Blob | null => {
    if (!analysis) return null;
    if (view === 'image' || view === 'pdf') return blobOf(analysis.data, safeOpenType(format, analysis.imageType));
    if (view === 'table' && table) return blobOf(tableText(table, ','), 'text/plain;charset=utf-8');
    if (viewText === null) return null;
    const asJson = format === 'json' || view === 'json';
    return blobOf(viewText, asJson && view !== 'hex' ? safeOpenType('json') : 'text/plain;charset=utf-8');
  };
  const openTab = () => {
    const b = viewBlob();
    if (b && !openInTab(b)) say('Il browser ha bloccato la scheda nuova: consenti i popup per questa pagina.', true);
  };
  const downloadOriginal = () => bytes && analysis && download(blobOf(bytes, 'application/octet-stream'), downloadName(filename, analysis.original, analysis.imageType));
  const downloadView = () => {
    const b = viewBlob();
    if (!b || !analysis) return;
    const base = (filename || 'flowfile').replace(/\.[A-Za-z0-9]{1,8}$/, '');
    const ext = view === 'table' ? 'csv' : view === 'json' || (view === 'formatted' && format === 'json') ? 'json' : view === 'formatted' && format === 'xml' ? 'xml' : 'txt';
    download(b, downloadName(`${base}${view === 'hex' ? '.hex' : view === 'schema' ? '.schema' : ''}.${ext}`, 'text'));
  };

  const navigate = (ff: QueuedFlowFile) => {
    const next = siblingRef(ref, ff.uuid, ff.clusterNodeId);
    try {
      history.replaceState(history.state, '', withRef(location.href, next));
    } catch {
      /* indirizzo non aggiornabile: si cambia solo il contenuto */
    }
    setRef(next);
  };
  const currentId = parsed?.kind === 'queue' ? parsed.flowFileId : undefined;
  const pos = siblings && currentId ? siblings.findIndex((s) => s.uuid === currentId) : -1;

  // ---- tastiera: Ctrl+F, F3, Ctrl+G, Ctrl+A / Ctrl+C, Esc
  const textual = view !== 'image' && view !== 'pdf';
  const openSearch = () => {
    setSearchOpen(true);
    setTimeout(() => {
      searchInput.current?.focus();
      searchInput.current?.select();
    });
  };
  const state = useRef({ searchOpen, allSelected, textual, step, copyView, view, lines, openSearch });
  state.current = { searchOpen, allSelected, textual, step, copyView, view, lines, openSearch };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = state.current;
      const target = e.composedPath()[0] as HTMLElement | undefined;
      const inField = !!target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const handled = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (mod && k === 'f') {
        handled();
        s.openSearch();
      } else if (e.key === 'F3' || (mod && k === 'g' && e.shiftKey)) {
        handled();
        if (!s.searchOpen) setSearchOpen(true);
        s.step(e.shiftKey ? -1 : 1);
      } else if (mod && k === 'g' && s.lines && s.view !== 'table') {
        handled();
        const n = Number(window.prompt('Vai alla riga:', ''));
        if (Number.isFinite(n) && n > 0) setGotoLine({ line: Math.floor(n), n: Date.now() });
      } else if (mod && k === 'a' && !inField && s.textual) {
        handled();
        setAllSelected(true);
        window.getSelection()?.removeAllRanges();
      } else if (mod && k === 'c' && !inField && s.allSelected) {
        handled();
        s.copyView();
      } else if (e.key === 'Escape') {
        if (s.allSelected) {
          handled();
          setAllSelected(false);
        } else if (s.searchOpen) {
          handled();
          setSearchOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => {
    if (!allSelected) return;
    const clear = () => setAllSelected(false);
    window.addEventListener('mousedown', clear, true);
    return () => window.removeEventListener('mousedown', clear, true);
  }, [allSelected]);

  // ---- disegno
  const views = viewsFor(format);
  const setAttrsMode = (m: 'open' | 'wide' | 'closed') => {
    setAttrs(m);
    savePref('attrs', m);
  };
  const size = bytes?.length ?? details?.size;

  return (
    <div class="viewer">
      <div class="dlg-head viewer-head">
        <div class="dlg-title viewer-title">
          <span>Contenuto del flowfile</span>
          {filename && (
            <span class="viewer-file" data-no-tr title={filename}>
              {filename}
            </span>
          )}
        </div>
        {/* Coda: nomi dei componenti (dati, non si traducono). Provenance: "Provenance: X su Y" si traduce. */}
        <div class="viewer-sub" data-no-tr={parsed?.kind === 'queue' ? '' : undefined}>
          {details?.title}
        </div>
        <div class="spacer" />
        {analysis && <span class="badge">{FORMAT_LABEL[format]}</span>}
        {size !== undefined && <span class="badge">{sizeText(size)}</span>}
        {parsed?.kind === 'queue' && siblings && siblings.length > 1 && (
          <div class="viewer-nav">
            <button class="close" disabled={pos <= 0} title="Flowfile precedente nella coda" onClick={() => navigate(siblings[pos - 1])}>
              ◀
            </button>
            <span title="Posizione tra i flowfile elencati da NiFi (al massimo 100)">{pos >= 0 ? `${pos + 1} / ${siblings.length}` : `– / ${siblings.length}`}</span>
            <button class="close" disabled={pos < 0 || pos >= siblings.length - 1} title="Flowfile successivo nella coda" onClick={() => navigate(siblings[pos + 1])}>
              ▶
            </button>
          </div>
        )}
        <button class="btn small viewer-native" title="Nasconde StraNiFi e mostra il visualizzatore di NiFi" onClick={onHide}>
          Visualizzatore di NiFi
        </button>
      </div>

      <div class="viewer-tools">
        <div class="seg">
          {views.map((v) => (
            <button key={v} class={v === view ? 'on' : ''} onClick={() => setView(v)}>
              {v === 'text' && (format === 'json' || format === 'xml' || format === 'ndjson') ? 'Originale' : VIEW_LABEL[v]}
            </button>
          ))}
        </div>
        {analysis && (view === 'text' || view === 'formatted' || (view === 'table' && format === 'csv')) && (
          <select class="viewer-enc" title="Codifica dei caratteri" value={encoding} onChange={(e) => setEncoding((e.target as HTMLSelectElement).value as TextEncoding)}>
            {ENCODINGS.map((x) => (
              <option key={x.v} value={x.v}>
                {x.label}
              </option>
            ))}
          </select>
        )}
        {view === 'table' && format === 'csv' && (
          <select class="viewer-enc" title="Separatore delle colonne" value={delim} onChange={(e) => setDelim((e.target as HTMLSelectElement).value)}>
            <option value="auto">separatore automatico</option>
            <option value=",">virgola ,</option>
            <option value=";">punto e virgola ;</option>
            <option value="tab">tabulazione</option>
            <option value="|">barra |</option>
          </select>
        )}
        {lines && (
          <label class="check viewer-wrap" title="A capo automatico alla larghezza della finestra">
            <input
              type="checkbox"
              checked={wrap}
              onChange={() => {
                setWrap(!wrap);
                savePref('wrap', wrap ? 'off' : 'on');
              }}
            />
            A capo
          </label>
        )}
        <div class="grow" />
        <button class="btn small" disabled={!textual || !analysis} title="Cerca nel contenuto (Ctrl+F)" onClick={openSearch}>
          Cerca
        </button>
        <button class="btn small" disabled={!textual || (!viewText && !table)} title="Copia tutto quello che vedi in questa vista (anche Ctrl+A, Ctrl+C): poi incollalo in Notepad++, Excel o dove vuoi" onClick={() => copyView()}>
          Copia tutto
        </button>
        <button class="btn small" disabled={!analysis || (!viewText && !table && view !== 'image' && view !== 'pdf')} title="Apre questa vista in una scheda del browser (immagini e PDF nel loro formato, il resto come testo)" onClick={openTab}>
          Apri in una scheda
        </button>
        <button class="btn small" disabled={!bytes} title="Scarica il contenuto originale come file" onClick={downloadOriginal}>
          Scarica
        </button>
        {analysis && view !== 'image' && view !== 'pdf' && (view !== 'text' || analysis.original === 'gzip') && (
          <button class="btn small" title="Scarica quello che vedi in questa vista (formattato, tabella come CSV, schema…)" onClick={downloadView}>
            Scarica questa vista
          </button>
        )}
        <button class={'btn small' + (attrs !== 'closed' ? ' on' : '')} title="Mostra o nasconde gli attributi del flowfile" onClick={() => setAttrsMode(attrs === 'closed' ? 'open' : 'closed')}>
          Attributi{details ? ` (${details.attributes.length})` : ''}
        </button>
      </div>

      <div class="viewer-body">
        <div class="viewer-main">
          {searchOpen && (
            <div class="viewer-search">
              <input
                ref={searchInput}
                type="text"
                value={query}
                placeholder={view === 'table' ? 'Cerca nelle righe' : 'Cerca'}
                onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    step(e.shiftKey ? -1 : 1);
                  }
                }}
              />
              <button class={'sbtn' + (opts.caseSensitive ? ' on' : '')} title="Maiuscole e minuscole" onClick={() => setOpts({ ...opts, caseSensitive: !opts.caseSensitive })}>
                Aa
              </button>
              <button class={'sbtn' + (opts.wholeWord ? ' on' : '')} title="Parola intera" onClick={() => setOpts({ ...opts, wholeWord: !opts.wholeWord })}>
                ab
              </button>
              <button class={'sbtn' + (opts.regex ? ' on' : '')} title="Espressione regolare" onClick={() => setOpts({ ...opts, regex: !opts.regex })}>
                .*
              </button>
              <span class={'scount' + (query && !count ? ' none' : '')}>
                {searchError ?? (query ? (count ? `${cur + 1} / ${count >= MAX_MATCHES ? `${MAX_MATCHES}+` : count}` : 'nessun risultato') : '')}
              </span>
              <button class="sbtn" title="Precedente (Maiusc+Invio, Maiusc+F3)" disabled={!count} onClick={() => step(-1)}>
                ↑
              </button>
              <button class="sbtn" title="Successivo (Invio, F3)" disabled={!count} onClick={() => step(1)}>
                ↓
              </button>
              {view === 'table' && (
                <label class="check sonly">
                  <input type="checkbox" checked={onlyHits} onChange={() => setOnlyHits(!onlyHits)} />
                  solo righe trovate
                </label>
              )}
              <button class="sbtn" title="Chiudi (Esc)" onClick={() => setSearchOpen(false)}>
                ×
              </button>
            </div>
          )}
          <div class="viewer-content">
            {error ? (
              <div class="viewer-msg error">{error}</div>
            ) : confirmBig !== null ? (
              <div class="viewer-msg">
                <p>Il contenuto è di {sizeText(confirmBig)}: caricarlo nel browser può rallentare la pagina.</p>
                <button
                  class="btn primary"
                  onClick={() => {
                    setConfirmBig(null);
                    if (parsed) loadContent(parsed.contentPath);
                  }}
                >
                  Carica comunque
                </button>
                <p class="muted">Per scaricarlo senza aprirlo usa "Visualizzatore di NiFi" in alto a destra, poi il download di NiFi.</p>
              </div>
            ) : !analysis ? (
              <div class="viewer-msg muted">Carico il contenuto…</div>
            ) : format === 'empty' ? (
              <div class="viewer-msg muted">Il flowfile non ha contenuto (0 byte).</div>
            ) : decodeError && (view === 'table' || view === 'json' || view === 'schema') ? (
              <div class="viewer-msg error">{decodeError}</div>
            ) : view === 'image' ? (
              <ImageView data={analysis.data} type={analysis.imageType ?? 'image/png'} />
            ) : view === 'pdf' ? (
              <PdfView data={analysis.data} />
            ) : view === 'table' ? (
              table ? (
                <TableView table={table} records={tableRecords} hits={hits} current={cur} onlyHits={onlyHits} query={searchOpen ? query : ''} opts={opts} onCopy={copySome} />
              ) : (
                <div class="viewer-msg muted">Leggo i record…</div>
              )
            ) : lines && viewText !== null ? (
              <TextView text={viewText} lines={lines} matches={matches} current={cur} allSelected={allSelected} onCols={setCols} gotoLine={gotoLine} />
            ) : (
              <div class="viewer-msg muted">Leggo i record…</div>
            )}
          </div>
          <div class="viewer-status">
            {decoded && (view === 'table' || view === 'json' || view === 'schema') ? (
              <span class="st">{decoded.info}</span>
            ) : view === 'table' && table ? (
              <span class="st">{`${table.rows.length} righe · ${table.columns.length} colonne`}</span>
            ) : lines && viewText !== null ? (
              <span class="st">{`${lines.count} righe · ${viewText.length} caratteri`}</span>
            ) : null}
            {analysis?.note && <span class="st muted">{analysis.note}</span>}
            {format === 'xml' && view === 'formatted' && !xmlOk && <span class="st muted">XML non ben formato: mostrato com'è</span>}
            {allSelected && <span class="st ok">Tutto selezionato: Ctrl+C per copiare</span>}
            {detailsError && <span class="st muted">attributi non disponibili</span>}
            <div class="grow" />
            {toast && <span class={toast.error ? 'error' : 'ok'}>{toast.text}</span>}
          </div>
        </div>
        {attrs !== 'closed' && details && (
          <AttributesPanel details={details} wide={attrs === 'wide'} onWide={() => setAttrsMode(attrs === 'wide' ? 'open' : 'wide')} onClose={() => setAttrsMode('closed')} onCopy={copySome} />
        )}
      </div>
    </div>
  );
}

function useBlobUrl(data: Uint8Array, type: string): string {
  const url = useMemo(() => URL.createObjectURL(blobOf(data, type)), [data, type]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return url;
}

function ImageView({ data, type }: { data: Uint8Array; type: string }) {
  const url = useBlobUrl(data, type);
  const [fit, setFit] = useState(true);
  return (
    <div class={'viewer-image' + (fit ? ' fit' : '')} onClick={() => setFit(!fit)} title={fit ? 'Clic per le dimensioni reali' : 'Clic per adattare alla finestra'}>
      <img src={url} alt="" />
    </div>
  );
}

function PdfView({ data }: { data: Uint8Array }) {
  const url = useBlobUrl(data, 'application/pdf');
  return <iframe class="viewer-pdf" src={url} title="PDF" />;
}
