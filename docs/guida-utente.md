# Guida d'uso

Questa guida è per chi costruisce flussi su NiFi con StraNiFi già installato (installazione: [README](../README.md)).
Le parole tra virgolette o in **grassetto** sono quelle che si vedono sui pulsanti.

Dopo il login a NiFi, nella barra dei componenti compaiono due pulsanti: **X** (Processor X) e **Highway**. Sulla 2.x
sono flottanti in basso a destra. **Esc** chiude la finestra aperta.

## 1. Processor X

Processor X lavora su una **bozza**: un flusso descritto come catena di processor, che StraNiFi trasforma in
componenti e connessioni di NiFi. La bozza si salva da sola nel browser (una per istanza di NiFi) e sopravvive alla
chiusura della finestra e al ricaricamento della pagina. **Su NiFi non cambia niente finché non confermi** un'anteprima
(vedi [§1.4](#14-creare-o-applicare-le-modifiche)).

Le tre fasi sono in alto nella finestra: **Structure**, **Life**, **Boring stuff**. Si possono visitare in
qualsiasi ordine.

### 1.1 Structure: la forma del flusso

**La catena.** Premi **+** per aggiungere un processor: si apre l'elenco dei tipi disponibili in quel NiFi, con
ricerca. I processor si mettono in colonna e si collegano da soli con la relationship principale (di solito
`success`). Il **+** tra due nodi inserisce lì in mezzo. Oltre ai processor si possono aggiungere **Funnel** e
**Process Group**.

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
  nuovo; la condizione si scrive poi in Life;
- **↑ Su** / **↓ Giù** per spostare il nodo, **Elimina** per toglierlo. Se esiste già su NiFi, viene eliminato
  quando applichi le modifiche.

**Raggruppare.** Seleziona uno o più nodi (Shift o Ctrl + click), poi **Raggruppa in Process Group**. Porte di
ingresso e uscita vengono create e collegate da sole. **Sciogli il gruppo** fa il contrario.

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

### 1.3 Zoom e Riallinea

- **Zoom** della vista di Structure: i pulsanti **−**, **%** (torna al 100%), **+** e **⤢** (adatta alla finestra) in
  basso, oppure **Ctrl + rotellina**. Lo zoom viene ricordato.
- **⟲ Riallinea** mette in ordine sul canvas di NiFi i componenti del flusso, come se fossero appena stati creati.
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

Life mostra un processor alla volta (si sceglie dalla mappa a sinistra, o da **Configura in Life →** in Structure),
con tre schede:

- **Editor dedicato**, per alcuni tipi:

  | Processor | Scheda | Cosa offre |
  | --- | --- | --- |
  | RouteOnAttribute | Regole di smistamento | condizioni costruite a menu (attributo, confronto, valore) al posto dell'Expression Language |
  | UpdateAttribute | Attributi | per ogni attributo: testo fisso, copia di un altro attributo, data e ora, identificativo nuovo, oppure un'espressione |
  | EvaluateJsonPath | Campi JSON | incolli un JSON di esempio e clicchi i campi che servono; anteprima del valore estratto; **Return Type** |
  | ExtractText | Estrazioni | espressioni regolari con anteprima su un testo di esempio (regex di JavaScript, quasi sempre uguali a quelle Java di NiFi) |
  | JoltTransformJSON | Trasformazione Jolt | la specifica, un JSON di input per le prove e il playground esterno: **Apri nel playground ↗** (nuova scheda) o **Apri qui sotto**. Il link copiato dal playground ("Copy link"), incollato in StraNiFi, riporta indietro spec e input |
  | EvaluateXPath / EvaluateXQuery | Espressioni XML | una riga per valore: nome dell'attributo ed espressione (es. `/ordine/@id`) |

- **Tutte le property**: tutte quelle del processor, raggruppate, con descrizioni. Si vedono solo quelle che contano
  in base alle altre (dipendenze di NiFi).
- **Scheduling**: quando gira e quanti task in parallelo. Si può scrivere in italiano ("ogni 5 minuti", "alle 8:30
  nei giorni feriali", "lunedì e mercoledì alle 9") e premere **Usa**, oppure scegliere tra **Continuo**, **Ogni…**,
  **A orari fissi** e **CRON**. StraNiFi lo traduce nella strategia e nel periodo di NiFi.

Gli esempi incollati negli editor (JSON, testo) restano solo in StraNiFi, salvati con la bozza: non vengono mandati a
NiFi. Meglio non incollarci dati reali riservati.

Nota su EvaluateJsonPath: se il campo estratto è una lista o un oggetto (es. `roles: ["admin","editor"]`), il Return
Type deve essere **json**. Con `scalar`, NiFi manda il flowfile in `failure`: è il comportamento normale di NiFi, non
un errore di StraNiFi. L'editor lo imposta da solo quando scegli una lista o un oggetto, e avvisa con **Usa json** se
il valore è ancora scalar.

Il playground di Jolt è un sito esterno: specifica ed esempio gli vengono passati nell'indirizzo. Non usarlo con dati
riservati (vedi [sicurezza.md](sicurezza.md)).

### 1.7 Boring stuff

Le cose noiose ma necessarie, in quattro schede:

- **Controller service**: i servizi che servono ai processor della bozza (reader, writer, pool di connessioni, …).
  **Collega in automatico** sceglie l'implementazione preferita, riusa quelli che esistono già nel process group (e
  chiede quale, se ce n'è più di uno) e crea anche i servizi che servono ai servizi. Il numero rosso sulla scheda
  conta quelli mancanti. Alla creazione i servizi vengono attivati, se sono validi.
- **Parametri**: un parameter context per il flusso. **Trasforma una property in parametro** sostituisce il valore
  con `#{nome}` in tutti i processor che lo usano.
- **Schema Avro**: incolli un esempio JSON (o CSV) e ottieni lo schema, con i campi facoltativi e i tipi misti già
  sistemati. **Usalo in un servizio** lo mette in un reader o writer.
- **Code**: impostazioni per tutte le code del flusso (back pressure, scadenza, priorità, bilanciamento), più
  **eccezioni** per singola coda. Vengono inviate solo le differenze dai valori di NiFi.

## 2. Highway

Highway prova un processor, o un tratto di flusso, del **process group aperto** con flowfile di esempio, e mostra
cosa esce.

**Come funziona.** Il flusso vero non viene toccato. Highway copia i componenti da provare in un process group
temporaneo (`StraNiFi Highway …`) dentro quello aperto, così vedono gli stessi controller service e parametri. Lì
manda i flowfile di esempio, cattura quello che esce da ogni uscita, e alla fine cancella il gruppo temporaneo.

> **I processor girano davvero.** Quelli che scrivono su sistemi esterni (Put\*, Publish\*, InvokeHTTP, …) scrivono
> anche durante il test. Highway li segnala in basso e chiede **Ho capito** prima di partire. Anche quelli che leggono
> o consumano dati veri (file, topic, tabelle) vengono segnalati. Per provarli senza effetti, escludili dal tratto.

### 2.1 SINGLE: un processor

1. Seleziona il processor sul canvas prima di aprire Highway, oppure sceglilo nell'elenco a sinistra.
2. **Ingresso**: uno o più esempi, ciascuno con contenuto (JSON, CSV, testo; **{ }** lo indenta), attributi e numero
   di copie.
   - L'Expression Language funziona negli attributi, non nel contenuto, che arriva com'è.
   - **Prendi dalla coda in ingresso** copia fino a 5 flowfile veri dalla coda che entra nel processor. La coda non
     viene toccata.
   - Se il processor è una sorgente (es. GenerateFlowFile) non servono esempi: viene eseguito con *Run Once* per il
     numero di **Esecuzioni** indicato.
3. **Output atteso** (facoltativo):
   - quanti flowfile per uscita;
   - attributi da controllare: presente, assente, uguale a, contiene, regex, o solo evidenzia;
   - contenuto: contiene, uguale a, JSON equivalente a, regex.
4. **▶ Esegui test**. **Interrompi** lo ferma; **max … s** è il tempo massimo.

### 2.2 FLOW: un tratto di flusso

Come SINGLE, con in più la scheda **Percorso**:

- ▶ sceglie dove parte il test, ■ dove si ferma (anche più di una fine);
- togliendo la spunta a un componente lo si **esclude**: il test non ci passa, e quello che ci andrebbe viene catturato
  come uscita;
- il grafo mostra il tratto incluso e le uscite.

In **Ingresso**, **Quanti flowfile far passare**:

- **al massimo**: il test si ferma appena ne sono usciti tanti;
- **almeno**: diventa un controllo nei risultati.

### 2.3 Risultati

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

I test (esempi, attese, percorso) restano salvati nel browser per processor e per process group.

## 3. Domande frequenti

**Ho chiuso la finestra senza applicare: ho perso tutto?** No, la bozza è salvata nel browser. Si perde solo
cancellando i dati dell'estensione o con **Nuova bozza** / **Svuota**.

**StraNiFi può rompere un flusso che non ho importato?** No: lavora solo sui componenti collegati alla bozza, e ogni
modifica passa dall'anteprima.

**Una property segreta (password) importata da NiFi viene sovrascritta?** No. NiFi la restituisce mascherata
(`********`) e StraNiFi non la reinvia. Se invece scrivi tu un valore segreto nella bozza, viene salvato in chiaro
nella bozza dentro il browser (vedi [sicurezza.md](sicurezza.md)): meglio usare un parametro sensibile di NiFi.

**Funziona con NiFi 2.x?** In via sperimentale. Creazione, modifica e Highway sono provati sulla 2.13.0;
l'integrazione con l'interfaccia (pulsanti, aggiornamento del canvas) è meno rifinita che sulla 1.x.
