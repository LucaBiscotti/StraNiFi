# Documentazione di StraNiFi

StraNiFi è un'estensione per Chrome, Edge e Firefox (Manifest V3) che si inserisce nell'interfaccia web di Apache
NiFi e aggiunge due strumenti alla barra dei componenti:

- **Processor X**: costruisce e modifica i flussi in tre fasi (Structure, Life, Boring stuff), poi li crea o li
  aggiorna su NiFi mostrando prima l'elenco delle operazioni. La scheda **nifAI** prepara il flusso per un assistente
  AI (copia e incolla, chat di Claude, ChatGPT o Gemini aperta con la richiesta, oppure un modello locale o aziendale
  collegato) e ne carica la risposta nella bozza.
- **Autostrade** (Highway in inglese): prova un processor o un tratto di flusso con flowfile di esempio, su una copia temporanea, e confronta
  il risultato con l'output atteso.

L'estensione non ha un server: parla solo con il NiFi della pagina in cui è aperta, con la sessione dell'utente.

> Il progetto è **vibecodato**: scritto quasi per intero da un'AI (Claude, con Claude Code) sotto la guida di una
> persona, verificato con test automatici ma senza revisione umana riga per riga. Vedi il rischio R10 in
> [sicurezza.md](sicurezza.md#7-rischi-noti-e-raccomandazioni).

## Documenti

| Documento | Per chi | Contenuto |
| --- | --- | --- |
| [Guida d'uso](guida-utente.md) | chi costruisce flussi | cosa fanno Processor X e Autostrade, passo per passo |
| [Architettura](architettura.md) | chi sviluppa | moduli, flusso dei dati, modello della bozza, sincronizzazione, motore di Highway |
| [Sviluppo e build](sviluppo.md) | chi sviluppa | ambiente, build, struttura del codice, convenzioni, come aggiungere funzioni, rilascio |
| [Sicurezza](sicurezza.md) | chi sviluppa, chi approva l'installazione | permessi, autenticazione, dati salvati, protezioni sui flussi, rischi noti |
| [Test](test.md) | chi sviluppa | i livelli di test (unit, integrazione, e2e in Chrome e Firefox, inglese), cosa coprono, come lanciarli e come aggiungerne |

Stato delle funzioni e lavori futuri: [TODO.md](../TODO.md). Avvio rapido: [README.md](../README.md).

## In breve

| | |
| --- | --- |
| Versioni di NiFi | 1.x e 2.x supportate pienamente (provate su 1.28.1 e 2.13.0) |
| Browser | Chrome ed Edge (Manifest V3); Firefox ≥ 128 |
| Lingue dell'interfaccia | italiano, inglese |
| Linguaggio | TypeScript, interfaccia in Preact dentro uno shadow DOM |
| Permessi del browser | solo `storage`; nessun `host_permissions`, nessun service worker |
| Dove gira | content script sulle pagine `http(s)://*/nifi/*` |
| Dati salvati | bozze e test in `chrome.storage.local`, per istanza di NiFi; impostazioni in `chrome.storage.local`; zoom in `localStorage` |
| Rete | solo verso il NiFi della stessa origine; l'unica pagina esterna è il Jolt playground, aperto solo su richiesta; nifAI: appunti, oppure su richiesta la chat di Claude/ChatGPT/Gemini o il modello AI collegato nelle impostazioni |
