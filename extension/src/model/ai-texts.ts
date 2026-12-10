// Testi scritti per l'AI che restano anche chiudendo la finestra (Processor X e Autostrade).
// Logica pura: la persistenza sta in storage.ts.

export interface AiTexts {
  /** Richiesta scritta in nifAI (Processor X). */
  request?: string;
  /** Risposta incollata in nifAI (Processor X). */
  answer?: string;
  /** "Cosa ti aspettavi" in Autostrade, per processor (chiave: id del processor). */
  expected?: Record<string, string>;
}

export const withRequest = (t: AiTexts, request: string): AiTexts => ({ ...t, request });

export const withAnswer = (t: AiTexts, answer: string): AiTexts => ({ ...t, answer });

export const withExpected = (t: AiTexts, nodeId: string, text: string): AiTexts => ({
  ...t,
  expected: { ...t.expected, [nodeId]: text },
});

/** Ripulisce quello che arriva dallo storage: forma sconosciuta = nessun testo salvato. */
export function sanitizeAiTexts(raw: unknown): AiTexts {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: AiTexts = {};
  if (typeof r.request === 'string') out.request = r.request;
  if (typeof r.answer === 'string') out.answer = r.answer;
  if (r.expected && typeof r.expected === 'object') {
    const expected: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.expected as Record<string, unknown>)) if (typeof v === 'string') expected[k] = v;
    out.expected = expected;
  }
  return out;
}
