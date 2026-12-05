// Genera le icone dell'estensione (public/icons/icon-<n>.png) dal disegno di Processor X in src/ui/icons.tsx:
// i due nastri bianchi su un quadrato verde petrolio con gli angoli arrotondati. Le renderizza Chrome (puppeteer).
// Uso: node tools/make-icons.ts

import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const src = readFileSync(new URL('../src/ui/icons.tsx', import.meta.url), 'utf8');
const svg = src.match(/export const X_SVG = `([\s\S]*?)`;/)![1];
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  for (const size of [16, 32, 48, 128]) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    // Sotto i 32px il tratto più spesso resta leggibile.
    const stroke = size <= 16 ? 2.8 : size <= 32 ? 2.4 : 2;
    const inner = svg.replace('stroke-width="2"', `stroke-width="${stroke}"`).replace('<svg ', '<svg width="100%" height="100%" ');
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">
      <div style="width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.22)}px;background:#004849;color:#fff;
                  box-sizing:border-box;padding:${Math.round(size * 0.14)}px;display:flex">${inner}</div></body></html>`);
    await page.screenshot({ path: `public/icons/icon-${size}.png`, omitBackground: true });
    console.log(`public/icons/icon-${size}.png`);
  }
} finally {
  await browser.close();
}
