# Documentazione di StraNiFi

StraNiFi è un'estensione per Chrome ed Edge (Manifest V3) che si inserisce nell'interfaccia web di Apache NiFi e
aggiunge due strumenti alla barra dei componenti:

- **Processor X**: costruisce e modifica i flussi in tre fasi (Structure, Life, Boring stuff), poi li crea o li
  aggiorna su NiFi mostrando prima l'elenco delle operazioni.
- **Highway**: prova un processor o un tratto di flusso con flowfile di esempio, su una copia temporanea, e confronta
  il risultato con l'output atteso.

L'estensione non ha un server: parla solo con il NiFi della pagina in cui è aperta, con la sessione dell'utente.

## Documenti

| Documento | Per chi | Contenuto |
| --- | --- | --- |
| [Guida d'uso](guida-utente.md) | chi costruisce flussi | cosa fanno Processor X e Highway, passo per passo |
| [Architettura](architettura.md) | chi sviluppa | moduli, flusso dei dati, modello della bozza, sincronizzazione, motore di Highway |
| [Sviluppo e build](sviluppo.md) | chi sviluppa | ambiente, build, struttura del codice, convenzioni, come aggiungere funzioni, rilascio |
| [Sicurezza](sicurezza.md) | chi sviluppa, chi approva l'installazione | permessi, autenticazione, dati salvati, protezioni sui flussi, rischi noti |
| [Test](test.md) | chi sviluppa | i quattro livelli di test, cosa coprono, come lanciarli e come aggiungerne |

Stato delle funzioni e lavori futuri: [TODO.md](../TODO.md). Avvio rapido: [README.md](../README.md).

## In breve

| | |
| --- | --- |
| Versioni di NiFi | 1.x supportata pienamente (provata su 1.28.1); 2.x sperimentale (provata su 2.13.0) |
| Browser | Chrome ed Edge (Manifest V3); Firefox non ancora |
| Linguaggio | TypeScript, interfaccia in Preact dentro uno shadow DOM |
| Permessi del browser | solo `storage`; nessun `host_permissions`, nessun service worker |
| Dove gira | content script sulle pagine `http(s)://*/nifi/*` |
| Dati salvati | bozze e test in `chrome.storage.local`, per istanza di NiFi; zoom in `localStorage` |
| Rete | solo verso `/nifi-api` della stessa origine; l'unica pagina esterna è il Jolt playground, aperto solo su richiesta |
