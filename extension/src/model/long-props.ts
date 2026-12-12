// Property di processor troppo lunghe per il prompt di nifAI: un valore enorme (un Jolt, un SQL, uno script)
// occupa il contesto dell'assistente e può farlo tagliare o rispondere male. Qui si conta, senza toccare nulla.

import type { CatalogLike } from '../nifi/catalog.ts';
import { MASK } from '../nifi/snapshot.ts';
import { walk, type FlowNode, type ProcessorNode } from './structure.ts';

/** Oltre questa lunghezza (caratteri del valore così come va nel documento) la property è segnalata. */
export const LONG_PROPERTY_CHARS = 2000;

export interface LongProperty {
  processor: string;
  property: string;
  chars: number;
}

/**
 * Le property che nel documento di nifAI risultano più lunghe di `limit`. Come nell'esportazione: i valori sensibili
 * e quelli uguali al default non escono, quindi non vengono contati.
 */
export function longProperties(
  procs: Pick<ProcessorNode, 'name' | 'ref' | 'properties'>[],
  catalog: CatalogLike,
  limit = LONG_PROPERTY_CHARS,
): LongProperty[] {
  const out: LongProperty[] = [];
  for (const p of procs) {
    const descs = catalog.processor(p.ref)?.propertyDescriptors ?? [];
    for (const [key, value] of Object.entries(p.properties)) {
      const d = descs.find((x) => x.name === key);
      if (!value || value === MASK || d?.sensitive) continue;
      if (d?.defaultValue !== undefined && d.defaultValue === value) continue;
      if (value.length > limit) out.push({ processor: p.name, property: d?.displayName ?? key, chars: value.length });
    }
  }
  return out.sort((a, b) => b.chars - a.chars);
}

/** I processor sotto un nodo (il nodo stesso se è un processor, o tutto il contenuto di un gruppo). */
export function processorsUnder(node: FlowNode): ProcessorNode[] {
  const out: ProcessorNode[] = [];
  walk([node], (n) => n.kind === 'processor' && out.push(n));
  return out;
}
