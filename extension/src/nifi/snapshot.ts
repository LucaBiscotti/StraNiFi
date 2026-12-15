// Fotografia di un process group (e dei suoi sottogruppi) in una forma semplice e indipendente dalla versione.

import { GROUP_SETTING_KEYS, type GroupSettings, type QueueSettings, type Scheduling } from '../model/structure.ts';
import type { NiFiApi } from './api.ts';
import type { Bundle, Position } from './types.ts';

/** Valore che NiFi restituisce al posto delle property sensibili già impostate. */
export const MASK = '********';

export interface SnapProcessor {
  id: string;
  kind: 'processor';
  name: string;
  type: string;
  bundle?: Bundle;
  properties: Record<string, string | null>;
  relationships: { name: string; autoTerminate: boolean }[];
  scheduling: Scheduling;
  state: string;
  position: Position;
  validationErrors: string[];
  /** Dai descrittori del componente, se NiFi li ha mandati: property sensibili e nomi visualizzati. */
  sensitive?: string[];
  displayNames?: Record<string, string>;
}

/** Property sensibili e nomi visualizzati da `config.descriptors` (o `descriptors` dei servizi). */
function descriptorInfo(descriptors: any): { sensitive?: string[]; displayNames?: Record<string, string> } {
  if (!descriptors || typeof descriptors !== 'object') return {};
  const list = Object.values(descriptors) as any[];
  return {
    sensitive: list.filter((d) => d?.sensitive).map((d) => d.name),
    displayNames: Object.fromEntries(list.filter((d) => d?.name && d.displayName && d.displayName !== d.name).map((d) => [d.name, d.displayName])),
  };
}

export interface SnapOther {
  id: string;
  kind: 'funnel' | 'input-port' | 'output-port' | 'group';
  name: string;
  position: Position;
  state?: string;
  /** Solo i process group: impostazioni del pannello "Configure". */
  settings?: GroupSettings;
}

export type SnapComponent = SnapProcessor | SnapOther;

/** Impostazioni lette da un ProcessGroupDTO di NiFi (solo i campi che NiFi ha mandato). */
export function groupSettingsOf(c: any): GroupSettings {
  const s: GroupSettings = {};
  if (!c || typeof c !== 'object') return s;
  for (const k of GROUP_SETTING_KEYS) {
    if (k === 'parameterContext') continue;
    if (c[k] !== undefined && c[k] !== null) (s as any)[k] = c[k];
  }
  if (typeof s.comments === 'string' && !s.comments) delete s.comments;
  const ctx = c.parameterContext;
  if (ctx?.id) s.parameterContext = { id: ctx.id, name: ctx.component?.name ?? ctx.id };
  // Dalla 1.12 (concurrency) NiFi conosce i parameter context: senza il campo, il gruppo non ne ha.
  else if (c.flowfileConcurrency !== undefined) s.parameterContext = null;
  return s;
}

export interface SnapEndpoint {
  id: string;
  groupId: string;
  type: string; // PROCESSOR, FUNNEL, INPUT_PORT, OUTPUT_PORT, REMOTE_*
  name?: string;
}

export interface SnapConnection {
  id: string;
  source: SnapEndpoint;
  destination: SnapEndpoint;
  rels: string[];
  bends: Position[];
  queued: number;
  settings: Required<Omit<QueueSettings, 'partitionAttribute'>> & { partitionAttribute: string };
}

export interface Snapshot {
  groupId: string;
  name: string;
  components: SnapComponent[];
  connections: SnapConnection[];
  children: Record<string, Snapshot>;
}

/** Impostazioni di una coda appena creata in NiFi. */
export const DEFAULT_QUEUE: SnapConnection['settings'] = {
  loadBalance: 'DO_NOT_LOAD_BALANCE',
  partitionAttribute: '',
  compression: 'DO_NOT_COMPRESS',
  prioritizers: [],
  objectThreshold: 10000,
  sizeThreshold: '1 GB',
  expiration: '0 sec',
};

