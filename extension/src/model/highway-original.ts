// Highway TEMPO sui processor originali: niente copia. Gli esempi entrano nella coda vera della partenza da un
// GenerateFlowFile temporaneo (tolto alla fine); i processor fermi del percorso vengono avviati e poi rimessi come
// prima. Il traguardo non si può catturare senza toccare il flusso: l'arrivo è il contatore dei flowfile lavorati
// dai processor del traguardo, letto ogni 200 ms, e il tempo si ferma quando il percorso torna vuoto.

import type { NiFiApi } from '../nifi/api.ts';
import type { Catalog } from '../nifi/catalog.ts';
import { dropQueue } from '../nifi/queues.ts';
import { decoderProps, durationText, generatorProps, liveCounts, liveView, parseStatus, timingOf, type HwEdge, type LiveView, type RunResult } from './highway.ts';
import { StatsAcc, statsSnapshotOf, type StatsSnapshot } from './highway-stats.ts';
import { decoderType, generatorType, setRunStatus, TEMP_PREFIX, waitRunOnce, type Cancel, type RunPlan } from './highway-run.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export { parseStatus, type LiveStatus } from './highway.ts';

/**
 * Arrivi al traguardo dall'inizio della misura. NiFi conta i flowfile lavorati negli ultimi 5 minuti: un aumento è
 * un arrivo; una discesa (traffico vecchio che esce dalla finestra) non toglie arrivi già visti.
 */
export function arrivalsStep(prev: number, before: number, now: number): { total: number; base: number } {
  if (now >= before) return { total: prev + (now - before), base: now };
  return { total: prev, base: now };
}

type Kind = 'processor' | 'input-port' | 'output-port';
const PATHS: Record<Kind, string> = { processor: 'processors', 'input-port': 'input-ports', 'output-port': 'output-ports' };

/** Avvia o ferma un processor o una porta. */
async function setState(api: NiFiApi, kind: Kind, id: string, state: 'RUNNING' | 'STOPPED') {
  if (kind === 'processor') return setRunStatus(api, id, state);
  const cur = await api.get(`/${PATHS[kind]}/${id}`);
  await api.put(`/${PATHS[kind]}/${id}/run-status`, { revision: { ...cur.revision, clientId: api.clientId }, state });
}

/** Processor e porte fermi dentro un sottogruppo chiuso (a ogni livello): da avviare e poi rifermare. */
export function stoppedInside(aggregate: any): { kind: Kind; id: string; name: string }[] {
  const out: { kind: Kind; id: string; name: string }[] = [];
  const walk = (g: any) => {
    for (const p of g?.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      if (x.runStatus === 'Stopped') out.push({ kind: 'processor', id: x.id, name: x.name });
    }
    for (const p of g?.inputPortStatusSnapshots ?? []) {
      const x = p.portStatusSnapshot ?? p;
      if (x?.id && String(x.runStatus ?? '').toUpperCase() === 'STOPPED') out.push({ kind: 'input-port', id: x.id, name: x.name ?? '' });
    }
    for (const p of g?.outputPortStatusSnapshots ?? []) {
      const x = p.portStatusSnapshot ?? p;
      if (x?.id && String(x.runStatus ?? '').toUpperCase() === 'STOPPED') out.push({ kind: 'output-port', id: x.id, name: x.name ?? '' });
    }
    for (const c of g?.processGroupStatusSnapshots ?? []) walk(c.processGroupStatusSnapshot);
  };
  walk(aggregate);
  return out;
}

/** Code e processor dentro un sottogruppo chiuso (a ogni livello): il percorso è vuoto solo se lo sono anche loro. */
export function insideIds(aggregate: any): { conns: string[]; procs: string[] } {
  const out = { conns: [] as string[], procs: [] as string[] };
  const walk = (g: any) => {
    for (const c of g?.connectionStatusSnapshots ?? []) out.conns.push(c.connectionStatusSnapshot.id);
    for (const p of g?.processorStatusSnapshots ?? []) out.procs.push(p.processorStatusSnapshot.id);
    for (const c of g?.processGroupStatusSnapshots ?? []) walk(c.processGroupStatusSnapshot);
  };
  walk(aggregate);
  return out;
}

