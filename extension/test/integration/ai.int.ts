// nifAI contro un NiFi vero: per i flussi di prova lasciati sul canvas dagli altri test d'integrazione
// ("StraNiFi demo", "StraNiFi gestori", "StraNiFi highway demo", …):
// - importa il process group come fa Structure, lo esporta nel formato compatto e lo reimporta: niente deve cambiare
//   (né la bozza né il piano compilato), anche con l'anonimizzazione;
// - confronta la dimensione con la definizione di flusso scaricata da NiFi (Download flow definition).
// Uso: node test/integration/ai.int.ts <porta>   (es. 9443 per 1.x, 8443 per 2.x). Non modifica niente su NiFi.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exportAi, importAi } from '../../src/model/ai-format.ts';
import { compile } from '../../src/model/compile.ts';
import { importSnapshot } from '../../src/model/importer.ts';
import { parseRuntimeManifest } from '../../src/nifi/catalog.ts';
import { fetchBoring, fetchSnapshot } from '../../src/nifi/snapshot.ts';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const port = process.argv[2] ?? '9443';
const env = Object.fromEntries(
  readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l: string) => l.includes('='))
    .map((l: string) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const base = `https://localhost:${port}/nifi-api`;
const token = await (
  await fetch(`${base}/access/token`, { method: 'POST', body: new URLSearchParams({ username: env.NIFI_USERNAME, password: env.NIFI_PASSWORD }) })
).text();
async function raw(path: string) {
  const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}: ${text.slice(0, 200)}`);
  return text;
}
const api: any = { get: async (p: string) => JSON.parse(await raw(p)) };

const version = (await api.get('/flow/about')).about.version as string;
console.log('NiFi', version);
const catalog = parseRuntimeManifest(await api.get('/flow/runtime-manifest'));
const root = (await api.get('/flow/process-groups/root')).processGroupFlow;
const groups = (root.flow.processGroups as any[]).filter((g) => g.component.name.startsWith('StraNiFi'));
assert.ok(groups.some((g) => g.component.name === 'StraNiFi demo'), 'serve il flusso "StraNiFi demo" (npm run test:nifi)');

/** Il piano senza le cose che dipendono solo dagli id (posizioni uguali, chiavi uguali): deve restare identico. */
const planSig = (d: any) => JSON.stringify(compile(d, catalog));
const sorted = (v: any): any =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
/** Bozza senza lo stato di nifAI e gli id delle regole, con le chiavi in ordine (l'ordine non conta). */
const strip = (d: any) => JSON.stringify(sorted({ ...d, ai: undefined, rules: d.rules.map((r: any) => ({ ...r, id: '' })) }));

const rows: string[] = [];
for (const g of groups.sort((a, b) => a.component.name.localeCompare(b.component.name))) {
  const name = g.component.name as string;
  const [snap, boring] = await Promise.all([fetchSnapshot(api, g.id), fetchBoring(api, g.id)]);
  const draft = importSnapshot(snap, catalog, { nifiVersion: version, boring }).draft;
  if (!draft.chain.length) continue;
  for (const anonymize of [false, true]) {
    const exp = exportAi(draft, catalog, { anonymize });
    draft.ai = exp.ai;
    const uuid = exp.text.match(/.{0,80}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}.{0,40}/);
    assert.ok(!uuid, `${name}: UUID nel formato compatto: ${uuid?.[0]}`);
    const back = importAi(exp.text, draft, catalog);
    assert.deepEqual(back.errors, [], `${name}: errori al ritorno`);
    assert.deepEqual(back.changes, [], `${name}${anonymize ? ' (anonimizzato)' : ''}: cambierebbe qualcosa`);
    const [x, y] = [strip(back.draft), strip(draft)];
    if (x !== y) {
      let i = 0;
      while (x[i] === y[i]) i++;
      assert.fail(`${name}${anonymize ? ' (anonimizzato)' : ''}: bozza diversa dopo andata e ritorno\n  ritorno: …${x.slice(i - 120, i + 120)}\n  prima:   …${y.slice(i - 120, i + 120)}`);
    }
    assert.equal(planSig(back.draft), planSig(draft), `${name}: piano diverso dopo andata e ritorno`);
  }
  const compact = exportAi(draft, catalog).text;
  let native = '';
  try {
    native = await raw(`/process-groups/${g.id}/download?includeReferencedServices=true`);
  } catch (e) {
    console.log(`  ${name}: download della definizione non disponibile (${(e as Error).message.slice(0, 60)})`);
  }
  const min = JSON.stringify(JSON.parse(compact));
  const nativeMin = native ? JSON.stringify(JSON.parse(native)) : '';
  const pct = (a: number) => (nativeMin ? `${Math.round((1 - a / nativeMin.length) * 100)}%` : '—');
  rows.push(`| ${name} | ${nativeMin.length || '—'} | ${min.length} | ${pct(min.length)} | ${compact.length} | ${pct(compact.length)} |`);
}
// Caratteri, JSON senza spazi da tutte e due le parti; la versione indentata è quella che si copia davvero.
// Il formato compatto comprende le istruzioni per l'AI (circa 2000 caratteri, uguali per ogni flusso).
console.log('\n| Flusso | JSON di NiFi | stranifi-ai/1 | risparmio | stranifi-ai/1 indentato (come si copia) | risparmio |');
console.log('|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
console.log(`\nAI OK (${port})`);
