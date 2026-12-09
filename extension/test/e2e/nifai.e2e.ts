// Prova di nifAI nel browser, solo sulla bozza (niente viene creato su NiFi):
// - scheda nifAI: documento compatto, copia negli appunti, risposta incollata (con testo intorno), controllo,
//   elenco delle modifiche, caricamento nella bozza; un errore di battitura nel tipo con il suggerimento;
// - modello collegato (un finto server compatibile con OpenAI, al posto di Ollama): impostazioni con prova della
//   connessione, "Invia a …" con la risposta controllata da sola; "Apri in Claude" apre la chat con la richiesta;
// - Life: "Fatti aiutare dall'AI" su JoltTransformJSON, risposta del modello applicata e provata dall'editor Jolt.
// Uso: npm run build && node test/e2e/nifai.e2e.ts [porta] [cartella-screenshot]

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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

// ------------------------------------------------ finto modello AI (API compatibile con OpenAI, come Ollama)
const seen: { path: string; origin?: string }[] = [];
const LIFE_REPLY = 'Usa uno shift:\n```json\n{ "properties": { "Jolt Specification": [ { "operation": "shift", "spec": { "a": "b" } } ] } }\n```';
function mockReply(prompt: string): string {
  if (prompt.includes('rinomina il campo a in b')) return LIFE_REPLY;
  const doc = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(prompt)![1]);
  doc.flow.chain.push({ type: 'LogAttribute', name: 'Log dal modello' });
  return 'Ecco fatto:\n\n```json\n' + JSON.stringify(doc, null, 2) + '\n```';
}
const mock = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin ?? '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.end();
  seen.push({ path: req.url ?? '', origin: req.headers.origin });
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'mock-ai' }] }));
    if (req.url === '/v1/chat/completions') {
      const prompt = JSON.parse(body).messages[0].content;
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: mockReply(prompt) }, finish_reason: 'stop' }] }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
});
await new Promise<void>((r) => mock.listen(0, () => r()));
const mockUrl = `http://localhost:${(mock.address() as AddressInfo).port}`;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  acceptInsecureCerts: true,
  enableExtensions: [resolve('dist')],
  defaultViewport: { width: 1600, height: 1000 },
  // Le chat esterne non vengono davvero aperte: i loro nomi puntano a una porta chiusa.
  args: ['--ignore-certificate-errors', '--host-resolver-rules=MAP claude.ai 127.0.0.1, MAP chatgpt.com 127.0.0.1'],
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

  // ------------------------------------------------ modello collegato: impostazioni e "Invia a …"
  await page.click($('.gear'));
  await page.waitForSelector($('.picker.settings .ai-url'));
  await page.type($('.picker.settings .ai-url'), mockUrl);
  await clickText('.picker.settings .btn', 'Prova la connessione');
  await page.waitForSelector($('.ai-test'));
  assert.equal(await page.$eval($('.ai-test'), (e) => e.textContent), 'Connessione riuscita: 1 modello disponibile.');
  assert.equal(await page.$eval($('.picker.settings .ai-model'), (e) => (e as HTMLInputElement).value), 'mock-ai');
  await page.screenshot({ path: `${shots}/ai-5-impostazioni.png` });
  await page.click($('.picker.settings footer .btn.primary'));
  await page.waitForSelector($('.picker.settings'), { hidden: true });

  await page.waitForSelector($('.nifai .ai-send-model'));
  assert.equal(await page.$eval($('.nifai .ai-send-model'), (e) => e.textContent), 'Invia a mock-ai');
  await page.click($('.nifai .ai-send-model'));
  await page.waitForFunction(
    () => [...document.querySelector('#stranifi-root')!.shadowRoot!.querySelectorAll('.nifai-changes li')].some((e) => e.textContent!.includes('Log dal modello')),
    { timeout: 15000 },
  );
  const fromModel = await texts('.nifai-changes li');
  assert.deepEqual(fromModel, ['Nuovo: Log dal modello (LogAttribute)'], 'controllo automatico della risposta: solo il processor aggiunto');
  assert.match(await page.$eval($('.nifai-answer'), (e) => (e as HTMLTextAreaElement).value), /^Ecco fatto:/);
  const chat = seen.find((r) => r.path === '/v1/chat/completions');
  assert.equal(chat?.origin, origin, 'la richiesta parte dalla pagina di NiFi (per OLLAMA_ORIGINS)');
  await page.screenshot({ path: `${shots}/ai-6-modello.png` });
  await clickText('.nifai .btn', 'Carica nella bozza');
  await page.waitForSelector($('.nifai-loaded'));

  // "Apri in Claude": scheda nuova con la chat (il dominio qui non risponde: conta l'indirizzo).
  const opened = browser.waitForTarget((t) => t.url().startsWith('https://claude.ai/new'), { timeout: 10000 });
  await page.click($('.nifai .ai-open-claude'));
  const target = await opened;
  const q = new URL(target.url()).searchParams.get('q');
  if (q !== null) assert.match(q, /stranifi-ai\/1/);
  assert.match(await page.$eval($('.nifai .ai-note'), (e) => e.textContent ?? ''), /Aperta la chat di Claude/);
  await (await target.page())?.close();
  await page.bringToFront();

  // ------------------------------------------------ selezione come il tratto di Autostrade: da Jolt a "Segna origine"
  await page.select($('.nifai select'), 'processors');
  await page.waitForSelector($('.nifai-sel .node-list li'));
  const rows = await page.$$($('.nifai-sel .node-list li'));
  await (await rows[1].$$('.role-btn'))[0].click(); // ▶ su JoltTransformJSON
  await (await rows[2].$$('.role-btn'))[1].click(); // ■ su UpdateAttribute
  await sleep(300);
  if (!(await page.$($('.nifai-doc')))) await clickText('h3.toggle', 'Documento');
  const part = JSON.parse(await page.$eval($('.nifai-doc'), (e) => e.textContent ?? ''));
  assert.equal(part.scope, 'processors');
  assert.deepEqual(
    part.processors.map((p: any) => p.type),
    ['JoltTransformJSON', 'UpdateAttribute'],
  );
  assert.match(await page.$eval($('.nifai-sel-count'), (e) => e.textContent ?? ''), /2 processor su 5/);
  await page.screenshot({ path: `${shots}/ai-7-selezione.png` });
  await page.select($('.nifai select'), 'flow');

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
  // Risposta dal modello collegato: controllata da sola.
  await page.click($('.ai-assist .ai-send-model'));
  await page.waitForSelector($('.ai-assist .nifai-changes li'), { timeout: 15000 });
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
  mock.close();
}
