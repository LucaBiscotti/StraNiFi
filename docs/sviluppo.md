# Sviluppo e build

Come si prepara l'ambiente, come si costruisce l'estensione, dove mettere le mani per aggiungere qualcosa.
L'architettura è descritta in [architettura.md](architettura.md), i test in [test.md](test.md).

## 1. Requisiti

| Strumento | Versione usata | Note |
| --- | --- | --- |
| Node.js | 24 | Esegue direttamente i file `.ts` dei test (type stripping nativo): niente `ts-node` né transpiler per i test. Serve almeno Node 22.18 o 23.6. |
| npm | quella di Node | |
| Docker Desktop | recente | Per i due NiFi locali. |
| Google Chrome | stabile | Per l'estensione e per i test e2e (`C:\Program Files\Google\Chrome\Application\chrome.exe`, oppure `CHROME_PATH`). |
| Mozilla Firefox | ≥ 128 | Facoltativo: per la build Firefox e `test:firefox` (`C:\Program Files\Mozilla Firefox\firefox.exe`, oppure `FIREFOX_PATH`). |

Dipendenze (`extension/package.json`):

- runtime: solo `preact` (finisce nel bundle);
- sviluppo: `esbuild` (bundle), `typescript` (solo controllo dei tipi), `@types/chrome`, `@types/node`,
  `puppeteer-core` (test e2e; usa il Chrome o il Firefox installato, non ne scarica uno).

## 2. NiFi locali (Docker)

Il file `compose.yml` nella radice avvia due istanze single-user:

| Servizio | Container | Immagine | Indirizzo |
| --- | --- | --- | --- |
| `nifi1` | `stranifi-nifi1` | `apache/nifi:1.28.1` | <https://localhost:9443/nifi> |
| `nifi` | `stranifi-nifi` | `apache/nifi:2.13.0` | <https://localhost:8443/nifi> |

```powershell
copy .env.example .env        # imposta NIFI_PASSWORD: almeno 12 caratteri, altrimenti NiFi ne genera una casuale
docker compose up -d          # primo avvio: 1-2 minuti
docker compose logs -f nifi1  # log della 1.x (nifi per la 2.x)
docker compose down           # stop, i dati restano nei volumi
docker compose down -v        # reset completo: cancella flussi e repository
```

Versioni e porte si cambiano in `.env` (`NIFI_VERSION`, `NIFI_PORT`, `NIFI1_VERSION`, `NIFI1_PORT`). La cartella
`samples/` è montata in `/opt/nifi/samples` per i file di input. I certificati sono self-signed: il browser chiede
di accettarli la prima volta.

## 3. Build

```powershell
cd extension
npm install
npm run build        # dist/ e dist-firefox/ pulite, poi due bundle minificati
npm run watch        # ricompila a ogni salvataggio, con source map inline
npm run typecheck    # tsc --noEmit su src e test
npm run package      # build + zip in release/ (stranifi-<versione>-chrome.zip, stranifi-<versione>-firefox.zip)
npm run icons        # rigenera public/icons/*.png da tools/make-icons.ts
```

`build.mjs`:

1. cancella e ricrea `dist/`, copia `public/` (`manifest.json` e `icons/`);
2. esegue esbuild con due entry point: `content` (`src/content.tsx`) e `main-world` (`src/main-world.ts`);
3. formato IIFE, target `chrome111` e `firefox128`, JSX automatico di Preact, minificato (in watch: non minificato, con source map);
4. copia `dist/` in `dist-firefox/` e aggiunge al manifest `browser_specific_settings` (id, versione minima,
   `data_collection_permissions`);
5. con `--package` (`npm run package`) scrive i due zip in `release/`, con un piccolo scrittore zip interno (nessuna
   dipendenza in più).

Le icone (`public/icons/icon-16|32|48|128.png`) sono disegnate in codice da `tools/make-icons.ts` (lo stesso X a
nastri della barra di NiFi) e scritte come PNG senza librerie: si rigenerano con `npm run icons`.

esbuild non controlla i tipi: prima di consegnare va lanciato `npm run typecheck` (lo fanno anche i test, perché
importano gli stessi file).

### Caricare l'estensione

1. `chrome://extensions` (o `edge://extensions`) → **Modalità sviluppatore**.
2. **Carica estensione non pacchettizzata** → `extension/dist`.
3. Apri NiFi, fai login: nella barra compaiono **X** e **Autostrade** (Highway in inglese).

In Firefox: `about:debugging#/runtime/this-firefox` → **Carica componente aggiuntivo temporaneo** →
`extension/dist-firefox/manifest.json`. Resta caricata fino alla chiusura del browser.

Dopo ogni build: ↻ sulla scheda dell'estensione e ricarica della pagina di NiFi. Le bozze restano (sono in
`chrome.storage.local`).

### Debug

- I messaggi dell'estensione nella console della pagina iniziano con `[StraNiFi]` (es. la versione riconosciuta).
- Il content script compare negli strumenti per sviluppatori sotto *Sources → Content scripts*; con `npm run watch`
  ci sono le source map.
- L'interfaccia sta in `#stranifi-root` → `#shadow-root (open)`: si ispeziona come il resto della pagina.
- Bozze e test salvati: strumenti per sviluppatori → *Application → Extension storage* (o
  `chrome.storage.local.get(null)` dalla console del content script).

## 4. Convenzioni

