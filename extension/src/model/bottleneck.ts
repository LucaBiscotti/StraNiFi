// "Trova il collo di bottiglia": dalle statistiche di NiFi (status del process group, status history) ricava quali
// componenti rallentano il flusso e cosa fare. Logica pura: nessun accesso a NiFi, solo dati in ingresso.

/** Finestra delle statistiche "ultimi 5 minuti" di NiFi, in nanosecondi. */
const WINDOW_NANOS = 5 * 60 * 1e9;

export interface ProcStat {
  id: string;
  groupId: string;
  name: string;
  type: string;
  running: boolean;
  activeThreads: number;
  /** Task eseguiti e tempo totale speso, negli ultimi 5 minuti. */
  tasks: number;
  taskNanos: number;
  /** Task concorrenti configurati, se noti (lo status non li riporta). */
  concurrentTasks?: number;
}

export interface ConnStat {
  id: string;
  groupId: string;
  name: string;
  sourceId: string;
  sourceName: string;
  destId: string;
  destName: string;
  queued: number;
  /** 0-100: riempimento rispetto alla soglia di back pressure (il maggiore tra numero e dimensione). */
  percentUse: number;
  /** FlowFile entrati e usciti dalla coda negli ultimi 5 minuti. */
  flowFilesIn: number;
  flowFilesOut: number;
  /** Serie storica dei flowfile in coda (dal più vecchio), da status history, se disponibile. */
  history?: number[];
}

export interface BottleneckInput {
  processors: ProcStat[];
  connections: ConnStat[];
  /** In cluster ha senso suggerire il load balancing delle code. */
  clustered?: boolean;
}

export type Severity = 'high' | 'medium' | 'low';

export interface Bottleneck {
  /** Componente da aprire (il punto che rallenta, di norma il destinatario della coda). */
  id: string;
  groupId: string;
  name: string;
  /** Tipo breve se è un processor, altrimenti `undefined` (porta, funnel…). */
  type?: string;
  score: number;
  severity: Severity;
  reasons: string[];
  suggestions: string[];
}

// --- lettura della risposta di NiFi ---------------------------------------------------------------------------

const num = (v: unknown): number => (typeof v === 'number' && isFinite(v) ? v : 0);

/** Processor e code da `/flow/process-groups/{id}/status?recursive=true`. */
export function statsFromStatus(json: any): BottleneckInput {
  const processors: ProcStat[] = [];
  const connections: ConnStat[] = [];
  const walk = (g: any) => {
    if (!g) return;
    for (const p of g.processorStatusSnapshots ?? []) {
      const x = p.processorStatusSnapshot;
      if (!x?.id) continue;
      processors.push({
        id: x.id,
        groupId: x.groupId ?? g.id ?? '',
        name: x.name ?? x.id,
        type: String(x.type ?? '').split('.').pop() ?? '',
        running: String(x.runStatus ?? '').toLowerCase() === 'running',
        activeThreads: num(x.activeThreadCount),
        tasks: num(x.taskCount ?? x.tasks),
        taskNanos: num(x.tasksDurationNanos ?? x.processingNanos),
      });
    }
    for (const c of g.connectionStatusSnapshots ?? []) {
      const x = c.connectionStatusSnapshot;
      if (!x?.id) continue;
      connections.push({
        id: x.id,
        groupId: x.groupId ?? g.id ?? '',
        name: x.name ?? '',
        sourceId: x.sourceId,
        sourceName: x.sourceName ?? '',
        destId: x.destinationId,
        destName: x.destinationName ?? '',
        queued: num(x.flowFilesQueued),
        percentUse: Math.max(num(x.percentUseCount), num(x.percentUseBytes)),
        flowFilesIn: num(x.flowFilesIn),
        flowFilesOut: num(x.flowFilesOut),
      });
    }
    for (const child of g.processGroupStatusSnapshots ?? []) walk(child.processGroupStatusSnapshot);
  };
  walk(json?.processGroupStatus?.aggregateSnapshot);
  return { processors, connections };
}

/** Serie dei flowfile in coda da `/flow/connections/{id}/status/history`. */
export function queuedHistory(json: any): number[] {
  const snaps: any[] = json?.statusHistory?.aggregateSnapshots ?? [];
  return snaps.filter((s) => s?.statusMetrics).map((s) => num(s.statusMetrics.queuedCount));
}

// --- analisi ---------------------------------------------------------------------------------------------------

/** Quanto è salita la coda lungo la serie: positivo = cresce. 0 se i punti sono troppo pochi. */
export function historyGrowth(h: number[] | undefined): number {
  if (!h || h.length < 3) return 0;
  const n = Math.max(2, Math.floor(h.length / 3));
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
  return avg(h.slice(-n)) - avg(h.slice(0, n));
}

/** Quanta parte del tempo di un thread il processor ha passato a lavorare (1 = un thread sempre occupato). */
export function utilization(p: ProcStat): number {
  return p.taskNanos / WINDOW_NANOS;
}

