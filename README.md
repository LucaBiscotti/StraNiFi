# StraNiFi

> **Progetto vibecodato.** StraNiFi è stato scritto quasi per intero da un'AI (Claude, tramite Claude Code) seguendo
> le indicazioni e le prove di una persona: il codice non è stato rivisto riga per riga da uno sviluppatore. È coperto da
> test automatici (unitari, di integrazione su NiFi vero e end-to-end nel browser), ma usalo con prudenza, prima su
> un'istanza di prova e non in produzione.
>
> *This project was vibe-coded: it was written almost entirely by an AI (Claude, via Claude Code) under a person's
> direction. It has automated tests, but no line-by-line human review: try it on a test NiFi instance first.*

Estensione browser (Chrome, Edge, Firefox) per Apache NiFi 1.x e 2.x che ne semplifica l'uso. L'interfaccia è in
italiano o in inglese (⚙ → Lingua / Language).

- **Processor X**: creazione guidata dei flussi in tre fasi, più nifAI
  - *Structure*: catena di processor allineata in automatico, placeholder `+`, gestione delle relationship (failure, retry, unmatched…), diramazioni e process group con porte gestite (anche più porte di ingresso e di uscita). I gestori degli errori possono avere più tappe (es. UpdateAttribute → PutDatabaseRecord), ognuna con un componente per tutti, uno per processor o uno per gruppo di processor.
  - *Life*: properties e scheduling di ogni processor, con editor semplificati (RouteOnAttribute senza EL, UpdateAttribute, EvaluateJsonPath, ExtractText, JoltTransformJSON con prova della spec dentro StraNiFi) e le funzioni dell'Expression Language consultabili e cercabili, da inserire nel campo con un clic.
  - *Boring stuff*: controller service (del flusso, dei gruppi superiori e del controller), parametri, variabili (NiFi 1.x), schemi Avro da payload di esempio, strategie delle code.
  - *nifAI*: il flusso in un formato compatto per un assistente AI qualsiasi (circa il 90% più corto del JSON di NiFi), con richieste pronte e anonimizzazione facoltativa; la risposta incollata viene controllata (errori con suggerimenti, elenco delle modifiche) e caricata nella bozza. Anche in Life ("Fatti aiutare dall'AI" su un processor) e in Autostrade ("Chiedi all'AI perché non va"). Niente abbonamenti in più: si copia e incolla nella chat che si ha già, si apre Claude, ChatGPT o Gemini con la richiesta già scritta, oppure si collega un modello locale o aziendale (Ollama, LM Studio, servizi compatibili con l'API di OpenAI) che risponde da solo.
- **Autostrade** (Highway in inglese): test di un singolo processor con input simulato, oppure di un tratto di flusso (inizio, fine, esclusioni, numero di flowfile), con output atteso preimpostato e suite di test da rilanciare insieme.

Processor X modifica anche i flussi che esistono già: seleziona sul canvas un process group (o alcuni componenti, o
niente per il gruppo aperto) e premi **Importa dal canvas**. Da lì cambi struttura e property, e **Applica modifiche**
mostra l'elenco delle operazioni prima di eseguirle. Tocca solo quello che è nella bozza; i componenti spostati in un
altro process group non vengono ricreati.

Autostrade lavora sul process group aperto e non tocca il flusso vero. Copia i componenti da provare in un process group
temporaneo, dentro quello originale (così vedono gli stessi controller service e parametri). Lì manda i flowfile di
esempio e cattura quello che esce. Alla fine il gruppo temporaneo viene cancellato. I processor però girano davvero:
quelli che scrivono su sistemi esterni (Put*, Publish*, InvokeHTTP…) lo fanno anche durante il test, e Autostrade chiede
conferma prima di partire.

Documentazione completa (guida d'uso, architettura, sviluppo, sicurezza, test): [docs/](docs/README.md).
Stato e prossimi passi: [TODO.md](TODO.md).

## Installare l'estensione

```powershell
cd extension
npm install
npm run build               # crea extension/dist (Chrome/Edge) e extension/dist-firefox
npm run package             # facoltativo: zip pronti in extension/release/
```

**Chrome / Edge**

1. Apri `chrome://extensions` (o `edge://extensions`) e attiva **Modalità sviluppatore**.
2. **Carica estensione non pacchettizzata** → scegli la cartella `extension/dist`.

**Firefox** (128 o successivo)

1. Apri `about:debugging#/runtime/this-firefox`.
2. **Carica componente aggiuntivo temporaneo** → scegli `extension/dist-firefox/manifest.json`.
   Un'estensione temporanea resta caricata fino alla chiusura di Firefox.

Poi apri NiFi (qualsiasi indirizzo che finisca in `/nifi/`) e fai login: nella barra dei componenti compaiono
**X** (Processor X) e **Autostrade** (Highway con l'interfaccia in inglese). L'estensione riconosce da sola la versione di NiFi; 1.x e 2.x sono supportate entrambe.

Dopo una modifica al codice: `npm run build` e il tasto ↻ sulla scheda dell'estensione, poi ricarica la pagina di NiFi.
Durante lo sviluppo `npm run watch` ricompila a ogni salvataggio.

## Test

```powershell
cd extension
npm test                       # modello, impaginazione, Jolt, traduzioni: senza NiFi
npm run typecheck
npm run test:nifi -- 9443      # su NiFi vero (8443 per la 2.x): crea "StraNiFi demo", lo reimporta, lo modifica, blocchi e rollback, servizi, parametri, variabili, code
npm run test:highway -- 9443   # Highway su NiFi vero: SINGLE, sorgente, FLOW con esclusioni e servizi, pulizia
npm run test:jolt -- 9443      # il motore Jolt di StraNiFi confrontato con quello di NiFi
npm run test:e2e -- 9443       # Chrome + estensione su NiFi 1.x; screenshot in test-results/
npm run test:e2e2 -- 8443      # Chrome + estensione su NiFi 2.x
npm run test:firefox -- 8443   # Firefox + estensione (9443 o 8443)
npm run test:i18n -- 9443      # interfaccia in inglese: segnala i testi rimasti in italiano
npm run test:editors -- 9443   # editor di Life (RouteOnAttribute, UpdateAttribute, funzioni EL) e rami di Structure
```

Dettagli in [docs/test.md](docs/test.md).

## Ambiente di sviluppo: NiFi locale (Docker)

Requisiti: Docker Desktop avviato.

```powershell
copy .env.example .env      # poi imposta NIFI_PASSWORD (almeno 12 caratteri)
docker compose up -d        # primo avvio: 1-2 minuti
```

- UI NiFi 1.x: <https://localhost:9443/nifi> · NiFi 2.x: <https://localhost:8443/nifi> (certificato self-signed: accetta l'avviso del browser)
- Credenziali: `NIFI_USERNAME` / `NIFI_PASSWORD` in `.env` (il file non va mai committato)
- Log: `docker compose logs -f nifi1` (1.x) o `nifi` (2.x)
- Stop: `docker compose down` (i dati restano nei volumi)
- Reset completo: `docker compose down -v`

La cartella `samples/` è montata nel container in `/opt/nifi/samples`: serve per i file di input dei test.