- **Lingua**: interfaccia, commenti e documentazione in italiano. Nomi di tipi e funzioni in inglese. L'inglese
  dell'interfaccia è un dizionario: un testo nuovo si scrive in italiano nel componente e si aggiunge la coppia
  `[italiano, inglese]` in `src/i18n/en-6.ts` (con `{0}`, `{1}` per le parti variabili). Per testi che non devono
  essere tradotti (dati, nomi) basta `data-no-tr` sull'elemento; `textarea`, `code`, `pre` e `.mono` sono già esclusi.
  Vedi [architettura.md § 6](architettura.md#6-lingua).
- **Logica fuori dall'interfaccia**: tutto quello che si può testare senza browser va in `src/model/` come funzioni
  pure; i componenti in `src/ui/` chiamano il modello e mostrano il risultato.
- **NiFi solo via `NiFiApi`**: niente `fetch` sparsi. I moduli del modello che parlano con NiFi ricevono il client
  come parametro.
- **Niente HTML da stringhe**: Preact fa l'escape del testo. Le uniche eccezioni sono le icone SVG costanti di
  `ui/icons.tsx` (vedi [sicurezza.md](sicurezza.md)).
- **Modifiche alla bozza solo con `update(fn)`**: `fn` riceve una copia e la può modificare; i nodi si ritrovano per
  uid (`findNode`), mai per riferimento a oggetti di un render precedente.
- **Compatibilità delle bozze**: se cambia la forma di `StructureDraft` o `HwTest`, aggiornare `migrateDraft` /
  `fillBoring` in `structure.ts`, perché le bozze salvate dagli utenti continuino ad aprirsi.
- **Chiavi del piano stabili**: cambiarle vuol dire perdere i `bindings` delle bozze esistenti, cioè componenti
  ricreati al posto di quelli veri. Se una chiave deve cambiare, serve una migrazione.
- **Versioni di NiFi**: le differenze di pagina stanno negli adattatori; le differenze di API (nomi di property come
  `generate-ff-custom-text` in 1.x e dinamica in 2.x) si risolvono cercando per `displayName` nel catalogo.
- Ogni funzione nuova arriva con il suo test (vedi [test.md](test.md)).

## 5. Come aggiungere…

### Un editor dedicato in Life

1. Logica (conversioni, anteprime) in `src/model/life.ts` o in un modulo nuovo, con test in
   `test/life-helpers.test.ts`.
2. Componente in `src/ui/life/editors.tsx`, con le props `EditorProps` (`node`, `def`, `edit`).
3. Associarlo al tipo di processor: un valore nuovo in `SpecialEditor` e un `case` in `specialEditor()`
   (`life.ts`), poi il ramo corrispondente nella scheda "special" di `LifeTab.tsx`.
4. Scrivere le property con `setProp`, così vengono segnate come modificate e la sincronizzazione le invia.

### Una regola, un'azione o un tipo di nodo in Structure

1. Tipo in `structure.ts` (`RelAction`, `FlowNode`, …) e migrazione delle bozze vecchie se serve.
2. Traduzione in componenti e connessioni in `compile.ts`.
3. Riconoscimento in `importer.ts`, altrimenti un flusso creato con la funzione nuova non torna uguale all'import.
4. Test: compilazione (`compile.test.ts`) e giro completo (`import.test.ts`), poi una sezione in
   `test/integration/apply.int.ts` che crea, controlla zero operazioni, reimporta e controlla di nuovo zero
   operazioni.

### Un testo o una schermata nuova, in inglese

1. Scrivere il testo in italiano nel componente, come al solito.
2. Aggiungere la traduzione in `src/i18n/en-6.ts`. Frasi con valori in mezzo: `['Salvate {0} property in "{1}".',
   'Saved {0} properties in "{1}".']`. Testi spezzati da `<b>` o `<code>` si traducono pezzo per pezzo.
3. `npm test` (nessun doppione in conflitto) e `npm run test:i18n -- 9443`, che segnala i testi ancora italiani.

### Supporto a una nuova versione di NiFi

1. `detect.ts` riconosce la versione da `/flow/about`.
2. Se cambia la pagina: un adattatore nuovo in `src/adapters/` e la scelta in `createAdapter`.
3. Se cambia l'API: correzioni in `nifi/snapshot.ts` (lettura) e `model/sync.ts` (scrittura).
4. Un servizio in più in `compose.yml` e tutti i test d'integrazione lanciati anche sulla nuova porta.

## 6. Rilascio

Non c'è un pacchetto pubblicato negli store: l'estensione si installa da `dist/` (o `dist-firefox/`) in modalità
sviluppatore, oppure dagli zip di `npm run package`. Prima di consegnare una versione:

1. `npm run typecheck` senza errori;
2. `npm test` (unit) tutto verde;
3. i test d'integrazione su 9443 e 8443 (`test:nifi`, `test:highway`, `test:jolt`);
4. gli e2e (`test:e2e -- 9443`, `test:e2e2 -- 8443`, `test:firefox`, `test:i18n`) e controllo a occhio degli
   screenshot in `extension/test-results/`;
5. versione aggiornata in `public/manifest.json` e `package.json`;
6. `npm run package` e consegna degli zip di `release/` (la cartella è in `.gitignore`).

Il dettaglio di cosa coprono i comandi e cosa lasciano su NiFi è in [test.md](test.md).
