// Finestra Live Log: due modalità complementari:
// 1. "Avanzamento & Errori": leggera, per flussi enormi (contatori delta per processor, code, thread attivi + bulletin).
// 2. "Traccia FlowFile": stream Provenance + Bulletin per seguire il ciclo di vita di singoli flowfile.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  compactLogRows,
  computeProgress,
  EVENT_SHORT_IT,
  filterLogEntries,
  formatLogJson,
  formatLogText,
  matchesScope,
  type CompactLogRow,
  type LogEntry,
  type LogScope,
} from '../../model/live-log.ts';
import {
  attributeChanges,
  contentRef,
  EVENT_LABELS,
  viewerUrl,
  type ProvEvent,
} from '../../model/provenance.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { fetchEvent } from '../../nifi/provenance.ts';
import { EscClose } from '../EscClose.tsx';
import { ProcStats } from '../ProcStats.tsx';
import { durationText } from '../../model/highway.ts';
import { Icon, LIVE_LOG_SVG } from '../icons.tsx';
import {
  clearLiveLog,
  enableScriptBulletinInfo,
  pauseLiveLog,
  refreshLiveScope,
  resetStats,
  resumeLiveLog,
  setHighlight,
  toggleHighlight,
  setLiveLogMode,
  setLiveLogScope,
  startLiveLog,
  stopLiveLog,
  useLiveLog,
} from './log-store.ts';

interface Props {
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  onMinimize: () => void;
  onClose: () => void;
}

type QuickMode = 'all' | 'alerts' | 'bulletin' | 'provenance';

function shortTime(e: LogEntry): string {
  const m = e.timeText.match(/\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?/);
  if (m) return m[0];
  if (!isNaN(e.time)) return new Date(e.time).toISOString().slice(11, 23);
  return '';
}

