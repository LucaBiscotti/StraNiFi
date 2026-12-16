# Sicurezza

Cosa può fare StraNiFi, con quali permessi, quali dati tocca e dove li tiene, quali protezioni ha per non rovinare i
flussi, e quali rischi restano. Va letto da chi sviluppa e da chi deve approvare l'installazione in
un'organizzazione. I riferimenti al codice sono relativi a `extension/`.

## 1. In sintesi

- StraNiFi agisce **come l'utente** che ha fatto login su NiFi: non ha permessi propri, non conserva credenziali e non
  può fare niente che l'utente non possa fare dall'interfaccia di NiFi. Le policy di NiFi valgono anche per lei.
- Dal browser chiede **solo** il permesso `storage`. Non ha `host_permissions`, pagine in background o codice
  scaricato da internet. Ha un piccolo script di background che fa una sola cosa: aprire la chat di un'AI in una
  finestra normale, su richiesta (vedi [2.1](#21-manifest-publicmanifestjson)).
- Parla **solo** con `/nifi-api` dell'origine in cui è aperta, più due eccezioni che partono solo su richiesta
  dell'utente (vedi [3.3](#33-dati-che-escono-dal-browser)): il Jolt playground e nifAI. nifAI per impostazione
  predefinita copia testo negli appunti; manda richieste a un servizio AI solo se l'utente ne collega uno nelle
  impostazioni e preme **Invia a…**, o apre la chat di Claude, ChatGPT o Gemini con **Apri in…**.
- Nessuna modifica a un flusso parte senza un'**anteprima confermata**. La sincronizzazione tocca solo i componenti
  legati alla bozza, si blocca su processor in esecuzione e code piene, e non riscrive mai le property sensibili.
  Le impostazioni dei process group (parameter context compreso) cambiate in Life passano dalla stessa anteprima.
  L'unica eccezione voluta sono i servizi **a livello di controller** (Boring stuff → Livello controller): lì ogni
  pulsante agisce subito, come nell'interfaccia di NiFi.
- **Highway esegue davvero i processor** (su una copia): chi scrive o legge da sistemi esterni lo fa anche durante il
  test. È il rischio operativo più importante, vedi [5](#5-highway). Il cronometro TEMPO **sui processor originali**
  non usa una copia: manda gli esempi nel flusso vero, avvia (e poi riferma) i processor fermi del percorso, e chiede
  conferma prima di partire.
- Rischi aperti principali: i valori sensibili **scritti in StraNiFi** restano in chiaro nella bozza salvata, e i
  campioni di Highway presi da code vere possono contenere dati personali (vedi [7](#7-rischi-noti-e-raccomandazioni)).

## 2. Permessi e superficie

### 2.1 Manifest (`public/manifest.json`)

| Voce | Valore | Perché |
| --- | --- | --- |
| `permissions` | `["storage"]` | Salvare bozze e test in `chrome.storage.local`. |
| `host_permissions` | nessuno | Le chiamate REST sono della stessa origine della pagina: non servono. Senza questo permesso l'estensione non può fare richieste verso altri siti. |
| `content_scripts.matches` | `https://*/nifi/*`, `http://*/nifi/*`; per `content.js` anche `http(s)://*/nifi-content-viewer/*` | NiFi può stare su qualsiasi host; il percorso `/nifi/` è quello standard della UI, `/nifi-content-viewer/` è la pagina "View content" della 1.x (sulla 2.x è una rotta di `/nifi/`). |
| `world: "MAIN"` | solo `main-world.js` | Per leggere gruppo aperto e selezione dalla UI 1.x (`window.nf`). |
| `background` | `background.js` (service worker; in Firefox `background.scripts`) | Solo per nifAI con "Apri la chat in una finestra normale": il content script non può aprire finestre, e da una finestra in incognito `window.open` resterebbe in incognito, senza il login della chat. Accetta un solo messaggio (`stranifi:open-chat-window`) e apre l'URL con `chrome.windows.create({incognito: false})` solo se è `https` verso un host della lista fissa delle chat (`isChatUrl` in `model/chat-sites.ts`: claude.ai, chatgpt.com, gemini.google.com); qualsiasi altro indirizzo viene rifiutato. Non legge pagine, non fa richieste di rete, non tiene stato. |
| `icons` | file PNG locali | Solo l'icona nella pagina delle estensioni. |

Il pacchetto per **Firefox** (`dist-firefox/`) ha lo stesso manifest con in più `browser_specific_settings`: id
`stranifi@stranifi.local`, Firefox ≥ 128 e `data_collection_permissions` = `none` (l'estensione dichiara di non
raccogliere dati). In Firefox le chiamate REST usano `content.fetch`, la `fetch` della pagina: stessa origine e stessi
cookie della UI di NiFi, nessun permesso in più.

Conseguenza dei `matches` larghi: su **qualsiasi** sito con un percorso `/nifi/` l'estensione si attiva, fa una sola
`GET /nifi-api/flow/about` sulla stessa origine e, se la risposta non è quella di NiFi, si ferma senza fare altro.
`main-world.js` resta caricato (registra solo un listener). Per un'installazione aziendale conviene restringere i
`matches` agli host di NiFi dell'organizzazione (vedi [8](#8-installazione-in-unorganizzazione)).

### 2.2 Codice che gira nella pagina

- **Content script** (mondo isolato): non condivide variabili JS con la pagina; condivide il DOM.
- **Interfaccia** in uno shadow DOM aperto (`#stranifi-root`): separa gli stili, non è una barriera di sicurezza (gli
  script di NiFi potrebbero leggerlo; sono la stessa pagina di cui ci si fida per il login).
- **Tastiera e appunti**: l'host ferma la propagazione di `keydown`, `keyup`, `keypress`, `copy`, `cut`, `paste`,
  perché le scorciatoie di NiFi (Canc, Ctrl+A, copia/incolla del canvas) non agiscano sul canvas mentre si scrive in
  StraNiFi. Esc viene intercettato in cattura solo mentre una finestra di StraNiFi è aperta: chiude prima la
  sottofinestra in primo piano (avvisi, impostazioni, Processor e code…), poi la finestra.
- **Ponte con il MAIN world** (`bridge.ts` ↔ `main-world.ts`): `CustomEvent` su `window` con payload JSON. Le
  operazioni sono un elenco chiuso e innocuo: leggere il gruppo aperto, leggere la selezione, ricaricare il canvas,
  centrare un componente. Qualsiasi script della pagina può chiamarle o falsificare una risposta: è accettabile
  perché la pagina è NiFi stesso, e uno script ostile in quella pagina avrebbe già la sessione dell'utente. Non
  passano dati sensibili.

### 2.3 Iniezione di codice (XSS)

- Tutto il testo che arriva da NiFi (nomi, property, contenuto e attributi dei flowfile, bulletin, messaggi di errore)
  viene mostrato con Preact, che fa l'escape. Il contenuto dei flowfile in Highway sta in un `<pre>` come testo.
- La traduzione in inglese (`i18n/dom.ts`) cambia solo il testo dei nodi (`Text.data`) e gli attributi `title`,
  `placeholder`, `aria-label`: non produce HTML. Le traduzioni sono costanti nel codice.
- `innerHTML` / `dangerouslySetInnerHTML` sono usati **solo** per le icone SVG costanti di `ui/icons.tsx`.
- Nessun `eval`, `new Function`, `setTimeout` con stringhe, né script caricati da remoto (vietati anche da MV3).
- Le regex scritte dall'utente (ExtractText, controlli di Highway) girano solo nel browser, sui dati di esempio.
- Il motore Jolt (`model/jolt-engine.ts`) interpreta la spec come dati: niente `eval`. Una spec con Expression
  Language non viene valutata nel browser, si prova solo con NiFi.
- **Visualizzatore dei contenuti** (`ui/viewer/`): il contenuto dei flowfile è sempre testo per Preact (righe,
  celle, attributi), mai HTML. Parquet, Avro, gzip, snappy e LZ4 sono decodificati da codice di StraNiFi
  (`model/parquet.ts`, `avro-file.ts`, `compress.ts`) che legge i byte come dati, con controlli sulle lunghezze.
  **Apri in una scheda** crea un URL `blob:` con l'origine di NiFi: per questo apre nel loro formato solo immagini
  (PNG, JPEG, GIF, WebP, BMP), PDF e JSON, e tutto il resto come `text/plain` (`safeOpenType`). HTML, SVG e XML non
  vengono mai interpretati dal browser: potrebbero eseguire script con la sessione dell'utente. Le immagini nella
  pagina passano da `<img>` (niente script), i PDF da un `<iframe>` con il visualizzatore PDF del browser. Il
  contenuto non esce dal browser: copia negli appunti e download solo su richiesta.

## 3. Autenticazione e dati

### 3.1 Sessione con NiFi (`src/nifi/api.ts`)

StraNiFi non chiede e non vede password: il login lo fa NiFi.

| Versione di NiFi | Come autentica le richieste |
| --- | --- |
| 1.15+ e 2.x | Il JWT sta in un cookie `HttpOnly` che il browser manda da solo (`credentials: 'include'`); StraNiFi non lo può leggere. Legge invece il cookie `__Secure-Request-Token` (non HttpOnly per scelta di NiFi, è il token anti-CSRF) e lo rimanda nell'header `Request-Token`, come fa l'interfaccia di NiFi. |
| 1.x precedenti | Il JWT è in `localStorage` (`jwt`) della pagina: StraNiFi lo legge e lo manda come `Authorization: Bearer`, come la UI di NiFi. |

Token e cookie vengono letti al momento di ogni richiesta, mai salvati né mandati altrove. Ogni istanza di
`NiFiApi` ha un `clientId` casuale, usato nelle revisioni di NiFi.

**Revisioni**: prima di ogni modifica la sincronizzazione rilegge la revisione corrente del componente e la usa nel
`PUT`. Se nel frattempo qualcun altro ha cambiato quel componente, NiFi risponde con un conflitto invece di
sovrascrivere.

### 3.2 Dati salvati

| Dove | Chiave | Contenuto | Note |
| --- | --- | --- | --- |
| `chrome.storage.local` | `stranifi:draft:<origin>` | La bozza di Processor X: struttura, nomi, property, parametri, servizi, impostazioni delle code, id NiFi legati, JSON/testi di esempio degli editor di Life. | Una per istanza di NiFi. |
| `chrome.storage.local` | `stranifi:highway:<origin>` | I test di Highway: campioni (contenuto e attributi, anche file binari in base64), property cambiate per il test, output atteso, percorso scelto, valori dei parametri per il test (i sensibili no). | I risultati dei test non vengono salvati, restano in memoria. |
| `chrome.storage.local` | `stranifi:settings` | Impostazioni: lingua, chiusura automatica, processor recenti, tempo massimo dei test, stato sui box, processor disabilitati nascosti; per nifAI come aprire la chat e indirizzo, modello e chiave del modello collegato. | La chiave (solo per un servizio interno che la chiede) è **in chiaro**, come il resto. |
| `chrome.storage.local` | `stranifi:typedefs:<origin>` | Solo con il catalogo di riserva: descrizioni dei tipi lette da NiFi (property, relationship, scheduling di default). | Nessun dato del flusso: le stesse informazioni della documentazione dei componenti. |
| `chrome.storage.local` | `stranifi:compare` | I process group salvati per **Confronta** (al massimo 20): nomi, tipi, property non sensibili, pianificazione, code e parametri non sensibili del contesto. | Una chiave sola per tutte le istanze, apposta: serve a confrontare DEV con PROD. Le property e i parametri sensibili non ci sono (NiFi li maschera). Si cancellano con ✕ accanto a ogni salvato. |
| `chrome.storage.local` | `stranifi:highway-reports` | I resoconti dei test di Autostrade salvati con **Salva** (al massimo 30): nome del processor o del tratto, indirizzo di NiFi, esito, numeri dei processor, nomi delle uscite e messaggi dei bollettini. | Niente contenuti né attributi dei flowfile. Si cancellano con **Elimina** in "Resoconti salvati". |
| `localStorage` della pagina di NiFi | `stranifi:el-tester` | Espressione e attributi di esempio del tester dell'Expression Language di Life. | Leggibile da NiFi; meglio non scriverci dati reali riservati. |
| `localStorage` della pagina di NiFi | `stranifi:structure-zoom` | Livello di zoom di Structure. | Leggibile da NiFi; nessun dato sensibile. |
| `localStorage` della pagina di NiFi | `stranifi:structure-open-groups` | Id interni (della bozza) dei process group aperti in Structure. | Leggibile da NiFi; nessun dato sensibile. |

`chrome.storage.local` è riservato all'estensione (né i siti né le altre estensioni lo leggono), non viene
sincronizzato tra dispositivi e **non è cifrato**: sta nel profilo del browser sul disco, leggibile da chi ha accesso
al profilo. Si cancella disinstallando l'estensione; "Svuota" / "Nuova bozza" sostituisce la bozza di quell'istanza.

**Valori sensibili**:

- quelli **letti da NiFi** arrivano già mascherati (`********`): nella bozza resta solo la maschera, e la
  sincronizzazione non la scrive mai su NiFi (`MASK` in `sync.ts`);
- quelli **scritti dall'utente in StraNiFi** (property sensibili in Life, parametri sensibili in Boring stuff) restano
  in chiaro nella bozza salvata, anche dopo essere stati applicati. Vedi rischio R1.

### 3.3 Dati che escono dal browser

- Verso NiFi: solo le chiamate REST necessarie, sulla stessa origine.
- **Prova del Jolt** dentro StraNiFi: gira nel browser, non manda niente. **Verifica con NiFi** manda spec e input al
  NiFi della pagina (l'endpoint dell'interfaccia "Advanced" di JoltTransformJSON), come farebbe l'utente da NiFi.
- **Jolt playground** (Life → JoltTransformJSON → "Apri nel playground ↗" in una nuova scheda, oppure "Apri qui
  sotto" in un `iframe` dentro il pannello): carica una pagina esterna (`PLAYGROUND_URL` in `model/jolt.ts`) con spec,
  input di esempio e output atteso codificati nel frammento dell'URL (`#s=…`). L'`iframe` è di un'altra origine:
  non può leggere la pagina di NiFi né lo shadow DOM dell'estensione. Il frammento non viene mandato al server dal browser, ma è letto dagli script di quella pagina e
  resta nella cronologia. Non usare dati reali come input di esempio nel playground.
- **nifAI** (scheda nifAI, "Fatti aiutare dall'AI" in Life, "Chiedi all'AI perché non va" in Autostrade). Il testo
  (il flusso, il processor o il pacchetto di debug) esce in tre modi, tutti su richiesta esplicita:
  - **copia**: negli **appunti** del sistema (`navigator.clipboard.writeText`, con ripiego su
    `document.execCommand('copy')`); da lì è l'utente a incollarlo nella chat che sceglie;
  - **Apri in Claude / ChatGPT / Gemini**: copia e apre `https://claude.ai/new?q=…`, `https://chatgpt.com/?q=…` o
    `https://gemini.google.com/?q=…` in una scheda nuova (`window.open` con `noopener`), con il testo nell'indirizzo
    se non supera 8000 caratteri. Il testo
    arriva al server di quel servizio (come se lo si incollasse) e **resta nella cronologia** del browser.
    L'impostazione "Come aprire la chat" sceglie dove: scheda nuova (predefinito), **finestra normale** (tramite lo
    script di background; da una finestra in incognito serve che l'estensione sia abilitata in incognito, e la chat
    finisce nella cronologia della finestra normale) oppure **solo il collegamento**, da copiare e aprire a mano;
  - **modello collegato** (`model/ai-connect.ts`): una `POST /v1/chat/completions` (formato OpenAI) all'indirizzo
    scritto nelle impostazioni, con la chiave in `Authorization: Bearer` solo se è stata indicata. La richiesta parte
    dal content script con il `fetch` della pagina (`pageFetch`, come per NiFi): ha l'origine di NiFi, quindi il
    servizio deve permetterla con CORS (`OLLAMA_ORIGINS`), e non servono `host_permissions`. Da una pagina https il
    browser blocca gli indirizzi http, tranne `localhost`: StraNiFi lo dice prima di provare. La risposta viene solo
    letta come testo: non esegue codice e passa dagli stessi controlli del copia e incolla.

  La risposta passa sempre dal controllo (`importAi`) e poi, per arrivare a NiFi, dall'anteprima di "Applica
  modifiche". Cosa esce:
  - i valori **sensibili** non escono mai: al loro posto c'è `<sensitive>`, e un `<sensitive>` nella risposta non
    sovrascrive il valore della bozza;
  - restano **in chiaro** i nomi di flussi, process group, processor, gestori, servizi e parametri, i nomi degli
    attributi e tutte le property non sensibili (query SQL, URL, percorsi, spec Jolt…);
  - con **Anonimizza** host, indirizzi IP, email e valori dei parametri diventano segnaposto (`HOST_1`, `IP_1`,
    `EMAIL_1`, `VALUE_1`). La tabella dei segnaposto resta solo nella bozza salvata nel browser (`draft.ai.anon`) e
    serve a rimettere i valori veri nella risposta. Il riconoscimento è per forma (nomi di host con un dominio, IPv4,
    email): un dato riservato scritto in un'altra forma (un nome di tabella, un codice cliente in una query) non
    viene riconosciuto;
  - il **pacchetto di debug** di Autostrade contiene anche i flowfile di esempio, quelli in uscita e i bulletin. Con
    **Anonimizza** contenuti e attributi mantengono solo la forma (lettere → `x`, cifre → `9`), non i valori: non è
    reversibile e si perde il significato dei dati, ma la struttura resta leggibile;
  - gli appunti sono del sistema: altre applicazioni possono leggerli finché il testo resta lì.
- Nessuna telemetria, nessun log remoto.

## 4. Protezioni sui flussi (Processor X)

La sincronizzazione (`model/sync.ts`) è progettata per non fare danni anche quando la bozza è sbagliata:

1. **Anteprima obbligatoria**: `prepareSync` legge lo stato e calcola le operazioni senza modificare niente;
   `execute` parte solo dopo la conferma. Lo stesso vale per "⟲ Riallinea" (conta gli spostamenti e chiede
   conferma).
2. **Solo quello che la bozza conosce**: si modificano e si eliminano solo componenti e connessioni presenti nei
   `bindings`. Quello che l'import non sa rappresentare non viene legato e resta intatto; le relationship verso
   componenti esterni diventano "gestita fuori" e non vengono toccate.
3. **Niente eliminazioni a cascata**: un componente con collegamenti non gestiti non viene eliminato.
4. **Blocchi**: niente modifiche se un processor coinvolto è in esecuzione, se una coda da eliminare contiene
   flowfile, se un servizio da modificare o eliminare è usato da processor in esecuzione, se il process group legato
   non esiste più.
5. **Property sensibili**: mai riscritte se mascherate; un parametro sensibile vuoto o mascherato non viene
   sovrascritto; NiFi non permette di cambiare la sensibilità di un parametro e StraNiFi lo segnala.
6. **Rollback in creazione**: se la creazione di un flusso nuovo fallisce a metà, quello che era stato creato viene
   cancellato. Durante una modifica invece le operazioni già fatte restano (il messaggio lo dice) e si riapplica dopo
   aver sistemato il problema.
7. **Servizi**: la modifica di un servizio attivo è disattiva → aggiorna → riattiva; l'attivazione avviene solo se
   NiFi lo considera valido; un servizio ancora referenziato non viene eliminato. I servizi di un **gruppo superiore**
   si possono modificare (l'anteprima indica il gruppo, perché la modifica vale per tutti i flussi che li usano), ma
   non vengono mai creati né eliminati dalla bozza di un gruppo figlio.
8. **Spostamenti**: un componente che cambia process group viene spostato (stesso id, stesse property sensibili,
   stessa coda), non cancellato e ricreato. I gruppi svuotati si eliminano solo dopo gli spostamenti.
9. **Variabili** (1.x): aggiornate con la richiesta asincrona di NiFi, che ferma e riavvia da sé i componenti che le
   usano; StraNiFi tocca solo le variabili del gruppo legato.
10. **Riallinea** cambia solo posizioni dei componenti e pieghe delle connessioni.
11. **Livello controller**: qui non c'è bozza. Creazione, salvataggio, attivazione ed eliminazione partono al clic
    (l'eliminazione chiede conferma). Servono i permessi di NiFi sul controller; senza, NiFi rifiuta.

12. **Catalogo di riserva**: se `/flow/runtime-manifest` non risponde, i dettagli di un tipo mai visto si leggono
    creando un'istanza (senza configurarla né avviarla) in un process group temporaneo `StraNiFi · catalogo
    (temporaneo)` dentro quello aperto, cancellato subito dopo. Serve il permesso di scrittura sul gruppo. Gli altri
    utenti possono vedere il gruppo per qualche istante. Se la pagina si chiude a metà, il gruppo resta e viene tolto
    alla lettura successiva. Ogni tipo si legge una volta sola per istanza NiFi; dove un processor di quel tipo esiste
    già (import dal canvas, Highway) lo si legge senza creare niente.

13. **Processor e code** (Structure): avvio, arresto, abilitazione, disabilitazione e svuotamento delle code partono
    al clic, **senza anteprima** e senza passare dalla bozza, come le azioni dirette di NiFi. Agiscono solo sui
    processor e sulle connessioni del process group legato (o dei componenti legati, se la bozza ne copre solo
    alcuni) e solo su quelli spuntati. L'avvio e lo svuotamento chiedono conferma; lo svuotamento elimina i flowfile
    per sempre. Servono i permessi di NiFi sui componenti, altrimenti NiFi rifiuta.
14. **Stato sui box**: con l'opzione attiva, Structure legge ogni 15 secondi lo stato del gruppo legato
    (`GET /flow/process-groups/{id}/status?recursive=true`, sola lettura). Si spegne dalle impostazioni.

## 5. Highway

Highway non tocca il flusso vero, ma **esegue davvero i processor** su una copia. Le conseguenze:

| Aspetto | Comportamento | Rischio residuo |
| --- | --- | --- |
| Copia | `POST /snippets` + `snippet-instance` in un process group temporaneo `StraNiFi Highway · …`, figlio di quello aperto. La copia la fa NiFi lato server: i valori sensibili non passano dall'estensione. | Il gruppo temporaneo è visibile agli altri utenti mentre il test gira. |
| Servizi e parametri | La copia usa gli stessi controller service del gruppo e lo stesso parameter context. Se l'utente non ha il permesso di vedere il parameter context, NiFi non lascia collegarlo: il gruppo di test nasce senza, e i processor che usano parametri `#{…}` risultano non validi (il messaggio indica la policy che serve). | Connessioni a database, credenziali e pool sono quelli veri. |
| Scritture esterne | I processor che scrivono fuori (`Put*`, `Publish*`, `Delete*`, `Send*`, `Invoke*`, `Execute*`, …, anche dentro i sottogruppi) vengono segnalati e serve la conferma "Ho capito". | Il riconoscimento è per **nome del tipo**: script, processor personalizzati o servizi che scrivono non vengono riconosciuti. Durante il test le scritture avvengono davvero. |
| Letture esterne | Chi consuma (`Get*`, `Consume*`, `List*`, `Fetch*`, `Listen*`, …) viene segnalato. | Un consumer copiato con le stesse impostazioni (es. `ConsumeKafka` con lo stesso group id, `GetFile` che cancella i file letti) **sottrae dati al flusso vero**. |
| Campioni | Contenuto inviato con `GenerateFlowFile`, con `${` trasformato in `$${`: l'Expression Language nel contenuto non viene valutato. I file binari viaggiano in base64 e un `EncodeContent` li decodifica nel gruppo temporaneo. | I **valori degli attributi** diventano property dinamiche del generatore e passano per l'Expression Language di NiFi (`${now()}` funziona; un valore che contiene `${…}` viene interpretato). |
| "Prendi dalla coda in ingresso" | Legge fino a 5 flowfile da una coda vera senza toglierli (listing + lettura del contenuto). | Richiede il permesso di vedere i dati in NiFi; i campioni vengono **salvati** nel test (rischio R2). |
| Lettura dei risultati | Attributi e contenuto fino a 1 MB per flowfile, al massimo 20 flowfile per uscita, bulletin filtrati per i componenti copiati. In un cluster ogni lettura indica il nodo che ha il flowfile (`clusterNodeId`) e i generatori dei campioni girano solo sul nodo primario. | Il contenuto letto resta in memoria nella finestra. |
| Property per il test | Le property cambiate "solo per il test" valgono solo nella copia. **Salva nel processor** le scrive sul processor vero, solo se è fermo (pulsante esplicito, nessuna scrittura automatica). | Un valore sensibile scritto qui resta nel test salvato (come R1). |
| Pulizia | Alla fine: stop, svuotamento delle code, cancellazione del gruppo (con tentativi ripetuti). I gruppi rimasti da prove interrotte vengono segnalati e si rimuovono con un clic. Tempo massimo configurabile (default 30 s, minimo 5 s) e "Interrompi". | Se il browser si chiude durante un test, il gruppo temporaneo resta sul canvas fino alla prossima apertura di Highway. |

Regola pratica: provare con Highway i flussi che scrivono o consumano su sistemi esterni solo in ambienti di
sviluppo o di collaudo, oppure escludere quei processor dal tratto (FLOW → "Escludi").

## 6. Ambiente di sviluppo e test

- **Credenziali**: `.env` (utente e password dei NiFi locali) è in `.gitignore`. `.env.example` contiene una password
  d'esempio: va cambiata.
- **NiFi locali**: single-user, certificati self-signed. In `compose.yml` le porte sono pubblicate come
  `"9443:9443"` e `"8443:8443"`, cioè **su tutte le interfacce** della macchina: chi è sulla stessa rete può
  raggiungere i NiFi di sviluppo. Su reti non fidate conviene pubblicarle solo in locale (`"127.0.0.1:9443:9443"`).
- **TLS disattivato nei test**: i test d'integrazione impostano `NODE_TLS_REJECT_UNAUTHORIZED=0` e quelli e2e avviano
  Chrome con `--ignore-certificate-errors`. Vanno bene solo verso i NiFi locali.
- **Mai lanciare i test d'integrazione o e2e su un NiFi condiviso o di produzione**: all'avvio cancellano dalla radice
  i process group chiamati `StraNiFi demo`, `StraNiFi rollback`, `StraNiFi gestori`, `StraNiFi sposta`,
  `StraNiFi porte`, `StraNiFi variabili`, `StraNiFi eredita`, `StraNiFi highway demo`, `StraNiFi v2 e2e` e quelli
  che iniziano con `Flusso e2e` (con i loro servizi, code e parameter context), e ne creano di nuovi; `test:nifi`
  crea ed elimina anche un servizio a livello di controller (`StraNiFi controller test`). Vedi [test.md](test.md).
- **Dipendenze**: una sola a runtime (`preact`), le altre solo per build e test. Le versioni sono fissate in
  `package-lock.json`; prima di un rilascio conviene `npm audit`.

## 7. Rischi noti e raccomandazioni

| # | Rischio | Gravità | Mitigazione oggi | Raccomandazione |
| --- | --- | --- | --- | --- |
| R1 | Valori sensibili scritti in StraNiFi restano in chiaro in `chrome.storage.local` anche dopo l'applicazione. | Media | Quelli letti da NiFi sono sempre mascherati. | Dopo una sincronizzazione riuscita sostituire i valori sensibili applicati con la maschera. Nel frattempo, impostare i segreti direttamente in NiFi o tramite parametri sensibili creati in NiFi. |
| R2 | Campioni di Highway presi da code vere (dati personali, dati della PA) salvati nel test. | Media | La coda non viene modificata; i campioni si possono cancellare dal test. | Anonimizzazione dei campioni prima del salvataggio (oggi c'è solo per il pacchetto di debug di nifAI); per ora usare dati di prova. |
| R3 | Highway esegue scritture e letture reali; il riconoscimento dei processor a rischio è per nome. | Alta in produzione | Avviso e conferma; esclusione dei nodi dal tratto. | Usare Highway in sviluppo o collaudo; escludere i processor esterni; in futuro, opzione per disattivare i processor a rischio nella copia. |
| R4 | `matches` su qualsiasi host con `/nifi/`. | Bassa | Su pagine che non sono NiFi si ferma dopo una richiesta. | Nelle installazioni aziendali restringere i `matches` agli host di NiFi. |
| R5 | Porte dei NiFi di sviluppo pubblicate su tutte le interfacce. | Bassa (solo sviluppo) | Credenziali obbligatorie. | Pubblicarle su `127.0.0.1` in `compose.yml`. |
| R6 | Jolt playground esterno: spec e input di esempio vanno a una pagina di terzi. | Bassa | Si apre solo su richiesta; i dati sono nel frammento dell'URL. La prova dentro StraNiFi (locale) o con NiFi rende il playground superfluo. | Non usare dati reali nel playground. |
| R9 | I servizi a livello di controller si modificano senza anteprima. | Bassa | Pulsanti espliciti, conferma per l'eliminazione, permessi di NiFi sul controller. | Dare i permessi sul controller solo a chi amministra NiFi. |
| R10 | Codice scritto in gran parte da un'AI (progetto vibecodato), senza revisione umana riga per riga. | Media | Test unitari, d'integrazione su NiFi 1.x e 2.x ed e2e in Chrome e Firefox. | Revisione del codice prima di un'adozione in produzione; provarlo prima su istanze di sviluppo. |
| R11 | nifAI: flusso, esempi e messaggi di errore mandati a un assistente AI (incollati, aperti in Claude/ChatGPT/Gemini o inviati al modello collegato). | Media | Niente parte senza un clic; i valori sensibili non escono mai; anonimizzazione facoltativa di host, IP, email, valori dei parametri e (in Autostrade) dei campioni. | Usare un assistente AI approvato dall'organizzazione o un modello locale / del team; attivare **Anonimizza** con flussi reali; controllare il testo (**Documento**) prima di mandarlo. |
| R12 | La chiave del modello collegato è salvata in chiaro in `chrome.storage.local`. | Bassa | Serve solo per servizi interni che la chiedono; Ollama e LM Studio non la usano. | Usare chiavi personali e revocabili, con i soli permessi di chiamare il modello. |
| R7 | Una modifica interrotta a metà lascia il flusso in uno stato intermedio. | Bassa | Messaggio esplicito; riapplicando si completano le operazioni mancanti. | Applicare con i processor del gruppo fermi. |
| R8 | Valori degli attributi dei campioni interpretati come Expression Language. | Bassa | Il contenuto è protetto. | Opzione per neutralizzare anche gli attributi. |

## 8. Installazione in un'organizzazione

1. **Restringere gli host**: in `public/manifest.json` sostituire `https://*/nifi/*` con gli host reali (es.
   `https://nifi.ente.local/nifi/*`) e togliere `http://` se NiFi è solo in HTTPS. In alternativa i criteri di Chrome
   ed Edge (`ExtensionSettings` con `runtime_allowed_hosts` / `runtime_blocked_hosts`) limitano dove l'estensione può
   girare senza ricompilarla.
2. **Distribuzione**: `npm run package` produce gli zip per Chrome/Edge e per Firefox (`extension/release/`). Vanno
   firmati (Chrome Web Store o pacchetto privato; per Firefox la firma di addons.mozilla.org) e distribuiti con i
   criteri di gestione del browser (`ExtensionInstallForcelist` o `ExtensionSettings` in Chrome ed Edge,
   `ExtensionSettings` nelle policy di Firefox), invece della modalità sviluppatore.
3. **Permessi NiFi**: StraNiFi non aggiunge privilegi; per chi deve solo provare con Highway bastano i permessi di
   modifica sul process group interessato e di lettura dei dati (per vedere i flowfile).
4. **Dati personali**: informare gli utenti che bozze e test restano nel profilo del browser (R1, R2) e che Highway
   può leggere contenuti delle code.
5. **Ambienti**: indicare su quali istanze (sviluppo, collaudo) Highway può essere usato con processor esterni (R3).
