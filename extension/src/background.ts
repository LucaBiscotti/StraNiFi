// Background dell'estensione: una sola funzione. Da una finestra in incognito apre la chat di un assistente AI
// in una finestra normale (dove l'utente è collegato al suo account). Accetta solo gli indirizzi delle chat note.

import { isChatUrl } from './model/chat-sites.ts';

chrome.runtime.onMessage.addListener((msg: any, _sender, reply) => {
  if (msg?.type !== 'stranifi:open-chat-window') return;
  if (typeof msg.url !== 'string' || !isChatUrl(msg.url)) {
    reply({ ok: false, error: 'Indirizzo non ammesso.' });
    return;
  }
  chrome.windows.create({ url: msg.url, incognito: false, focused: true }).then(
    () => reply({ ok: true }),
    (e: unknown) => reply({ ok: false, error: String((e as Error)?.message ?? e) }),
  );
  return true; // risposta asincrona
});
