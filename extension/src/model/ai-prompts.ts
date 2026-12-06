// nifAI: richieste pronte per un processor (Life: "fatti aiutare dall'AI") e pacchetto di debug di Autostrade
// ("perché fallisce?"). Tutto passa da copia e incolla: niente parte da solo verso un servizio esterno.

import { getLang } from '../i18n/i18n.ts';
import type { PropDesc } from '../nifi/catalog.ts';
import { shortType } from '../nifi/types.ts';
import { Anonymizer, compactProps, exportAi, importAi, maskAttributes, maskSample, parseLoose, type AiCatalog, type AiState, type ImportResult } from './ai-format.ts';
import type { HwNode, HwTest, Outcome, RunResult } from './highway.ts';
import { findNode, type ProcessorNode, type StructureDraft } from './structure.ts';

const en = () => getLang() === 'en';
const block = (lang: string, text: string) => `\`\`\`${lang}\n${text.replace(/\n+$/, '')}\n\`\`\``;
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) + `\n… (${s.length - max} ${en() ? 'more characters' : 'caratteri in più'})` : s);
const looksJson = (s: string) => /^\s*[[{]/.test(s);

/** Suggerimenti per tipo: dove va la soluzione, così la risposta si può applicare. */
const HINTS: Record<string, [string, string]> = {
  JoltTransformJSON: ['la specifica va in "Jolt Specification" (come JSON vero), con "Jolt Transformation DSL" se non è "Chain"', 'the spec goes in "Jolt Specification" (as real JSON), with "Jolt Transformation DSL" if it is not "Chain"'],
  JoltTransformRecord: ['la specifica va in "Jolt Specification" (come JSON vero)', 'the spec goes in "Jolt Specification" (as real JSON)'],
  ExtractText: ['ogni attributo da estrarre è una property dinamica: nome dell\'attributo → regex Java con un gruppo di cattura', 'each attribute to extract is a dynamic property: attribute name → Java regex with one capture group'],
  EvaluateJsonPath: ['ogni campo è una property dinamica: nome → JsonPath (es. $.a.b); "Destination" flowfile-attribute o flowfile-content', 'each field is a dynamic property: name → JsonPath (e.g. $.a.b); "Destination" flowfile-attribute or flowfile-content'],
  EvaluateXPath: ['ogni campo è una property dinamica: nome → XPath', 'each field is a dynamic property: name → XPath'],
  UpdateAttribute: ['ogni attributo è una property dinamica: nome → valore o Expression Language di NiFi', 'each attribute is a dynamic property: name → value or NiFi Expression Language'],
  RouteOnAttribute: ['ogni strada è una property dinamica: nome della relationship → condizione in Expression Language di NiFi che dà true/false', 'each route is a dynamic property: relationship name → NiFi Expression Language condition returning true/false'],
  ReplaceText: ['usa "Search Value", "Replacement Value", "Replacement Strategy" ed "Evaluation Mode"', 'use "Search Value", "Replacement Value", "Replacement Strategy" and "Evaluation Mode"'],
  ExecuteScript: ['lo script va in "Script Body", con "Script Engine" Groovy; usa session.get(), session.write() e session.transfer(flowFile, REL_SUCCESS)', 'the script goes in "Script Body", with "Script Engine" Groovy; use session.get(), session.write() and session.transfer(flowFile, REL_SUCCESS)'],
  ExecuteGroovyScript: ['lo script va in "Script Body"; usa session.get(), session.write() e REL_SUCCESS / REL_FAILURE', 'the script goes in "Script Body"; use session.get(), session.write() and REL_SUCCESS / REL_FAILURE'],
};

export interface LifeAsk {
  input: string;
  expected: string;
  ask: string;
  anonymize: boolean;
}

/** Richiesta per configurare un processor dalla Life: processor nel formato compatto, esempio e risultato atteso. */
export function lifePrompt(draft: StructureDraft, node: ProcessorNode, catalog: AiCatalog, a: LifeAsk): { text: string; ai: AiState } {
  const { doc, ai } = exportAi(draft, catalog, { scope: { kind: 'processors', uids: [node.uid] }, anonymize: a.anonymize });
  const proc = doc.processors[0];
  delete proc.next;
  delete proc.relationships;
  const type = shortType(node.ref.type);
  const hint = HINTS[type]?.[en() ? 1 : 0];
  const input = a.anonymize ? maskSample(a.input) : a.input;
  const expected = a.anonymize ? maskSample(a.expected) : a.expected;
  const lines = en()
    ? [
        `Configure this Apache NiFi processor (${type}) so that${input.trim() ? ', given the sample input,' : ''} it does what I need.`,
        a.ask.trim() ? `What I need: ${a.ask.trim()}` : '',
        'Reply with a single json code block of the form {"properties": {...}}: property names as in the NiFi UI, only the ones to set or change, JSON values (e.g. a Jolt spec) as real JSON, null to reset a property to its default. Then explain the solution in two or three lines.',
        hint ? `Hint: ${hint}.` : '',
        a.anonymize ? 'The samples are masked (letters → x/X, digits → 9): the shape is real, the values are not.' : '',
        `Processor (stranifi-ai/1):\n${block('json', JSON.stringify(proc, null, 2))}`,
        input.trim() ? `Sample input (flowfile content):\n${block(looksJson(input) ? 'json' : 'text', clip(input, 6000))}` : '',
        expected.trim() ? `Expected output:\n${block(looksJson(expected) ? 'json' : 'text', clip(expected, 6000))}` : '',
      ]
    : [
        `Configura questo processor Apache NiFi (${type}) in modo che${input.trim() ? ", dato l'esempio in ingresso," : ''} faccia quello che mi serve.`,
        a.ask.trim() ? `Cosa mi serve: ${a.ask.trim()}` : '',
        'Rispondi con un solo blocco di codice json della forma {"properties": {...}}: nomi delle property come nella UI di NiFi, solo quelle da impostare o cambiare, valori JSON (es. una specifica Jolt) come JSON vero, null per riportare una property al valore predefinito. Poi spiega la soluzione in due o tre righe.',
        hint ? `Suggerimento: ${hint}.` : '',
        a.anonymize ? "Gli esempi sono mascherati (lettere → x/X, cifre → 9): la forma è vera, i valori no." : '',
        `Processor (stranifi-ai/1):\n${block('json', JSON.stringify(proc, null, 2))}`,
        input.trim() ? `Esempio in ingresso (contenuto del flowfile):\n${block(looksJson(input) ? 'json' : 'text', clip(input, 6000))}` : '',
        expected.trim() ? `Uscita attesa:\n${block(looksJson(expected) ? 'json' : 'text', clip(expected, 6000))}` : '',
      ];
  return { text: lines.filter(Boolean).join('\n\n') + '\n', ai };
}

/**
 * Risposta dell'AI per un processor: {"properties": {...}} (o il processor intero). Le property non citate restano
 * come sono; si passa dall'importazione normale, quindi con controlli e suggerimenti.
 */
export function lifeAnswer(answer: string, draft: StructureDraft, node: ProcessorNode, catalog: AiCatalog): ImportResult & { node?: ProcessorNode } {
  let obj: any;
  try {
    obj = parseLoose(answer);
  } catch (e) {
    return { errors: [(en() ? 'The answer does not contain valid JSON: ' : 'Nella risposta non c\'è JSON valido: ') + (e as Error).message], warnings: [], changes: [] };
  }
  const props = obj?.properties ?? obj?.processors?.[0]?.properties ?? (obj && typeof obj === 'object' && !Array.isArray(obj) && !obj.type && !obj.id ? obj : undefined);
  if (!props || typeof props !== 'object' || Array.isArray(props))
    return { errors: [en() ? 'The answer has no "properties" object.' : 'Nella risposta manca l\'oggetto "properties".'], warnings: [], changes: [] };
  const base = exportAi(draft, catalog, { scope: { kind: 'processors', uids: [node.uid] } });
  const proc = base.doc.processors[0];
  proc.properties = { ...(proc.properties ?? {}) };
  for (const [k, v] of Object.entries(props)) {
    // null = torna al default: nel formato compatto basta toglierla.
    const same = Object.keys(proc.properties).find((x) => x.toLowerCase() === k.toLowerCase());
    if (same) delete proc.properties[same];
    if (v !== null) proc.properties[k] = v;
  }
  const res = importAi(base.doc, { ...draft, ai: base.ai }, catalog);
  const n = res.draft ? findNode(res.draft, node.uid)?.node : undefined;
  return { ...res, node: n?.kind === 'processor' ? n : undefined };
}

// ---------------------------------------------------------------- Autostrade

export interface DebugPackInput {
  node: HwNode;
  descs?: PropDesc[];
  test: HwTest;
  result: RunResult;
  outcomes: Outcome[];
  /** Cosa ci si aspettava, scritto dall'utente. */
  expected: string;
  anonymize: boolean;
  /** Prova di un tratto di flusso (più componenti): il processor è il primo. */
  flow?: boolean;
}

/** "Perché fallisce?": processor, flowfile in ingresso, uscite, errori e risultato atteso, in un testo da incollare. */
export function debugPack(p: DebugPackInput): string {
  const anon = p.anonymize ? new Anonymizer() : undefined;
  const text = (s: string) => (p.anonymize ? maskSample(s) : s);
  const attrs = (a: Record<string, string>) => (p.anonymize ? maskAttributes(a) : a);
  const E = en();
  const proc: any = { type: shortType(p.node.type ?? ''), name: p.node.name };
  const props = compactProps(p.node.properties ?? {}, p.descs, anon);
  if (props) proc.properties = props;
  proc.relationships = p.node.rels;
  if (p.node.autoTerminated.length) proc.autoTerminated = p.node.autoTerminated;
  const out: string[] = [];
  out.push(
    E
      ? `This Apache NiFi ${p.flow ? 'flow section' : 'processor'} does not do what I expect. Explain why and how to fix it: say which properties to change and give the exact new values (as {"properties": {...}} in a json code block, names as in the NiFi UI).`
      : `Questo ${p.flow ? 'tratto di flusso' : 'processor'} Apache NiFi non fa quello che mi aspetto. Spiegami perché e come correggerlo: dimmi quali property cambiare e con quali valori esatti (come {"properties": {...}} in un blocco di codice json, nomi come nella UI di NiFi).`,
  );
  if (p.anonymize)
    out.push(E ? 'Data is masked (letters → x/X, digits → 9, hosts → HOST_n): the shape is real, the values are not.' : 'I dati sono mascherati (lettere → x/X, cifre → 9, host → HOST_n): la forma è vera, i valori no.');
  out.push(`${E ? (p.flow ? 'First processor of the section' : 'Processor') : p.flow ? 'Primo processor del tratto' : 'Processor'}:\n${block('json', JSON.stringify(proc, null, 2))}`);
  if (p.expected.trim()) out.push(`${E ? 'What I expected' : 'Cosa mi aspettavo'}: ${p.expected.trim()}`);
  const samples = p.result.samples.length ? p.result.samples : p.test.samples;
  samples.forEach((s, i) => {
    const a = Object.fromEntries(s.attributes.filter((x) => x.name.trim()).map((x) => [x.name, x.value]));
    const body = s.encoding === 'base64' ? (E ? `(binary, ${s.size ?? '?'} bytes)` : `(binario, ${s.size ?? '?'} byte)`) : clip(text(s.content), 3000);
    out.push(
      `${E ? 'Input flowfile' : 'Flowfile in ingresso'} ${i + 1}${s.copies > 1 ? ` (×${s.copies})` : ''}:` +
        (Object.keys(a).length ? `\n${E ? 'attributes' : 'attributi'}: ${JSON.stringify(attrs(a))}` : '') +
        `\n${block(looksJson(body) ? 'json' : 'text', body || (E ? '(empty)' : '(vuoto)'))}`,
    );
  });
  if (p.result.error) out.push(`${E ? 'Test error' : 'Errore del test'}: ${p.result.error}`);
  for (const ex of p.result.exits) {
    if (!ex.count) continue;
    const lines = [`${E ? 'Output' : 'Uscita'} "${ex.label}": ${ex.count} flowfile`];
    for (const f of ex.flowfiles.slice(0, 3)) {
      const a = Object.fromEntries(Object.entries(f.attributes).filter(([k]) => k !== 'uuid' && !k.startsWith('stranifi.')));
      lines.push(`${E ? 'attributes' : 'attributi'}: ${JSON.stringify(attrs(a))}`);
      if (f.content !== undefined) lines.push(block(looksJson(f.content) ? 'json' : 'text', clip(text(f.content), 2000) || (E ? '(empty)' : '(vuoto)')));
      else if (f.binary || f.base64) lines.push(E ? `(binary, ${f.size} bytes)` : `(binario, ${f.size} byte)`);
    }
    out.push(lines.join('\n'));
  }
  const empty = p.result.exits.filter((e) => !e.count).map((e) => e.label);
  if (empty.length) out.push(`${E ? 'Outputs with no flowfiles' : 'Uscite senza flowfile'}: ${empty.join(', ')}`);
  const bad = p.outcomes.filter((o) => o.ok === false);
  if (bad.length) out.push(`${E ? 'Failed checks' : 'Controlli non rispettati'}:\n${bad.map((o) => `- ${o.label}${o.detail ? ` (${o.detail})` : ''}`).join('\n')}`);
  const msgs = p.result.bulletins.filter((b) => b.level === 'ERROR' || b.level === 'WARNING');
  if (msgs.length) out.push(`${E ? 'Processor messages (bulletins)' : 'Messaggi dei processor (bulletin)'}:\n${msgs.map((b) => `- [${b.level}] ${b.source}: ${anon ? anon.value(b.message) : b.message}`).join('\n')}`);
  if (p.result.stuck.length) out.push(`${E ? 'Flowfiles stuck inside' : 'Flowfile rimasti dentro'}: ${p.result.stuck.map((s) => `${s.label} ${s.count}`).join(', ')}`);
  return out.join('\n\n') + '\n';
}
