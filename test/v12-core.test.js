'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tmpDir, write } = require('./helpers');
const pricing = require('../src/core/pricing');
const { LimitsHistory, compact } = require('../src/core/limitsHistory');
const { forecast, accountForecasts, shouldWarn } = require('../src/core/forecast');
const updater = require('../src/core/updater');
const modelSwitch = require('../src/core/modelSwitch');
const { validTelegram, validDiscord, sendAll, secretBox } = require('../src/core/notifiers');
const { Extras } = require('../src/core/extras');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const usage = (s, w, extra = []) => {
  const session = { kind: 'session', group: 'session', label: 'Current session', percent: s, resetsAt: new Date(Date.now() + 3 * HOUR).toISOString() };
  const weekly = { kind: 'weekly_all', group: 'weekly', label: 'Weekly · All models', percent: w, resetsAt: new Date(Date.now() + 3 * 24 * HOUR).toISOString() };
  return { session, weekly, limits: [session, weekly, ...extra] };
};

// ---------- pricing ----------
test('prices each model by its own row and unknown versions like the family\'s newest', () => {
  assert.equal(pricing.priceFor('claude-opus-5-5').input, 4);
  assert.equal(pricing.priceFor('claude-opus-5-6').input, 4, 'not priced as Opus 5');
  assert.equal(pricing.priceFor('claude-sonnet-5-6').cacheRead, 0.1);
  assert.equal(pricing.priceFor('claude-opus-5').input, 5, 'opus-5 is not mistaken for opus-5-5');
  assert.equal(pricing.priceFor('claude-sonnet-4-6').output, 15);
  assert.equal(pricing.priceFor('claude-opus-4-1-20250805').input, 4, 'old opus falls back to the newest opus');
  assert.equal(pricing.priceFor('<synthetic>'), null);
  const p = pricing.priceFor('claude-opus-5-5');
  assert.equal(p.cacheWrite, 5);
  assert.equal(p.cacheRead, 0.2);
  assert.equal(pricing.priceFor('claude-opus-4-8').cacheRead, 0.5, 'standard 0.1x when no published rate');
});

test('costs a record and sums records per window', () => {
  const r = { model: 'claude-sonnet-5-5', input: 1e6, output: 1e6, cacheWrite: 1e6, cacheRead: 1e6, t: 100 };
  assert.equal(pricing.recordCost(r), 2 + 10 + 2.5 + 0.1);
  const c = pricing.costsSince([r, { ...r, t: 50 }], { today: 60, week: 0 });
  assert.ok(Math.abs(c.today - 14.6) < 1e-9);
  assert.ok(Math.abs(c.week - 29.2) < 1e-9);
});

// ---------- limits history ----------
test('keeps compact readings, merges close ones and survives a restart', () => {
  const ud = tmpDir('hist');
  const h = new LimitsHistory(ud);
  const opus = { kind: 'weekly_opus', group: 'weekly', label: 'Weekly · Opus', percent: 12.34 };
  assert.deepEqual(Object.keys(compact(usage(10, 20, [opus])).m), ['Weekly · Opus']);
  const t0 = Date.now() - HOUR;
  h.add('a', usage(10, 20, [opus]), t0);
  h.add('a', usage(11, 20), t0 + 60 * 1000); // within 4 min: replaces
  h.add('a', usage(15, 21), t0 + 10 * MIN);
  assert.equal(h.points('a').length, 2);
  assert.deepEqual(h.series('a', 's').map((p) => p.v), [11, 15]);
  h.flush();
  assert.equal(new LimitsHistory(ud).points('a').length, 2);
  const b = h.buckets('a', t0, t0 + HOUR, 6);
  assert.equal(b.length, 6);
  assert.equal(b[0].s, 11);
  assert.equal(b[1].s, 15);
});

test('drops readings older than 60 days', () => {
  const h = new LimitsHistory(tmpDir('hist-old'));
  h.add('a', usage(1, 1), Date.now() - 61 * 24 * HOUR);
  h.add('a', usage(2, 2), Date.now());
  assert.equal(h.points('a').length, 1);
});

// ---------- forecast ----------
test('estimates when a rising limit reaches the target', () => {
  const now = Date.now();
  const pts = [{ t: now - 60 * MIN, v: 20 }, { t: now - 30 * MIN, v: 30 }, { t: now, v: 40 }];
  const f = forecast(pts, { kind: 'session', current: 40, resetsAt: now + 4 * HOUR, target: 80, now });
  assert.ok(Math.abs(f.eta - (now + 2 * HOUR)) < 1000, '20%/h from 40% reaches 80% in 2 h');
  assert.equal(f.beforeReset, true);
  assert.ok(shouldWarn({ ...f, eta: now + 30 * MIN }, 'session', now));
  assert.ok(!shouldWarn(f, 'session', now), 'two hours away is not yet worth a warning');
});

