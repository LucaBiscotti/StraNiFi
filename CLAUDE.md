# StraNiFi — guida per Claude

Estensione browser (Chrome/Edge/Firefox, Manifest V3) che semplifica Apache NiFi 1.x e 2.x. Scritta quasi
interamente da un'AI: interfaccia, commenti e documentazione sono **in italiano**; nomi di tipi e funzioni in
inglese. **Rispondi all'utente in italiano.**

Documentazione completa in `docs/` (italiano): [architettura](docs/architettura.md), [sviluppo](docs/sviluppo.md),
[test](docs/test.md), [sicurezza](docs/sicurezza.md), [guida utente](docs/guida-utente.md). Stato e prossimi passi:
`TODO.md`. Leggi la sezione pertinente invece di esplorare il repository.

## Comandi (da `extension/`)

Node 24 (esegue i `.ts` dei test direttamente, niente transpiler). Dipendenze già installate: non toccarle.

| Comando | Cosa fa |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` (esbuild non controlla i tipi: lanciarlo sempre prima di consegnare) |
| `npm test` | unit test (`node --test "test/**/*.test.ts"`), niente rete né browser, pochi secondi |
| `node --test test/<file>.test.ts` | un solo file; `--test-name-pattern="…"` per un solo test |
| `npm run build` | `dist/` (Chrome/Edge) e `dist-firefox/` |
| `npm run test:viewer` | e2e del visualizzatore: build + Chrome, **NiFi finto**, non serve Docker |

Gli altri test (`test:nifi`, `test:highway`, `test:jolt`, `test:ai`, `test:e2e*`, `test:firefox`, `test:i18n`,
`test:editors`, `test:nifai`) richiedono i NiFi Docker locali (1.x su 9443, 2.x su 8443) e/o un browser: vedi
`docs/test.md`. Non lanciarli contro NiFi condivisi o di produzione (cancellano process group per nome). Se il
compito non li richiede, bastano typecheck + unit test delle parti toccate.

## Mappa del codice (`extension/src/`)

- `content.tsx` avvio (rileva NiFi, monta la UI in uno shadow DOM, Preact); `main-world.ts` + `bridge.ts` ponte verso
  `window.nf` della 1.x; `background.ts` apre le chat AI; `storage.ts`/`settings.ts` su `chrome.storage.local`.
- `adapters/` differenze di pagina tra NiFi 1.x (`v1.ts`) e 2.x (`v2.ts`), dietro l'interfaccia `UiAdapter`.
- `nifi/` accesso a NiFi, nessuna logica di dominio: `api.ts` (client REST, **unico punto per le `fetch`**),
  `detect.ts`, `catalog*.ts`, `snapshot.ts`, `queues.ts`, `run-state.ts`, `content-ref.ts`.
- `model/` **logica pura e testabile**, non importa mai da `ui/`. Principali: `structure.ts` (bozza), `compile.ts`
  (bozza → piano), `sync.ts` (piano → operazioni su NiFi), `importer.ts` (canvas → bozza), `highway*.ts`,
  `ai-format.ts` (nifAI), `content-view.ts`/`parquet.ts`/`avro-file.ts`/`compress.ts` (visualizzatore), `life.ts`.
- `ui/` componenti Preact: `structure/`, `life/`, `boring/`, `nifai/`, `highway/`, `viewer/`; stili in `styles.ts`.
- `i18n/` dizionario italiano → inglese (`en-*.ts`), applicato al DOM da `dom.ts`.
- `test/` unit (`*.test.ts`), `integration/` (NiFi vero), `e2e/` (browser).

Funzioni di prodotto: **Processor X** (Structure, Life, Boring stuff, nifAI), **Highway** (in italiano
"Autostrade": test dei processor), **visualizzatore** di "View content".

## Convenzioni da rispettare

- **Logica in `src/model/`** come funzioni pure; i componenti in `src/ui/` la chiamano e mostrano il risultato.
- **NiFi solo via `NiFiApi`**: niente `fetch` sparsi; i moduli del modello ricevono il client come parametro.
- **Testi nuovi dell'interfaccia**: scritti in italiano nel componente + coppia `[italiano, inglese]` in
  `src/i18n/en-7.ts` (`{0}`, `{1}` per le parti variabili). `data-no-tr` per ciò che non va tradotto. `npm test`
  controlla i doppioni.
- **Niente HTML da stringhe** (Preact fa l'escape); eccezione solo le icone SVG costanti di `ui/icons.tsx`.
- **Bozza modificata solo con `update(fn)`**; i nodi si ritrovano per uid (`findNode`), mai per riferimento.
- **Compatibilità delle bozze salvate**: se cambia la forma di `StructureDraft` o `HwTest`, aggiorna `migrateDraft` /
  `fillBoring` in `structure.ts`. Le chiavi del piano sono stabili: cambiarle richiede una migrazione.
- **Differenze 1.x/2.x**: di pagina negli adattatori; di API cercando property per `displayName` nel catalogo.
- **Ogni funzione nuova ha il suo test** (logica pura → file unit del modulo; quello che Structure crea su NiFi →
  `compile.test.ts` + `import.test.ts` con `roundTrip`, poi `apply.int.ts`). I messaggi di `assert` sono in italiano.
- Il giro completo (bozza → piano → NiFi → import → stesso piano, zero operazioni) è il test di riferimento di
  Structure.

## Regole di lavoro

- Non committare `.env` (credenziali dei NiFi locali), `dist/`, `dist-firefox/`, `release/`, `test-results/`.
- Se cambia il comportamento visibile, aggiorna la documentazione pertinente in `docs/` e, se serve, `README.md`
  (in inglese) e `TODO.md`.
- Dopo una modifica all'interfaccia: `npm run build`, ↻ sull'estensione e ricarica della pagina di NiFi per provarla.
