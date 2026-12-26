'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const path = require('path');
const { tmpDir } = require('./helpers');
const { APP_ID, Presence, activityFor, validAppId, pipePath, encode, decoder } = require('../src/core/discord');

const APP = '123456789012345678';
let n = 0;

// A Discord that answers the handshake and keeps what it receives.
async function fakeDiscord(t, { ready = true } = {}) {
  const pipe = process.platform === 'win32' ? `\\\\?\\pipe\\tally-test-${process.pid}-${n++}` : path.join(tmpDir('discord'), 'ipc');
  const got = [];
  const sockets = [];
  const server = net.createServer((s) => {
    const read = decoder();
    sockets.push(s);
    s.on('error', () => {});
    s.on('data', (d) => {
      for (const f of read(d)) {
        got.push(f);
        if (f.op === 0) s.write(ready ? encode(1, { cmd: 'DISPATCH', evt: 'READY', data: {} }) : encode(2, { code: 4000, message: 'Invalid Client ID' }));
      }
    });
  });
  await new Promise((r) => server.listen(pipe, r));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  return { pipe, got, sockets, activities: () => got.filter((f) => f.op === 1).map((f) => f.data.args.activity) };
}

async function until(pred) {
  for (let i = 0; i < 300; i++) { if (pred()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('timed out');
}

function presence(t, opts) {
  const p = new Presence({ appId: APP, tickMs: 15, ...opts });
  t.after(() => p.stop());
  return p;
}

test('frames survive being split and joined', () => {
  const read = decoder();
  const both = Buffer.concat([encode(1, { a: 'ñ' }), encode(3, { b: 2 })]);
  assert.deepEqual(read(both.subarray(0, 5)), []);
  assert.deepEqual(read(both.subarray(5)), [{ op: 1, data: { a: 'ñ' } }, { op: 3, data: { b: 2 } }]);
});

test('the activity says only whether Claude works and with which model', () => {
  const fixed = {
    details: 'Tally AI Account Manager',
    assets: { large_image: 'logo', large_text: 'I hate losing my tokens' },
    buttons: [
      { label: 'View on GitHub', url: 'https://github.com/iSixyy/tally' },
      { label: 'Support', url: 'https://discord.gg/w58phCWuZn' },
    ],
  };
  assert.deepEqual(activityFor({ working: 'Opus 5.6 (high)', visible: false }), { ...fixed, state: 'Working with Opus 5.6 (high)' });
  assert.deepEqual(activityFor({ working: null, visible: true }), { ...fixed, state: 'Idle' });
  assert.equal(activityFor({ working: null, visible: false }), null);
});

test('without a valid application ID it is unavailable and never connects', async (t) => {
  assert.ok(validAppId(APP_ID), 'the ID Tally ships');
  assert.ok(validAppId(APP) && !validAppId('') && !validAppId('abc'));
  const d = await fakeDiscord(t);
  const p = presence(t, { appId: '', pipes: [d.pipe], getState: () => ({ visible: true }) });
  p.setEnabled(true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(p.available, false);
  assert.equal(d.got.length, 0);
});

test('shakes hands, skips missing pipes, and sends only real changes', async (t) => {
  const d = await fakeDiscord(t);
  let state = { working: null, visible: true };
  const p = presence(t, { pipes: [`${d.pipe}-missing`, d.pipe], getState: () => state });
  p.setEnabled(true);
  await until(() => d.activities().length === 1);
  assert.deepEqual(d.got[0], { op: 0, data: { v: 1, client_id: APP } });
  assert.equal(d.activities()[0].state, 'Idle');
  assert.equal(typeof d.activities()[0].timestamps.start, 'number');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(d.activities().length, 1, 'the same state is not sent again');
  state = { working: 'Opus 5.6', visible: false };
  await until(() => d.activities().length === 2);
  assert.equal(d.activities()[1].state, 'Working with Opus 5.6');
  state = { working: null, visible: false };
  await until(() => d.activities().length === 3);
  assert.equal(d.activities()[2], null, 'cleared while Tally waits in the tray');
});

test('comes back after Discord restarts, and turning it off disconnects', async (t) => {
  const d = await fakeDiscord(t);
  const p = presence(t, { pipes: [d.pipe], getState: () => ({ visible: true }) });
  p.setEnabled(true);
  await until(() => d.activities().length === 1);
  d.sockets[0].destroy();
  await until(() => d.activities().length === 2);
  p.setEnabled(false);
  await until(() => d.sockets[1].destroyed);
  assert.equal(p.socket, null);
});

test('a refused application ID sends no activity', async (t) => {
  const d = await fakeDiscord(t, { ready: false });
  const p = presence(t, { pipes: [d.pipe], getState: () => ({ visible: true }) });
  p.setEnabled(true);
  await until(() => d.got.length >= 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(d.activities().length, 0);
});

test('pipes are named as Discord names them', () => {
  assert.equal(pipePath(0, 'win32'), '\\\\?\\pipe\\discord-ipc-0');
  assert.equal(pipePath(3, 'linux', { XDG_RUNTIME_DIR: '/run/u' }), path.join('/run/u', 'discord-ipc-3'));
});