test('no forecast without a rising pace or enough data, and "won\'t reach" before reset', () => {
  const now = Date.now();
  assert.equal(forecast([{ t: now, v: 10 }], { kind: 'session', current: 10, resetsAt: now + HOUR, target: 80, now }), null);
  const flat = [{ t: now - 40 * MIN, v: 30 }, { t: now, v: 30 }];
  assert.equal(forecast(flat, { kind: 'session', current: 30, resetsAt: now + HOUR, target: 80, now }), null);
  const slow = [{ t: now - 60 * MIN, v: 10 }, { t: now, v: 11 }];
  assert.equal(forecast(slow, { kind: 'session', current: 11, resetsAt: now + HOUR, target: 80, now }).beforeReset, false);
  assert.equal(forecast([], { kind: 'weekly', current: 90, resetsAt: now + HOUR, target: 80, now }).already, true);
});

test('account forecasts read the history of each limit', () => {
  const h = new LimitsHistory(tmpDir('fc'));
  const now = Date.now();
  h.add('a', usage(10, 30), now - 60 * MIN);
  h.add('a', usage(25, 30), now);
  const f = accountForecasts(h, 'a', usage(25, 30), 80, now);
  assert.ok(f.session && f.session.eta > now);
  assert.equal(f.weekly, undefined, 'weekly needs an hour of rising data');
});

// ---------- updater ----------
const release = (tag, names) => ({
  tag_name: tag,
  html_url: 'https://github.com/iSixyy/Tally/releases/tag/' + tag,
  assets: names.map((n) => ({ name: n, size: 10, browser_download_url: `https://github.com/iSixyy/Tally/releases/download/${tag}/${n}` })),
});

test('compares versions and parses checksums', () => {
  assert.equal(updater.compareVersions('v1.2.0', '1.1.9'), 1);
  assert.equal(updater.compareVersions('1.1.0', '1.1.0'), 0);
  assert.equal(updater.compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(updater.compareVersions('nope', '1.0.0'), 0);
  const h = 'a'.repeat(64);
  assert.deepEqual(updater.parseSums(`${h}  Tally.exe\r\n${'b'.repeat(64)} *Tally-Setup-1.2.0.exe\n`), { 'Tally.exe': h, 'Tally-Setup-1.2.0.exe': 'b'.repeat(64) });
});

test('picks the installer or Tally.exe and only files of the Tally release', () => {
  const r = release('v1.2.0', ['Tally-Setup-1.2.0.exe', 'Tally.exe', 'SHA256SUMS.txt']);
  assert.equal(updater.pickAssets(r, false).target.name, 'Tally-Setup-1.2.0.exe');
  assert.equal(updater.pickAssets(r, true).target.name, 'Tally.exe');
  const evil = release('v1.2.0', ['Tally-Setup-1.2.0.exe', 'SHA256SUMS.txt']);
  evil.assets[0].browser_download_url = 'https://evil.example/Tally-Setup-1.2.0.exe';
  assert.equal(updater.pickAssets(evil, false), null);
});

test('checks the latest release', async () => {
  const r = release('v1.2.0', ['Tally-Setup-1.2.0.exe', 'Tally.exe', 'SHA256SUMS.txt']);
  const fetchImpl = async () => new Response(JSON.stringify(r));
  const info = await updater.checkLatest('1.1.0', { fetchImpl });
  assert.equal(info.upToDate, false);
  assert.equal(info.version, '1.2.0');
  assert.equal((await updater.checkLatest('1.2.0', { fetchImpl })).upToDate, true);
  await assert.rejects(updater.checkLatest('1.1.0', { fetchImpl: async () => new Response('x', { status: 500 }) }));
});

test('keeps a download only when its hash matches the published checksum', async () => {
  const body = Buffer.from('installer bytes');
  const good = crypto.createHash('sha256').update(body).digest('hex');
  const info = { file: { name: 'Tally-Setup-1.2.0.exe', url: 'https://x/file' }, sumsUrl: 'https://x/sums' };
  const fetchWith = (sum) => async (url) => (url.endsWith('sums') ? new Response(`${sum}  Tally-Setup-1.2.0.exe\n`) : new Response(body));
  const dir = tmpDir('upd');
  let progress = 0;
  const file = await updater.downloadVerified(info, dir, { fetchImpl: fetchWith(good), onProgress: (b) => { progress = b; } });
  assert.equal(fs.readFileSync(file, 'utf8'), 'installer bytes');
  assert.equal(progress, body.length);
  const dir2 = tmpDir('upd-bad');
  await assert.rejects(updater.downloadVerified(info, dir2, { fetchImpl: fetchWith('c'.repeat(64)) }), /does not match/);
  assert.equal(fs.existsSync(path.join(dir2, 'Tally-Setup-1.2.0.exe')), false, 'a bad download is deleted');
});

// ---------- model switch ----------
test('switches to Sonnet past the threshold and back after the weekly reset', () => {
  const dir = tmpDir('ms');
  const file = modelSwitch.settingsPath(dir);
  write(file, JSON.stringify({ model: 'opus', theme: 'dark' }));
  const opus = { kind: 'weekly_opus', group: 'weekly', label: 'Weekly · Opus', percent: 90, resetsAt: new Date(Date.now() + HOUR).toISOString() };
  const u = usage(10, 40, [opus]);
  const cfg = { enabled: true, threshold: 85 };
  const d = modelSwitch.decide(u, cfg, null);
  assert.equal(d.action, 'switch');
  assert.equal(d.limit.label, 'Weekly · Opus', 'the top-model limit drives it, not the all-models one');
  const st = modelSwitch.applySwitch(dir, d.limit);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { model: 'sonnet', theme: 'dark' });
  assert.ok(fs.existsSync(file + '.tally-backup'));
  assert.equal(modelSwitch.decide(u, cfg, st), null, 'stays switched until the reset');
  assert.equal(modelSwitch.decide(u, cfg, st, Date.now() + 2 * HOUR).action, 'restore');
  assert.equal(modelSwitch.applyRestore(dir, st), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { model: 'opus', theme: 'dark' });
});

