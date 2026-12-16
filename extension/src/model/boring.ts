// Logica pura di Boring stuff: collegamento dei controller service, parametri, impostazioni delle code.

import type { Catalog, PropDesc, ServiceDef } from '../nifi/catalog.ts';
import type { SnapService } from '../nifi/snapshot.ts';
import { shortType } from '../nifi/types.ts';
import { isActive } from './life.ts';
import {
  newId,
  processorsInOrder,
  serviceRef,
  serviceRefUid,
  setProp,
  type PropsHolder,
  type QueueSettings,
  type ServiceNode,
  type StructureDraft,
} from './structure.ts';

// ---------------------------------------------------------------- controller service

/** Una property (di un processor o di un servizio della bozza) che vuole un controller service. */
export interface ServiceSlot {
  owner: 'processor' | 'service';
  ownerUid: string;
  ownerName: string;
  desc: PropDesc;
  /** Interfaccia richiesta, es. org.apache.nifi.serialization.RecordReaderFactory */
  api: string;
  value?: string;
}

export function serviceSlots(draft: StructureDraft, catalog: Catalog): ServiceSlot[] {
  const out: ServiceSlot[] = [];
  const add = (owner: ServiceSlot['owner'], uid: string, name: string, holder: PropsHolder, descs: PropDesc[]) => {
    for (const d of descs)
      if (d.typeProvidedByValue && (isActive(d, holder.properties, descs) || holder.properties[d.name] !== undefined))
        out.push({ owner, ownerUid: uid, ownerName: name, desc: d, api: d.typeProvidedByValue.type, value: holder.properties[d.name] });
  };
  for (const p of processorsInOrder(draft)) add('processor', p.uid, p.name, p, catalog.processor(p.ref)?.propertyDescriptors ?? []);
  for (const s of draft.services) add('service', s.uid, s.name, s, catalog.service(s.ref)?.propertyDescriptors ?? []);
  return out;
}

export type SlotTarget =
  | { kind: 'none' }
  | { kind: 'draft'; service: ServiceNode }
  | { kind: 'existing'; service: SnapService }
  | { kind: 'unknown'; id: string };

/** A cosa punta oggi una property di tipo servizio: un servizio della bozza, uno già su NiFi, niente. */
export function slotTarget(value: string | undefined, draft: StructureDraft, existing: SnapService[]): SlotTarget {
  if (!value) return { kind: 'none' };
  const uid = serviceRefUid(value);
  if (uid) {
    const s = draft.services.find((x) => x.uid === uid);
    return s ? { kind: 'draft', service: s } : { kind: 'none' };
  }
  const bound = draft.services.find((s) => draft.bindings[`svc:${s.uid}`] === value);
  if (bound) return { kind: 'draft', service: bound };
  const ex = existing.find((s) => s.id === value);
  return ex ? { kind: 'existing', service: ex } : { kind: 'unknown', id: value };
}

/** Il servizio della bozza implementa l'interfaccia? */
export function draftProvides(s: ServiceNode, api: string, catalog: Catalog): boolean {
  return !!catalog.service(s.ref)?.providedApis.some((a) => a.type === api);
}

/** Implementazione "ovvia" per ogni interfaccia: quella che sceglierebbe chiunque la prima volta. */
const PREFERRED: Record<string, string[]> = {
  RecordReaderFactory: ['JsonTreeReader'],
  RecordSetWriterFactory: ['JsonRecordSetWriter'],
  SSLContextService: ['StandardSSLContextService'],
  SSLContextProvider: ['StandardSSLContextService'],
  RestrictedSSLContextService: ['StandardRestrictedSSLContextService'],
  DBCPService: ['DBCPConnectionPool'],
  DistributedMapCacheClient: ['MapCacheClientService', 'DistributedMapCacheClientService'],
  SchemaRegistry: ['AvroSchemaRegistry'],
  KerberosUserService: ['KerberosKeytabUserService'],
  OAuth2AccessTokenProvider: ['StandardOauth2AccessTokenProvider'],
  FileResourceService: ['StandardFileResourceService'],
  AzureStorageCredentialsService_v12: ['AzureStorageCredentialsControllerService_v12'],
};

export function preferredImplementation(api: string, catalog: Catalog): ServiceDef | undefined {
  const impls = catalog.servicesProviding(api);
  for (const name of PREFERRED[shortType(api)] ?? []) {
    const hit = impls.find((s) => s.shortName === name);
    if (hit) return hit;
  }
  const plain = impls.filter((s) => !/Lookup|Scripted|Mock|Emulator/.test(s.shortName));
  return plain[0] ?? impls[0];
}

