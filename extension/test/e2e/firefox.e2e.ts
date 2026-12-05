// Prova in Firefox: l'estensione (dist-firefox/) si carica, i bottoni compaiono nella barra di NiFi,
// le chiamate REST partono dalla pagina (catalogo letto) e, sulla 1.x, il ponte verso il MAIN world risponde.
// Uso: npm run build && node test/e2e/firefox.e2e.ts [porta] [cartella-screenshot]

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
const FIREFOX = process.env.FIREFOX_PATH ?? 'C:/Program Files/Mozilla Firefox/firefox.exe';
const origin = `https://localhost:${port}`;

const browser = await puppeteer.launch({
  browser: 'firefox',
  executablePath: FIREFOX,
  headless: true,
  acceptInsecureCerts: true,
  defaultViewport: { width: 1600, height: 1000 },
});
try {
  await browser.installExtension(resolve('dist-firefox'));
  const page = await browser.newPage();
  page.on('dialog', (d) => d.accept());

  await page.goto(`${origin}/nifi-api/access/config`);
  const status = await page.evaluate(
    async (u, p) => (await fetch('/nifi-api/access/token', { method: 'POST', body: new URLSearchParams({ username: u, password: p }) })).status,
    env.NIFI_USERNAME,
    env.NIFI_PASSWORD,
  );
  assert.equal(status, 201, 'login');

  await page.goto(`${origin}/nifi/`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.stranifi-btn', { timeout: 45000 });
  const inBar = await page.$$eval('.stranifi-btn', (bs) =>
    bs.filter((b) => b.parentElement?.id === 'component-container' || b.parentElement?.querySelector('new-canvas-item')).length,
  );
  assert.equal(inBar, 2, 'bottoni nella barra di NiFi');
  await page.screenshot({ path: `${shots}/ff-1-toolbar.png` });

  if (port === '9443') {
    // Ponte verso il MAIN world (window.nf della 1.x).
    const bridge = await page.evaluate(
      () =>
        new Promise((ok) => {
          window.addEventListener('stranifi:response', (e) => ok(JSON.parse((e as CustomEvent<string>).detail)), { once: true });
          window.dispatchEvent(new CustomEvent('stranifi:request', { detail: JSON.stringify({ id: 999, op: 'v1.getGroupId' }) }));
          setTimeout(() => ok({ ok: false, error: 'nessuna risposta' }), 5000);
        }),
    );
    console.log('ponte MAIN world:', bridge);
    assert.ok((bridge as any).ok && /^[0-9a-f-]{36}$/.test((bridge as any).result), 'il ponte risponde con il gruppo aperto');
  }

  // Processor X: il catalogo arriva dalle API (fetch dalla pagina) e il picker trova i processor.
  // La 1.x copre la pagina con uno splash finché il canvas non è pronto.
  await page.waitForFunction(() => {
    const s = document.getElementById('splash');
    return !s || getComputedStyle(s).display === 'none' || s.offsetParent === null;
  }, { timeout: 60000 });
  await page.click('.stranifi-btn[title^="Processor X"]');
  const $ = (sel: string) => `#stranifi-root >>> ${sel}`;
  await page.waitForSelector($('.plus'), { timeout: 30000 });
  await page.$$($('.plus')).then((p) => p.at(-1)!.click());
  await page.waitForSelector($('.picker input'));
  await page.keyboard.type('UpdateAttribute');
  await new Promise((r) => setTimeout(r, 300));
  const hits = await page.$$eval($('.picker li'), (l) => l.map((x) => x.textContent?.trim() ?? ''));
  assert.ok(hits.some((h) => h.includes('UpdateAttribute')), 'catalogo caricato');
  await page.screenshot({ path: `${shots}/ff-2-picker.png` });
  await page.keyboard.press('Escape');
  console.log(`FIREFOX OK (${port})`);
} finally {
  await browser.close();
}
