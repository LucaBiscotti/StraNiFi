// "Copia configurazione" in Life: le property di un processor si incollano su altri processor dello stesso tipo.
// Non si copiano le property sensibili (password, token: non escono mai dalla bozza) né quelle già uguali.

import type { CatalogLike } from '../nifi/catalog.ts';
import type { Bundle } from '../nifi/types.ts';
import { findNode, processorsInOrder, setProp, type ProcessorNode, type StructureDraft } from './structure.ts';

export interface CopyKey {
  key: string;
  value: string;
  /** Sensibile: non si copia (la UI la mostra disabilitata). */
  sensitive: boolean;
  /** Il processor di destinazione ha già lo stesso valore (non si copia). */
  same: boolean;
}

const sameType = (a: ProcessorNode, b: ProcessorNode) =>
  a.ref.type === b.ref.type && JSON.stringify(a.ref.bundle ?? null) === JSON.stringify(b.ref.bundle ?? null);

/** Processor della bozza dello stesso tipo del sorgente (escluso il sorgente stesso). */
export function sameTypeTargets(draft: StructureDraft, src: ProcessorNode): ProcessorNode[] {
  return processorsInOrder(draft).filter((p) => p.uid !== src.uid && sameType(p, src));
}

/** Le property impostate sul sorgente, con l'indicazione di quali si possono copiare sul destinatario. */
export function copyKeys(src: ProcessorNode, target: ProcessorNode | undefined, catalog: CatalogLike): CopyKey[] {
  const descs = catalog.processor(src.ref)?.propertyDescriptors ?? [];
  return Object.entries(src.properties).map(([key, value]) => ({
    key,
    value,
    sensitive: !!descs.find((d) => d.name === key)?.sensitive,
    same: target !== undefined && target.properties[key] === value,
  }));
}

/**
 * Copia le property `keys` del sorgente sui `targetUids` (solo dello stesso tipo, solo non sensibili, solo dove il valore
 * cambia). Modifica la bozza passata: va chiamata dentro `update(fn)`. Ritorna quante property sono state scritte.
 */
export function copyProps(
  draft: StructureDraft,
  catalog: CatalogLike,
  srcUid: string,
  targetUids: string[],
  keys: string[],
): number {
  const src = findNode(draft, srcUid)?.node;
  if (!src || src.kind !== 'processor') return 0;
  const descs = catalog.processor(src.ref)?.propertyDescriptors ?? [];
  let written = 0;
  for (const uid of targetUids) {
    const target = findNode(draft, uid)?.node;
    if (!target || target.kind !== 'processor' || target.uid === src.uid || !sameType(target, src)) continue;
    for (const key of keys) {
      const value = src.properties[key];
      if (value === undefined || descs.find((d) => d.name === key)?.sensitive || target.properties[key] === value) continue;
      setProp(target, key, value);
      written++;
    }
  }
  return written;
}

// ---- Copia da un processor che esiste già su NiFi (in qualunque process group) ----

/** Un processor del flusso su NiFi, come lo dà lo stato ricorsivo (senza configurazione). */
export interface NifiProcRef {
  id: string;
  name: string;
  /** Nome breve del tipo (es. "UpdateAttribute"). */
  type: string;
  /** Nomi dei process group dalla radice (esclusa) a quello del processor. */
  path: string[];
}

/** I processor di `/flow/process-groups/root/status?recursive=true`, con il percorso dei gruppi. */
export function procsOfStatus(status: any): NifiProcRef[] {
  const out: NifiProcRef[] = [];
  const walk = (g: any, path: string[]) => {
    if (!g) return;
    for (const p of g.processorStatusSnapshots ?? []) {
      const s = p.processorStatusSnapshot ?? p;
      if (s?.id) out.push({ id: s.id, name: s.name ?? '', type: s.type ?? '', path });
    }
    for (const c of g.processGroupStatusSnapshots ?? []) {
      const s = c.processGroupStatusSnapshot ?? c;
      walk(s, [...path, s?.name ?? '']);
    }
  };
  walk(status?.processGroupStatus?.aggregateSnapshot, []);
  return out;
}

/** Percorso (nomi dei gruppi dalla radice esclusa) di ogni process group, dallo stato ricorsivo. */
export function groupPathsOfStatus(status: any): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const walk = (g: any, path: string[]) => {
    if (!g) return;
    if (g.id) out[g.id] = path;
    for (const c of g.processGroupStatusSnapshots ?? []) {
      const s = c.processGroupStatusSnapshot ?? c;
      walk(s, [...path, s?.name ?? '']);
    }
  };
  walk(status?.processGroupStatus?.aggregateSnapshot, []);
  return out;
}

