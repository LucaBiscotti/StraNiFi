// Il motore Jolt di StraNiFi confrontato con il Jolt vero di NiFi (interfaccia "Advanced" di JoltTransformJSON).
// Uso: node test/integration/jolt.int.ts <porta>

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { joltTransform, sameJson } from '../../src/model/jolt-engine.ts';
import { runOnNiFi } from '../../src/model/jolt.ts';
import { JOLT_CASES } from '../jolt-cases.ts';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const port = process.argv[2] ?? '9443';
const env = Object.fromEntries(
  readFileSync(new URL('../../../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l: string) => l.includes('='))
    .map((l: string) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const origin = `https://localhost:${port}`;
const token = await (
  await fetch(`${origin}/nifi-api/access/token`, { method: 'POST', body: new URLSearchParams({ username: env.NIFI_USERNAME, password: env.NIFI_PASSWORD }) })
).text();
const version = (await (await fetch(`${origin}/nifi-api/flow/about`, { headers: { Authorization: `Bearer ${token}` } })).json()).about.version;
console.log('NiFi', version);
// Stesse intestazioni che usa l'estensione nella pagina (cookie di sessione + Request-Token).
const api = {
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

let bad = 0;
for (const c of JOLT_CASES) {
  const real = await runOnNiFi(api, version, c.dsl, JSON.stringify(c.spec), JSON.stringify(c.input));
  const mine = joltTransform(c.dsl, c.spec, c.input);
  const okMine = sameJson(mine, real);
  const okExp = sameJson(c.expected, real);
  console.log(`${okMine && okExp ? '✓' : '✗'} ${c.name}`);
  if (!okMine || !okExp) {
    bad++;
    console.log('   NiFi:     ', JSON.stringify(real));
    console.log('   StraNiFi: ', JSON.stringify(mine));
    console.log('   atteso:   ', JSON.stringify(c.expected));
  }
}
// un errore di NiFi arriva come messaggio leggibile
await assert.rejects(runOnNiFi(api, version, 'jolt-transform-chain', '[{"operation":"shift","spec":', '{}'));
assert.equal(bad, 0, `${bad} casi diversi dal Jolt di NiFi`);
console.log('JOLT OK');
