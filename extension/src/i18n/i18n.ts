// Traduzione dell'interfaccia. Il codice è scritto in italiano; per l'inglese un dizionario (en.ts) traduce
// le frasi così come compaiono: testo esatto, oppure con segnaposto {0} {1} per le parti variabili
// (nomi, numeri). Quello che non è nel dizionario resta com'è.

import { EN } from './en.ts';

export type Lang = 'it' | 'en';

let lang: Lang = 'it';
const listeners = new Set<(l: Lang) => void>();

export const getLang = () => lang;
export function setLang(l: Lang) {
  if (l === lang) return;
  lang = l;
  for (const fn of listeners) fn(l);
}
export function onLang(fn: (l: Lang) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Pattern {
  re: RegExp;
  /** Pezzo di testo fisso più lungo: se manca, il pattern non può corrispondere (filtro veloce). */
  hint: string;
  en: string;
  /** Numero del segnaposto per ogni gruppo catturato, nell'ordine in cui compaiono in italiano. */
  order: number[];
}

const exact = new Map<string, string>();
const patterns: Pattern[] = [];
for (const [it, en] of EN) {
  if (!/\{\d+\}/.test(it)) {
    exact.set(norm(it), en);
    continue;
  }
  const parts = norm(it).split(/(\{\d+\})/);
  const order: number[] = [];
  let src = '';
  for (const p of parts) {
    const m = p.match(/^\{(\d+)\}$/);
    if (m) {
      order.push(Number(m[1]));
      src += '(.+?)';
    } else src += escapeRe(p);
  }
  const hint = parts.filter((p) => !/^\{\d+\}$/.test(p)).sort((a, b) => b.length - a.length)[0] ?? '';
  patterns.push({ re: new RegExp(`^${src}$`, 's'), hint, en, order });
}
// Prima i pattern con più testo fisso: sono i più precisi.
patterns.sort((a, b) => b.re.source.replace(/\(\.\+\?\)/g, '').length - a.re.source.replace(/\(\.\+\?\)/g, '').length);

/** Traduzione di una frase intera (senza toccare gli spazi intorno). */
function translateCore(core: string): string | undefined {
  const hit = exact.get(core);
  if (hit !== undefined) return hit;
  for (const p of patterns) {
    if (p.hint && !core.includes(p.hint)) continue;
    const m = core.match(p.re);
    if (!m) continue;
    return p.en.replace(/\{(\d+)\}/g, (_, i) => {
      const v = m[p.order.indexOf(Number(i)) + 1] ?? '';
      return translateCore(norm(v)) ?? v; // anche la parte variabile può essere una frase nota (è più corta: finisce)
    });
  }
  return undefined;
}

/** Traduce un testo nella lingua scelta (in italiano lo lascia com'è). */
export function tr(s: string): string {
  if (lang === 'it' || !s) return s;
  const core = norm(s);
  if (!core) return s;
  const out = translateCore(core);
  if (out === undefined) return s;
  return (s.match(/^\s*/)?.[0] ?? '') + out + (s.match(/\s*$/)?.[0] ?? '');
}

/** Per i messaggi su più righe (confirm, alert): riga per riga. */
export const trLines = (s: string) => (lang === 'it' ? s : s.split('\n').map(tr).join('\n'));

/** Solo per i test: quante frasi conosce il dizionario. */
export const dictionarySize = () => exact.size + patterns.length;