const severityOf = (score: number): Severity => (score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low');

/** Classifica i punti che rallentano il flusso, dal peggiore. Non include i componenti senza problemi. */
export function findBottlenecks(input: BottleneckInput): Bottleneck[] {
  const procs = new Map(input.processors.map((p) => [p.id, p]));
  const byDest = new Map<string, ConnStat[]>();
  for (const c of input.connections) byDest.set(c.destId, [...(byDest.get(c.destId) ?? []), c]);

  const out: Bottleneck[] = [];
  for (const [destId, conns] of byDest) {
    const proc = procs.get(destId);
    const reasons: string[] = [];
    const suggestions: string[] = [];
    let score = 0;
    const bump = (n: number) => (score = Math.min(100, Math.max(score, n)));

    let backlog = 0;
    for (const c of conns) {
      const label = `${c.sourceName} → ${c.destName}`;
      const growth = Math.max(c.flowFilesIn - c.flowFilesOut, historyGrowth(c.history));
      const growing = growth >= 10 && growth >= c.flowFilesIn * 0.1;
      if (c.percentUse >= 100) {
        reasons.push(`La coda ${label} è piena (back pressure attivo, ${c.queued} flowfile): ${c.sourceName} è bloccato.`);
        bump(90 + Math.min(10, c.percentUse - 100));
      } else if (c.percentUse >= 60) {
        reasons.push(`La coda ${label} è al ${Math.round(c.percentUse)}% della soglia di back pressure (${c.queued} flowfile).`);
        bump(40 + (c.percentUse - 60) * 1.25);
      } else if (growing && c.queued > 0) {
        reasons.push(`La coda ${label} cresce: ${c.flowFilesIn} entrati contro ${c.flowFilesOut} usciti.`);
        bump(30 + Math.min(20, (growth / Math.max(1, c.flowFilesIn)) * 20));
      }
      if (c.percentUse >= 60 || (growing && c.queued > 0)) backlog += c.queued;
      if (growing && c.percentUse >= 60) reasons.push(`E continua a crescere (${c.flowFilesIn} entrati, ${c.flowFilesOut} usciti).`);
    }
    if (!reasons.length) continue;

    if (proc) {
      const u = utilization(proc);
      const slots = proc.concurrentTasks ?? 1;
      const avgMs = proc.tasks > 0 ? proc.taskNanos / proc.tasks / 1e6 : 0;
      if (!proc.running) {
        reasons.push(`${proc.name} è fermo: la coda non si svuota.`);
        suggestions.push(`Avvia ${proc.name} (o controlla perché è fermo o non valido).`);
        bump(Math.max(score, 80));
      } else if (u >= 0.8 * slots) {
        reasons.push(`${proc.name} è saturo: ha lavorato per il ${Math.round((u / slots) * 100)}% del tempo${slots > 1 ? ` su ${slots} task` : ''}.`);
        suggestions.push(`Aumenta i task concorrenti di ${proc.name} (ora ${slots}): è la leva più diretta se la macchina ha CPU libera.`);
        bump(score + 15);
      } else if (avgMs >= 1000) {
        reasons.push(`I task di ${proc.name} sono lenti: ${avgMs >= 10000 ? Math.round(avgMs / 1000) + ' s' : (avgMs / 1000).toFixed(1) + ' s'} in media.`);
        suggestions.push(`Controlla cosa fa ${proc.name} per ogni flowfile (chiamate esterne, file grandi) e valuta più task concorrenti o batch più grandi.`);
        bump(score + 10);
      } else {
        reasons.push(`${proc.name} non è saturo (${Math.round((u / slots) * 100)}% del tempo): la coda si accumula per un altro motivo.`);
        suggestions.push(`Controlla la pianificazione di ${proc.name} (Run Schedule troppo lento, Run Duration, flowfile penalizzati).`);
      }
    } else {
      suggestions.push('Il destinatario non è un processor (porta o funnel): guarda cosa c\'è subito a valle.');
    }
    if (input.clustered && backlog > 0) suggestions.push('In cluster: attiva il load balancing sulla coda per distribuire i flowfile tra i nodi.');
    if (conns.some((c) => c.percentUse >= 100) && proc && proc.running && utilization(proc) < 0.5 * (proc.concurrentTasks ?? 1)) {
      suggestions.push('Il destinatario è poco carico ma la coda è piena: la soglia di back pressure potrebbe essere troppo bassa per questo flusso.');
    } else if (conns.some((c) => c.percentUse >= 100)) {
      suggestions.push('Alza la soglia di back pressure solo se il picco è passeggero: non risolve un destinatario lento in modo stabile.');
    }

    score = Math.round(score);
    out.push({
      id: destId,
      groupId: conns[0].groupId,
      name: proc?.name ?? conns[0].destName,
      type: proc?.type,
      score,
      severity: severityOf(score),
      reasons,
      suggestions,
    });
  }

  // Processor senza code in ingresso (sorgenti) che rallentano da soli: task molto lenti e saturi.
  for (const p of input.processors) {
    if (byDest.has(p.id) || !p.running) continue;
    const slots = p.concurrentTasks ?? 1;
    const u = utilization(p);
    const avgMs = p.tasks > 0 ? p.taskNanos / p.tasks / 1e6 : 0;
    const blocked = input.connections.filter((c) => c.sourceId === p.id && c.percentUse >= 100);
    if (u >= 0.8 * slots && avgMs >= 1000 && !blocked.length) {
      const score = Math.round(Math.min(60, 30 + u * 10));
      out.push({
        id: p.id,
        groupId: p.groupId,
        name: p.name,
        type: p.type,
        score,
        severity: severityOf(score),
        reasons: [`${p.name} è sempre al lavoro e i suoi task durano ${(avgMs / 1000).toFixed(1)} s in media.`],
        suggestions: [`Valuta più task concorrenti o di dividere il lavoro di ${p.name} su più processor.`],
      });
    }
  }

  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