export function parseFlow(groupId: string, name: string, flow: any): Snapshot {
  const components: SnapComponent[] = [];
  for (const e of flow.processors ?? []) {
    const c = e.component;
    if (!c) continue; // senza permessi di lettura
    components.push({
      id: c.id,
      kind: 'processor',
      name: c.name,
      type: c.type,
      bundle: c.bundle,
      properties: { ...(c.config?.properties ?? {}) },
      relationships: (c.relationships ?? []).map((r: any) => ({ name: r.name, autoTerminate: !!r.autoTerminate })),
      scheduling: {
        strategy: c.config?.schedulingStrategy ?? 'TIMER_DRIVEN',
        period: c.config?.schedulingPeriod ?? '0 sec',
        concurrentTasks: c.config?.concurrentlySchedulableTaskCount ?? 1,
      },
      state: c.state ?? 'STOPPED',
      position: c.position ?? e.position,
      validationErrors: c.validationErrors ?? [],
      ...descriptorInfo(c.config?.descriptors),
    });
  }
  for (const e of flow.funnels ?? []) components.push({ id: e.id, kind: 'funnel', name: 'Funnel', position: e.component?.position ?? e.position });
  for (const e of flow.inputPorts ?? [])
    components.push({ id: e.id, kind: 'input-port', name: e.component?.name ?? 'in', position: e.component?.position ?? e.position, state: e.component?.state });
  for (const e of flow.outputPorts ?? [])
    components.push({ id: e.id, kind: 'output-port', name: e.component?.name ?? 'out', position: e.component?.position ?? e.position, state: e.component?.state });
  for (const e of flow.processGroups ?? [])
    components.push({
      id: e.id,
      kind: 'group',
      name: e.component?.name ?? '',
      position: e.component?.position ?? e.position,
      settings: groupSettingsOf(e.component),
    });

  const connections: SnapConnection[] = [];
  for (const e of flow.connections ?? []) {
    const c = e.component;
    if (!c) continue;
    connections.push({
      id: e.id,
      source: { id: c.source.id, groupId: c.source.groupId, type: c.source.type, name: c.source.name },
      destination: { id: c.destination.id, groupId: c.destination.groupId, type: c.destination.type, name: c.destination.name },
      rels: c.selectedRelationships ?? [],
      bends: c.bends ?? [],
      queued: e.status?.aggregateSnapshot?.flowFilesQueued ?? 0,
      settings: {
        loadBalance: c.loadBalanceStrategy ?? 'DO_NOT_LOAD_BALANCE',
        partitionAttribute: c.loadBalancePartitionAttribute ?? '',
        compression: c.loadBalanceCompression ?? 'DO_NOT_COMPRESS',
        prioritizers: c.prioritizers ?? [],
        objectThreshold: c.backPressureObjectThreshold ?? 10000,
        sizeThreshold: c.backPressureDataSizeThreshold ?? '1 GB',
        expiration: c.flowFileExpiration ?? '0 sec',
      },
    });
  }
  return { groupId, name, components, connections, children: {} };
}

/** Un solo livello: il gruppo, senza leggere i sottogruppi. */
export async function fetchLevel(api: NiFiApi, groupId: string): Promise<Snapshot> {
  const pgf = (await api.get(`/flow/process-groups/${groupId}`)).processGroupFlow;
  return parseFlow(pgf.id, pgf.breadcrumb?.breadcrumb?.name ?? '', pgf.flow);
}

export async function fetchSnapshot(api: NiFiApi, groupId: string): Promise<Snapshot> {
  const res = await api.get(`/flow/process-groups/${groupId}`);
  const pgf = res.processGroupFlow;
  const snap = parseFlow(pgf.id, pgf.breadcrumb?.breadcrumb?.name ?? '', pgf.flow);
  for (const c of snap.components) if (c.kind === 'group') snap.children[c.id] = await fetchSnapshot(api, c.id);
  return snap;
}

/** Tutti i gruppi della fotografia, compreso quello di partenza. */
export function allSnapshots(snap: Snapshot): Snapshot[] {
  return [snap, ...Object.values(snap.children).flatMap(allSnapshots)];
}

// ---------------------------------------------------------------- controller service e parametri

export interface SnapService {
  id: string;
  name: string;
  type: string;
  bundle?: Bundle;
  /** Gruppo in cui è definito (può essere un antenato del gruppo letto). */
  groupId: string;
  properties: Record<string, string | null>;
  state: string; // ENABLED | DISABLED | ENABLING | DISABLING
  validationStatus: string; // VALID | INVALID | VALIDATING
  validationErrors: string[];
  /** Interfacce che implementa (per capire a quali property si può collegare). */
  apis: string[];
  referencing: { id: string; name: string; state: string; kind: string }[];
  sensitive?: string[];
  displayNames?: Record<string, string>;
}

export interface SnapParam {
  name: string;
  /** null o ******** se sensibile */
  value: string | null;
  sensitive: boolean;
  description?: string;
}

export interface SnapParamContext {
  id: string;
  name: string;
  params: SnapParam[];
}

