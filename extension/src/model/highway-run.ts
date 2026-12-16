// Highway: esecuzione di un test su NiFi.
// Il flusso vero non viene toccato: i componenti da provare vengono copiati in un process group temporaneo
// (figlio del gruppo originale, così vedono gli stessi controller service), con un GenerateFlowFile per ogni
// campione all'ingresso e un funnel su ogni uscita per catturare i flowfile. Alla fine il gruppo sparisce.

import type { NiFiApi } from '../nifi/api.ts';
import type { Catalog } from '../nifi/catalog.ts';
import { dropQueue, flowFileAttributes, flowFileContent, listQueue, listQueueTimed } from '../nifi/queues.ts';
import type { Position } from '../nifi/types.ts';
import {
  decoderProps,
  durationText,
  exitsOf,
  generatorProps,
  testable,
  internalEdges,
  paramsOf,
  pathOf,
  timingOf,
  liveCounts,
  liveView,
  parseStatus,
  type LiveStatus,
  type LiveView,
  type ExitDef,
  type ExitResult,
  type HwEdge,
  type HwGraph,
  type HwNode,
  type HwTest,
  type RunResult,
  type Sample,
  type TestParam,
} from './highway.ts';
import { StatsAcc, statsSnapshotOf, type StatsSnapshot } from './highway-stats.ts';

export const TEMP_PREFIX = 'StraNiFi Highway · ';
/** Flowfile letti per ogni uscita (attributi e contenuto). */
export const SHOWN_PER_EXIT = 20;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RunPlan {
  groupId: string;
  label: string;
  /** Componenti da copiare (le porte del gruppo aperto non si copiano). */
  nodes: HwNode[];
  edges: HwEdge[];
  exits: ExitDef[];
  start: HwNode;
  /** Dove entrano i campioni: componenti del tratto (per un sottogruppo, con la porta d'ingresso). */
  entries: { nodeId: string; port?: string }[];
  /** Vuoto: l'inizio genera da solo i flowfile. */
  samples: Sample[];
  sourceRuns: number;
  minOut?: number;
  maxOut?: number;
  timeoutMs: number;
  keep: boolean;
  origin: Position;
  /** Property cambiate solo per il test, sul processor di partenza. */
  props?: Record<string, string | null>;
  /** TEMPO: nodi del traguardo. Il cronometro si ferma quando l'ultimo flowfile ne è uscito. */
  finish?: string[];
  /** TEMPO: niente scheduling a 0 s, i processor copiati girano come nel flusso vero. */
  keepSchedule?: boolean;
  /** TEMPO sui processor originali: niente copia, gli esempi entrano nel flusso vero (vedi highway-original.ts). */
  original?: boolean;
  /** Parametri #{…} usati dal tratto, con i valori scelti per il test (servono se il context vero non si legge). */
  params: TestParam[];
}

/**
 * Tratto da provare: un processor solo (SINGLE), un percorso (FLOW) o un percorso da cronometrare (TEMPO, `timing`):
 * dalla partenza ▶ al traguardo ■, dove devono arrivare tutti i flowfile.
 */