/** La configurazione di un processor letta da `/processors/{id}`. */
export interface NifiProc {
  id: string;
  name: string;
  type: string;
  bundle?: Bundle;
  /** Relationship del processor (anche quelle dinamiche, es. di RouteOnAttribute). */
  relationships: string[];
  /** null = non impostata (vale il default). */
  properties: Record<string, string | null>;
  /** Property sensibili secondo NiFi (il valore arriva mascherato). */
  sensitive: string[];
  scheduling: { strategy: string; period: string; concurrentTasks: number };
}

export function nifiProcOf(entity: any): NifiProc | undefined {
  const c = entity?.component;
  if (!c) return undefined; // senza permessi di lettura
  const descs = c.config?.descriptors ?? {};
  return {
    id: c.id,
    name: c.name ?? '',
    type: c.type ?? '',
    bundle: c.bundle,
    relationships: (c.relationships ?? []).map((r: any) => r.name),
    properties: { ...(c.config?.properties ?? {}) },
    sensitive: Object.keys(descs).filter((k) => descs[k]?.sensitive),
    scheduling: {
      strategy: c.config?.schedulingStrategy ?? 'TIMER_DRIVEN',
      period: c.config?.schedulingPeriod ?? '0 sec',
      concurrentTasks: c.config?.concurrentlySchedulableTaskCount ?? 1,
    },
  };
}

/**
 * Le property del processor su NiFi confrontate con il processor della bozza: `value` undefined = default di NiFi
 * (copiarla toglie il valore dalla bozza). Elenca solo quelle che hanno un valore da una delle due parti.
 */
export function nifiCopyKeys(src: NifiProc, target: ProcessorNode, catalog: CatalogLike): (Omit<CopyKey, 'value'> & { value?: string })[] {
  const descs = catalog.processor(target.ref)?.propertyDescriptors ?? [];
  const def = (k: string) => descs.find((d) => d.name === k)?.defaultValue;
  const keys = [...new Set([...Object.keys(src.properties), ...Object.keys(target.properties)])];
  return keys
    .map((key) => {
      const raw = src.properties[key];
      const value = raw === null || raw === undefined || raw === def(key) ? undefined : raw;
      const sensitive = src.sensitive.includes(key) || !!descs.find((d) => d.name === key)?.sensitive;
      return { key, value, sensitive, same: (target.properties[key] ?? undefined) === value };
    })
    .filter((k) => k.value !== undefined || target.properties[k.key] !== undefined);
}

/**
 * Copia sul processor della bozza le property `keys` del processor su NiFi (non le sensibili: NiFi le manda mascherate)
 * e, se richiesto, scheduling e concorrenza. Va chiamata dentro `update(fn)`. Ritorna quante cose ha cambiato.
 */
export function copyFromNifi(target: ProcessorNode, src: NifiProc, catalog: CatalogLike, keys: string[], scheduling: boolean): number {
  let written = 0;
  for (const k of nifiCopyKeys(src, target, catalog)) {
    if (!keys.includes(k.key) || k.sensitive || k.same) continue;
    setProp(target, k.key, k.value);
    written++;
  }
  if (scheduling) {
    const cur = target.scheduling;
    const s = src.scheduling;
    if (!cur || cur.strategy !== s.strategy || cur.period !== s.period || cur.concurrentTasks !== s.concurrentTasks) {
      target.scheduling = { ...s };
      target.schedulingTouched = true;
      written++;
    }
  }
  return written;
}

/**
 * Structure, "Copia da un processor su NiFi": il nuovo processor della bozza prende tutto dal processor su NiFi
 * (property non sensibili, scheduling e relationship dinamiche). Ritorna quante cose ha impostato.
 */
export function copyAllFromNifi(target: ProcessorNode, src: NifiProc, catalog: CatalogLike): number {
  const base = new Set((catalog.processor(target.ref)?.relationships ?? []).map((r) => r.name));
  target.extraRels = src.relationships.filter((r) => !base.has(r));
  const keys = nifiCopyKeys(src, target, catalog).map((k) => k.key);
  return copyFromNifi(target, src, catalog, keys, true);
}
