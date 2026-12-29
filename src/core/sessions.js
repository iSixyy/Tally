'use strict';
// Lists saved Claude Code chats, so any of them can be continued with any account that
// shares its history, and tells which ones are open right now. Reads local files only.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { encodeProjectPath, isDir, claudeJsonPath } = require('./projects');
const { isDefaultDir } = require('./store');
const { real } = require('./sharing');
const { isLabel } = require('./chat/attachments');
const { tr } = require('./i18n');

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CHUNK = 256 * 1024; // chats can be hundreds of MB, so only the two ends are read
const START_TTL = 60 * 1000;
const cache = new Map(); // file -> { key, info }
const checked = new Map(); // pid|start -> { at, same }

function readEnds(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const read = (from, length) => {
      const buf = Buffer.alloc(length);
      return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, length, from));
    };
    if (size <= 2 * CHUNK) return read(0, size);
    return read(0, CHUNK) + '\n' + read(size - CHUNK, CHUNK);
  } finally {
    fs.closeSync(fd);
  }
}

// Returns null for files that are not a conversation the user can continue.
function describe(file, size) {
  let folder = null;
  let custom = null;
  let auto = null;
  let firstPrompt = null; // fallback title: the first thing the user asked
  let ownerUuid = null;
  let copyOf = null;
  const projectDir = path.basename(path.dirname(file)).toLowerCase();
  for (const text of readEnds(file, size).split('\n')) {
    let m;
    try { m = JSON.parse(text); } catch { continue; } // cut in half, or not a record
    if (!m || typeof m !== 'object') continue;
    if (String(m.entrypoint || '').startsWith('sdk')) return null; // run by a program
    if (m.type === 'custom-title') custom = m.customTitle || custom;
    if (m.type === 'ai-title') auto = m.aiTitle || auto;
    if (!firstPrompt && m.type === 'user' && m.message) {
      const c = m.message.content;
      const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b) => b && b.type === 'text' && !isLabel(String(b.text))) || {}).text : null;
      if (t && !t.startsWith('<')) firstPrompt = t.replace(/\s+/g, ' ').trim().slice(0, 60) || null;
    }
    if (m.type === 'session-owner') ownerUuid = m.accountUuid || ownerUuid;
    // Writing in a chat of another account makes Claude Code continue in a copy.
    if (!copyOf && m.forkedFrom && SESSION_ID.test(m.forkedFrom.sessionId)) copyOf = m.forkedFrom.sessionId;
    // A chat can visit other folders; it can only be resumed from the one it is stored under.
    if (typeof m.cwd === 'string' && (!folder || encodeProjectPath(m.cwd).toLowerCase() === projectDir)) folder = m.cwd;
  }
  return folder ? { folder: path.resolve(folder), title: custom || auto || firstPrompt || null, ownerUuid, copyOf } : null;
}

function isRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// When each process started, in ms. Processes that can't be read are left out.
function processStarts(pids, { timeout = 8000 } = {}) {
  if (process.platform !== 'win32' || !pids.length) return Promise.resolve(new Map());
  const filter = pids.map((p) => 'ProcessId=' + Number(p)).join(' or ');
  const script = `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.ToFileTimeUtc())" }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout }, (_e, out) => {
      const rows = [...String(out || '').matchAll(/^(\d+) (\d+)/gm)];
      resolve(new Map(rows.map((m) => [Number(m[1]), fileTimeToMs(m[2])])));
    });
  });
}

// Windows counts in steps of 100 ns since 1601.
const fileTimeToMs = (t) => Number(BigInt(t) / 10000n) - 11644473600000;

// Claude Code keeps one small file per running session in <config>/sessions. If it is killed
// the file stays, and its pid can later belong to another program, so the start time is
// compared too. That is slow, so the answer is kept for a minute unless `fresh` is set.
async function openSessions(accounts, { startsOf = processStarts, fresh = false, only = null } = {}) {
  const found = [];
  for (const acc of accounts) {
    const dir = path.join(acc.configDir, 'sessions');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { /* none */ }
    for (const n of names) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        if (!s.sessionId || (only && s.sessionId !== only) || !isRunning(s.pid)) continue;
        const started = /^\d{17,19}$/.test(s.procStart) ? fileTimeToMs(s.procStart) : null;
        found.push({ s, started, accountId: acc.id, key: s.pid + '|' + started });
      } catch { /* being written, or already gone */ }
    }
  }
  const now = Date.now();
  const due = found.filter((f) => f.started !== null && (fresh || !checked.has(f.key) || now - checked.get(f.key).at > START_TTL));
  if (due.length) {
    const starts = await startsOf(due.map((f) => f.s.pid));
    for (const f of due) {
      const real = starts.get(f.s.pid);
      checked.set(f.key, { at: now, same: real === undefined || Math.abs(real - f.started) < 2000 });
    }
  }
  const open = new Map();
  for (const f of found) {
    if (f.started !== null && !checked.get(f.key).same) continue;
    open.set(f.s.sessionId, { accountId: f.accountId, status: f.s.status || null });
  }
  return open;
}

// Whether one chat is open right now. Listing them all takes a second, most of it for start times;
// here those are only looked up when a running process says it has this very chat.
async function isOpen(accounts, id, options) {
  return (await openSessions(accounts, { ...options, only: id })).has(id);
}

const signedIn = new Map(); // file -> { mtime, uuid }

function accountUuid(acc) {
  const file = claudeJsonPath(acc.configDir, isDefaultDir(acc.configDir));
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (!signedIn.has(file) || signedIn.get(file).mtime !== mtime) {
      const { oauthAccount } = JSON.parse(fs.readFileSync(file, 'utf8'));
      signedIn.set(file, { mtime, uuid: (oauthAccount && oauthAccount.accountUuid) || null });
    }
  } catch { /* missing or being written: keep what is known */ }
  return signedIn.has(file) ? signedIn.get(file).uuid : null;
}

async function listSessions(accounts, options) {
  const roots = new Map(); // real projects folder -> ids of the accounts that use it
  for (const acc of accounts) {
    const root = real(path.join(acc.configDir, 'projects'));
    if (!root) continue;
    if (!roots.has(root)) roots.set(root, []);
    roots.get(root).push(acc.id);
  }
  const open = await openSessions(accounts, options);
  const owners = new Map(accounts.map((a) => [accountUuid(a), a.id]));
  const allKnown = !owners.has(null); // a signed-out account could be the owner of any chat
  const seen = new Set();
  const out = [];
  for (const [root, accountIds] of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { /* vanished */ }
    for (const d of dirs) {
      let names = [];
      try { names = fs.readdirSync(path.join(root, d.name)).filter((n) => n.endsWith('.jsonl')); } catch { /* vanished */ }
      for (const name of names) {
        const id = name.slice(0, -'.jsonl'.length);
        if (!SESSION_ID.test(id)) continue;
        const file = path.join(root, d.name, name);
        try {
          const st = fs.statSync(file);
          const key = st.size + '|' + st.mtimeMs;
          let hit = cache.get(file);
          if (!hit || hit.key !== key) {
            hit = { key, info: st.size ? describe(file, st.size) : null };
            cache.set(file, hit);
          }
          seen.add(file);
          if (!hit.info) continue;
          const { ownerUuid, ...info } = hit.info;
          out.push({ id, ...info, ownerId: (ownerUuid && owners.get(ownerUuid)) || null, ownerGone: !!ownerUuid && allKnown && !owners.has(ownerUuid), folderExists: isDir(info.folder), size: st.size, lastUsed: st.mtimeMs, accountIds, open: open.get(id) || null });
        } catch { /* vanished */ }
      }
    }
  }
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
  return out.sort((a, b) => b.lastUsed - a.lastUsed);
}

// Adds the names given in Tally. A copy uses the name of its original until it gets its own.
function nameSessions(list, names) {
  const byId = new Map(list.map((s) => [s.id, s]));
  return list.map((s) => {
    if (names[s.id]) return { ...s, name: names[s.id], inherited: false };
    const visited = new Set([s.id]);
    let from = byId.get(s.copyOf);
    while (from && !visited.has(from.id)) {
      if (names[from.id]) return { ...s, name: names[from.id], inherited: true };
      visited.add(from.id);
      if (!byId.has(from.copyOf)) return { ...s, name: from.title, inherited: !!from.title };
      from = byId.get(from.copyOf);
    }
    return { ...s, name: null, inherited: false };
  });
}

const resumeCommand = (id) => 'claude --resume ' + id;

function about(s) {
  const who = s.owner || (s.ownerGone ? tr('account not in Tally') : '');
  if (s.copyOf) return ` (${tr('copy')}${who ? ', ' + who : ''})`;
  return s.ownerGone ? ` (${who})` : '';
}

// A plain list to keep outside Tally. The folder matters: a chat only resumes from its own.
function exportText(list) {
  const named = list.filter((s) => s.name);
  const rest = list.filter((s) => !s.name);
  return [...named, ...rest].map((s) => [
    String(s.name || s.title || tr('Untitled')).replace(/\s+/g, ' ').trim() + about(s),
    s.folder + (s.folderExists ? '' : ` (${tr('folder not found')})`),
    resumeCommand(s.id),
    '',
  ].join('\r\n')).join('\r\n');
}

module.exports = { listSessions, isOpen, nameSessions, processStarts, resumeCommand, exportText };
