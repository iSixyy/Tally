'use strict';
// Claude Code integration: a snapshot file that the Tally MCP server and status line read,
// and safe edits of an account's Claude Code config to register them. Tokens and emails
// never go into the snapshot.

const fs = require('fs');
const path = require('path');
const { claudeJsonPath } = require('./projects');
const { tr, mark } = require('./i18n');

const MCP_NAME = 'tally';
const SNAPSHOT_FILE = 'claude-code.json';

// ---------- paths ----------

// Where the bundled scripts live. In the packaged app they are unpacked from the asar so
// Tally.exe in Node mode (ELECTRON_RUN_AS_NODE) can run them.
function scriptPaths({ isPackaged, appPath, resourcesPath, execPath }) {
  const dir = isPackaged
    ? path.join(resourcesPath, 'app.asar.unpacked', 'resources')
    : path.join(appPath, 'resources');
  return {
    exe: execPath,
    mcp: path.join(dir, 'tally-mcp.js'),
    statusline: path.join(dir, 'tally-statusline.js'),
  };
}

// ---------- snapshot ----------

function pick(l) {
  return l ? { percent: l.percent, resetsAt: l.resetsAt || null, label: l.label || null } : null;
}

// What the status line says, for resources/tally-statusline.js: it runs outside the app.
const STATUS_WORDS = [mark('account not tracked'), mark('sign in needed'), mark('session'), mark('week'), mark('no limit data yet'), mark('as of {time} ago')];

