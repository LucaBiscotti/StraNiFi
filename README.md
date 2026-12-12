# StraNiFi

> **Vibe-coded project.** StraNiFi was written almost entirely by an AI (Claude, via Claude Code), following a
> person's direction and testing. The code has not been reviewed line by line by a developer. It is covered by
> automated tests (unit tests, integration tests against a real NiFi, and end-to-end tests in the browser), but use it
> with care: try it on a test instance first, not in production.

A browser extension (Chrome, Edge, Firefox) for Apache NiFi 1.x and 2.x that makes NiFi easier to use. The interface
is available in Italian or English (⚙ → Lingua / Language).

- **Processor X**: guided flow building in three phases, plus nifAI
  - *Structure*: a chain of processors laid out automatically, `+` placeholders, relationship handling (failure, retry, unmatched…), branches, and process groups with managed ports (including multiple input and output ports). Error handlers can have several steps (e.g. UpdateAttribute → PutDatabaseRecord), each with one component shared by all, one per processor, or one per group of processors. Process groups can be shown collapsed, each processor's box shows its state on NiFi (running, stopped, disabled), and a checklist starts, stops, enables or disables processors and empties the queues you pick.
  - *Life*: properties and scheduling for each processor, with simplified editors (RouteOnAttribute without EL, UpdateAttribute, EvaluateJsonPath, ExtractText, JoltTransformJSON with spec testing inside StraNiFi), an Expression Language tester (instant result on sample attributes, checked against NiFi on request) and a searchable reference of the Expression Language functions, which you can insert into a field with one click.
  - *Boring stuff*: controller services (of the flow, of parent groups and of the controller), parameters, variables (NiFi 1.x), Avro schemas from a sample payload, queue strategies, bottlenecks. Plus tools that work on the live flow: find a flowfile by UUID, filename or attribute and follow its lifeline through provenance (changed attributes, content before/after), a flow check (plain-text secrets, default names, unused services and parameters, disconnected components), find and replace across all properties of a process group, and a comparison of two process groups (also across NiFi instances or with an exported flow definition) or two parameter contexts.
  - *nifAI*: the flow in a compact format for any AI assistant (about 90% shorter than NiFi's JSON), with ready-made prompts and optional anonymization. The pasted answer is checked (errors with suggestions, list of changes) and loaded into the draft. Also available in Life ("Get help from the AI" on a processor) and in Highway ("Ask the AI why it does not work"). No extra subscriptions: copy and paste into the chat you already use, open Claude, ChatGPT or Gemini with the prompt already filled in, or connect a local or company model (Ollama, LM Studio, any OpenAI-compatible service) that answers on its own.
- **Highway** (Autostrade in the Italian UI): test a single processor with simulated input, or a section of a flow (start, end, exclusions, number of flowfiles), with preset expected output and test suites you can rerun together.
- **Content viewer**: NiFi's "View content" (queues and provenance) opens in StraNiFi's viewer instead: formatted JSON and XML, tables for CSV, Parquet, Avro and JSON lines, gzip decompressed on the fly, a real Ctrl+F (highlights, count, case, whole word, regex), copy everything to paste into Notepad++ or Excel, open in a tab or download, the flowfile attributes in a collapsible panel, and previous/next flowfile of the same queue.

Processor X also edits existing flows: select a process group on the canvas (or some components, or nothing for the
open group) and press **Import from canvas**. From there you change structure and properties, and **Apply changes**
shows the list of operations before running them. It only touches what is in the draft; components moved to another
process group are not recreated.

Highway works on the open process group and does not touch the real flow. It copies the components under test into a
temporary process group inside the original one (so they see the same controller services and parameters), sends the
sample flowfiles there and captures what comes out. At the end the temporary group is deleted. The processors do run
for real, though: those that write to external systems (Put*, Publish*, InvokeHTTP…) do so during the test too, and
Highway asks for confirmation before starting.

Full documentation (user guide, architecture, development, security, tests; in Italian): [docs/](docs/README.md).
Status and next steps: [TODO.md](TODO.md).

## Installing the extension

```powershell
cd extension
npm install
npm run build               # builds extension/dist (Chrome/Edge) and extension/dist-firefox
npm run package             # optional: ready-made zips in extension/release/
```

**Chrome / Edge**

1. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
2. **Load unpacked** → choose the `extension/dist` folder.

**Firefox** (128 or later)

1. Open `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on** → choose `extension/dist-firefox/manifest.json`.
   A temporary extension stays loaded until Firefox is closed.

Then open NiFi (any address ending in `/nifi/`) and log in: **X** (Processor X) and **Highway** (Autostrade with the
Italian interface) appear in the components toolbar. The extension detects the NiFi version by itself; both 1.x and
2.x are supported.

After changing the code: `npm run build`, press ↻ on the extension's card, then reload the NiFi page.
During development `npm run watch` rebuilds on every save.

## Tests

```powershell
cd extension
npm test                       # model, layout, Jolt, translations: no NiFi needed
npm run typecheck
npm run test:nifi -- 9443      # against a real NiFi (8443 for 2.x): creates "StraNiFi demo", reimports it, edits it, blocks and rollback, services, parameters, variables, queues
npm run test:highway -- 9443   # Highway against a real NiFi: SINGLE, source, FLOW with exclusions and services, cleanup
npm run test:jolt -- 9443      # StraNiFi's Jolt engine compared with NiFi's
npm run test:e2e -- 9443       # Chrome + extension on NiFi 1.x; screenshots in test-results/
npm run test:e2e2 -- 8443      # Chrome + extension on NiFi 2.x
npm run test:firefox -- 8443   # Firefox + extension (9443 or 8443)
npm run test:i18n -- 9443      # English interface: reports text still in Italian
npm run test:editors -- 9443   # Life editors (RouteOnAttribute, UpdateAttribute, EL functions) and Structure branches
npm run test:viewer            # content viewer in Chrome against a fake NiFi (no Docker needed)
```

Details in [docs/test.md](docs/test.md).

## Development environment: local NiFi (Docker)

Requirements: Docker Desktop running.

```powershell
copy .env.example .env      # then set NIFI_PASSWORD (at least 12 characters)
docker compose up -d        # first start: 1-2 minutes
```

- NiFi 1.x UI: <https://localhost:9443/nifi> · NiFi 2.x: <https://localhost:8443/nifi> (self-signed certificate: accept the browser warning)
- Credentials: `NIFI_USERNAME` / `NIFI_PASSWORD` in `.env` (never commit this file)
- Logs: `docker compose logs -f nifi1` (1.x) or `nifi` (2.x)
- Stop: `docker compose down` (data stays in the volumes)
- Full reset: `docker compose down -v`

The `samples/` folder is mounted in the container at `/opt/nifi/samples`: it holds the input files for the tests.
