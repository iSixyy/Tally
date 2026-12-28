'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { Store } = require('../src/core/store');
const { AccountMonitor } = require('../src/core/monitor');
const { tmpDir, write } = require('./helpers');

function setup(t) {
  const configDir = tmpDir('switch');
  // who: { accountUuid, organizationUuid }, which older versions of Claude Code do not write.
  const signIn = (accessToken, who) => write(path.join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: 'r', expiresAt: Date.now() + 24 * 3600 * 1000, ...who } }));
  const store = new Store(tmpDir('switch-data'));
  const account = store.add({ configDir });
  const opened = [];
  const open = () => { const m = new AccountMonitor(account, store); opened.push(m); return m; };
  const monitor = open();
  t.after(() => { opened.forEach((m) => m.stop()); clearTimeout(store.saveTimer); });
  const reply = { status: 200 };
  // Tokens are "<who><number>", and B has used more than A.
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const who = headers.Authorization.slice('Bearer '.length)[0];
    return new Response(JSON.stringify(String(url).includes('profile') ? { account: { uuid: who, email: who + '@example.com' } } : { five_hour: { utilization: who === 'A' ? 10 : 60 } }), reply);
  });
  return { signIn, monitor, open, reply, asked: () => fetch.mock.callCount(), profiles: () => fetch.mock.calls.filter((c) => String(c.arguments[0]).includes('profile')).length };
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

const A = { accountUuid: 'a', organizationUuid: 'home' };
const B = { accountUuid: 'b', organizationUuid: 'home' };

// What Tally shows when it opens again, before and after the first answer.
async function reopen(open) {
  const m = open();
  const before = m.profile && m.profile.email;
  const answer = new Promise((resolve) => { m.once('change', resolve); });
  m.resume();
  await answer;
  return { before, after: m.profile && m.profile.email, usage: m.usage && m.usage.session.percent, monitor: m };
}

test('signing in as someone else while Tally is closed shows nothing of the one before', async (t) => {
  const { signIn, monitor, open } = setup(t);
  signIn('A1', A);
  await monitor.poll();
  signIn('B1', B);
  const { before, after, usage } = await reopen(open);
  assert.deepEqual([before, after, usage], [null, 'B@example.com', 60]);
});

test('the same person with a renewed sign-in keeps what is saved, and nothing is asked for', async (t) => {
  const { signIn, monitor, open, asked } = setup(t);
  signIn('A1', A);
  await monitor.poll();
  const calls = asked();
  signIn('A2', A);
  const { before, after, usage } = await reopen(open);
  assert.deepEqual([before, after, usage], ['A@example.com', 'A@example.com', 10]);
  assert.equal(asked(), calls);
});

test('another organization of the same person is another plan', async (t) => {
  const { signIn, monitor, open, profiles } = setup(t);
  signIn('A1', A);
  await monitor.poll();
  signIn('A2', { ...A, organizationUuid: 'work' });
  assert.equal((await reopen(open)).before, null);
  assert.equal(profiles(), 2);
});

test('a sign-in that does not say whose it is counts as new when it changes', async (t) => {
  const { signIn, monitor, open } = setup(t);
  signIn('A1');
  await monitor.poll();
  assert.equal((await reopen(open)).before, 'A@example.com');
  signIn('B1');
  const { before, after } = await reopen(open);
  assert.deepEqual([before, after], [null, 'B@example.com']);
});

test('the wait that the service gave to one person is not for the next one', async (t) => {
  const { signIn, monitor, open, reply, asked } = setup(t);
  signIn('A1', A);
  await monitor.poll();
  reply.status = 429;
  await monitor.poll();
  assert.ok(monitor.waitLeft() > 0);
  const calls = asked();
  assert.equal((await reopen(open)).monitor.status, 'error', 'it still holds for the same one');
  assert.equal(asked(), calls);

  signIn('B1', B);
  const refused = await reopen(open);
  assert.deepEqual([asked(), refused.before, refused.after], [calls + 1, null, null], 'and what is saved is not from either of them');
  assert.ok(refused.monitor.waitLeft() > 0);
  assert.equal((await reopen(open)).monitor.status, 'error');
  assert.equal(asked(), calls + 1, 'the new one waits too');

  reply.status = 200;
  signIn('A2', A);
  assert.equal((await reopen(open)).after, 'A@example.com');
});

test('no part of the sign-in is saved', async (t) => {
  const { signIn, monitor } = setup(t);
  signIn('A-secret-token-1');
  await monitor.poll();
  assert.doesNotMatch(JSON.stringify(monitor.store.data), /secret/);
});

test('a sign-in file that is damaged does not stop Tally from opening', (t) => {
  const { signIn, open } = setup(t);
  for (const token of [5, {}, '', null]) {
    signIn(token);
    assert.doesNotThrow(open, `token ${JSON.stringify(token)}`);
  }
});
