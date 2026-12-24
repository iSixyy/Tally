'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Secrets } = require('../src/core/secrets');
const { Spend, anthropicSpend, openaiSpend, openrouterSpend, utcMidnight, utcMonthStart } = require('../src/core/apispend');
const { tmpDir } = require('./helpers');

// A stand-in for Electron's safeStorage: reversible, but never the plain text.
const fakeSafe = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from([...Buffer.from(s, 'utf8')].map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString('utf8'),
});

test('keys are stored encrypted, never shown back, and refused without secure storage', () => {
  const file = path.join(tmpDir('secrets'), 'hub-secrets.json');
  const s = new Secrets(file, fakeSafe());
  s.set('openrouter', ' sk-or-test-123 ');
  assert.equal(s.get('openrouter'), 'sk-or-test-123');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-or-test-123'), 'not in plain text');
  assert.deepEqual(s.status(), { 'anthropic-admin': false, 'anthropic-api': false, 'openai-admin': false, openrouter: true });
  assert.throws(() => s.set('github', 'x'), /Unknown key/);
  assert.throws(() => s.set('openrouter', 'has spaces in it'), /API key/);
  s.delete('openrouter');
  assert.equal(s.get('openrouter'), null);
  assert.throws(() => new Secrets(file, fakeSafe(false)).set('openrouter', 'k'), /Secure storage/);
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('OpenAI: sums daily cost buckets across pages, today in UTC', async () => {
  const now = Date.UTC(2026, 11, 24, 15);
  const today = utcMidnight(now) / 1000;
  const urls = [];
  const fetch = async (url, opts) => {
    urls.push(url);
    assert.equal(opts.headers.Authorization, 'Bearer sk-admin');
    if (!url.includes('page=')) return json({ data: [{ start_time: today - 86400, results: [{ amount: { value: 1.25 } }, { amount: { value: 0.5 } }] }], has_more: true, next_page: 'p2' });
    return json({ data: [{ start_time: today, results: [{ amount: { value: 2.004 } }] }], has_more: false });
  };
  const r = await openaiSpend('sk-admin', { now, fetch });
  assert.equal(r.month, 3.75);
  assert.equal(r.today, 2);
  assert.match(urls[0], /start_time=\d+&bucket_width=1d/);
  assert.equal(Number(new URL(urls[0]).searchParams.get('start_time')), utcMonthStart(now) / 1000);
});

test('OpenRouter: reads the key usage for today and this month', async () => {
  const fetch = async () => json({ data: { usage: 40, usage_daily: 1.234, usage_monthly: 12.5, limit_remaining: 87.5 } });
  const r = await openrouterSpend('sk-or', { fetch });
  assert.deepEqual({ today: r.today, month: r.month, left: r.limitRemaining }, { today: 1.23, month: 12.5, left: 87.5 });
});

test('Anthropic: cost analytics in cents, month and today, through the SDK client', async () => {
  const now = Date.UTC(2026, 11, 24, 15);
  const calls = [];
  const makeClient = (key) => ({
    beta: { organization: { analytics: { cost: { list: async (params) => {
      calls.push({ key, params });
      const month = params.starting_at === new Date(utcMonthStart(now)).toISOString();
      return { data: [{ cost: { amount: month ? '12345.6' : '250', currency: 'USD' } }], data_refreshed_at: '2026-12-24T10:00:00Z' };
    } } } } },
  });
  const r = await anthropicSpend('sk-ant-admin-x', { now, makeClient });
  assert.equal(r.month, 123.46);
  assert.equal(r.today, 2.5);
  assert.equal(r.dataUntil, '2026-12-24T10:00:00Z');
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.key === 'sk-ant-admin-x' && !('time_bucket_width' in c.params)));
});

test('a rejected key becomes a clear message and does not stop the other providers', async () => {
  const s = new Secrets(path.join(tmpDir('spend'), 's.json'), fakeSafe());
  s.set('openai-admin', 'bad');
  s.set('openrouter', 'good');
  const fetch = async (url) => (url.includes('openai') ? json({ error: 'nope' }, 401) : json({ data: { usage_daily: 1, usage_monthly: 2 } }));
  const spend = new Spend(s, { deps: { fetch } });
  const list = await spend.get();
  const by = Object.fromEntries(list.map((p) => [p.id, p]));
  assert.equal(by.anthropic.connected, false);
  assert.match(by.openai.error, /admin key/);
  assert.equal(by.openrouter.month, 2);
  assert.equal(await spend.get(), list, 'cached until forced');
  assert.notEqual(await spend.get(true), list);
});

test('the real SDK call goes to the cost analytics endpoint with the beta header', async () => {
  const Anthropic = require('@anthropic-ai/sdk');
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url: String(url), headers: new Headers(init.headers) });
    return json({ data: [{ cost: { amount: '100' } }], has_more: false, next_page: null, data_refreshed_at: null });
  };
  const makeClient = (key) => new Anthropic({ apiKey: key, fetch, maxRetries: 0 });
  const r = await anthropicSpend('sk-ant-admin-test', { makeClient });
  assert.equal(r.month, 1);
  assert.equal(seen.length, 2);
  assert.match(seen[0].url, /\/v1\/organizations\/analytics\/cost\?/);
  const auth = seen[0].headers.get('x-api-key') || (seen[0].headers.get('authorization') || '').replace(/^Bearer /, '');
  assert.equal(auth, 'sk-ant-admin-test');
  assert.match(seen[0].headers.get('anthropic-beta') || '', /analytics-usage-cost/);
});
