# Architettura

Come è fatta StraNiFi dentro: dove gira, come parla con NiFi, come passa da quello che l'utente disegna a quello che
compare sul canvas. Per l'ambiente e i comandi vedi [sviluppo.md](sviluppo.md); per gli aspetti di sicurezza
[sicurezza.md](sicurezza.md).

## 1. Dove gira

```
 Pagina di NiFi (https://host/nifi/)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ MAIN world (JS di NiFi)            │ Isolated world (content script)     │
 │                                    │                                     │
 │  window.nf.*  ◄── main-world.js ◄──┼── bridge.ts (CustomEvent JSON)      │
 │  (canvas 1.x, selezione, reload)   │                                     │
 │                                    │  content.tsx                        │
 │                                    │   ├─ detect.ts   /flow/about        │
 │                                    │   ├─ adapters/   v1 | v2            │
 │                                    │   ├─ <div id="stranifi-root">       │
 │                                    │   │    shadow DOM + Preact (ui/)    │
 │                                    │   └─ nifi/api.ts ── fetch ──────────┼──► /nifi-api (stessa origine)
 │                                    │                                     │
 │                                    │  storage.ts, settings.ts            │
 │                                    │     └─ chrome.storage.local         │
 │                                    │  i18n/ (italiano → inglese)         │
 └──────────────────────────────────────────────────────────────────────────┘
```