export function newServiceNode(def: ServiceDef, draft: StructureDraft): ServiceNode {
  const names = new Set(draft.services.map((s) => s.name));
  let name = def.shortName;
  for (let i = 2; names.has(name); i++) name = `${def.shortName} ${i}`;
  return { uid: newId(), name, ref: { type: def.type, bundle: def.bundle }, properties: {}, touched: [], enable: true };
}

function holderOf(draft: StructureDraft, slot: ServiceSlot): PropsHolder | undefined {
  if (slot.owner === 'service') return draft.services.find((s) => s.uid === slot.ownerUid);
  return processorsInOrder(draft).find((p) => p.uid === slot.ownerUid);
}

export function linkSlot(draft: StructureDraft, slot: Pick<ServiceSlot, 'owner' | 'ownerUid' | 'desc'>, value: string | undefined) {
  const h = holderOf(draft, slot as ServiceSlot);
  if (h) setProp(h, slot.desc.name, value);
}

export interface AutoLinkResult {
  linked: string[];
  created: string[];
  /** Property per cui ci sono più servizi adatti: deve scegliere l'utente. */
  ambiguous: string[];
}

/**
 * Collega da solo le property obbligatorie ancora vuote:
 * un solo servizio adatto (della bozza o già su NiFi) -> quello; nessuno -> ne crea uno (uno per tipo, condiviso).
 */
export function autoLink(draft: StructureDraft, catalog: Catalog, existing: SnapService[]): AutoLinkResult {
  const res: AutoLinkResult = { linked: [], created: [], ambiguous: [] };
  // I servizi nuovi possono a loro volta volerne altri: qualche giro basta.
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const slot of serviceSlots(draft, catalog)) {
      if (!slot.desc.required || slotTarget(slot.value, draft, existing).kind !== 'none') continue;
      const label = `${slot.ownerName} · ${slot.desc.displayName}`;
      const mine = draft.services.filter((s) => s.uid !== slot.ownerUid && draftProvides(s, slot.api, catalog));
      const bound = new Set(Object.values(draft.bindings));
      const theirs = existing.filter((s) => s.apis.includes(slot.api) && !bound.has(s.id));
      const candidates = mine.length + theirs.length;
      if (candidates === 1) {
        linkSlot(draft, slot, mine.length ? serviceRef(mine[0].uid) : theirs[0].id);
        res.linked.push(label);
        changed = true;
      } else if (candidates === 0) {
        const def = preferredImplementation(slot.api, catalog);
        if (!def) continue;
        const svc = newServiceNode(def, draft);
        draft.services.push(svc);
        linkSlot(draft, slot, serviceRef(svc.uid));
        res.created.push(svc.name);
        res.linked.push(label);
        changed = true;
      } else if (!res.ambiguous.includes(label)) res.ambiguous.push(label);
    }
    if (!changed) break;
  }
  return res;
}

/** Un servizio già su NiFi come nodo della bozza (property diverse dal default), legato al suo id. */
export function serviceNodeFromSnap(draft: StructureDraft, sv: SnapService, catalog: Catalog, inherited?: string): ServiceNode {
  const descs = catalog.service({ type: sv.type, bundle: sv.bundle })?.propertyDescriptors ?? [];
  const defaults = new Map(descs.map((d) => [d.name, d.defaultValue]));
  const properties: Record<string, string> = {};
  for (const [k, v] of Object.entries(sv.properties)) if (v !== null && v !== undefined && defaults.get(k) !== v) properties[k] = v;
  const node: ServiceNode = { uid: newId(), name: sv.name, ref: { type: sv.type, bundle: sv.bundle }, properties, touched: [], enable: sv.state === 'ENABLED' };
  if (inherited !== undefined) node.inherited = inherited;
  draft.bindings[`svc:${node.uid}`] = sv.id;
  return node;
}

/**
 * Copia di un servizio che esiste già su NiFi (in qualunque gruppo): un servizio nuovo della bozza, con lo stesso tipo e
 * le stesse property, tranne le sensibili (NiFi non le manda). Verrà creato nel gruppo del flusso.
 */
