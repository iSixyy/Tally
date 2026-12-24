'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { Store } = require('../src/core/store');
const { AccountMonitor } = require('../src/core/monitor');
const { tmpDir, write } = require('./helpers');

function setup(t) {
  const configDir = tmpDir('switch');
  const signIn = (accessToken) => write(path.join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: 'r', expiresAt: Date.now() + 24 * 3600 * 1000 } }));
  const store = new Store(tmpDir('switch-data'));
  const monitor = new AccountMonitor(store.add({ configDir }), store);
  t.after(() => { monitor.stop(); clearTimeout(store.saveTimer); });
  // Tokens are "<who><number>", and B has used more than A.
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const who = headers.Authorization.slice('Bearer '.length)[0];
    return new Response(JSON.stringify(String(url).includes('profile') ? { account: { uuid: who, email: who + '@example.com' } } : { five_hour: { utilization: who === 'A' ? 10 : 60 } }));
  });
  return { signIn, monitor, profiles: () => fetch.mock.calls.filter((c) => String(c.arguments[0]).includes('profile')).length };
}

test('signing in as someone else shows their profile at the next check', async (t) => {
  const { signIn, monitor } = setup(t);
  signIn('A1');
  await monitor.poll();
  signIn('B1');
  await monitor.poll();
  assert.equal(monitor.profile.email, 'B@example.com');
  assert.equal(monitor.usage.session.percent, 60);
  assert.equal(monitor.lastIncrease, 0, 'the difference between two people is not activity');
});

test('the profile is not asked for again while the sign-in is the same', async (t) => {
  const { signIn, monitor, profiles } = setup(t);
  signIn('A1');
  await monitor.poll();
  await monitor.poll();
  assert.equal(profiles(), 1);
});