Il manifest dichiara due content script sulle pagine `http(s)://*/nifi/*` (`content.js` anche su
`http(s)://*/nifi-content-viewer/*`, la pagina "View content" della 1.x, vedi [§4c](#4c-visualizzatore-dei-contenuti)):

| Script | Mondo | Compito |
| --- | --- | --- |
| `main-world.js` (`src/main-world.ts`) | MAIN | Raggiunge gli oggetti globali della UI 1.x (`window.nf.CanvasUtils`): gruppo aperto, selezione, ricarica del canvas, centratura su un componente. Espone solo un elenco chiuso di operazioni. |
| `content.js` (`src/content.tsx`) | isolato | Tutto il resto: riconoscimento di NiFi, interfaccia, chiamate REST, salvataggio delle bozze. |

Non c'è un service worker né una pagina di opzioni: l'estensione esiste solo dentro le pagine di NiFi. Le
impostazioni (⚙ nell'intestazione delle finestre) stanno in `chrome.storage.local` (`settings.ts`).

In Firefox il manifest è lo stesso con `browser_specific_settings` (id `stranifi@stranifi.local`, Firefox ≥ 128):
`build.mjs` scrive `dist-firefox/`. Lì il content script fa le chiamate a `/nifi-api` con `content.fetch`, la `fetch`
della pagina, che porta i cookie di sessione e l'origine giusta (`nifi/api.ts`).

### Avvio (`content.tsx`)

1. `detectNiFi` chiama `GET /nifi-api/flow/about`. Con 401 o 403 l'utente non ha ancora fatto login: riprova ogni 3
   secondi. Con qualsiasi altro errore la pagina non è NiFi e lo script si ferma.
2. `loadSettings` legge le impostazioni e imposta la lingua (`i18n/i18n.ts`).
3. `createAdapter` sceglie l'adattatore dalla versione (major ≥ 2 → `V2Adapter`, altrimenti `V1Adapter`).
4. Crea `<div id="stranifi-root">` con uno shadow DOM, ci inietta il CSS (`ui/styles.ts`), monta `App` e attacca la
   traduzione (`translateTree`, vedi § 6).
5. Sull'host blocca la propagazione di tastiera e appunti (`keydown`, `keyup`, `keypress`, `copy`, `cut`, `paste`):
   NiFi ascolta la tastiera su tutta la pagina (Canc cancella la selezione del canvas, Ctrl+A seleziona tutto).
6. L'adattatore monta i due bottoni (`X_SVG`, `HIGHWAY_SVG` in `ui/icons.tsx`) nella barra dei componenti. Non hanno
   un `title` del browser: `attachTooltip` mostra sotto al bottone un riquadro con il solo nome, come i pulsanti di
   NiFi (sulla 1.x lo stile del qtip di NiFi copiato, sulla 2.x la classe `tooltip` di NiFi, che segue il tema).

### Adattatori di versione (`src/adapters/`)

Le API REST di NiFi 1.x e 2.x sono quasi identiche; cambia la pagina. Tutto quello che dipende dalla pagina passa per
l'interfaccia `UiAdapter`:

| Metodo | 1.x (`v1.ts`) | 2.x (`v2.ts`) |
| --- | --- | --- |
| `mountButtons` | dentro `#component-container`, accanto alle icone native | nella barra Angular, accanto ai `new-canvas-item`; un `MutationObserver` li rimette a posto quando Angular ricrea l'intestazione |
| `currentGroupId` | `nf.CanvasUtils.getGroupId()` via ponte | dalla rotta `#/process-groups/<id>`, altrimenti root |
| `selection` | selezione D3 del canvas via ponte | dal DOM: `<g id="id-<uuid>" class="… component <tipo> selected">` |
| `refreshCanvas` | `nf.CanvasUtils.reload()` | la scorciatoia del canvas Ctrl+R, come evento sintetico (lo sente solo NiFi, la pagina non si ricarica) |
| `showComponent` | `nf.CanvasUtils.showComponent()` | la rotta `#/process-groups/<gruppo>/<Tipo>/<id>`, che entra nel gruppo, seleziona e centra |

Sulla 2.x il ponte con il MAIN world non serve: tutto passa dal DOM e dalle rotte.

### Ponte tra i due mondi (`bridge.ts` ↔ `main-world.ts`)

Il content script non vede `window.nf`. `callPage(op, ...args)` manda un `CustomEvent('stranifi:request')` con un
JSON `{id, op, args}`; `main-world.ts` esegue l'operazione se è nel suo elenco e risponde con
`stranifi:response` `{id, ok, result | error}`. Dopo 10 secondi senza risposta la promessa fallisce. I payload sono
stringhe JSON, così attraversano il confine tra i due mondi senza problemi di clonazione.

## 2. Codice sorgente

```
extension/
├─ public/manifest.json       manifest MV3 (copiato in dist/ e, con le aggiunte per Firefox, in dist-firefox/)
├─ public/icons/              icone dell'estensione (16, 32, 48, 128 px), generate da tools/make-icons.ts
├─ build.mjs                  esbuild: tre bundle IIFE (content.js, main-world.js, background.js); --package scrive gli zip in release/
├─ src/
│  ├─ content.tsx             avvio
│  ├─ main-world.ts           lato MAIN world del ponte
│  ├─ background.ts           apre la chat di un'AI in una finestra normale (solo URL di model/chat-sites.ts)
│  ├─ bridge.ts               lato content script del ponte
│  ├─ storage.ts              bozze e test in chrome.storage.local
│  ├─ settings.ts             impostazioni (lingua, chiusura automatica, Highway)
│  ├─ i18n/                   traduzione: i18n.ts (dizionario e segnaposto), dom.ts (applicazione al DOM), en-*.ts
│  ├─ adapters/               integrazione con la pagina, per versione
│  ├─ nifi/                   accesso a NiFi (nessuna logica di dominio)
│  │  ├─ api.ts               client REST con la sessione dell'utente
│  │  ├─ detect.ts            versione e stato del login
│  │  ├─ catalog.ts           tipi disponibili da /flow/runtime-manifest (o catalogo di riserva)
│  │  ├─ catalog-details.ts   dettagli dei tipi quando il manifest non c'è
│  │  ├─ snapshot.ts          "fotografia" di un process group, indipendente dalla versione
│  │  ├─ queues.ts            elenco, contenuto e svuotamento delle code
│  │  ├─ content-ref.ts       pagina "View content": ref del contenuto, attributi e dettagli
│  │  ├─ run-state.ts         stato dei processor: lettura per un gruppo intero, avvio/arresto/abilitazione
│  │  ├─ provenance.ts        query di provenance (asincrona), eventi e contenuto prima/dopo
│  │  └─ types.ts
│  ├─ model/                  logica pura, testabile senza browser né NiFi (tranne sync, relayout, highway-run)
│  └─ ui/                     componenti Preact (structure/, life/, boring/, nifai/, highway/, viewer/)
└─ test/                      unit, integrazione, e2e (vedi test.md)
```

La regola che tiene in piedi i test: **`model/` non importa niente da `ui/`**, e quasi tutti i suoi moduli non
chiamano NiFi. Quelli che lo fanno (`sync.ts`, `relayout.ts`, `highway-run.ts`, `align.ts`, `replace.ts`, `compare.ts`
per la copia dei parametri) ricevono il client `NiFiApi` come parametro, così i test d'integrazione gli passano un
client Node con le credenziali di `.env`.

### Catalogo dei componenti (`nifi/catalog.ts`, `nifi/catalog-details.ts`)

Il catalogo dice, per ogni tipo di processor e controller service, property, relationship, scheduling di default e
interfacce fornite. Di norma arriva in un colpo solo da `GET /flow/runtime-manifest` (una volta per pagina).

Se il manifest fallisce, si passa al **catalogo di riserva**. In NiFi 1.x basta un NAR con la documentazione
illeggibile (visto con NAR di terze parti) perché la risposta sia 500 per tutti, e su NiFi 2.0.0 in cluster lo fa il
bug NIFI-14006.

- L'elenco dei tipi viene da `/flow/processor-types` e `/flow/controller-service-types` (`parseTypeLists`). Le
  definizioni hanno `pending: true` e `Catalog.manifestError` contiene l'errore del manifest.
- I dettagli si leggono **solo per i tipi usati** (`withDetailsFor`, `loadDetails`):
  - dalla bozza, dall'import dal canvas, dal picker di Structure (che aspetta i dettagli prima di inserire, perché le
    relationship principali si scelgono all'inserimento) e da Highway;
  - se nel flusso c'è già un processor di quel tipo lo si legge (`GET /processors/{id}`);
  - altrimenti si crea un'istanza in un process group temporaneo `StraNiFi · catalogo (temporaneo)`, figlio di quello
    aperto, e alla fine il gruppo viene cancellato;
  - property e relationship dinamiche vengono dalla pagina di documentazione
    `/nifi-docs/components/<group>/<artifact>/<version>/<type>/index.html` (`parseDocPage`).
- `Catalog.withDetails` restituisce un nuovo catalogo, così `compile` e la UI si aggiornano. I dettagli letti restano
  in `chrome.storage.local` per istanza NiFi, con chiave il tipo nel suo bundle. Le letture sono in coda: mai due
  gruppi temporanei insieme.

### Moduli del modello

| Modulo | Cosa fa |
| --- | --- |
| `structure.ts` | Tipi della bozza (`StructureDraft`) e operazioni: inserire, spostare, raggruppare, assegnare relationship, regole, rami in copia, migrazione delle bozze salvate con versioni precedenti. |
| `handlers.ts` | Gestori a tappe: chi usa un gestore, quanti componenti servono per ogni tappa (uno per tutti, uno per processor, a gruppi), chiavi e nomi. |
| `compile.ts` | Bozza → **piano** (componenti con posizione, connessioni con pieghe). Impaginazione a colonne. Non tocca NiFi. |
| `route.ts` | Pieghe delle connessioni per non passare sopra ad altri componenti. |
| `importer.ts` | Process group vero (`Snapshot`) → bozza, con i `bindings` verso gli id NiFi. |
| `import-handlers.ts` | Riconosce i gestori (anche a tappe) in un flusso vero. |
| `sync.ts` | Piano + stato attuale di NiFi → elenco di operazioni (anteprima) → esecuzione. |
| `relayout.ts` | "⟲ Riallinea": solo posizioni e pieghe dei componenti già su NiFi. |
| `align.ts` | Allinea e distribuisce la selezione del canvas di NiFi (`alignBoxes` puro, `alignCanvas` scrive solo le posizioni). |
| `rename.ts` | "Rinomina in blocco" di Structure: prefisso, suffisso o regex, anteprima e duplicati. |
| `copy-props.ts` | "Copia configurazione" di Life: property da un processor a quelli dello stesso tipo (non le sensibili). |
| `long-props.ts` | Property troppo lunghe per il prompt di nifAI (soglia `LONG_PROPERTY_CHARS`). |
| `el-eval.ts` | Tester dell'Expression Language di Life: parser e valutatore locale (tipi di NiFi: testo, vero/falso, intero, decimale, data; date con `SimpleDateFormat` e fuso orario), funzioni non supportate segnalate, spec Jolt per la "Verifica con NiFi" (l'interfaccia Advanced di JoltTransformJSON valuta l'EL della spec con gli attributi passati; `runOnNiFi` di `jolt.ts`). |
| `provenance.ts` | "Cerca flowfile" di Boring stuff: query di provenance, eventi, flowfile trovati, linea di vita con gli attributi cambiati, indirizzi del contenuto e del visualizzatore, differenze riga per riga. Le chiamate (query asincrona: POST, attesa, DELETE) sono in `nifi/provenance.ts`. |
| `lint.ts` | "Controllo" di Boring stuff: analisi statica di una fotografia (`Snapshot`, servizi del sottoalbero da `fetchSubtreeServices`, parameter context). Usa le property sensibili e i nomi visualizzati che `parseFlow` / `parseService` leggono dai descrittori. |
| `multi-edit.ts` | Structure con più nodi selezionati: relationship in comune ai processor scelti con la loro destinazione (`sharedRels`, `relTargetKey`) e la stessa destinazione su tutti (`setRelOnAll`). |
| `replace.ts` | "Cerca e sostituisci" di Boring stuff: ricerca e anteprima pure, con `ReplaceScope` (tipi, gruppi esclusi con i sottogruppi, processor scelti; `groupsInScope`, `contextIdsInScope`) anche su parametri e variabili; `applyReplace` scrive su NiFi una richiesta per componente (parametri e variabili con le richieste di aggiornamento di `sync.ts`), salta sensibili, processor in esecuzione, servizi attivi e valori cambiati dopo la ricerca. |
| `compare.ts` | "Confronta" di Boring stuff: due lati come `FlowTree` (da una fotografia, da un "Download flow definition" o da un confronto salvato, `stranifi-compare/1`), componenti accoppiati per tipo, percorso e nome; parametri di due contesti e copia con `updateParameterContext` di `sync.ts`. I lati salvati stanno in `chrome.storage.local` con una chiave unica per tutte le istanze (`stranifi:compare`). |
| `apply.ts` | Primo punto libero sul canvas per un flusso nuovo. |
| `life.ts`, `el.ts`, `schedule.ts`, `jolt.ts` | Aiuti di Life: property da mostrare (con le facoltative "principali", es. Custom Text di GenerateFlowFile), JsonPath, condizioni senza Expression Language, scheduling in linguaggio semplice, link al Jolt playground. |
| `el-functions.ts` | Catalogo delle funzioni dell'Expression Language di NiFi (categoria, esempio da inserire, descrizione in italiano e in inglese) e ricerca, per il riquadro `ui/life/ElHelp.tsx`. |
| `jolt-engine.ts` | Motore Jolt in TypeScript (shift, default, remove, cardinality, modify, sort, …) per provare la spec dentro StraNiFi; verificato contro il Jolt di NiFi da `test:jolt`. |
| `boring.ts`, `avro.ts` | Collegamento dei controller service (anche ereditati dai gruppi superiori), parametri, variabili, impostazioni delle code, schema Avro da un esempio. |
| `ordered-run.ts` | Fermata/avvio in ordine: livelli del grafo (cicli compressi), `stopPlan`/`startPlan` e cicli `runOrderedStop`/`runOrderedStart` con le operazioni su NiFi iniettate (timeout, annulla, progresso). |
| `state-rows.ts` | Righe della finestra "Processor e code" di Structure (processor con stato, code con i flowfile) da uno `Snapshot`, anche per una bozza legata solo ad alcuni componenti. |
| `services-admin.ts` | Servizi a livello di controller: elenco, creazione, modifica, attivazione ed eliminazione immediate (non passano dalla bozza). |
| `ai-format.ts` | nifAI: bozza ↔ formato compatto `stranifi-ai/1` (esportazione per ambito, import tollerante con errori e suggerimenti, elenco delle modifiche), anonimizzazione reversibile, richieste pronte. |
| `ai-connect.ts` | nifAI senza copia e incolla: chiamata a un modello collegato con l'API compatibile con OpenAI (Ollama, LM Studio, servizi interni), elenco dei modelli, errori spiegati (CORS, http da https, chiave), link alle chat di Claude, ChatGPT e Gemini. Riceve il `fetch` come parametro. |
| `ai-prompts.ts` | nifAI fuori dalla scheda: richiesta e risposta per un processor (Life, "Fatti aiutare dall'AI") e pacchetto di debug di un test di Highway. |
| `highway.ts` | Modello dei test: grafo, percorso, uscite, campioni, attese e confronto. |
| `highway-run.ts` | Esecuzione di un test su NiFi. |
| `highway-report.ts` | Resoconto di un test in Markdown (esito, controlli, cronometro, processor eseguiti, uscite, messaggi; mai i contenuti dei flowfile) e nome del file. I salvati stanno in `chrome.storage.local` (`stranifi:highway-reports`, al massimo 30). |
| `content-view.ts`, `parquet.ts`, `avro-file.ts`, `compress.ts` | Visualizzatore dei contenuti: formati, testo, ricerca, lettori Parquet e Avro, decompressione (vedi [§4c](#4c-visualizzatore-dei-contenuti)). |

## 3. Processor X: dalla bozza al canvas

```
 UI (Structure / Life / Boring)
        │ update(fn)                      salvata in chrome.storage.local (300 ms dopo l'ultima modifica)
        ▼
 StructureDraft ──compile()──► Plan ──prepareSync()──► PreparedSync { ops, blockers, notes, execute() }
        ▲                        │                          │ anteprima: l'utente conferma
        │                        │                          ▼
        │                        │                   execute() ──► NiFi REST
        │                        │                          │
        └── importSnapshot() ◄───┴──── fetchSnapshot() ◄────┘  bindings aggiornati
```

### La bozza (`StructureDraft`)

Una bozza descrive un flusso come catene di nodi, non come un grafo libero:

- **catena**: lista di nodi; ogni processor passa al successivo con le sue relationship *principali* (`mainRels`);
- **nodi**: `ProcessorNode`, `FunnelNode`, `GroupNode` (process group con la sua catena interna);
- **rami** (`Branch`): altre relationship di un processor, o uscite in più di un funnel, che aprono un'altra catena;
  un ramo `copy` riceve una copia di una relationship che va anche altrove;
- **lane**: altri ingressi dello stesso scope (catene che partono senza nessuno davanti);
- **regole** (`RelRule`): pattern sul nome della relationship (`*failure*`, `retry`, …) → azione (termina, loop,
  gestore, lascia aperta, …). Vince la prima che corrisponde; le eccezioni per processor stanno in `overrides`;
- **gestori** (`Sink`): una o più tappe (`SinkStage`), ognuna un funnel o un processor ripetuto *uno per tutti*,
  *uno per processor* o *a gruppi*. Le property possono usare `{{processor}}`, `{{relationship}}`, `{{group}}`,
  `{{sink}}`;
- **porte in più** di un process group: una `Lane` con `port` è una porta di ingresso in più (l'altra catena parte
  da lì); `GroupNode.outs` sono le porte di uscita in più, ognuna con la sua destinazione fuori (`goto`). Da dentro ci
  si arriva con "vai a" (`linkPoints`);
- **Boring stuff**: `services` (quelli con `inherited` stanno in un gruppo superiore), `parameters`, `variables`
  (variable registry della 1.x), `queues`;
- **legame con NiFi**: `target` (process group di destinazione) e `bindings` (chiave del piano → id NiFi);
- **nifAI** (`ai`): gli id brevi dell'ultimo documento copiato per un assistente AI e i segnaposto
  dell'anonimizzazione, per riconoscere la risposta (vedi [§4b](#4b-nifai)).

Le bozze vengono salvate per origine (`stranifi:draft:<origin>`). `migrateDraft` aggiorna quelle salvate con
versioni precedenti del modello (schema 1 → 2, gestori a una tappa → tappe).

### Il piano (`compile.ts`)

`compile(draft, catalog)` è una funzione pura che produce:

- `components`: chiave stabile, scope (process group), tipo, nome, property, relationship da terminare, posizione;
- `connections`: da chiave a chiave, relationship, pieghe;
- `warnings`: problemi da mostrare (tipo non disponibile, relationship lasciate aperte, …).

Le **chiavi** sono il collante tra bozza e NiFi: l'uid del nodo per i nodi, `<gruppo>:in` / `<gruppo>:out` per le
porte, `<scope>:sink:<gestore>[:<tappa>][:g:<gruppo>]` o `<processor>:sink:<gestore>[:<tappa>]` per i gestori,
`<catena>:end` per i funnel di fine, `conn:<da>-><a>` per le connessioni. Una chiave presente in `bindings` indica un
componente che esiste già su NiFi.

**Impaginazione**, per ogni process group in coordinate locali:

- colonne larghe 640 px; la catena principale scende in verticale, 110 px tra un componente e l'altro;
- a sinistra della catena le tappe "uno per processor" dei gestori, sulla riga del loro processor;
- i rami ad albero: la catena scende dritta fino al primo nodo (processor o funnel) con dei rami; lì i figli (il seguito
  della catena e ogni ramo) si affiancano sulla riga sotto, il seguito nel posto più centrale, e il tratto sopra si
  centra su di loro (`mainCol` può essere frazionario). Se i gestori a sinistra del tratto uscirebbero dalle sue
  colonne, i figli si spostano a destra. Poi le lane;
- più a sinistra di tutto le tappe condivise o a gruppi, una colonna per tappa, all'altezza media di chi le usa;
- alla fine `routeConnections` aggiunge le pieghe alle connessioni che passerebbero sopra a un componente
  (`route.ts`: prova percorsi con una, due o tre pieghe lungo i corridoi tra colonne e righe; se non ne trova uno
  pulito lascia la linea com'era).

### La sincronizzazione (`sync.ts`)

`prepareSync(api, draft, plan, ctx)` **legge** lo stato attuale e prepara le operazioni senza toccare niente:

1. fotografia del process group legato (`fetchSnapshot`, ricorsiva), servizi e parametri (`fetchBoring`);
2. per ogni componente del piano: esiste (legato e compatibile) → confronto campo per campo; manca → creazione;
   legato ma incompatibile (tipo cambiato) → sostituzione; legato ma in un altro process group → **spostamento**
   (`POST /snippets` + `PUT /snippets/{id}` con `parentGroupId`: stesso componente, niente da reinserire);
3. per ogni componente legato che non è più nel piano → eliminazione (solo se non ha collegamenti non gestiti);
4. connessioni: confronto di relationship, pieghe (solo con "riallinea"), impostazioni della coda; una connessione
   già presente tra gli stessi due componenti viene adottata;
   I process group portano anche le impostazioni del gruppo (`GroupNode.settings`, lette da `groupSettingsOf` in
   `snapshot.ts`): si scrivono solo le chiavi in `settingsTouched` (modificate in Life) che differiscono da NiFi,
   e alla creazione tutte quelle impostate; il parameter context va come `{id}` (`{id: null}` per toglierlo).
   Il gruppo del flusso (`draft.home`, focus `HOME` in Life) non è un nodo del piano: `prepareSync` lo rilegge
   (`GET /process-groups/{id}`) e lo aggiorna prima dei parametri; se è un gruppo nuovo, le impostazioni vanno nella
   sua creazione;
5. servizi, parametri e variabili: creazione, modifica (disattiva → modifica → riattiva), eliminazione. I servizi
   ereditati si modificano nel gruppo dove stanno (l'operazione lo dice: `… del gruppo "X"`) e non vengono mai creati
   né eliminati da qui. Le variabili usano la richiesta asincrona `variable-registry/update-requests`; sulla 2.x, che
   non ha il variable registry, compare solo una nota;
6. **blocchi**: processor coinvolti in esecuzione, code non vuote da eliminare, servizi in uso da processor attivi,
   process group sparito. Con un blocco non si può eseguire.

Il risultato (`ops`, `blockers`, `notes`) è l'anteprima mostrata da `SyncBar`. Solo dopo la conferma parte
`execute()`, in quest'ordine:

1. eliminazioni di connessioni e componenti (non i process group);
2. spostamenti tra process group, poi eliminazione dei process group rimasti vuoti (prima degli spostamenti
   cancellerebbe anche quello che va spostato fuori);
3. process group contenitore (se si crea con "dentro un nuovo process group");
4. parametri e variabili (i processor che li usano devono trovarli);
5. servizi, in ordine di dipendenza;
6. componenti nuovi e aggiornati;
7. connessioni nuove e aggiornate;
8. attivazione dei servizi validi ed eliminazione di quelli tolti dalla bozza.

Se qualcosa fallisce **durante una creazione**, `rollback` cancella quello che era stato creato. Durante una modifica
quello che è stato fatto resta e il messaggio lo dice: si sistema il problema e si riapplica (le operazioni già
fatte non compaiono più nell'anteprima).

Al termine `markDelivered` azzera i segni di "modificato" della bozza e i `bindings` vengono aggiornati.

### Import (`importer.ts`, `import-handlers.ts`)

`importSnapshot(snap, catalog, opts)` ricostruisce una bozza da un process group vero (o dai componenti selezionati):

- prima riconosce i **gestori** (`import-handlers.ts`): gruppi di componenti in fondo al flusso in cui si entra solo
  con relationship di servizio (o componenti finali raggiunti da più processor), ognuno con al massimo un'uscita
  verso la tappa dopo. L'ultima tappa può proseguire verso una porta di uscita del gruppo, la stessa per tutti: diventa
  il "vai a" del gestore (`Sink.goto`). Componenti uguali a meno dei segnaposto diventano un gestore solo; il raggruppamento (uno per
  tutti, uno per processor, a gruppi) si ricava da come si dividono i processor. Il risultato viene ricontrollato
  ricalcolando nomi e componenti: se non torna, quei componenti restano nodi normali;
- la catena principale segue, da ogni nodo, la connessione con la relationship "più principale" (success,
  response, matched, …; a parità il percorso più lungo);
- le altre destinazioni libere diventano rami, quelle già incontrate diventano "vai a";
- la stessa relationship verso più destinazioni diventa un ramo in copia;
- i process group con più porte: le porte di ingresso in più diventano lane con porta, quelle di uscita in più
  `outs` con la loro destinazione fuori dal gruppo;
- le porte del process group importato (il livello più alto, chiavi `root:…`) vanno in `draft.ports`: quella di
  ingresso principale apre la catena, le altre di ingresso sono lane con porta, quelle di uscita sono tutte `outs`
  (non c'è un fuori), raggiungibili con un "vai a" o da un gestore. Non si importano se si importano solo alcuni
  componenti;
- i servizi dei gruppi superiori usati dai processor entrano come servizi `inherited`, le variabili del gruppo in
  `variables`;
- quello che non si sa rappresentare (connessioni doppie, componenti non selezionati) resta fuori dalla bozza e non
  viene legato: la sincronizzazione non lo tocca;
- le regole globali vengono puntate al gestore che il flusso ha già, e le scelte uguali alle regole diventano "segue
  la regola".

Il test di riferimento è il **giro completo**: bozza → piano → NiFi (simulato o vero) → import → piano uguale, zero
operazioni.

## 4. Highway

Nell'interfaccia italiana si chiama **Autostrade** (in inglese **Highway**); nel codice resta `highway`.

```
 HighwayDialog ──graphOf(fetchLevel)──► HwGraph ──planRun(test)──► RunPlan ──runHighway()──► RunResult ──evaluate()──► esiti
```

- `graphOf` legge il process group aperto e lo trasforma in grafo. I sottogruppi sono nodi interi, a meno che
  l'utente li apra (`expand`): allora i loro componenti entrano nel grafo e le porte diventano un passaggio (la
  connessione che entra nella porta prosegue fino ai componenti dentro, e nella copia viene ricreata).
- `planRun` calcola il percorso: SINGLE = un processor; FLOW = visita in ampiezza dall'inizio (un componente, un
  sottogruppo o una porta di ingresso del gruppo aperto), saltando gli esclusi e fermandosi alle fini. Le **uscite** sono le relationship (o porte) che lasciano il percorso, anche quelle
  terminate.
- `runHighway` (`highway-run.ts`):
  1. copia i componenti del percorso con `POST /snippets` + `snippet-instance` in un process group temporaneo
     `StraNiFi Highway · …`, figlio di quello aperto (vede gli stessi controller service; gli viene assegnato lo
     stesso parameter context, o nessuno se l'utente non può vederlo: NiFi rifiuterebbe con 403). La copia porta con sé property sensibili e connessioni interne;
  2. ritrova le copie confrontandole con gli originali (tipo, nome, posizione relativa); mette i processor copiati in
     TIMER_DRIVEN a 0 s e toglie l'auto-terminate dalle uscite, perché vengano catturate;
  3. un funnel di cattura per ogni uscita; un `GenerateFlowFile` per ogni campione (contenuto con
     `${` neutralizzato in `$${`, attributi come property dinamiche più `stranifi.sample`). I campioni binari viaggiano
     in base64 e un `EncodeContent` in modalità decode li riporta ai byte originali; le property cambiate "solo
     per il test" vengono applicate alle copie;
  4. aspetta che tutto sia valido, avvia, esegue i generatori una volta (Run Once), poi controlla lo stato fino a:
     tutti usciti, fermo da 4 s, massimo raggiunto, tempo scaduto o "Interrompi";
  5. ferma il gruppo, legge le code di cattura (attributi e contenuto fino a 1 MB, al massimo 20 flowfile per
     uscita), le code rimaste piene e i bulletin dei componenti copiati. In un cluster le letture dei flowfile
     passano il `clusterNodeId` restituito dal listing (NiFi lo richiede) e i generatori hanno
     `executionNode: PRIMARY`, così ogni campione nasce una volta sola;
  6. ferma, svuota e cancella il gruppo temporaneo (con tentativi ripetuti), a meno che l'utente chieda di tenerlo.
- TEMPO (`planRun(…, timing = true)`): un percorso come FLOW, con le fini come **traguardo** (`RunPlan.finish`), senza
  minimo né massimo. Durante l'attesa il controllo è più fitto (200 ms) e annota quando il traguardo ha visto l'ultimo
  aumento. Alla fine `listQueueTimed` elenca le code del traguardo con l'ora dell'elenco: `queuedDuration` dà l'ora
  di arrivo, `lineageDuration` quella di partenza (i figli di uno split ereditano la nascita del padre). `timingOf`
  ne ricava il tempo; oltre i 100 flowfile per coda (limite dell'elenco di NiFi) l'arrivo è quello del controllo
  periodico. `keepSchedule` lascia lo scheduling originale alle copie. Con `original` (`highway-original.ts`,
  `runOriginal`) non c'è copia: generatori temporanei collegati alla partenza vera, componenti fermi del percorso
  (processor, porte, contenuto dei sottogruppi chiusi: `stoppedInside`) avviati e poi rifermati, arrivi dal contatore `flowFilesIn` dei processor del traguardo (finestra di 5 minuti,
  letto ogni 200 ms con `arrivalsStep`), fine quando le code del percorso sono vuote e i thread fermi;
- vista dal vivo di TEMPO: a ogni controllo i due runner passano a `onLive` una `LiveView` (`liveView` in
  `highway.ts`): code per componente di destinazione e thread (`parseStatus` + `liveCounts`, nel gruppo di test
  riportati agli id originali) e i processor che mancano al traguardo (`stepsToFinish`). Sta in `run-store.ts`
  (`live`, `liveKey`) e la mostra `LivePanel` mentre il test gira;
- se `snippet-instance` risponde 403 per un parameter context non leggibile, i componenti di quel livello vengono
  ricreati uno per uno (`POST /processors` con la configurazione letta, poi le connessioni). Se il gruppo di test è
  senza context, ne riceve uno temporaneo (`TEMP_PREFIX … · parametri`) con i parametri citati (`paramsOf`) e i
  valori di `HwTest.params`; `removeTestGroup` lo cancella insieme al gruppo;
- `evaluate` confronta il risultato con l'output atteso (conteggi per uscita, attributi, contenuto).

I test di Highway vengono salvati per origine (`stranifi:highway:<origin>`), uno per processor (`s:<id>`) e uno per
process group (`f:<id>`, e `t:<id>` per TEMPO). La vista SUITE li rilancia tutti, uno dopo l'altro, e mostra l'esito di ognuno; l'elenco dei
processor mette in cima gli ultimi provati (quanti, lo dicono le impostazioni).

## 4b. nifAI

nifAI produce un testo per un assistente AI e legge la risposta. La logica è in `model/ai-format.ts` (pura, testata
in `ai-format.test.ts`); l'interfaccia è `ui/nifai/NifaiTab.tsx`, più `ui/life/AiAssist.tsx` in Life e `AiDebug` in
`ui/highway/Results.tsx`. Tutti e tre usano `ui/nifai/AiSend.tsx` per far arrivare la richiesta all'AI: copia negli
appunti, chat di Claude, ChatGPT o Gemini aperta con la richiesta nell'indirizzo (`chatUrl`, fino a 8000 caratteri), oppure
il modello collegato nelle impostazioni (`askModel` in `model/ai-connect.ts`, con il `pageFetch` di `nifi/api.ts`
così la richiesta ha l'origine di NiFi anche su Firefox). La risposta del modello finisce nella stessa casella del
copia e incolla e un `useEffect` la controlla dopo il ridisegno, quando la bozza ha già gli id brevi appena salvati.
La chat si apre secondo l'impostazione `aiOpen`: `tab` (`window.open`), `window` (messaggio a `background.ts`, che
apre una finestra normale anche da una finestra in incognito, solo per gli URL accettati da `isChatUrl` in
`model/chat-sites.ts`, modulo senza dipendenze perché il bundle di background resti minimo) o `link` (il collegamento
in una casella da copiare).

```
 bozza ──exportAi(scope, anonymize)──► { doc, text, ai } ──buildPrompt──► appunti
                                            │
                                            └─► draft.ai = { token, ids, anon }
 testo incollato ──parseLoose──► doc ──importAi(doc, bozza, catalogo)──► { draft?, errors, warnings, changes }
```

- **Formato `stranifi-ai/1`.** In cima `format`, `_instructions` (le regole per l'AI, nella lingua dell'interfaccia),
  `draft` (un token della bozza) e `scope` (`flow`, `group`, `processors`); poi `flow` con `chain`, `entries`
  (le lane), `handlers` (i gestori), `rules`, `services`, `parameters`, `variables`, `queues`. Ogni processor ha un id
  breve (`p1`, `f1` funnel, `g1` gruppo, `e1` lane, `x1` uscita di un gruppo, `h1` gestore, `s1` servizio, `n1`
  servizio esistente fuori dalla bozza), il tipo breve, le property con il **nome visualizzato** e solo se diverse dal
  predefinito, `next`, le eccezioni alle regole, i rami e lo scheduling. Le azioni sono `terminate`, `loop`, `next`,
  `open`, `keep`, `handler:hN`, `goto:<id>`. I riferimenti ai servizi sono `service:sN`; i valori sensibili
  `<sensitive>`; i valori JSON (es. la spec Jolt) oggetti veri, non stringhe.
- **Id.** `exportAi` assegna gli id in ordine di visita e li salva in `draft.ai.ids` (id breve → chiave della bozza)
  quando l'utente copia. `importAi` li usa per riconoscere i componenti: un id sconosciuto, di un'altra bozza (token
  diverso) o di tipo diverso diventa un componente nuovo; gli id doppi sono un errore. L'import fa due passate:
  prima assegna una chiave a ogni id nuovo, così un `goto` può puntare a un processor che compare dopo.
- **Import tollerante.** `parseLoose` cerca il JSON nei blocchi di codice e poi tra la prima `{` e l'ultima `}`;
  `cleanJson` toglie commenti, virgole finali e virgolette tipografiche. Tipi, azioni, property e relationship
  sconosciuti vengono confrontati con quelli possibili (`closest`, distanza di modifica) per proporre un "Intendevi…?".
  Con un errore non c'è nessuna bozza nuova. `describeChanges` confronta la bozza prima e dopo e produce l'elenco
  leggibile (nuovi, modificati con le property cambiate, tolti). Le chiavi cambiate finiscono in `touched`, così
  l'anteprima della sincronizzazione le invia.
- **Anonimizzazione.** La classe `Anonymizer` sostituisce host, IP, email e valori dei parametri con `HOST_n`,
  `IP_n`, `EMAIL_n`, `VALUE_n`, sempre uguali per lo stesso valore; la tabella sta in `draft.ai.anon` e
  `importAi` rimette i valori veri. Nel pacchetto di debug di Highway `maskSample` maschera i contenuti mantenendo la
  forma (lettere → `x`/`X`, cifre → `9`): questo non è reversibile.
- **Richieste pronte.** `buildPrompt(kind, doc, richiesta)` mette insieme la richiesta, le istruzioni per la risposta
  (un solo blocco di codice json con il documento intero) e il documento. `document`, `review` e `optimize` chiedono
  un testo: `promptExpectsJson` lo dice all'interfaccia.
- **Life e Highway.** `lifePrompt` esporta solo il processor scelto, con l'esempio, l'atteso e suggerimenti per tipo;
  `lifeAnswer` accetta anche solo `{"properties": …}`, lo fonde con l'esportazione attuale e lo passa da
  `importAi`. `debugPack` mette insieme processor, campioni, uscite, bulletin e controlli falliti di un test.

`test:ai` (integrazione) prova il giro completo su tutti i flussi di prova di NiFi: import, esportazione, import della
risposta senza modifiche, con e senza anonimizzazione; la bozza e il piano devono restare identici.

## 4c. Visualizzatore dei contenuti

"View content" di NiFi apre una pagina con l'indirizzo REST del contenuto nel parametro `ref`: sulla 1.x
`/nifi-content-viewer/?ref=…`, sulla 2.x la rotta `/nifi/#/content-viewer?ref=…&mimeType=…`. All'avvio `content.tsx`
chiede a `viewerTarget` (`nifi/content-ref.ts`) se la pagina è una di queste: in quel caso non monta i pulsanti della
barra ma solo `ui/viewer/ViewerRoot.tsx`, in un suo shadow DOM (`#stranifi-viewer`) sopra la pagina di NiFi. Sulla 2.x
la stessa cosa succede se la rotta cambia nella scheda già aperta (`hashchange`).

```
 ref ──parseRef──► coda (connessione + flowfile) | provenance (evento + input/output)
        │
        ├─ fetchDetails ──► attributi, dettagli (coda, età, claim / evento), nome della connessione
        └─ api.bytes(contentPath) ──► byte ──analyze──► formato (+ gzip decompresso, codifica)
                                                 │
                     testo ── prettyJson / prettyXml / parseCsv / hexDump ──► TextView (righe visibili)
                     Parquet / Avro ── readParquet / readAvroFile ──► record ──► TableView, JSON, schema
```

- `model/content-view.ts` (puro): riconoscimento del formato (firme dei file, poi testo, poi `mime.type` e nome),
  codifiche, JSON indentato **senza** `JSON.parse` dei valori (i numeri lunghi restano esatti), XML indentato, CSV
  secondo RFC 4180 con separatore indovinato, tabelle, esadecimale, righe e ricerca.
- `model/parquet.ts`: lettore Parquet senza dipendenze. Footer e intestazioni delle pagine in Thrift compact (lettore
  generico id del campo → valore), pagine dati v1 e v2 e dizionari, codifiche PLAIN, RLE/bit-packed, dizionario,
  DELTA_BINARY_PACKED, DELTA_LENGTH_BYTE_ARRAY, DELTA_BYTE_ARRAY, BYTE_STREAM_SPLIT; i record annidati (liste, mappe,
  gruppi) vengono ricostruiti dai livelli di ripetizione e definizione (algoritmo di Dremel), poi le annotazioni LIST
  e MAP diventano array e oggetti. Valori: stringhe, decimali (numero se esatto, altrimenti testo), date, orari,
  timestamp in ms/µs/ns e INT96, UUID, interi a 64 bit oltre 2^53 come testo.
- `model/avro-file.ts`: Object Container File di Avro (schema nell'intestazione, blocchi null/deflate/snappy), tipi
  con nome, unioni, tipi logici.
- `model/compress.ts`: snappy e LZ4 (blocco e cornice Hadoop) scritti a mano, gzip e deflate con
  `DecompressionStream`. ZSTD, BROTLI e LZO non ci sono: messaggio chiaro e vista esadecimale.
- `TextView` disegna solo le righe visibili (altezza fissa di 18 px): le righe lunghe vengono spezzate a 4000
  caratteri, o alla larghezza della finestra con **A capo**, così un JSON minificato da decine di MB si scorre. La
  ricerca (`findMatches`) lavora sul testo intero, con offset assoluti; per ogni riga visibile una ricerca binaria
  trova le occorrenze da evidenziare. Ctrl+A segna "tutto selezionato" e Ctrl+C copia il testo intero, perché le
  righe non disegnate non sono selezionabili.
- `TableView` fa lo stesso con le righe della tabella; la ricerca evidenzia le righe (`matchRows`).
- La tastiera (Ctrl+F, F3, Ctrl+G, Ctrl+A/C, Esc) è ascoltata in cattura su `window`, così Ctrl+F non apre la ricerca
  del browser.
- ◀ ▶: `listQueue` elenca la coda (al massimo 100 flowfile, limite di NiFi); `siblingRef` costruisce il `ref` di un
  altro flowfile (con il `clusterNodeId` giusto in un cluster) e `history.replaceState` aggiorna l'indirizzo.
- Preferenze del visualizzatore (pannello degli attributi aperto/largo/chiuso, a capo) nel `localStorage` della
  pagina; l'impostazione "apri con StraNiFi" in `settings.ts`.

## 5. Interfaccia

- `App.tsx` tiene la bozza (`useState`), il piano (`useMemo(compile)`) e il catalogo; salva la bozza a ogni modifica.
  Le modifiche passano tutte da `update(fn)`, che lavora su una copia profonda e la sostituisce.
- Le schede di Processor X ricevono `draft`, `plan` e `update`; `SyncBar` prepara ed esegue la sincronizzazione.
- `HighwayDialog` è indipendente dalla bozza: legge il process group aperto.
- Avanzamento, annullamento e risultati dei test di Autostrade stanno in `ui/highway/run-store.ts`, fuori dal
  componente: chiudendo la finestra il test continua, `App` mostra un riquadro con l'avanzamento (Apri / Ferma) e
  riaprendo si torna sulla stessa modalità. Mentre un test gira, `beforeunload` chiede conferma prima di lasciare la pagina.
- Esc: un listener in fase di cattura su `window` chiude solo la finestra di StraNiFi e non lascia arrivare l'evento
  a NiFi (che altrimenti uscirebbe dal process group). Le sottofinestre (avvisi, impostazioni, Processor e code,
  anteprima, scelta del tipo) montano `<EscClose>`, che le mette in una pila (`pushSubWindow` in `ui/dialog.ts`):
  Esc chiude prima quella in cima e solo a pila vuota la finestra.
- Errori e avvisi delle schede passano da `LogButton`: il primo errore resta in vista, il resto sta in una finestra
  aperta dal pulsante **⚠ Avvisi**, con il numero sul pulsante.
- Structure ha uno zoom (CSS `zoom` sul disegno, salvato in `localStorage`); i collegamenti a gomito dei rami
  (`BranchWires`) vengono misurati sul DOM e riportati alle coordinate del disegno.

## 6. Lingua

Il codice è scritto in italiano e l'interfaccia nasce in italiano. L'inglese è un dizionario (`i18n/en-*.ts`, coppie
`[italiano, inglese]`) applicato al DOM già disegnato:

- `tr(testo)` cerca la frase esatta (spazi normalizzati); altrimenti prova le frasi con segnaposto `{0}`, `{1}`,
  compilate in espressioni regolari (prima quelle con più testo fisso). Anche le parti variabili passano dal dizionario,
  così `servizio Errori eliminato` diventa `service Errors deleted`. Quello che non è nel dizionario resta com'è.
- `translateTree(shadowRoot)` (`dom.ts`) traduce testi e attributi `title`, `placeholder`, `aria-label`, e con un
  `MutationObserver` ritraduce quello che Preact riscrive. Un elemento che contiene solo testo spezzato in più nodi
  (JSX con valori in mezzo) viene tradotto come frase intera. Ricorda l'originale di ogni nodo, così tornare
  all'italiano non richiede di ridisegnare niente.
- Non tocca quello che è dato e non interfaccia: `textarea`, `code`, `pre`, `.mono`, `[data-no-tr]`. Delle
  `textarea` traduce però `placeholder` e `title`, che sono testi di StraNiFi.
- `window.confirm`, `alert` e `prompt` del content script passano da `trLines` (riga per riga); il nome dei due
  bottoni nella barra di NiFi (tooltip e `aria-label`) segue la lingua: "Autostrade" diventa "Highway".
- Le descrizioni delle funzioni dell'Expression Language sono già bilingui nel catalogo (`el-functions.ts`) e stanno
  in elementi `[data-no-tr]`: il componente sceglie la lingua da sé.
- Il CSS non contiene testi da leggere (un `content:` in italiano non si potrebbe tradurre): tutto il testo sta nel DOM.
- I nomi predefiniti che finiscono su NiFi (`Nuovo flusso`, il gestore `Errori`) vengono creati nella lingua scelta.

Per aggiungere una frase: scriverla in italiano nel componente e aggiungere la coppia in `en-7.ts` (o nel file della
sua parte). Attenzione alle frasi composte da JSX con valori in mezzo (`{n} su {m} riusciti.`): nel DOM sono più nodi
di testo, e se l'elemento contiene solo testo serve la frase intera con i segnaposto. `npm run test:i18n` apre
l'interfaccia in inglese e segnala i testi visibili che sembrano ancora italiani.
