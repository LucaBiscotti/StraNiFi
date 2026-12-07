// nifAI collegato: indirizzi, richieste al modello (con un fetch finto) e link alle chat.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiBase, askModel, blockedReason, CHAT_SITES, chatUrl, listModels, MAX_URL } from '../src/model/ai-connect.ts';
import { aiLinkOf, normalizeSettings } from '../src/settings.ts';

const ORIGIN = 'https://nifi.example:8443';

/** fetch finto: registra le richieste e risponde con quello che dice `reply`. */
function fakeFetch(reply: (url: string, init: RequestInit) => { status?: number; body: unknown } | Error) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = reply(url, init);
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test('indirizzo base: /v1 aggiunto solo se manca il percorso', () => {
  assert.equal(apiBase('http://localhost:11434'), 'http://localhost:11434/v1');
  assert.equal(apiBase('http://localhost:11434/'), 'http://localhost:11434/v1');
  assert.equal(apiBase('localhost:1234'), 'http://localhost:1234/v1');
  assert.equal(apiBase('http://localhost:1234/v1/'), 'http://localhost:1234/v1');
  assert.equal(apiBase('https://ai.interno/api/v1/chat/completions'), 'https://ai.interno/api/v1');
  assert.equal(apiBase('https://ai.interno/openai/models'), 'https://ai.interno/openai');
});

test('http da una pagina https: bloccato tranne localhost', () => {
  assert.equal(blockedReason('http://localhost:11434', 'https:'), undefined);
  assert.equal(blockedReason('http://127.0.0.1:11434', 'https:'), undefined);
  assert.equal(blockedReason('https://ai.interno', 'https:'), undefined);
  assert.equal(blockedReason('http://gpu-team:11434', 'http:'), undefined);
  assert.match(blockedReason('http://gpu-team:11434', 'https:') ?? '', /gpu-team:11434.*blocca/);
});

test('richiesta al modello: formato OpenAI, chiave solo se c\'è, testo della risposta', async () => {
  const { f, calls } = fakeFetch(() => ({ body: { choices: [{ message: { content: 'ciao' }, finish_reason: 'stop' }] } }));
  const r = await askModel({ url: 'http://localhost:11434', model: 'qwen' }, 'domanda', { doFetch: f, origin: ORIGIN });
  assert.deepEqual(r, { text: 'ciao', truncated: false });
  assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.model, 'qwen');
  assert.equal(body.stream, false);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'domanda' }]);
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, undefined);

  const k = fakeFetch(() => ({ body: { choices: [{ message: { content: 'x' }, finish_reason: 'length' } ] } }));
  const r2 = await askModel({ url: 'https://ai.interno/v1', model: 'm', key: ' segreta ' }, 'q', { doFetch: k.f, origin: ORIGIN });
  assert.equal(r2.truncated, true);
  assert.equal((k.calls[0].init.headers as Record<string, string>).Authorization, 'Bearer segreta');
});

test('errori del modello: rete, chiave, modello mancante, risposta non JSON', async () => {
  const link = { url: 'http://localhost:11434', model: 'qwen' };
  const net = fakeFetch(() => new TypeError('Failed to fetch'));
  await assert.rejects(askModel(link, 'q', { doFetch: net.f, origin: ORIGIN }), /https:\/\/nifi\.example:8443.*OLLAMA_ORIGINS/);
  const auth = fakeFetch(() => ({ status: 401, body: { error: { message: 'no key' } } }));
  await assert.rejects(askModel(link, 'q', { doFetch: auth.f, origin: ORIGIN }), /chiave.*no key/);
  const missing = fakeFetch(() => ({ status: 404, body: { error: 'model "qwen" not found' } }));
  await assert.rejects(askModel(link, 'q', { doFetch: missing.f, origin: ORIGIN }), /404.*not found/);
  const html = fakeFetch(() => ({ body: '<html>' }));
  await assert.rejects(askModel(link, 'q', { doFetch: html.f, origin: ORIGIN }), /JSON/);
  await assert.rejects(askModel({ ...link, model: ' ' }, 'q', { doFetch: html.f, origin: ORIGIN }), /nome del modello/);
  const abort = fakeFetch(() => Object.assign(new Error('aborted'), { name: 'AbortError' }));
  await assert.rejects(askModel(link, 'q', { doFetch: abort.f, origin: ORIGIN }), { name: 'AbortError' });
});

test('elenco dei modelli: formato OpenAI e formato Ollama', async () => {
  const oa = fakeFetch(() => ({ body: { data: [{ id: 'a' }, { id: 'b' }] } }));
  assert.deepEqual(await listModels({ url: 'localhost:1234', model: '' }, oa.f, ORIGIN), ['a', 'b']);
  assert.equal(oa.calls[0].url, 'http://localhost:1234/v1/models');
  const ol = fakeFetch(() => ({ body: { models: [{ name: 'llama3' }] } }));
  assert.deepEqual(await listModels({ url: 'localhost:11434', model: '' }, ol.f, ORIGIN), ['llama3']);
});

test('chat di Claude e ChatGPT: richiesta nell\'indirizzo solo se non è troppo lunga', () => {
  const [claude, chatgpt] = CHAT_SITES;
  const short = chatUrl(claude, 'ciao & "tutti"');
  assert.equal(short.prefilled, true);
  assert.equal(short.url, 'https://claude.ai/new?q=ciao%20%26%20%22tutti%22');
  assert.equal(chatUrl(chatgpt, 'x').url, 'https://chatgpt.com/?q=x');
  const long = chatUrl(chatgpt, 'x'.repeat(MAX_URL));
  assert.deepEqual(long, { url: 'https://chatgpt.com/', prefilled: false });
});

test('impostazioni del modello collegato', () => {
  const s = normalizeSettings({ aiUrl: ' http://localhost:11434 ', aiModel: 'qwen', aiKey: 7 });
  assert.equal(s.aiUrl, 'http://localhost:11434');
  assert.equal(s.aiKey, '');
  assert.deepEqual(aiLinkOf(s), { url: 'http://localhost:11434', model: 'qwen', key: undefined });
  assert.equal(aiLinkOf(normalizeSettings({ aiUrl: 'x' })), undefined);
  assert.equal(normalizeSettings({}).aiUrl, '');
});

test('chat: il background apre solo gli indirizzi https delle chat note', async () => {
  const { isChatUrl } = await import('../src/model/chat-sites.ts');
  assert.ok(isChatUrl('https://claude.ai/new?q=ciao'));
  assert.ok(isChatUrl('https://chatgpt.com/?q=x'));
  assert.ok(isChatUrl('https://gemini.google.com/'));
  assert.ok(!isChatUrl('http://claude.ai/new'));
  assert.ok(!isChatUrl('https://claude.ai.example.com/'));
  assert.ok(!isChatUrl('https://evil.test/?u=https://claude.ai'));
  assert.ok(!isChatUrl('javascript:alert(1)'));
  assert.ok(!isChatUrl('non è un indirizzo'));
});