function downloadBlob(name: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LiveLogDialog({ api, adapter, info, onMinimize, onClose }: Props) {
  const log = useLiveLog();
  const [text, setText] = useState('');
  const [mode, setMode] = useState<QuickMode>('all');
  const [uuidFilter, setUuidFilter] = useState<string | undefined>();
  const [includeLineage, setIncludeLineage] = useState(true);
  const [compFilter, setCompFilter] = useState<{ id: string; name: string } | undefined>();
  const [selected, setSelected] = useState<LogEntry | undefined>();
  const [fullEvent, setFullEvent] = useState<ProvEvent | undefined>();
  const [eventLoading, setEventLoading] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [compact, setCompact] = useState(true);
  const [hideAutoDrop, setHideAutoDrop] = useState(true);
  const [showIdleProcs, setShowIdleProcs] = useState(false);
  const [scriptsExpanded, setScriptsExpanded] = useState(false);
  const [scriptsDismissed, setScriptsDismissed] = useState(false);
  const [scriptBusy, setScriptBusy] = useState<string | null>(null);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!log.active) void startLiveLog(api, adapter);
    else void refreshLiveScope(api, adapter);
  }, []);

  const scoped = useMemo(
    () => log.entries.filter((e) => matchesScope(e, log.scope, log.groupIds, log.selectedIds)),
    [log.entries, log.scope, log.groupIds, log.selectedIds],
  );

  const bulletinsOnly = useMemo(
    () => scoped.filter((e) => e.kind === 'bulletin'),
    [scoped],
  );

  const errorCount = useMemo(
    () => bulletinsOnly.filter((e) => e.level === 'ERROR').length,
    [bulletinsOnly],
  );
  const warnCount = useMemo(
    () => bulletinsOnly.filter((e) => e.level === 'WARN').length,
    [bulletinsOnly],
  );

  const progressRows = useMemo(() => {
    const filteredProcs = log.procs.filter((p) => {
      if (log.scope === 'all') return true;
      if (log.scope === 'selection') return log.selectedIds.has(p.id) || log.groupIds.has(p.groupId);
      return log.groupIds.has(p.groupId);
    });
    const all = computeProgress(filteredProcs, log.baseline);
    const q = text.trim().toLowerCase();
    return all.filter((r) => {
      if (!showIdleProcs && !r.active && !log.highlight.has(r.proc.id)) return false;
      if (!q) return true;
      return r.proc.name.toLowerCase().includes(q) || r.proc.groupName.toLowerCase().includes(q);
    });
  }, [log.procs, log.baseline, log.scope, log.groupIds, log.selectedIds, log.highlight, showIdleProcs, text]);

  const progressBulletins = useMemo(() => {
    const levels = mode === 'alerts' ? (['ERROR', 'WARN'] as const) : undefined;
    const filtered = filterLogEntries(bulletinsOnly, {
      text,
      kind: 'bulletin',
      levels: levels ? [...levels] : undefined,
      componentId: compFilter?.id,
    });
    return compact ? compactLogRows(filtered) : filtered.map((entry) => ({ entry, count: 1, items: [entry] }));
  }, [bulletinsOnly, text, mode, compFilter, compact]);

  const visible = useMemo(() => {
    const kind =
      mode === 'bulletin' || mode === 'alerts' ? 'bulletin' : mode === 'provenance' ? 'provenance' : 'all';
    const levels = mode === 'alerts' ? (['ERROR', 'WARN'] as const) : undefined;
    return filterLogEntries(scoped, {
      text,
      kind,
      levels: levels ? [...levels] : undefined,
      flowFileUuid: uuidFilter,
      includeLineage,
      componentId: compFilter?.id,
      hideAutoDrop,
    });
  }, [scoped, text, mode, uuidFilter, includeLineage, compFilter, hideAutoDrop]);

  const rows: CompactLogRow[] = useMemo(
    () => (compact ? compactLogRows(visible) : visible.map((entry) => ({ entry, count: 1, items: [entry] }))),
    [visible, compact],
  );

  const activeRows = log.mode === 'progress' ? progressBulletins : rows;
  const lastRowKey = activeRows[activeRows.length - 1]?.entry.key ?? '';

  useEffect(() => {
    if (autoScroll && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [lastRowKey, activeRows.length, autoScroll]);

  useEffect(() => {
    if (!selected || selected.kind !== 'provenance') {
      setFullEvent(undefined);
      return;
    }
    let cancelled = false;
    setEventLoading(true);
    setFullEvent(undefined);
    fetchEvent(api, selected.event)
      .then((ev) => {
        if (!cancelled) setFullEvent(ev);
      })
      .catch(() => {
        if (!cancelled) setFullEvent(selected.event);
      })
      .finally(() => {
        if (!cancelled) setEventLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected?.key]);

  const jumpToComponent = (componentId: string, groupId?: string) => {
    const gid = groupId || log.componentGroup.get(componentId) || log.rootGroupId;
    void adapter.showComponent(gid, componentId);
  };

  const fixAllScripts = async () => {
    setScriptBusy('all');
    setScriptError(null);
    try {
      for (const p of log.quietScripts) await enableScriptBulletinInfo(api, p.id);
    } catch (e) {
      setScriptError((e as Error).message);
    } finally {
      setScriptBusy(null);
    }
  };

  return (
    <>
      <EscClose onClose={onMinimize} />
      <div class="dlg-head">
        <div class="dlg-title">
          <Icon svg={LIVE_LOG_SVG} />
          <span>Live Log</span>
        </div>
        <div class="steps">
          <button
            class={'step' + (log.mode === 'progress' ? ' on' : '')}
            onClick={() => setLiveLogMode('progress')}
            title="Leggero: contatori per processor, code e bulletin (ideale per flussi enormi)"
          >
            Avanzamento & Errori
          </button>
          <button
            class={'step' + (log.mode === 'trace' ? ' on' : '')}
            onClick={() => setLiveLogMode('trace')}
            title="Provenance live + Bulletin (ideale per seguire singoli flowfile)"
          >
            Traccia FlowFile
          </button>
        </div>
        <span class={'badge' + (log.paused ? ' exp' : '')}>
          {log.paused ? 'In pausa' : 'In ascolto'}
        </span>
        <div class="ll-head-tools">
          <select
            class="ll-scope"
            value={log.scope}
            title="Ambito monitorato"
            onChange={(e) => setLiveLogScope((e.target as HTMLSelectElement).value as LogScope)}
          >
            <option value="group">Gruppo aperto (ricorsivo)</option>
            <option value="selection">Solo selezione sul canvas</option>
            <option value="all">Tutto NiFi</option>
          </select>
          <button
            class="btn small"
            onClick={() => (log.paused ? resumeLiveLog() : pauseLiveLog())}
          >
            {log.paused ? 'Riprendi' : 'Pausa'}
          </button>
          <button class="btn small" title="Azzera i log e i contatori Δ" onClick={() => clearLiveLog()}>
            Pulisci
          </button>
          <button
            class="btn small"
            title="Esporta le righe filtrate in un file .log"
            disabled={!activeRows.length}
            onClick={() =>
              downloadBlob(
                `stranifi-log-${Date.now()}.log`,
                formatLogText(activeRows.map((r) => r.entry), compact),
                'text/plain;charset=utf-8',
              )
            }
          >
            Esporta .log
          </button>
          <button
            class="btn small"
            title="Esporta le righe filtrate in JSON"
            disabled={!activeRows.length}
            onClick={() =>
              downloadBlob(
                `stranifi-log-${Date.now()}.json`,
                formatLogJson(activeRows.map((r) => r.entry)),
                'application/json;charset=utf-8',
              )
            }
          >
            JSON
          </button>
        </div>
        <div class="spacer" />
        <button class="close gear" title="Riduci a barra e continua in background" onClick={onMinimize}>
          _
        </button>
        <button
          class="close"
          title="Ferma e chiudi"
          onClick={() => {
            stopLiveLog();
            onClose();
          }}
        >
          ×
        </button>
      </div>

      <div class="dlg-body ll-body">
        {(log.error || scriptError) && <div class="err-banner">{scriptError ?? log.error}</div>}
        {log.quietScripts.length > 0 && !scriptsDismissed && (
          <div class="warn-banner ll-script-warn">
            <div class="ll-script-bar">
              <span>
                {log.quietScripts.length} script Groovy con Bulletin Level ≠ INFO (log.info non compaiono)
              </span>
              <div class="ll-script-actions">
                <button
                  class="btn small"
                  disabled={scriptBusy === 'all'}
                  onClick={() => void fixAllScripts()}
                >
                  {scriptBusy === 'all' ? 'Impostazione…' : 'Imposta tutti a INFO'}
                </button>
                <button class="btn small" onClick={() => setScriptsExpanded((v) => !v)}>
                  {scriptsExpanded ? 'Nascondi elenco' : 'Scegli quali'}
                </button>
                <button class="ll-chip-x" title="Nascondi avviso" onClick={() => setScriptsDismissed(true)}>
                  ×
                </button>
              </div>
            </div>
            {scriptsExpanded && (
              <div class="ll-script-list">
                {log.quietScripts.map((p) => (
                  <button
                    key={p.id}
                    class="btn small"
                    disabled={!!scriptBusy}
                    onClick={async () => {
                      setScriptBusy(p.id);
                      setScriptError(null);
                      try {
                        await enableScriptBulletinInfo(api, p.id);
                      } catch (e) {
                        setScriptError((e as Error).message);
                      } finally {
                        setScriptBusy(null);
                      }
                    }}
                  >
                    {scriptBusy === p.id ? '…' : `${p.name} (${p.bulletinLevel}) → INFO`}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div class="ll-filters">
          <input
            type="text"
            class="ll-search"
            placeholder={
              log.mode === 'progress'
                ? 'Filtra processor, gruppo o messaggio…'
                : 'Filtra per processor, UUID, relationship, messaggio…'
            }
            value={text}
            onInput={(e) => setText((e.target as HTMLInputElement).value)}
          />
          {(errorCount > 0 || warnCount > 0) && (
            <button
              class="ll-err-pill"
              title="Mostra solo errori e warning"
              onClick={() => setMode(mode === 'alerts' ? 'all' : 'alerts')}
            >
              {errorCount > 0 && <span class="err" data-no-tr>{errorCount} ERR</span>}
              {warnCount > 0 && <span class="wrn" data-no-tr>{warnCount} WARN</span>}
            </button>
          )}
          {log.mode === 'progress' ? (
            <>
              <label class="ll-toggle" title="Mostra anche i processor senza coda né movimenti dall'avvio">
                <input
                  type="checkbox"
                  checked={showIdleProcs}
                  onChange={(e) => setShowIdleProcs((e.target as HTMLInputElement).checked)}
                />
                <span>Mostra inattivi</span>
              </label>
              <label class="ll-toggle" title="Raggruppa errori e log consecutivi identici">
                <input
                  type="checkbox"
                  checked={compact}
                  onChange={(e) => setCompact((e.target as HTMLInputElement).checked)}
                />
                <span>Compatta ×N</span>
              </label>
            </>
          ) : (
            <>
              <div class="ll-pills">
                {([
                  ['all', 'Tutti'],
                  ['alerts', 'Errori / Warn'],
                  ['bulletin', 'Bulletin'],
                  ['provenance', 'Provenance'],
                ] as [QuickMode, string][]).map(([id, label]) => (
                  <button
                    key={id}
                    class={'btn small' + (mode === id ? ' primary' : '')}
                    onClick={() => setMode(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label class="ll-toggle" title="Raggruppa righe consecutive identiche">
                <input
                  type="checkbox"
                  checked={compact}
                  onChange={(e) => setCompact((e.target as HTMLInputElement).checked)}
                />
                <span>Compatta ×N</span>
              </label>
              <label class="ll-toggle" title="Nasconde gli eventi DROP dovuti ad Auto-Termination">
                <input
                  type="checkbox"
                  checked={hideAutoDrop}
                  onChange={(e) => setHideAutoDrop((e.target as HTMLInputElement).checked)}
                />
                <span>Nascondi DROP auto</span>
              </label>
            </>
          )}
          {uuidFilter && (
            <span class="ll-chip">
              <span class="mono">FF: {uuidFilter.slice(0, 8)}…</span>
              <label class="ll-lineage">
                <input
                  type="checkbox"
                  checked={includeLineage}
                  onChange={(e) => setIncludeLineage((e.target as HTMLInputElement).checked)}
                />
                <span>+ padri/figli</span>
              </label>
              <button class="ll-chip-x" onClick={() => setUuidFilter(undefined)}>
                ×
              </button>
            </span>
          )}
          {compFilter && (
            <span class="ll-chip">
              <span>{compFilter.name}</span>
              <button class="ll-chip-x" onClick={() => setCompFilter(undefined)}>
                ×
              </button>
            </span>
          )}
          <span class="muted ll-count" data-no-tr>
            {activeRows.length}
          </span>
        </div>

        <div class="ll-main">
          {log.mode === 'progress' ? (
            <div class="ll-progress-layout">
              <div class="ll-proc-box">
                <div class="ll-box-head">
                  <strong>Avanzamento processor</strong>
                  <span class="muted" data-no-tr>
                    ({progressRows.length})
                  </span>
                  <span class="grow" />
                  <button
                    class="btn small"
                    title="Evidenzia i processor selezionati sul canvas di NiFi e mostra le loro statistiche"
                    onClick={async () => {
                      const sel = (await adapter.selection()).filter((s) => s.kind === 'processor');
                      const names = new Map(log.procs.map((p) => [p.id, p.name]));
                      setHighlight(sel.map((s) => ({ id: s.id, name: names.get(s.id) ?? s.id })));
                    }}
                  >
                    ★ Evidenzia la selezione
                  </button>
                </div>
                <div class="ll-proc-scroll">
                  {!progressRows.length ? (
                    <div class="ll-empty">
                      Nessun processor attivo o con code in attesa. Avvia il flusso o attiva «Mostra inattivi».
                    </div>
                  ) : (
                    <table class="ll-proc-table">
                      <thead>
                        <tr>
                          <th title="Evidenzia: mostra le statistiche del processor">★</th>
                          <th>Processor</th>
                          <th>Stato</th>
                          <th class="num">In coda</th>
                          <th class="num">Δ Entrati</th>
                          <th class="num">Δ Usciti</th>
                          <th class="num">5m In / Out</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {progressRows.map(({ proc: p, deltaIn, deltaOut }) => (
                          <tr key={p.id} class={(p.activeThreads > 0 ? 'busy' : p.queuedIn > 0 ? 'queued' : '') + (log.highlight.has(p.id) ? ' hl' : '')}>
                            <td>
                              <input
                                type="checkbox"
                                title="Evidenzia: mostra le statistiche del processor"
                                checked={log.highlight.has(p.id)}
                                onChange={() => toggleHighlight(p.id, p.name)}
                              />
                            </td>
                            <td>
                              <div class="ll-proc-name" data-no-tr>{p.name}</div>
                              {p.groupName && <div class="muted ll-proc-grp" data-no-tr>{p.groupName}</div>}
                            </td>
                            <td data-no-tr>
                              <span class={'ll-run ' + p.runStatus.toLowerCase()}>{p.runStatus}</span>
                              {p.activeThreads > 0 && (
                                <span class="ll-thr">{p.activeThreads} thr</span>
                              )}
                            </td>
                            <td class="num mono" data-no-tr>
                              {p.queuedIn > 0 ? <strong>{p.queuedIn.toLocaleString()}</strong> : '0'}
                            </td>
                            <td class="num mono ok" data-no-tr>
                              {deltaIn > 0 ? `+${deltaIn.toLocaleString()}` : '0'}
                            </td>
                            <td class="num mono ok" data-no-tr>
                              {deltaOut > 0 ? `+${deltaOut.toLocaleString()}` : '0'}
                            </td>
                            <td class="num mono muted" data-no-tr>
                              {p.flowFilesIn.toLocaleString()} / {p.flowFilesOut.toLocaleString()}
                            </td>
                            <td class="ll-proc-act">
                              <button
                                class="btn small"
                                title="Centra sul canvas"
                                onClick={() => jumpToComponent(p.id, p.groupId)}
                              >
                                Canvas
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                {log.highlight.size > 0 && (
                  <div class="ll-stats">
                    <div class="ll-box-head">
                      <strong>{`Statistiche dei processor evidenziati (${log.highlight.size})`}</strong>
                      <span class="grow" />
                      <button class="btn small" onClick={resetStats} title="Le statistiche ripartono da adesso">
                        Azzera
                      </button>
                      <button class="btn small" onClick={() => setHighlight([])}>
                        Togli tutti
                      </button>
                    </div>
                    <ProcStats
                      stats={log.procStats}
                      title=""
                      windowNote={
                        log.statsSince
                          ? `Dagli ultimi ${durationText(Date.now() - log.statsSince)} (da quando il Live Log è partito o dall'ultimo "Azzera"). Contano anche i flowfile di altro traffico.`
                          : 'In attesa del primo controllo…'
                      }
                    />
                  </div>
                )}
              </div>

              <div class="ll-bul-box">
                <div class="ll-box-head">
                  <strong>Log & Errori (Bulletin Board)</strong>
                  <span class="muted" data-no-tr>
                    ({progressBulletins.length})
                  </span>
                </div>
                <div
                  class="ll-stream"
                  ref={listRef}
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
                    if (atBottom !== autoScroll) setAutoScroll(atBottom);
                  }}
                >
                  {!progressBulletins.length ? (
                    <div class="ll-empty">
                      Nessun errore, warning o log dal Bulletin Board.
                    </div>
                  ) : (
                    progressBulletins.map(({ entry: e, count }) => (
                      <div
                        key={e.key}
                        class={
                          'll-row ' +
                          (e.kind === 'bulletin' ? `bul-${e.level.toLowerCase()}` : 'prov') +
                          (selected?.key === e.key ? ' sel' : '')
                        }
                        onClick={() => setSelected(e)}
                      >
                        <span class="ll-time mono" data-no-tr>{shortTime(e)}</span>
                        <span
                          class={'ll-tag ' + (e.kind === 'bulletin' ? `lvl-${e.level.toLowerCase()}` : '')}
                          data-no-tr
                        >
                          {e.kind === 'bulletin' ? e.level : e.eventType}
                        </span>
                        <span class="ll-comp" data-no-tr>{e.componentName || e.componentId || 'NiFi'}</span>
                        {count > 1 && <span class="ll-mult mono" data-no-tr>×{count}</span>}
                        <span class="ll-msg" data-no-tr>
                          {e.kind === 'bulletin' ? e.message : ''}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div
              class="ll-stream"
              ref={listRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
                if (atBottom !== autoScroll) setAutoScroll(atBottom);
              }}
            >
              {!rows.length ? (
                <div class="ll-empty">
                  {log.polling
                    ? 'In attesa di eventi da NiFi…'
                    : 'Nessuna riga ancora. Avvia un flusso o un processor su NiFi per vedere gli eventi in tempo reale.'}
                </div>
              ) : (
                rows.map(({ entry: e, count }) => (
                  <div
                    key={e.key}
                    class={
                      'll-row ' +
                      (e.kind === 'bulletin' ? `bul-${e.level.toLowerCase()}` : 'prov') +
                      (selected?.key === e.key ? ' sel' : '')
                    }
                    onClick={() => setSelected(e)}
                  >
                    <span class="ll-time mono" data-no-tr>
                      {shortTime(e)}
                    </span>
                    <span
                      class={
                        'll-tag ' +
                        (e.kind === 'bulletin' ? `lvl-${e.level.toLowerCase()}` : `evt-${e.eventType.toLowerCase()}`)
                      }
                      data-no-tr
                    >
                      {e.kind === 'bulletin' ? e.level : EVENT_SHORT_IT[e.eventType] ?? e.eventType}
                    </span>
                    <span class="ll-comp" title="Clicca per aprire i dettagli" data-no-tr>
                      {e.componentName || e.componentId || 'NiFi'}
                    </span>
                    {count > 1 && (
                      <span
                        class="ll-mult mono"
                        title="Eventi consecutivi identici raggruppati (togli «Compatta ×N» per espandere)"
                        data-no-tr
                      >
                        ×{count}
                      </span>
                    )}
                    {e.kind === 'provenance' ? (
                      <span class="ll-msg">
                        <button
                          class="ll-uuid mono"
                          title="Filtra questo flowfile nello stream"
                          data-no-tr
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setUuidFilter(e.flowFileUuid);
                          }}
                        >
                          {e.flowFileUuid.slice(0, 8)}
                        </button>
                        {e.relationship && (
                          <span class="ll-rel" data-no-tr>
                            → {e.relationship}
                          </span>
                        )}
                        {e.details && <span class="muted"> · {e.details}</span>}
                      </span>
                    ) : (
                      <span class="ll-msg" data-no-tr>
                        {e.message}
                      </span>
                    )}
                  </div>
                ))
              )}
              {!autoScroll && rows.length > 0 && (
                <button
                  class="btn small primary ll-jump-bottom"
                  onClick={() => {
                    setAutoScroll(true);
                    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
                  }}
                >
                  ↓ Vai in fondo
                </button>
              )}
            </div>
          )}

          {selected && (
            <div class="ll-detail">
              <div class="ll-detail-head">
                <strong>{selected.componentName || selected.componentId}</strong>
                <div class="spacer" />
                <button class="btn small" onClick={() => setSelected(undefined)}>
                  Chiudi
                </button>
              </div>
              <div class="ll-detail-actions">
                {selected.componentId && (
                  <button
                    class="btn small"
                    onClick={() => jumpToComponent(selected.componentId, selected.groupId)}
                  >
                    Vai al canvas
                  </button>
                )}
                {selected.componentId && (
                  <button
                    class="btn small"
                    onClick={() =>
                      setCompFilter({ id: selected.componentId, name: selected.componentName || selected.componentId })
                    }
                  >
                    Filtra processor
                  </button>
                )}
                {selected.kind === 'provenance' && (
                  <button class="btn small" onClick={() => setUuidFilter(selected.flowFileUuid)}>
                    Filtra flowfile
                  </button>
                )}
              </div>

              <div class="ll-detail-meta mono" data-no-tr>
                <div>Ora: {selected.timeText}</div>
                {selected.kind === 'provenance' ? (
                  <>
                    <div>
                      Evento: {selected.eventType} ({EVENT_LABELS[selected.eventType] ?? selected.eventType})
                    </div>
                    <div>UUID: {selected.flowFileUuid}</div>
                    {selected.relationship && <div>Relationship: {selected.relationship}</div>}
                    {selected.details && <div>Dettagli: {selected.details}</div>}
                    {selected.transitUri && <div>Transit URI: {selected.transitUri}</div>}
                  </>
                ) : (
                  <>
                    <div>Livello: {selected.level}</div>
                    {selected.category && <div>Categoria: {selected.category}</div>}
                    {selected.nodeAddress && <div>Nodo: {selected.nodeAddress}</div>}
                  </>
                )}
              </div>

              {selected.kind === 'bulletin' ? (
                <div class="ll-detail-section">
                  <div class="ll-detail-sub">
                    <span>Messaggio</span>
                    <button
                      class="btn small"
                      onClick={() => void navigator.clipboard.writeText(selected.message)}
                    >
                      Copia
                    </button>
                  </div>
                  <pre class="ll-pre" data-no-tr>
                    {selected.message}
                  </pre>
                </div>
              ) : (
                <div class="ll-detail-section">
                  <div class="ll-detail-content-btns">
                    {selected.inputAvailable && (
                      <button
                        class="btn small"
                        onClick={() =>
                          window.open(
                            viewerUrl(location.origin, info.major, contentRef(location.origin, selected.event, 'input')),
                            '_blank',
                            'noopener',
                          )
                        }
                      >
                        Vedi contenuto input
                      </button>
                    )}
                    {selected.outputAvailable && (
                      <button
                        class="btn small"
                        onClick={() =>
                          window.open(
                            viewerUrl(location.origin, info.major, contentRef(location.origin, selected.event, 'output')),
                            '_blank',
                            'noopener',
                          )
                        }
                      >
                        Vedi contenuto output
                      </button>
                    )}
                  </div>
                  {selected.parents.length > 0 && (
                    <div class="ll-rel-uuids">
                      <span>Padri:</span>
                      {selected.parents.map((p) => (
                        <button key={p} class="ll-uuid mono" data-no-tr onClick={() => setUuidFilter(p)}>
                          {p.slice(0, 8)}
                        </button>
                      ))}
                    </div>
                  )}
                  {selected.children.length > 0 && (
                    <div class="ll-rel-uuids">
                      <span>Figli:</span>
                      {selected.children.map((c) => (
                        <button key={c} class="ll-uuid mono" data-no-tr onClick={() => setUuidFilter(c)}>
                          {c.slice(0, 8)}
                        </button>
                      ))}
                    </div>
                  )}
                  <div class="ll-detail-sub">
                    <span>Attributi cambiati</span>
                  </div>
                  {eventLoading ? (
                    <div class="muted">Caricamento attributi…</div>
                  ) : (
                    (() => {
                      const changes = attributeChanges(fullEvent ?? selected.event);
                      if (!changes.length) return <div class="muted">Nessun attributo modificato in questo evento.</div>;
                      return (
                        <table class="ll-attr-table" data-no-tr>
                          <thead>
                            <tr>
                              <th>Attributo</th>
                              <th>Prima</th>
                              <th>Dopo</th>
                            </tr>
                          </thead>
                          <tbody>
                            {changes.map((c) => (
                              <tr key={c.name}>
                                <td class="mono">{c.name}</td>
                                <td class="mono muted">{c.before ?? '—'}</td>
                                <td class="mono">{c.after ?? '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      );
                    })()
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
