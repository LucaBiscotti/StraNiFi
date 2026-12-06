// Prova di nifAI nel browser, solo sulla bozza (niente viene creato su NiFi):
// - scheda nifAI: documento compatto, copia negli appunti, risposta incollata (con testo intorno), controllo,
//   elenco delle modifiche, caricamento nella bozza; un errore di battitura nel tipo con il suggerimento;
// - Life: "Fatti aiutare dall'AI" su JoltTransformJSON, risposta applicata e provata subito dall'editor Jolt.
// Uso: npm run build && node test/e2e/nifai.e2e.ts [porta] [cartella-screenshot]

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
  await browser.defaultBrowserContext().overridePermissions(origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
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
  const texts = (sel: string) => page.$$eval($(sel), (els) => els.map((e) => (e.textContent ?? '').trim()));
  const addAt = async (type: string) => {
    await (await page.$$($('.plus'))).at(-1)!.click();
    await page.waitForSelector($('.picker input'));
    await page.keyboard.type(type);
    await sleep(200);
    await page.keyboard.press('Enter');
    await page.waitForSelector($('.picker'), { hidden: true });
  };
  /** Mette un testo lungo in un campo come se fosse stato incollato (scriverlo a mano sarebbe lento). */
  const paste = async (sel: string, value: string, index = 0) => {
    const el = (await page.$$($(sel)))[index];
    await el.evaluate((t, v) => {
      (t as HTMLTextAreaElement).value = v;
      t.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await sleep(150);
  };
  // Su Windows gli appunti restituiscono gli a capo come CR LF.
  const clipboard = async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');

  // ------------------------------------------------ bozza nuova: Generate → Jolt → UpdateAttribute
  await page.click('.stranifi-btn[data-stranifi="x"]');
  await page.waitForSelector($('.plus'), { timeout: 30000 });
  await addAt('GenerateFlowFile');
  await addAt('JoltTransformJSON');
  await addAt('UpdateAttribute');

  // ------------------------------------------------ nifAI: documento e copia
  await clickText('.step', 'nifAI');
  await page.waitForSelector($('.nifai'));
  await clickText('h3.toggle', 'Documento');
  const docText = await page.$eval($('.nifai-doc'), (e) => e.textContent ?? '');
  const doc = JSON.parse(docText);
  assert.equal(doc.format, 'stranifi-ai/1');
  assert.deepEqual(
    doc.flow.chain.map((n: any) => [n.id, n.type]),
    [
      ['p1', 'GenerateFlowFile'],
      ['p2', 'JoltTransformJSON'],
      ['p3', 'UpdateAttribute'],
    ],
  );
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(docText), 'niente UUID');
  await page.type($('.nifai-request'), 'segna l\'origine e aggiungi un log alla fine');
  await clickText('.nifai .btn', 'Copia richiesta e flusso');
  await sleep(300);
  const copied = await clipboard();
  assert.match(copied, /segna l'origine e aggiungi un log alla fine/);
  assert.ok(copied.includes('```json\n{') && copied.includes('"format": "stranifi-ai/1"'), 'richiesta con il documento in un blocco json');
  await page.screenshot({ path: `${shots}/ai-1-copia.png` });

  // ------------------------------------------------ risposta: controllo, modifiche, caricamento
  doc.flow.chain[2].name = 'Segna origine';
  doc.flow.chain[2].properties = { origine: 'ai' };
  doc.flow.chain.push({ type: 'LogAttribute', name: 'Log AI', properties: { 'Log Level': 'warn' } });
  await paste('.nifai-answer', `Ecco il flusso aggiornato:\n\n\`\`\`json\n${JSON.stringify(doc, null, 2)}\n\`\`\`\n\nHo aggiunto un LogAttribute.`);
  await clickText('.nifai .btn', 'Controlla');
  await page.waitForSelector($('.nifai-changes li'));
  const changes = await texts('.nifai-changes li');
  assert.ok(changes.includes('Nuovo: Log AI (LogAttribute)'), changes.join(' | '));
  assert.ok(changes.some((c) => c.startsWith('Modificato: Segna origine (UpdateAttribute)') && c.includes('origine')), changes.join(' | '));
  await page.screenshot({ path: `${shots}/ai-2-controllo.png` });
  await clickText('.nifai .btn', 'Carica nella bozza');
  await page.waitForSelector($('.nifai-loaded'));
  await clickText('.nifai-loaded .btn', 'Vai a Structure');
  await page.waitForSelector($('.card'));
  const cards = (await texts('.card')).join(' | ');
  assert.ok(cards.includes('Log AI') && cards.includes('Segna origine'), cards);

  // ------------------------------------------------ errore di battitura: suggerimento, bozza invariata
  await clickText('.step', 'nifAI');
  await page.waitForSelector($('.nifai-answer'));
  await clickText('h3.toggle', 'Documento');
  const doc2 = JSON.parse(await page.$eval($('.nifai-doc'), (e) => e.textContent ?? ''));
  assert.equal(doc2.flow.chain[3].id, 'p4', 'il processor caricato ha ora un id');
  doc2.flow.chain[3].type = 'LogAtribute';
  await paste('.nifai-answer', JSON.stringify(doc2));
  await clickText('.nifai .btn', 'Controlla');
  await page.waitForSelector($('.nifai-check .box.error'));
  const err = (await texts('.nifai-check .box.error li')).join(' | ');
  assert.match(err, /LogAtribute.*Intendevi "LogAttribute"\?/);
  assert.equal(await page.$($('.nifai-check .btn.primary')), null);
  await page.screenshot({ path: `${shots}/ai-3-errore.png` });

  // ------------------------------------------------ Life: aiuto dell'AI su Jolt
  await clickText('.step', 'Life');
  await clickText('.proc-list li', 'JoltTransformJSON');
  // Life ridisegna il processor scelto (e legge lo stato da NiFi): si clicca quando ha finito.
  await page.waitForSelector($('.ai-assist h3'));
  await sleep(800);
  await clickText('h3.toggle', "Fatti aiutare dall'AI");
  await page.waitForSelector($('.ai-assist textarea'));
  await page.type($('.ai-assist textarea'), 'rinomina il campo a in b');
  await paste('.ai-assist textarea', '{"a": 1, "c": "x"}', 1);
  await paste('.ai-assist textarea', '{"b": 1}', 2);
  await clickText('.ai-assist .btn', 'Copia richiesta');
  await sleep(300);
  const ask = await clipboard();
  assert.match(ask, /JoltTransformJSON/);
  assert.match(ask, /rinomina il campo a in b/);
  assert.ok(ask.includes('"c": "x"'), 'esempio nella richiesta');
  await paste(
    '.ai-assist textarea',
    'Usa uno shift:\n```json\n{ "properties": { "Jolt Specification": [ { "operation": "shift", "spec": { "a": "b" } } ] } }\n```',
    3,
  );
  await clickText('.ai-assist .btn', 'Controlla');
  await page.waitForSelector($('.ai-assist .nifai-changes li'));
  assert.match((await texts('.ai-assist .nifai-changes li')).join(' '), /Jolt Specification/);
  await clickText('.ai-assist .btn', 'Applica al processor');
  await page.waitForSelector($('.jolt-try'));
  await sleep(500);
  const jolt = (await texts('.jolt-try')).join(' ');
  assert.match(jolt, /uguale all'atteso/, jolt.slice(0, 300));
  await page.screenshot({ path: `${shots}/ai-4-life-jolt.png` });

  assert.deepEqual(errors, []);
  console.log(`NIFAI OK (${port})`);
} catch (e) {
  const pages = await browser.pages();
  await pages.at(-1)?.screenshot({ path: `${shots}/ai-fallito.png` });
  throw e;
} finally {
  await browser.close();
}
