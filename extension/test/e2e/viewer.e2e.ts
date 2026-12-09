// Prova end-to-end del visualizzatore dei contenuti ("View content") in Chrome, con un NiFi finto: un piccolo server
// locale risponde come le API REST di NiFi e serve le pagine del visualizzatore della 1.x (/nifi-content-viewer/) e
// della 2.x (/nifi/#/content-viewer). Non serve Docker.
// Uso: npm run test:viewer [cartella-screenshot]

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import puppeteer, { type Page } from 'puppeteer-core';
import { writeParquet } from '../helpers/parquet-writer.ts';

const shots = resolve(process.argv[2] ?? 'test-results');
mkdirSync(shots, { recursive: true });
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const enc = (s: string) => Buffer.from(s, 'utf8');

// ---------------------------------------------------------------- contenuti di prova

const jsonText = JSON.stringify({
  id: '__BIG__',
  cliente: { nome: 'alpha srl', citta: 'Milano' },
  righe: Array.from({ length: 60 }, (_, i) => ({ sku: `SKU-${i}`, q: i, nota: i % 10 === 0 ? 'alpha' : 'beta' })),
}).replace('"__BIG__"', '12345678901234567890');

const parquet = writeParquet({
  schema: {
    name: 'record',
    children: [
      { name: 'id', type: 'INT64' },
      { name: 'nome', rep: 'optional', type: 'BYTE_ARRAY', converted: 0 },
      { name: 'importo', rep: 'optional', type: 'INT32', converted: 5, scale: 2, precision: 9 },
    ],
  },
  codec: 'snappy',
  groups: [
    {
      rows: 3,
      columns: [
        { path: ['id'], type: 'INT64', maxDef: 0, maxRep: 0, values: [1n, 2n, 3n] },
        { path: ['nome'], type: 'BYTE_ARRAY', maxDef: 1, maxRep: 0, def: [1, 1, 0], count: 3, values: ['Rossi', 'Bianchi'], encoding: 'dict' },
        { path: ['importo'], type: 'INT32', maxDef: 1, maxRep: 0, def: [1, 1, 1], count: 3, values: [1050, 99, -1] },
      ],
    },
  ],
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const flowfiles: Record<string, { filename: string; mime?: string; body: Buffer }> = {
  f1: { filename: 'ordine.json', mime: 'application/json', body: enc(jsonText) },
  f2: { filename: 'ordini.parquet', body: Buffer.from(parquet) },
  f3: { filename: 'clienti.csv', mime: 'text/csv', body: enc('nome;città;importo\nRossi;Milano;10,5\nBianchi;"Roma; centro";7\n') },
  f4: { filename: 'eventi.jsonl.gz', body: gzipSync(enc('{"e":"login","u":"anna"}\n{"e":"logout","u":"bruno"}\n')) },
  f5: { filename: 'pixel.png', mime: 'image/png', body: PNG },
  f6: { filename: 'nota.xml', body: enc('<?xml version="1.0"?><nota><a>uno</a><b x="1"><c>due</c></b></nota>') },
};
const ids = Object.keys(flowfiles);

// ---------------------------------------------------------------- NiFi finto

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const p = url.pathname;
  const json = (o: unknown) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(o));
  };
  if (p === '/nifi-api/flow/about') return json({ about: { title: 'NiFi', version: '1.28.1' } });
  if (p === '/nifi-api/connections/c1') return json({ component: { name: '', source: { name: 'ConvertRecord' }, destination: { name: 'PutFile' }, selectedRelationships: ['success'] } });
  if (p === '/nifi-api/flowfile-queues/c1/listing-requests' && req.method === 'POST')
    return json({ listingRequest: { id: 'l1', finished: true, flowFileSummaries: ids.map((id, i) => ({ uuid: id, filename: flowfiles[id].filename, size: flowfiles[id].body.length, position: i + 1 })) } });
  if (p.startsWith('/nifi-api/flowfile-queues/c1/listing-requests/')) return json({});
  let m = p.match(/^\/nifi-api\/flowfile-queues\/c1\/flowfiles\/(\w+)(\/content)?$/);
  if (m && flowfiles[m[1]]) {
    const ff = flowfiles[m[1]];
    if (m[2]) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(ff.body);
    }
    return json({
      flowFile: {
        uuid: m[1],
        filename: ff.filename,
        size: ff.body.length,
        position: ids.indexOf(m[1]) + 1,
        queuedDuration: 65000,
        lineageDuration: 3700000,
        penalized: false,
        attributes: { filename: ff.filename, path: './', uuid: m[1], ...(ff.mime ? { 'mime.type': ff.mime } : {}), 'record.count': '3', 'http.headers.lungo': 'x'.repeat(300) },
      },
    });
  }
  m = p.match(/^\/nifi-api\/provenance-events\/7(\/content\/output)?$/);
  if (m) {
    if (m[1]) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(enc('riga uno\nriga due con alpha\n'));
    }
    return json({
      provenanceEvent: {
        eventId: 7,
        eventType: 'CONTENT_MODIFIED',
        componentName: 'ReplaceText',
        componentType: 'ReplaceText',
        eventTime: '12/09/2026 10:00:00.000 CET',
        flowFileUuid: 'abc',
        outputContentClaimFileSizeBytes: 29,
        attributes: [
          { name: 'filename', value: 'testo.txt', previousValue: 'testo.txt' },
          { name: 'stato', value: 'dopo', previousValue: 'prima' },
        ],
      },
    });
  }
  if (p.startsWith('/nifi-content-viewer/') || p === '/nifi/' || p === '/nifi/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><html><body><h1 id="native">Visualizzatore di NiFi (finto)</h1></body></html>');
  }
  res.writeHead(404);
  res.end('not found');
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
const ref = (id: string) => `${origin}/nifi-api/flowfile-queues/c1/flowfiles/${id}/content`;

