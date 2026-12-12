// "Rinomina in blocco": prefisso, suffisso o sostituzione regex sui nomi dei processor scelti. Funzione pura: calcola
// l'anteprima (prima/dopo) e segnala i nomi che finirebbero uguali ad altri processor del flusso.

export type RenameOp = { kind: 'prefix'; text: string } | { kind: 'suffix'; text: string } | { kind: 'regex'; pattern: string; replacement: string };

export interface RenameItem {
  uid: string;
  before: string;
  after: string;
  changed: boolean;
  /** Il nome nuovo coincide con quello di un altro processor del flusso (o di un altro selezionato). */
  duplicate: boolean;
  /** Nome vuoto dopo la rinomina: non si applica. */
  empty: boolean;
}

export interface RenamePreview {
  items: RenameItem[];
  /** Errore della regola (es. regex non valida): in quel caso gli item sono vuoti. */
  error?: string;
  /** Quanti dei selezionati hanno un duplicato. */
  duplicates: number;
  /** Si può applicare: nessun errore, nessun duplicato, nessun nome vuoto e almeno un cambio. */
  canApply: boolean;
}

/** Nuovo nome di un singolo processor. Lancia errore se la regex non è valida. */
export function renameOne(name: string, op: RenameOp): string {
  switch (op.kind) {
    case 'prefix':
      return op.text + name;
    case 'suffix':
      return name + op.text;
    case 'regex':
      return name.replace(new RegExp(op.pattern, 'g'), op.replacement);
  }
}

/**
 * Anteprima per i processor `selected` (uid) dentro `all` (tutti i processor del flusso, con il nome attuale).
 * I duplicati si contano sul flusso intero: un nome nuovo uguale a uno di un processor non selezionato è un duplicato.
 */
export function previewRename(all: { uid: string; name: string }[], selected: Set<string>, op: RenameOp): RenamePreview {
  let next: Map<string, string>;
  try {
    next = new Map(all.filter((p) => selected.has(p.uid)).map((p) => [p.uid, renameOne(p.name, op)]));
  } catch (e) {
    return { items: [], error: `Espressione regolare non valida: ${(e as Error).message}`, duplicates: 0, canApply: false };
  }
  // Nomi finali di tutto il flusso: quelli rinominati e quelli che restano.
  const finalCount = new Map<string, number>();
  for (const p of all) {
    const name = next.get(p.uid) ?? p.name;
    finalCount.set(name, (finalCount.get(name) ?? 0) + 1);
  }
  const items: RenameItem[] = all
    .filter((p) => selected.has(p.uid))
    .map((p) => {
      const after = next.get(p.uid)!;
      return {
        uid: p.uid,
        before: p.name,
        after,
        changed: after !== p.name,
        // Solo i nomi toccati dalla rinomina: i duplicati che c'erano già non bloccano l'operazione.
        duplicate: after !== p.name && (finalCount.get(after) ?? 0) > 1,
        empty: after.trim() === '',
      };
    });
  const duplicates = items.filter((i) => i.duplicate).length;
  const canApply = items.some((i) => i.changed) && !duplicates && !items.some((i) => i.empty);
  return { items, duplicates, canApply };
}
