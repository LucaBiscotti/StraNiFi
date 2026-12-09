// Chat degli assistenti AI apribili da nifAI. Senza dipendenze: lo usa anche il background dell'estensione.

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

/** Solo gli indirizzi https delle chat note (controllo del background prima di aprire una finestra). */
export function isChatUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && CHAT_SITES.some((s) => new URL(s.home).host === u.host);
  } catch {
    return false;
  }
}

