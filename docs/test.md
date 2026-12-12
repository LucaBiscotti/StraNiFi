# Test

StraNiFi ha quattro livelli di test. I primi due non toccano il browser; gli altri parlano con un NiFi vero (tranne
l'e2e del visualizzatore, che usa un NiFi finto).

| Livello | Comando (da `extension/`) | Serve NiFi | Serve un browser | Durata indicativa |
| --- | --- | --- | --- | --- |
| Controllo dei tipi | `npm run typecheck` | no | no | pochi secondi |
| Unit | `npm test` | no | no | pochi secondi |
| Integrazione Processor X | `npm run test:nifi -- 9443` (o `8443`) | sì | no | ~1-2 minuti |
| Integrazione Highway | `npm run test:highway -- 9443` (o `8443`) | sì | no | ~2-3 minuti |
| Integrazione Jolt | `npm run test:jolt -- 9443` (o `8443`) | sì | no | pochi secondi |
| Integrazione nifAI | `npm run test:ai -- 9443` (o `8443`) | sì | no | pochi secondi |
| Integrazione strumenti | `npm run test:tools -- 9443` (o `8443`) | sì | no | pochi secondi |
| End-to-end 1.x | `npm run test:e2e -- 9443` | sì | Chrome | ~3 minuti |
| End-to-end 2.x | `npm run test:e2e2 -- 8443` | sì | Chrome | ~1 minuto |
| End-to-end Firefox | `npm run test:firefox -- 9443` (o `8443`) | sì | Firefox | ~1 minuto |
| End-to-end inglese | `npm run test:i18n -- 9443` (o `8443`) | sì | Chrome | ~1 minuto |
| End-to-end editor | `npm run test:editors -- 9443` (o `8443`) | sì | Chrome | ~1 minuto |
| End-to-end nifAI | `npm run test:nifai -- 9443` (o `8443`) | sì | Chrome | ~1 minuto |
| End-to-end visualizzatore | `npm run test:viewer` | no (NiFi finto) | Chrome | pochi secondi |

I test sono file TypeScript eseguiti direttamente da Node 24 (type stripping nativo), con `node:test` e
`node:assert/strict`: non c'è un framework di test né un passaggio di compilazione.

> **Mai contro un NiFi condiviso o di produzione.** I test d'integrazione e l'e2e creano e **cancellano** process
> group sul canvas radice cercandoli per nome (vedi [§6](#6-cosa-resta-su-nifi)), disattivano servizi e svuotano
> code. Vanno lanciati solo sui NiFi Docker di [sviluppo.md](sviluppo.md#2-nifi-locali-docker).

## 1. Prerequisiti

- `npm install` in `extension/`.
- Per integrazione ed e2e: i due NiFi avviati (`docker compose up -d` dalla radice) e il file `.env` nella radice
  con `NIFI_USERNAME` e `NIFI_PASSWORD`. I test lo leggono da `../../../.env` rispetto al proprio file.
- Per l'e2e: Google Chrome installato. Il percorso predefinito è
  `C:\Program Files\Google\Chrome\Application\chrome.exe`; un altro si indica con la variabile `CHROME_PATH`.
- Per l'e2e in Firefox: Firefox installato (≥ 128). Il percorso predefinito è
  `C:\Program Files\Mozilla Firefox\firefox.exe`; un altro si indica con `FIREFOX_PATH`.

I NiFi locali usano certificati self-signed. I test d'integrazione impostano per sé
`NODE_TLS_REJECT_UNAUTHORIZED = '0'` e l'e2e lancia Chrome con `acceptInsecureCerts`. È accettabile solo perché le
richieste vanno a `localhost`: non copiare questa impostazione in codice che parla con altri host.

## 2. Unit (`npm test`)

`node --test "test/**/*.test.ts"`: circa 200 test in ventisei file, tutti su funzioni pure di `src/model/`, `src/nifi/` e
`src/i18n/`. Nessuna rete, nessun DOM. Il catalogo dei processor è finto (`CatalogLike` con poche relationship per
tipo).

| File | Test | Cosa copre |
| --- | --- | --- |
| `compile.test.ts` | 10 | Bozza → piano: pattern e relationship principali, catena lineare con le regole di default, gestore individuale con segnaposto, rami di RouteOnAttribute con relationship dinamica, ramo vuoto (funnel al posto del +), process group con porte, avvisi (input vietato, bozza vuota), fine catena, code che girano al largo degli altri componenti. Regola tolta e rimessa che torna nel suo ramo; relationship aggiunte e tolte da un ramo (menu sull'etichetta). |
| `import.test.ts` | 14 | Piano → canvas simulato → import → stesso piano. Catena con gestore condiviso e retry, rami, gruppo con porte, gruppo con più porte di ingresso e di uscita, flussi che si ricongiungono ("vai a"), connessioni verso componenti fuori selezione, uscite in più e copie, regole che riusano il gestore esistente, gestori a tappe (uno per processor, poi gruppi 2+2; uno per tutti poi uno per tutti; gruppi uniti dalla tappa precedente; individuale → individuale). |
| `highway.test.ts` | 12 | Grafo del gruppo (sorgenti, property dinamiche, destinazioni fuori), percorso (esclusi, fine, funnel di parcheggio), uscite, piano di corsa ed errori, GenerateFlowFile (property per etichetta, EL neutralizzata nel contenuto), attese e verdetto, differenze di attributi, rischi e contenuto binario, sottogruppi aperti e chiusi, inizio da un sottogruppo o da una porta, campioni binari, property cambiate per il test, suite e processor recenti. |
| `jolt.test.ts` | 20 | Il motore Jolt di StraNiFi sui casi di `jolt-cases.ts` (shift con jolly e riferimenti, default, remove, cardinality, modify, sort, catene di operazioni) ed errori sulle spec non valide. Gli stessi casi passano da NiFi in `test:jolt`. |
| `i18n.test.ts` | 4 | Traduzione: italiano invariato, frasi esatte con gli spazi intorno, segnaposto (anche con la parte variabile tradotta), nessuna frase con due traduzioni diverse nel dizionario. |
| `boring.test.ts` | 7 | Schema Avro da JSON/CSV, scelta dell'implementazione di un servizio, collegamento automatico dei servizi anche a catena, riuso di quelli esistenti, parametri (da property a parametro e dove è usato), impostazioni delle code con eccezioni. |
| `catalog-fallback.test.ts` | 5 | Catalogo di riserva: tipi dagli elenchi di NiFi (tutti in attesa di dettagli), descrittori di un componente nel formato del manifest (servizi come `typeProvidedByValue`, istanze esistenti scartate, dipendenze), property e relationship dinamiche dalla pagina di documentazione, definizione completa da un'istanza e sostituzione nel catalogo, tipi della bozza ancora da leggere. |
| `ordered-run.test.ts` | 12 | Fermata/avvio in ordine: livelli (rombo, cicli), attese sulle code a monte, processor fuori selezione, attesa dello svuotamento, timeout, annulla, errori; code in coda dalla risposta di stato. |
| `state-rows.test.ts` | 4 | Finestra "Processor e code": righe di processor (stato, non validi, sottogruppi) e code da uno `Snapshot`, bozza legata solo ad alcuni componenti, passaggi tra gli stati (disabilitato → avviato passa da fermo), filtro testuale; stato dei processor dalla risposta di `status?recursive=true`. |
| `life.test.ts` | 4 | Scheduling da testo libero e ritorno, condizioni di RouteOnAttribute ↔ EL, link del Jolt playground andata e ritorno. |
| `ai-format.test.ts` | 19 | nifAI: esportazione compatta (niente UUID né valori predefiniti, id brevi in ordine), giro completo bozza → documento → bozza senza modifiche, modifiche fatte dall'AI (property, processor nuovi e tolti), id sconosciuti o di un'altra bozza, id doppi, valori sensibili, JSON con testo intorno, commenti e virgole in più, suggerimenti per gli errori di battitura, `goto` e gestori, anonimizzazione e ritorno dei valori veri, `maskSample`, ambito di un process group e di alcuni processor, rami di RouteOnAttribute, richieste pronte, richiesta e risposta di Life, pacchetto di debug di Highway. |
| `ai-connect.test.ts` | 8 | Modello collegato con un `fetch` finto: indirizzo base (`/v1` aggiunto), http bloccato da una pagina https tranne localhost, richiesta in formato OpenAI con la chiave solo se c'è, risposta interrotta per lunghezza, errori spiegati (rete e CORS, chiave, modello mancante, risposta non JSON, interruzione), elenco dei modelli nei formati OpenAI e Ollama, link alle chat con la richiesta solo se non è troppo lunga, indirizzi accettati per la finestra normale (`isChatUrl`), impostazioni. |
| `parquet.test.ts` | 6 | Lettore Parquet su file costruiti da `test/helpers/parquet-writer.ts` (uno scrittore minimo che segue la specifica: Thrift compact, pagine v1 e v2, dizionario, livelli RLE e bit-packed, DELTA_BINARY_PACKED, snappy e gzip): nulli, decimali, timestamp (anche in microsecondi), date, UUID, liste a tre e due livelli, mappe, più pagine e più gruppi di righe, limite di righe, compressione non supportata, snappy e LZ4. |
| `viewer.test.ts` | 10 | Visualizzatore: file Avro (schema incorporato, null/deflate/snappy, unioni, array, mappe, enum, tipi logici, marcatore rovinato), riconoscimento del formato, codifiche, JSON indentato senza perdere i numeri lunghi, XML indentato, CSV (separatore, virgolette, intestazione), tabelle e testo per Excel, esadecimale, righe spezzate, ricerca (maiuscole, parola intera, regex), nomi da scaricare e tipi sicuri per una scheda nuova, `ref` di NiFi 1.x e 2.x (coda e provenance) e flowfile vicini. |
| `el-eval.test.ts` | 9 | Tester dell'Expression Language: attributi (anche tra apici), testo libero e più espressioni, `$${`, funzioni di testo, ricerca e regex (anche con i gruppi `$1`), condizioni e `ifElse`, numeri interi e decimali come in Java, date (`now`, `format`, `toDate` con fuso orario e ora legale), funzioni senza soggetto e su più attributi, parametri, errori di sintassi con la posizione, funzioni non supportate, attributi di esempio da righe o JSON, spec per la verifica con NiFi (testo e risultati protetti con `escapeJson`). Le stesse espressioni passano da NiFi in `test:tools`. |
| `provenance.test.ts` | 5 | Cerca flowfile: campi di ricerca e scelta automatica (UUID o filename), corpo della query, ora degli eventi di NiFi, flowfile trovati e linea di vita in ordine (attese, attributi aggiunti/cambiati/tolti, confronto disponibile), indirizzi del contenuto e del visualizzatore (1.x e 2.x, nodo del cluster), differenze riga per riga e tratti uguali nascosti, testo o binario. |
| `lint.test.ts` | 3 | Controllo del flusso su una fotografia (`test/helpers/nifi-flow.ts`): segreti in chiaro (property dinamica sì, sensibile o con parametro no), nomi di default, servizi e parametri non usati, gruppi vuoti, componenti scollegati, relationship aperte, code senza back pressure, failure terminate; un flusso in ordine senza problemi. |
| `replace.test.ts` | 3 | Cerca e sostituisci: gruppo, sottogruppi e servizi, sensibili saltate, processor in esecuzione e servizi attivi bloccati, maiuscole, valore intero, regex non valida; anteprima con testo letterale o regex con gruppi; scrittura su un NiFi finto (solo i componenti modificabili, una richiesta per componente, niente sovrascritture se il valore è cambiato dopo la ricerca). |
| `compare.test.ts` | 4 | Confronta: un process group letto da NiFi contro un "Download flow definition" (aggiunti, tolti, property e pianificazione diverse, code, servizi, sensibili esclusi, opzioni per ignorare pianificazione e code), nomi ripetuti, confronto salvato riletto, JSON non riconosciuto; parametri (solo da una parte, diversi, sensibili, uguali) e parametri da copiare. |
| `life-helpers.test.ts` | 9 | Gruppi di property, aggiornamento da NiFi senza perdere le modifiche locali, JsonPath (percorsi, valutazione, liste e oggetti che richiedono Return Type json), UpdateAttribute valori ↔ EL, nomi delle property di Jolt in 1.x e 2.x, dipendenze tra property. Custom Text di GenerateFlowFile tra le property principali; catalogo delle funzioni EL (niente doppioni, testi nelle due lingue) e ricerca in italiano e in inglese. |

### Gli aiuti di `import.test.ts`

Il cuore dei test di Structure è il **giro completo**: quello che StraNiFi crea deve tornare identico quando lo si
reimporta, altrimenti la volta dopo la sincronizzazione proporrebbe modifiche inesistenti.

- `simulate(plan)` costruisce lo `Snapshot` che NiFi restituirebbe dopo aver creato il piano: un gruppo per scope,
  id finti `id:<chiave>`, relationship dal catalogo (più quelle dinamiche, solo per RouteOnAttribute), auto-terminate,
  posizioni, pieghe e impostazioni di coda di default.
- `wiring(plan, ids)` riduce un piano all'elenco delle connessioni (sorgente, relationship, destinazione), per
  confrontare due piani senza badare a posizioni e chiavi.
- `roundTrip(draft)` compila la bozza, simula il canvas, lo reimporta, ricompila e controlla che il cablaggio sia lo
  stesso. Restituisce la bozza importata per controlli in più.

Gli altri file hanno aiuti più piccoli: `proc(short, name)` per un nodo processor, `comp`/`conns` per cercare nel
piano, `flow()` in `highway.test.ts` per un gruppo di esempio.

Un solo file: `node --test test/import.test.ts`. Un solo test: `node --test --test-name-pattern="tappe" test/`.

## 3. Integrazione Processor X (`npm run test:nifi -- <porta>`)

`test/integration/apply.int.ts` usa gli stessi moduli dell'estensione (`compile`, `prepareSync`, `importSnapshot`,
`prepareRelayout`, Boring) con un client `NiFiApi` minimale basato su `fetch` e su un token Bearer ottenuto da
`/access/token`. Al posto dell'interfaccia, il test modifica la bozza con le stesse funzioni che usa la UI.

All'avvio cancella i gruppi lasciati da una corsa precedente (`StraNiFi demo`, `StraNiFi rollback`,
`StraNiFi gestori`, `StraNiFi sposta`, `StraNiFi porte`, `StraNiFi variabili`, `StraNiFi eredita`): svuota le code,
disattiva i servizi, poi elimina il gruppo. Cancella anche il contesto di
parametri `StraNiFi demo parametri`.

| Sezione | Cosa verifica |
| --- | --- |
| 1. Creazione | Gruppo `StraNiFi demo`: GenerateFlowFile → InvokeHTTP → RouteOnAttribute (con un ramo da una relationship dinamica) → process group "Arricchimento" (UpdateAttribute + LogAttribute) → PutFile, con il gestore errori di default. |
| 2. Idempotenza | Una seconda sincronizzazione della stessa bozza produce **zero operazioni**. |
| 3. Import | Il gruppo creato, reimportato dal canvas, dà una bozza che sincronizzata produce zero operazioni. |
| 4. Modifiche | Sulla bozza importata: property (anche per nome interno, non visualizzato), scheduling CRON e task concorrenti, un processor inserito in mezzo, uno tolto dal gruppo. Dopo l'applicazione NiFi ha i valori giusti, InvokeHTTP è valido e una nuova sincronizzazione dà zero operazioni. |
| 5. Processor in esecuzione | Con "Genera" avviato su NiFi, una modifica alle sue property compare tra i `blockers` e non viene applicata; dopo lo stop (e lo svuotamento della coda) passa. |
| 5b. Boring stuff | Servizi collegati e attivati (anche a catena), parametri in un contesto nuovo, impostazioni delle code; idempotenza e reimport. |
| 5c. Copie e Riallinea | La stessa relationship verso più destinazioni; "Riallinea" con un processor "Intruso" messo apposta sul percorso di una coda: dopo il riallineamento nessuna connessione lo attraversa (`lineHits` = 0). |
| 5d. Gestori a tappe | Gruppo `StraNiFi gestori`: UpdateAttribute uno per processor → PutFile a gruppi (A, B) → LogAttribute uno per tutti. Zero operazioni alla seconda corsa e dopo l'import; spostando un processor dal gruppo A al B cambiano esattamente due connessioni. |
| 5e. Spostamenti | Gruppo `StraNiFi sposta`: due processor esistenti raggruppati in un process group nuovo vengono **spostati** (stesso id su NiFi, nessuna creazione), poi riportati fuori sciogliendo il gruppo; zero operazioni alla corsa dopo. |
| 5f. Più porte | Gruppo `StraNiFi porte`: un process group con una porta di ingresso e una di uscita in più, con le loro catene; creazione, zero operazioni, reimport uguale. |
| 5g. Variabili e servizi | Sulla 1.x le variabili del variable registry (creazione, modifica, eliminazione; sulla 2.x solo la nota). Un servizio del gruppo superiore `StraNiFi eredita` modificato dalla bozza del gruppo figlio (e mai creato né eliminato da lì). Un servizio a livello di controller creato, modificato, attivato, disattivato ed eliminato. |
| 6. Rollback | Un piano reso volutamente invalido fallisce a metà creazione: tutto quello che era stato creato viene rimosso e il numero di gruppi sul canvas radice torna quello di prima. |

Ogni sincronizzazione stampa l'elenco delle operazioni (`create`, `update`, `delete`, …) con il dettaglio: in caso
di errore è il primo posto dove guardare. Alla fine stampa `TUTTO OK`.

## 4. Integrazione Highway (`npm run test:highway -- <porta>`)

`test/integration/highway.int.ts` crea via API il flusso `StraNiFi highway demo`: GenerateFlowFile → UpdateAttribute
→ ReplaceText → RouteOnAttribute, che manda i file grandi a PutFile e gli altri a ConvertRecord (con JsonTreeReader e
JsonRecordSetWriter attivi), più due funnel e due EvaluateJsonPath isolati. Poi lo prova con il motore di Highway
(`planRun` e `runHighway`), lo stesso che usa l'interfaccia.

| Caso | Cosa verifica |
| --- | --- |
| SINGLE su UpdateAttribute | Due campioni, uno in due copie: tre flowfile in uscita; il contenuto `testo ${non_el}` arriva letterale (l'EL nel contenuto è neutralizzata); controlli sugli attributi riusciti e falliti; differenze di attributi rispetto al campione (nuovo / uguale). |
| SINGLE su EvaluateJsonPath | Una lista (`roles`) con Return Type `scalar` finisce in `failure`, con `json` esce come `["admin","editor"]`: è il comportamento normale di NiFi, il test lo documenta. |
| SINGLE su sorgente | GenerateFlowFile eseguito due volte (`sourceRuns = 2`): due flowfile con il contenuto configurato. |
| FLOW con esclusioni | Da UpdateAttribute in giù con PutFile escluso: nodi copiati, uscite catturate, il campione grande si ferma prima di PutFile, ConvertRecord usa i servizi del gruppo, controllo del contenuto JSON. |
| FLOW con fine e "lascia sul canvas" | Solo fino a "Saluta"; il gruppo di test resta (`keep`), viene trovato da `leftoverGroups` e poi rimosso. |
| SINGLE con campione binario | Byte non testuali passano da base64 → EncodeContent → processor e arrivano intatti. |
| SINGLE con property del test | Le property cambiate solo per il test valgono nella copia; il processor vero non cambia. |
| FLOW attraverso un sottogruppo | Il sottogruppo "Sotto" aperto: il percorso entra dalla sua porta, attraversa il componente interno ed esce. |
| FLOW da un sottogruppo chiuso | Il test parte da una porta del sottogruppo: i campioni entrano da lì ed escono dalla sua porta di uscita. |
| Flusso vero intatto | Nessun gruppo di test rimasto, tutti i processor del flusso vero fermi, tutte le sue code vuote. |

## 4b. Integrazione Jolt (`npm run test:jolt -- <porta>`)

`test/integration/jolt.int.ts` manda ogni caso di `test/jolt-cases.ts` al Jolt vero di NiFi (l'interfaccia "Advanced"
di JoltTransformJSON, la stessa di **Verifica con NiFi**) e controlla che il risultato sia uguale a quello del motore
di StraNiFi. Non crea niente sul canvas.

## 4c. Integrazione nifAI (`npm run test:ai -- <porta>`)

`test/integration/ai.int.ts` prende tutti i process group del canvas radice il cui nome inizia con `StraNiFi` (quelli
lasciati da `test:nifi` e `test:highway`, quindi va lanciato dopo), li importa come fa Structure, li esporta in
`stranifi-ai/1` e reimporta il documento come se fosse la risposta dell'AI, con e senza anonimizzazione. Controlla che
nel documento non ci siano UUID, che l'import non dia errori né modifiche e che la bozza e il piano compilato restino
identici. Poi stampa una tabella con la dimensione del documento rispetto alla definizione di flusso scaricata da
NiFi (`/process-groups/{id}/download`, il "Download flow definition"). Non modifica niente su NiFi.

Misura di riferimento (caratteri, JSON senza spazi da tutte e due le parti; "copiato" è il testo indentato con le
istruzioni per l'AI, come finisce negli appunti):

| Flusso | NiFi 1.28.1 | `stranifi-ai/1` | Risparmio | Copiato | Risparmio |
| --- | ---: | ---: | ---: | ---: | ---: |
| StraNiFi demo | 43 933 | 4 085 | 91% | 6 657 | 85% |
| StraNiFi gestori | 37 638 | 3 039 | 92% | 4 445 | 88% |
| StraNiFi highway demo | 41 006 | 4 809 | 88% | 8 139 | 80% |
| StraNiFi porte | 25 530 | 3 382 | 87% | 5 423 | 79% |
| StraNiFi sposta | 12 405 | 2 761 | 78% | 3 814 | 69% |
| StraNiFi eredita | 7 500 | 2 473 | 67% | 3 339 | 55% |
| StraNiFi variabili | 6 471 | 2 518 | 61% | 3 332 | 49% |

Sulla 2.13.0 i numeri sono simili (StraNiFi demo: 42 908 → 3 926, −91%). Il risparmio cresce con la dimensione del
flusso: nei flussi piccoli pesano di più le istruzioni fisse.

## 4d. Integrazione strumenti (`npm run test:tools -- <porta>`)

`test/integration/tools.int.ts` crea il gruppo `StraNiFi strumenti (test)` con due processor che usano lo stesso host
(uno con una property dinamica `password` in chiaro e il nome di default), poi: **Controllo** (scollegati, nome di
default, segreto in chiaro), **Cerca e sostituisci** dell'host con la scrittura vera e la rilettura da NiFi,
**Confronta** tra la fotografia prima e dopo (cambiano solo le due property). Alla fine cancella il gruppo. Poi manda
una serie di espressioni al **Verifica con NiFi** del tester dell'Expression Language (interfaccia Advanced di
JoltTransformJSON con gli attributi di esempio) e controlla che il risultato sia uguale a quello del valutatore di
StraNiFi.

## 5. End-to-end (`npm run test:e2e -- <porta>`)

`test/e2e/ui.e2e.ts` ricompila l'estensione (`node build.mjs`), poi lancia Chrome in headless con puppeteer-core e
l'estensione caricata da `dist/`. Fa login con una `fetch` a `/nifi-api/access/token` dalla stessa origine, così
NiFi imposta i cookie di sessione come per un utente vero. Usa l'interfaccia come un utente: click, digitazione,
attese su selettori dentro lo shadow root.

Raccoglie gli errori della pagina (`pageerror` e messaggi di console con `StraNiFi`): alla fine devono essere zero.

Percorso e screenshot (in `extension/test-results/`, o nella cartella passata come secondo argomento):

| Screenshot | Passo |
| --- | --- |
| `1-toolbar` | I pulsanti X e Highway nella barra di NiFi. |
| `2-structure` | Flusso "Flusso e2e" costruito in Structure: catena, ramo da una relationship dinamica, process group. |
| `3-preview-create` | Anteprima delle operazioni prima della creazione. |
| `4-life-scheduling`, `5-life-route` | Life: scheduling in testo libero, condizioni di RouteOnAttribute. |
| `6-preview-update` | Anteprima di un aggiornamento dopo le modifiche in Life. |
| `7-canvas`, `8-inside-group` | Il flusso creato sul canvas di NiFi, e dentro il process group. |
| `9-imported` | "Importa dal canvas" dentro il gruppo creato. |
| `9b-rule-users`, `9c-processor` | Chi segue una regola; pannello di un processor con le uscite in più. |
| `9d-handler` | Editor del gestore errori con una seconda tappa PutFile divisa in gruppi (senza applicare). |
| `9e-zoom` | Zoom del canvas di Structure. |
| `10-life-jsonpath`, `11-life-regex`, `12-life-jolt` | Editor dedicati di Life. |
| `13-boring-services` … `16-boring-queues` | Boring stuff: servizi, schema Avro, parametri, code. |
| `17-preview-boring` | Anteprima della creazione di "Flusso e2e boring". |
| `18-highway-input`, `19-highway-expect` | Highway: campioni in ingresso e output atteso. |
| `20-highway-single` | Risultato di una prova SINGLE su RouteOnAttribute. |
| `21-highway-path`, `22-highway-flow` | Scelta del percorso e risultato di una prova FLOW con tre copie. |

Alla fine controlla anche che i gruppi temporanei di Highway siano stati rimossi e che **Esc** chiuda Highway senza
far uscire NiFi dal process group corrente.

Gli screenshot sono la parte del test che una macchina non giudica: prima di un rilascio vanno guardati.

Per vedere il browser durante la prova, cambiare temporaneamente `headless: true` in `false` in `ui.e2e.ts`.

### Gli altri e2e

| File | Comando | Cosa verifica |
| --- | --- | --- |
| `ui2.e2e.ts` | `npm run test:e2e2 -- 8443` | NiFi 2.x: i due pulsanti nella barra Angular, la selezione di un processor sul canvas importata da sola, la creazione con aggiornamento del canvas e centratura sul gruppo nuovo (screenshot `v2-*`). Crea e cancella `StraNiFi v2 e2e`. |
| `firefox.e2e.ts` | `npm run test:firefox -- 9443` (o `8443`) | Firefox con `dist-firefox/` installata come estensione temporanea: pulsanti nella barra, catalogo letto con la `fetch` della pagina, picker dei processor; sulla 1.x anche il ponte verso il MAIN world. Non crea niente. |
| `i18n.e2e.ts` | `npm run test:i18n -- 9443` (o `8443`) | Controlla i tooltip dei pulsanti nella barra (solo il nome, "Autostrade" in italiano e "Highway" in inglese, nessun `title` del browser). Passa a English dalle impostazioni, costruisce una bozza di quattro processor (GenerateFlowFile, EvaluateJsonPath, RouteOnAttribute, UpdateAttribute), apre Structure, Life, Boring stuff, nifAI (con il documento, l'ambito "alcuni processor" e una risposta sbagliata, per vedere il suggerimento in inglese) e Autostrade e fa uno screenshot di ognuna (`en-*`); in Life passa da un processor all'altro, aggiunge una regola a RouteOnAttribute, apre le funzioni dell'Expression Language e "Get help from the AI" (`en-life-*`). Stampa i testi visibili, comprese le voci delle tendine, che sembrano ancora italiani (da guardare, non fanno fallire il test) e controlla che si torni all'italiano. Non crea niente su NiFi. |
| `nifai.e2e.ts` | `npm run test:nifai -- 9443` (o `8443`) | Solo sulla bozza, niente su NiFi. Costruisce GenerateFlowFile → JoltTransformJSON → UpdateAttribute, apre nifAI, controlla il documento (id brevi, niente UUID), copia la richiesta e la legge dagli appunti (Chrome con i permessi degli appunti concessi). Incolla una risposta con del testo intorno (un processor rinominato con una property nuova, un LogAttribute aggiunto): **Controlla** elenca le modifiche, **Carica nella bozza** le porta in Structure. Poi una risposta con un tipo sbagliato (`LogAtribute`): errore con "Intendevi…?" e niente caricamento. In Life, "Fatti aiutare dall'AI" su JoltTransformJSON: richiesta con l'esempio, risposta con la spec, **Applica al processor** e l'editor Jolt dice "uguale all'atteso". Poi un finto server compatibile con OpenAI (come Ollama) fatto partire dal test: nelle impostazioni **Prova la connessione** trova il modello e lo sceglie, **Invia a mock-ai** manda la richiesta (con l'origine della pagina di NiFi, come serve a `OLLAMA_ORIGINS`) e la risposta compare già controllata; **Apri in Claude** apre la scheda della chat (il dominio è dirottato su una porta chiusa con `--host-resolver-rules`, così il test non esce su internet). In Life la risposta arriva dal finto modello. Screenshot `ai-*`. |
| `viewer.e2e.ts` | `npm run test:viewer` | Non serve NiFi: il test fa partire un **NiFi finto** (server HTTP locale con `/nifi-api/flow/about`, coda con sei flowfile, provenance, pagine `/nifi-content-viewer/` e `/nifi/`). Sulla pagina della 1.x: JSON indentato con il numero a 20 cifre intatto, attributi e dettagli, Ctrl+F (conteggio, Invio, **Aa**, regex), **Copia tutto** e Ctrl+A / Ctrl+C letti dagli appunti, clic su un attributo; con **▶** Parquet (tabella, dettaglio della riga, schema, JSON; l'indirizzo segue il flowfile), CSV (tabella e ricerca nelle righe), gzip con JSON a righe, immagine, XML indentato, Ctrl+G; **Visualizzatore di NiFi** e ritorno. Sulla rotta `#/content-viewer` della 2.x un contenuto di provenance con gli attributi prima/dopo. Screenshot `viewer-*`. |
| `editors.e2e.ts` | `npm run test:editors -- 9443` (o `8443`) | Solo sulla bozza, niente su NiFi. RouteOnAttribute: da un confronto senza valore ("esiste") a uno con valore e ritorno, poi una seconda condizione. UpdateAttribute: "espressione" scelta da ogni altra modalità. Funzioni EL: ricerca ("maiuscol") e **Inserisci** al cursore dentro `${filename}`. Rami: regola tolta in Life (ramo senza relationship), rimessa (torna nello stesso ramo), relationship aggiunta e tolta dal menu sull'etichetta, menu che si chiude cliccando fuori. Screenshot `ed-*`. |

## 6. Cosa resta su NiFi

I test lasciano sul canvas radice alcuni flussi, così si possono guardare dopo la corsa. La corsa successiva li
cancella (per nome) prima di ricrearli.

| Test | Lascia | Cancella all'avvio |
| --- | --- | --- |
| `test:nifi` | `StraNiFi demo`, `StraNiFi gestori`, `StraNiFi sposta`, `StraNiFi porte`, `StraNiFi variabili`, `StraNiFi eredita`, il contesto `StraNiFi demo parametri` | gli stessi più `StraNiFi rollback` |
| `test:highway` | `StraNiFi highway demo` (fermo) | lo stesso, con eventuali gruppi di test rimasti dentro |
| `test:e2e` | `Flusso e2e`, `Flusso e2e boring`, il contesto `Flusso e2e boring parametri` | tutti i gruppi e i contesti il cui nome inizia con `Flusso e2e` |
| `test:e2e2` | niente (cancella `StraNiFi v2 e2e` alla fine) | `StraNiFi v2 e2e` |
| `test:tools` | niente (cancella `StraNiFi strumenti (test)` alla fine) | `StraNiFi strumenti (test)` |
| `test:jolt`, `test:ai`, `test:firefox`, `test:i18n`, `test:editors`, `test:nifai` | niente | — |

I gruppi temporanei di Highway (`StraNiFi Highway …`) vengono sempre rimossi a fine prova, tranne quando il test
chiede esplicitamente di lasciarli (e poi li rimuove lui).

Per ripartire da zero: `docker compose down -v` e `docker compose up -d` (cancella tutti i flussi delle due istanze).

## 7. Come aggiungere un test

| Cosa è cambiato | Dove |
| --- | --- |
| Logica pura (conversioni, calcoli, validazioni) | Un `test(...)` nel file unit del modulo, o un file nuovo `test/<modulo>.test.ts` (viene preso in automatico dal glob). |
| Qualcosa che Structure crea su NiFi | `compile.test.ts` per il piano, `import.test.ts` con `roundTrip` per il ritorno, poi una sezione in `apply.int.ts`: crea, `expectNoop`, reimporta, `expectNoop`. |
| Scrittura o lettura dell'API di NiFi | `apply.int.ts` (o `highway.int.ts`), lanciato su **entrambe** le porte: le differenze 1.x/2.x escono qui. |
| Il formato di nifAI (un campo nuovo della bozza, un'azione) | `ai-format.test.ts`, poi `npm run test:ai` su entrambe le porte: il giro completo sui flussi veri deve restare senza modifiche. |
| Interfaccia (un pannello, un pulsante, un editor) | Un passo in `ui.e2e.ts` con uno screenshot numerato (per gli editor di Life e i rami, che non serve creare su NiFi: `editors.e2e.ts`). Selettori sulle classi CSS di `styles.ts` e sui testi dei pulsanti (`clickText`). |
| Un testo nuovo nell'interfaccia | La sua traduzione nel dizionario (`src/i18n/en-7.ts`); `npm test` controlla che non ci siano doppioni in conflitto, `npm run test:i18n` che non resti italiano a vista. |

Regole pratiche:

- Un test d'integrazione che crea un gruppo nuovo deve anche cancellarlo all'avvio (aggiungere il nome alla lista
  di pulizia), altrimenti le corse si accumulano.
- Prima di cancellare un gruppo: code svuotate e servizi disattivati, altrimenti NiFi rifiuta.
- I messaggi di `assert` sono in italiano e dicono cosa ci si aspettava, perché sono quello che si legge quando un
  test fallisce.
- Se un test dipende dalla versione di NiFi, cercare property e relationship nel catalogo per `displayName`, non per
  nome interno.

## 8. Prima di un rilascio

1. `npm run typecheck`
2. `npm test`
3. `npm run test:nifi -- 9443` e `npm run test:nifi -- 8443`
4. `npm run test:highway -- 9443` e `npm run test:highway -- 8443`
5. `npm run test:jolt -- 9443` e `npm run test:jolt -- 8443`; `npm run test:tools -- 9443` e `-- 8443`; `npm run test:ai -- 9443` e `-- 8443` (dopo i passi 3 e 4)
6. `npm run test:e2e -- 9443` e `npm run test:e2e2 -- 8443`, poi controllo degli screenshot in `extension/test-results/`
7. `npm run test:firefox -- 9443` e `-- 8443`; `npm run test:i18n -- 9443` e `-- 8443`; `npm run test:editors -- 9443` e `-- 8443`; `npm run test:nifai -- 9443` e `-- 8443`
8. Una prova a mano dell'estensione caricata da `dist/` (e da `dist-firefox/`), sulla funzione cambiata.
