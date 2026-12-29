'use strict';
// Persists account list, settings and last known data under the app's userData folder.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { tr } = require('./i18n');

const HOME = process.env.TALLY_HOME || os.homedir(); // TALLY_HOME: isolated test profiles only
const DEFAULT_DIR = path.join(HOME, '.claude');
const MANAGED_ROOT = path.join(HOME, '.claude-accounts');
// Account colours, in the order new accounts take them (the same list as in renderer/app.js).
// Neighbours stay apart for colour-blind people and all of them read well on the slate.
const PALETTE = ['#2DA8DE', '#B29E00', '#B75D8E', '#6E7E01', '#6378D6', '#BA6924', '#B682E2', '#1A9485'];
// Defaults of earlier themes, mapped once to the current palette by position.
const OLD_PALETTES = [
  ['#FF8A5B', '#8B7CFF', '#3DD6B5', '#FFC857', '#5BB8FF', '#FF6FA8', '#A3E06B', '#C08BFF'],
  ['#F4F4F5', '#BDBDC4', '#8A8A94', '#D8CBB5', '#A9B9CB', '#BBADC9', '#A3C2B5', '#C9ADAD'],
];
const THEME_VERSION = 3;

const DEFAULT_SETTINGS = {
  language: 'system', // system (Windows' own language) | en | es
  interval: 300, // seconds between usage polls per account
  autoRefreshTokens: true,
  notify: true,
  notifyChats: true, // tell when Claude finishes or needs a permission in a chat that is not on screen
  warnAt: 80,
  closeToTray: true,
  launchAtLogin: false,
  terminal: 'cmd', // cmd | powershell
  alwaysOnTop: false,
  animations: 'system', // system (Windows' own setting) | on | off
  mascot: true, // show Tally, the lemur
  discordPresence: false, // show in Discord whether Claude is working, and with which model and effort
  showOnline: true, // show how many people have Tally open, and be counted as one of them
  shareHistory: true, // every account reads and writes the same chat history
};

// Every 5 minutes at most: the usage service limits accounts that ask too often (HTTP 429).
function clampInterval(seconds) {
  return Math.min(900, Math.max(300, Number(seconds) || DEFAULT_SETTINGS.interval));
}

// The Chromium switch for the animations setting, or null to follow Windows. It is needed
// before the app is ready, so it reads the settings file by itself.
function motionSwitch(userData) {
  try {
    const { settings } = JSON.parse(fs.readFileSync(path.join(userData, 'tally.json'), 'utf8'));
    if (settings.animations === 'on') return 'force-prefers-no-reduced-motion';
    return settings.animations === 'off' ? 'force-prefers-reduced-motion' : null;
  } catch { return null; }
}

function norm(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

function isDefaultDir(dir) {
  return norm(dir) === norm(DEFAULT_DIR);
}

// Returns the saved data. If the file is damaged, for example after a power cut, it is set
// aside and the copy from the last time Tally opened is used. Throws if there is nothing saved.
function readSaved(file) {
  const read = (p) => {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || typeof raw !== 'object') throw new Error('Not a Tally data file');
    return raw;
  };
  const keep = (to) => { try { fs.copyFileSync(file, to); } catch (e) { console.error('store copy failed', e); } };
  try {
    const raw = read(file);
    keep(file + '.bak');
    return raw;
  } catch (e) {
    if (e.code === 'ENOENT') throw e;
    keep(file + '.damaged');
    return read(file + '.bak');
  }
}