export function planRun(g: HwGraph, test: HwTest, single?: string, timing = false): RunPlan | { error: string } {
  const sel = single ? { start: single, ends: [single], excluded: [] } : test.sel;
  if (!sel?.start) return { error: timing ? 'Scegli la partenza (▶).' : 'Scegli da dove parte il test.' };
  if (timing && !sel.ends.length) return { error: 'Scegli il traguardo (■): il punto dove devono arrivare tutti i flowfile.' };
  const included = pathOf(g, sel);
  const start = g.nodes.find((n) => n.id === sel.start);
  if (!start || !included.size) return { error: 'Il punto di partenza non è più nel gruppo.' };
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const nodes = [...included].map((id) => byId.get(id)!).filter(testable); // in ordine di percorso
  const edges = internalEdges(g, included).filter((e) => byId.get(e.from) && testable(byId.get(e.from)!));
  const exits = exitsOf(g, included);
  const useSamples = !start.source;
  const samples = useSamples ? test.samples.filter((s) => s.copies > 0) : [];
  if (useSamples && !samples.length) return { error: 'Aggiungi almeno un flowfile di esempio in ingresso.' };
  if (samples.some((s) => s.dropped && !s.content)) return { error: 'Un esempio caricato da file non è stato salvato (troppo grande): ricaricalo.' };
  if (start.kind === 'funnel' && !useSamples) return { error: 'Un funnel non genera flowfile: servono degli esempi.' };
  let entries: RunPlan['entries'];
  if (start.kind === 'group') {
    const port = test.startPort && start.inPorts?.includes(test.startPort) ? test.startPort : start.inPorts?.[0];
    if (!port) return { error: `Il process group "${start.name}" non ha porte d'ingresso: aprilo e scegli un componente al suo interno.` };
    entries = [{ nodeId: start.id, port }];
  } else if (start.kind === 'input-port') {
    entries = g.edges.filter((e) => e.from === start.id && e.to && included.has(e.to)).map((e) => ({ nodeId: e.to, port: e.toPort }));
    if (!entries.length) return { error: `La porta "${start.name}" non porta a niente nel tratto.` };
  } else entries = [{ nodeId: start.id }];
  if (!nodes.length) return { error: 'Nel tratto non c\'è niente da provare.' };
  const finish = timing ? sel.ends.filter((id) => included.has(id)) : undefined;
  const original = timing && !!test.original;
  if (original) {
    if (!finish!.length) return { error: 'Il traguardo non si raggiunge dalla partenza: controlla il percorso (componenti esclusi, fini prima del traguardo).' };
    if (start.kind !== 'processor') return { error: 'Sui processor originali la partenza deve essere un processor.' };
    const bad = finish!.map((id) => byId.get(id)!).filter((n) => n.kind !== 'processor');
    if (bad.length) return { error: `Sui processor originali il traguardo deve essere un processor: "${bad[0].name}" non lo è.` };
    const off = nodes.filter((n) => n.kind === 'processor' && n.state === 'DISABLED');
    if (off.length) return { error: `Nel percorso ci sono processor disabilitati: ${off.map((n) => n.name).join(', ')}. Abilitali o escludili.` };
    if (start.source && !samples.length && start.state === 'RUNNING')
      return { error: `"${start.name}" è già in esecuzione e produce dati veri: fermalo, il cronometro lo eseguirà una volta (Run Once).` };
  }
  if (finish && !original && !exits.some((x) => finish.includes(x.nodeId)))
    return { error: 'Il traguardo non si raggiunge dalla partenza: controlla il percorso (componenti esclusi, fini prima del traguardo).' };
  // Il gruppo temporaneo va sotto tutto ciò che c'è nel gruppo, per non coprire niente sul canvas.
  const top = g.nodes.filter((n) => n.groupId === g.groupId);
  const maxY = Math.max(0, ...top.map((n) => n.position.y));
  const minX = Math.min(...top.map((n) => n.position.x), 0);
  const props = single && test.props && Object.keys(test.props).length ? test.props : undefined;
  return {
    groupId: g.groupId,
    label: single ? start.name : `${start.name} → ${nodes.length} componenti`,
    nodes,
    edges,
    exits,
    start,
    entries,
    samples,
    sourceRuns: Math.max(1, Math.floor(test.sourceRuns || 1)),
    minOut: timing ? undefined : test.minOut,
    maxOut: timing ? undefined : test.maxOut,
    // TEMPO: nessun limite, se non lo si chiede; un flusso lento si misura fino in fondo (si ferma da solo quando
    // il percorso è vuoto, o resta fermo).
    timeoutMs: timing ? (test.timeLimitSec ? Math.max(5, test.timeLimitSec) * 1000 : Infinity) : Math.max(5, test.timeoutSec || 30) * 1000,
    keep: test.keep,
    origin: { x: minX, y: maxY + 400 },
    props,
    ...(finish ? { finish, keepSchedule: !!test.keepSchedule, ...(original ? { original: true } : {}) } : {}),
    params: paramsOf(nodes).map((p) => ({ ...p, value: test.params?.find((x) => x.name === p.name)?.value ?? '' })),
  };
}

export interface Cancel {
  cancelled: boolean;
}

type Progress = (msg: string) => void;

interface StatusInfo {
  threads: number;
  queued: Map<string, { count: number; label: string }>;
  activity: number;
  groupIds: Set<string>;
  live: LiveStatus;
  stats: StatsSnapshot;
}

