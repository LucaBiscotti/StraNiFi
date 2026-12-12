// Strumenti di Boring stuff e Life contro un NiFi vero (Docker locale): cerca e sostituisci nelle property,
// controllo del flusso, confronto, tester dell'Expression Language verificato con NiFi.
// Uso: node test/integration/tools.int.ts <porta>      (es. 9443 per 1.x, 8443 per 2.x)
// Crea e poi cancella il process group "StraNiFi strumenti (test)" nel gruppo principale.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareFlows, treeFromSnapshot } from '../../src/model/compare.ts';
import { evaluateEl, nifiCheckSpec, readNifiCheck } from '../../src/model/el-eval.ts';
import { runOnNiFi } from '../../src/model/jolt.ts';
import { lintFlow } from '../../src/model/lint.ts';
import { applyReplace, findInProperties, previewReplace } from '../../src/model/replace.ts';
import { fetchSnapshot, fetchSubtreeServices } from '../../src/nifi/snapshot.ts';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const port = process.argv[2] ?? '9443';
const env = Object.fromEntries(
  readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l: string) => l.includes('='))
    .map((l: string) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const origin = `https://localhost:${port}`;
const base = `${origin}/nifi-api`;
const token = await (await fetch(`${base}/access/token`, { method: 'POST', body: new URLSearchParams({ username: env.NIFI_USERNAME, password: env.NIFI_PASSWORD }) })).text();
const clientId = crypto.randomUUID();

async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`), { body: text });
  return text ? JSON.parse(text) : undefined;
}
const api: any = {
  clientId,
  get: (p: string) => request('GET', p),
  post: (p: string, b: unknown) => request('POST', p, b),
  put: (p: string, b: unknown) => request('PUT', p, b),
  delete: (p: string) => request('DELETE', p),
  // Interfaccia "Advanced" di JoltTransformJSON, fuori da /nifi-api (stesse intestazioni dell'estensione).
  async postAt(path: string, body: unknown) {
    const res = await fetch(origin + path, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Cookie: `__Secure-Authorization-Bearer=${token}; __Secure-Request-Token=t`,
        'Request-Token': 't',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`${res.status}: ${text.slice(0, 200)}`), { body: text });
    return text;
  },
};

const version = (await api.get('/flow/about')).about.version as string;
console.log('NiFi', version);
const root = (await api.get('/flow/process-groups/root')).processGroupFlow.id as string;

// --- gruppo di prova con due processor che usano lo stesso host
const NAME = 'StraNiFi strumenti (test)';
for (const g of (await api.get(`/flow/process-groups/${root}`)).processGroupFlow.flow.processGroups ?? [])
  if (g.component?.name === NAME) await api.delete(`/process-groups/${g.id}?version=${g.revision.version}&clientId=${clientId}`);
const pg = await api.post(`/process-groups/${root}/process-groups`, { revision: { version: 0, clientId }, component: { name: NAME, position: { x: -2000, y: -2000 } } });
const gid = pg.id as string;

try {
  const mk = (type: string, name: string, properties: Record<string, string>, x: number) =>
    api.post(`/process-groups/${gid}/processors`, { revision: { version: 0, clientId }, component: { type, name, position: { x, y: 0 }, config: { properties } } });
  const gen = await mk('org.apache.nifi.processors.standard.GenerateFlowFile', 'Genera', { 'Custom Text': 'host=db-old.local' }, 0);
  const upd = await mk('org.apache.nifi.processors.attributes.UpdateAttribute', 'UpdateAttribute', { target: 'https://db-old.local/x', password: 'in-chiaro' }, 400);

  const before = await fetchSnapshot(api, gid);
  const services = await fetchSubtreeServices(api, gid);

  // Controllo: due processor scollegati, uno col nome di default, una password in chiaro (property dinamica).
  const issues = lintFlow({ snapshot: before, services });
  assert.equal(issues.filter((i) => i.kind === 'isolated').length, 2, 'due processor scollegati');
  assert.ok(issues.some((i) => i.kind === 'default-name' && i.componentId === upd.id), 'UpdateAttribute ha il nome di default');
  assert.ok(issues.some((i) => i.kind === 'secret' && i.componentId === upd.id), 'la property dinamica "password" è in chiaro');
  console.log('✓ controllo del flusso');

  // Cerca e sostituisci.
  const q = { text: 'db-old.local', regex: false, caseSensitive: false };
  const found = findInProperties(before, services, q);
  assert.equal(found.matches.length, 2, 'trovate le due property');
  const res = await applyReplace(api, previewReplace(found.matches, q, 'db-new.local'));
  assert.deepEqual(res, { done: 2, failed: [], skipped: [] });
  assert.equal((await api.get(`/processors/${gen.id}`)).component.config.properties['Custom Text'], 'host=db-new.local');
  assert.equal((await api.get(`/processors/${upd.id}`)).component.config.properties.target, 'https://db-new.local/x');
  console.log('✓ cerca e sostituisci');

  // Confronto prima/dopo: cambiano solo le due property.
  const after = await fetchSnapshot(api, gid);
  const diff = compareFlows(treeFromSnapshot(before, [], 'prima'), treeFromSnapshot(after, [], 'dopo'));
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(
    diff.changed.map((c) => c.diffs.map((d) => `${c.a.name}.${d.label}: ${d.a} → ${d.b}`)).flat().sort(),
    ['Genera.Custom Text: host=db-old.local → host=db-new.local', 'UpdateAttribute.target: https://db-old.local/x → https://db-new.local/x'],
  );
  console.log('✓ confronto');
} finally {
  const cur = await api.get(`/process-groups/${gid}`);
  await api.delete(`/process-groups/${gid}?version=${cur.revision.version}&clientId=${clientId}`);
}

// --- Expression Language: il valutatore locale contro NiFi (tramite il Jolt "Advanced")
const attributes = { filename: 'report_2026.csv', size: '1500', note: 'a "b"\nc' };
const cases = [
  '${filename:toUpper()}',
  "${filename:substringBefore('.')}",
  'Ciao "${filename}"',
  '${note}',
  '${size:plus(1)}',
  '${size:divide(1000)}',
  '${size:toDecimal():divide(1000)}',
  "${size:gt(1000):ifElse('grande', 'piccolo')}",
  "${filename:replaceAll('(\\w+)\\.csv', '$1.json')}",
  "${literal('a,b'):escapeCsv()}",
  "${filename:matches('report_\\d+\\.csv')}",
  "${size:padLeft(8, '0')}",
  "${allAttributes('filename', 'size'):notNull()}",
  "${missing:replaceNull('vuoto')}",
];
let bad = 0;
for (const expr of cases) {
  const mine = evaluateEl(expr, { attributes });
  const real = readNifiCheck(await runOnNiFi(api, version, 'jolt-transform-chain', nifiCheckSpec(expr)!, '{}', attributes));
  const ok = mine.ok && real === mine.value;
  console.log(`${ok ? '✓' : '✗'} ${expr}`);
  if (!ok) {
    bad++;
    console.log('   NiFi:     ', JSON.stringify(real));
    console.log('   StraNiFi: ', JSON.stringify(mine.ok ? mine.value : mine.error));
  }
}
assert.equal(bad, 0, `${bad} espressioni con un risultato diverso da NiFi`);
console.log('TOOLS OK');
