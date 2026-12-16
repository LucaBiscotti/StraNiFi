// Stato del Live Log in memoria: vive fuori dalla finestra, così riducendola il polling continua
// e nella pagina rimane una barra compatta. Nessun dato viene salvato in chrome.storage.

import { useEffect, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import {
  mergeLogEntries,
  provenanceToLogEntries,
  type LiveLogMode,
  type LogEntry,
  type LogScope,
  type ProcBaseline,
  type ProcStatusSnap,
} from '../../model/live-log.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import {
  collectSubtreeScope,
  fetchBulletinsSince,
  fetchRecentProvenance,
  findQuietScriptProcessors,
  setProcessorBulletinInfo,
  type QuietScriptProc,
} from '../../nifi/live-log.ts';
import { StatsAcc, type ProcStat } from '../../model/highway-stats.ts';

export interface LiveLogState {
  active: boolean;
  paused: boolean;
  polling: boolean;
  mode: LiveLogMode;
  scope: LogScope;
  entries: LogEntry[];
  procs: ProcStatusSnap[];
  baseline: Map<string, ProcBaseline>;
  rootGroupId: string;
  groupIds: Set<string>;
  selectedIds: Set<string>;
  componentGroup: Map<string, string>;
  quietScripts: QuietScriptProc[];
  lastBulletinId?: number;
  lastProvMs: number;
  error?: string;
  /** Processor evidenziati: id -> nome. Le loro statistiche contano da `statsSince`. */
  highlight: Map<string, string>;
  procStats: ProcStat[];
  statsSince?: number;
}

const initialState = (): LiveLogState => ({
  active: false,
  paused: false,
  polling: false,
  mode: 'progress',
  scope: 'group',
  entries: [],
  procs: [],
  baseline: new Map(),
  rootGroupId: 'root',
  groupIds: new Set(['root']),
  selectedIds: new Set(),
  componentGroup: new Map(),
  quietScripts: [],
  lastProvMs: Date.now() - 5000,
  highlight: new Map(),
  procStats: [],
});

/** Statistiche di tutti i processor dell'ambito, da quando il Live Log è partito (o dall'ultimo "Azzera"). */
let acc: StatsAcc | undefined;

function statsNow(highlight = state.highlight): ProcStat[] {
  if (!acc || !highlight.size) return [];
  const nodes = [...highlight].map(([id, name]) => ({ id, name, kind: 'processor' }) as any);
  const bulletins = state.entries
    .filter((e) => e.kind === 'bulletin' && highlight.has(e.componentId) && (!state.statsSince || e.time >= state.statsSince))
    .map((e: any) => ({ level: e.level, source: e.componentName, message: e.message }));
  return acc.result(nodes, bulletins);
}

/** Evidenzia o toglie un processor. */
export function toggleHighlight(id: string, name: string) {
  const h = new Map(state.highlight);
  h.has(id) ? h.delete(id) : h.set(id, name);
  setState({ highlight: h, procStats: statsNow(h) });
}

/** Evidenzia questi processor (es. la selezione del canvas), al posto di quelli di prima. */
export function setHighlight(list: { id: string; name: string }[]) {
  const h = new Map(list.map((x) => [x.id, x.name]));
  setState({ highlight: h, procStats: statsNow(h) });
}

/** Le statistiche ripartono da adesso. */
export function resetStats() {
  acc = undefined;
  setState({ statsSince: undefined, procStats: [] });
  if (currentApi && !state.paused) void pollOnce();
}

let state: LiveLogState = initialState();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let currentApi: NiFiApi | null = null;
let currentAdapter: UiAdapter | null = null;

const notify = () => {
  for (const s of subs) s();
};

function setState(patch: Partial<LiveLogState>) {
  state = { ...state, ...patch };
  notify();
}

export const liveLogState = () => state;

export function useLiveLog(): LiveLogState {
  const [, tick] = useState(0);
  useEffect(() => {
    const s = () => tick((n) => n + 1);
    subs.add(s);
    return () => {
      subs.delete(s);
    };
  }, []);
  return state;
}

function buildBaseline(procs: readonly ProcStatusSnap[]): Map<string, ProcBaseline> {
  const map = new Map<string, ProcBaseline>();
  for (const p of procs) map.set(p.id, { in: p.flowFilesIn, out: p.flowFilesOut });
  return map;
}

