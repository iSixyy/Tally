'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { tmpDir } = require('./helpers');
const { Savings, startSaving, countRequest, CEILING } = require('../src/core/chat/savings');
const { cacheSaving, recordCost } = require('../src/core/pricing');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is ${b}`);

test('every request after a compaction counts what was not re-read, never over the ceiling', () => {
  let r = countRequest(startSaving(null, 'compact', 100000), 20000);
  assert.deepEqual(r.avoided, { compact: 80000, branch: 0 });
  r = countRequest(r.saving, 30000);
  assert.equal(r.avoided.compact, 80000, 'the difference stays while the chat grows');
  assert.equal(countRequest(r.saving, 190000).avoided.compact, CEILING - 190000);
  assert.equal(countRequest(r.saving, 250000).avoided.compact, 0);
  r = countRequest(startSaving(r.saving, 'compact', 90000), 20000);
  assert.equal(r.avoided.compact, 150000, 'two compactions add up');
  assert.equal(countRequest(startSaving(null, 'branch', 5000), 9000).avoided.branch, 0, 'never negative');
});

test('savings are kept by day, with the cost of the summaries, and survive a restart', () => {
  const dir = tmpDir('sav');
  const s = new Savings(dir);
  assert.equal(s.request(null, { input: 5 }, 'claude-opus-5-5'), null);
  const next = s.request(startSaving(null, 'compact', 120000), { input: 10, cacheRead: 19990 }, 'claude-opus-5-5');
  assert.equal(next.compact, 100000);
  s.spent({ input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, 'claude-haiku-4-5');
  const { days, since } = new Savings(dir).summary();
  assert.equal(days.length, 7);
  assert.ok(since);
  assert.equal(days[6].compact, 100000);
  assert.ok(days[6].usd > 0);
  assert.equal(days[6].spentTokens, 1100);
  near(days[6].spentUsd, 0.0015);
  assert.equal(days[0].compact, 0);
  fs.writeFileSync(path.join(dir, 'savings.json'), 'broken');
  assert.equal(new Savings(dir).summary().since, null);
});

test('the cache saving takes off what writing to the cache costs', () => {
  const r = { model: 'claude-opus-4-8', input: 0, output: 0, cacheRead: 1e6, cacheWrite: 1e6 }; // $5 input
  near(cacheSaving(r), 4.5 - 1.25);
  near(cacheSaving({ ...r, cacheWrite1h: 1e6 }), 4.5 - 5);
  near(recordCost({ ...r, cacheWrite1h: 1e6 }), 0.5 + 10);
  assert.equal(cacheSaving({ model: 'llama', cacheRead: 1e6 }), 0, 'unknown prices are not guessed');
  near(recordCost(r) + cacheSaving(r), 10, 'together they are the price without a cache');
});

test('the panel adds up, labels the estimate and has an empty state', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'savings.js'), 'utf8');
  const UI = vm.runInNewContext(src + '\nSavingsUI;', { Fmt: { tokens: String, dayLabel: String }, tipHtml: (t, rows, foot) => JSON.stringify([t, rows, foot]), tipAttr: (x) => `data-tip='${x}'`, Date });
  const day = (date, cost, cacheSaved) => ({ date, cost, cacheSaved, cacheRead: 10 });
  const own = { since: Date.now(), days: [{ date: '2026-01-02', compact: 100, branch: 20, usd: 3, spentUsd: 1 }, { date: '2025-12-20', compact: 9, branch: 0, usd: 9, spentUsd: 0 }] };
  const s = UI.compute([{ days: [day('2026-01-01', 1, 4), day('2026-01-02', 1, 2)] }, { days: [day('2026-01-02', 2, 2)] }], own);
  assert.equal(s.cost, 4);
  assert.equal(s.cache, 8);
  assert.equal(s.tally, 2, 'less the summaries, and only the days on the chart');
  assert.equal(s.tokens, 120);
  assert.equal(s.without, 14);
  const html = UI.html(s, own.since);
  assert.match(html, /measured/);
  assert.match(html, /estimate/);
  assert.match(html, /71% less: \$4\.00 instead of \$14\.00/);
  assert.match(html, /not money back/);
  assert.match(UI.html(UI.compute([], null), null), /Savings appear here/);
  assert.match(UI.html(UI.compute([{ days: [day('2026-01-01', 2, -0.5)] }], null), null), /nothing yet: \$2\.00 used/);
  assert.equal(UI.money(-0.001), '$0.00');
});
