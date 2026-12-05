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
 │                                    │  storage.ts ── chrome.storage.local │
 └──────────────────────────────────────────────────────────────────────────┘
```

Il manifest dichiara due content script sulle pagine `http(s)://*/nifi/*`:

| Script | Mondo | Compito |
| --- | --- | --- |
| `main-world.js` (`src/main-world.ts`) | MAIN | Raggiunge gli oggetti globali della UI 1.x (`window.nf.CanvasUtils`): gruppo aperto, selezione, ricarica del canvas, centratura su un componente. Espone solo un elenco chiuso di operazioni. |
| `content.js` (`src/content.tsx`) | isolato | Tutto il resto: riconoscimento di NiFi, interfaccia, chiamate REST, salvataggio delle bozze. |

Non c'è un service worker né una pagina di opzioni: l'estensione esiste solo dentro le pagine di NiFi.

### Avvio (`content.tsx`)

1. `detectNiFi` chiama `GET /nifi-api/flow/about`. Con 401 o 403 l'utente non ha ancora fatto login: riprova ogni 3
   secondi. Con qualsiasi altro errore la pagina non è NiFi e lo script si ferma.
2. `createAdapter` sceglie l'adattatore dalla versione (major ≥ 2 → `V2Adapter`, altrimenti `V1Adapter`).
3. Crea `<div id="stranifi-root">` con uno shadow DOM, ci inietta il CSS (`ui/styles.ts`) e monta `App`.
4. Sull'host blocca la propagazione di tastiera e appunti (`keydown`, `keyup`, `keypress`, `copy`, `cut`, `paste`):
   NiFi ascolta la tastiera su tutta la pagina (Canc cancella la selezione del canvas, Ctrl+A seleziona tutto).
5. L'adattatore monta i due bottoni (`X_SVG`, `HIGHWAY_SVG` in `ui/icons.tsx`) nella barra dei componenti.

### Adattatori di versione (`src/adapters/`)

Le API REST di NiFi 1.x e 2.x sono quasi identiche; cambia la pagina. Tutto quello che dipende dalla pagina passa per
l'interfaccia `UiAdapter`:

| Metodo | 1.x (`v1.ts`) | 2.x (`v2.ts`, sperimentale) |
| --- | --- | --- |
| `mountButtons` | dentro `#component-container`, accanto alle icone native | bottoni flottanti in basso a destra |
| `currentGroupId` | `nf.CanvasUtils.getGroupId()` via ponte | dall'hash dell'URL, altrimenti root |
| `selection` | selezione D3 del canvas via ponte | vuota (la UI Angular non la espone) |
| `refreshCanvas` | `nf.CanvasUtils.reload()` | niente: la UI 2.x si aggiorna da sola |
| `showComponent` | `nf.CanvasUtils.showComponent()` | cambia l'hash dell'URL |

### Ponte tra i due mondi (`bridge.ts` ↔ `main-world.ts`)

Il content script non vede `window.nf`. `callPage(op, ...args)` manda un `CustomEvent('stranifi:request')` con un
JSON `{id, op, args}`; `main-world.ts` esegue l'operazione se è nel suo elenco e risponde con
`stranifi:response` `{id, ok, result | error}`. Dopo 10 secondi senza risposta la promessa fallisce. I payload sono
stringhe JSON, così attraversano il confine tra i due mondi senza problemi di clonazione.

## 2. Codice sorgente

```
extension/
├─ public/manifest.json       manifest MV3 (copiato in dist/)
├─ build.mjs                  esbuild: due bundle IIFE (content.js, main-world.js)
├─ src/
│  ├─ content.tsx             avvio
│  ├─ main-world.ts           lato MAIN world del ponte
│  ├─ bridge.ts               lato content script del ponte
│  ├─ storage.ts              bozze e test in chrome.storage.local
│  ├─ adapters/               integrazione con la pagina, per versione
│  ├─ nifi/                   accesso a NiFi (nessuna logica di dominio)
│  │  ├─ api.ts               client REST con la sessione dell'utente
│  │  ├─ detect.ts            versione e stato del login
│  │  ├─ catalog.ts           tipi disponibili da /flow/runtime-manifest
│  │  ├─ snapshot.ts          "fotografia" di un process group, indipendente dalla versione
│  │  ├─ queues.ts            elenco, contenuto e svuotamento delle code
│  │  └─ types.ts
│  ├─ model/                  logica pura, testabile senza browser né NiFi (tranne sync, relayout, highway-run)
│  └─ ui/                     componenti Preact (structure/, life/, boring/, highway/)
└─ test/                      unit, integrazione, e2e (vedi test.md)
```

