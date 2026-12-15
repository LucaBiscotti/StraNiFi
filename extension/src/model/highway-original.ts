// Highway TEMPO sui processor originali: niente copia. Gli esempi entrano nella coda vera della partenza da un
// GenerateFlowFile temporaneo (tolto alla fine); i processor fermi del percorso vengono avviati e poi rimessi come
// prima. Il traguardo non si può catturare senza toccare il flusso: l'arrivo è il contatore dei flowfile lavorati
// dai processor del traguardo, letto ogni 200 ms, e il tempo si ferma quando il percorso torna vuoto.

import type { NiFiApi } from '../nifi/api.ts';
import type { Catalog } from '../nifi/catalog.ts';
import { dropQueue } from '../nifi/queues.ts';
import { decoderProps, durationText, generatorProps, timingOf, type RunResult } from './highway.ts';
import { decoderType, generatorType, setRunStatus, TEMP_PREFIX, waitRunOnce, type Cancel, type RunPlan } from './highway-run.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Quello che serve del gruppo aperto, a ogni controllo: processor (thread, flowfile lavorati) e code. */
export interface LiveStatus {
  procs: Map<string, { threads: number; in: number }>;
  queued: Map<string, number>;
}

export function parseStatus(aggregate: any): LiveStatus {
  const out: LiveStatus = { procs: new Map(), queued: new Map() };
  const walk = (g: any) => {
    for (const c of g?.connectionStatusSnapshots ?? []) out.queued.set(c.connectionStatusSnapshot.id, c.connectionStatusSnapshot.flowFilesQueued ?? 0);
    for (const p of g?.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      out.procs.set(x.id, { threads: x.activeThreadCount ?? 0, in: x.flowFilesIn ?? 0 });
    }
    for (const child of g?.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(aggregate);
  return out;
}

/**
 * Arrivi al traguardo dall'inizio della misura. NiFi conta i flowfile lavorati negli ultimi 5 minuti: un aumento è
 * un arrivo; una discesa (traffico vecchio che esce dalla finestra) non toglie arrivi già visti.
 */
export function arrivalsStep(prev: number, before: number, now: number): { total: number; base: number } {
  if (now >= before) return { total: prev + (now - before), base: now };
  return { total: prev, base: now };
}

export async function runOriginal(api: NiFiApi, catalog: Catalog, plan: RunPlan, progress: (m: string) => void, cancel: Cancel): Promise<RunResult> {
  const t0 = Date.now();
  const notes: string[] = ['Il test è girato sul flusso vero: i flowfile di esempio sono entrati nella coda della partenza e hanno proseguito come dati veri, anche dopo il traguardo.'];
  const result: RunResult = { exits: [], stuck: [], bulletins: [], notes, stop: 'done', durationMs: 0, samples: plan.samples };
  const finish = plan.finish ?? [];
  const start = plan.start;
  const procIds = plan.nodes.filter((n) => n.kind === 'processor').map((n) => n.id);
  const pathConns = new Set(plan.edges.filter((e) => !e.virtual).map((e) => e.id));
  const temp: { procs: string[]; conns: string[] } = { procs: [], conns: [] };
  const started: string[] = [];
  const status = async () => parseStatus((await api.get(`/flow/process-groups/${plan.groupId}/status?recursive=true`)).processGroupStatus.aggregateSnapshot);
  try {
    // 1. processor fermi del percorso: si avviano (la sorgente iniziale va con Run Once) e alla fine tornano fermi
    progress('Controllo i processor del percorso…');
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
        started.push(id);
      }
    }
    if (started.length) notes.push(`Avviati per il test e poi fermati di nuovo: ${plan.nodes.filter((n) => started.includes(n.id)).map((n) => n.name).join(', ')}.`);
    if (plan.nodes.some((n) => n.kind === 'group'))
      notes.push('I sottogruppi chiusi del percorso non vengono avviati: se sono fermi, aprili nel percorso.');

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
      maxGap = Math.max(maxGap, now - lastPoll);
      lastPoll = now;
      const step = arrivalsStep(arrived, base, fin());
      if (step.total > arrived) lastSeenAt = now;
      arrived = step.total;
      base = step.base;
      inside = [...pathConns].reduce((n, id) => n + (st.queued.get(id) ?? 0), 0);
      const threads = procIds.reduce((n, id) => n + (st.procs.get(id)?.threads ?? 0), 0);
      progress(`⏱ ${durationText(now - t1)} · ${arrived} arrivati al traguardo, ${inside} ancora nel percorso…`);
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
      if (threads === 0 && now - idleSince > 4000) {
        result.stop = 'idle';
        break;
      }
    }
    for (const e of plan.edges.filter((x) => !x.virtual)) {
      const q = st.queued.get(e.id) ?? 0;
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
    for (const id of started) await setRunStatus(api, id, 'STOPPED').catch((e: Error) => notes.push(`Non sono riuscito a rifermare un processor: ${e.message}`));
    result.durationMs = Date.now() - t0;
  }
  return result;
}