/** Porte di ingresso e di uscita (a ogni livello) con il loro stato. */
export function portsOf(aggregate: any): Map<string, { kind: 'input-port' | 'output-port'; name: string; runStatus: string }> {
  const out = new Map<string, { kind: 'input-port' | 'output-port'; name: string; runStatus: string }>();
  const walk = (g: any) => {
    for (const p of g?.inputPortStatusSnapshots ?? []) {
      const x = p.portStatusSnapshot ?? p;
      if (x?.id) out.set(x.id, { kind: 'input-port', name: x.name ?? '', runStatus: x.runStatus ?? '' });
    }
    for (const p of g?.outputPortStatusSnapshots ?? []) {
      const x = p.portStatusSnapshot ?? p;
      if (x?.id) out.set(x.id, { kind: 'output-port', name: x.name ?? '', runStatus: x.runStatus ?? '' });
    }
    for (const c of g?.processGroupStatusSnapshots ?? []) walk(c.processGroupStatusSnapshot);
  };
  walk(aggregate);
  return out;
}

/**
 * Connessioni che attraversano le porte di un sottogruppo aperto: nel grafo sono un solo collegamento (`virtual`, con
 * id "c1>c2>…"), sul flusso vero sono più code con delle porte in mezzo. Le code contano per "il percorso è vuoto?" e
 * le porte vanno avviate (una porta d'ingresso ferma blocca tutto quello che deve entrare nel sottogruppo).
 * Ritorna le code vere e, per ogni porta attraversata, il componente del percorso in cui si arriva.
 */
export function virtualPath(edges: Pick<HwEdge, 'id' | 'to' | 'virtual'>[], dest: Map<string, string>): { conns: string[]; ports: Map<string, string> } {
  const conns: string[] = [];
  const ports = new Map<string, string>();
  for (const e of edges) {
    if (!e.virtual) continue;
    const ids = e.id.split('>');
    conns.push(...ids);
    for (const c of ids.slice(0, -1)) {
      const d = dest.get(c);
      if (d && e.to) ports.set(d, e.to);
    }
  }
  return { conns, ports };
}

