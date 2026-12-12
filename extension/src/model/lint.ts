// "Controllo del flusso": analisi statica di un process group (e dei sottogruppi) da una fotografia di NiFi.
// Segreti in chiaro, nomi di default, servizi e parametri non usati, gruppi vuoti, componenti scollegati,
// relationship senza destinazione e alcuni dei problemi che "Trova problemi" di nifAI chiede all'AI (code senza back
// pressure, failure terminate in silenzio). Logica pura: i dati arrivano già letti.

import { MASK, allSnapshots, type SnapParamContext, type SnapService, type Snapshot } from '../nifi/snapshot.ts';

export type LintSeverity = 'error' | 'warn' | 'info';
export type LintKind =
  | 'secret'
  | 'secret-param'
  | 'default-name'
  | 'unused-service'
  | 'unused-param'
  | 'empty-group'
  | 'isolated'
  | 'open-relationship'
  | 'no-backpressure'
  | 'silent-failure';

export interface LintIssue {
  kind: LintKind;
  severity: LintSeverity;
  /** Componente da mostrare sul canvas (per i parametri: il gruppo analizzato). */
  componentId: string;
  groupId: string;
  /** Percorso dei process group, dal gruppo analizzato ("Flusso / Sotto"). */
  where: string;
  name: string;
  message: string;
  hint?: string;
  /** Il componente si apre sul canvas (i servizi e i parametri no: stanno nelle impostazioni del gruppo). */
  onCanvas: boolean;
}

export interface LintInput {
  snapshot: Snapshot;
  /** Servizi definiti nel gruppo e nei sottogruppi. */
  services: SnapService[];
  /** Parameter context del gruppo analizzato. */
  parameterContext?: SnapParamContext;
}

export const LINT_KINDS: Record<LintKind, string> = {
  secret: 'Segreti in chiaro',
  'secret-param': 'Parametri da rendere sensibili',
  'default-name': 'Nomi di default',
  'unused-service': 'Controller service non usati',
  'unused-param': 'Parametri non usati',
  'empty-group': 'Process group vuoti',
  isolated: 'Componenti scollegati',
  'open-relationship': 'Relationship senza destinazione',
  'no-backpressure': 'Code senza back pressure',
  'silent-failure': 'Errori terminati in silenzio',
};

/** Nomi di property che di solito contengono un segreto. */
const SECRET_NAME = /pass(word|phrase)?\b|passwd|pwd|secret|token|api[\s._-]?key|access[\s._-]?key|private[\s._-]?key|credential|client[\s._-]?secret|signature/i;
/** …a meno che il nome dica che è un'impostazione, non il segreto (URL del token, tipo di chiave, header…). */
const NOT_SECRET = /url|uri|endpoint|strategy|type|mode|field|header[\s._-]?name|attribute|\buse\b|enabled|location|file|path|expir|timeout|ttl|length|size|provider|service|algorithm|format|prefix|suffix|regex|record/i;