export function copyServiceNode(draft: StructureDraft, sv: SnapService, catalog: Catalog): ServiceNode {
  const def = catalog.service({ type: sv.type, bundle: sv.bundle });
  const descs = def?.propertyDescriptors ?? [];
  const defaults = new Map(descs.map((d) => [d.name, d.defaultValue]));
  const secret = new Set([...(sv.sensitive ?? []), ...descs.filter((d) => d.sensitive).map((d) => d.name)]);
  const properties: Record<string, string> = {};
  for (const [k, v] of Object.entries(sv.properties))
    if (v !== null && v !== undefined && defaults.get(k) !== v && !secret.has(k)) properties[k] = v;
  const names = new Set(draft.services.map((s) => s.name));
  let name = `${sv.name} (copia)`;
  for (let i = 2; names.has(name); i++) name = `${sv.name} (copia ${i})`;
  return { uid: newId(), name, ref: { type: sv.type, bundle: sv.bundle }, properties, touched: Object.keys(properties), enable: true };
}

/** Toglie dalla bozza un servizio di un gruppo superiore senza toccarlo: chi lo usava resta collegato al suo id. */
export function detachService(draft: StructureDraft, uid: string) {
  const id = draft.bindings[`svc:${uid}`];
  for (const h of [...processorsInOrder(draft), ...draft.services] as PropsHolder[])
    for (const [k, v] of Object.entries(h.properties)) if (serviceRefUid(v) === uid) h.properties[k] = id ?? '';
  draft.services = draft.services.filter((s) => s.uid !== uid);
  delete draft.bindings[`svc:${uid}`];
}

/** Toglie un servizio dalla bozza e svuota le property che lo usavano. */
export function removeService(draft: StructureDraft, uid: string) {
  const boundId = draft.bindings[`svc:${uid}`];
  const holders: PropsHolder[] = [...processorsInOrder(draft), ...draft.services];
  for (const h of holders)
    for (const [k, v] of Object.entries(h.properties)) if (serviceRefUid(v) === uid || (boundId && v === boundId)) setProp(h, k, undefined);
  draft.services = draft.services.filter((s) => s.uid !== uid);
}

/** I servizi della bozza in ordine di creazione: prima quelli da cui dipendono gli altri. */
export function servicesInDependencyOrder(services: ServiceNode[]): ServiceNode[] {
  const byUid = new Map(services.map((s) => [s.uid, s]));
  const out: ServiceNode[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (s: ServiceNode) => {
    if (state.get(s.uid)) return; // già fatto, o ciclo: si interrompe
    state.set(s.uid, 'visiting');
    for (const v of Object.values(s.properties)) {
      const dep = byUid.get(serviceRefUid(v) ?? '');
      if (dep) visit(dep);
    }
    state.set(s.uid, 'done');
    out.push(s);
  };
  services.forEach(visit);
  return out;
}

// ---------------------------------------------------------------- parametri

const PARAM_REF = /#\{([^}]+)\}/g;

/** Nome di parametro suggerito per una property: "invokehttp.remote.url". */
export function suggestParamName(ownerName: string, propName: string, taken: Iterable<string>): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '');
  const base = `${clean(ownerName)}.${clean(propName)}`;
  const used = new Set(taken);
  let name = base;
  for (let i = 2; used.has(name); i++) name = `${base}.${i}`;
  return name;
}

export const paramRef = (name: string) => `#{${name}}`;

/** Dove viene usato ogni parametro: "processor · property". */
export function paramUsages(draft: StructureDraft, catalog: Catalog): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const scan = (owner: string, holder: PropsHolder, descs: PropDesc[]) => {
    for (const [k, v] of Object.entries(holder.properties)) {
      for (const m of v.matchAll(PARAM_REF)) {
        const list = out.get(m[1]) ?? [];
        list.push(`${owner} · ${descs.find((d) => d.name === k)?.displayName ?? k}`);
        out.set(m[1], list);
      }
    }
  };
  for (const p of processorsInOrder(draft)) scan(p.name, p, catalog.processor(p.ref)?.propertyDescriptors ?? []);
  for (const s of draft.services) scan(s.name, s, catalog.service(s.ref)?.propertyDescriptors ?? []);
  return out;
}

/** Sposta il valore di una property in un parametro e la fa puntare a quello. */
export function parametrize(draft: StructureDraft, holder: PropsHolder, key: string, name: string, sensitive: boolean) {
  const value = holder.properties[key] ?? '';
  if (!draft.parameters.params.some((p) => p.name === name)) {
    draft.parameters.params.push({ name, value: sensitive ? '' : value, sensitive, touched: true });
    draft.parameters.removed = draft.parameters.removed.filter((r) => r !== name);
  }
  setProp(holder, key, paramRef(name));
}

