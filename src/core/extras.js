'use strict';
// Settings and state of the v1.2 features, kept in their own file (tally-extras.json) next to
// tally.json: update checks, phone alerts (secrets encrypted), project accounts and the
// per-account model switch.

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  autoUpdate: true,
  forecastAlerts: true,
  quickShortcut: '', // '' = off, otherwise an Electron accelerator
  telegramChatId: '',
  // sealed (encrypted, base64) secrets
  telegramToken: null,
  discordWebhook: null,
};

const SHORTCUTS = ['', 'CommandOrControl+Alt+T', 'CommandOrControl+Shift+Space'];

const norm = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();

class Extras {
  constructor(userData) {
    this.file = path.join(userData, 'tally-extras.json');
    this.data = { settings: { ...DEFAULTS }, projects: {}, modelSwitch: {}, switchState: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data = Object.assign(this.data, raw);
        this.data.settings = Object.assign({ ...DEFAULTS }, raw.settings || {});
      }
    } catch { /* first run */ }
  }

  get settings() { return this.data.settings; }

  updateSettings(patch) {
    const s = this.data.settings;
    if ('autoUpdate' in patch) s.autoUpdate = !!patch.autoUpdate;
    if ('forecastAlerts' in patch) s.forecastAlerts = !!patch.forecastAlerts;
    if ('quickShortcut' in patch && SHORTCUTS.includes(patch.quickShortcut)) s.quickShortcut = patch.quickShortcut;
    if ('telegramChatId' in patch) s.telegramChatId = String(patch.telegramChatId || '').trim().slice(0, 64);
    this.save();
    return s;
  }

  setSecret(name, sealed) {
    if (name !== 'telegramToken' && name !== 'discordWebhook') return;
    this.data.settings[name] = sealed || null;
    this.save();
  }

  // ---- project accounts: folder -> account ----
  setProject(folder, accountId) {
    const key = norm(folder);
    if (accountId) this.data.projects[key] = { path: path.resolve(String(folder)), accountId };
    else delete this.data.projects[key];
    this.save();
  }

  // The account assigned to a folder, or to its closest assigned parent folder.
  projectFor(folder) {
    let key = norm(folder);
    for (;;) {
      if (this.data.projects[key]) return this.data.projects[key];
      const parent = path.dirname(key);
      if (parent === key) return null;
      key = parent;
    }
  }

  projects() {
    return Object.values(this.data.projects).sort((a, b) => a.path.localeCompare(b.path));
  }

  forgetAccount(accountId) {
    for (const [k, v] of Object.entries(this.data.projects)) if (v.accountId === accountId) delete this.data.projects[k];
    delete this.data.modelSwitch[accountId];
    delete this.data.switchState[accountId];
    this.save();
  }

  // ---- model switch ----
  switchConfig(accountId) {
    return this.data.modelSwitch[accountId] || { enabled: false, threshold: 85 };
  }

  setSwitchConfig(accountId, cfg) {
    const threshold = Math.min(99, Math.max(50, Math.round(Number(cfg.threshold) || 85)));
    this.data.modelSwitch[accountId] = { enabled: !!cfg.enabled, threshold };
    this.save();
    return this.data.modelSwitch[accountId];
  }

  switchState(accountId) { return this.data.switchState[accountId] || null; }

  setSwitchState(accountId, st) {
    if (st) this.data.switchState[accountId] = st;
    else delete this.data.switchState[accountId];
    this.save();
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('extras save failed', e);
    }
  }
}

module.exports = { Extras, SHORTCUTS, DEFAULTS };
