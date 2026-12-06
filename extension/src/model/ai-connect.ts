// nifAI senza copia e incolla: un modello collegato (Ollama, LM Studio o un servizio interno con l'API di OpenAI)
// e i link che aprono la chat di Claude o ChatGPT con la richiesta già scritta.
// Niente chiavi a pagamento: si usa quello che c'è già (un modello locale, un servizio aziendale, il proprio abbonamento).

import { tr } from '../i18n/i18n.ts';

const fmt = (s: string, ...args: (string | number)[]) => tr(s).replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''));

export interface AiLink {
  /** Indirizzo del servizio, es. http://localhost:11434 (Ollama) o http://localhost:1234/v1 (LM Studio). */
  url: string;
  model: string;
  /** Solo per i servizi interni che la chiedono. */
  key?: string;
}

/** Indirizzo base dell'API compatibile con OpenAI: senza percorso si aggiunge /v1 (Ollama, LM Studio). */
export function apiBase(url: string): string {
  let u = url.trim().replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/, '').replace(/\/models$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  try {
    const p = new URL(u);
    if (p.pathname === '/' || p.pathname === '') return `${p.origin}/v1`;
  } catch {
    /* lo dice la richiesta */
  }
  return u;
}

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i;

/** Il browser blocca le richieste http da una pagina https, tranne verso localhost. */
export function blockedReason(url: string, pageProtocol: string): string | undefined {
  try {
    const u = new URL(apiBase(url));
    if (pageProtocol === 'https:' && u.protocol === 'http:' && !LOCAL.test(u.hostname))
      return fmt(
        'NiFi è in https e il modello è in http su "{0}": il browser blocca la richiesta. Serve un indirizzo https (o localhost).',
        u.host,
      );
  } catch {
    return fmt('Indirizzo del modello non valido: "{0}".', url);
  }
  return undefined;
}

function headers(link: AiLink): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (link.key?.trim()) h.Authorization = `Bearer ${link.key.trim()}`;
  return h;
}

/** Un errore di rete senza risposta: quasi sempre servizio spento o CORS non configurato. */
function networkError(link: AiLink, origin: string): Error {
  return new Error(
    fmt(
      'Non riesco a raggiungere "{0}". Controlla che il servizio sia acceso e che accetti richieste da {1} (per Ollama: variabile OLLAMA_ORIGINS).',
      apiBase(link.url),
      origin,
    ),
  );
}

async function call(link: AiLink, path: string, init: RequestInit, doFetch: typeof fetch, origin: string): Promise<any> {
  let res: Response;
  try {
    res = await doFetch(apiBase(link.url) + path, { ...init, headers: headers(link) });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw networkError(link, origin);
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      msg = j?.error?.message ?? j?.error ?? msg;
    } catch {
      /* testo */
    }
    if (res.status === 401 || res.status === 403) throw new Error(fmt('Il servizio rifiuta la richiesta ({0}): controlla la chiave.', res.status) + ` ${msg}`);
    if (res.status === 404 && path === '/chat/completions')
      throw new Error(fmt('Il servizio non trova il modello o l\'indirizzo ({0}): {1}', res.status, String(msg)));
    throw new Error(`${res.status}: ${msg}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(tr('Il servizio non ha risposto in JSON: è un\'API compatibile con OpenAI?'));
  }
}

/** I modelli che il servizio offre (per la tendina delle impostazioni e per provare la connessione). */
export async function listModels(link: AiLink, doFetch: typeof fetch = fetch, origin = location.origin): Promise<string[]> {
  const j = await call(link, '/models', { method: 'GET' }, doFetch, origin);
  const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  return list.map((m) => String(m?.id ?? m?.name ?? '')).filter(Boolean);
}

export interface ModelReply {
  text: string;
  /** La risposta si è fermata per lunghezza: probabilmente è incompleta. */
  truncated: boolean;
}

/** Manda la richiesta al modello collegato e restituisce il testo della risposta. */
export async function askModel(
  link: AiLink,
  prompt: string,
  { signal, doFetch = fetch, origin = location.origin }: { signal?: AbortSignal; doFetch?: typeof fetch; origin?: string } = {},
): Promise<ModelReply> {
  if (!link.model.trim()) throw new Error(tr('Manca il nome del modello nelle impostazioni.'));
  const body = { model: link.model.trim(), messages: [{ role: 'user', content: prompt }], stream: false, temperature: 0.2 };
  const j = await call(link, '/chat/completions', { method: 'POST', body: JSON.stringify(body), signal }, doFetch, origin);
  const choice = j?.choices?.[0];
  const text = choice?.message?.content;
  if (typeof text !== 'string') throw new Error(tr('Risposta del modello senza testo.'));
  return { text, truncated: choice?.finish_reason === 'length' };
}

// ---------------------------------------------------------------- chat nel browser

export interface ChatSite {
  id: 'claude' | 'chatgpt' | 'gemini';
  label: string;
  /** Pagina di una chat nuova. */
  home: string;
  /** Pagina di una chat nuova con la richiesta già scritta. */
  withText: (q: string) => string;
}

export const CHAT_SITES: ChatSite[] = [
  { id: 'claude', label: 'Claude', home: 'https://claude.ai/new', withText: (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}` },
  { id: 'chatgpt', label: 'ChatGPT', home: 'https://chatgpt.com/', withText: (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}` },
  { id: 'gemini', label: 'Gemini', home: 'https://gemini.google.com/', withText: (q) => `https://gemini.google.com/?q=${encodeURIComponent(q)}` },
];

/** Oltre questa lunghezza l'indirizzo rischia di essere rifiutato: si apre la chat vuota e si incolla dagli appunti. */
export const MAX_URL = 8000;

/** L'indirizzo da aprire e se la richiesta è già scritta lì (altrimenti va incollata). */
export function chatUrl(site: ChatSite, prompt: string): { url: string; prefilled: boolean } {
  const url = site.withText(prompt);
  return url.length <= MAX_URL ? { url, prefilled: true } : { url: site.home, prefilled: false };
}