// accounts: monitor snapshots; sessions: named session list (optional).
function buildSnapshot(accounts, sessions, { isDefaultDir, now = Date.now() } = {}) {
  return {
    generatedAt: now,
    words: Object.fromEntries(STATUS_WORDS.map((w) => [w, tr(w)])),
    accounts: accounts.map((a) => {
      const u = a.usage || {};
      const L = a.local;
      return {
        id: a.id,
        label: a.label,
        configDir: a.configDir,
        isDefault: isDefaultDir ? !!isDefaultDir(a.configDir) : false,
        plan: a.profile && a.profile.plan ? a.profile.plan.name : null,
        status: a.status,
        fetchedAt: u.fetchedAt || null,
        session: pick(u.session),
        weekly: pick(u.weekly),
        limits: (u.limits || []).map(pick),
        tokens: L ? {
          today: L.today.total,
          week: L.week.total,
          session: L.session.total,
          models: Object.fromEntries(Object.entries(L.models || {}).map(([k, v]) => [k, v.total])),
          days: (L.days || []).map((d) => ({ date: d.date, total: d.total, replies: d.messages })),
        } : null,
      };
    }),
    sessions: (sessions || []).slice(0, 300).map((s) => ({
      id: s.id,
      name: s.name || s.title || null,
      folder: s.folder,
      lastUsed: s.lastUsed,
      size: s.size,
      open: !!s.open,
      owner: s.owner || null,
    })),
  };
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tally-' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// ---------- config files ----------

// Reads a JSON config file. A missing file is {}; a damaged one throws, so it is never
// overwritten by mistake.
function readConfig(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  if (!text.trim()) return {};
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(tr('{file} is not a JSON object', { file: path.basename(file) }));
  return data;
}

function backupFile(file) {
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const bak = `${file}.tally-${stamp}.bak`;
  fs.copyFileSync(file, bak);
  return bak;
}

// Applies `change(data)` to a config file with a backup first. Returns { backup }.
function editConfig(file, change) {
  const data = readConfig(file);
  const backup = backupFile(file);
  change(data);
  writeJsonAtomic(file, data);
  return { backup };
}

// ---------- MCP server ----------

function mcpEntry(paths, snapshotFile) {
  return {
    type: 'stdio',
    command: paths.exe,
    args: [paths.mcp],
    env: { ELECTRON_RUN_AS_NODE: '1', TALLY_INTEGRATION: snapshotFile },
  };
}

function isOurMcp(entry) {
  return !!(entry && Array.isArray(entry.args) && entry.args.some((a) => /tally-mcp\.js$/i.test(String(a))));
}

function mcpStatus(configDir, isDefault) {
  try {
    const data = readConfig(claudeJsonPath(configDir, isDefault));
    const entry = data.mcpServers && data.mcpServers[MCP_NAME];
    return { installed: !!entry, ours: isOurMcp(entry) };
  } catch (e) {
    return { installed: false, ours: false, error: e.message };
  }
}

function installMcp(configDir, isDefault, entry) {
  const file = claudeJsonPath(configDir, isDefault);
  return editConfig(file, (data) => {
    const current = data.mcpServers && data.mcpServers[MCP_NAME];
    if (current && !isOurMcp(current)) throw new Error(tr('This account already has an MCP server named "{name}" that is not Tally\'s.', { name: MCP_NAME }));
    data.mcpServers = Object.assign({}, data.mcpServers, { [MCP_NAME]: entry });
  });
}

function removeMcp(configDir, isDefault) {
  const file = claudeJsonPath(configDir, isDefault);
  return editConfig(file, (data) => {
    if (!data.mcpServers || !isOurMcp(data.mcpServers[MCP_NAME])) return;
    delete data.mcpServers[MCP_NAME];
  });
}

// ---------- status line ----------

function settingsPath(configDir) {
  return path.join(configDir, 'settings.json');
}

const isOurStatusLine = (sl) => !!(sl && /tally-statusline/i.test(String(sl.command || '')));

// state: none | ours | other
function statusLineStatus(configDir) {
  try {
    const sl = readConfig(settingsPath(configDir)).statusLine;
    if (!sl) return { state: 'none' };
    return { state: isOurStatusLine(sl) ? 'ours' : 'other', current: sl };
  } catch (e) {
    return { state: 'error', error: e.message };
  }
}

// mode: replace | chain. A status line that is not Tally's is only touched when `mode` says
// so; the previous one is returned so it can be restored (and run first when chaining).
function enableStatusLine(configDir, command, { mode } = {}) {
  let previous = null;
  const r = editConfig(settingsPath(configDir), (data) => {
    const current = data.statusLine;
    if (current && !isOurStatusLine(current)) {
      if (mode !== 'replace' && mode !== 'chain') {
        const err = new Error(tr('This account already has a status line.'));
        err.code = 'HAS_STATUS_LINE';
        throw err;
      }
      previous = current;
    }
    data.statusLine = { type: 'command', command, padding: 0 };
  });
  return { ...r, previous };
}

function disableStatusLine(configDir, previous) {
  return editConfig(settingsPath(configDir), (data) => {
    if (data.statusLine && !isOurStatusLine(data.statusLine)) return; // someone changed it since
    if (previous) data.statusLine = previous;
    else delete data.statusLine;
  });
}

// A tiny launcher so the status line command needs no environment syntax, which differs
// between the shells Claude Code may use. Returns the command to put in settings.json.
function writeStatusLineLauncher(dir, paths, snapshotFile, { platform = process.platform, chain = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const q = (s) => `"${s}"`;
  if (platform === 'win32') {
    const file = path.join(dir, 'tally-statusline.cmd');
    const lines = [
      '@echo off',
      'set ELECTRON_RUN_AS_NODE=1',
      `set "TALLY_INTEGRATION=${snapshotFile}"`,
      chain ? `set "TALLY_STATUSLINE_CHAIN=${Buffer.from(chain.command || '').toString('base64')}"` : 'set "TALLY_STATUSLINE_CHAIN="',
      `${q(paths.exe)} ${q(paths.statusline)}`,
    ];
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n');
    return q(file.replace(/\\/g, '/'));
  }
  const file = path.join(dir, 'tally-statusline.sh');
  const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const lines = [
    '#!/bin/sh',
    'export ELECTRON_RUN_AS_NODE=1',
    `export TALLY_INTEGRATION=${sh(snapshotFile)}`,
    `export TALLY_STATUSLINE_CHAIN=${sh(chain ? Buffer.from(chain.command || '').toString('base64') : '')}`,
    `exec ${sh(paths.exe)} ${sh(paths.statusline)}`,
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o755 });
  return q(file);
}

module.exports = {
  MCP_NAME,
  SNAPSHOT_FILE,
  scriptPaths,
  buildSnapshot,
  writeJsonAtomic,
  readConfig,
  editConfig,
  mcpEntry,
  mcpStatus,
  installMcp,
  removeMcp,
  statusLineStatus,
  enableStatusLine,
  disableStatusLine,
  writeStatusLineLauncher,
  settingsPath,
};
