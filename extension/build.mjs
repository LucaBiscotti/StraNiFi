// Build dell'estensione.
//   node build.mjs            → dist/ (Chrome, Edge) e dist-firefox/
//   node build.mjs --watch    → solo dist/, ricompilato a ogni modifica
//   node build.mjs --package  → in più release/stranifi-<versione>-chrome.zip e -firefox.zip
// Il codice è lo stesso: cambia solo il manifest (Firefox vuole browser_specific_settings).

import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const watch = process.argv.includes('--watch');
const pack = process.argv.includes('--package');

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8'));

const options = {
  entryPoints: { content: 'src/content.tsx', 'main-world': 'src/main-world.ts', background: 'src/background.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'iife',
  target: ['chrome111', 'firefox128'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  logLevel: 'info',
};

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('public', 'dist', { recursive: true });

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);

  // Firefox: stessi file, manifest con l'id dell'estensione e la versione minima (world "MAIN" dalla 128).
  rmSync('dist-firefox', { recursive: true, force: true });
  cpSync('dist', 'dist-firefox', { recursive: true });
  // Firefox non ha il service worker di MV3: il background è uno script.
  const ff = {
    ...manifest,
    background: { scripts: ['background.js'] },
    browser_specific_settings: {
      gecko: { id: 'stranifi@stranifi.local', strict_min_version: '128.0', data_collection_permissions: { required: ['none'] } },
    },
  };
  writeFileSync('dist-firefox/manifest.json', JSON.stringify(ff, null, 2));

  if (pack) {
    mkdirSync('release', { recursive: true });
    for (const [dir, name] of [
      ['dist', `stranifi-${manifest.version}-chrome.zip`],
      ['dist-firefox', `stranifi-${manifest.version}-firefox.zip`],
    ]) {
      writeFileSync(join('release', name), zip(dir));
      console.log(`  release/${name}`);
    }
  }
}

/** Zip minimale (deflate, senza dipendenze): i file della cartella con percorsi relativi. */
function zip(dir) {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const p of files) {
    const name = Buffer.from(relative(dir, p).split('\\').join('/'));
    const data = readFileSync(p);
    const comp = deflateRawSync(data);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // versione necessaria
    head.writeUInt16LE(0x0800, 6); // nomi in UTF-8
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt32LE(0x00210000, 10); // data e ora fisse (1980-01-01): pacchetti riproducibili
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(comp.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    locals.push(head, name, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(0x00210000, 12);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, name);
    offset += head.length + name.length + comp.length;
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
