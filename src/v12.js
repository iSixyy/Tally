'use strict';
// Main-process side of the v1.2 features: limits history, pace forecast, API-equivalent cost,
// auto-updates, per-account model switch, project accounts / quick switch and phone alerts.
// main.js only calls the hooks this returns, so the features stay in their own files.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { LimitsHistory } = require('./core/limitsHistory');
const { accountForecasts, shouldWarn } = require('./core/forecast');
const pricing = require('./core/pricing');
const updater = require('./core/updater');
const modelSwitch = require('./core/modelSwitch');
const notifiers = require('./core/notifiers');
const { Extras } = require('./core/extras');
const { duration } = require('./core/duration');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const UPDATE_EVERY = 6 * HOUR;
const RELEASES = 'https://github.com/iSixyy/Tally/releases';

function createV12(ctx) {
  const { app, ipcMain, dialog, shell, globalShortcut, safeStorage, store, monitors, send, showWindow, openTerminal, notify } = ctx;
  const userData = app.getPath('userData');
  const extras = new Extras(userData);
  const history = new LimitsHistory(userData);
  const box = notifiers.secretBox(safeStorage);
  const forecastSeen = new Set();
  const perAccount = {}; // id -> { forecast, cost, history, switchError }
  const update = { status: 'idle', version: null, error: null, progress: 0, size: 0, info: null, path: null };
  const timers = [];
  let shortcut = '';
  let shortcutError = null;

  const warnAt = () => Number(store.settings.warnAt) || 80;
  const portableFile = () => process.env.PORTABLE_EXECUTABLE_FILE || null;
  const slot = (id) => perAccount[id] || (perAccount[id] = {});

  // ---------- state sent to the window ----------
  function state() {
    const s = extras.settings;
    return {
      version: app.getVersion(),
      pricesAsOf: pricing.PRICES_AS_OF,
      settings: {
        autoUpdate: s.autoUpdate,
        forecastAlerts: s.forecastAlerts,
        quickShortcut: s.quickShortcut,
        telegramChatId: s.telegramChatId,
        telegramConfigured: !!s.telegramToken,
        discordConfigured: !!s.discordWebhook,
        encryption: box.available(),
      },
      shortcutError,
      projects: extras.projects(),
      modelSwitch: Object.fromEntries(store.accounts.map((a) => [a.id, { ...extras.switchConfig(a.id), state: extras.switchState(a.id) }])),
      accounts: perAccount,
      update: { status: update.status, version: update.version, error: update.error, progress: update.progress, size: update.size, portable: !!portableFile(), path: update.path },
    };
  }

  let pushTimer = null;
  let lastPushed = '';
  function push() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const s = state();
      const json = JSON.stringify(s);
      if (json === lastPushed) return;
      lastPushed = json;
      send('x:state', s);
    }, 300);
  }

  // ---------- notifications (desktop + phone) ----------
  function phoneSecrets() {
    const s = extras.settings;
    return { telegramToken: box.open(s.telegramToken), telegramChatId: s.telegramChatId, discordWebhook: box.open(s.discordWebhook) };
  }

  function sendPhone(text) {
    const secrets = phoneSecrets();
    if (!(secrets.telegramToken && secrets.telegramChatId) && !secrets.discordWebhook) return Promise.resolve([]);
    return notifiers.sendAll(text, secrets).catch(() => []);
  }

  function alert(title, body) {
    notify(title, body);
    sendPhone(`Tally · ${title}\n${body}`);
  }

  const timeOf = (ms) => new Date(ms).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

  // ---------- limits history + forecast ----------
  function refreshForecast(acc) {
    const mon = monitors.get(acc.id);
    if (!mon || !mon.usage) return;
    const now = Date.now();
    const f = accountForecasts(history, acc.id, mon.usage, warnAt(), now);
    const sl = slot(acc.id);
    sl.forecast = f;
    sl.history = history.buckets(acc.id, now - 7 * DAY, now, 84);
    if (!extras.settings.forecastAlerts || mon.status !== 'ok') return;
    for (const kind of ['session', 'weekly']) {
      const limit = mon.usage[kind];
      if (!limit || !shouldWarn(f[kind], kind, now)) continue;
      const key = acc.id + '|' + kind + '|' + (limit.resetsAt || '');
      if (forecastSeen.has(key)) continue;
      forecastSeen.add(key);
      const name = kind === 'session' ? 'Current session' : 'Weekly limit';
      alert(`${acc.label} · ${name}`, `At this pace it reaches ${f[kind].target}% around ${timeOf(f[kind].eta)} (now ${Math.round(limit.percent)}%).`);
    }
  }

  // ---------- API-equivalent cost ----------
  const costCache = new Map(); // id -> { key, cost }
  function refreshCost(acc) {
    const mon = monitors.get(acc.id);
    if (!mon || !mon.local_) return false;
    const now = Date.now();
    const ws = mon.windowStarts ? mon.windowStarts() : {};
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const starts = { today: today.getTime(), week: ws.weekStart || now - 7 * DAY, session: ws.sessionStart || now - 5 * HOUR };
    const key = [mon.local_.version, Math.floor(now / 60000), starts.week, starts.session].join('|');
    const hit = costCache.get(acc.id);
    if (hit && hit.key === key) return false;
    const cost = pricing.costsSince(mon.local_.records.values(), starts);
    costCache.set(acc.id, { key, cost });
    slot(acc.id).cost = { ...cost, shared: mon.sharedWith > 1 };
    return true;
  }

  // ---------- model switch (same account only) ----------
  function evaluateSwitch(acc) {
    const mon = monitors.get(acc.id);
    const cfg = extras.switchConfig(acc.id);
    const st = extras.switchState(acc.id);
    const d = modelSwitch.decide(mon && mon.usage, cfg, st);
    if (!d) return;
    const sl = slot(acc.id);
    try {
      if (d.action === 'switch') {
        extras.setSwitchState(acc.id, modelSwitch.applySwitch(acc.configDir, d.limit));
        sl.switchError = null;
        alert(`${acc.label} · Switched to Sonnet`, `${d.limit.label} is at ${Math.round(d.limit.percent)}%. New Claude Code sessions of this account use Sonnet until the weekly reset.`);
      } else {
        const changed = modelSwitch.applyRestore(acc.configDir, st);
        extras.setSwitchState(acc.id, null);
        sl.switchError = null;
        if (changed) alert(`${acc.label} · Model restored`, `New sessions of this account use ${st.previousModel || 'the default model'} again (${d.reason}).`);
      }
    } catch (e) {
      sl.switchError = 'Could not update settings.json: ' + e.message;
    }
    push();
  }

  // ---------- hooks used by main.js ----------
  function onMonitor(acc, mon) {
    mon.on('usage', (usage) => {
      history.add(acc.id, usage);
      refreshForecast(acc);
      refreshCost(acc);
      evaluateSwitch(acc);
      push();
    });
    let costTimer = null;
    mon.on('change', () => {
      if (costTimer) return;
      costTimer = setTimeout(() => { costTimer = null; if (refreshCost(acc)) push(); }, 2000);
    });
    refreshForecast(acc);
    push();
  }

  function onAccountRemoved(id) {
    const acc = store.find(id);
    const st = extras.switchState(id);
    if (acc && st) try { modelSwitch.applyRestore(acc.configDir, st); } catch { /* leave it */ }
    extras.forgetAccount(id);
    history.remove(id);
    delete perAccount[id];
    push();
  }

  function onLimitAlert(acc, limit, level) {
    const what = level >= 100 ? 'Limit reached' : `${Math.round(limit.percent)}% used`;
    const reset = limit.resetsAt ? Date.parse(limit.resetsAt) - Date.now() : 0;
    sendPhone(`Tally · ${acc.label} · ${limit.label}\n${what}.${reset > 0 ? ` Resets in ${duration(reset)}.` : ''}`);
  }

  // ---------- projects + quick switch ----------
  function openProject(folder, mode) {
    const p = extras.projectFor(folder);
    const acc = p && store.find(p.accountId);
    if (!acc) return { ok: false, error: 'No account is assigned to that folder.' };
    if (!fs.existsSync(p.path)) return { ok: false, error: 'That folder does not exist anymore.' };
    openTerminal(acc, 'claude' + (mode === 'continue' ? ' --continue' : ''), p.path);
    return { ok: true };
  }

  function trayItems() {
    const items = [{
      label: 'Open Claude Code with…',
      enabled: store.accounts.length > 0,
      submenu: store.accounts.map((a) => ({ label: a.label, click: () => { showWindow(); send('x:open-launch', a.id); } })),
    }];
    const projects = extras.projects().filter((p) => store.find(p.accountId));
    if (projects.length) {
      items.push({
        label: 'Projects',
        submenu: projects.map((p) => ({
          label: `${path.basename(p.path) || p.path}  ·  ${store.find(p.accountId).label}`,
          click: () => openProject(p.path, 'new'),
        })),
      });
    }
    return items;
  }

  const trayKey = () => JSON.stringify([store.accounts.map((a) => a.id + a.label), extras.projects()]);

  function registerShortcut() {
    const wanted = extras.settings.quickShortcut || '';
    if (shortcut) { try { globalShortcut.unregister(shortcut); } catch { /* ignore */ } }
    shortcut = '';
    shortcutError = null;
    if (!wanted) return;
    let ok;
    try {
      ok = globalShortcut.register(wanted, () => { showWindow(); send('x:quick', {}); });
    } catch { ok = false; }
    if (ok) shortcut = wanted;
    else shortcutError = 'That shortcut is taken by another app.';
  }

  // ---------- updates ----------
  async function checkUpdate(manual) {
    if (update.status === 'downloading' || update.status === 'installing') return state();
    update.status = 'checking';
    update.error = null;
    push();
    try {
      const info = await updater.checkLatest(app.getVersion(), { portable: !!portableFile() });
      update.version = info.version;
      update.info = info.upToDate ? null : info;
      update.status = info.upToDate ? 'current' : 'available';
    } catch (e) {
      update.status = manual ? 'error' : 'idle';
      update.error = manual ? e.message : null;
    }
    push();
    return state();
  }

  async function installUpdate() {
    const info = update.info;
    if (!info) return { ok: false, error: 'There is no update to install.' };
    if (!app.isPackaged) return { ok: false, error: 'Updates install only in the built app.' };
    update.status = 'downloading';
    update.progress = 0;
    update.size = info.file.size || 0;
    update.error = null;
    push();
    try {
      const dir = path.join(app.getPath('temp'), 'tally-update-' + info.version);
      const file = await updater.downloadVerified(info, dir, { onProgress: (b) => { update.progress = b; push(); } });
      const portable = portableFile();
      if (portable) {
        const dest = path.join(path.dirname(portable), `Tally-${info.version}.exe`);
        fs.copyFileSync(file, dest);
        update.status = 'ready';
        update.path = dest;
        shell.showItemInFolder(dest);
        push();
        return { ok: true, portable: true, path: dest };
      }
      spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
      update.status = 'installing';
      push();
      setTimeout(() => app.quit(), 800);
      return { ok: true };
    } catch (e) {
      update.status = 'error';
      update.error = e.message;
      push();
      return { ok: false, error: e.message };
    }
  }

  // ---------- IPC ----------
  function registerIpc() {
    ipcMain.handle('x:get', () => state());

    ipcMain.handle('x:settings', (_e, patch) => {
      const before = extras.settings.quickShortcut;
      extras.updateSettings(patch || {});
      if (extras.settings.quickShortcut !== before) registerShortcut();
      if ('forecastAlerts' in (patch || {})) forecastSeen.clear();
      push();
      return state();
    });

    // name: telegramToken | discordWebhook. An empty value clears it.
    ipcMain.handle('x:secret', (_e, { name, value }) => {
      const v = String(value || '').trim();
      if (name === 'telegramToken' && v && !notifiers.validTelegram(v, extras.settings.telegramChatId || '0')) {
        return { ok: false, error: 'That does not look like a Telegram bot token (123456:ABC…).' };
      }
      if (name === 'discordWebhook' && v && !notifiers.validDiscord(v)) {
        return { ok: false, error: 'That does not look like a Discord webhook URL.' };
      }
      try {
        extras.setSecret(name, v ? box.seal(v) : null);
      } catch (e) {
        return { ok: false, error: e.message };
      }
      push();
      return { ok: true, state: state() };
    });

    ipcMain.handle('x:test-phone', async () => {
      const res = await sendPhone('Tally · Test message. Phone alerts work.');
      return res.length ? res : [{ channel: 'Phone', ok: false, error: 'No channel is set up yet.' }];
    });

    ipcMain.handle('x:project-set', (_e, { folder, accountId }) => {
      if (!folder) return { ok: false };
      if (accountId && !store.find(accountId)) return { ok: false, error: 'Unknown account.' };
      extras.setProject(folder, accountId || null);
      push();
      return { ok: true, state: state() };
    });

    ipcMain.handle('x:project-pick', async () => {
      const r = await dialog.showOpenDialog({ title: 'Project folder', properties: ['openDirectory'] });
      return r.canceled ? null : r.filePaths[0];
    });

    ipcMain.handle('x:open-project', (_e, { folder, mode }) => openProject(folder, mode));

    ipcMain.handle('x:switch-config', (_e, { accountId, enabled, threshold }) => {
      const acc = store.find(accountId);
      if (!acc) return { ok: false };
      extras.setSwitchConfig(accountId, { enabled, threshold });
      evaluateSwitch(acc);
      push();
      return { ok: true, state: state() };
    });

    ipcMain.handle('x:update-check', () => checkUpdate(true));
    ipcMain.handle('x:update-install', () => installUpdate());
    ipcMain.handle('x:update-notes', () => shell.openExternal(RELEASES));
  }

  function start() {
    registerIpc();
    registerShortcut();
    timers.push(setTimeout(() => { if (extras.settings.autoUpdate) checkUpdate(false); }, 20 * 1000));
    timers.push(setInterval(() => { if (extras.settings.autoUpdate) checkUpdate(false); }, UPDATE_EVERY));
    // Weekly resets can pass between usage readings: look again every 10 minutes.
    timers.push(setInterval(() => { for (const acc of store.accounts) evaluateSwitch(acc); }, 10 * 60 * 1000));
  }

  function stop() {
    for (const t of timers) { clearTimeout(t); clearInterval(t); }
    if (shortcut) try { globalShortcut.unregister(shortcut); } catch { /* ignore */ }
    history.flush();
    extras.flush();
  }

  return { start, stop, onMonitor, onAccountRemoved, onLimitAlert, trayItems, trayKey, state };
}

module.exports = { createV12 };