/** Aggiorna gruppo aperto, sottoalbero, selezione sul canvas ed eventuali script Groovy silenziosi. */
export async function refreshLiveScope(api: NiFiApi, adapter: UiAdapter): Promise<void> {
  try {
    const [rootGroupId, sel] = await Promise.all([adapter.currentGroupId(), adapter.selection()]);
    const selectedIds = new Set(sel.map((s) => s.id));
    const sub = await collectSubtreeScope(api, rootGroupId);
    const procs = [...sub.procs];
    for (const s of sel) {
      if (s.kind === 'process-group' && !sub.groupIds.has(s.id)) {
        const extra = await collectSubtreeScope(api, s.id).catch(() => undefined);
        if (extra) {
          for (const g of extra.groupIds) sub.groupIds.add(g);
          for (const [k, v] of extra.componentGroup) sub.componentGroup.set(k, v);
          procs.push(...extra.procs);
        }
      }
    }
    const quietScripts = await findQuietScriptProcessors(api, sub.groupIds);
    const baseline = state.baseline.size ? state.baseline : buildBaseline(procs);
    setState({
      rootGroupId,
      groupIds: sub.groupIds,
      selectedIds,
      componentGroup: sub.componentGroup,
      procs,
      baseline,
      quietScripts,
    });
  } catch (e) {
    setState({ error: (e as Error).message });
  }
}

async function pollOnce() {
  if (!state.active || state.paused || inFlight || !currentApi) return;
  inFlight = true;
  setState({ polling: true });
  try {
    const api = currentApi;
    const scopeTarget = state.scope === 'all' ? 'root' : state.rootGroupId;
    const traceMode = state.mode === 'trace';

    const [bulletins, status, prov] = await Promise.all([
      fetchBulletinsSince(api, { afterId: state.lastBulletinId, limit: 200 }),
      collectSubtreeScope(api, scopeTarget).catch(() => undefined),
      traceMode
        ? fetchRecentProvenance(api, { startMs: state.lastProvMs, maxResults: 200 })
        : Promise.resolve({ events: [], errors: [] as string[] }),
    ]);

    const provEntries = provenanceToLogEntries(prov.events);
    const maxBulId = bulletins.reduce((m, b) => (b.bulletinId > m ? b.bulletinId : m), state.lastBulletinId ?? -1);
    const maxProvTime = prov.events.reduce((m, e) => (!isNaN(e.time) && e.time > m ? e.time : m), state.lastProvMs);
    const nextProvMs = prov.events.length ? Math.max(state.lastProvMs, maxProvTime - 2000) : state.lastProvMs;

    const merged = mergeLogEntries(state.entries, [...bulletins, ...provEntries], 2000);
    if (status) {
      const now = Date.now();
      if (!acc) {
        // Base: lo stato attuale (i contatori di NiFi hanno già il traffico degli ultimi 5 minuti).
        acc = new StatsAcc(now, (id) => id);
        acc.base(status.stats);
        state = { ...state, statsSince: now };
      } else acc.step(status.stats, now);
    }
    const procs = status?.procs ?? state.procs;
    const baseline = state.baseline.size ? state.baseline : buildBaseline(procs);

    setState({
      entries: merged,
      procs,
      baseline,
      groupIds: status ? status.groupIds : state.groupIds,
      componentGroup: status ? status.componentGroup : state.componentGroup,
      lastBulletinId: maxBulId >= 0 ? maxBulId : state.lastBulletinId,
      lastProvMs: nextProvMs,
      error: prov.errors[0],
      polling: false,
    });
    if (state.highlight.size) setState({ procStats: statsNow() });
  } catch (e) {
    setState({ error: (e as Error).message, polling: false });
  } finally {
    inFlight = false;
  }
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => void pollOnce(), 1800);
}

function clearTimer() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

export async function startLiveLog(api: NiFiApi, adapter: UiAdapter): Promise<void> {
  currentApi = api;
  currentAdapter = adapter;
  if (!state.active) {
    acc = undefined;
    state = {
      ...initialState(),
      active: true,
      paused: false,
      lastProvMs: Date.now() - 5000,
    };
    notify();
  } else if (state.paused) {
    setState({ paused: false });
  }
  await refreshLiveScope(api, adapter);
  ensureTimer();
  void pollOnce();
}

export function pauseLiveLog() {
  setState({ paused: true });
}

export function resumeLiveLog() {
  setState({ paused: false });
  if (currentApi && currentAdapter) {
    ensureTimer();
    void pollOnce();
  }
}

export function clearLiveLog() {
  setState({
    entries: [],
    baseline: buildBaseline(state.procs),
    error: undefined,
  });
}

export function stopLiveLog() {
  clearTimer();
  acc = undefined;
  state = initialState();
  notify();
}

export function setLiveLogScope(scope: LogScope) {
  acc = undefined;
  setState({ scope, statsSince: undefined });
  if (currentApi && currentAdapter) void refreshLiveScope(currentApi, currentAdapter);
}

export function setLiveLogMode(mode: LiveLogMode) {
  setState({ mode, lastProvMs: mode === 'trace' ? Date.now() - 5000 : state.lastProvMs });
  if (currentApi && !state.paused) void pollOnce();
}

export async function enableScriptBulletinInfo(api: NiFiApi, procId: string): Promise<void> {
  await setProcessorBulletinInfo(api, procId);
  setState({ quietScripts: state.quietScripts.filter((p) => p.id !== procId) });
}
