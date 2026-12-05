# StraNiFi

Estensione browser per Apache NiFi che ne semplifica l'uso:

- **Processor X**: creazione guidata dei flussi in tre fasi
  - *Structure*: catena di processor allineata in automatico, placeholder `+`, gestione delle relationship (failure, retry, unmatched…), diramazioni e process group con porte gestite. I gestori degli errori possono avere più tappe (es. UpdateAttribute → PutDatabaseRecord), ognuna con un componente per tutti, uno per processor o uno per gruppo di processor.
  - *Life*: properties e scheduling di ogni processor, con editor semplificati (RouteOnAttribute senza EL, UpdateAttribute, EvaluateJsonPath, ExtractText, JoltTransformJSON con playground).
  - *Boring stuff*: controller service, parametri, schemi Avro da payload di esempio, strategie delle code.
- **Highway**: test di un singolo processor con input simulato, oppure di un tratto di flusso (inizio, fine, esclusioni, numero di flowfile), con output atteso preimpostato.

Processor X modifica anche i flussi che esistono già: seleziona sul canvas un process group (o alcuni componenti, o
niente per il gruppo aperto) e premi **Importa dal canvas**. Da lì cambi struttura e property, e **Applica modifiche**
mostra l'elenco delle operazioni prima di eseguirle. Tocca solo quello che è nella bozza.

Highway lavora sul process group aperto e non tocca il flusso vero. Copia i componenti da provare in un process group
temporaneo, dentro quello originale (così vedono gli stessi controller service e parametri). Lì manda i flowfile di
esempio e cattura quello che esce. Alla fine il gruppo temporaneo viene cancellato. I processor però girano davvero:
quelli che scrivono su sistemi esterni (Put*, Publish*, InvokeHTTP…) lo fanno anche durante il test, e Highway chiede
conferma prima di partire.

Documentazione completa (guida d'uso, architettura, sviluppo, sicurezza, test): [docs/](docs/README.md).
Stato e prossimi passi: [TODO.md](TODO.md).

## Installare l'estensione (Chrome / Edge)

```powershell
cd extension
npm install
npm run build               # crea extension/dist
```

1. Apri `chrome://extensions` (o `edge://extensions`) e attiva **Modalità sviluppatore**.
2. **Carica estensione non pacchettizzata** → scegli la cartella `extension/dist`.
3. Apri NiFi (qualsiasi indirizzo che finisca in `/nifi/`), fai login: nella barra dei componenti compaiono **X** (Processor X) e **Highway**.

Dopo una modifica al codice: `npm run build` e il tasto ↻ sulla scheda dell'estensione, poi ricarica la pagina di NiFi.
Durante lo sviluppo `npm run watch` ricompila a ogni salvataggio.

L'estensione riconosce da sola la versione di NiFi: la 1.x è supportata pienamente, la 2.x in via sperimentale
(la creazione funziona, i bottoni sono flottanti in basso a destra e il canvas si aggiorna al refresh automatico).

## Test

```powershell
cd extension
npm test                    # modello e impaginazione, senza NiFi
npm run test:highway -- 9443  # Highway su NiFi vero: SINGLE, sorgente, FLOW con esclusioni e servizi, pulizia (8443 per la 2.x)
npm run test:nifi -- 9443   # su NiFi 1.x: crea "StraNiFi demo", lo reimporta, lo modifica, prova blocchi e rollback, servizi, parametri e code (8443 per la 2.x)
npm run test:e2e -- 9443    # Chrome vero + estensione: crea un flusso, lo configura in Life, lo reimporta, crea servizi/parametri/code da Boring stuff, prova un processor e un tratto con Highway; screenshot in test-results/
```

## Ambiente di sviluppo: NiFi locale (Docker)

Requisiti: Docker Desktop avviato.

```powershell
copy .env.example .env      # poi imposta NIFI_PASSWORD (almeno 12 caratteri)
docker compose up -d        # primo avvio: 1-2 minuti
```

- UI NiFi 1.x: <https://localhost:9443/nifi> · NiFi 2.x: <https://localhost:8443/nifi> (certificato self-signed: accetta l'avviso del browser)
- Credenziali: `NIFI_USERNAME` / `NIFI_PASSWORD` in `.env`
- Log: `docker compose logs -f nifi1` (1.x) o `nifi` (2.x)
- Stop: `docker compose down` (i dati restano nei volumi)
- Reset completo: `docker compose down -v`

La cartella `samples/` è montata nel container in `/opt/nifi/samples`: serve per i file di input dei test.
