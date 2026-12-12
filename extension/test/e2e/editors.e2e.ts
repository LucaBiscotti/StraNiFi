// Prova degli editor di Life e dei rami di Structure, solo sulla bozza (niente viene creato su NiFi):
// - RouteOnAttribute: cambiare operatore (con e senza valore) e aggiungere condizioni dopo una regola completa;
// - UpdateAttribute: passare a "espressione" da qualsiasi modalità;
// - funzioni dell'Expression Language: ricerca e inserimento nel campo;
// - regola tolta e rimessa: torna nel suo ramo; relationship scelte dall'etichetta del ramo.
// Uso: npm run build && node test/e2e/editors.e2e.ts [porta] [cartella-screenshot]

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().includes('StraNiFi')) errors.push(m.text());
  });
  page.on('dialog', (d) => d.accept());

  await page.goto(`${origin}/nifi-api/access/config`);
  const status = await page.evaluate(
    async (u, p) => (await fetch('/nifi-api/access/token', { method: 'POST', body: new URLSearchParams({ username: u, password: p }) })).status,
    env.NIFI_USERNAME,
    env.NIFI_PASSWORD,
  );
  assert.equal(status, 201, 'login');
  await page.goto(`${origin}/nifi/`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.stranifi-btn', { timeout: 60000 });
  await page.waitForFunction(() => {
    const s = document.getElementById('splash');
    return !s || getComputedStyle(s).display === 'none' || s.offsetParent === null;
  }, { timeout: 60000 });

  const $ = (sel: string) => `#stranifi-root >>> ${sel}`;
  const clickText = async (sel: string, text: string) => {
    for (const el of await page.$$($(sel))) if ((await el.evaluate((e) => e.textContent ?? '')).includes(text)) return el.click();
    throw new Error(`non trovato: ${sel} "${text}"`);
  };
  const text = (sel: string) => page.$eval($(sel), (e) => (e.textContent ?? '').trim());
  const addAt = async (type: string, plusIndex = -1) => {
    await (await page.$$($('.plus'))).at(plusIndex)!.click();
    await page.waitForSelector($('.picker input'));
    await page.keyboard.type(type);
    await sleep(200);
    await page.keyboard.press('Enter');
    await page.waitForSelector($('.picker'), { hidden: true });
  };

  await page.click('.stranifi-btn[data-stranifi="x"]');
  await page.waitForSelector($('.plus'), { timeout: 30000 });
  await addAt('GenerateFlowFile');
  await addAt('RouteOnAttribute');
  // RouteOnAttribute selezionato: relationship "json" → nuovo ramo, con un processor dentro.
  const rel = await page.waitForSelector($('.side input[placeholder="Name from Dynamic Property"]'));
  await rel!.type('json');
  await page.keyboard.press('Enter');
  await page.waitForSelector($('.branch'));
  await addAt('UpdateAttribute', 0);

  // ------------------------------------------------ RouteOnAttribute: operatori e condizioni
  await clickText('.step', 'Life');
  await clickText('.proc-list li', 'RouteOnAttribute');
  await page.waitForSelector($('.box.route'));
  const opSel = $('.box.route .cond select:not(.join)');
  await page.type($('.box.route .cond input[list="sn-attrs"]'), 'invokehttp.status.code');
  await page.select(opSel, 'exists');
  await sleep(200);
  assert.match(await text('.box.route .muted code'), /isNull\(\):not\(\)/, 'regola completa senza valore');
  // Da un operatore senza valore a uno con valore: la tendina non deve tornare indietro.
  await page.select(opSel, 'equals');
  await sleep(200);
  assert.equal(await page.$eval(opSel, (e) => (e as HTMLSelectElement).value), 'equals', 'operatore con valore scelto');
  await page.type($('.box.route .cond input[placeholder="valore"]'), '200');
  await sleep(200);
  assert.match(await text('.box.route .muted code'), /equals\('200'\)/);
  // Di nuovo senza valore, poi una seconda condizione.
  await page.select(opSel, 'notEmpty');
  await sleep(200);
  await clickText('.box.route .btn', '+ condizione');
  await sleep(200);
  assert.equal((await page.$$($('.box.route .cond'))).length, 2, 'seconda condizione aggiunta');
  const ops = await page.$$eval($('.box.route .cond select:not(.join)'), (s) => s.map((x) => (x as HTMLSelectElement).value));
  assert.deepEqual(ops, ['notEmpty', 'equals']);
  await page.screenshot({ path: `${shots}/ed-1-route.png` });

  // ------------------------------------------------ UpdateAttribute: "espressione" da ogni modalità
  await clickText('.proc-list li', 'UpdateAttribute');
  const key = await page.waitForSelector($('.dyn input[placeholder="attributo"]'));
  await key!.type('test');
  await page.keyboard.press('Enter');
  const modeSel = $('.dyn-row select');
  await page.waitForSelector(modeSel);
  for (const from of ['now', 'copy', 'uuid', 'text']) {
    await page.select(modeSel, from);
    await sleep(150);
    await page.select(modeSel, 'expr');
    await sleep(150);
    assert.equal(await page.$eval(modeSel, (e) => (e as HTMLSelectElement).value), 'expr', `da "${from}" a espressione`);
  }

  // ------------------------------------------------ funzioni EL: ricerca e inserimento
  const exprInput = $('.dyn-row input.mono');
  await page.click(exprInput);
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.type('${filename}');
  await clickText('h3.toggle', 'Expression Language: prova e funzioni');
  await page.waitForSelector($('.el-help input'));
  // Cursore dentro l'espressione, prima della graffa finale.
  await page.click(exprInput);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.type($('.el-help input'), 'maiuscol');
  await sleep(200);
  const found = await page.$$eval($('.el-fn code:first-child'), (c) => c.map((x) => x.textContent));
  assert.ok(found.includes('toUpper'), 'ricerca in italiano');
  for (const fn of await page.$$($('.el-fn'))) {
    if ((await fn.$eval('code', (c) => c.textContent)) !== 'toUpper') continue;
    await (await fn.$$('.btn'))[0].click();
  }
  await sleep(200);
  assert.equal(await page.$eval(exprInput, (e) => (e as HTMLInputElement).value), '${filename:toUpper()}', 'funzione inserita al cursore');
  await page.screenshot({ path: `${shots}/ed-2-update-el.png` });

  // ------------------------------------------------ rami: regola tolta e rimessa, scelta dall'etichetta
  await clickText('.proc-list li', 'RouteOnAttribute');
  await page.waitForSelector($('.box.route'));
  await page.click($('.box.route .btn.danger'));
  await sleep(300);
  await clickText('.step', 'Structure');
  await page.waitForSelector($('.branch-head'));
  assert.match(await text('.branch-head'), /nessuna relationship/);
  await page.screenshot({ path: `${shots}/ed-3-orfano.png` });
  // Rimessa in Life: torna nel ramo che aveva perso la relationship.
  await clickText('.step', 'Life');
  await clickText('.proc-list li', 'RouteOnAttribute');
  await page.type($('input[placeholder^="nome della nuova strada"]'), 'json');
  await page.keyboard.press('Enter');
  await sleep(300);
  await clickText('.step', 'Structure');
  await page.waitForSelector($('.branch-head'));
  assert.deepEqual(await page.$$eval($('.branch-head'), (h) => h.map((x) => x.textContent?.trim())), ['↳ json']);
  // Dall'etichetta: anche unmatched va nel ramo, poi torna indietro.
  await page.click($('.branch-head'));
  await page.waitForSelector($('.rel-menu'));
  await page.screenshot({ path: `${shots}/ed-4-menu.png` });
  await clickText('.rel-menu label', 'unmatched');
  await sleep(300);
  assert.equal(await text('.branch-head'), '↳ json, unmatched');
  await clickText('.rel-menu label', 'unmatched');
  await sleep(300);
  assert.equal(await text('.branch-head'), '↳ json');
  await page.mouse.click(5, 990);
  await sleep(200);
  assert.equal(await page.$($('.rel-menu')), null, 'il menu si chiude cliccando fuori');

  assert.deepEqual(errors, []);
  console.log(`EDITORS OK (${port})`);
} finally {
  await browser.close();
}
