'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { Store } = require('../src/core/store');
const { AccountMonitor } = require('../src/core/monitor');
const { tmpDir, write } = require('./helpers');

const nextTurn = () => new Promise((r) => setImmediate(r));

function setup(t) {
  const configDir = tmpDir('monitor');
  write(path.join(configDir, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 24 * 3600 * 1000 },
  }));
  const store = new Store(tmpDir('monitor-data'));
  const account = store.add({ configDir });
  t.after(() => clearTimeout(store.saveTimer));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    await nextTurn();
    return new Response(JSON.stringify({ five_hour: { utilization: 10 } }));
  });
  return { store, account, fetch, monitor: new AccountMonitor(account, store) };
}

test('a running monitor caches the usage and keeps polling', async (t) => {
  const { store, account, fetch, monitor } = setup(t);
  await monitor.poll();
  assert.equal(store.getCache(account.id).usage.session.percent, 10);
  const calls = fetch.mock.callCount();
  t.mock.timers.tick(10 * 60 * 1000);
  await nextTurn();
  assert.ok(fetch.mock.callCount() > calls);
  monitor.stop();
});

test('stopping during a poll ends polling and leaves no cache for a removed account', async (t) => {
  const { store, account, fetch, monitor } = setup(t);
  const poll = monitor.poll();
  monitor.stop();
  store.remove(account.id);
  await poll;
  assert.deepEqual(store.getCache(account.id), {});
  const calls = fetch.mock.callCount();
  t.mock.timers.tick(10 * 60 * 1000);
  await nextTurn();
  assert.equal(fetch.mock.callCount(), calls);
});

test('an idle transcript scan does not ask the window to redraw', async (t) => {
  const { monitor } = setup(t);
  const changes = [];
  monitor.on('change', () => changes.push(1));
  monitor.onLocal({ changed: false, fromWatch: false }); // first result is always shown
  monitor.onLocal({ changed: false, fromWatch: false });
  monitor.onLocal({ changed: false, fromWatch: true });
  assert.equal(changes.length, 1);
  monitor.onLocal({ changed: true, fromWatch: false });
  assert.equal(changes.length, 2);
  monitor.stop();
});