/** Il valore è un segreto scritto in chiaro (non vuoto, non mascherato, non un riferimento a un parametro). */
function plainValue(v: string | null | undefined): boolean {
  if (!v || v === MASK) return false;
  const t = v.trim();
  if (!t) return false;
  if (/^#\{[^}]+\}$/.test(t)) return false; // solo un parametro
  if (/^\$\{[^}]+\}$/.test(t)) return false; // solo un attributo / variabile
  if (/^(true|false)$/i.test(t)) return false;
  if (/^[a-z]+:\/\//i.test(t)) return false; // un indirizzo
  return true;
}

export function looksSecret(name: string, displayName?: string): boolean {
  const label = displayName ?? name;
  return [name, label].some((n) => SECRET_NAME.test(n)) && !NOT_SECRET.test(label);
}

const short = (type: string) => type.split('.').pop() ?? type;
const PARAM_REF = /#\{\s*(?:'([^']+)'|([^}]+?))\s*\}/g;

export function lintFlow(input: LintInput): LintIssue[] {
  const out: LintIssue[] = [];
  const root = input.snapshot;
  const where = new Map<string, string>();
  const walk = (s: Snapshot, path: string) => {
    where.set(s.groupId, path);
    for (const [id, child] of Object.entries(s.children)) walk(child, `${path} / ${child.name || id}`);
  };
  walk(root, root.name || 'Flusso');
  const pathOf = (gid: string) => where.get(gid) ?? '';
  const usedParams = new Set<string>();
  const collectParams = (props: Record<string, string | null>) => {
    for (const v of Object.values(props)) if (v) for (const m of v.matchAll(PARAM_REF)) usedParams.add((m[1] ?? m[2]).trim());
  };

  for (const snap of allSnapshots(root)) {
    const gid = snap.groupId;
    const w = pathOf(gid);
    if (snap !== root && !snap.components.length)
      out.push({ kind: 'empty-group', severity: 'info', componentId: gid, groupId: parentOf(root, gid) ?? gid, where: w, name: snap.name, message: 'Il process group è vuoto.', hint: 'Se non serve più, eliminalo.', onCanvas: true });

    const incoming = new Map<string, number>();
    const outgoing = new Map<string, Set<string>>();
    const outCount = new Map<string, number>();
    for (const c of snap.connections) {
      incoming.set(c.destination.id, (incoming.get(c.destination.id) ?? 0) + 1);
      outCount.set(c.source.id, (outCount.get(c.source.id) ?? 0) + 1);
      const rels = outgoing.get(c.source.id) ?? new Set<string>();
      for (const r of c.rels) rels.add(r);
      outgoing.set(c.source.id, rels);
      const s = c.settings;
      if (s.objectThreshold === 0 && /^0(\.0+)?\s*[a-z]*$/i.test(String(s.sizeThreshold).trim()))
        out.push({
          kind: 'no-backpressure',
          severity: 'warn',
          componentId: c.id,
          groupId: gid,
          where: w,
          name: `${c.source.name ?? '?'} → ${c.destination.name ?? '?'}`,
          message: 'La coda non ha back pressure (0 flowfile, 0 byte): può crescere senza limiti e riempire il disco.',
          hint: 'Imposta una soglia (es. 10000 flowfile, 1 GB).',
          onCanvas: true,
        });
    }

    for (const comp of snap.components) {
      if (comp.kind === 'processor') {
        collectParams(comp.properties);
        const sensitive = comp.sensitive ? new Set(comp.sensitive) : undefined;
        if (sensitive)
          for (const [key, value] of Object.entries(comp.properties)) {
            const label = comp.displayNames?.[key] ?? key;
            if (sensitive.has(key) || !looksSecret(key, label) || !plainValue(value)) continue;
            out.push({
              kind: 'secret',
              severity: 'warn',
              componentId: comp.id,
              groupId: gid,
              where: w,
              name: comp.name,
              message: `"${label}" sembra un segreto ma non è una property sensibile: il valore si legge in chiaro (anche in template, registry e nifAI).`,
              hint: 'Mettilo in un parametro sensibile e usa il parametro nella property.',
              onCanvas: true,
            });
          }
        if (comp.name === short(comp.type))
          out.push({ kind: 'default-name', severity: 'info', componentId: comp.id, groupId: gid, where: w, name: comp.name, message: 'Ha ancora il nome di default (il tipo del processor).', hint: 'Dagli un nome che dica cosa fa: si legge meglio sul canvas, nella provenance e negli avvisi.', onCanvas: true });
        const isolated = !incoming.get(comp.id) && !outCount.get(comp.id);
        if (isolated)
          out.push({ kind: 'isolated', severity: 'warn', componentId: comp.id, groupId: gid, where: w, name: comp.name, message: 'Il processor non ha connessioni, né in ingresso né in uscita.', hint: 'Collegalo o eliminalo se è rimasto lì da una prova.', onCanvas: true });
        const used = outgoing.get(comp.id) ?? new Set<string>();
        for (const r of comp.relationships) {
          // Un processor scollegato è già segnalato: le sue relationship aperte sarebbero solo rumore.
          if (!r.autoTerminate && !used.has(r.name) && !isolated)
            out.push({
              kind: 'open-relationship',
              severity: 'error',
              componentId: comp.id,
              groupId: gid,
              where: w,
              name: comp.name,
              message: `La relationship "${r.name}" non va da nessuna parte e non è terminata: NiFi non avvia il processor.`,
              hint: 'Collegala a un componente o terminala (Auto-terminate).',
              onCanvas: true,
            });
          if (r.autoTerminate && /fail|error|invalid/i.test(r.name) && !used.has(r.name))
            out.push({
              kind: 'silent-failure',
              severity: 'info',
              componentId: comp.id,
              groupId: gid,
              where: w,
              name: comp.name,
              message: `"${r.name}" è terminata: se qualcosa va storto il flowfile sparisce senza lasciare traccia (solo un bulletin).`,
              hint: 'Mandala a un gestore degli errori (log, retry, coda da controllare).',
              onCanvas: true,
            });
        }
      } else if (comp.kind === 'funnel' && (!incoming.get(comp.id) || !outCount.get(comp.id))) {
        out.push({
          kind: 'isolated',
          severity: 'info',
          componentId: comp.id,
          groupId: gid,
          where: w,
          name: 'Funnel',
          message: !incoming.get(comp.id) && !outCount.get(comp.id) ? 'Il funnel non ha connessioni.' : !incoming.get(comp.id) ? 'Al funnel non arriva niente.' : 'Il funnel non ha uscite: i flowfile restano in coda.',
          onCanvas: true,
        });
      }
    }
  }

  for (const svc of input.services) {
    collectParams(svc.properties);
    const sensitive = svc.sensitive ? new Set(svc.sensitive) : undefined;
    if (sensitive)
      for (const [key, value] of Object.entries(svc.properties)) {
        const label = svc.displayNames?.[key] ?? key;
        if (sensitive.has(key) || !looksSecret(key, label) || !plainValue(value)) continue;
        out.push({
          kind: 'secret',
          severity: 'warn',
          componentId: svc.id,
          groupId: svc.groupId,
          where: pathOf(svc.groupId),
          name: svc.name,
          message: `Controller service: "${label}" sembra un segreto ma non è una property sensibile.`,
          hint: 'Mettilo in un parametro sensibile e usa il parametro nella property.',
          onCanvas: false,
        });
      }
    if (!svc.referencing.length)
      out.push({
        kind: 'unused-service',
        severity: 'warn',
        componentId: svc.id,
        groupId: svc.groupId,
        where: pathOf(svc.groupId),
        name: svc.name,
        message: svc.state === 'ENABLED' ? `Nessun componente usa il controller service (${short(svc.type)}), che è attivo.` : `Nessun componente usa il controller service (${short(svc.type)}).`,
        hint: 'Se non serve più, disattivalo ed eliminalo.',
        onCanvas: false,
      });
  }

  const ctx = input.parameterContext;
  if (ctx)
    for (const p of ctx.params) {
      const w = `${pathOf(root.groupId)} · ${ctx.name}`;
      if (!usedParams.has(p.name))
        out.push({
          kind: 'unused-param',
          severity: 'info',
          componentId: root.groupId,
          groupId: root.groupId,
          where: w,
          name: p.name,
          message: `Nessuna property del gruppo usa il parametro "${p.name}".`,
          hint: 'Il contesto può servire anche ad altri process group: controlla prima di eliminarlo.',
          onCanvas: false,
        });
      if (!p.sensitive && looksSecret(p.name) && plainValue(p.value))
        out.push({
          kind: 'secret-param',
          severity: 'warn',
          componentId: root.groupId,
          groupId: root.groupId,
          where: w,
          name: p.name,
          message: 'Il parametro sembra un segreto ma non è sensibile: il valore si legge in chiaro.',
          hint: 'Ricrealo come parametro sensibile (NiFi non permette di cambiare la sensibilità di un parametro esistente).',
          onCanvas: false,
        });
    }

  const rank: Record<LintSeverity, number> = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.kind.localeCompare(b.kind) || a.where.localeCompare(b.where) || a.name.localeCompare(b.name));
}

/** Gruppo che contiene il gruppo `id` (per mostrarlo sul canvas). */
function parentOf(root: Snapshot, id: string): string | undefined {
  for (const s of allSnapshots(root)) if (s.children[id]) return s.groupId;
  return undefined;
}

/** Quanti problemi per gravità (per il riepilogo). */
export function lintSummary(issues: LintIssue[]): Record<LintSeverity, number> {
  const out: Record<LintSeverity, number> = { error: 0, warn: 0, info: 0 };
  for (const i of issues) out[i.severity]++;
  return out;
}