export async function runOriginal(
  api: NiFiApi,
  catalog: Catalog,
  plan: RunPlan,
  progress: (m: string) => void,
  cancel: Cancel,
  onLive?: (v: LiveView) => void,
): Promise<RunResult> {
  const t0 = Date.now();
  const notes: string[] = ['Il test è girato sul flusso vero: i flowfile di esempio sono entrati nella coda della partenza e hanno proseguito come dati veri, anche dopo il traguardo.'];
  const result: RunResult = { exits: [], stuck: [], bulletins: [], notes, stop: 'done', durationMs: 0, samples: plan.samples };
  const finish = plan.finish ?? [];
  const start = plan.start;
  const procIds = plan.nodes.filter((n) => n.kind === 'processor').map((n) => n.id);
  /** Processor di cui contare i thread: quelli del percorso e quelli dentro i sottogruppi chiusi. */
  const threadIds = [...procIds];
  /** Componente dentro un sottogruppo chiuso -> il sottogruppo (per la vista dal vivo). */
  const ownerOf = new Map<string, string>();
  const pathConns = new Set(plan.edges.filter((e) => !e.virtual).map((e) => e.id));
  const temp: { procs: string[]; conns: string[] } = { procs: [], conns: [] };
  const started: { kind: Kind; id: string; name: string }[] = [];
  const nodeIds = new Set(plan.nodes.map((n) => n.id));
  /** Porta attraversata (sottogruppo aperto) -> componente del percorso in cui si arriva. */
  let portTo = new Map<string, string>();
  /** Contatori per il resoconto per processor, dall'ultimo controllo. */
  let lastStats: StatsSnapshot | undefined;
  const status = async () => {
    const agg = (await api.get(`/flow/process-groups/${plan.groupId}/status?recursive=true`)).processGroupStatus.aggregateSnapshot;
    lastStats = statsSnapshotOf(agg);
    return parseStatus(agg);
  };
  try {
    // 1. tutto quello che è incluso nel percorso e fermo si avvia (la sorgente iniziale va con Run Once): processor,
    //    porte dei sottogruppi aperti e il contenuto dei sottogruppi chiusi. Alla fine torna fermo.
    progress('Avvio i componenti del percorso…');
    const sourceStart = !plan.samples.length;
    for (const id of procIds) {
      const p = await api.get(`/processors/${id}`);
      const state = p.component?.state;
      if (state === 'DISABLED') throw new Error(`"${p.component.name}" è disabilitato: abilitalo o escludilo dal percorso.`);
      if (state === 'INVALID' || p.component?.validationStatus === 'INVALID')
        throw new Error(`"${p.component.name}" non è valido: ${(p.component.validationErrors ?? []).join('; ')}`);
      if (sourceStart && id === start.id) continue;
      if (state !== 'RUNNING') {
        await setRunStatus(api, id, 'RUNNING');
        started.push({ kind: 'processor', id, name: p.component.name });
      }
    }
    for (const n of plan.nodes) {
      if (n.kind === 'input-port' || n.kind === 'output-port') {
        const cur = await api.get(`/${PATHS[n.kind]}/${n.id}`);
        const st = cur.component?.state;
        if (st === 'DISABLED') throw new Error(`La porta "${n.name}" è disabilitata: abilitala o escludila dal percorso.`);
        if (st !== 'RUNNING') {
          await setState(api, n.kind, n.id, 'RUNNING');
          started.push({ kind: n.kind, id: n.id, name: n.name });
        }
      } else if (n.kind === 'group') {
        const agg = (await api.get(`/flow/process-groups/${n.id}/status?recursive=true`)).processGroupStatus.aggregateSnapshot;
        const ins = insideIds(agg);
        for (const c of ins.conns) pathConns.add(c);
        threadIds.push(...ins.procs);
        for (const id of ins.procs) ownerOf.set(id, n.id);
        for (const x of stoppedInside(agg)) {
          await setState(api, x.kind, x.id, 'RUNNING').catch((e: Error) => {
            if (x.kind === 'input-port' || x.kind === 'output-port') throw e;
            notes.push(`"${x.name}" (in "${n.name}") non avviato: ${e.message}`);
          });
          started.push(x);
        }
        // Fallback diretto su /input-ports e /output-ports del sottogruppo (alcune versioni NiFi non popolano portStatusSnapshots nello status).
        for (const [epPath, pKind] of [['input-ports', 'input-port'], ['output-ports', 'output-port']] as const) {
          const list = (await api.get(`/process-groups/${n.id}/${epPath}`).catch(() => undefined))?.[epPath === 'input-ports' ? 'inputPorts' : 'outputPorts'] ?? [];
          for (const item of list) {
            const c = item.component;
            if (!c?.id || started.some((s) => s.id === c.id)) continue;
            if (c.state === 'DISABLED') throw new Error(`La porta "${c.name}" (in "${n.name}") è disabilitata: abilitala o escludi il sottogruppo.`);
            if (c.state !== 'RUNNING') {
              await setState(api, pKind, c.id, 'RUNNING');
              started.push({ kind: pKind, id: c.id, name: `porta "${c.name}"` });
            }
          }
        }
      }
    }
    // Porte dei sottogruppi aperti: nel grafo non si vedono (i collegamenti le saltano), ma sul flusso vero ci sono.
    {
      const agg = (await api.get(`/flow/process-groups/${plan.groupId}/status?recursive=true`)).processGroupStatus.aggregateSnapshot;
      const stDest = parseStatus(agg).dest;
      // Se /status non riporta destinationId per qualche connessione virtuale, la leggiamo direttamente da /connections/{id}.
      for (const e of plan.edges) {
        if (!e.virtual) continue;
        for (const c of e.id.split('>')) {
          if (stDest.has(c)) continue;
          const conn = await api.get(`/connections/${c}`).catch(() => undefined);
          const did = conn?.component?.destination?.id;
          if (did) stDest.set(c, did);
        }
      }
      const vp = virtualPath(plan.edges, stDest);
      for (const c of vp.conns) pathConns.add(c);
      portTo = vp.ports;
      const ports = portsOf(agg);
      for (const id of vp.ports.keys()) {
        let p = ports.get(id);
        if (!p) {
          const inP = await api.get(`/input-ports/${id}`).catch(() => undefined);
          if (inP?.component) p = { kind: 'input-port', name: inP.component.name ?? '', runStatus: inP.component.state ?? '' };
          else {
            const outP = await api.get(`/output-ports/${id}`).catch(() => undefined);
            if (outP?.component) p = { kind: 'output-port', name: outP.component.name ?? '', runStatus: outP.component.state ?? '' };
          }
        }
        if (!p) continue;
        const st = p.runStatus.toUpperCase();
        if (st === 'DISABLED') throw new Error(`La porta "${p.name}" è disabilitata: abilitala o escludi il sottogruppo dal percorso.`);
        if (st !== 'RUNNING') {
          await setState(api, p.kind, id, 'RUNNING');
          started.push({ kind: p.kind, id, name: `porta "${p.name}"` });
        }
      }
    }
    if (started.length) notes.push(`Avviati per il test e poi fermati di nuovo: ${started.map((x) => x.name).join(', ')}.`);

    // 2. generatori temporanei accanto alla partenza, nel suo process group
    const ep = (id: string, groupId: string) => ({ id, groupId, type: 'PROCESSOR' });
    const gens: string[] = [];
    if (plan.samples.length) {
      progress('Preparo i flowfile di esempio…');
      const def = generatorType(catalog);
      const at = (dx: number, dy: number) => ({ x: start.position.x + dx, y: start.position.y + dy });
      const connect = async (from: string, to: string) => {
        const c = await api.post(`/process-groups/${start.groupId}/connections`, {
          revision: api.revision(),
          component: { source: ep(from, start.groupId), destination: ep(to, start.groupId), selectedRelationships: ['success'], backPressureObjectThreshold: 100000 },
        });
        temp.conns.push(c.id);
        pathConns.add(c.id);
      };
      let decoder: string | undefined;
      if (plan.samples.some((x) => x.encoding === 'base64')) {
        const dec = decoderType(catalog);
        const d = await api.post(`/process-groups/${start.groupId}/processors`, {
          revision: api.revision(),
          component: {
            type: dec.type,
            bundle: dec.bundle,
            name: `${TEMP_PREFIX}decodifica`,
            position: at(-500, 200),
            config: { properties: decoderProps(dec.propertyDescriptors), autoTerminatedRelationships: ['failure'] },
          },
        });
        decoder = d.id as string;
        temp.procs.push(decoder);
        await connect(decoder, start.id);
        await setRunStatus(api, decoder, 'RUNNING');
      }
      for (const [i, sample] of plan.samples.entries()) {
        const gen = await api.post(`/process-groups/${start.groupId}/processors`, {
          revision: api.revision(),
          component: {
            type: def.type,
            bundle: def.bundle,
            name: `${TEMP_PREFIX}esempio ${i + 1}`,
            position: at(-1000, i * 160),
            config: { properties: generatorProps(sample, i, def.propertyDescriptors), schedulingPeriod: '1 day', executionNode: 'PRIMARY' },
          },
        });
        temp.procs.push(gen.id);
        gens.push(gen.id);
        await connect(gen.id, sample.encoding === 'base64' ? decoder! : start.id);
      }
    }

    // 3. via: base dei contatori, poi Run Once dei generatori (o della sorgente)
    let st = await status();
    const fin = () => finish.reduce((n, id) => n + (st.procs.get(id)?.in ?? 0), 0);
    let base = fin();
    if (base > 0) notes.push('Il traguardo aveva lavorato flowfile negli ultimi 5 minuti: se nel frattempo è arrivato altro traffico, il conteggio può includerlo.');
    const t1 = Date.now();
    // Resoconto per processor: sul flusso vero i contatori hanno già il traffico degli ultimi 5 minuti, si parte da qui.
    const stats = new StatsAcc(t1, (id) => (nodeIds.has(id) ? id : undefined));
    stats.base(lastStats!);
    progress('Via…');
    let runs = 0;
    if (sourceStart) {
      for (; runs < plan.sourceRuns && !cancel.cancelled; runs++) {
        await setRunStatus(api, start.id, 'RUN_ONCE');
        await waitRunOnce(api, start.id, cancel, plan.timeoutMs);
      }
    } else {
      for (const g of gens) await setRunStatus(api, g, 'RUN_ONCE');
      for (const g of gens) await waitRunOnce(api, g, cancel);
    }

    // 4. attesa: il percorso torna vuoto e fermo
    let arrived = 0;
    let lastSeenAt: number | undefined;
    let lastPoll = Date.now();
    let maxGap = 0;
    let idleSince = Date.now();
    let lastSig = '';
    let inside = 0;
    for (;;) {
      if (cancel.cancelled) {
        result.stop = 'cancelled';
        break;
      }
      if (Date.now() - t1 > plan.timeoutMs) {
        result.stop = 'timeout';
        break;
      }
      await sleep(200);
      st = await status();
      const now = Date.now();
      stats.step(lastStats!, now);
      maxGap = Math.max(maxGap, now - lastPoll);
      lastPoll = now;
      const step = arrivalsStep(arrived, base, fin());
      if (step.total > arrived) lastSeenAt = now;
      arrived = step.total;
      base = step.base;
      inside = [...pathConns].reduce((n, id) => n + (st.queued.get(id) ?? 0), 0);
      const threads = threadIds.reduce((n, id) => n + (st.procs.get(id)?.threads ?? 0), 0);
      progress(`⏱ ${durationText(now - t1)} · ${arrived} arrivati al traguardo, ${inside} ancora nel percorso…`);
      if (onLive) {
        const c = liveCounts(st, (id) => (nodeIds.has(id) ? id : (ownerOf.get(id) ?? portTo.get(id))));
        onLive(liveView(plan.nodes, plan.edges, start.id, finish, c.queuedTo, c.active, arrived));
      }
      const sig = `${arrived}|${inside}|${threads}`;
      if (sig !== lastSig) {
        lastSig = sig;
        idleSince = now;
      }
      // Vuoto e fermo, e niente di nuovo per un attimo (i contatori di NiFi possono arrivare un controllo dopo).
      if (inside === 0 && threads === 0 && now - idleSince >= 600) {
        result.stop = arrived > 0 ? 'done' : 'idle';
        break;
      }
      // Finché ci sono flowfile nel percorso si aspetta, anche con uno scheduling lento: niente "fermo da 4 s". Si ferma
      // con "Ferma" o col tempo massimo, se impostato.
    }
    for (const e of plan.edges) {
      // Un collegamento attraverso le porte di un sottogruppo aperto sono più code vere: si sommano.
      const q = e.id.split('>').reduce((n, id) => n + (st.queued.get(id) ?? 0), 0);
      if (q > 0) result.stuck.push({ label: `${plan.nodes.find((n) => n.id === e.from)?.name ?? e.from} → ${e.toName}`, count: q });
    }
    const labels = finish.map((id) => plan.nodes.find((n) => n.id === id)?.name ?? id);
    result.timing = {
      original: true,
      ...timingOf({
      startedAt: t1,
      lastSeenAt,
      pollMs: Math.max(200, maxGap),
      finish: [{ label: labels.join(', '), count: arrived, listed: [] }],
      others: [],
      stuck: inside,
      stop: result.stop,
      }),
    };
    try {
      const ids = new Set([...procIds, ...temp.procs]);
      const board = (await api.get(`/flow/bulletin-board?limit=200`)).bulletinBoard.bulletins ?? [];
      for (const b of board) {
        const x = b.bulletin;
        if (!x || !ids.has(x.sourceId ?? b.sourceId)) continue;
        if (Date.parse(x.timestamp ?? '') < t0 - 1000) continue;
        result.bulletins.push({ level: x.level, source: x.sourceName ?? '', message: x.message ?? '' });
      }
    } catch {
      /* bollettini non leggibili: non fondamentali */
    }
    result.procStats = stats.result(plan.nodes, result.bulletins);
    if (result.procStats.some((s) => s.tasks > 0))
      notes.push('Resoconto per processor sul flusso vero: se nello stesso momento è passato altro traffico, i numeri lo includono.');
  } catch (e) {
    result.error = (e as Error).message;
  } finally {
    // 5. il flusso torna com'era: via i generatori (e le loro code), fermi quelli avviati
    progress('Rimetto il flusso com\'era…');
    for (const id of temp.procs) await setRunStatus(api, id, 'STOPPED').catch(() => {});
    for (const id of temp.conns) {
      await dropQueue(api, id).catch(() => {});
      await api.deleteComponent(`/connections/${id}`).catch((e: Error) => notes.push(`Connessione di prova non cancellata: ${e.message}`));
    }
    for (const id of temp.procs) await api.deleteComponent(`/processors/${id}`).catch((e: Error) => notes.push(`Generatore di prova non cancellato: ${e.message}`));
    for (const x of started) await setState(api, x.kind, x.id, 'STOPPED').catch((e: Error) => notes.push(`Non sono riuscito a rifermare "${x.name}": ${e.message}`));
    result.endedAt = Date.now();
    result.durationMs = result.endedAt - t0;
  }
  return result;
}
