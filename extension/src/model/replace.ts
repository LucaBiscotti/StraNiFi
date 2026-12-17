// "Cerca e sostituisci" nelle property di tutto un process group (sottogruppi compresi), dei suoi controller
// service, dei parametri dei suoi parameter context e delle variabili (NiFi 1.x). Si può restringere la ricerca:
// gruppi esclusi (con i loro sottogruppi), solo alcuni processor, solo alcuni tipi di elementi. Ricerca e anteprima sono pure; `applyReplace` scrive su NiFi tramite il client ricevuto come parametro.
// Le property sensibili non si leggono (NiFi le maschera) e non si toccano; i componenti in esecuzione si segnalano
// e restano fuori: NiFi non permette di modificarli.

import type { NiFiApi } from '../nifi/api.ts';
import { MASK, allSnapshots, type SnapParamContext, type SnapService, type SnapVariable, type Snapshot } from '../nifi/snapshot.ts';
import { updateParameterContext, updateVariables } from './sync.ts';

export type FindKind = 'processor' | 'service' | 'parameter' | 'variable';

/** Dove cercare. Senza nulla: processor e servizi di tutto il gruppo, come prima. */
export interface ReplaceScope {
  kinds?: Partial<Record<FindKind, boolean>>;
  /** Process group esclusi: con loro anche i sottogruppi. */
  excludedGroups?: string[];
  /** Solo questi processor (vuoto = tutti quelli dei gruppi inclusi). */
  processors?: string[];
}

export const DEFAULT_KINDS: Record<FindKind, boolean> = { processor: true, service: true, parameter: false, variable: false };

export const kindOn = (scope: ReplaceScope | undefined, k: FindKind) => scope?.kinds?.[k] ?? DEFAULT_KINDS[k];

/** I gruppi in cui cercare: tutti tranne gli esclusi e quello che c'è sotto. */
export function groupsInScope(snapshot: Snapshot, excluded: string[] = []): Set<string> {
  const out = new Set<string>();
  const no = new Set(excluded);
  const walk = (s: Snapshot) => {
    if (no.has(s.groupId)) return;
    out.add(s.groupId);
    for (const c of Object.values(s.children)) walk(c);
  };
  walk(snapshot);
  return out;
}

/** Parameter context usati dai gruppi inclusi (quello del gruppo di partenza si passa a parte: la fotografia non lo ha). */
export function contextIdsInScope(snapshot: Snapshot, groups: Set<string>, rootContextId?: string): string[] {
  const ids = new Set<string>();
  if (rootContextId && groups.has(snapshot.groupId)) ids.add(rootContextId);
  for (const s of allSnapshots(snapshot))
    for (const c of s.components) if (c.kind === 'group' && groups.has(c.id) && c.settings?.parameterContext) ids.add(c.settings.parameterContext.id);
  return [...ids];
}

/** Parametri e variabili da cercare insieme alle property. */
export interface FindExtra {
  contexts?: SnapParamContext[];
  variables?: SnapVariable[];
}

export interface PropQuery {
  text: string;
  regex: boolean;
  caseSensitive: boolean;
  /** Solo il valore intero (non una parte). */
  whole?: boolean;
}

export interface PropMatch {
  componentId: string;
  groupId: string;
  /** Percorso dei gruppi ("Flusso / Sotto"). */
  where: string;
  /** parameter: componentId è il parameter context; variable: componentId è il gruppo che la definisce. */
  kind: FindKind;
  name: string;
  type: string;
  key: string;
  label: string;
  value: string;
  /** Quante volte compare nel valore. */
  count: number;
  /** Perché non si può modificare adesso (in esecuzione, servizio attivo). */
  blocked?: string;
}

export interface FindResult {
  matches: PropMatch[];
  /** Property sensibili impostate, non controllate (il valore non si vede). */
  sensitiveSkipped: number;
  error?: string;
}

/** La ricerca come espressione regolare globale; l'errore è leggibile se la regex non è valida. */
export function compileQuery(q: PropQuery): RegExp {
  const src = q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = q.whole ? `^(?:${src})$` : src;
  try {
    return new RegExp(body, q.caseSensitive ? 'g' : 'gi');
  } catch (e) {
    throw new Error(`Regex non valida: ${(e as Error).message}`);
  }
}

const short = (type: string) => type.split('.').pop() ?? type;

