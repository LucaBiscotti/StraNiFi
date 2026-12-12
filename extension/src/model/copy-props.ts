// "Copia configurazione" in Life: le property di un processor si incollano su altri processor dello stesso tipo.
// Non si copiano le property sensibili (password, token: non escono mai dalla bozza) né quelle già uguali.

import type { CatalogLike } from '../nifi/catalog.ts';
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