export function removeParam(draft: StructureDraft, name: string) {
  draft.parameters.params = draft.parameters.params.filter((p) => p.name !== name);
  if (draft.bindings.params && !draft.parameters.removed.includes(name)) draft.parameters.removed.push(name);
}

// ---------------------------------------------------------------- code

export const PRIORITIZERS: { type: string; label: string }[] = [
  { type: 'org.apache.nifi.prioritizer.FirstInFirstOutPrioritizer', label: 'Primo arrivato, primo servito (FIFO)' },
  { type: 'org.apache.nifi.prioritizer.OldestFlowFileFirstPrioritizer', label: 'Prima i più vecchi' },
  { type: 'org.apache.nifi.prioritizer.NewestFlowFileFirstPrioritizer', label: 'Prima i più nuovi' },
  { type: 'org.apache.nifi.prioritizer.PriorityAttributePrioritizer', label: 'Attributo "priority"' },
];

/** Impostazioni volute per una coda: quelle generali più le eccezioni (i campi assenti non si toccano). */
export function queueFor(draft: StructureDraft, key: string): QueueSettings {
  const merged: QueueSettings = { ...draft.queues.defaults };
  for (const [k, v] of Object.entries(draft.queues.overrides[key] ?? {})) if (v !== undefined) (merged as any)[k] = v;
  if (merged.loadBalance && merged.loadBalance !== 'PARTITION_BY_ATTRIBUTE') delete merged.partitionAttribute;
  return merged;
}

/** Campi REST della connessione per queste impostazioni. */
export function queueFields(q: QueueSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (q.loadBalance !== undefined) out.loadBalanceStrategy = q.loadBalance;
  if (q.partitionAttribute !== undefined) out.loadBalancePartitionAttribute = q.partitionAttribute;
  if (q.compression !== undefined) out.loadBalanceCompression = q.compression;
  if (q.prioritizers !== undefined) out.prioritizers = q.prioritizers;
  if (q.objectThreshold !== undefined) out.backPressureObjectThreshold = q.objectThreshold;
  if (q.sizeThreshold !== undefined) out.backPressureDataSizeThreshold = q.sizeThreshold;
  if (q.expiration !== undefined) out.flowFileExpiration = q.expiration;
  return out;
}

const normSize = (s: string) => s.replace(/\s+/g, ' ').trim().toUpperCase();

/** Differenze tra impostazioni volute e attuali: [campi REST da mandare, descrizione]. */
export function queueDiff(want: QueueSettings, cur: Required<QueueSettings>): { fields: Record<string, unknown>; what: string[] } {
  const changed: QueueSettings = {};
  const what: string[] = [];
  if (want.loadBalance !== undefined && want.loadBalance !== cur.loadBalance) {
    changed.loadBalance = want.loadBalance;
    what.push(`bilanciamento ${want.loadBalance}`);
  }
  if (want.partitionAttribute !== undefined && want.partitionAttribute !== cur.partitionAttribute) {
    changed.partitionAttribute = want.partitionAttribute;
    what.push(`partizione su ${want.partitionAttribute}`);
  }
  if (want.compression !== undefined && want.compression !== cur.compression) {
    changed.compression = want.compression;
    what.push(`compressione ${want.compression}`);
  }
  if (want.prioritizers !== undefined && want.prioritizers.join() !== cur.prioritizers.join()) {
    changed.prioritizers = want.prioritizers;
    what.push(`priorità ${want.prioritizers.map(shortType).join(', ') || 'nessuna'}`);
  }
  if (want.objectThreshold !== undefined && want.objectThreshold !== cur.objectThreshold) {
    changed.objectThreshold = want.objectThreshold;
    what.push(`back pressure ${want.objectThreshold} flowfile`);
  }
  if (want.sizeThreshold !== undefined && normSize(want.sizeThreshold) !== normSize(cur.sizeThreshold)) {
    changed.sizeThreshold = want.sizeThreshold;
    what.push(`back pressure ${want.sizeThreshold}`);
  }
  if (want.expiration !== undefined && normSize(want.expiration) !== normSize(cur.expiration)) {
    changed.expiration = want.expiration;
    what.push(`scadenza ${want.expiration}`);
  }
  return { fields: queueFields(changed), what };
}