test('model switch leaves user choices alone', () => {
  const dir = tmpDir('ms2');
  const file = modelSwitch.settingsPath(dir);
  const limit = { label: 'Weekly · All models', percent: 99, resetsAt: new Date(Date.now() + HOUR).toISOString() };
  // no settings.json, no model key: restore removes the key again
  const st = modelSwitch.applySwitch(dir, limit);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).model, 'sonnet');
  modelSwitch.applyRestore(dir, st);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {});
  // the user picked another model meanwhile: not restored over it
  const st2 = modelSwitch.applySwitch(dir, limit);
  write(file, JSON.stringify({ model: 'haiku' }));
  assert.equal(modelSwitch.applyRestore(dir, st2), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).model, 'haiku');
  // already on a light model: nothing written
  const st3 = modelSwitch.applySwitch(dir, limit);
  assert.equal(st3.wrote, false);
  // damaged settings.json is never overwritten
  write(file, '{oops');
  assert.throws(() => modelSwitch.applySwitch(dir, limit));
  assert.equal(fs.readFileSync(file, 'utf8'), '{oops');
  // turned off while active: restore
  assert.equal(modelSwitch.decide(usage(1, 1), { enabled: false }, { active: true }).action, 'restore');
  assert.equal(modelSwitch.decide(usage(1, 90), { enabled: true, threshold: 85 }, null).action, 'switch', 'all-models weekly when no model limit');
});

// ---------- notifiers ----------
test('validates channels and sends to each without leaking secrets in errors', async () => {
  assert.ok(validTelegram('123456:' + 'a'.repeat(30), '-1001234'));
  assert.ok(!validTelegram('nope', '1'));
  assert.ok(validDiscord('https://discord.com/api/webhooks/123/abc_DEF-9'));
  assert.ok(!validDiscord('https://evil.example/api/webhooks/1/x'));
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push([url, JSON.parse(opts.body)]); return url.includes('discord') ? new Response('', { status: 500 }) : new Response('{}'); };
  const token = '123456:' + 'S'.repeat(30);
  const res = await sendAll('hello', { telegramToken: token, telegramChatId: '42', discordWebhook: 'https://discord.com/api/webhooks/1/x' }, fetchImpl);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].chat_id, '42');
  assert.deepEqual(res.map((r) => r.ok), [true, false]);
  assert.ok(!JSON.stringify(res).includes('SSSS'), 'no token in results');
});

test('secrets are sealed with safeStorage and refused without it', () => {
  const fake = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('enc:' + s), decryptString: (b) => b.toString().slice(4) };
  const box = secretBox(fake);
  const sealed = box.seal('top-secret');
  assert.ok(!Buffer.from(sealed, 'base64').toString().startsWith('top'), 'stored text is not the secret');
  assert.equal(box.open(sealed), 'top-secret');
  assert.throws(() => secretBox({ isEncryptionAvailable: () => false }).seal('x'));
});

// ---------- extras store ----------
test('stores project accounts with parent-folder lookup and per-account switch config', () => {
  const ud = tmpDir('extras');
  const x = new Extras(ud);
  const root = path.join(ud, 'Work');
  x.setProject(root, 'acc1');
  assert.equal(x.projectFor(path.join(root, 'sub', 'deep')).accountId, 'acc1');
  assert.equal(x.projectFor(path.join(ud, 'Other')), null);
  assert.deepEqual(x.setSwitchConfig('acc1', { enabled: true, threshold: 200 }), { enabled: true, threshold: 99 });
  x.updateSettings({ quickShortcut: 'evil', forecastAlerts: false });
  assert.equal(x.settings.quickShortcut, '');
  x.flush();
  const y = new Extras(ud);
  assert.equal(y.projects().length, 1);
  assert.equal(y.settings.forecastAlerts, false);
  y.forgetAccount('acc1');
  assert.equal(y.projects().length, 0);
});
