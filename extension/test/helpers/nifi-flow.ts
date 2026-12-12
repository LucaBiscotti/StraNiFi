// Pezzi di risposta di NiFi (`/flow/process-groups/{id}`, controller service, parameter context) per i test che
// partono da una fotografia (`parseFlow`): linter, cerca e sostituisci, confronto.

import { parseFlow, parseParamContext, parseService, type Snapshot } from '../../src/nifi/snapshot.ts';

export interface ProcOpts {
  state?: string;
  rels?: { name: string; autoTerminate?: boolean }[];
  sensitive?: string[];
  displayNames?: Record<string, string>;
  period?: string;
}

export function proc(id: string, name: string, type: string, properties: Record<string, string | null> = {}, o: ProcOpts = {}) {
  const descriptors: Record<string, unknown> = {};
  for (const key of Object.keys(properties)) descriptors[key] = { name: key, displayName: o.displayNames?.[key] ?? key, sensitive: !!o.sensitive?.includes(key) };
  return {
    id,
    component: {
      id,
      name,
      type: `org.apache.nifi.processors.standard.${type}`,
      state: o.state ?? 'STOPPED',
      position: { x: 0, y: 0 },
      config: { properties, descriptors, schedulingPeriod: o.period ?? '0 sec', schedulingStrategy: 'TIMER_DRIVEN', concurrentlySchedulableTaskCount: 1 },
      relationships: (o.rels ?? [{ name: 'success' }]).map((r) => ({ name: r.name, autoTerminate: !!r.autoTerminate })),
      validationErrors: [],
    },
  };
}

export function conn(id: string, from: { id: string; name?: string }, to: { id: string; name?: string }, rels: string[], groupId: string, o: { objectThreshold?: number; sizeThreshold?: string; type?: string } = {}) {
  return {
    id,
    component: {
      id,
      source: { id: from.id, groupId, type: 'PROCESSOR', name: from.name },
      destination: { id: to.id, groupId, type: o.type ?? 'PROCESSOR', name: to.name },
      selectedRelationships: rels,
      bends: [],
      backPressureObjectThreshold: o.objectThreshold ?? 10000,
      backPressureDataSizeThreshold: o.sizeThreshold ?? '1 GB',
    },
  };
}

export const group = (id: string, name: string) => ({ id, component: { id, name, position: { x: 0, y: 0 } } });
export const funnel = (id: string) => ({ id, component: { id, position: { x: 0, y: 0 } } });

export function snap(groupId: string, name: string, flow: Record<string, unknown[]>, children: Snapshot[] = []): Snapshot {
  const s = parseFlow(groupId, name, flow);
  for (const c of children) s.children[c.groupId] = c;
  return s;
}

export function service(id: string, name: string, groupId: string, properties: Record<string, string | null>, o: { sensitive?: string[]; referencing?: string[]; state?: string } = {}) {
  const descriptors: Record<string, unknown> = {};
  for (const key of Object.keys(properties)) descriptors[key] = { name: key, displayName: key, sensitive: !!o.sensitive?.includes(key) };
  return parseService({
    id,
    component: {
      name,
      type: 'org.apache.nifi.dbcp.DBCPConnectionPool',
      parentGroupId: groupId,
      properties,
      descriptors,
      state: o.state ?? 'DISABLED',
      referencingComponents: (o.referencing ?? []).map((r) => ({ id: r, component: { name: r, state: 'STOPPED', referenceType: 'Processor' } })),
    },
  });
}

export function paramContext(id: string, name: string, params: { name: string; value: string | null; sensitive?: boolean }[]) {
  return parseParamContext({ id, component: { name, parameters: params.map((p) => ({ parameter: { name: p.name, value: p.value, sensitive: !!p.sensitive } })) } });
}
