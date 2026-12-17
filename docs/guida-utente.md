# Guida d'uso

Questa guida è per chi costruisce flussi su NiFi con StraNiFi già installato (installazione: [README](../README.md)).
Le parole tra virgolette o in **grassetto** sono quelle che si vedono sui pulsanti.

Dopo il login a NiFi, nella barra dei componenti compaiono due pulsanti: **X** (Processor X) e **Autostrade**
(**Highway** con l'interfaccia in inglese), sia sulla 1.x sia sulla 2.x. Passandoci sopra con il mouse compare il nome,
come per i pulsanti di NiFi. **Esc** chiude la finestra aperta.

**Impostazioni.** Il pulsante **⚙** nell'intestazione di Processor X e di Autostrade apre le impostazioni, valide per
tutte le istanze di NiFi aperte in quel browser:

| Impostazione | Effetto |
| --- | --- |
| **Lingua** | italiano o inglese; cambia subito, senza ricaricare |
| **Chiudi Processor X dopo una creazione o un aggiornamento riusciti** | la finestra si chiude da sola e resta il canvas con il risultato |
| **Structure: mostra sui processor lo stato su NiFi** | simbolo dello stato (▶ ■ ⊘ ⚠) sui box dei processor già su NiFi, aggiornato ogni 15 s; attiva di default |
| **Autostrade: processor provati di recente in cima all'elenco** | quanti (0 = nessuno) |
| **Autostrade: tempo massimo di un test nuovo** | in secondi; ogni test può poi cambiarlo |
| **nifAI: modello AI collegato** | facoltativo: indirizzo, modello e (solo se serve) chiave di un modello AI locale o aziendale, vedi [§1.8](#18-nifai-farsi-aiutare-da-unai) |
| **Apri "View content" di NiFi con il visualizzatore di StraNiFi** | acceso: il contenuto dei flowfile si apre subito con StraNiFi; spento: solo il bottone **Apri con StraNiFi**, vedi [§3](#3-contenuto-dei-flowfile-view-content) |

## 1. Processor X

Processor X lavora su una **bozza**: un flusso descritto come catena di processor, che StraNiFi trasforma in
componenti e connessioni di NiFi. La bozza si salva da sola nel browser (una per istanza di NiFi) e sopravvive alla
chiusura della finestra e al ricaricamento della pagina. **Su NiFi non cambia niente finché non confermi** un'anteprima
(vedi [§1.4](#14-creare-o-applicare-le-modifiche)).

Le fasi sono in alto nella finestra: **Structure**, **Life**, **Boring stuff**, più **nifAI** per farsi aiutare da
un assistente AI (vedi [§1.8](#18-nifai-farsi-aiutare-da-unai)). Si possono visitare in qualsiasi ordine.

### 1.1 Structure: la forma del flusso

**La catena.** Premi **+** per aggiungere un processor: si apre l'elenco dei tipi disponibili in quel NiFi, con
ricerca. I processor si mettono in colonna e si collegano da soli con la relationship principale (di solito
`success`). Il **+** tra due nodi inserisce lì in mezzo. Oltre ai processor si possono aggiungere **Funnel** e
**Process Group**.

**Copiare un processor che esiste già.** In cima all'elenco dei tipi c'è **Copia un processor da NiFi…**: elenca i
processor di tutti i process group di NiFi, con tipo e percorso, e si cercano per nome, tipo o gruppo. Il processor
scelto entra nella catena con lo stesso nome, tipo, property, scheduling e relationship dinamiche. Le property
sensibili non escono da NiFi e vanno reinserite a mano in Life. Su NiFi nasce un processor nuovo: l'originale non si
tocca.

**Cercare.** **Ctrl+F** (⌘F sul Mac) apre la ricerca di processor e process group per nome o tipo: frecce e
**Invio** scelgono, e il disegno apre i gruppi che lo contengono, seleziona il nodo e ci scorre sopra. Funziona
allo stesso modo in Life, dove apre il processor o il gruppo trovato.

**Il pannello a destra** mostra il nodo selezionato (click), oppure le impostazioni del flusso se non è selezionato
niente. Per un processor:

- **Cambia tipo** (solo se il processor non esiste ancora su NiFi);
- **Relationship**: per ognuna si sceglie dove va:
  - **↓ flusso principale**;
  - **↳ ramo N** o **↳ nuovo ramo**: una catena a parte, sotto;
  - **regola globale**: segue le regole del flusso (è il valore normale);
  - **✕ termina**, **↺ riprova (loop)**, **○ lascia aperta**;
  - un **gestore** (es. "Errori");
  - **→ vai a …**: un nodo già esistente nella bozza;
  - **⋯ non toccare (gestita fuori)**, solo per flussi importati: StraNiFi non tocca quella connessione;
- **⇉** accanto a una relationship: **uscita in più**. Una copia dei flowfile di quella relationship va anche in un
  nuovo ramo, oltre alla destinazione principale;
- per i processor con relationship dinamiche (RouteOnAttribute, …): un nome nuovo e **Aggiungi**. Si apre un ramo
  nuovo; la condizione si scrive poi in Life. Se c'è un ramo rimasto senza relationship (per esempio dopo aver tolto
  la regola che lo apriva), la relationship nuova va lì invece di aprirne un altro;
- **↑ Su** / **↓ Giù** per spostare il nodo, **Elimina** per toglierlo. Se esiste già su NiFi, viene eliminato
  quando applichi le modifiche.

**Rami.** Un clic sull'etichetta di un ramo (`↳ json`, `↳ failure`…) apre l'elenco delle relationship del processor:
quelle spuntate vanno in quel ramo. Per ognuna è indicato dove va adesso; togliendo la spunta torna alla regola
globale. È il modo più rapido per ricollegare un ramo che è rimasto **senza relationship** (etichetta rossa). Sulle
uscite in più (⇉) le relationship spuntate vengono copiate nel ramo e restano anche dov'erano.

**Raggruppare.** Seleziona uno o più nodi (Shift o Ctrl + click), poi **Raggruppa in Process Group**. Porte di
ingresso e uscita vengono create e collegate da sole. **Sciogli il gruppo** fa il contrario. Se i nodi esistono già su
NiFi, quando applichi vengono **spostati** nel gruppo così come sono (stesso processor, con property sensibili, code e
stato): non vengono ricreati. Lo stesso vale nel verso opposto, sciogliendo un gruppo.

**Modificare più nodi insieme.** Con più nodi selezionati (Shift o Ctrl + click) il pannello mostra anche le
**Relationship in comune** ai processor scelti: per ognuna la destinazione, se è la stessa per tutti, o "— diverse —".
Sceglierne una (flusso principale, regola globale, termina, riprova, lascia aperta, un **gestore**…) la imposta su tutti
i processor selezionati che hanno quella relationship; quelle che non tutti hanno mostrano quanti la hanno (es. 2/3).
I rami restano di ciascun processor. **Elimina i nodi selezionati** li toglie tutti in una volta (quelli già su NiFi
vengono eliminati anche lì quando applichi).

**Porte in più.** Un process group ha una porta "in" e una "out" per la catena principale. Nel pannello del gruppo,
**Porte in più** ne aggiunge altre:

- **+ Porta di ingresso**: dentro il gruppo parte un'altra catena (la intestazione dice `⇥ porta "nome"`); da fuori la
  si raggiunge con **→ vai a**;
- **+ Porta di uscita**: da dentro ci si arriva con **→ vai a**; nel pannello si sceglie dove prosegue il flusso fuori
  dal gruppo.

I gruppi importati da NiFi con più porte vengono riconosciuti allo stesso modo. Il nome di una porta che esiste già si
cambia da NiFi.

Anche le porte del **process group importato** entrano nella bozza: in cima alla vista c'è la porta di ingresso da cui
parte la catena (`⇥ porta "nome"`), in fondo le porte di uscita con chi ci arriva (`⇤ porta "nome" ← …`). Un
gestore può finire in una porta di uscita: nel gestore, **Dopo l'ultima tappa** sceglie la porta (es. gli
UpdateAttribute "Errori · …" → un funnel → la porta `OutLog`).

**Funnel con più uscite.** Un funnel può mandare tutto ad altre destinazioni (**+ Uscita**): ognuna riceve una copia.

**Impostazioni del flusso** (nessun nodo selezionato):

- **Nome**, e **Crea tutto dentro un nuovo Process Group con questo nome** (attivo di default).
- **Dove finisce una catena**: in un funnel (comodo per guardare la coda), terminata, o lasciata aperta.
- **Regole per le relationship**. Decidono dove vanno le relationship che non sono principali né rami. Si leggono
  dall'alto: vince la prima che corrisponde, `*` è un jolly. Le regole di partenza sono:

  | Relationship | Va a |
  | --- | --- |
  | `*failure*`, `no retry`, `invalid`, `timeout` | gestore "Errori" |
  | `retry` | riprova (loop sullo stesso processor) |
  | `*` (tutto il resto) | termina |

  Apri una regola per vedere chi la segue. Togli la spunta a un processor per fargli fare un'**eccezione**: da quel
  momento la sua relationship ha una scelta sua, visibile nel pannello del processor.

### 1.2 Gestori degli errori

Un **gestore** è il posto dove le regole (o le scelte dei singoli processor) mandano failure, no retry e simili. Il
gestore di partenza, "Errori", è un solo LogAttribute (livello `warn`) per tutti. **+ Gestore** ne aggiunge altri.

Ogni gestore è fatto di **tappe in fila**. Per esempio: UpdateAttribute che segna l'errore → PutDatabaseRecord che lo
scrive → LogAttribute. Ogni tappa ha:

- il **tipo** di componente (processor o funnel) e le sue property;
- il **raggruppamento**:

  | Raggruppamento | Risultato con 4 processor che mandano errori |
  | --- | --- |
  | **uno per tutti** | un solo componente, collegato a tutti e 4 |
  | **uno per processor** | 4 componenti con le stesse property, uno accanto a ciascun processor |
  | **a gruppi** | un componente per gruppo, es. gruppo A per 2 processor e gruppo B per gli altri 2; **+ gruppo** ne aggiunge, il menu accanto a ogni processor lo sposta |

- quali relationship della tappa **proseguono** alla tappa dopo (nelle tappe intermedie le altre vengono terminate);
- **+ Tappa dopo** per aggiungerne un'altra, **✕** per toglierla.

Una tappa non può separare quello che la tappa prima ha unito. Dopo un componente **uno per tutti**, per esempio, non
si torna a **uno per processor**: l'editor lo impedisce.

Nelle property si possono usare dei segnaposto, sostituiti alla creazione:

| Segnaposto | Diventa |
| --- | --- |
| `{{processor}}` | nome del processor che ha mandato l'errore (tappe "uno per processor") |
| `{{relationship}}` | relationship di provenienza |
| `{{group}}` | nome del gruppo (tappe "a gruppi") |
| `{{sink}}` | nome del gestore |

Lo schema in cima all'editor mostra chi arriva a quale componente, tappa per tappa.

### 1.3 Zoom, process group compattati, stato e code, Riallinea

- **Zoom** della vista di Structure: i pulsanti **−**, **%** (torna al 100%), **+** e **⤢** (adatta alla finestra) in
  basso, oppure **Ctrl + rotellina**. Lo zoom viene ricordato.
- **Process group compattati**: di default un process group è un box chiuso con il riepilogo del contenuto (es.
  "4 processor · 1 process group"). Un clic sul box lo apre, **▾ compatta** lo richiude; **▾▣** e **▸▣** accanto
  allo zoom aprono o compattano tutti i gruppi. Un gruppo creato nella bozza (con **+** o raggruppando) si apre da
  solo, quelli importati dal canvas partono chiusi. I gruppi aperti vengono ricordati.
- **Stato su NiFi**: per un flusso già su NiFi, davanti al nome di ogni processor c'è il suo stato: **▶** in
  esecuzione, **■** fermo, **⊘** disabilitato, **⚠** fermo con configurazione non valida. Si aggiorna ogni 15 secondi;
  si spegne dalle impostazioni (⚙).
- **Processor disabilitati**: il pulsante **⊘** accanto allo zoom (o l'impostazione "Nascondi i processor
  disabilitati") li riduce a una riga sottile "⊘ nome", così non ingombrano. La stessa impostazione fa partire
  Processor e code con il filtro "Tutti tranne i disabilitati".
- **⚠ Avvisi**: errori e avvisi della scheda non sono più in fondo alla pagina. Il primo errore resta in vista; il
  pulsante, con il numero di avvisi, apre una finestra con l'elenco completo.
- **Esc** chiude solo la sottofinestra aperta (avvisi, impostazioni, Processor e code…); premuto di nuovo chiude
  StraNiFi.
- **☑ Processor e code** (in basso, solo per un flusso già su NiFi) apre due checklist:
  - **Processor**: tutti i processor del flusso, anche nei sottogruppi, con il loro stato. Si filtrano per testo o
    per stato, si spuntano (quelli selezionati in Structure arrivano già spuntati) e si **Avviano**, **Fermano**,
    **Abilitano** o **Disabilitano**. Ogni pulsante agisce solo su quelli per cui ha senso (Ferma solo gli avviati,
    Abilita solo i disabilitati); un disabilitato da avviare viene prima abilitato, un avviato da disabilitare
    prima fermato.
  - **■ Ferma e svuota in ordine** ferma i processor spuntati senza perdere dati: prima le sorgenti, poi aspetta che
    le code a monte di ogni livello si svuotino e passa al livello successivo, fino al fondo. Si vede l'avanzamento
    per processor; il **timeout** (minuti, per livello) dice quanto aspettare, **Annulla** interrompe (i processor
    non ancora toccati restano avviati). Le code che toccano processor non spuntati o già fermi non si aspettano.
    **▶ Avvia dal fondo** fa il contrario: avvia i processor fermi spuntati partendo dall'ultimo, così le code a
    valle sono pronte quando arrivano i dati.
  - **Code**: le connessioni con il numero di flowfile in coda (di default solo quelle non vuote). Si spuntano quelle
    da svuotare e **Svuota le selezionate**, con conferma.

  Le azioni partono **subito su NiFi**, senza passare dalla bozza e dall'anteprima. Gli errori dei singoli
  processor (es. "non valido, NiFi non lo avvia") vengono elencati.
- **⟲ Riallinea** mette in ordine sul canvas di NiFi i componenti del flusso, come se fossero appena stati creati. Le porte di uscita
  vanno tutte in basso, su un'unica riga sotto al resto del gruppo. Dove il flusso si dirama (un processor con dei rami o un funnel con
  uscite in più) prende la forma di un albero: i figli stanno affiancati sulla riga sotto e il nodo è centrato sopra
  di loro. Con due figli, uno a sinistra e uno a destra; con tre, sinistra, centro e destra; con quattro o più, a
  ventaglio. Il seguito della catena principale prende il posto più centrale.
- **⇤ Sinistra, ⇔ Centro, ⤒ Alto, ↔ / ↕ Distribuisci** (solo con un flusso già su NiFi) agiscono sulla selezione del
  canvas di NiFi: allineano o distribuiscono i componenti selezionati (la distribuzione richiede almeno 3) e cambiano
  solo le posizioni.
- **Rinomina…** aggiunge un prefisso o un suffisso, o sostituisce con un'espressione regolare, ai nomi dei processor
  scelti. Prima c'è l'anteprima prima/dopo; se due nomi finiscono uguali la rinomina non si applica.
  Le code che passerebbero sopra ad altri componenti (anche componenti non gestiti dalla bozza) vengono fatte girare
  al largo con delle pieghe, quando c'è un percorso libero. Prima chiede conferma indicando quanti componenti e
  connessioni sposta: cambiano solo le posizioni, mai la configurazione.

### 1.4 Creare o applicare le modifiche

In basso a destra c'è **Crea sul canvas…** per una bozza nuova, oppure **Applica modifiche…** per una bozza già
collegata a NiFi. In entrambi i casi si apre prima l'**elenco delle operazioni** (crea, modifica, elimina, …), con
eventuali **blocchi**: per esempio un processor in esecuzione che andrebbe modificato. Niente parte finché non premi
**Conferma**.

- Se la creazione fallisce a metà, quello che era stato creato viene rimosso.
- Se un aggiornamento fallisce a metà, le operazioni già fatte restano: l'errore lo dice, e una nuova anteprima
  mostra cosa manca.
- I processor in esecuzione non vengono mai fermati da StraNiFi: vanno fermati a mano prima di modificarli.

La riga in basso riassume la bozza (processor, componenti, connessioni) e mostra gli avvisi, per esempio un processor
che vuole un ingresso ma non ne ha.

### 1.5 Modificare un flusso che esiste già

1. Sul canvas di NiFi seleziona un process group, alcuni componenti, oppure niente (vuol dire: il gruppo aperto).
2. In Structure premi **Importa dal canvas**. La bozza viene ricostruita dal flusso vero: catena, rami, gruppi, gestori
   e regole.
3. Cambia quello che serve, poi **Applica modifiche…**.

Una bozza importata è **collegata** a quel process group. Il pannello del flusso lo indica e offre:

- **Riallinea anche i componenti che esistono già**: se tolto, si spostano solo quelli nuovi;
- **Ricarica da NiFi**: rilegge il flusso;
- **Scollega**: la bozza resta, ma la prossima volta crea un flusso nuovo.

**Applica modifiche** cambia solo quello che è nella bozza: il resto del process group non viene toccato. Una
connessione verso qualcosa che non è stato importato resta **gestita fuori**. **Nuova bozza** ricomincia da zero
senza toccare NiFi.

### 1.6 Life: property e scheduling

Life mostra un processor alla volta (si sceglie dalla mappa a sinistra, dall'elenco, con **Ctrl+F**, o da
**Configura in Life →** in Structure). Nell'elenco **Ctrl+clic** (o **Maiusc+clic** per un intervallo) ne sceglie
più d'uno: lo **Scheduling** cambia su tutti i processor scelti e, se sono dello stesso tipo, anche **Tutte le
property** (i valori mostrati sono quelli del processor aperto). Nome, editor dedicati e strumenti restano del solo
processor aperto. **Solo questo** toglie la selezione multipla. Anche i **process group** si aprono in Life (elenco "Process group", mappa,
oppure **Impostazioni del gruppo in Life →** in Structure): nome, parameter context (scelto tra quelli che si
possono leggere, o "Nessuno"), FlowFile concurrency e outbound policy, motore di esecuzione e impostazioni stateless
(dalla 2.x), valori predefiniti delle code nuove (scadenza, soglie di back pressure), suffisso del file di log e
commenti. Per i gruppi già su NiFi i valori si leggono all'apertura; compaiono solo i campi che quella versione di
NiFi conosce. Le modifiche arrivano su NiFi con **Applica modifiche**, come il resto: l'anteprima elenca solo le
impostazioni cambiate (`vecchio → nuovo`), e quelle non toccate non vengono riscritte.

Il primo dell'elenco "Process group" è il **gruppo del flusso**, cioè quello in cui stai: il process group legato
alla bozza, oppure (per una bozza nuova) quello aperto su NiFi, o il gruppo nuovo che verrà creato col nome del
flusso. Si apre anche da **Impostazioni del gruppo del flusso in Life →** nel pannello del flusso in Structure, e
si configura come gli altri, nome compreso. Se in Life cambi il suo parameter context e in Boring stuff ci sono
parametri da assegnare a un altro contesto, "Applica modifiche" si blocca finché non togli una delle due modifiche.

Per un processor ci sono tre schede:

- **Editor dedicato**, per alcuni tipi:

  | Processor | Scheda | Cosa offre |
  | --- | --- | --- |
  | RouteOnAttribute | Regole di smistamento | condizioni costruite a menu (attributo, confronto, valore) al posto dell'Expression Language. Finché una condizione è incompleta (manca l'attributo o il valore) la regola tiene l'ultima espressione completa, mostrata sotto |
  | UpdateAttribute | Attributi | per ogni attributo: testo fisso, copia di un altro attributo, data e ora, identificativo nuovo, oppure un'espressione (scelta a mano, resta tale anche se è semplice come `${filename}`) |
  | EvaluateJsonPath | Campi JSON | incolli un JSON di esempio e clicchi i campi che servono; anteprima del valore estratto; **Return Type** |
  | ExtractText | Estrazioni | espressioni regolari con anteprima su un testo di esempio (regex di JavaScript, quasi sempre uguali a quelle Java di NiFi) |
  | JoltTransformJSON | Trasformazione Jolt | la specifica e un JSON di input: il risultato si vede subito, accanto a un **Output atteso** facoltativo (✓ uguale / ✗ diverso). **Verifica con NiFi** fa la stessa prova con il Jolt vero di NiFi. Resta anche il playground esterno: il link copiato da lì ("Copy link"), incollato in StraNiFi, riporta indietro spec e input |
  | EvaluateXPath / EvaluateXQuery | Espressioni XML | una riga per valore: nome dell'attributo ed espressione (es. `/ordine/@id`) |

- **Tutte le property**: tutte quelle del processor, raggruppate, con descrizioni. Si vedono solo quelle che contano
  in base alle altre (dipendenze di NiFi). In cima ci sono le obbligatorie (**Da compilare**); per alcuni processor
  anche una facoltativa che si usa quasi sempre, e allora il titolo è **Principali** (GenerateFlowFile: **Custom
  Text**).
- **Scheduling**: quando gira e quanti task in parallelo. Si può scrivere in italiano ("ogni 5 minuti", "alle 8:30
  nei giorni feriali", "lunedì e mercoledì alle 9") e premere **Usa**, oppure scegliere tra **Continuo**, **Ogni…**,
  **A orari fissi** e **CRON**. StraNiFi lo traduce nella strategia e nel periodo di NiFi.

**Expression Language: prova e funzioni.** Per i processor che accettano l'Expression Language, sotto le property c'è
un riquadro richiudibile con tutte le funzioni di NiFi, divise per categoria (condizioni, testo, ricerca, numeri, date,
codifica, senza soggetto, più attributi) e con una casella di ricerca, nella lingua dell'interfaccia (es. "maiuscolo",
"data", "json"). Ogni voce ha una descrizione breve e un esempio: clicca nel campo in cui stai scrivendo, poi
**Inserisci**, e l'esempio entra dove c'era il cursore (o al posto del testo selezionato); **Copia** lo mette negli
appunti.

In cima al riquadro c'è **Prova un'espressione**: scrivi l'espressione (o **Prendi dal campo** per copiarla dall'ultimo
campo in cui hai cliccato) e gli attributi di esempio (`nome=valore`, uno per riga, oppure un JSON). Il risultato si
vede subito, mentre scrivi, con il tipo (testo, vero/falso, numero intero o decimale, data): lo calcola StraNiFi nel
browser, con le regole di NiFi (divisione intera tra numeri interi, `$${` letterale, date nel formato di Java con fuso
orario, `allAttributes`/`anyAttribute` e simili). Gli errori di sintassi dicono la posizione. Le funzioni che qui non
si possono calcolare (`hash`, `hostname`, `ip`, `getStateValue`, `UUID3/5`, `jsonPathSet` e simili) vengono elencate:
in quel caso, o per esserne sicuri, **Verifica con NiFi** fa calcolare l'espressione a NiFi con gli stessi attributi
(tramite l'interfaccia Advanced di JoltTransformJSON, come per il Jolt: nessun flowfile, niente viene modificato).
`now()`, `UUID()` e `random()` cambiano a ogni valutazione: il confronto con NiFi in quel caso non conta. **Metti nel
campo** inserisce l'espressione dove c'era il cursore. Espressione e attributi restano nel browser per la prossima volta.

Gli esempi incollati negli editor (JSON, testo) restano solo in StraNiFi, salvati con la bozza: non vengono mandati a
NiFi. Meglio non incollarci dati reali riservati.

Nota su EvaluateJsonPath: se il campo estratto è una lista o un oggetto (es. `roles: ["admin","editor"]`), il Return
Type deve essere **json**. Con `scalar`, NiFi manda il flowfile in `failure`: è il comportamento normale di NiFi, non
un errore di StraNiFi. L'editor lo imposta da solo quando scegli una lista o un oggetto, e avvisa con **Usa json** se
il valore è ancora scalar.

**Fatti aiutare dall'AI.** Sotto l'editor c'è un riquadro richiudibile per chiedere a un assistente AI la
configurazione del processor: scrivi **Cosa deve fare** (es. "rinomina il campo a in b"), ed eventualmente un
**Esempio in ingresso** e l'**Uscita attesa** (sono già compilati con quelli dell'editor, se ci sono). **Copia richiesta**
mette negli appunti la domanda, il processor in formato compatto e i suggerimenti per quel tipo (Jolt, RouteOnAttribute,
UpdateAttribute, …). Incolli la risposta dell'AI in **Risposta dell'AI**, **Controlla** mostra le property che
cambierebbero e **Applica al processor** le mette nella bozza. Per i processor con un editor dedicato si torna lì,
con l'esempio già caricato: per il Jolt si vede subito se il risultato è uguale all'atteso.

La prova del Jolt dentro StraNiFi gira nel browser, con un motore che riproduce quello di NiFi (le operazioni
standard: shift, default, remove, cardinality, modify, sort). Una spec che usa l'Expression Language (`${…}`) si può
provare solo con **Verifica con NiFi**. Il playground di Jolt invece è un sito esterno: specifica ed esempio gli
vengono passati nell'indirizzo. Non usarlo con dati riservati (vedi [sicurezza.md](sicurezza.md)).

**Copia configurazione.** Sotto la lista dei processor c'è "Copia da «…»": si sceglie il processor sorgente, poi su
quelli dello stesso tipo si incollano le property scelte. Le sensibili non si copiano mai e le property già uguali
non compaiono. Il sorgente resta scelto mentre si passa ad altri processor.

**Copia da un processor su NiFi.** Subito sotto, "Cerca su NiFi" elenca i processor dello stesso tipo che esistono
già su NiFi, in qualunque process group, con il percorso dei gruppi. Si filtrano per nome o gruppo. Scelto uno, si
spuntano le property da prendere e, se serve, scheduling e concorrenza. Poi "Copia su «…»" le scrive sul processor
della bozza; su NiFi vanno con la sincronizzazione. Le property sensibili non escono da NiFi: vanno reinserite a mano.
Una property che sul sorgente è al default torna al default anche sul processor della bozza.

**Controller service del processor.** Nella scheda delle property, sotto **Controller service**, ogni property che
vuole un servizio ha la sua tendina: si sceglie un servizio della bozza, uno che esiste già su NiFi o se ne crea uno
nuovo, come in Boring stuff. **Modifica** apre lì sotto le property del servizio. Un servizio che esiste solo su NiFi
viene prima portato nella bozza; se sta in un gruppo superiore, la modifica vale per tutti i flussi che lo usano. Le
modifiche vanno su NiFi con la sincronizzazione.

### 1.7 Boring stuff

Le cose noiose ma necessarie, in sei schede, più quattro strumenti che lavorano direttamente su NiFi (dopo la linea
verticale):

- **Controller service**: i servizi che servono ai processor della bozza (reader, writer, pool di connessioni, …).
  **Collega in automatico** sceglie l'implementazione preferita, riusa quelli che esistono già nel process group (e
  chiede quale, se ce n'è più di uno) e crea anche i servizi che servono ai servizi. Il numero rosso sulla scheda
  conta quelli mancanti. Alla creazione i servizi vengono attivati, se sono validi.
  I servizi definiti in un **gruppo superiore** compaiono a parte: si possono usare e anche modificare (la modifica
  vale per tutti i flussi che li usano, e l'anteprima lo dice); **Togli dalla bozza** smette di gestirli senza toccarli
  su NiFi. StraNiFi non li crea e non li elimina mai.
  Sotto "Servizi della bozza", **+ Nuovo controller service** aggiunge un servizio di qualsiasi tipo, anche se nessun
  processor lo usa ancora. **Copia da NiFi…** elenca i controller service di tutti i process group, con tipo e percorso,
  e ne aggiunge una copia: stesso tipo e stesse property, nome "… (copia)". Le property sensibili non escono da NiFi e
  vanno reinserite. I servizi nuovi e le copie vengono creati nel process group del flusso con **Applica**.
- **Parametri**: un parameter context per il flusso. **Trasforma una property in parametro** sostituisce il valore
  con `#{nome}` in tutti i processor che lo usano. Sulla 1.x c'è anche la sezione **Variabili (NiFi 1.x)**: le
  variabili del process group (variable registry), da usare con `${nome}` nelle property che accettano l'Expression
  Language. Quelle ereditate dai gruppi superiori si vedono e si possono ridefinire nel gruppo del flusso. La 2.x non
  ha più le variabili: lì si usano i parametri.
- **Schema Avro**: incolli un esempio JSON (o CSV) e ottieni lo schema, con i campi facoltativi e i tipi misti già
  sistemati. **Usalo in un servizio** lo mette in un reader o writer.
- **Code**: impostazioni per tutte le code del flusso (back pressure, scadenza, priorità, bilanciamento), più
  **eccezioni** per singola coda. Vengono inviate solo le differenze dai valori di NiFi.
- **Colli di bottiglia**: legge le statistiche di NiFi (status del gruppo e storia delle code, ultimi 5 minuti) e
  classifica i componenti che rallentano il flusso: code piene o in back pressure, code che crescono (entrano più
  flowfile di quanti escono), processor saturi o con task lenti, processor fermi con la coda piena. Per ognuno
  spiega il perché e dà suggerimenti (più task concorrenti, load balancing in cluster, soglia di back pressure,
  pianificazione). **Apri sul canvas** porta la vista sul componente. Lascia girare il flusso un po' prima di
  analizzare. Il calcolo è in `model/bottleneck.ts`. Lo status non riporta i task concorrenti configurati: la
  saturazione è misurata su un task.
- **Livello controller**: i controller service di NiFi che non stanno in un process group (li usano reporting task,
  registry client e regole di analisi). Qui le modifiche vanno **subito** su NiFi, senza bozza né anteprima: crea,
  configura (**Salva su NiFi**), **Attiva** / **Disattiva**, elimina. Servono i permessi di NiFi sul controller.
- **Cerca flowfile**: incolli l'UUID di un flowfile, un filename o il valore di un attributo e StraNiFi fa la ricerca
  di provenance al posto tuo (Automatico: un UUID si cerca come UUID, il resto come filename; la tendina offre gli
  altri campi indicizzati). NiFi cerca solo nei campi indicizzati: gli attributi personalizzati vanno aggiunti a
  `nifi.provenance.repository.indexed.attributes`. Se la ricerca trova più flowfile (copie, nuovi UUID dopo un
  CLONE o un FORK) si sceglie quale seguire. La **linea di vita** mostra gli eventi in ordine con il componente, la
  relationship, il tempo passato dall'evento prima (dove ha aspettato) e gli attributi cambiati (prima → dopo).
  **Apri sul canvas** porta al componente; **Contenuto prima** / **Contenuto dopo** aprono il contenuto nel
  visualizzatore; **Confronta prima / dopo** mostra le righe cambiate dall'evento (testo fino a 5 MB). Dopo un FORK
  o un CLONE gli UUID dei nuovi flowfile sono pulsanti: un clic e si segue quello (**← Indietro** torna al primo).
- **Controllo**: analisi del process group del flusso (o di quello aperto) e dei sottogruppi, senza toccare niente.
  Segnala, divisi per tipo e gravità: property che sembrano segreti (password, token, chiavi…) ma non sono sensibili
  e hanno il valore in chiaro, parametri dello stesso tipo non sensibili, processor con il nome di default (il tipo),
  controller service che nessuno usa, parametri del contesto che nessuna property usa, process group vuoti,
  processor e funnel scollegati, relationship né collegate né terminate, code senza back pressure e relationship di
  errore terminate in silenzio (alcuni dei controlli che "Trova problemi" di nifAI chiede all'AI). I pulsanti in alto
  mostrano o nascondono errori, avvisi e suggerimenti; **Apri sul canvas** porta al componente.
- **Cerca e sostituisci**: cerca un testo (o una regex, con o senza maiuscole/minuscole, anche solo il valore intero)
  nelle property di tutti i processor del gruppo e dei sottogruppi e dei loro controller service. Ogni risultato
  mostra componente, property e valore con le parti trovate evidenziate e, sotto, il nuovo valore. Si tolgono le
  spunte a quello che non va cambiato; **Sostituisci** chiede conferma e scrive su NiFi. Le property sensibili non
  si leggono né si toccano (il numero è nel riepilogo); i processor in esecuzione e i servizi attivi sono segnalati e
  restano fuori, perché NiFi non permette di modificarli: fermali e cerca di nuovo. Se una property è cambiata su
  NiFi dopo la ricerca non viene sovrascritta. Con la regex, `$1`, `$2`… nel testo nuovo sono i gruppi.
  **Dove cercare** restringe la ricerca: *cosa* (processor, controller service, **parametri** dei parameter context
  usati dai gruppi inclusi, **variabili** della 1.x), i *process group* (togliendo la spunta a un gruppo si esclude
  anche quello che contiene) e *solo questi processor* (filtrabili per nome o tipo; nessuno scelto = tutti). Parametri
  e variabili si aggiornano con la richiesta di NiFi, che ferma e riavvia da sé i componenti che li usano; quelli
  sensibili non si leggono né si toccano, le variabili dei gruppi superiori restano fuori.
- **Confronta**: due process group, o due parameter context. Per i **process group** ognuno dei due lati può essere
  il gruppo aperto, quello selezionato sul canvas, uno **salvato** prima (**Salva A per dopo**: resta nel browser e
  si vede anche aprendo un altro NiFi, per esempio DEV e poi PROD) o un JSON (il "Download flow definition" di NiFi,
  oppure **Copia A come JSON** fatto su un altro PC). I componenti si riconoscono per nome e posizione nei gruppi
  (gli id cambiano tra le istanze): il risultato elenca quelli solo in A, solo in B e quelli diversi con le property,
  la pianificazione, le relationship terminate e le impostazioni delle code che cambiano; si possono ignorare
  pianificazione e code. Le property sensibili non si confrontano. Se tutti e due i lati hanno un parameter context,
  compaiono anche i parametri diversi. Per i **parameter context** si scelgono due contesti di questo NiFi: parametri
  solo in uno, diversi, uguali (nascosti a richiesta) e sensibili; si spuntano e **Copia in B (da A)** o **Copia in A
  (da B)** li scrive, dopo una conferma (NiFi ferma e riavvia i componenti che li usano). I sensibili non si
  copiano: il valore non si vede e va inserito a mano.

### 1.8 nifAI: farsi aiutare da un'AI

nifAI prepara il flusso per un assistente AI qualsiasi (ChatGPT, Claude, Gemini, un modello locale…) e rimette la sua
risposta nella bozza. La richiesta e la risposta incollata restano scritte anche se chiudi la finestra (come la bozza);
lo stesso vale per "Cosa ti aspettavi" in Autostrade, per ogni processor. Non serve nessun abbonamento in più: si usa
l'AI che si ha già. Ci sono tre modi per far arrivare la richiesta all'AI (vedi [più sotto](#senza-copia-e-incolla)):

- **copia e incolla**, con qualsiasi chat (anche quella approvata dalla tua azienda);
- **Apri in Claude** / **Apri in ChatGPT** / **Apri in Gemini**, che aprono la chat con la richiesta già scritta, con il tuo account;
- un **modello collegato** nelle impostazioni (Ollama, LM Studio o un servizio interno), che risponde da solo.

Senza un modello collegato StraNiFi **non manda niente da solo** a servizi esterni.

**1. Copia per l'AI.** Il flusso viene scritto in un formato compatto (`stranifi-ai/1`): niente UUID, posizioni o
valori predefiniti, i processor con id brevi (`p1`, `p2`, …) e i nomi brevi dei tipi. Sul flusso "StraNiFi demo" è
circa il 90% più corto del JSON di NiFi. Si sceglie:

- **Cosa mandare**: tutto il flusso, un solo process group oppure **solo una parte**. La parte si sceglie come il
  tratto di Autostrade (FLOW): un elenco di tutti i componenti (rami e contenuto dei gruppi rientrati), con la spunta
  per includere o escludere (un gruppo escluso porta via il suo contenuto), **▶** per partire da un componente (si
  tiene solo quello che viene dopo) e **■** per fermarsi dopo un componente. **Tutti**, **Nessuno** e **Dalla
  selezione del canvas** (per una bozza legata a NiFi) fanno prima; il contatore dice quanti processor finiscono nel
  documento. In questo caso la risposta può cambiare la configurazione di quei processor, non la forma del flusso;
- **Anonimizza**: host, indirizzi IP, email e valori dei parametri diventano segnaposto (`HOST_1`, `IP_1`,
  `VALUE_1`, …). StraNiFi si ricorda a cosa corrispondono e li rimette quando incolli la risposta;
- **Cosa chiedere**: **Modifica** (scrivi tu la richiesta, es. "dopo InvokeHTTP manda gli errori nel gestore
  Errori"), **Documenta il flusso**, **Trova problemi**, **Ottimizza**, **Aggiungi gestione errori**.

**Copia richiesta e flusso** mette negli appunti la richiesta, le regole del formato per l'AI e il flusso; **Copia solo
il flusso** solo il documento. Accanto si vedono la lunghezza e una stima dei token; **Documento** mostra cosa viene
copiato. I valori sensibili (password, token) non escono mai: al loro posto c'è `<sensitive>`.

**2. Incolla la risposta.** Incolla tutta la risposta dell'AI, anche con il testo intorno: StraNiFi cerca il JSON
(anche in un blocco di codice, con virgole in più o commenti). **Controlla** non cambia ancora niente e mostra:

- gli **errori** da correggere, con un suggerimento quando è un errore di battitura (es. `LogAtribute` → *Intendevi
  "LogAttribute"?*), anche per azioni, property e relationship; con un errore la bozza non cambia;
- gli **avvisi** (es. una property che il processor non ha, che diventa una property dinamica; un valore sensibile, che va inserito in NiFi);
- l'elenco delle **modifiche alla bozza**: processor nuovi, modificati, tolti.

**Carica nella bozza** applica le modifiche; **Annulla il caricamento** torna alla bozza di prima. I processor nuovi
(senza id o con un id che non c'era) vengono aggiunti, quelli che non compaiono più vengono tolti. Poi si controlla in
Structure e in Life, e **Applica modifiche** mostra come sempre l'anteprima di cosa cambia su NiFi: niente arriva su
NiFi senza passare di lì.

Le richieste **Documenta il flusso**, **Trova problemi** e **Ottimizza** chiedono un testo da leggere: non c'è niente da
incollare indietro (per applicare un suggerimento, si chiede una **Modifica**).

Gli id brevi valgono per la bozza da cui sono stati copiati: una risposta preparata su un'altra bozza viene trattata
come un flusso nuovo (i processor vengono aggiunti, non sostituiti), e StraNiFi lo segnala tra gli avvisi.

#### Senza copia e incolla

Accanto ai pulsanti di copia (nella scheda nifAI, in Life e in Autostrade) ci sono:

- **Apri in Claude ↗**, **Apri in ChatGPT ↗** e **Apri in Gemini ↗**: copiano la richiesta negli appunti e aprono una chat nuova in una
  scheda del browser, con il tuo account e il tuo abbonamento. Se la richiesta non è troppo lunga è già scritta nella
  chat, da controllare e inviare; altrimenti si incolla con **Ctrl+V**. La risposta si incolla poi in StraNiFi come
  sempre.

  **NiFi in incognito.** In una finestra in incognito non si è loggati alla chat. In ⚙ → **Come aprire la chat**:
  - **in una scheda nuova** (predefinito);
  - **in una finestra normale**: la chat si apre in una finestra non in incognito, dove si è già loggati. Da una
    finestra in incognito serve che StraNiFi sia abilitata in incognito (pagina delle estensioni → Dettagli →
    "Consenti in modalità di navigazione in incognito"), altrimenti StraNiFi non può aprire la finestra;
  - **solo il collegamento**: non si apre niente; compare il collegamento con **Copia collegamento**, da incollare
    dove si vuole.
- **Invia a *modello***: c'è solo se nelle impostazioni (⚙) è collegato un modello. La richiesta parte da sola, si
  vede l'attesa (con **Interrompi**) e la risposta compare nella casella, già controllata: resta da premere **Carica
  nella bozza** (o **Applica al processor** in Life). In Autostrade la spiegazione compare sotto il pulsante.

**Property troppo lunghe.** Mentre scrivi la richiesta, nifAI elenca le property dei processor che superano i 2000
caratteri (valori sensibili e predefiniti esclusi): nel documento occupano molto spazio e la risposta dell'assistente
può essere tagliata. Accorciale, o manda solo la parte del flusso che ti serve con "Solo una parte".

**Collegare un modello.** Nelle impostazioni (⚙ → **nifAI: modello AI collegato**) si scrivono l'**indirizzo** e il
**modello**; **Prova la connessione** controlla che il servizio risponda, elenca i modelli disponibili e, se il campo
è vuoto, sceglie il primo. La **chiave** serve solo per un servizio aziendale che la chiede. Va bene qualsiasi servizio
compatibile con l'API di OpenAI (`/v1/chat/completions`):

| Servizio | Indirizzo | Cosa configurare |
| --- | --- | --- |
| **Ollama** sul proprio PC | `http://localhost:11434` | la variabile d'ambiente `OLLAMA_ORIGINS` con l'indirizzo di NiFi (es. `https://nifi.azienda.it:8443`, più indirizzi separati da virgola), poi riavviare Ollama. Un modello si scarica con `ollama pull <nome>` |
| **LM Studio** sul proprio PC | `http://localhost:1234` | avviare il server locale (scheda Developer) e attivare l'opzione CORS |
| **Un modello del team** (Ollama su una macchina condivisa con una buona GPU) | `https://ai-team.azienda.it` | su quella macchina `OLLAMA_HOST=0.0.0.0` e `OLLAMA_ORIGINS`; se NiFi è in https serve anche un indirizzo https (un reverse proxy con certificato), perché il browser blocca le richieste http da una pagina https, tranne verso `localhost` |
| **Un servizio AI interno** già pagato dall'azienda, compatibile con l'API di OpenAI | quello indicato dall'IT | la chiave, se la chiede, e il permesso di ricevere richieste dall'indirizzo di NiFi (CORS) |

Qualche consiglio:

- Un modello locale piccolo sbaglia più spesso il formato: gli errori con "Intendevi…?" aiutano, ma per flussi grandi
  serve un modello più capace. Scegline uno pensato per il codice o per il JSON.
- Se la risposta si interrompe ("si è fermata per lunghezza"), il modello ha un contesto troppo corto: su Ollama si
  allunga con la variabile `OLLAMA_CONTEXT_LENGTH` (es. `16384`).
- La prima richiesta a un modello locale è lenta (il modello si carica in memoria); le successive vanno meglio.

Oltre alla scheda nifAI, l'AI si può chiamare in aiuto anche da **Life** su un singolo processor (vedi
[§1.6](#16-life-property-e-scheduling)) e da **Autostrade** quando un test non va (vedi [§2.3](#23-risultati)).

## 2. Autostrade (Highway)

Autostrade prova un processor, o un tratto di flusso, del **process group aperto** con flowfile di esempio, e mostra
cosa esce.

**Come funziona.** Il flusso vero non viene toccato. Autostrade copia i componenti da provare in un process group
temporaneo (`StraNiFi Highway …`) dentro quello aperto, così vedono gli stessi controller service e parametri. Lì
manda i flowfile di esempio, cattura quello che esce da ogni uscita, e alla fine cancella il gruppo temporaneo.

> **I processor girano davvero.** Quelli che scrivono su sistemi esterni (Put\*, Publish\*, InvokeHTTP, …) scrivono
> anche durante il test. Autostrade li segnala in basso e chiede **Ho capito** prima di partire. Anche quelli che leggono
> o consumano dati veri (file, topic, tabelle) vengono segnalati. Per provarli senza effetti, escludili dal tratto.

**Parameter context che non puoi vedere.** NiFi non lascia copiare i processor che usano parametri `#{…}` di un
parameter context che il tuo utente non può leggere. In quel caso Autostrade li ricrea uno per uno dalla loro
configurazione e dà al gruppo di test un parameter context temporaneo, con gli stessi nomi e i valori scritti in
**Ingresso → Parametri per il test**. Il context temporaneo viene cancellato col gruppo. La sezione compare solo quando
serve, e i valori sensibili non vengono salvati. Le property sensibili scritte direttamente nel processor (non come
parametro) NiFi non le mostra: nel test restano vuote, e i risultati lo dicono. Un sottogruppo chiuso legato a un
context che non puoi vedere non si può copiare: aprilo nel percorso.

**Lista a sinistra.** La maniglia sul bordo destro della lista si trascina per allargarla e leggere i nomi lunghi;
doppio clic la riporta alla misura iniziale.

### 2.1 SINGLE: un processor

1. Seleziona il processor sul canvas prima di aprire Autostrade, oppure sceglilo nell'elenco a sinistra (in cima ci sono
   gli ultimi provati). Il menu accanto alla ricerca filtra per stato (tutti, tutti tranne i disabilitati, in
   esecuzione, fermi, disabilitati), con il numero di processor per ciascuno.
2. **Ingresso**: uno o più esempi, ciascuno con contenuto (JSON, CSV, testo; **{ }** lo indenta), attributi e numero
   di copie. **📂 File** carica il contenuto da un file, anche binario (immagini, PDF, archivi…): viaggia codificato e
   il processor lo riceve com'è.
   - L'Expression Language funziona negli attributi, non nel contenuto, che arriva com'è.
   - **Prendi dalla coda in ingresso** copia fino a 5 flowfile veri dalla coda che entra nel processor. La coda non
     viene toccata.
   - Se il processor è una sorgente (es. GenerateFlowFile) non servono esempi: viene eseguito con *Run Once* per il
     numero di **Esecuzioni** indicato.
3. **Proprietà** (facoltativo): le property del processor si possono cambiare **solo per il test**; il processor vero
   resta com'è finché non premi **Salva nel processor**.
4. **Output atteso** (facoltativo):
   - quanti flowfile per uscita;
   - attributi da controllare: presente, assente, uguale a, contiene, regex, o solo evidenzia;
   - contenuto: contiene, uguale a, JSON equivalente a, regex.
5. **▶ Esegui test**. **Interrompi** lo ferma; **max … s** è il tempo massimo.

### 2.2 FLOW: un tratto di flusso

Come SINGLE, con in più la scheda **Percorso**:

- ▶ sceglie dove parte il test (un componente, un sottogruppo o una porta di ingresso), ■ dove si ferma (anche più di
  una fine);
- un sottogruppo si prova intero, oppure si **apre** (pulsante accanto al nome): i suoi componenti entrano nell'elenco
  e si possono includere, escludere o scegliere come inizio e fine uno per uno;
- togliendo la spunta a un componente lo si **esclude**: il test non ci passa, e quello che ci andrebbe viene catturato
  come uscita;
- il grafo mostra il tratto incluso e le uscite. Si sposta trascinando e si ingrandisce con la rotellina (o con ＋ e
  −); **Adatta**, o un doppio clic sullo sfondo, torna a tutto il gruppo.

In **Ingresso**, **Quanti flowfile far passare**:

- **al massimo**: il test si ferma appena ne sono usciti tanti;
- **almeno**: diventa un controllo nei risultati.

### 2.3 Risultati

**Chiudere la finestra non ferma il test.** Il test continua e in basso a destra della pagina resta un riquadro con
l'avanzamento, **Apri** per tornare alla finestra e **Ferma** per interromperlo. Quando il test finisce, il riquadro
dice com'è andato e **Vedi i risultati** riapre la finestra sui risultati. Ricaricare o lasciare la pagina di NiFi
invece interrompe il test: mentre un test gira il browser chiede conferma prima di uscire.

Il test resta legato al process group da cui è partito, ma si può guardarlo da qualunque altro: aprendo Autostrade in
un altro gruppo (per esempio un figlio) un avviso dice "Ultimo test nel process group «…»" (o "Test in corso") con
**Vedi i risultati** / **Vedi l'avanzamento**. I risultati completi, resoconto in Markdown compreso, si aprono lì;
**← Torna a questo process group** riporta ai test del gruppo aperto. Da un altro gruppo "→ esempio" non c'è, perché
l'esempio andrebbe nel test sbagliato.

**Processor eseguiti.** A fine test una tabella fa il resoconto di ogni processor del tratto:
- **Lavoro**: il tempo totale passato a lavorare (la somma dei task) e il tempo medio di un task. La barra lo confronta
  con gli altri; il processor che ha lavorato di più è segnato **più lento**;
- **Attivo**: dal primo all'ultimo momento in cui ha lavorato, contando dall'inizio del test;
- **Task**: le esecuzioni, e i thread al lavoro insieme se più di uno;
- **Entrati**, **Usciti** e **Dati** (byte letti e scritti);
- **Dove li ha mandati**: quanti flowfile per coda in uscita. Quelle che di solito vogliono dire un problema
  (`failure`, `retry`, `error`, …) sono in rosso;
- **Errori**: errori e avvisi dei bollettini di NiFi, con i primi messaggi.

Un processor che non ha mai lavorato è "non eseguito". I numeri vengono dai contatori di NiFi letti a ogni controllo.
Sui processor originali includono anche l'altro traffico passato nello stesso momento.

**Resoconto in Markdown.** Sotto il verdetto, la riga **Resoconto** mette tutto il risultato in un file `.md`: data,
NiFi, tipo di test, esito e controlli, cronometro (TEMPO), la tabella dei processor eseguiti, le uscite con quanti
flowfile, i messaggi dei processor, i flowfile rimasti dentro e le note. Contenuti e attributi dei flowfile non ci
finiscono. **Scarica .md** lo scarica, **Copia Markdown** lo copia negli appunti (per un ticket o una chat), **Salva** lo
tiene nel browser: **Resoconti salvati** li elenca (gli ultimi 30, di tutti i NiFi) per riscaricarli o eliminarli.


Per ogni uscita: quanti flowfile, i loro attributi (con le differenze rispetto all'esempio: nuovi, cambiati, uguali)
e il contenuto (JSON indentato; per i file binari o troppo grandi un avviso). In cima ci sono il verdetto dei controlli
dell'output atteso e il motivo della fine:

- tutti i flowfile sono usciti;
- il tratto si è fermato con flowfile ancora dentro (sono elencati);
- raggiunto il massimo;
- tempo scaduto;
- interrotto.

Si vedono anche i messaggi dei processor (bulletin).

- **→ esempio** su un flowfile in uscita lo usa come nuovo esempio in ingresso: comodo per provare il passo dopo.
- **lascia il gruppo di test** (in basso) non cancella il gruppo temporaneo, per guardarlo in NiFi. **Rimuovi il
  gruppo di test** nei risultati lo toglie. Se ne restano da prove precedenti, un avviso in alto lo dice con il
  pulsante **Rimuovi**.

**Chiedi all'AI perché non va.** In fondo ai risultati, un riquadro richiudibile prepara un testo per un assistente
AI con il processor (in formato compatto), i flowfile in ingresso, quello che è uscito, i messaggi di errore e i
controlli non rispettati. In **Cosa ti aspettavi** si può aggiungere cosa doveva succedere. Con **Anonimizza**
contenuti e attributi mantengono la forma ma non i valori (lettere → `x`, cifre → `9`) e gli host diventano segnaposto.
**Copia per l'AI** lo mette negli appunti, da incollare nella chat.

I test (esempi, attese, percorso) restano salvati nel browser per processor e per process group.

### 2.4 TEMPO: cronometrare un flusso

**⏱ TEMPO** misura quanto ci mette un tratto di flusso dalla **partenza** (▶) al **traguardo** (■). Il tempo si ferma
solo quando è uscito dal traguardo anche l'ultimo flowfile partito: se un file viene diviso in mille flowfile, conta
l'arrivo del millesimo. Il percorso si sceglie come in FLOW (scheda **Percorso** o elenco a sinistra), gli esempi in
**Ingresso** (oppure, se la partenza è una sorgente, le esecuzioni). Poi **⏱ Avvia e cronometra**.

Di norma la misura non ha un tempo massimo: va avanti finché il percorso non si svuota, anche con uno scheduling lento,
e si interrompe con **Ferma**. La spunta **tempo massimo** in basso ne mette uno, in secondi.

**Dal vivo.** Mentre la misura gira, la scheda **Risultati** mostra dove sta il flusso: quanti flowfile sono arrivati
e quanti sono ancora nel percorso, e una barra con la strada già fatta dai più indietro. Sotto c'è l'elenco dei
componenti del percorso: per ognuno i flowfile in coda davanti a lui, se sta lavorando, e quanti processor mancano da
lì al traguardo (traguardo compreso; funnel e porte non contano). In alto: quanti processor mancano ai più indietro e
ai più avanti. A misura finita compaiono i risultati.

Nei risultati, in cima:

- il tempo dalla partenza all'ultimo arrivo, il primo arrivo, quanti flowfile sono arrivati e quanti al secondo;
- ✓ se tutti i flowfile partiti sono arrivati, altrimenti ⚠ con chi è uscito dal percorso senza arrivare e chi è
  rimasto dentro: in quel caso il tempo è parziale. I flowfile finiti su relationship terminate nel flusso vero (per
  esempio l'`original` di uno split) sono elencati ma non rendono il tempo parziale.

La misura usa i tempi di coda di NiFi ed è al millisecondo. Con più di 100 flowfile al traguardo NiFi non li elenca
tutti: l'ultimo arrivo è quello visto dal controllo periodico (circa ± 0,2 s), e il risultato lo dice.

Come tutto Autostrade, gira su una copia. Nella copia i processor girano senza attese di scheduling (0 s), quindi si
misura il tempo di lavoro. Con **scheduling del flusso vero** (in basso) tengono quello originale, CRON compreso.
Il test TEMPO è salvato a parte da quello FLOW dello stesso gruppo.

**Sui processor originali.** Con la spunta **sui processor originali** non si fa la copia: il cronometro usa i
processor veri. Partenza e traguardo devono essere processor.

- Gli esempi entrano nella coda vera della partenza da un `GenerateFlowFile` temporaneo, accanto alla partenza, tolto
  alla fine. Se la partenza è una sorgente (es. ListFile) viene eseguita con *Run Once*; se è già in esecuzione va
  fermata prima.
- Tutti i componenti inclusi nel percorso che sono fermi vengono avviati e, alla fine, fermati di nuovo: i processor,
  le porte dei sottogruppi aperti (anche quelle che il grafo salta, tra un processor fuori e uno dentro il
  sottogruppo) e quello che c'è dentro i sottogruppi chiusi. I flowfile in coda davanti a una porta contano come ancora
  nel percorso. Quelli disabilitati vanno abilitati o
  esclusi.
- **I flowfile proseguono come dati veri**, anche dopo il traguardo: per questo serve **Ho capito**.
- Il traguardo non si può catturare senza toccare il flusso: l'arrivo è il contatore dei flowfile lavorati dal
  processor del traguardo, controllato ogni 200 ms. Il tempo è preciso a circa ± 0,2 s, e chi esce dal percorso senza
  arrivare non si vede (si vede chi resta in coda nel percorso). Se nel flusso passa altro traffico nello stesso
  momento, il conteggio può includerlo.

### 2.5 SUITE: tutti i test insieme

La vista **SUITE** elenca i test salvati nel process group aperto (SINGLE e FLOW). **▶ Esegui** li lancia uno dopo
l'altro e mostra l'esito di ognuno (✓ riuscito, ✗ controlli falliti, ⚠ errore); **Apri** porta al test. Comodo dopo una
modifica al flusso, per vedere che i casi di prima funzionano ancora.

### 2.6 Live Log: statistiche dei processor evidenziati

Nel Live Log, modalità **Avanzamento & Errori**, la colonna **★** della tabella evidenzia un processor. Con
**★ Evidenzia la selezione** si evidenziano invece i processor selezionati sul canvas. Per gli evidenziati, sotto la
tabella compaiono le stesse statistiche del resoconto di Autostrade: lavoro, attività, task, flowfile, dati, code in
uscita, errori. Contano da quando il Live Log è partito; **Azzera** le fa ripartire da adesso e **Togli tutti** toglie
l'evidenziazione. Sono numeri del flusso vero: contano tutto il traffico che passa.

## 3. Contenuto dei flowfile ("View content")

Quando in NiFi apri il contenuto di un flowfile (dalla lista di una coda, **View content**, o dalla provenance), al
posto del visualizzatore di NiFi compare quello di StraNiFi, sulla 1.x e sulla 2.x. In alto a destra
**Visualizzatore di NiFi** lo nasconde e lascia il bottone **Apri con StraNiFi** per tornarci. Dalle impostazioni (⚙)
si può partire sempre dal visualizzatore di NiFi, con il solo bottone.

**Formati.** StraNiFi riconosce il formato dai byte, dall'attributo `mime.type` e dal nome del file, e sceglie la vista:

| Contenuto | Viste |
| --- | --- |
| JSON | **Formattato** (indentato; i numeri lunghi restano esatti), **Originale**, **Esadecimale** |
| JSON a righe (NDJSON) | **Formattato**, **Tabella** (una riga per oggetto), **Originale** |
| XML | **Formattato** (indentato), **Originale** |
| CSV | **Tabella** (separatore automatico o scelto: virgola, punto e virgola, tab, barra), **Testo** |
| Parquet | **Tabella**, **JSON** (i record), **Schema** (con righe, gruppi, compressione, metadati) |
| Avro (con lo schema incorporato) | **Tabella**, **JSON**, **Schema** |
| gzip | decompresso al volo, poi come il contenuto che c'è dentro |
| immagini, PDF | l'immagine (clic per le dimensioni reali), il PDF |
| altro testo, binario | **Testo**, **Esadecimale** |

Per i testi si può cambiare la **codifica** (UTF-8, Latin-1, UTF-16) e attivare **A capo**. Parquet si legge senza
compressione o con SNAPPY, GZIP, LZ4; con ZSTD o BROTLI compare un messaggio e resta la vista esadecimale. Avro senza
compressione, deflate o snappy. Parquet e Avro mostrano al massimo 100.000 righe. Sopra i 50 MB StraNiFi chiede prima
di caricare il contenuto.

![JSON formattato nel visualizzatore](img/viewer-1-json.png)

![Tabella di un file Parquet](img/viewer-3-parquet.png)

![CSV come tabella](img/viewer-4-csv.png)

![XML formattato](img/viewer-5-xml.png)

**Cercare.** **Ctrl+F** (o **Cerca**) apre la ricerca: tutte le occorrenze evidenziate, il conteggio, **Invio** /
**F3** alla successiva, **Maiusc+Invio** alla precedente, e i pulsanti **Aa** (maiuscole), **ab** (parola intera),
**.\*** (espressione regolare). Cerca in tutto il contenuto, anche nelle righe non ancora visibili. Nella tabella
evidenzia le righe che contengono il testo; **solo righe trovate** nasconde le altre. **Ctrl+G** porta a una riga.
**Esc** chiude la ricerca.

![Ricerca nel contenuto](img/viewer-2-search.png)

**Copiare e aprire altrove.**

- **Copia tutto** (oppure **Ctrl+A** e poi **Ctrl+C**) mette negli appunti tutto quello che mostra la vista: il testo
  formattato, il JSON dei record, la tabella separata da tab (si incolla in Excel). Poi lo incolli in Notepad++ o dove
  vuoi con **Ctrl+V**, senza salvare un file. Un'estensione del browser non può avviare Notepad++ da sola.
- **Apri in una scheda** apre la vista in una scheda del browser: immagini e PDF nel loro formato, il JSON con il
  visualizzatore JSON del browser, il resto come testo.
- **Scarica** salva il contenuto originale con l'estensione giusta; **Scarica questa vista** salva quello che vedi
  (JSON formattato, tabella come CSV, schema…).

**Attributi.** Il pannello a destra (**Attributi**) mostra gli attributi del flowfile, i principali in cima
(`filename`, `path`, `mime.type`, `uuid`…). Si filtra per nome o valore, un clic su un valore (o su un nome) lo copia,
**JSON** e **Testo** copiano tutti gli attributi. **⇤** lo allarga, **×** lo chiude. Sotto, i **Dettagli**: da quanto è
in coda, l'età, la penalità, il content claim; per la provenance l'evento, il componente e, barrato, il valore
dall'altra parte dell'evento.

![Visualizzatore aperto dalla provenance, con attributi e dettagli](img/viewer-6-provenance.png)

**Altri flowfile della coda.** Con **◀ ▶** in alto si passa al flowfile precedente o successivo della stessa coda (tra
i primi 100 che NiFi elenca), senza tornare alla lista.

## 4. Domande frequenti

**Ho chiuso la finestra senza applicare: ho perso tutto?** No, la bozza è salvata nel browser. Si perde solo
cancellando i dati dell'estensione o con **Nuova bozza** / **Svuota**.

**StraNiFi può rompere un flusso che non ho importato?** No: lavora solo sui componenti collegati alla bozza, e ogni
modifica passa dall'anteprima.

**Una property segreta (password) importata da NiFi viene sovrascritta?** No. NiFi la restituisce mascherata
(`********`) e StraNiFi non la reinvia. Se invece scrivi tu un valore segreto nella bozza, viene salvato in chiaro
nella bozza dentro il browser (vedi [sicurezza.md](sicurezza.md)): meglio usare un parametro sensibile di NiFi.

**Funziona con NiFi 2.x?** Sì. Creazione, modifica, Autostrade e integrazione con la pagina (pulsanti nella barra,
selezione sul canvas, aggiornamento e centratura) sono provati sulla 2.13.0, come sulla 1.28.1. Le differenze sono di
NiFi: la 2.x non ha il variable registry.

**nifAI manda il mio flusso a qualche servizio?** Solo se lo chiedi tu. Con il copia e incolla StraNiFi copia il testo
negli appunti e basta: sei tu a incollarlo dove vuoi. **Apri in Claude/ChatGPT/Gemini** apre la chat con la richiesta
nell'indirizzo della pagina (che resta nella cronologia del browser). Con un modello collegato la richiesta va solo a
quel servizio, e solo quando premi **Invia a…**. I valori sensibili non vengono mai copiati; con **Anonimizza** spariscono anche host, IP, email
e valori dei parametri, ma restano i nomi di processor, property, attributi e flussi (vedi
[sicurezza.md](sicurezza.md)). Prima di incollare il flusso in un servizio esterno, verifica che sia consentito dalle
regole della tua organizzazione.

**Compare l'avviso "NiFi non fornisce il catalogo completo dei componenti"?** Il tuo NiFi non riesce a dare l'elenco
completo dei componenti (succede, per esempio, con alcuni NAR di terze parti). StraNiFi funziona lo stesso: quando usi
un tipo per la prima volta ne legge i dettagli creando per un attimo un gruppo `StraNiFi · catalogo (temporaneo)` nel
process group aperto, che poi cancella. Ogni tipo si legge una volta sola. Serve il permesso di modificare il gruppo
aperto.

**Funziona su Firefox?** Sì, da Firefox 128 (vedi il [README](../README.md) per caricarla). Il comportamento è lo
stesso di Chrome ed Edge.

**L'interfaccia in inglese traduce anche i miei nomi?** No: traduce solo i testi di StraNiFi. Nomi dei processor,
property, contenuti e codice restano come sono. I nomi predefiniti di una bozza nuova ("Nuovo flusso", il gestore
"Errori") vengono creati nella lingua scelta.
