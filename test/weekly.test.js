'use strict';
const { CURRENT_MODELS } = require('../src/core/pricing');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Weekly, digest, ANTHROPIC_MODEL } = require('../src/core/weekly');
const { tmpDir, write } = require('./helpers');

const DAY = 864e5;
const userLine = (t) => JSON.stringify({ type: 'user', message: { role: 'user', content: t } }) + '\n';

function chatsIn(dir, now) {
  const mk = (id, folder, prompts, extra = {}) => {
    const file = path.join(dir, id + '.jsonl');
    write(file, prompts.map(userLine).join(''));
    return { id, file, name: null, title: null, folder, size: fs.statSync(file).size, lastUsed: now - DAY, open: false, ...extra };
  };
  return [
    mk('a', 'D:\\Work\\shop', ['Fix the checkout total', 'Also round prices', 'Write tests for coupons'], { name: 'Checkout' }),
    mk('b', 'D:\\Work\\shop', ['Speed up the product page'], { open: true }),
    mk('c', 'D:\\Work\\blog', ['Draft the release post']),
    mk('old', 'D:\\Work\\old', ['Something from last month'], { lastUsed: now - 30 * DAY }),
  ];
}

test('the digest covers only this week, grouped by folder, with first and last prompts', () => {
  const now = Date.now();
  const d = digest(chatsIn(tmpDir('weekly'), now), { now });
  assert.equal(d.chats, 3);
  assert.equal(d.folders, 2);
  assert.match(d.text, /## shop \(2 chats\)/);
  assert.match(d.text, /"Checkout"/);
  assert.match(d.text, /asked: Fix the checkout total/);
  assert.match(d.text, /last: Write tests for coupons/);
  assert.match(d.text, /still open/);
  assert.doesNotMatch(d.text, /last month/);
});

test('the digest stays bounded however much was done', () => {
  const now = Date.now();
  const many = Array.from({ length: 200 }, (_, i) => ({ id: 'x' + i, file: null, name: 'chat ' + 'n'.repeat(300) + i, folder: 'D:\\P' + (i % 30), size: 1, lastUsed: now - i * 1000 }));
  const d = digest(many, { now });
  assert.equal(d.chats, 40);
  assert.ok(d.text.length <= 12000 + 30);
});

test('Ollama writes the summary locally and the result is saved', async () => {
  const now = Date.now();
  const calls = [];
  const chat = async (url, model, messages) => { calls.push({ url, model, messages }); return '## What you worked on\n- shop: checkout'; };
  const w = new Weekly(path.join(tmpDir('wk'), 'weekly.json'));
  const r = await w.generate(chatsIn(tmpDir('weekly2'), now), { now, provider: 'ollama', ollama: { url: 'http://127.0.0.1:11434', model: 'llama3.2', chat } });
  assert.equal(r.provider, 'ollama');
  assert.equal(r.model, 'llama3.2');
  assert.equal(calls[0].messages[0].role, 'system');
  assert.match(calls[0].messages[1].content, /3 chats in 2 folders/);
  assert.deepEqual(w.latest(), r);
  await assert.rejects(w.generate([], { provider: 'ollama', ollama: { model: 'm', chat } }), /No Claude Code chats/);
  await assert.rejects(w.generate(chatsIn(tmpDir('weekly3'), now), { now, provider: 'ollama', ollama: { model: '' } }), /ollama pull/);
});

test('the Anthropic API is called through the SDK with the current model, low effort and fallbacks', async () => {
  const Anthropic = require('@anthropic-ai/sdk');
  const now = Date.now();
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: ANTHROPIC_MODEL, stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '## Main tasks\n- Checkout' }], usage: { input_tokens: 10, output_tokens: 5 } }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const w = new Weekly(path.join(tmpDir('wk2'), 'weekly.json'));
  const r = await w.generate(chatsIn(tmpDir('weekly4'), now), {
    now, provider: 'anthropic', anthropic: { key: 'sk-ant-api-test', makeClient: (key) => new Anthropic({ apiKey: key, fetch, maxRetries: 0 }) },
  });
  assert.equal(r.text, '## Main tasks\n- Checkout');
  assert.equal(r.provider, 'anthropic');
  const { url, headers, body } = sent[0];
  assert.match(url, /\/v1\/messages/);
  assert.match(headers.get('anthropic-beta') || '', /server-side-fallback-2026-07-01/);
  assert.equal(body.model, CURRENT_MODELS.opus);
  assert.equal(body.fallbacks, 'default');
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.thinking, undefined, 'thinking stays at its default (adaptive)');
  await assert.rejects(w.generate(chatsIn(tmpDir('weekly5'), now), { now, provider: 'anthropic', anthropic: { key: null } }), /API key/);
});

test('a refusal is reported instead of saved', async () => {
  const now = Date.now();
  const makeClient = () => ({ beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } });
  const w = new Weekly(path.join(tmpDir('wk3'), 'weekly.json'));
  await assert.rejects(w.generate(chatsIn(tmpDir('weekly6'), now), { now, provider: 'anthropic', anthropic: { key: 'k', makeClient } }), /declined/);
  assert.equal(w.latest(), null);
});
