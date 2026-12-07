// Dettagli dei tipi quando il catalogo è quello di riserva (/flow/runtime-manifest in errore).
// Per un tipo servono property, relationship e scheduling: NiFi 1.x li dà solo su un componente vero.
// - se c'è già un'istanza nel flusso (Highway), la si legge e basta;
// - altrimenti si crea un'istanza in un process group temporaneo, la si legge e il gruppo viene cancellato.
// Property e relationship dinamiche vengono dalla pagina di documentazione del componente.
// I risultati restano in chrome.storage.local, per istanza NiFi: ogni tipo si legge una volta sola
// (un nuovo NiFi o un nuovo NAR cambia la versione del bundle, quindi la chiave).

import type { NiFiApi } from './api.ts';
import {
  defKey,
  parseDocPage,
  procDefFromInstance,
  serviceDefFromInstance,
  type Catalog,
  type DocInfo,
  type ProcDef,
  type ServiceDef,
} from './catalog.ts';
import type { Snapshot } from './snapshot.ts';
import type { TypeRef } from './types.ts';

export const DETAILS_GROUP_NAME = 'StraNiFi · catalogo (temporaneo)';

export interface Details {
  procs: ProcDef[];
  svcs: ServiceDef[];
  /** Tipi che NiFi non ha permesso di leggere (es. componenti con restrizioni): restano senza dettagli. */
  failed: string[];
}

type Stored = { kind: 'p'; def: ProcDef } | { kind: 's'; def: ServiceDef };

const storeKey = () => `stranifi:typedefs:${location.origin}`;
const memory = new Map<string, Stored>();
const failed = new Set<string>();
let loaded: Promise<void> | undefined;

function loadStore(): Promise<void> {
  loaded ??= (async () => {
    try {
      const res = await chrome.storage.local.get(storeKey());
      for (const [k, v] of Object.entries((res[storeKey()] ?? {}) as Record<string, Stored>)) memory.set(k, v);
    } catch {
      /* senza storage si rilegge ogni volta */
    }
  })();
  return loaded;
}

async function saveStore() {
  try {
    await chrome.storage.local.set({ [storeKey()]: Object.fromEntries(memory) });
  } catch {
    /* non essenziale */
  }
}

/** Tipi della lista ancora senza dettagli nel catalogo (processor e controller service). */
export function pendingDefs(catalog: Catalog, refs: TypeRef[]): { procs: ProcDef[]; svcs: ServiceDef[] } {
  const procs = new Map<string, ProcDef>();
  const svcs = new Map<string, ServiceDef>();
  for (const ref of refs) {
    const p = catalog.processor(ref);
    if (p) {
      if (p.pending && !failed.has(defKey(p))) procs.set(defKey(p), p);
      continue;
    }
    const s = catalog.service(ref);
    if (s?.pending && !failed.has(defKey(s))) svcs.set(defKey(s), s);
  }
  return { procs: [...procs.values()], svcs: [...svcs.values()] };
}

/** Tutti i riferimenti a tipi (oggetti con `ref: { type }`) dentro una struttura qualsiasi, es. la bozza. */
export function collectRefs(value: unknown, out: TypeRef[] = []): TypeRef[] {
  if (Array.isArray(value)) {
    for (const v of value) collectRefs(v, out);
  } else if (value && typeof value === 'object') {
    const ref = (value as any).ref;
    if (ref && typeof ref.type === 'string') out.push({ type: ref.type, bundle: ref.bundle });
    for (const v of Object.values(value)) if (v && typeof v === 'object') collectRefs(v, out);
  }
  return out;
}

async function docInfo(api: NiFiApi, d: { type: string; bundle: { group: string; artifact: string; version: string } }): Promise<DocInfo | undefined> {
  try {
    const path = `/nifi-docs/components/${d.bundle.group}/${d.bundle.artifact}/${d.bundle.version}/${d.type}/index.html`;
    return parseDocPage(await api.textAt(path));
  } catch {
    return undefined;
  }
}

/** Una lettura alla volta: due richieste ravvicinate non creano due gruppi temporanei. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Completa i tipi indicati. `groupId` è il process group in cui creare quello temporaneo; `instances` associa
 * la chiave di un tipo (defKey) all'id di un processor già presente nel flusso, da leggere invece di crearne uno.
 */
export function loadDetails(
  api: NiFiApi,
  catalog: Catalog,
  refs: TypeRef[],
  groupId: () => Promise<string>,
  instances: Map<string, string> = new Map(),
  progress?: (done: number, total: number) => void,
): Promise<Details> {
  const run = queue.then(() => fetchDetails(api, catalog, refs, groupId, instances, progress));
  queue = run.catch(() => undefined);
  return run;
}

