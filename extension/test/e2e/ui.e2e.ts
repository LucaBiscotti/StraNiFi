// Prova end-to-end: Chrome vero + estensione compilata (dist/) + NiFi in Docker.
// Uso: npm run build && node test/e2e/ui.e2e.ts [porta] [cartella-screenshot]
// Costruisce un flusso dall'interfaccia di Processor X, lo crea sul canvas e salva gli screenshot.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer, { type Page } from 'puppeteer-core';

const port = process.argv[2] ?? '9443';
const shots = resolve(process.argv[3] ?? 'test-results');
mkdirSync(shots, { recursive: true });
const env = Object.fromEntries(
  readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l: string) => l.includes('='))
    .map((l: string) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const origin = `https://localhost:${port}`;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  acceptInsecureCerts: true,
  enableExtensions: [resolve('dist')],
  defaultViewport: { width: 1600, height: 1000 },
  args: ['--ignore-certificate-errors'],
});
const errors: string[] = [];
try {
  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.text().includes('StraNiFi')) console.log('  [pagina]', m.text());
    if (m.type() === 'error' && m.text().includes('StraNiFi')) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));

  // Login via API dalla stessa origin: NiFi imposta i cookie di sessione.
  await page.goto(`${origin}/nifi-api/access/config`);
  const status = await page.evaluate(
    async (u, p) => {
      const r = await fetch('/nifi-api/access/token', { method: 'POST', body: new URLSearchParams({ username: u, password: p }) });
      return r.status;
    },
    env.NIFI_USERNAME,
    env.NIFI_PASSWORD,
  );
  assert.equal(status, 201, 'login');

  // Via i gruppi lasciati dai giri precedenti
  await page.evaluate(async () => {
    const token = document.cookie.match(/__Secure-Request-Token=([^;]+)/)?.[1] ?? '';
    const headers = { 'Request-Token': decodeURIComponent(token), 'Content-Type': 'application/json' };
    const r = await fetch('/nifi-api/flow/process-groups/root').then((x) => x.json());
    for (const g of r.processGroupFlow.flow.processGroups) {
      if (!/^Flusso e2e/.test(g.component.name)) continue;
      // servizi attivi e code piene impediscono la cancellazione
      const svcs = await fetch(`/nifi-api/flow/process-groups/${g.id}/controller-services?includeAncestorGroups=false&includeDescendantGroups=true`).then((x) => x.json());
      for (const s of svcs.controllerServices)
        if (s.component.state !== 'DISABLED')
          await fetch(`/nifi-api/controller-services/${s.id}/run-status`, { method: 'PUT', headers, body: JSON.stringify({ revision: { ...s.revision, clientId: 'e2e' }, state: 'DISABLED' }) });
      await new Promise((ok) => setTimeout(ok, 1500));
      const cur = await fetch(`/nifi-api/process-groups/${g.id}`).then((x) => x.json());
      await fetch(`/nifi-api/process-groups/${g.id}?version=${cur.revision.version}&clientId=e2e`, { method: 'DELETE', headers });
    }
    const ctxs = await fetch('/nifi-api/flow/parameter-contexts').then((x) => x.json());
    for (const c of ctxs.parameterContexts ?? [])
      if (/^Flusso e2e/.test(c.component?.name ?? ''))
        await fetch(`/nifi-api/parameter-contexts/${c.id}?version=${c.revision.version}&clientId=e2e`, { method: 'DELETE', headers });
  });

  await page.goto(`${origin}/nifi/`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.stranifi-btn', { timeout: 30000 });
  const inToolbar = await page.$$eval('#component-container .stranifi-btn', (b) => b.length);
  console.log('bottoni nella barra di NiFi:', inToolbar);
  await page.screenshot({ path: `${shots}/1-toolbar.png`, clip: { x: 0, y: 0, width: 1000, height: 70 } });

  await page.click('.stranifi-btn[data-stranifi="x"]');
  const $ = (sel: string) => `#stranifi-root >>> ${sel}`;
  await page.waitForSelector($('.plus'), { timeout: 30000 });

  const addAtEnd = async (query: string, plusIndex = -1) => {
    const pluses = await page.$$($('.plus'));
    await pluses.at(plusIndex)!.click();
    await page.waitForSelector($('.picker input'));
    await page.keyboard.type(query);
    await new Promise((r) => setTimeout(r, 150));
    await page.keyboard.press('Enter');
    await page.waitForSelector($('.picker'), { hidden: true });
  };
  const sideInput = async (placeholder: string, text: string) => {
    const el = await page.waitForSelector($(`.side input[placeholder="${placeholder}"]`));
    await el!.click();
    await selectAllAndType(text);
  };
  const selectAllAndType = async (text: string) => {
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type(text);
  };
  const clickCard = async (name: string, shift = false) => {
    const cards = await page.$$($('.card'));
    for (const c of cards) {
      const n = await c.$eval('.name', (e) => e.textContent?.trim());
      if (n === name) {
        if (shift) await page.keyboard.down('Shift');
        await c.click();
        if (shift) await page.keyboard.up('Shift');
        return;
      }
    }
    throw new Error(`box non trovato: ${name}`);
  };

  // Nome del flusso
  const nameInput = await page.waitForSelector($('.side input[type=text]'));
  await nameInput!.click();
  await selectAllAndType('Flusso e2e');

  await addAtEnd('GenerateFlowFile');
  await addAtEnd('InvokeHTTP');
  await addAtEnd('RouteOnAttribute');
  // RouteOnAttribute è selezionato: aggiungo la relationship dinamica "json" -> nuovo ramo
  await sideInput('Name from Dynamic Property', 'json');
  await page.keyboard.press('Enter');
  await page.waitForSelector($('.branch'));
  // + del ramo (il primo "+" in ordine di documento è quello del ramo, l'ultimo è quello principale)
  await addAtEnd('UpdateAttribute', 0);
  await addAtEnd('LogAttribute');
  await addAtEnd('PutFile');
  // LogAttribute + PutFile -> process group
  await clickCard('LogAttribute');
  await clickCard('PutFile', true);
  const groupBtn = await page.waitForSelector($('.side .btn.primary'));
  await groupBtn!.click();
  await page.waitForSelector($('.group-box'));
  await page.screenshot({ path: `${shots}/2-structure.png` });

  // Raggruppo UpdateAttribute (ramo) da solo in un process group: shift-click non serve, basta il gruppo da 1
  const cards = await page.$$($('.card'));
  console.log('box nella bozza:', cards.length);

  // avvisi: il numero sul pulsante "⚠ Avvisi" (la finestra li elenca per intero)
  const warnings = await page.$$eval($('.log-btn .badge'), (d) => d.map((x) => x.textContent));
  console.log('avvisi:', warnings[0] ?? '0');

  // Crea: anteprima delle operazioni, poi conferma
  const confirmSync = async (shot: string) => {
    await page.click($('.footer .btn.primary'));
    await page.waitForSelector($('.picker.preview'), { timeout: 60000 });
    await page.screenshot({ path: `${shots}/${shot}` });
    const ops = await page.$$eval($('.picker.preview .ops li'), (l) => l.map((x) => x.textContent?.trim()));
    await page.click($('.picker.preview footer .btn.primary'));
    await page.waitForSelector($('.small-msg'), { timeout: 60000 });
    const msg = await page.$eval($('.small-msg'), (e) => ({ ok: e.classList.contains('ok'), text: e.textContent }));
    assert.ok(msg.ok, `sincronizzazione fallita: ${msg.text}`);
    return ops;
  };
  const created = await confirmSync('3-preview-create.png');
  console.log('operazioni di creazione:', created.length);

  // ---- Life
  const clickText = async (sel: string, text: string) => {
    for (const el of await page.$$($(sel))) {
      const t = await el.evaluate((e) => e.textContent?.trim() ?? '');
      if (t.includes(text)) return el.click();
    }
    throw new Error(`non trovato: ${sel} "${text}"`);
  };
  const propInput = async (label: string) => {
    for (const p of await page.$$($('.life-content .prop'))) {
      const name = await p.$eval('.prop-name', (e) => e.firstChild?.textContent?.trim());
      if (name === label) return (await p.$('input, textarea, select'))!;
    }
    throw new Error(`property non trovata: ${label}`);
  };
  await clickText('.footer .btn', 'Life');
  await page.waitForSelector($('.life-head'));
  await clickText('.proc-list li', 'InvokeHTTP');
  await clickText('.tabs button', 'Tutte le property');
  const url = await propInput('HTTP URL');
  await url.click();
  await page.keyboard.type('https://example.org/api');
  await clickText('.tabs button', 'Scheduling');
  const schedText = await page.waitForSelector($('.life-content input[type=text]'));
  await schedText!.click();
  await page.keyboard.type('ogni 10 minuti');
  await page.keyboard.press('Enter');
  await page.waitForSelector($('.sched-result'));
  await page.screenshot({ path: `${shots}/4-life-scheduling.png` });

  await clickText('.proc-list li', 'RouteOnAttribute');
  await page.waitForSelector($('.cond'));
  const condInputs = await page.$$($('.cond input[type=text]'));
  await condInputs[0].click();
  await page.keyboard.type('mime.type');
  await condInputs[1].click();
  await page.keyboard.type('application/json');
  await page.screenshot({ path: `${shots}/5-life-route.png` });

  const updates = await confirmSync('6-preview-update.png');
  console.log('operazioni di modifica:', updates);
  assert.ok(updates.every((o) => !o?.startsWith('elimina')), 'nessuna eliminazione');

  const procs = await page.evaluate(async () => {
    const root = await fetch('/nifi-api/flow/process-groups/root').then((x) => x.json());
    const g = root.processGroupFlow.flow.processGroups.filter((x: any) => x.component.name === 'Flusso e2e').at(-1);
    const flow = await fetch(`/nifi-api/flow/process-groups/${g.id}`).then((x) => x.json());
    return { groupId: g.id as string, procs: flow.processGroupFlow.flow.processors.map((p: any) => p.component) };
  });
  const invoke = procs.procs.find((p: any) => p.name === 'InvokeHTTP');
  assert.equal(invoke.config.schedulingPeriod, '10 min');
  assert.ok(Object.values(invoke.config.properties).includes('https://example.org/api'), 'URL impostato');
  const route = procs.procs.find((p: any) => p.name === 'RouteOnAttribute');
  assert.equal(route.config.properties.json, "${mime.type:equals('application/json')}");

  await page.keyboard.press('Escape');
  await page.waitForSelector($('.overlay'), { hidden: true });
  await new Promise((r) => setTimeout(r, 2000));
  await page.screenshot({ path: `${shots}/7-canvas.png` });

  // ---- Import: dentro il gruppo creato, bozza nuova e "Importa dal canvas"
  const groupId = procs.groupId;
  page.on('dialog', (d) => d.accept());
  await page.goto(`${origin}/nifi/?processGroupId=${groupId}`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('g.processor', { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 1500));
  await page.screenshot({ path: `${shots}/8-inside-group.png` });
  await page.waitForSelector('.stranifi-btn', { timeout: 30000 });
  await page.click('.stranifi-btn[data-stranifi="x"]');
  await page.waitForSelector($('.footer'));
  await clickText('.footer .btn', 'Nuova bozza');
  await clickText('.footer .btn', 'Importa dal canvas');
  await page.waitForSelector($('.box.linked'), { timeout: 30000 });
  const imported = await page.$$eval($('.card .name'), (n) => n.map((x) => x.textContent?.trim()));
  console.log('importati:', imported);
  for (const n of ['GenerateFlowFile', 'InvokeHTTP', 'RouteOnAttribute', 'UpdateAttribute']) assert.ok(imported.includes(n), `importato ${n}`);
  await page.screenshot({ path: `${shots}/9-imported.png` });
  // Regola aperta: chi la segue; poi il pannello di un processor con le uscite in più
  await page.click($('.rule .link-btn'));
  await page.waitForSelector($('.rule-users li'));
  await page.screenshot({ path: `${shots}/9b-rule-users.png` });
  await clickCard('InvokeHTTP');
  await page.waitForSelector($('.side .rels'));
  await page.screenshot({ path: `${shots}/9c-processor.png` });
  await page.click($('.canvas'), { offset: { x: 5, y: 5 } });
  await page.click($('.footer .btn.primary'));
  await page.waitForSelector($('.picker.preview'), { timeout: 60000 });
  const head = await page.$eval($('.picker.preview header'), (e) => e.textContent);
  assert.match(head ?? '', /già allineato/, 'la bozza importata non deve cambiare niente');
  await clickText('.picker.preview footer .btn', 'Annulla');

  // Gestore a tappe (senza applicare): a "Errori" aggiungo una seconda tappa PutFile, divisa a gruppi
  await page.click($('.canvas'), { offset: { x: 5, y: 5 } });
  await page.click($('.sink-row'));
  await page.waitForSelector($('.sink-editor'));
  await clickText('.sink-editor .btn', '+ Tappa dopo');
  await (await page.waitForSelector($('.picker input')))!.click();
  await page.keyboard.type('PutFile');
  await new Promise((r) => setTimeout(r, 150));
  await page.keyboard.press('Enter');
  await page.waitForSelector($('.picker'), { hidden: true });
  const stages = await page.$$($('.stage'));
  assert.equal(stages.length, 2, 'due tappe');
  assert.match(await stages[1].$eval('.stage-head b', (e) => e.textContent ?? ''), /PutFile/);
  for (const b of await stages[1].$$('.seg button')) if ((await b.evaluate((e) => e.textContent)) === 'a gruppi') await b.click();
  await page.waitForSelector($('.group-users li'));
  const groupSelects = await page.$$($('.group-users select'));
  if (groupSelects.length > 1) {
    const optB = await groupSelects.at(-1)!.$$eval('option', (o) => o.map((x) => (x as HTMLOptionElement).value));
    await groupSelects.at(-1)!.select(optB[1]);
  }
  await page.waitForSelector($('.handler-map'));
  const mapBoxes = await page.$$eval($('.handler-map rect.hm-box'), (r) => r.length);
  console.log('schema del gestore: componenti', mapBoxes);
  await page.$eval($('.sink-editor'), (e) => e.scrollIntoView());
  await page.screenshot({ path: `${shots}/9d-handler.png` });
  // Zoom del canvas di Structure
  await page.click($('.zoom-ctl button[title="Adatta alla finestra"]'));
  await new Promise((r) => setTimeout(r, 300));
  const pct = await page.$eval($('.zoom-ctl .pct'), (e) => e.textContent);
  console.log('zoom adattato:', pct);
  await page.screenshot({ path: `${shots}/9e-zoom.png` });
  await page.click($('.zoom-ctl .pct'));

  // ---- Editor dedicati di Life (senza creare niente su NiFi)
  await clickText('.footer .btn', 'Nuova bozza');
  await page.waitForSelector($('.plus'));
  await addAtEnd('EvaluateJsonPath');
  await addAtEnd('ExtractText');
  await addAtEnd('JoltTransformJSON');
  await clickText('.footer .btn', 'Life');
  await page.waitForSelector($('.life-head'));

  await clickText('.proc-list li', 'EvaluateJsonPath');
  const sampleBox = await page.waitForSelector($('.life-content textarea'));
  await sampleBox!.click();
  await page.keyboard.type('{"ordine": {"id": 42, "righe": [{"sku": "A1"}]}}');
  await page.waitForSelector($('.tree .leaf'));
  await clickText('.tree .leaf', '$.ordine.id');
  await page.waitForSelector($('.preview-val'));
  const jp = await page.$eval($('.preview-val'), (e) => e.textContent);
  assert.equal(jp, '42', 'anteprima JsonPath');
  await page.screenshot({ path: `${shots}/10-life-jsonpath.png` });

  await clickText('.proc-list li', 'ExtractText');
  const regexSample = await page.waitForSelector($('.life-content textarea'));
  await regexSample!.click();
  await page.keyboard.type('Ordine n. 1234 del 2026-12-05');
  const newRule = await page.waitForSelector($('.dyn input[placeholder="attributo"]'));
  await newRule!.click();
  await page.keyboard.type('ordine');
  await page.keyboard.press('Enter');
  const regexInput = await page.waitForSelector($('.dyn-row input.mono'));
  await regexInput!.click();
  await page.keyboard.type('n\\. (\\d+)');
  const rx = await page.$eval($('.preview-val'), (e) => e.textContent);
  assert.match(rx ?? '', /ordine = 1234/, 'anteprima regex');
  await page.screenshot({ path: `${shots}/11-life-regex.png` });

  await clickText('.proc-list li', 'JoltTransformJSON');
  const spec = await page.waitForSelector($('.life-content textarea'));
  await spec!.click();
  await page.keyboard.type('[{"operation":"shift","spec":{"a":"b"}}]');
  const href = await page.$eval($('.life-content a.btn'), (a) => (a as HTMLAnchorElement).href);
  assert.match(href, /playground\.html#s=/, 'link al playground');
  await page.screenshot({ path: `${shots}/12-life-jolt.png` });

  // ---- Boring stuff sulla stessa bozza (non ancora creata): ConvertRecord + servizi, Avro, parametri, code
  await clickText('.step', 'Structure');
  await page.waitForSelector($('.plus'));
  await addAtEnd('ConvertRecord');
  await page.click($('.canvas'), { offset: { x: 5, y: 5 } });
  const flowName = await page.waitForSelector($('.side input[type=text]'));
  await flowName!.click();
  await selectAllAndType('Flusso e2e boring');
  await clickText('.step', 'Boring stuff');
  await page.waitForSelector($('.boring'));
  await clickText('.boring .btn', 'Collega in automatico');
  await page.waitForSelector($('.chip'));
  const chips = await page.$$eval($('.chip'), (c) => c.map((x) => x.textContent?.trim()));
  console.log('servizi della bozza:', chips);
  assert.equal(chips.length, 2, 'reader e writer creati');
  await clickText('.chip', 'JsonTreeReader');
  await page.waitForSelector($('.svc-editor'));
  await page.screenshot({ path: `${shots}/13-boring-services.png` });

  await clickText('.boring .tabs button', 'Schema Avro');
  const avroSample = await page.waitForSelector($('.boring-content textarea'));
  await avroSample!.click();
  await page.keyboard.type('[{"id": 1, "cliente": {"nome": "Ada"}, "importo": 10.5}]');
  await page.waitForFunction(
    () => {
      const root = document.querySelector('#stranifi-root')?.shadowRoot;
      const t = root?.querySelectorAll('.boring-content textarea')[1] as HTMLTextAreaElement | undefined;
      return !!t && t.value.includes('"record"');
    },
    { timeout: 5000 },
  );
  for (const row of await page.$$($('.boring-content .cand'))) {
    const t = await row.evaluate((e) => e.textContent ?? '');
    if (t.includes('JsonTreeReader')) {
      const btns = await row.$$('button');
      await btns[0].click();
    }
  }
  await page.screenshot({ path: `${shots}/14-boring-avro.png` });

  await clickText('.boring .tabs button', 'Parametri');
  await clickText('.boring-content .cand button', 'parametro');
  await page.waitForSelector($('.param'));
  await page.screenshot({ path: `${shots}/15-boring-params.png` });

  await clickText('.boring .tabs button', 'Code');
  const bp = await page.waitForSelector($('.boring-content input[type=number]'));
  await bp!.click();
  await page.keyboard.type('5000');
  await page.screenshot({ path: `${shots}/16-boring-queues.png` });

  const boringOps = await confirmSync('17-preview-boring.png');
  console.log('operazioni boring:', boringOps.filter((o) => /Servizio|Parameter/.test(o ?? '')));

  const check = await page.evaluate(async (parent: string) => {
    const root = await fetch(`/nifi-api/flow/process-groups/${parent}`).then((x) => x.json());
    const g = root.processGroupFlow.flow.processGroups.filter((x: any) => x.component.name === 'Flusso e2e boring').at(-1);
    const svcs = await fetch(`/nifi-api/flow/process-groups/${g.id}/controller-services?includeAncestorGroups=false`).then((x) => x.json());
    const flow = await fetch(`/nifi-api/flow/process-groups/${g.id}`).then((x) => x.json());
    const group = await fetch(`/nifi-api/process-groups/${g.id}`).then((x) => x.json());
    return {
      services: svcs.controllerServices.map((s: any) => [s.component.name, s.component.state, s.component.properties]),
      thresholds: flow.processGroupFlow.flow.connections.map((c: any) => c.component.backPressureObjectThreshold),
      context: group.component.parameterContext?.component?.name,
    };
  }, groupId);
  console.log('su NiFi:', check.services.map((s: any) => `${s[0]} ${s[1]}`), 'contesto:', check.context);
  assert.equal(check.services.length, 2);
  assert.ok(check.services.every((s: any) => ['ENABLED', 'ENABLING'].includes(s[1])), 'servizi attivi');
  const reader = check.services.find((s: any) => s[0] === 'JsonTreeReader');
  assert.ok(Object.values(reader[2]).some((v) => typeof v === 'string' && v.includes('"record"')), 'schema Avro nel reader');
  assert.ok(check.thresholds.every((t: number) => t === 5000), 'back pressure su tutte le code');
  assert.equal(check.context, 'Flusso e2e boring parametri');

  // ---- Highway: SINGLE su RouteOnAttribute, poi FLOW da RouteOnAttribute in giù
  await page.keyboard.press('Escape');
  await page.waitForSelector($('.overlay'), { hidden: true });
  await page.goto(`${origin}/nifi/?processGroupId=${groupId}`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.stranifi-btn', { timeout: 30000 });
  await page.click('.stranifi-btn[data-stranifi="highway"]');
  await page.waitForSelector($('.hw-list li'), { timeout: 30000 });
  await clickText('.hw-list li', 'RouteOnAttribute');
  const typeIn = async (el: any, text: string) => {
    await el.click();
    await page.keyboard.type(text);
  };
  await typeIn(await page.waitForSelector($('.sample textarea')), '{"ordine": 1}');
  const addAttr = async (sampleIndex: number, name: string, value: string) => {
    const s = (await page.$$($('.sample')))[sampleIndex];
    await typeIn(await s.$('input[placeholder^="nuovo attributo"]'), name);
    await page.keyboard.press('Enter');
    const vals = await s.$$('input[placeholder^="valore"]');
    await typeIn(vals.at(-1), value);
  };
  await addAttr(0, 'mime.type', 'application/json');
  await clickText('.hw-input .btn', '+ Esempio');
  await typeIn((await page.$$($('.sample textarea')))[1], 'solo testo');
  await page.screenshot({ path: `${shots}/18-highway-input.png` });

  await clickText('.hw-main .tabs button', 'Output atteso');
  await page.waitForSelector($('.exp-exit'));
  for (const row of await page.$$($('.exp-exit'))) {
    const t = await row.evaluate((e) => e.textContent ?? '');
    const [min, max] = await row.$$('input[type=number]');
    if (t.includes('· json')) {
      await typeIn(min, '1');
      await typeIn(max, '1');
    } else if (t.includes('· unmatched')) await typeIn(min, '1');
  }
  await typeIn(await page.$($('.hw-expect input[placeholder="nome attributo"]')), 'mime.type');
  await page.keyboard.press('Enter');
  await page.waitForSelector($('.exp-attr'));
  await page.screenshot({ path: `${shots}/19-highway-expect.png` });

  const runTest = async (shot: string) => {
    await clickText('.footer .btn', 'Esegui test');
    await page.waitForSelector($('.verdict'), { timeout: 120000 });
    await page.waitForFunction(() => !document.querySelector('#stranifi-root')?.shadowRoot?.querySelector('.hw-progress'), { timeout: 60000 });
    await page.screenshot({ path: `${shots}/${shot}` });
    const verdict = await page.$eval($('.verdict'), (e) => e.textContent ?? '');
    const exits = await page.$$eval($('.exit-head'), (h) => h.map((x) => x.textContent?.replace(/\s+/g, ' ').trim()));
    const error = await page.$eval($('.hw-results'), (e) => e.querySelector('.error')?.textContent ?? '');
    console.log('verdetto:', verdict, '\n  uscite:', exits, error ? `\n  errore: ${error}` : '');
    assert.equal(error, '', 'il test non deve fallire');
    return { verdict, exits };
  };
  const single = await runTest('20-highway-single.png');
  assert.match(single.verdict, /Tutti i controlli rispettati/);
  assert.match(single.verdict, /2 flowfile in uscita/);

  await clickText('.step', 'FLOW');
  await page.waitForSelector($('.node-list li'));
  for (const li of await page.$$($('.node-list li'))) {
    const t = await li.evaluate((e) => e.textContent ?? '');
    if (t.includes('RouteOnAttribute')) await (await li.$('button.role-btn'))!.click();
  }
  // i sottogruppi (LogAttribute + PutFile, "Flusso e2e boring") restano fuori
  for (const li of await page.$$($('.node-list li'))) {
    const t = await li.evaluate((e) => e.textContent ?? '');
    if (t.includes('(gruppo)')) await (await li.$('input[type=checkbox]'))!.click();
  }
  await clickText('.hw-main .tabs button', 'Percorso');
  await page.waitForSelector($('svg.graph'));
  await page.screenshot({ path: `${shots}/21-highway-path.png` });
  await clickText('.hw-main .tabs button', 'Ingresso');
  await typeIn(await page.waitForSelector($('.sample textarea')), '{"ordine": 2}');
  await addAttr(0, 'mime.type', 'application/json');
  const copies = await page.$($('.sample input[type=number]'));
  await copies!.click();
  await selectAllAndType('3');
  const flow = await runTest('22-highway-flow.png');
  assert.match(flow.verdict, /3 flowfile in uscita/);
  const left = await page.evaluate(async (gid: string) => {
    const f = await fetch(`/nifi-api/flow/process-groups/${gid}`).then((x) => x.json());
    return f.processGroupFlow.flow.processGroups.filter((g: any) => g.component.name.startsWith('StraNiFi Highway')).length;
  }, groupId);
  assert.equal(left, 0, 'gruppi di test rimossi');
  // Esc con il focus sulla pagina di NiFi: chiude Highway e basta, senza uscire dal process group
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await page.waitForSelector($('.overlay'), { hidden: true });
  await new Promise((r) => setTimeout(r, 800));
  const stillIn = await page.evaluate(() => (window as any).nf?.CanvasUtils?.getGroupId?.() ?? new URLSearchParams(location.search).get('processGroupId'));
  assert.equal(stillIn, groupId, 'Esc non deve far uscire dal process group');
  assert.deepEqual(errors, [], 'nessun errore in pagina');
  console.log('E2E OK, screenshot in', shots);
} finally {
  await browser.close();
}