export function findInProperties(snapshot: Snapshot, services: SnapService[], q: PropQuery, scope?: ReplaceScope, extra: FindExtra = {}): FindResult {
  const out: FindResult = { matches: [], sensitiveSkipped: 0 };
  if (!q.text) return out;
  let re: RegExp;
  try {
    re = compileQuery(q);
  } catch (e) {
    return { ...out, error: (e as Error).message };
  }
  const where = new Map<string, string>();
  const walk = (s: Snapshot, path: string) => {
    where.set(s.groupId, path);
    for (const [id, child] of Object.entries(s.children)) walk(child, `${path} / ${child.name || id}`);
  };
  walk(snapshot, snapshot.name || 'Flusso');
  const groups = groupsInScope(snapshot, scope?.excludedGroups);
  const only = scope?.processors?.length ? new Set(scope.processors) : undefined;

  const scan = (base: Omit<PropMatch, 'key' | 'label' | 'value' | 'count'>, props: Record<string, string | null>, sensitive: string[] | undefined, labels: Record<string, string> | undefined) => {
    const secret = new Set(sensitive ?? []);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined) continue;
      if (secret.has(key) || value === MASK) {
        // Il valore non si vede (o non si deve toccare): la si conta tra quelle non controllate.
        out.sensitiveSkipped++;
        continue;
      }
      re.lastIndex = 0;
      const count = [...value.matchAll(re)].filter((m) => m[0] !== '' || q.whole).length;
      if (!count) continue;
      out.matches.push({ ...base, key, label: labels?.[key] ?? key, value, count });
    }
  };

  for (const s of kindOn(scope, 'processor') ? allSnapshots(snapshot) : [])
    for (const c of s.components) {
      if (c.kind !== 'processor' || !groups.has(s.groupId) || (only && !only.has(c.id))) continue;
      const running = c.state === 'RUNNING' || c.state === 'STARTING';
      scan(
        { componentId: c.id, groupId: s.groupId, where: where.get(s.groupId) ?? '', kind: 'processor', name: c.name, type: short(c.type), ...(running ? { blocked: 'in esecuzione: fermalo per modificarlo' } : {}) },
        c.properties,
        c.sensitive,
        c.displayNames,
      );
    }
  for (const svc of kindOn(scope, 'service') ? services : []) {
    if (!groups.has(svc.groupId)) continue;
    const active = svc.state === 'ENABLED' || svc.state === 'ENABLING';
    scan(
      { componentId: svc.id, groupId: svc.groupId, where: where.get(svc.groupId) ?? '', kind: 'service', name: svc.name, type: short(svc.type), ...(active ? { blocked: 'servizio attivo: disattivalo per modificarlo' } : {}) },
      svc.properties,
      svc.sensitive,
      svc.displayNames,
    );
  }
  for (const ctx of kindOn(scope, 'parameter') ? (extra.contexts ?? []) : []) {
    const props: Record<string, string | null> = {};
    const secret: string[] = [];
    for (const p of ctx.params) {
      // Un parametro sensibile ha un valore anche se NiFi non lo manda: si conta tra quelli non controllati.
      props[p.name] = p.sensitive ? (p.value ?? MASK) : p.value;
      if (p.sensitive) secret.push(p.name);
    }
    scan({ componentId: ctx.id, groupId: snapshot.groupId, where: `parameter context «${ctx.name}»`, kind: 'parameter', name: ctx.name, type: 'parametro' }, props, secret, undefined);
  }
  const seenVar = new Set<string>();
  for (const v of kindOn(scope, 'variable') ? (extra.variables ?? []) : []) {
    // Le variabili dei gruppi superiori o esclusi non si toccano da qui.
    if (!groups.has(v.groupId) || seenVar.has(`${v.groupId}\u0000${v.name}`)) continue;
    seenVar.add(`${v.groupId}\u0000${v.name}`);
    scan({ componentId: v.groupId, groupId: v.groupId, where: where.get(v.groupId) ?? '', kind: 'variable', name: where.get(v.groupId)?.split(' / ').pop() ?? v.groupId, type: 'variabile' }, { [v.name]: v.value }, undefined, undefined);
  }
  out.matches.sort((a, b) => a.where.localeCompare(b.where) || a.name.localeCompare(b.name) || a.label.localeCompare(b.label));
  return out;
}

export interface Replacement {
  match: PropMatch;
  after: string;
}

/** Il nuovo valore di ogni property trovata. Con la regex vale `$1`, `$2`… per i gruppi; senza, il testo è letterale. */
export function previewReplace(matches: PropMatch[], q: PropQuery, replacement: string): Replacement[] {
  const re = compileQuery(q);
  return matches
    .map((match) => {
      re.lastIndex = 0;
      const after = q.regex ? match.value.replace(re, replacement) : match.value.replace(re, () => replacement);
      return { match, after };
    })
    .filter((r) => r.after !== r.match.value);
}

/** Il valore con le parti trovate segnate, per l'anteprima: pezzi alterni [testo, trovato, testo, …]. */
export function highlight(value: string, q: PropQuery): string[] {
  let re: RegExp;
  try {
    re = compileQuery(q);
  } catch {
    return [value];
  }
  const out: string[] = [];
  let last = 0;
  for (const m of value.matchAll(re)) {
    if (m[0] === '') continue;
    out.push(value.slice(last, m.index), m[0]);
    last = m.index! + m[0].length;
  }
  out.push(value.slice(last));
  return out;
}