async function fetchDetails(
  api: NiFiApi,
  catalog: Catalog,
  refs: TypeRef[],
  groupId: () => Promise<string>,
  instances: Map<string, string>,
  progress?: (done: number, total: number) => void,
): Promise<Details> {
  await loadStore();
  const out: Details = { procs: [], svcs: [], failed: [] };
  const { procs, svcs } = pendingDefs(catalog, refs);
  const toCreate: (ProcDef | ServiceDef)[] = [];
  const total = procs.length + svcs.length;
  let done = 0;
  const tick = () => progress?.(++done, total);

  for (const p of procs) {
    const hit = memory.get(defKey(p));
    if (hit?.kind === 'p') {
      out.procs.push({ ...hit.def, shortName: p.shortName });
      tick();
      continue;
    }
    const id = instances.get(defKey(p));
    if (id) {
      try {
        const dto = (await api.get(`/processors/${id}`)).component;
        const def = procDefFromInstance(p, dto, await docInfo(api, p));
        memory.set(defKey(p), { kind: 'p', def });
        out.procs.push(def);
        tick();
        continue;
      } catch {
        /* si prova creandone uno */
      }
    }
    toCreate.push(p);
  }
  for (const s of svcs) {
    const hit = memory.get(defKey(s));
    if (hit?.kind === 's') {
      out.svcs.push({ ...hit.def, shortName: s.shortName });
      tick();
    } else toCreate.push(s);
  }

  if (toCreate.length) {
    const parent = await groupId();
    await removeLeftovers(api, parent);
    const pg = await api.post(`/process-groups/${parent}/process-groups`, {
      revision: api.revision(),
      component: { name: DETAILS_GROUP_NAME, position: { x: -20000, y: -20000 } },
    });
    const temp = pg.id as string;
    try {
      let i = 0;
      for (const d of toCreate) {
        const isProc = 'relationships' in d;
        const k = isProc ? i++ : 0;
        const component = { type: d.type, bundle: d.bundle, ...(isProc ? { position: { x: (k % 10) * 400, y: Math.floor(k / 10) * 200 } } : {}) };
        try {
          const created = await api.post(`/process-groups/${temp}/${isProc ? 'processors' : 'controller-services'}`, {
            revision: api.revision(),
            component,
          });
          const doc = await docInfo(api, d);
          if (isProc) {
            const def = procDefFromInstance(d, created.component, doc);
            memory.set(defKey(d), { kind: 'p', def });
            out.procs.push(def);
          } else {
            const def = serviceDefFromInstance(d as ServiceDef, created.component, doc);
            memory.set(defKey(d), { kind: 's', def });
            out.svcs.push(def);
          }
        } catch {
          failed.add(defKey(d));
          out.failed.push(d.type);
        }
        tick();
      }
    } finally {
      await api.deleteComponent(`/process-groups/${temp}`).catch(() => undefined);
    }
  }
  if (toCreate.length || procs.some((p) => instances.has(defKey(p)))) await saveStore();
  return out;
}

/** Gruppi temporanei rimasti da una lettura interrotta (pagina chiusa a metà). */
async function removeLeftovers(api: NiFiApi, parent: string) {
  try {
    const flow = (await api.get(`/flow/process-groups/${parent}`)).processGroupFlow.flow;
    for (const g of flow.processGroups ?? []) {
      if (g.component?.name === DETAILS_GROUP_NAME) await api.deleteComponent(`/process-groups/${g.id}`).catch(() => undefined);
    }
  } catch {
    /* non essenziale */
  }
}

// ---- Collegamento con la finestra di Processor X ----
// La finestra registra come aggiornare il suo catalogo; chi deve inserire un tipo (es. il picker di
// Structure) chiede prima i dettagli e usa il catalogo restituito.

interface DetailsContext {
  api: NiFiApi;
  groupId: () => Promise<string>;
  setCatalog: (fn: (c: Catalog) => Catalog) => void;
  onState: (state: { loading?: number; error?: string; failed?: string[] }) => void;
}

let ctx: DetailsContext | undefined;

export function bindDetails(c: DetailsContext | undefined) {
  ctx = c;
}

/** Catalogo con i dettagli dei tipi indicati (letti da NiFi se mancano). Senza catalogo di riserva: lo stesso. */
export async function withDetailsFor(catalog: Catalog, refs: TypeRef[], instances?: Map<string, string>): Promise<Catalog> {
  const c = ctx;
  if (!catalog.manifestError || !c) return catalog;
  const { procs, svcs } = pendingDefs(catalog, refs);
  if (!procs.length && !svcs.length) return catalog;
  c.onState({ loading: procs.length + svcs.length });
  try {
    const r = await loadDetails(c.api, catalog, refs, c.groupId, instances);
    c.setCatalog((cur) => cur.withDetails(r.procs, r.svcs));
    c.onState({ failed: r.failed.length ? r.failed : undefined });
    return catalog.withDetails(r.procs, r.svcs);
  } catch (e) {
    c.onState({ error: (e as Error).message });
    return catalog;
  }
}

/** Processor già presenti in una fotografia del flusso, per tipo: si leggono invece di crearne uno. */
export function instancesOf(snap: Snapshot): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (s: Snapshot) => {
    for (const c of s.components) if (c.kind === 'processor' && c.bundle && !out.has(defKey(c))) out.set(defKey(c), c.id);
    for (const child of Object.values(s.children)) visit(child);
  };
  visit(snap);
  return out;
}

/** Tipi dei processor di una fotografia del flusso. */
export function refsOf(snap: Snapshot): TypeRef[] {
  const out: TypeRef[] = [];
  const visit = (s: Snapshot) => {
    for (const c of s.components) if (c.kind === 'processor') out.push({ type: c.type, bundle: c.bundle });
    for (const child of Object.values(s.children)) visit(child);
  };
  visit(snap);
  return out;
}