async function groupStatus(api: NiFiApi, groupId: string): Promise<StatusInfo> {
  const s = (await api.get(`/flow/process-groups/${groupId}/status?recursive=true`)).processGroupStatus.aggregateSnapshot;
  const info: StatusInfo = { threads: s.activeThreadCount ?? 0, queued: new Map(), activity: 0, groupIds: new Set(), live: parseStatus(s), stats: statsSnapshotOf(s) };
  const walk = (g: any) => {
    info.groupIds.add(g.id);
    for (const c of g.connectionStatusSnapshots ?? []) {
      const x = c.connectionStatusSnapshot;
      info.queued.set(x.id, { count: x.flowFilesQueued ?? 0, label: `${x.sourceName} → ${x.destinationName}` });
    }
    for (const p of g.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      info.activity += (x.flowFilesIn ?? 0) + (x.flowFilesOut ?? 0) + (x.taskCount ?? 0);
    }
    for (const child of g.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(s);
  return info;
}

export async function setRunStatus(api: NiFiApi, procId: string, state: 'RUNNING' | 'STOPPED' | 'RUN_ONCE') {
  const cur = await api.get(`/processors/${procId}`);
  await api.put(`/processors/${procId}/run-status`, { revision: { ...cur.revision, clientId: api.clientId }, state });
}

/** Aspetta che un Run Once sia finito (il processor torna fermo e senza thread attivi). */
export async function waitRunOnce(api: NiFiApi, procId: string, cancel: Cancel, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  await sleep(250);
  while (Date.now() < until && !cancel.cancelled) {
    const p = await api.get(`/processors/${procId}`);
    if (p.component.state !== 'RUN_ONCE' && (p.status?.aggregateSnapshot?.activeThreadCount ?? 0) === 0) return;
    await sleep(250);
  }
}

async function scheduleGroup(api: NiFiApi, groupId: string, state: 'RUNNING' | 'STOPPED') {
  await api.put(`/flow/process-groups/${groupId}`, { id: groupId, state });
}

/** Ferma, svuota e cancella un gruppo di test. */
export async function removeTestGroup(api: NiFiApi, groupId: string): Promise<void> {
  // Il parameter context temporaneo (creato se quello vero non si legge) se ne va col gruppo.
  const pc = (await api.get(`/process-groups/${groupId}`).catch(() => undefined))?.component?.parameterContext;
  const tempCtx = pc?.id && String(pc.component?.name ?? '').startsWith(TEMP_PREFIX) ? (pc.id as string) : undefined;
  await scheduleGroup(api, groupId, 'STOPPED').catch(() => {});
  for (let i = 0; i < 40; i++) {
    const st = await groupStatus(api, groupId);
    if (st.threads === 0) {
      for (const [id, q] of st.queued) if (q.count > 0) await dropQueue(api, id).catch(() => {});
      break;
    }
    await sleep(250);
  }
  let last: unknown;
  for (let i = 0; i < 5; i++) {
    try {
      await api.deleteComponent(`/process-groups/${groupId}`);
      if (tempCtx) await api.deleteComponent(`/parameter-contexts/${tempCtx}`).catch(() => {});
      return;
    } catch (e) {
      last = e;
      await sleep(800);
      const st = await groupStatus(api, groupId).catch(() => undefined);
      if (st) for (const [id, q] of st.queued) if (q.count > 0) await dropQueue(api, id).catch(() => {});
    }
  }
  throw last;
}

/** Gruppi di test rimasti (es. pagina chiusa durante un test). */
export async function leftoverGroups(api: NiFiApi, groupId: string): Promise<{ id: string; name: string }[]> {
  const flow = (await api.get(`/flow/process-groups/${groupId}`)).processGroupFlow.flow;
  return (flow.processGroups ?? [])
    .filter((g: any) => (g.component?.name ?? '').startsWith(TEMP_PREFIX))
    .map((g: any) => ({ id: g.id, name: g.component.name }));
}

const rec = (ids: string[], api: NiFiApi) => Object.fromEntries(ids.map((id) => [id, { version: 0, clientId: api.clientId }]));

/** Abbina i componenti copiati agli originali: la copia sposta tutto dello stesso vettore. */
function mapCopies(nodes: HwNode[], flow: any): Map<string, string> {
  const copies: { id: string; kind: HwNode['kind']; name: string; position: Position }[] = [
    ...(flow.processors ?? []).map((e: any) => ({ id: e.id, kind: 'processor' as const, name: e.component.name, position: e.component.position })),
    ...(flow.funnels ?? []).map((e: any) => ({ id: e.id, kind: 'funnel' as const, name: 'Funnel', position: e.component.position })),
    ...(flow.processGroups ?? []).map((e: any) => ({ id: e.id, kind: 'group' as const, name: e.component.name, position: e.component.position })),
  ];
  const min = (ps: Position[]) => ({ x: Math.min(...ps.map((p) => p.x)), y: Math.min(...ps.map((p) => p.y)) });
  const o = min(nodes.map((n) => n.position));
  const c = min(copies.map((n) => n.position));
  const map = new Map<string, string>();
  const used = new Set<string>();
  for (const n of nodes) {
    const rx = n.position.x - o.x;
    const ry = n.position.y - o.y;
    const same = copies.filter((k) => k.kind === n.kind && !used.has(k.id) && (n.kind === 'funnel' || k.name === n.name));
    const hit =
      same.find((k) => Math.abs(k.position.x - c.x - rx) < 1 && Math.abs(k.position.y - c.y - ry) < 1) ??
      same.sort((a, b) => Math.hypot(a.position.x - c.x - rx, a.position.y - c.y - ry) - Math.hypot(b.position.x - c.x - rx, b.position.y - c.y - ry))[0];
    if (!hit) throw new Error(`Copia di "${n.name}" non trovata nel gruppo di test.`);
    used.add(hit.id);
    map.set(n.id, hit.id);
  }
  return map;
}

export function decoderType(catalog: Catalog) {
  const list = catalog.processors.filter((p) => p.shortName === 'EncodeContent' && p.type.startsWith('org.apache.nifi.'));
  const def = list[list.length - 1];
  if (!def) throw new Error('EncodeContent non è disponibile in questo NiFi: servirebbe per i campioni binari.');
  return def;
}

export function generatorType(catalog: Catalog) {
  const list = catalog.processors.filter((p) => p.shortName === 'GenerateFlowFile' && p.type.startsWith('org.apache.nifi.'));
  const def = list[list.length - 1];
  if (!def) throw new Error('GenerateFlowFile non è disponibile in questo NiFi.');
  return def;
}

/** 403 di NiFi perché l'utente non può vedere un parameter context. */
export function isParamCtxDenied(e: unknown): boolean {
  return (e as { status?: number })?.status === 403 && /parameter context/i.test((e as Error)?.message ?? '');
}

const PARAM_CTX_HELP =
  'Il tuo utente NiFi non ha il permesso di vedere il parameter context usato da questi processor, e senza quel permesso NiFi non lascia copiarli in un gruppo di test. ' +
  'Serve la policy "view the parameter context" (in NiFi: menu ☰ → Parameter Contexts → la matita del context → Access Policies), oppure prova processor che non usano parametri #{…}.';

function ctxName(ctx: any): string {
  const name = ctx?.component?.name;
  return name ? ` ("${name}")` : '';
}

export async function runHighway(
  api: NiFiApi,
  catalog: Catalog,
  plan: RunPlan,
  progress: Progress,
  cancel: Cancel,
  onLive?: (v: LiveView) => void,
): Promise<RunResult> {
  const t0 = Date.now();
  const notes: string[] = [];
  const result: RunResult = { exits: [], stuck: [], bulletins: [], notes, stop: 'done', durationMs: 0, samples: plan.samples };
  let tempId: string | undefined;
  try {
    // 1. gruppo temporaneo con lo stesso parameter context
    progress('Creo il gruppo di test…');
    const parent = await api.get(`/process-groups/${plan.groupId}`);
    const ctx = parent.component?.parameterContext;
    const create = (withCtx: boolean) =>
      api.post(`/process-groups/${plan.groupId}/process-groups`, {
        revision: api.revision(),
        component: { name: TEMP_PREFIX + plan.label, position: plan.origin, ...(withCtx ? { parameterContext: { id: ctx.id } } : {}) },
      });
    // Collegare un parameter context richiede di poterlo vedere: senza quel permesso NiFi rifiuta con 403.
    // Allora il gruppo di test nasce senza: va bene per i processor che non usano parametri #{…}.
    let ctxSkipped = !!ctx?.id && ctx.permissions?.canRead === false;
    let pg: any;
    try {
      pg = await create(!!ctx?.id && !ctxSkipped);
    } catch (e) {
      if (!ctx?.id || ctxSkipped || !isParamCtxDenied(e)) throw e;
      ctxSkipped = true;
      pg = await create(false);
    }
    if (ctxSkipped)
      notes.push(
        `Il gruppo di test è senza parameter context: non hai il permesso di vedere quello del gruppo${ctxName(ctx)}. I processor che usano parametri #{…} non saranno validi.`,
      );
    tempId = pg.id as string;
    const temp = tempId;
    const ep = (id: string, type: string, groupId = temp) => ({ id, groupId, type });

    // 2. copia dei componenti, un process group alla volta (snippet: porta con sé property sensibili, regole
    // avanzate, connessioni interne). I componenti dei sottogruppi aperti finiscono tutti nel gruppo di test.
    progress('Copio i componenti da provare…');
    const copy = new Map<string, string>();
    const levels = [...new Set(plan.nodes.map((n) => n.groupId))];
    let copyY = 0;
    let recreated = false;
    const lostSensitive: string[] = [];
    /**
     * Ripiego quando NiFi rifiuta la copia (parameter context non leggibile): ogni processor e funnel viene ricreato
     * dalla sua configurazione, poi le connessioni tra loro. Le property sensibili mascherate non si possono riportare.
     */
    const recreate = async (mine: HwNode[], originX: number) => {
      const own = new Set(mine.map((n) => n.id));
      const o = { x: Math.min(...mine.map((n) => n.position.x)), y: Math.min(...mine.map((n) => n.position.y)) };
      const at = (n: HwNode) => ({ x: originX + n.position.x - o.x, y: n.position.y - o.y });
      for (const n of mine) {
        if (n.kind === 'funnel') {
          const f = await api.post(`/process-groups/${temp}/funnels`, { revision: api.revision(), component: { position: at(n) } });
          copy.set(n.id, f.id);
        } else if (n.kind === 'processor') {
          const c = (await api.get(`/processors/${n.id}`)).component;
          const cfg = c.config ?? {};
          const properties: Record<string, string | null> = {};
          for (const [k, v] of Object.entries((cfg.properties ?? {}) as Record<string, string | null>)) {
            if (v === '********') lostSensitive.push(`${n.name} · ${k}`);
            else properties[k] = v;
          }
          const keep = [
            'schedulingStrategy',
            'schedulingPeriod',
            'concurrentlySchedulableTaskCount',
            'autoTerminatedRelationships',
            'penaltyDuration',
            'yieldDuration',
            'bulletinLevel',
            'runDurationMillis',
            'executionNode',
            'annotationData',
            'comments',
          ];
          const config: Record<string, unknown> = { properties };
          for (const k of keep) if (cfg[k] !== undefined && cfg[k] !== null) config[k] = cfg[k];
          const p = await api.post(`/process-groups/${temp}/processors`, {
            revision: api.revision(),
            component: { type: c.type, bundle: c.bundle, name: c.name, position: at(n), config },
          });
          copy.set(n.id, p.id);
        }
        copyY = Math.max(copyY, at(n).y);
      }
      for (const e of plan.edges.filter((x) => !x.virtual && own.has(x.from) && own.has(x.to))) {
        const kindOf = (id: string) => (mine.find((n) => n.id === id)!.kind === 'funnel' ? 'FUNNEL' : 'PROCESSOR');
        await api.post(`/process-groups/${temp}/connections`, {
          revision: api.revision(),
          component: {
            source: ep(copy.get(e.from)!, kindOf(e.from)),
            destination: ep(copy.get(e.to)!, kindOf(e.to)),
            selectedRelationships: kindOf(e.from) === 'PROCESSOR' ? e.rels : [],
            backPressureObjectThreshold: 100000,
          },
        });
      }
    };
    for (const [i, level] of levels.entries()) {
      const mine = plan.nodes.filter((n) => n.groupId === level);
      const ids = (k: HwNode['kind']) => mine.filter((n) => n.kind === k).map((n) => n.id);
      const own = new Set(mine.map((n) => n.id));
      let inst: any;
      try {
      const sn = await api.post('/snippets', {
        snippet: {
          parentGroupId: level,
          processors: rec(ids('processor'), api),
          funnels: rec(ids('funnel'), api),
          processGroups: rec(ids('group'), api),
          connections: rec(
            plan.edges.filter((e) => !e.virtual && own.has(e.from) && own.has(e.to)).map((e) => e.id),
            api,
          ),
        },
      });
      inst = await api.post(`/process-groups/${temp}/snippet-instance`, { snippetId: sn.snippet.id, originX: i * 2400, originY: 0 });
      } catch (e) {
        if (!isParamCtxDenied(e)) throw e;
        const groups = mine.filter((n) => n.kind === 'group');
        if (groups.length)
          throw new Error(
            `${groups.map((g) => `"${g.name}"`).join(', ')}: usa un parameter context che non puoi vedere, e NiFi non lascia copiare un process group così. ` +
              `Apri il sottogruppo nel percorso (pulsante accanto al nome): i suoi componenti verranno ricreati uno per uno.\n(${(e as Error).message})`,
          );
        progress('NiFi non lascia copiarli: ricreo i componenti uno per uno…');
        await recreate(mine, i * 2400);
        recreated = true;
        continue;
      }
      for (const [k, v] of mapCopies(mine, inst.flow)) copy.set(k, v);
      copyY = Math.max(copyY, ...[...(inst.flow.processors ?? []), ...(inst.flow.processGroups ?? []), ...(inst.flow.funnels ?? [])].map((e: any) => e.component.position.y));
    }
    if (recreated)
      notes.push(
        'NiFi non lascia copiare processor che usano un parameter context che non puoi vedere: nel gruppo di test sono stati ricreati dalla loro configurazione.',
      );
    if (lostSensitive.length)
      notes.push(`Property sensibili non copiabili (NiFi non le mostra), nel test sono vuote: ${lostSensitive.join(', ')}.`);
    // Senza il context vero, uno temporaneo con gli stessi nomi e i valori scelti in Ingresso → Parametri per il test.
    let missingParams: string[] = [];
    let tempCtx = false;
    if (ctxSkipped && plan.params.length) {
      try {
        const pc = await api.post('/parameter-contexts', {
          revision: api.revision(),
          component: {
            name: `${TEMP_PREFIX}${plan.label} · parametri`,
            parameters: plan.params.map((p) => ({ parameter: { name: p.name, sensitive: !!p.sensitive, value: p.value === '' ? null : p.value } })),
          },
        });
        const g = await api.get(`/process-groups/${temp}`);
        await api.put(`/process-groups/${temp}`, {
          revision: { ...g.revision, clientId: api.clientId },
          component: { id: temp, parameterContext: { id: pc.id } },
        });
        tempCtx = true;
        missingParams = plan.params.filter((p) => p.value === '').map((p) => p.name);
        const i = notes.findIndex((n) => n.startsWith('Il gruppo di test è senza parameter context'));
        if (i >= 0) notes.splice(i, 1);
        notes.push(
          `Il gruppo di test usa un parameter context temporaneo con i valori di Ingresso → Parametri per il test${missingParams.length ? ` (senza valore: ${missingParams.join(', ')})` : ''}.`,
        );
      } catch (e) {
        notes.push(`Non ho potuto creare un parameter context temporaneo per il test (${(e as Error).message}): i processor che usano parametri #{…} non saranno validi.`);
      }
    }
    // Porte dentro le copie dei sottogruppi (chiusi), per nome.
    const portCache = new Map<string, any>();
    const portOf = async (groupCopy: string, name: string | undefined, dir: 'inputPorts' | 'outputPorts', what: string) => {
      if (!portCache.has(groupCopy)) portCache.set(groupCopy, (await api.get(`/flow/process-groups/${groupCopy}`)).processGroupFlow.flow);
      const list = portCache.get(groupCopy)[dir] ?? [];
      const port = list.find((p: any) => p.component.name === name) ?? (name === undefined ? list[0] : undefined);
      if (!port) throw new Error(`Porta "${name ?? '?'}" non trovata nella copia di "${what}".`);
      return ep(port.id, dir === 'inputPorts' ? 'INPUT_PORT' : 'OUTPUT_PORT', groupCopy);
    };
    const byId = new Map(plan.nodes.map((n) => [n.id, n]));
    const sourceOf = async (nodeId: string, port?: string) => {
      const n = byId.get(nodeId)!;
      const id = copy.get(nodeId)!;
      if (n.kind === 'processor') return ep(id, 'PROCESSOR');
      if (n.kind === 'funnel') return ep(id, 'FUNNEL');
      return portOf(id, port, 'outputPorts', n.name);
    };
    const destOf = async (nodeId: string, port?: string) => {
      const n = byId.get(nodeId)!;
      const id = copy.get(nodeId)!;
      if (n.kind === 'processor') return ep(id, 'PROCESSOR');
      if (n.kind === 'funnel') return ep(id, 'FUNNEL');
      return portOf(id, port, 'inputPorts', n.name);
    };
    // Connessioni che passavano dalle porte di un sottogruppo aperto: ricreate direttamente.
    for (const e of plan.edges.filter((x) => x.virtual)) {
      const from = byId.get(e.from)!;
      await api.post(`/process-groups/${temp}/connections`, {
        revision: api.revision(),
        component: {
          source: await sourceOf(e.from, e.fromPort),
          destination: await destOf(e.to, e.toPort),
          selectedRelationships: from.kind === 'processor' ? e.rels : [],
          backPressureObjectThreshold: 100000,
        },
      });
    }

    // 3. i processor copiati partono subito (niente CRON o attese lunghe) e non terminano più niente: ogni uscita è catturata
    const terminated = new Map<string, string[]>();
    for (const x of plan.exits) if (x.terminated) terminated.set(x.nodeId, [...(terminated.get(x.nodeId) ?? []), x.rel!]);
    for (const n of plan.nodes) {
      if (n.kind !== 'processor') continue;
      const id = copy.get(n.id)!;
      const cur = await api.get(`/processors/${id}`);
      const isSourceStart = n.id === plan.start.id && !plan.samples.length;
      const config: Record<string, unknown> = {};
      const drop = terminated.get(n.id) ?? [];
      if (plan.props && n.id === plan.start.id) config.properties = plan.props;
      if (drop.length) config.autoTerminatedRelationships = (cur.component.config.autoTerminatedRelationships ?? []).filter((r: string) => !drop.includes(r));
      if (!isSourceStart && !plan.keepSchedule && (cur.component.config.schedulingStrategy !== 'TIMER_DRIVEN' || cur.component.config.schedulingPeriod !== '0 sec')) {
        config.schedulingStrategy = 'TIMER_DRIVEN';
        config.schedulingPeriod = '0 sec';
      }
      let rev = cur.revision;
      if (cur.component.state === 'DISABLED') {
        const r = await api.put(`/processors/${id}/run-status`, { revision: { ...rev, clientId: api.clientId }, state: 'STOPPED' });
        rev = r.revision;
        notes.push(`"${n.name}" è disabilitato nel flusso: nel test è stato abilitato.`);
      }
      if (Object.keys(config).length) await api.put(`/processors/${id}`, { revision: { ...rev, clientId: api.clientId }, component: { id, config } });
    }

    // 4. un funnel per ogni uscita
    progress('Preparo le uscite…');
    const captures = new Map<string, string>();
    for (const [i, x] of plan.exits.entries()) {
      const funnel = await api.post(`/process-groups/${temp}/funnels`, {
        revision: api.revision(),
        component: { position: { x: i * 280, y: copyY + 360 } },
      });
      const source = await sourceOf(x.nodeId, x.port);
      const conn = await api.post(`/process-groups/${temp}/connections`, {
        revision: api.revision(),
        component: {
          name: x.label,
          source,
          destination: ep(funnel.id, 'FUNNEL'),
          selectedRelationships: x.rel ? [x.rel] : [],
          backPressureObjectThreshold: 100000,
        },
      });
      captures.set(x.key, conn.id);
    }

    // 5. un GenerateFlowFile per campione, collegato all'inizio. I campioni binari passano da un EncodeContent
    // che decodifica il base64.
    const gens: string[] = [];
    const helpers: string[] = [];
    if (plan.samples.length) {
      progress('Preparo i flowfile di esempio…');
      const def = generatorType(catalog);
      const targets = await Promise.all(plan.entries.map((x) => destOf(x.nodeId, x.port)));
      const link = async (source: ReturnType<typeof ep>, rel: string) => {
        for (const destination of targets)
          await api.post(`/process-groups/${temp}/connections`, {
            revision: api.revision(),
            component: { source, destination, selectedRelationships: [rel], backPressureObjectThreshold: 100000 },
          });
      };
      let decoder: string | undefined;
      if (plan.samples.some((x) => x.encoding === 'base64')) {
        const dec = decoderType(catalog);
        const d = await api.post(`/process-groups/${temp}/processors`, {
          revision: api.revision(),
          component: {
            type: dec.type,
            bundle: dec.bundle,
            name: 'Decodifica esempi binari',
            position: { x: -480, y: plan.samples.length * 160 + 80 },
            config: { properties: decoderProps(dec.propertyDescriptors), autoTerminatedRelationships: ['failure'] },
          },
        });
        decoder = d.id as string;
        helpers.push(decoder);
        await link(ep(decoder, 'PROCESSOR'), 'success');
      }
      for (const [i, sample] of plan.samples.entries()) {
        const gen = await api.post(`/process-groups/${temp}/processors`, {
          revision: api.revision(),
          component: {
            type: def.type,
            bundle: def.bundle,
            name: `Esempio ${i + 1}`,
            position: { x: -960, y: i * 160 },
            // in cluster ogni nodo eseguirebbe il generatore: un campione diventerebbe una copia per nodo
            config: { properties: generatorProps(sample, i, def.propertyDescriptors), schedulingPeriod: '1 day', executionNode: 'PRIMARY' },
          },
        });
        if (sample.encoding === 'base64')
          await api.post(`/process-groups/${temp}/connections`, {
            revision: api.revision(),
            component: { source: ep(gen.id, 'PROCESSOR'), destination: ep(decoder!, 'PROCESSOR'), selectedRelationships: ['success'], backPressureObjectThreshold: 100000 },
          });
        else await link(ep(gen.id, 'PROCESSOR'), 'success');
        gens.push(gen.id);
      }
    }

    // 6. validità delle copie
    progress('Controllo che i componenti siano validi…');
    let invalid: string[] = [];
    for (let i = 0; i < 40; i++) {
      const procs = (await api.get(`/flow/process-groups/${temp}`)).processGroupFlow.flow.processors ?? [];
      if (procs.some((p: any) => p.component.validationStatus === 'VALIDATING')) {
        await sleep(250);
        continue;
      }
      invalid = procs
        .filter((p: any) => p.component.validationStatus === 'INVALID')
        .map((p: any) => `${p.component.name}: ${(p.component.validationErrors ?? []).join('; ')}`);
      break;
    }
    if (invalid.length)
      throw new Error(
        `Alcuni componenti non sono validi, il test non può partire:\n${invalid.join('\n')}` +
          (tempCtx && missingParams.length
            ? `\n\nMancano i valori di questi parametri: ${missingParams.join(', ')}. Inseriscili in Ingresso → Parametri per il test.`
            : ctxSkipped && !tempCtx && invalid.some((m) => /parameter/i.test(m))
              ? `\n\n${PARAM_CTX_HELP}`
              : ''),
      );

    // 7. avvio: tutto tranne i generatori e un inizio "sorgente", che vanno con Run Once
    progress('Avvio i componenti…');
    const sourceStart = !plan.samples.length ? copy.get(plan.start.id)! : undefined;
    for (const n of plan.nodes) {
      const id = copy.get(n.id)!;
      if (id === sourceStart) continue;
      if (n.kind === 'processor') await setRunStatus(api, id, 'RUNNING');
      else if (n.kind === 'group') await scheduleGroup(api, id, 'RUNNING');
    }
    for (const h of helpers) await setRunStatus(api, h, 'RUNNING');
    const t1 = Date.now();
    // Resoconto per processor: il gruppo di test è nuovo, i suoi contatori partono da zero.
    const back = new Map([...copy].map(([orig, c]) => [c, orig]));
    const stats = new StatsAcc(t1, (id) => back.get(id), true);
    progress('Invio i flowfile di esempio…');
    for (const g of gens) await setRunStatus(api, g, 'RUN_ONCE');
    for (const g of gens) await waitRunOnce(api, g, cancel);
    let runs = 0;
    const runSource = async () => {
      runs++;
      progress(`Eseguo "${plan.start.name}" (${runs})…`);
      await setRunStatus(api, sourceStart!, 'RUN_ONCE');
      await waitRunOnce(api, sourceStart!, cancel, plan.timeoutMs);
    };
    if (sourceStart) await runSource();

    // 8. attesa: finché il tratto si svuota, si blocca, arriva al massimo o scade il tempo
    const captureIds = new Set(captures.values());
    // Cronometro: controlli più fitti, e l'ora in cui il traguardo ha visto arrivare gli ultimi.
    const finishIds = new Set(plan.exits.filter((x) => plan.finish?.includes(x.nodeId)).map((x) => captures.get(x.key)!));
    const pollMs = plan.finish ? 200 : 400;
    let arrivedSoFar = 0;
    let lastSeenAt: number | undefined;
    let lastPoll = Date.now();
    let maxGap = 0;
    let lastSig = '';
    let idleSince = Date.now();
    for (;;) {
      if (cancel.cancelled) {
        result.stop = 'cancelled';
        break;
      }
      if (Date.now() - t1 > plan.timeoutMs) {
        result.stop = 'timeout';
        break;
      }
      await sleep(pollMs);
      const st = await groupStatus(api, temp);
      const now = Date.now();
      stats.step(st.stats, now);
      maxGap = Math.max(maxGap, now - lastPoll);
      lastPoll = now;
      let out = 0;
      let inside = 0;
      let arrived = 0;
      for (const [id, q] of st.queued) {
        captureIds.has(id) ? (out += q.count) : (inside += q.count);
        if (finishIds.has(id)) arrived += q.count;
      }
      if (arrived > arrivedSoFar) {
        arrivedSoFar = arrived;
        lastSeenAt = now;
      }
      if (plan.finish && onLive) {
        const c = liveCounts(st.live, (id) => back.get(id));
        onLive(liveView(plan.nodes, plan.edges, plan.start.id, plan.finish, c.queuedTo, c.active, arrived));
      }
      progress(
        plan.finish
          ? `⏱ ${durationText(now - t1)} · ${arrived} arrivati al traguardo, ${inside} ancora nel percorso…`
          : `In corso: ${out} flowfile usciti, ${inside} ancora nel tratto…`,
      );
      if (plan.maxOut !== undefined && out >= plan.maxOut) {
        result.stop = 'max';
        break;
      }
      const sig = `${st.activity}|${[...st.queued.values()].map((q) => q.count).join(',')}`;
      if (sig !== lastSig) {
        lastSig = sig;
        idleSince = Date.now();
      }
      if (st.threads === 0 && inside === 0) {
        const wantMore = (plan.minOut !== undefined && out < plan.minOut) || runs < plan.sourceRuns;
        if (sourceStart && wantMore && runs < plan.sourceRuns + 50) {
          await runSource();
          continue;
        }
        result.stop = 'done';
        break;
      }
      // TEMPO aspetta finché ci sono flowfile nel percorso (anche con uno scheduling lento): si ferma con "Ferma"
      // o col tempo massimo, se impostato.
      if (!plan.finish && st.threads === 0 && Date.now() - idleSince > 4000) {
        result.stop = 'idle';
        break;
      }
    }

    // 9. stop e raccolta
    progress('Fermo il test e leggo i risultati…');
    await scheduleGroup(api, temp, 'STOPPED');
    let st = await groupStatus(api, temp);
    for (let i = 0; i < 40 && st.threads > 0; i++) {
      await sleep(250);
      st = await groupStatus(api, temp);
    }
    if (plan.finish) {
      // Tempi letti da NiFi al traguardo: le durate sono relative all'elenco, fermare il gruppo non le falsa.
      const finish: Parameters<typeof timingOf>[0]['finish'] = [];
      const others: Parameters<typeof timingOf>[0]['others'] = [];
      for (const x of plan.exits) {
        const connId = captures.get(x.key)!;
        const count = st.queued.get(connId)?.count ?? 0;
        if (!plan.finish.includes(x.nodeId)) {
          others.push({ label: x.label, count, terminated: x.terminated });
          continue;
        }
        const l = count ? await listQueueTimed(api, connId) : undefined;
        finish.push({ label: x.label, count, listed: (l?.items ?? []).map((f) => ({ at: l!.at, queuedMs: f.queuedMs, lineageMs: f.lineageMs })) });
      }
      let stuck = 0;
      for (const [id, q] of st.queued) if (!captureIds.has(id)) stuck += q.count;
      result.timing = timingOf({ startedAt: t1, lastSeenAt, pollMs: Math.max(pollMs, maxGap), finish, others, stuck, stop: result.stop });
    }
    for (const x of plan.exits) {
      const connId = captures.get(x.key)!;
      const count = st.queued.get(connId)?.count ?? 0;
      const ex: ExitResult = { key: x.key, label: x.label, to: x.to, terminated: x.terminated, count, flowfiles: [] };
      if (count > 0) {
        const list = (await listQueue(api, connId)).slice(0, SHOWN_PER_EXIT);
        for (const f of list) {
          const { attributes, size } = await flowFileAttributes(api, connId, f.uuid, f.clusterNodeId);
          ex.flowfiles.push({ uuid: f.uuid, size, attributes, ...(await flowFileContent(api, connId, f.uuid, size, undefined, f.clusterNodeId)) });
        }
      }
      result.exits.push(ex);
    }
    for (const [id, q] of st.queued) if (!captureIds.has(id) && q.count > 0) result.stuck.push({ label: q.label, count: q.count });
    try {
      const board = (await api.get(`/flow/bulletin-board?limit=200`)).bulletinBoard.bulletins ?? [];
      for (const b of board) {
        const x = b.bulletin;
        if (!x || !st.groupIds.has(x.groupId ?? b.groupId)) continue;
        result.bulletins.push({ level: x.level, source: x.sourceName ?? '', message: x.message ?? '' });
      }
    } catch {
      /* bollettini non leggibili: non fondamentali */
    }
    result.procStats = stats.result(plan.nodes, result.bulletins);
  } catch (e) {
    result.error = (e as Error).message;
  } finally {
    result.endedAt = Date.now();
    result.durationMs = result.endedAt - t0;
    if (tempId) {
      if (plan.keep) {
        result.keptGroupId = tempId;
        notes.push('Il gruppo di test è rimasto sul canvas: cancellalo quando hai finito (o usa "Rimuovi" in Autostrade).');
      } else {
        progress('Pulizia…');
        try {
          await removeTestGroup(api, tempId);
        } catch (e) {
          notes.push(`Non sono riuscito a cancellare il gruppo di test: ${(e as Error).message}`);
        }
      }
    }
  }
  return result;
}