export interface ApplyResult {
  /** Property modificate. */
  done: number;
  failed: { name: string; error: string }[];
  /** Saltate perché bloccate o cambiate su NiFi dopo la ricerca. */
  skipped: { name: string; reason: string }[];
}

/** Scrive i nuovi valori su NiFi, un componente alla volta (tutte le sue property insieme). */
export async function applyReplace(api: Pick<NiFiApi, 'get' | 'put' | 'post' | 'delete' | 'clientId'>, items: Replacement[], onProgress?: (done: number, total: number) => void): Promise<ApplyResult> {
  const res: ApplyResult = { done: 0, failed: [], skipped: [] };
  const byComponent = new Map<string, Replacement[]>();
  for (const r of items) {
    if (r.match.blocked) {
      res.skipped.push({ name: `${r.match.name} · ${r.match.label}`, reason: r.match.blocked });
      continue;
    }
    byComponent.set(r.match.componentId, [...(byComponent.get(r.match.componentId) ?? []), r]);
  }
  let n = 0;
  for (const [id, list] of byComponent) {
    const first = list[0].match;
    if (first.kind === 'parameter' || first.kind === 'variable') {
      try {
        res.done += await applyNamed(api, first.kind, id, list, res);
      } catch (e) {
        res.failed.push({ name: first.name, error: (e as Error).message });
      }
      onProgress?.(++n, byComponent.size);
      continue;
    }
    const path = first.kind === 'processor' ? `/processors/${id}` : `/controller-services/${id}`;
    try {
      const cur = await api.get(path);
      const props: Record<string, string | null> = first.kind === 'processor' ? (cur.component?.config?.properties ?? {}) : (cur.component?.properties ?? {});
      const state = cur.component?.state;
      if (first.kind === 'processor' && (state === 'RUNNING' || state === 'STARTING')) throw new Error('in esecuzione: fermalo per modificarlo');
      if (first.kind === 'service' && (state === 'ENABLED' || state === 'ENABLING')) throw new Error('servizio attivo: disattivalo per modificarlo');
      const changes: Record<string, string> = {};
      for (const r of list) {
        // Se qualcuno l'ha cambiata dopo la ricerca non la sovrascrivo.
        if (props[r.match.key] !== r.match.value) res.skipped.push({ name: `${r.match.name} · ${r.match.label}`, reason: 'cambiata su NiFi dopo la ricerca: cerca di nuovo' });
        else changes[r.match.key] = r.after;
      }
      if (Object.keys(changes).length) {
        const revision = { ...cur.revision, clientId: api.clientId };
        const component = first.kind === 'processor' ? { id, config: { properties: changes } } : { id, properties: changes };
        await api.put(path, { revision, component });
        res.done += Object.keys(changes).length;
      }
    } catch (e) {
      res.failed.push({ name: first.name, error: (e as Error).message });
    }
    onProgress?.(++n, byComponent.size);
  }
  return res;
}

/**
 * Parametri di un contesto o variabili di un gruppo: una richiesta di aggiornamento di NiFi, che ferma e riavvia da sé
 * i componenti che li usano. Quelli cambiati su NiFi dopo la ricerca si saltano.
 */
async function applyNamed(api: Pick<NiFiApi, 'get' | 'put' | 'post' | 'delete' | 'clientId'>, kind: 'parameter' | 'variable', id: string, list: Replacement[], res: ApplyResult): Promise<number> {
  const now = new Map<string, { value: string | null; sensitive?: boolean; description?: string }>();
  if (kind === 'parameter') {
    const cur = await api.get(`/parameter-contexts/${id}`);
    for (const x of cur.component?.parameters ?? []) now.set(x.parameter.name, { value: x.parameter.value ?? null, sensitive: !!x.parameter.sensitive, description: x.parameter.description });
  } else {
    const cur = await api.get(`/process-groups/${id}/variable-registry`);
    for (const x of cur.variableRegistry?.variables ?? []) if ((x.variable.processGroupId ?? id) === id) now.set(x.variable.name, { value: x.variable.value ?? null });
  }
  const ok = list.filter((r) => {
    const same = now.get(r.match.key)?.value === r.match.value;
    if (!same) res.skipped.push({ name: `${r.match.name} · ${r.match.label}`, reason: 'cambiata su NiFi dopo la ricerca: cerca di nuovo' });
    return same;
  });
  if (!ok.length) return 0;
  if (kind === 'parameter')
    await updateParameterContext(
      api as NiFiApi,
      id,
      ok.map((r) => ({ parameter: { name: r.match.key, value: r.after, sensitive: false, description: now.get(r.match.key)?.description ?? '' } })),
    );
  else await updateVariables(api as NiFiApi, id, ok.map((r) => ({ name: r.match.key, value: r.after })));
  return ok.length;
}