// ---------------------------------------------------------------- aiuti

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  enableExtensions: [resolve('dist')],
  defaultViewport: { width: 1500, height: 900 },
});
await browser.defaultBrowserContext().overridePermissions(origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
const errors: string[] = [];

/** Esegue una funzione nello shadow DOM del visualizzatore. */
const inViewer = <T>(page: Page, fn: string): Promise<T> =>
  page.evaluate(`(() => { const root = document.getElementById('stranifi-viewer')?.shadowRoot; if (!root) return null; ${fn} })()`) as Promise<T>;
const text = (page: Page, sel: string) => inViewer<string>(page, `return [...root.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent).join('\\n');`);
const click = (page: Page, sel: string, label?: string) =>
  inViewer<boolean>(
    page,
    `const el = [...root.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${label ? `e.textContent.trim().startsWith(${JSON.stringify(label)})` : 'true'}); if (!el) return false; el.click(); return true;`,
  );
async function until(page: Page, what: string, fn: string, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await inViewer<boolean>(page, fn)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  await page.screenshot({ path: `${shots}/viewer-fail.png` });
  throw new Error(`timeout: ${what}`);
}
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text());
  });

  // ---- 1.x: JSON indentato, numeri intatti, attributi
  await page.goto(`${origin}/nifi-content-viewer/?ref=${encodeURIComponent(ref('f1'))}&clientId=x`);
  await until(page, 'JSON formattato', `return !!root.querySelector('.tv-inner') && root.querySelector('.tv-inner').textContent.includes('"cliente"');`);
  const lines = await text(page, '.tv-text');
  assert.match(lines, /"id": 12345678901234567890,/, 'il numero a 20 cifre resta com\'è');
  assert.match(await text(page, '.viewer-head'), /ordine\.json/);
  assert.match(await text(page, '.viewer-head'), /ConvertRecord → PutFile/);
  assert.match(await text(page, '.viewer-head'), /1 \/ 6/);
  assert.match(await text(page, '.attr-name'), /mime\.type/);
  assert.match(await text(page, '.attrs-info'), /In coda da/);
  await page.screenshot({ path: `${shots}/viewer-1-json.png` });

  // ---- Ctrl+F: conteggio, avanti, maiuscole
  await page.keyboard.down('Control');
  await page.keyboard.press('f');
  await page.keyboard.up('Control');
  await until(page, 'barra di ricerca', `return !!root.querySelector('.viewer-search input');`);
  await page.keyboard.type('ALPHA');
  await until(page, 'conteggio', `return root.querySelector('.scount')?.textContent === '1 / 7';`);
  await page.keyboard.press('Enter');
  await until(page, 'seconda occorrenza', `return root.querySelector('.scount')?.textContent === '2 / 7';`);
  assert.equal(await inViewer<number>(page, `return root.querySelectorAll('mark.cur').length;`), 1);
  await click(page, '.sbtn', 'Aa');
  await until(page, 'maiuscole', `return root.querySelector('.scount')?.textContent.includes('nessun risultato');`);
  await click(page, '.sbtn', 'Aa');
  await click(page, '.sbtn', '.*');
  await page.evaluate(() => {
    const input = document.getElementById('stranifi-viewer')!.shadowRoot!.querySelector('.viewer-search input') as HTMLInputElement;
    input.value = 'SKU-5\\d';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await until(page, 'regex', `return root.querySelector('.scount')?.textContent === '1 / 10';`);
  await page.screenshot({ path: `${shots}/viewer-2-search.png` });
  await page.keyboard.press('Escape');
  await until(page, 'ricerca chiusa', `return !root.querySelector('.viewer-search');`);

  // ---- Copia tutto e Ctrl+A / Ctrl+C
  await click(page, '.viewer-tools .btn', 'Copia tutto');
  await until(page, 'copiato', `return root.querySelector('.viewer-status .ok')?.textContent.includes('Copiato');`);
  assert.equal(JSON.parse((await clipboard(page)).replace('12345678901234567890', '0')).righe.length, 60);
  await click(page, '.viewer-tools .seg button', 'Originale');
  await page.focus('#stranifi-viewer');
  await page.mouse.click(600, 400);
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.press('c');
  await page.keyboard.up('Control');
  await until(page, 'Ctrl+C', `return root.querySelector('.viewer-status')?.textContent.includes('Copiato');`);
  assert.equal(await clipboard(page), jsonText, 'Ctrl+A, Ctrl+C copia il testo originale intero');

  // ---- clic su un attributo: valore copiato
  await click(page, '.attr-val');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await clipboard(page), 'ordine.json');

  // ---- ▶: Parquet come tabella, JSON e schema
  await click(page, '.viewer-nav .close', '▶');
  await until(page, 'tabella Parquet', `return root.querySelectorAll('.tb-row').length === 3;`);
  assert.match(await text(page, '.tb-head'), /id\s*nome\s*importo/);
  assert.match(await text(page, '.tb-row'), /Rossi[\s\S]*10\.5[\s\S]*Bianchi[\s\S]*0\.99[\s\S]*-0\.01/);
  assert.match(await text(page, '.viewer-status'), /Parquet · 3 righe · 3 colonne · 1 gruppi · SNAPPY/);
  assert.match(page.url(), /f2/, 'l\'indirizzo segue il flowfile mostrato');
  await click(page, '.tb-row');
  await until(page, 'dettaglio riga', `return root.querySelector('.tb-detail pre')?.textContent.includes('"nome": "Rossi"');`);
  await page.screenshot({ path: `${shots}/viewer-3-parquet.png` });
  await click(page, '.viewer-tools .seg button', 'Schema');
  await until(page, 'schema', `return root.querySelector('.tv-inner')?.textContent.includes('message record');`);
  await click(page, '.viewer-tools .seg button', 'JSON');
  await until(page, 'JSON dei record', `return root.querySelector('.tv-inner')?.textContent.includes('"importo": 10.5');`);

  // ---- CSV: tabella, separatore, ricerca nelle righe
  await click(page, '.viewer-nav .close', '▶');
  await until(page, 'tabella CSV', `return root.querySelectorAll('.tb-row').length === 2;`);
  assert.match(await text(page, '.tb-head'), /nome\s*città\s*importo/);
  assert.match(await text(page, '.tb-row'), /Roma; centro/);
  await page.keyboard.down('Control');
  await page.keyboard.press('f');
  await page.keyboard.up('Control');
  await page.keyboard.type('bianchi');
  await until(page, 'riga trovata', `return root.querySelector('.scount')?.textContent === '1 / 1' &&!!root.querySelector('.tb-row.cur');`);
  await page.screenshot({ path: `${shots}/viewer-4-csv.png` });
  await page.keyboard.press('Escape');

  // ---- gzip: decompresso, JSON a righe
  await click(page, '.viewer-nav .close', '▶');
  await until(page, 'gzip', `return root.querySelector('.viewer-status')?.textContent.includes('decompresso da gzip');`);
  assert.match(await text(page, '.viewer-head .badge'), /JSON a righe/);
  await click(page, '.viewer-tools .seg button', 'Tabella');
  await until(page, 'tabella NDJSON', `return root.querySelectorAll('.tb-row').length === 2;`);

  // ---- immagine
  await click(page, '.viewer-nav .close', '▶');
  await until(page, 'immagine', `return !!root.querySelector('.viewer-image img');`);

  // ---- XML indentato
  await click(page, '.viewer-nav .close', '▶');
  await until(page, 'XML', `return root.querySelector('.tv-inner')?.textContent.includes('<c>due</c>');`);
  assert.match(await text(page, '.tv-text'), /^ {4}<c>due<\/c>$/m);
  await page.screenshot({ path: `${shots}/viewer-5-xml.png` });

  // ---- Ctrl+G: vai alla riga (il prompt viene accettato con 3)
  page.once('dialog', (d) => d.accept('3'));
  await page.keyboard.down('Control');
  await page.keyboard.press('g');
  await page.keyboard.up('Control');
  await until(page, 'riga 3 evidenziata', `return root.querySelector('.tv-line.flash .tv-num')?.textContent === '3';`);

  // ---- "Visualizzatore di NiFi" nasconde StraNiFi, il bottone lo riapre
  await click(page, '.viewer-native');
  await until(page, 'bottone per riaprire', `return !!root.querySelector('.viewer-fab') && !root.querySelector('.viewer');`);
  assert.equal(await page.$eval('#native', (e) => e.textContent), 'Visualizzatore di NiFi (finto)');
  await click(page, '.viewer-fab');
  await until(page, 'riaperto', `return !!root.querySelector('.viewer');`);

  // ---- 2.x: rotta #/content-viewer, provenance (attributi prima/dopo)
  const page2 = await browser.newPage();
  page2.on('pageerror', (e) => errors.push(String(e)));
  await page2.goto(`${origin}/nifi/#/content-viewer?ref=${encodeURIComponent(`${origin}/nifi-api/provenance-events/7/content/output`)}&mimeType=text%2Fplain`);
  await until(page2, 'provenance', `return root.querySelector('.tv-inner')?.textContent.includes('riga due con alpha');`);
  assert.match(await text(page2, '.viewer-head'), /Provenance: CONTENT_MODIFIED su ReplaceText/);
  assert.match(await text(page2, '.attr-prev'), /prima/);
  assert.equal(await inViewer<boolean>(page2, `return !root.querySelector('.viewer-nav');`), true, 'niente ◀ ▶ per la provenance');
  await page2.screenshot({ path: `${shots}/viewer-6-provenance.png` });

  assert.deepEqual(errors, []);
  console.log('viewer e2e: tutto ok');
} finally {
  await browser.close();
  server.close();
}
