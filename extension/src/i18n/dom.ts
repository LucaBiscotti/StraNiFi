// Applica la traduzione (i18n.ts) a un pezzo di DOM e lo tiene tradotto: Preact riscrive i testi in italiano,
// un MutationObserver li ritraduce. Si ricorda l'originale di ogni testo per tornare all'italiano.
// Non tocca quello che l'utente scrive o vede come dato: textarea, codice, campi mono, [data-no-tr].

import { getLang, onLang, tr } from './i18n.ts';

const ATTRS = ['title', 'placeholder', 'aria-label'];
const SKIP = 'textarea, code, pre, .mono, [data-no-tr], style, script';

/** Testo originale (italiano) e ultimo valore scritto da noi, per nodo di testo e per attributo. */
const textOrig = new WeakMap<Text, string>();
const textMine = new WeakMap<Text, string>();
const attrOrig = new WeakMap<Element, Map<string, string>>();
const attrMine = new WeakMap<Element, Map<string, string>>();

const skipped = (el: Element | null) => !!el?.closest(SKIP);

/** Scrive v nel nodo ricordandosi che l'abbiamo scritto noi (il MutationObserver poi lo ignora). */
function put(t: Text, v: string, orig: string) {
  if (v === orig) textMine.delete(t);
  else textMine.set(t, v);
  if (t.data !== v) t.data = v;
}

/** Il testo originale di un nodo: quello che c'era prima della nostra traduzione. */
const origOf = (t: Text) => (textMine.has(t) && textMine.get(t) === t.data ? (textOrig.get(t) ?? t.data) : t.data);

/** I nodi di testo di un elemento che contiene solo testo, spezzato in più nodi (JSX con valori in mezzo:
 *  `Definito nel gruppo "{x}": …`). Si traduce la frase intera, così il dizionario può usare i segnaposto. */
function textOnlyGroup(el: Element | null): Text[] | undefined {
  if (!el || el.childNodes.length < 2) return undefined;
  const out: Text[] = [];
  for (const c of Array.from(el.childNodes)) {
    if (c.nodeType !== Node.TEXT_NODE) return undefined;
    out.push(c as Text);
  }
  return out;
}

function doGroup(texts: Text[]) {
  const origs = texts.map(origOf);
  texts.forEach((t, i) => textOrig.set(t, origs[i]));
  const whole = origs.join('');
  const out = tr(whole);
  if (out !== whole) {
    // Tutta la frase nel primo nodo, gli altri vuoti.
    texts.forEach((t, i) => put(t, i === 0 ? out : '', origs[i]));
    return;
  }
  // La frase intera non è nel dizionario: pezzo per pezzo.
  texts.forEach((t, i) => put(t, tr(origs[i]), origs[i]));
}

function doText(t: Text) {
  const parent = t.parentElement;
  if (skipped(parent)) return;
  const cur = t.data;
  if (textMine.get(t) === cur) return; // l'abbiamo scritto noi
  const group = textOnlyGroup(parent);
  if (group) return doGroup(group);
  textOrig.set(t, cur);
  put(t, tr(cur), cur);
}

function doAttr(el: Element, name: string) {
  const cur = el.getAttribute(name);
  if (cur === null || skipped(el.parentElement)) return;
  const mine = attrMine.get(el) ?? new Map<string, string>();
  const orig = attrOrig.get(el) ?? new Map<string, string>();
  attrMine.set(el, mine);
  attrOrig.set(el, orig);
  if (mine.get(name) === cur) return;
  orig.set(name, cur);
  const out = tr(cur);
  if (out !== cur) {
    mine.set(name, out);
    el.setAttribute(name, out);
  } else mine.delete(name);
}

function walk(node: Node) {
  if (node.nodeType === Node.TEXT_NODE) return doText(node as Text);
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    if (el.matches(SKIP)) {
      // Il testo di un campo è di chi scrive, ma il suggerimento (placeholder) e il title sono nostri.
      if (el.matches('textarea') && !skipped(el.parentElement)) for (const a of ATTRS) if (el.hasAttribute(a)) doAttr(el, a);
      return;
    }
    for (const a of ATTRS) if (el.hasAttribute(a)) doAttr(el, a);
  }
  for (const c of Array.from(node.childNodes)) walk(c);
}

/** Rimette l'italiano dove avevamo tradotto. */
function restore(node: Node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node as Text;
    const orig = textOrig.get(t);
    if (orig !== undefined && textMine.get(t) === t.data) t.data = orig;
    textMine.delete(t);
    return;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    const mine = attrMine.get(el);
    const orig = attrOrig.get(el);
    if (mine && orig) for (const [a, v] of mine) if (el.getAttribute(a) === v && orig.has(a)) el.setAttribute(a, orig.get(a)!);
    attrMine.delete(el);
  }
  for (const c of Array.from(node.childNodes)) restore(c);
}

/** Tiene tradotto tutto quello che sta sotto root (es. lo shadow root della UI). */
export function translateTree(root: Node) {
  const obs = new MutationObserver((records) => {
    if (getLang() === 'it') return;
    for (const r of records) {
      if (r.type === 'characterData') doText(r.target as Text);
      else if (r.type === 'attributes') doAttr(r.target as Element, r.attributeName!);
      else {
        for (const n of Array.from(r.addedNodes)) walk(n);
        // Un nodo di testo aggiunto o tolto cambia la frase intera dell'elemento.
        const el = r.target.nodeType === Node.ELEMENT_NODE ? (r.target as Element) : null;
        const group = el && !skipped(el) ? textOnlyGroup(el) : undefined;
        if (group) doGroup(group);
      }
    }
  });
  obs.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  if (getLang() !== 'it') walk(root);
  onLang((l) => (l === 'it' ? restore(root) : walk(root)));
}