class Store {
  constructor(userData) {
    this.file = path.join(userData, 'tally.json');
    this.data = { settings: { ...DEFAULT_SETTINGS }, accounts: [], ignored: [], cache: {}, sessionNames: {} };
    try {
      const raw = readSaved(this.file);
      this.data = Object.assign(this.data, raw);
      this.data.settings = Object.assign({ ...DEFAULT_SETTINGS }, raw.settings || {});
      this.data.settings.interval = clampInterval(this.data.settings.interval);
    } catch { /* first run */ }
    this.saveTimer = null;
    this.migrateTheme();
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
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { flush: true }); // on disk before it replaces the old one
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('store save failed', e);
    }
  }

  // Moves accounts still on a default color of an earlier theme to the matching current one.
  migrateTheme() {
    if ((this.data.themeVersion || 1) >= THEME_VERSION) return;
    for (const a of this.data.accounts) {
      const color = String(a.color).toUpperCase();
      const old = OLD_PALETTES.find((p) => p.includes(color));
      if (old) a.color = PALETTE[old.indexOf(color)];
    }
    this.data.themeVersion = THEME_VERSION;
    if (this.data.accounts.length) this.save();
  }

  get settings() { return this.data.settings; }
  get accounts() { return this.data.accounts; }
  get sessionNames() { return this.data.sessionNames; }

  // Names given in Tally. They are not written to the chat itself.
  renameSession(id, name) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    const clean = String(name || '').trim().slice(0, 80);
    if (clean) this.data.sessionNames[id] = clean;
    else delete this.data.sessionNames[id];
    this.save();
  }

  updateSettings(patch) {
    Object.assign(this.data.settings, patch);
    this.save();
    return this.data.settings;
  }

  find(id) { return this.data.accounts.find((a) => a.id === id); }
  findByDir(dir) { return this.data.accounts.find((a) => norm(a.configDir) === norm(dir)); }

  add({ configDir, label, workDir, notes }) {
    const existing = this.findByDir(configDir);
    if (existing) return existing;
    this.data.ignored = this.data.ignored.filter((d) => d !== norm(configDir));
    const used = new Set(this.data.accounts.map((a) => a.color));
    const color = PALETTE.find((c) => !used.has(c)) || PALETTE[this.data.accounts.length % PALETTE.length];
    const acc = {
      id: crypto.randomUUID(),
      configDir: path.resolve(configDir),
      label: label || defaultLabel(configDir),
      color,
      workDir: workDir || '',
      notes: notes || '',
      addedAt: Date.now(),
    };
    this.data.accounts.push(acc);
    this.save();
    return acc;
  }

  update(id, patch) {
    const a = this.find(id);
    if (!a) return null;
    for (const k of ['label', 'color', 'workDir', 'notes']) if (k in patch) a[k] = patch[k];
    this.save();
    return a;
  }

  remove(id) {
    const a = this.find(id);
    if (!a) return;
    this.data.accounts = this.data.accounts.filter((x) => x.id !== id);
    if (!this.data.ignored.includes(norm(a.configDir))) this.data.ignored.push(norm(a.configDir));
    delete this.data.cache[id];
    this.save();
  }

  reorder(ids) {
    const map = new Map(this.data.accounts.map((a) => [a.id, a]));
    const next = ids.map((id) => map.get(id)).filter(Boolean);
    for (const a of this.data.accounts) if (!next.includes(a)) next.push(a);
    this.data.accounts = next;
    this.save();
  }

  setCache(id, patch) {
    this.data.cache[id] = Object.assign(this.data.cache[id] || {}, patch);
    this.save();
  }

  getCache(id) { return this.data.cache[id] || {}; }

  // Finds Claude Code config folders that contain a signed-in session.
  discover() {
    const candidates = new Set([DEFAULT_DIR]);
    // An isolated test profile must never pick up the real account this process runs under.
    if (process.env.CLAUDE_CONFIG_DIR && !process.env.TALLY_HOME) candidates.add(path.resolve(process.env.CLAUDE_CONFIG_DIR));
    try {
      for (const e of fs.readdirSync(HOME, { withFileTypes: true })) {
        if (e.isDirectory() && /^\.claude[-_.].+/i.test(e.name) && e.name !== '.claude-accounts') candidates.add(path.join(HOME, e.name));
      }
    } catch { /* ignore */ }
    try {
      for (const e of fs.readdirSync(MANAGED_ROOT, { withFileTypes: true })) {
        if (e.isDirectory()) candidates.add(path.join(MANAGED_ROOT, e.name));
      }
    } catch { /* ignore */ }

    const added = [];
    for (const dir of candidates) {
      if (this.data.ignored.includes(norm(dir)) || this.findByDir(dir)) continue;
      if (fs.existsSync(path.join(dir, '.credentials.json'))) added.push(this.add({ configDir: dir }));
    }
    return added;
  }
}

function defaultLabel(dir) {
  if (isDefaultDir(dir)) return tr('Main##account');
  const base = path.basename(dir).replace(/^\.claude[-_.]?/i, '') || tr('Account');
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'account';
}

function newManagedDir(label) {
  let base = path.join(MANAGED_ROOT, slugify(label));
  let dir = base;
  let i = 2;
  while (fs.existsSync(dir)) dir = base + '-' + i++;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = { Store, motionSwitch, clampInterval, isDefaultDir, newManagedDir, DEFAULT_DIR, MANAGED_ROOT, PALETTE };