La regola che tiene in piedi i test: **`model/` non importa niente da `ui/`**, e quasi tutti i suoi moduli non
chiamano NiFi. I tre che lo fanno (`sync.ts`, `relayout.ts`, `highway-run.ts`) ricevono il client `NiFiApi` come
parametro, così i test d'integrazione gli passano un client Node con le credenziali di `.env`.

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
| `apply.ts` | Primo punto libero sul canvas per un flusso nuovo. |
| `life.ts`, `el.ts`, `schedule.ts`, `jolt.ts` | Aiuti di Life: property da mostrare, JsonPath, condizioni senza Expression Language, scheduling in linguaggio semplice, link al Jolt playground. |
| `boring.ts`, `avro.ts` | Collegamento dei controller service, parametri, impostazioni delle code, schema Avro da un esempio. |
| `highway.ts` | Modello dei test: grafo, percorso, uscite, campioni, attese e confronto. |
| `highway-run.ts` | Esecuzione di un test su NiFi. |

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
- **Boring stuff**: `services`, `parameters`, `queues`;
- **legame con NiFi**: `target` (process group di destinazione) e `bindings` (chiave del piano → id NiFi).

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
- a destra i rami, ognuno nelle sue colonne, poi le lane;
- più a sinistra di tutto le tappe condivise o a gruppi, una colonna per tappa, all'altezza media di chi le usa;
- alla fine `routeConnections` aggiunge le pieghe alle connessioni che passerebbero sopra a un componente
  (`route.ts`: prova percorsi con una, due o tre pieghe lungo i corridoi tra colonne e righe; se non ne trova uno
  pulito lascia la linea com'era).

### La sincronizzazione (`sync.ts`)

`prepareSync(api, draft, plan, ctx)` **legge** lo stato attuale e prepara le operazioni senza toccare niente:

1. fotografia del process group legato (`fetchSnapshot`, ricorsiva), servizi e parametri (`fetchBoring`);
2. per ogni componente del piano: esiste (legato e compatibile) → confronto campo per campo; manca → creazione;
   legato ma incompatibile (tipo cambiato, spostato di gruppo) → sostituzione;
3. per ogni componente legato che non è più nel piano → eliminazione (solo se non ha collegamenti non gestiti);
4. connessioni: confronto di relationship, pieghe (solo con "riallinea"), impostazioni della coda; una connessione
   già presente tra gli stessi due componenti viene adottata;
5. servizi e parametri: creazione, modifica (disattiva → modifica → riattiva), eliminazione;
6. **blocchi**: processor coinvolti in esecuzione, code non vuote da eliminare, servizi in uso da processor attivi,
   process group sparito. Con un blocco non si può eseguire.

Il risultato (`ops`, `blockers`, `notes`) è l'anteprima mostrata da `SyncBar`. Solo dopo la conferma parte
`execute()`, in quest'ordine:

1. eliminazioni di connessioni e componenti;
2. process group contenitore (se si crea con "dentro un nuovo process group");
3. parametri (i processor che li usano devono trovarli);
4. servizi, in ordine di dipendenza;
5. componenti nuovi e aggiornati;
6. connessioni nuove e aggiornate;
7. attivazione dei servizi validi ed eliminazione di quelli tolti dalla bozza.

Se qualcosa fallisce **durante una creazione**, `rollback` cancella quello che era stato creato. Durante una modifica
quello che è stato fatto resta e il messaggio lo dice: si sistema il problema e si riapplica (le operazioni già
fatte non compaiono più nell'anteprima).

Al termine `markDelivered` azzera i segni di "modificato" della bozza e i `bindings` vengono aggiornati.

### Import (`importer.ts`, `import-handlers.ts`)

`importSnapshot(snap, catalog, opts)` ricostruisce una bozza da un process group vero (o dai componenti selezionati):

- prima riconosce i **gestori** (`import-handlers.ts`): gruppi di componenti in fondo al flusso in cui si entra solo
  con relationship di servizio (o componenti finali raggiunti da più processor), ognuno con al massimo un'uscita
  verso la tappa dopo. Componenti uguali a meno dei segnaposto diventano un gestore solo; il raggruppamento (uno per
  tutti, uno per processor, a gruppi) si ricava da come si dividono i processor. Il risultato viene ricontrollato
  ricalcolando nomi e componenti: se non torna, quei componenti restano nodi normali;
- la catena principale segue, da ogni nodo, la connessione con la relationship "più principale" (success,
  response, matched, …; a parità il percorso più lungo);
- le altre destinazioni libere diventano rami, quelle già incontrate diventano "vai a";
- la stessa relationship verso più destinazioni diventa un ramo in copia;
- quello che non si sa rappresentare (gruppi con più porte, connessioni doppie, componenti non selezionati) resta
  fuori dalla bozza e non viene legato: la sincronizzazione non lo tocca;
- le regole globali vengono puntate al gestore che il flusso ha già, e le scelte uguali alle regole diventano "segue
  la regola".

Il test di riferimento è il **giro completo**: bozza → piano → NiFi (simulato o vero) → import → piano uguale, zero
operazioni.

## 4. Highway

```
 HighwayDialog ──graphOf(fetchLevel)──► HwGraph ──planRun(test)──► RunPlan ──runHighway()──► RunResult ──evaluate()──► esiti
```

- `graphOf` legge **un livello** del process group aperto (i sottogruppi sono nodi interi) e lo trasforma in grafo.
- `planRun` calcola il percorso: SINGLE = un processor; FLOW = visita in ampiezza dall'inizio, saltando gli esclusi
  e fermandosi alle fini. Le **uscite** sono le relationship (o porte) che lasciano il percorso, anche quelle
  terminate.
- `runHighway` (`highway-run.ts`):
  1. copia i componenti del percorso con `POST /snippets` + `snippet-instance` in un process group temporaneo
     `StraNiFi Highway · …`, figlio di quello aperto (vede gli stessi controller service; gli viene assegnato lo
     stesso parameter context). La copia porta con sé property sensibili e connessioni interne;
  2. ritrova le copie confrontandole con gli originali (tipo, nome, posizione relativa); mette i processor copiati in
     TIMER_DRIVEN a 0 s e toglie l'auto-terminate dalle uscite, perché vengano catturate;
  3. un funnel di cattura per ogni uscita; un `GenerateFlowFile` per ogni campione (contenuto con
     `${` neutralizzato in `$${`, attributi come property dinamiche più `stranifi.sample`);
  4. aspetta che tutto sia valido, avvia, esegue i generatori una volta (Run Once), poi controlla lo stato fino a:
     tutti usciti, fermo da 4 s, massimo raggiunto, tempo scaduto o "Interrompi";
  5. ferma il gruppo, legge le code di cattura (attributi e contenuto fino a 1 MB, al massimo 20 flowfile per
     uscita), le code rimaste piene e i bulletin dei componenti copiati;
  6. ferma, svuota e cancella il gruppo temporaneo (con tentativi ripetuti), a meno che l'utente chieda di tenerlo.
- `evaluate` confronta il risultato con l'output atteso (conteggi per uscita, attributi, contenuto).

I test di Highway vengono salvati per origine (`stranifi:highway:<origin>`), uno per processor (`s:<id>`) e uno per
process group (`f:<id>`).

## 5. Interfaccia

- `App.tsx` tiene la bozza (`useState`), il piano (`useMemo(compile)`) e il catalogo; salva la bozza a ogni modifica.
  Le modifiche passano tutte da `update(fn)`, che lavora su una copia profonda e la sostituisce.
- Le schede di Processor X ricevono `draft`, `plan` e `update`; `SyncBar` prepara ed esegue la sincronizzazione.
- `HighwayDialog` è indipendente dalla bozza: legge il process group aperto.
- Esc: un listener in fase di cattura su `window` chiude solo la finestra di StraNiFi e non lascia arrivare l'evento
  a NiFi (che altrimenti uscirebbe dal process group).
- Structure ha uno zoom (CSS `zoom` sul disegno, salvato in `localStorage`); i collegamenti a gomito dei rami
  (`BranchWires`) vengono misurati sul DOM e riportati alle coordinate del disegno.
