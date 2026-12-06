// Prova end-to-end della lingua inglese: passa a English dalle impostazioni, apre le schermate principali di
// Processor X e Highway, fa uno screenshot e segnala i testi visibili che sembrano ancora italiani.
// Uso: npm run build && node test/e2e/i18n.e2e.ts [porta] [cartella-screenshot]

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
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const origin = `https://localhost:${port}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Parole che in un testo inglese non dovrebbero comparire.
const ITALIAN = /\b(il|se|esiste|attributo|valore|testo|espressione|ramo|regola|strada|condizione|della|delle|dello|nella|nel|sono|non|una|questo|questa|bozza|gruppo|nessun[oa]?|anche|oppure|dopo|prima|ogni|tutti|crea|apri|scegli|aggiungi|elimina|modifica|chiudi|annulla|prova|uscita|ingresso|flusso)\b/i;

async function italianLeft(page: Page): Promise<string[]> {
  const texts: string[] = await page.evaluate(() => {
    const root = document.getElementById('stranifi-root')!.shadowRoot!;
    const out: string[] = [];
    const walk = (n: Node) => {
      if (n.nodeType === Node.TEXT_NODE) {
        const el = n.parentElement;
        if (el && !el.closest('textarea, code, pre, .mono, [data-no-tr], style')) {
          const t = (n as Text).data.replace(/\s+/g, ' ').trim();
          if (t) out.push(t);
        }
        return;
      }
      if (n.nodeType === Node.ELEMENT_NODE) {
        const el = n as Element;
        for (const a of ['title', 'placeholder']) {
          const v = el.getAttribute(a);
          if (v && !el.closest('[data-no-tr]')) out.push(v);
        }
      }
      for (const c of Array.from(n.childNodes)) walk(c);
    };
    walk(root);
    return out;
  });
  return [...new Set(texts.filter((t) => ITALIAN.test(t)))];
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  acceptInsecureCerts: true,
  enableExtensions: [resolve('dist')],
  defaultViewport: { width: 1600, height: 1000 },
  args: ['--ignore-certificate-errors'],
});
const errors: string[] = [];
const leftovers = new Map<string, string[]>();
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().includes('StraNiFi')) errors.push(m.text());
  });
  page.on('dialog', (d) => d.dismiss());

  await page.goto(`${origin}/nifi-api/access/config`);
  const status = await page.evaluate(
    async (u, p) => (await fetch('/nifi-api/access/token', { method: 'POST', body: new URLSearchParams({ username: u, password: p }) })).status,
    env.NIFI_USERNAME,
    env.NIFI_PASSWORD,
  );
  assert.equal(status, 201, 'login');
  await page.goto(`${origin}/nifi/`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.stranifi-btn', { timeout: 60000 });

  const $ = (sel: string) => `#stranifi-root >>> ${sel}`;
  const clickText = async (sel: string, text: string) => {
    for (const el of await page.$$($(sel))) if ((await el.evaluate((e) => e.textContent ?? '')).includes(text)) return el.click();
    throw new Error(`non trovato: ${sel} "${text}"`);
  };

  // Tooltip dei pulsanti nella barra, come quelli di NiFi: solo il nome.
  const tooltip = async (id: string) => {
    const b = (await page.$(`.stranifi-btn[data-stranifi="${id}"]`))!;
    const box = (await b.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(200);
    const t = await page.$eval('.stranifi-tip', (e) => e.textContent).catch(() => null);
    await page.mouse.move(5, 500);
    return t;
  };
  assert.equal(await tooltip('x'), 'Processor X');
  assert.equal(await tooltip('highway'), 'Autostrade');
  assert.equal(await page.$('.stranifi-btn[title]'), null, 'nessun title del browser sui pulsanti');

  // Processor X → impostazioni → English.
  await page.click('.stranifi-btn[data-stranifi="x"]');
  await page.waitForSelector($('.gear'));
  await page.click($('.gear'));
  await page.waitForSelector($('.picker.settings select'));
  await page.select($('.picker.settings select'), 'en');
  await sleep(300);
  await page.screenshot({ path: `${shots}/en-0-settings.png` });
  if (process.env.DEBUG_E2E) {
    await sleep(1500);
    await page.screenshot({ path: `${shots}/en-0b-settings.png` });
    console.log(await page.$eval($('.picker.settings header b'), (e) => JSON.stringify(getComputedStyle(e).color) + ' ' + JSON.stringify(e.getBoundingClientRect()) + ' ' + e.childNodes.length + ' ' + (e.firstChild as Text).length));
  }
  leftovers.set('settings', await italianLeft(page));
  await page.click($('.picker.settings footer .btn.primary'));
  await page.waitForSelector($('.picker.settings'), { hidden: true, timeout: 5000 });


  await page.waitForSelector($('.step'), { timeout: 60000 });
  await sleep(1500);
  // Bozza con due processor, per avere qualcosa da mostrare in Life e Boring stuff.
  await clickText('.footer .btn', 'New draft').catch(() => undefined);
  for (const type of ['GenerateFlowFile', 'EvaluateJsonPath', 'RouteOnAttribute', 'UpdateAttribute']) {
    await page.waitForSelector($('.plus'));
    await (await page.$$($('.plus'))).at(-1)!.click();
    await page.waitForSelector($('.picker input'));
    await page.keyboard.type(type);
    await sleep(200);
    await page.keyboard.press('Enter');
    await page.waitForSelector($('.picker'), { hidden: true });
  }
  // Apre il primo processor della catena, per i pannelli di dettaglio.
  await page.click($('.card .name')).catch(() => undefined);
  await sleep(500);
  for (const [i, step] of ['Structure', 'Life', 'Boring stuff'].entries()) {
    await clickText('.step', step);
    await sleep(800);
    await page.screenshot({ path: `${shots}/en-${i + 1}-${step.split(' ')[0].toLowerCase()}.png` });
    leftovers.set(step, await italianLeft(page));
  }

  // nifAI: documento aperto, "Only some processors", e una risposta con un errore (messaggi in inglese).
  await clickText('.step', 'nifAI');
  await page.waitForSelector($('.nifai'));
  await clickText('h3.toggle', 'Document');
  await page.select($('.nifai select'), 'processors');
  await sleep(300);
  const answer = await page.$($('.nifai-answer'));
  await answer!.evaluate((t) => {
    (t as HTMLTextAreaElement).value = '{"format": "stranifi-ai/1", "flow": {"chain": [{"type": "LogAtribute"}]}}';
    t.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await clickText('.nifai .btn', 'Check');
  await page.waitForSelector($('.nifai-check'));
  assert.match(await page.$eval($('.nifai-check'), (e) => e.textContent ?? ''), /Did you mean "LogAttribute"\?/);
  await page.screenshot({ path: `${shots}/en-5-nifai.png` });
  leftovers.set('nifAI', await italianLeft(page));

  // Life, un processor alla volta: editor dedicati (tendine comprese) e funzioni dell'Expression Language.
  await clickText('.step', 'Life');
  await sleep(800);
  for (let i = 0; i < 4; i++) {
    const kind = await page.$eval($('.life-head .muted'), (e) => e.textContent ?? '').catch(() => '');
    const road = await page.$($('input[placeholder*="new road"]'));
    if (road && !(await page.$($('.box.route')))) {
      await road.type('json');
      await page.keyboard.press('Enter');
      await sleep(300);
    }
    await clickText('h3.toggle', 'Expression Language').catch(() => undefined);
    await clickText('h3.toggle', 'Get help from the AI').catch(() => undefined);
    await sleep(300);
    await page.screenshot({ path: `${shots}/en-life-${i + 1}.png` });
    leftovers.set(`Life ${i + 1} (${kind})`, await italianLeft(page));
    await clickText('.life-head .btn', 'NEXT').catch(() => undefined);
    await sleep(600);
  }

  // Ritorno all'italiano: i testi tornano com'erano.
  await page.click($('.gear'));
  await page.waitForSelector($('.picker.settings select'));
  await page.select($('.picker.settings select'), 'it');
  await sleep(300);
  const back = await page.$eval($('.picker.settings header b'), (e) => e.textContent);
  assert.equal(back, 'Impostazioni di StraNiFi', 'torna in italiano');
  await page.select($('.picker.settings select'), 'en');
  await sleep(300);
  const again = await page.$eval($('.picker.settings header b'), (e) => e.textContent);
  assert.notEqual(again, 'Impostazioni di StraNiFi', 'di nuovo in inglese');
  await page.click($('.picker.settings footer .btn.primary'));
  await sleep(500);

  // Highway.
  await page.evaluate(() => document.getElementById('stranifi-root')!.shadowRoot!.querySelector<HTMLButtonElement>('.dlg-head .close:not(.gear)')?.click());
  await sleep(500);
  assert.equal(await tooltip('highway'), 'Highway', 'nome del pulsante tradotto');
  assert.equal(await page.$eval('.stranifi-btn[data-stranifi="highway"]', (b) => b.getAttribute('aria-label')), 'Highway');
  await page.click('.stranifi-btn[data-stranifi="highway"]');
  await sleep(2500);
  await page.screenshot({ path: `${shots}/en-4-highway.png` });
  leftovers.set('Highway', await italianLeft(page));

  for (const [where, list] of leftovers) if (list.length) console.log(`\n[${where}] testi forse ancora in italiano:\n  ` + list.join('\n  '));
  assert.deepEqual(errors, []);
  console.log('\ni18n e2e: OK');
} finally {
  await browser.close();
}