export function parseService(e: any): SnapService {
  const c = e.component ?? {};
  return {
    id: e.id,
    name: c.name ?? '',
    type: c.type ?? '',
    bundle: c.bundle,
    groupId: c.parentGroupId ?? e.parentGroupId ?? '',
    properties: { ...(c.properties ?? {}) },
    state: c.state ?? 'DISABLED',
    validationStatus: c.validationStatus ?? 'VALID',
    validationErrors: c.validationErrors ?? [],
    apis: (c.controllerServiceApis ?? []).map((a: any) => a.type),
    referencing: (c.referencingComponents ?? []).map((r: any) => ({
      id: r.id,
      name: r.component?.name ?? '',
      state: r.component?.state ?? '',
      kind: r.component?.referenceType ?? '',
    })),
    ...descriptorInfo(c.descriptors),
  };
}

export function parseParamContext(e: any): SnapParamContext {
  const c = e.component ?? {};
  return {
    id: e.id,
    name: c.name ?? '',
    params: (c.parameters ?? []).map((x: any) => ({
      name: x.parameter.name,
      value: x.parameter.value ?? null,
      sensitive: !!x.parameter.sensitive,
      description: x.parameter.description ?? undefined,
    })),
  };
}

export interface SnapVariable {
  name: string;
  value: string | null;
  /** Gruppo in cui è definita (il gruppo letto o uno superiore). */
  groupId: string;
}

export interface BoringSnapshot {
  /** Servizi visibili dal gruppo (suoi e dei gruppi superiori). */
  services: SnapService[];
  /** Parameter context assegnato al gruppo, se c'è. */
  parameterContext?: SnapParamContext;
  /** Nomi dei gruppi superiori che definiscono servizi o variabili. */
  groupNames?: Record<string, string>;
  /** Solo NiFi 1.x: variabili visibili dal gruppo (sue e dei gruppi superiori). */
  variables?: SnapVariable[];
}

/** Variable registry di NiFi 1.x (undefined se l'istanza non lo ha, come la 2.x). */
export async function fetchVariables(api: NiFiApi, groupId: string): Promise<SnapVariable[] | undefined> {
  try {
    const r = await api.get(`/process-groups/${groupId}/variable-registry?includeAncestorGroups=true`);
    return (r.variableRegistry?.variables ?? []).map((v: any) => ({
      name: v.variable.name,
      value: v.variable.value ?? null,
      groupId: v.variable.processGroupId ?? groupId,
    }));
  } catch {
    return undefined;
  }
}

/** Servizi definiti nel gruppo e nei suoi sottogruppi (non quelli dei gruppi superiori). */
export async function fetchSubtreeServices(api: NiFiApi, groupId: string): Promise<SnapService[]> {
  const list = await api.get(`/flow/process-groups/${groupId}/controller-services?includeAncestorGroups=false&includeDescendantGroups=true`);
  return (list.controllerServices ?? []).filter((e: any) => e.component).map(parseService);
}

export async function fetchBoring(api: NiFiApi, groupId: string): Promise<BoringSnapshot> {
  const list = await api.get(`/flow/process-groups/${groupId}/controller-services?includeAncestorGroups=true&includeDescendantGroups=false`);
  const services = (list.controllerServices ?? []).filter((e: any) => e.component).map(parseService);
  const group = await api.get(`/process-groups/${groupId}`);
  const ref = group.component?.parameterContext;
  let parameterContext: SnapParamContext | undefined;
  if (ref?.id) {
    try {
      parameterContext = parseParamContext(await api.get(`/parameter-contexts/${ref.id}`));
    } catch {
      parameterContext = { id: ref.id, name: ref.component?.name ?? '?', params: [] }; // senza permessi di lettura
    }
  }
  const variables = await fetchVariables(api, groupId);
  // Nomi dei gruppi superiori, per dire da dove arriva un servizio o una variabile ereditata.
  const groupNames: Record<string, string> = {};
  for (const id of new Set([...services.map((s: SnapService) => s.groupId), ...(variables ?? []).map((v) => v.groupId)])) {
    if (!id || id === groupId) continue;
    try {
      groupNames[id] = (await api.get(`/process-groups/${id}`)).component?.name ?? id;
    } catch {
      groupNames[id] = id;
    }
  }
  return { services, parameterContext, groupNames, variables };
}

/** Parameter context che l'utente può scegliere (quelli che può leggere), in ordine di nome. */
export async function fetchParameterContexts(api: NiFiApi): Promise<{ id: string; name: string }[]> {
  const res = await api.get('/flow/parameter-contexts');
  return ((res.parameterContexts ?? []) as any[])
    .filter((c) => c.permissions?.canRead !== false && c.component?.name)
    .map((c) => ({ id: c.id as string, name: c.component.name as string }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
