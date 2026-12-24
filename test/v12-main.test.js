'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { tmpDir, write } = require('./helpers');
const { createV12 } = require('../src/v12');

const HOUR = 3600 * 1000;

function fakeElectron(userData) {
  const handlers = {};
  const sent = [];
  const notes = [];
  return {
    handlers,
    sent,
    notes,
    app: { getPath: (k) => (k === 'temp' ? userData : userData), getVersion: () => '1.1.0', isPackaged: false, quit() {} },
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    dialog: { showOpenDialog: async () => ({ canceled: true }) },
    shell: { openExternal() {}, showItemInFolder() {} },
    globalShortcut: { register: () => true, unregister() {} },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('enc:' + s), decryptString: (b) => b.toString().slice(4) },
    send: (ch, payload) => sent.push([ch, payload]),
    notify: (title, body) => notes.push([title, body]),
  };
}

function monitorFor(acc, usage) {
  const mon = new EventEmitter();
  mon.account = acc;
  mon.usage = usage;
  mon.status = 'ok';
  mon.sharedWith = 1;
  mon.local_ = { version: 1, records: new Map([['a', { t: Date.now(), model: 'claude-opus-5-5', input: 1e6, output: 0, cacheWrite: 0, cacheRead: 0 }]]) };
  mon.windowStarts = () => ({});
  return mon;
}

const usageWith = (opusPct) => {
  const session = { kind: 'session', group: 'session', label: 'Current session', percent: 20, resetsAt: new Date(Date.now() + 2 * HOUR).toISOString() };
  const weekly = { kind: 'weekly_all', group: 'weekly', label: 'Weekly · All models', percent: 30, resetsAt: new Date(Date.now() + 48 * HOUR).toISOString() };
  const opus = { kind: 'weekly_opus', group: 'weekly', label: 'Weekly · Opus', percent: opusPct, resetsAt: weekly.resetsAt };
  return { session, weekly, limits: [session, weekly, opus] };
};

function setup(t) {
  const ud = tmpDir('v12main');
  const e = fakeElectron(ud);
  const accA = { id: 'A', label: 'Work', configDir: path.join(ud, 'a') };
  const accB = { id: 'B', label: 'Home', configDir: path.join(ud, 'b') };
  write(path.join(accA.configDir, 'settings.json'), JSON.stringify({ model: 'opus' }));
  write(path.join(accB.configDir, 'settings.json'), JSON.stringify({ model: 'opus' }));
  const store = { settings: { warnAt: 80, notify: true }, accounts: [accA, accB], find: (id) => [accA, accB].find((a) => a.id === id) };
  const monitors = new Map();
  const v12 = createV12({ ...e, store, monitors, showWindow() {}, openTerminal: (...args) => e.sent.push(['terminal', args]) });
  v12.start();
  t.after(() => v12.stop());
  return { e, v12, store, monitors, accA, accB, ud };
}

test('a usage reading feeds history, cost and the model switch of that account only', async (t) => {
  const { e, v12, monitors, accA, accB } = setup(t);
  const monA = monitorFor(accA, usageWith(10));
  monitors.set('A', monA);
  monitors.set('B', monitorFor(accB, usageWith(10)));
  v12.onMonitor(accA, monA);
  await e.handlers['x:switch-config']({}, { accountId: 'A', enabled: true, threshold: 85 });
  monA.usage = usageWith(90);
  monA.emit('usage', monA.usage);
  const s = v12.state();
  assert.equal(s.accounts.A.cost.week, 4, '1M Opus 5.5 input tokens = $4');
  assert.equal(s.accounts.A.history.filter((p) => p.s != null).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(accA.configDir, 'settings.json'), 'utf8')).model, 'sonnet');
  assert.equal(JSON.parse(fs.readFileSync(path.join(accB.configDir, 'settings.json'), 'utf8')).model, 'opus', 'other accounts are never touched');
  assert.ok(s.modelSwitch.A.state.active);
  assert.ok(e.notes.some(([title]) => /Switched to Sonnet/.test(title)));
});

test('removing an account restores its model and forgets its data', async (t) => {
  const { e, v12, monitors, accA } = setup(t);
  const monA = monitorFor(accA, usageWith(95));
  monitors.set('A', monA);
  v12.onMonitor(accA, monA);
  await e.handlers['x:switch-config']({}, { accountId: 'A', enabled: true, threshold: 85 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(accA.configDir, 'settings.json'), 'utf8')).model, 'sonnet');
  v12.onAccountRemoved('A');
  assert.equal(JSON.parse(fs.readFileSync(path.join(accA.configDir, 'settings.json'), 'utf8')).model, 'opus');
  assert.equal(v12.state().accounts.A, undefined);
});

test('secrets are stored sealed and never sent to the window', async (t) => {
  const { e, v12, ud } = setup(t);
  const token = '123456:' + 'Z'.repeat(30);
  assert.equal((await e.handlers['x:secret']({}, { name: 'telegramToken', value: 'bad' })).ok, false);
  const r = await e.handlers['x:secret']({}, { name: 'telegramToken', value: token });
  assert.equal(r.ok, true);
  assert.equal(r.state.settings.telegramConfigured, true);
  assert.ok(!JSON.stringify(v12.state()).includes('ZZZZ'), 'no token in the window state');
  v12.stop();
  const file = fs.readFileSync(path.join(ud, 'tally-extras.json'), 'utf8');
  assert.ok(!file.includes('ZZZZ'), 'no plain token on disk');
});

test('project folders open with their account, and the tray lists them', async (t) => {
  const { e, v12, ud } = setup(t);
  const folder = path.join(ud, 'proj');
  fs.mkdirSync(folder, { recursive: true });
  assert.equal((await e.handlers['x:project-set']({}, { folder, accountId: 'nope' })).ok, false);
  await e.handlers['x:project-set']({}, { folder, accountId: 'B' });
  const r = await e.handlers['x:open-project']({}, { folder: path.join(folder, 'sub'), mode: 'continue' });
  assert.equal(r.ok, true);
  const [, [acc, cmd, cwd]] = e.sent.find(([ch]) => ch === 'terminal');
  assert.equal(acc.id, 'B');
  assert.equal(cmd, 'claude --continue');
  assert.equal(cwd, folder);
  const items = v12.trayItems();
  assert.equal(items[0].submenu.length, 2);
  assert.equal(items[1].label, 'Projects');
});

test('updates are not installed from a development build', async (t) => {
  const { e } = setup(t);
  assert.equal((await e.handlers['x:update-install']()).ok, false);
});
