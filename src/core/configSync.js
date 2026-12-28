'use strict';
// Syncs Claude Code configuration from one account to others: chosen settings.json keys,
// MCP servers, and the agents/, commands/ and skills/ folders. Every change is backed up
// with a manifest so it can be undone. Credentials and chat folders are never touched.

const fs = require('fs');
const path = require('path');
const { claudeJsonPath } = require('./projects');
const { readConfig, writeJsonAtomic } = require('./integration');
const { tr } = require('./i18n');

const DIRS = ['agents', 'commands', 'skills'];
const NEVER = new Set(['.credentials.json']);
const BACKUP_DIR = 'tally-sync-backups';

// account: { configDir, isDefault, label? }
const settingsFile = (acc) => path.join(acc.configDir, 'settings.json');
const claudeFile = (acc) => claudeJsonPath(acc.configDir, acc.isDefault);

function listFiles(root, rel = '', out = []) {
  let entries;
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isSymbolicLink() || NEVER.has(e.name)) continue;
    const r = path.join(rel, e.name);
    if (e.isDirectory()) listFiles(root, r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// What the source account has that can be synced.
function options(source) {
  const settings = readConfig(settingsFile(source));
  const mcp = readConfig(claudeFile(source)).mcpServers || {};
  return {
    settingsKeys: Object.keys(settings).sort(),
    mcpServers: Object.keys(mcp).sort(),
    dirs: Object.fromEntries(DIRS.map((d) => [d, listFiles(path.join(source.configDir, d)).length])),
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameFile = (a, b) => {
  try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; }
};

// selection: { settingsKeys: [], mcpServers: [], dirs: [] }
// Returns { changes: [{ kind, name, action }] } where action is add | update | same.
function plan(source, target, selection = {}) {
  if (path.resolve(source.configDir).toLowerCase() === path.resolve(target.configDir).toLowerCase()) {
    throw new Error(tr('Source and target are the same account.'));
  }
  const changes = [];
  const sSet = readConfig(settingsFile(source));
  const tSet = readConfig(settingsFile(target));
  for (const key of selection.settingsKeys || []) {
    if (!(key in sSet)) continue;
    changes.push({ kind: 'setting', name: key, action: !(key in tSet) ? 'add' : same(sSet[key], tSet[key]) ? 'same' : 'update' });
  }
  const sMcp = readConfig(claudeFile(source)).mcpServers || {};
  const tMcp = readConfig(claudeFile(target)).mcpServers || {};
  for (const name of selection.mcpServers || []) {
    if (!(name in sMcp)) continue;
    changes.push({ kind: 'mcp', name, action: !(name in tMcp) ? 'add' : same(sMcp[name], tMcp[name]) ? 'same' : 'update' });
  }
  for (const dir of (selection.dirs || []).filter((d) => DIRS.includes(d))) {
    for (const rel of listFiles(path.join(source.configDir, dir))) {
      const name = path.join(dir, rel);
      const t = path.join(target.configDir, name);
      changes.push({ kind: 'file', name, action: !fs.existsSync(t) ? 'add' : sameFile(path.join(source.configDir, name), t) ? 'same' : 'update' });
    }
  }
  return { changes };
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-');

// Applies a plan with a backup and a manifest in <target>/tally-sync-backups/<stamp>/.
function apply(source, target, selection, { label = '' } = {}) {
  const { changes } = plan(source, target, selection);
  const todo = changes.filter((c) => c.action !== 'same');
  if (!todo.length) return { changed: 0, backup: null };
  const stamp = stampNow();
  const dir = path.join(target.configDir, BACKUP_DIR, stamp);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { stamp, at: Date.now(), from: label || source.configDir, settings: {}, mcp: {}, files: [] };

  const settingKeys = todo.filter((c) => c.kind === 'setting').map((c) => c.name);
  if (settingKeys.length) {
    const sSet = readConfig(settingsFile(source));
    const file = settingsFile(target);
    const tSet = readConfig(file);
    for (const k of settingKeys) {
      manifest.settings[k] = k in tSet ? { present: true, value: tSet[k] } : { present: false };
      tSet[k] = sSet[k];
    }
    writeJsonAtomic(file, tSet);
  }

  const mcpNames = todo.filter((c) => c.kind === 'mcp').map((c) => c.name);
  if (mcpNames.length) {
    const sMcp = readConfig(claudeFile(source)).mcpServers || {};
    const file = claudeFile(target);
    const data = readConfig(file);
    data.mcpServers = data.mcpServers || {};
    for (const n of mcpNames) {
      manifest.mcp[n] = n in data.mcpServers ? { present: true, value: data.mcpServers[n] } : { present: false };
      data.mcpServers[n] = sMcp[n];
    }
    writeJsonAtomic(file, data);
  }

  for (const c of todo.filter((x) => x.kind === 'file')) {
    const t = path.join(target.configDir, c.name);
    const existed = fs.existsSync(t);
    if (existed) {
      const keep = path.join(dir, 'files', c.name);
      fs.mkdirSync(path.dirname(keep), { recursive: true });
      fs.copyFileSync(t, keep);
    }
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.copyFileSync(path.join(source.configDir, c.name), t);
    manifest.files.push({ name: c.name, existed });
  }

  writeJsonAtomic(path.join(dir, 'manifest.json'), manifest);
  return { changed: todo.length, backup: dir, stamp };
}

function backups(target) {
  const root = path.join(target.configDir, BACKUP_DIR);
  let names;
  try { names = fs.readdirSync(root); } catch { return []; }
  return names.map((n) => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(root, n, 'manifest.json'), 'utf8'));
      return { stamp: m.stamp, at: m.at, from: m.from, undone: !!m.undone, count: Object.keys(m.settings).length + Object.keys(m.mcp).length + m.files.length };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.at - a.at);
}

// Puts back what a sync changed: previous values, previous files, and removes added files.
function undo(target, stamp) {
  if (!/^[0-9TZ-]+$/.test(String(stamp))) throw new Error(tr('Invalid backup'));
  const dir = path.join(target.configDir, BACKUP_DIR, stamp);
  const mfile = path.join(dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mfile, 'utf8'));
  if (m.undone) throw new Error(tr('That sync was already undone.'));

  if (Object.keys(m.settings).length) {
    const file = settingsFile(target);
    const data = readConfig(file);
    for (const [k, v] of Object.entries(m.settings)) {
      if (v.present) data[k] = v.value;
      else delete data[k];
    }
    writeJsonAtomic(file, data);
  }
  if (Object.keys(m.mcp).length) {
    const file = claudeFile(target);
    const data = readConfig(file);
    data.mcpServers = data.mcpServers || {};
    for (const [n, v] of Object.entries(m.mcp)) {
      if (v.present) data.mcpServers[n] = v.value;
      else delete data.mcpServers[n];
    }
    writeJsonAtomic(file, data);
  }
  for (const f of m.files) {
    const t = path.join(target.configDir, f.name);
    if (f.existed) fs.copyFileSync(path.join(dir, 'files', f.name), t);
    else fs.rmSync(t, { force: true });
  }
  m.undone = true;
  writeJsonAtomic(mfile, m);
  return { restored: Object.keys(m.settings).length + Object.keys(m.mcp).length + m.files.length };
}

module.exports = { DIRS, options, plan, apply, backups, undo };
