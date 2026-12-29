'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ollama = require('../src/core/ollama');
const { hubSettings, saveHubSettings, OPENABLE } = require('../src/hub');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('only addresses on this computer are accepted', () => {
  assert.equal(ollama.localUrl('http://127.0.0.1:11434/'), 'http://127.0.0.1:11434');
  assert.equal(ollama.localUrl('http://localhost:9999'), 'http://localhost:9999');
  assert.throws(() => ollama.localUrl('http://192.168.1.20:11434'), /this computer/);
  assert.throws(() => ollama.localUrl('https://ollama.example.com'), /this computer/);
  assert.throws(() => ollama.localUrl('file:///etc/passwd'), /http/);
  assert.throws(() => ollama.localUrl('not a url'), /valid/);
});

test('status lists installed and loaded models, and marks embedding models', async () => {
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    if (url.endsWith('/api/tags')) return json({ models: [
      { name: 'llama3.2:latest', size: 2e9, modified_at: '2026-12-01T00:00:00Z', details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' } },
      { name: 'nomic-embed-text:latest', size: 2.7e8, details: { family: 'nomic-bert' } },
    ] });
    if (url.endsWith('/api/ps')) return json({ models: [{ name: 'llama3.2:latest', size: 3e9, size_vram: 2.5e9 }] });
    return json({ version: '0.13.0' });
  };
  const s = await ollama.status('http://127.0.0.1:11434', { fetch });
  assert.equal(s.running, true);
  assert.equal(s.version, '0.13.0');
  assert.deepEqual(s.models.map((m) => [m.name, m.embedding]), [['llama3.2:latest', false], ['nomic-embed-text:latest', true]]);
  assert.equal(s.loaded[0].vram, 2.5e9);
  assert.ok(urls.every((u) => u.startsWith('http://127.0.0.1:11434/')));
});

test('a stopped Ollama is reported, not thrown', async () => {
  const fetch = async () => { throw new TypeError('fetch failed'); };
  const s = await ollama.status(undefined, { fetch });
  assert.equal(s.running, false);
  assert.equal(s.url, 'http://127.0.0.1:11434');
});

test('embed and chat use the local API and check the answer', async () => {
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/api/embed')) return json({ embeddings: body.input.map((_, i) => [i, 1]) });
    assert.equal(body.stream, false);
    return json({ message: { role: 'assistant', content: 'Hello' } });
  };
  assert.deepEqual(await ollama.embed(undefined, 'm', ['a', 'b'], { fetch }), [[0, 1], [1, 1]]);
  assert.equal(await ollama.chat(undefined, 'm', [{ role: 'user', content: 'hi' }], { fetch }), 'Hello');
  await assert.rejects(ollama.embed(undefined, 'm', ['a'], { fetch: async () => json({ error: 'model not found' }, 404) }), /model not found/);
});

test('an answer that is no longer needed can be stopped', async () => {
  const stop = new AbortController();
  const fetch = (_url, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('stopped'))); });
  const answer = ollama.chat(undefined, 'm', [{ role: 'user', content: 'hi' }], { fetch, signal: stop.signal });
  stop.abort();
  await assert.rejects(answer, /stopped/);
});

test('hub settings keep defaults, validate the Ollama address and are saved in the store', () => {
  let saved = 0;
  const store = { data: {}, save: () => { saved++; } };
  assert.equal(hubSettings(store).embedModel, 'nomic-embed-text');
  const next = saveHubSettings(store, { ollamaUrl: 'http://localhost:11435', summaryProvider: 'anthropic', embedModel: '  bge-m3 ' });
  assert.deepEqual([next.ollamaUrl, next.summaryProvider, next.embedModel], ['http://localhost:11435', 'anthropic', 'bge-m3']);
  assert.equal(store.data.hub.ollamaUrl, 'http://localhost:11435');
  assert.equal(saved, 1);
  assert.throws(() => saveHubSettings(store, { ollamaUrl: 'http://10.0.0.5:11434' }), /this computer/);
  assert.equal(saveHubSettings(store, { summaryProvider: 'something' }).summaryProvider, 'ollama');
  assert.ok(OPENABLE.every((u) => u.startsWith('https://')));
});
