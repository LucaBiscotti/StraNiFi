// Prova end-to-end dell'integrazione con la UI di NiFi 2.x (Angular): bottoni nella barra, selezione sul canvas,
// import del selezionato, refresh e centratura dopo la creazione.
// Uso: npm run build && node test/e2e/ui2.e2e.ts [porta] [cartella-screenshot]

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const port = process.argv[2] ?? '8443';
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
const NAME = 'StraNiFi v2 e2e';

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
    if (process.env.DEBUG_E2E && ['error', 'warn'].includes(m.type())) console.log('  [pagina]', m.type(), m.text().slice(0, 300));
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

  // Gruppo di prova creato via API: due processor collegati.
  const ids = await page.evaluate(async (NAME: string) => {
    const token = decodeURIComponent(document.cookie.match(/__Secure-Request-Token=([^;]+)/)?.[1] ?? '');
    const headers = { 'Request-Token': token, 'Content-Type': 'application/json' };
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch('/nifi-api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
      return r.json();
    };
    const root = (await call('GET', '/flow/process-groups/root')).processGroupFlow;
    for (const g of root.flow.processGroups)
      if (g.component.name.startsWith(NAME)) await call('DELETE', `/process-groups/${g.id}?version=${g.revision.version}&clientId=e2e`);
    const rev = { revision: { version: 0, clientId: 'e2e' } };
    const g = await call('POST', `/process-groups/${root.id}/process-groups`, { ...rev, component: { name: NAME, position: { x: 0, y: -2000 } } });
    const P = 'org.apache.nifi.processors.standard.';
    const mk = (type: string, name: string, x: number, y: number) =>
      call('POST', `/process-groups/${g.id}/processors`, { ...rev, component: { type: P + type, name, position: { x, y } } });
    const uno = await mk('GenerateFlowFile', 'Uno', 0, 0);
    const due = await mk('LogAttribute', 'Due', 0, 300);
    await call('POST', `/process-groups/${g.id}/connections`, {
      ...rev,
      component: {
        source: { id: uno.id, groupId: g.id, type: 'PROCESSOR' },
        destination: { id: due.id, groupId: g.id, type: 'PROCESSOR' },
        selectedRelationships: ['success'],
      },
    });
    return { group: g.id as string, uno: uno.id as string, due: due.id as string };
  }, NAME);

  await page.goto(`${origin}/nifi/#/process-groups/${ids.group}`, { waitUntil: 'networkidle2' });
  await page.waitForSelector(`g#id-${ids.uno}`, { timeout: 30000 });
  await page.waitForSelector('.stranifi-btn', { timeout: 30000 });
  const inHeader = await page.$$eval('.stranifi-btn', (bs) => bs.filter((b) => b.parentElement?.querySelector('new-canvas-item')).length);
  assert.equal(inHeader, 2, 'i due bottoni stanno nella barra di NiFi');
  await page.screenshot({ path: `${shots}/v2-1-toolbar.png`, clip: { x: 0, y: 0, width: 1000, height: 70 } });

  // Selezione sul canvas: clic su "Uno".
  const box = await page.$eval(`g#id-${ids.uno} rect`, (r) => {
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + 20 };
  });
  await page.mouse.click(box.x, box.y);
  await page.waitForSelector(`g#id-${ids.uno}.selected`, { timeout: 5000 });

  const $ = (sel: string) => `#stranifi-root >>> ${sel}`;
  const clickText = async (sel: string, text: string) => {
    for (const el of await page.$$($(sel))) if ((await el.evaluate((e) => e.textContent ?? '')).includes(text)) return el.click();
    throw new Error(`non trovato: ${sel} "${text}"`);
  };
  /** "Nuova bozza" c'è solo se la bozza salvata non è vuota. */
  const newDraft = async () => {
    await page.waitForSelector($('.footer'));
    await clickText('.footer .btn', 'Nuova bozza').catch(() => undefined);
  };
  await page.click('.stranifi-btn[title^="Processor X"]');
  await newDraft();
  await clickText('.footer .btn', 'Importa dal canvas');
  await page.waitForSelector($('.box.linked'), { timeout: 30000 });
  const imported = await page.$$eval($('.card .name'), (n) => n.map((x) => x.textContent?.trim()));
  console.log('importati (solo il selezionato):', imported);
  assert.ok(imported.includes('Uno') && !imported.includes('Due'), 'importato solo il processor selezionato');
  await page.screenshot({ path: `${shots}/v2-2-import.png` });

  // Bozza nuova creata nel gruppo aperto: il canvas si aggiorna e la vista va sul nuovo gruppo.
  await newDraft();
  await page.waitForSelector($('.plus'));
  const pluses = await page.$$($('.plus'));
  await pluses.at(-1)!.click();
  await page.waitForSelector($('.picker input'));
  await page.keyboard.type('GenerateFlowFile');
  await new Promise((r) => setTimeout(r, 150));
  await page.keyboard.press('Enter');
  await page.waitForSelector($('.picker'), { hidden: true });
  await page.click($('.footer .btn.primary'));
  await page.waitForSelector($('.picker.preview'), { timeout: 60000 });
  await page.click($('.picker.preview footer .btn.primary'));
  await page.waitForSelector($('.small-msg'), { timeout: 60000 });
  const msg = await page.$eval($('.small-msg'), (e) => ({ ok: e.classList.contains('ok'), text: e.textContent }));
  assert.ok(msg.ok, `creazione fallita: ${msg.text}`);
  await page.waitForFunction(() => /\/ProcessGroup\/[0-9a-f-]{36}/.test(location.hash), { timeout: 10000 });
  const created = (await page.evaluate(() => location.hash.match(/ProcessGroup\/([0-9a-f-]{36})/)![1])) as string;
  await page.waitForSelector(`g#id-${created}`, { timeout: 5000 });
  console.log('creato e mostrato sul canvas:', created);
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 1000));
  await page.screenshot({ path: `${shots}/v2-3-canvas.png` });

  // Pulizia
  await page.evaluate(async (group: string) => {
    const token = decodeURIComponent(document.cookie.match(/__Secure-Request-Token=([^;]+)/)?.[1] ?? '');
    const g = await fetch(`/nifi-api/process-groups/${group}`).then((x) => x.json());
    await fetch(`/nifi-api/process-groups/${group}?version=${g.revision.version}&clientId=e2e`, { method: 'DELETE', headers: { 'Request-Token': token } });
  }, ids.group);

  assert.deepEqual(errors, [], 'nessun errore nella pagina');
  console.log('E2E 2.x OK');
} finally {
  await browser.close();
}
