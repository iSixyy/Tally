'use strict';
// Lists the folders an account has used Claude Code in, so a new session can be
// opened in the same folder and keep that folder's chat history.

const fs = require('fs');
const path = require('path');
const os = require('os');

// Claude Code stores each folder's chats in projects/<path with non-alphanumerics replaced by "-">.
function encodeProjectPath(p) {
  return path.resolve(p).replace(/[^a-zA-Z0-9]/g, '-');
}

function readHead(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.toString('utf8', 0, n);
  } catch {
    return '';
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function cwdFromTranscript(file) {
  const m = readHead(file, 256 * 1024).match(/"cwd":"((?:[^"\\]|\\.)*)"/);
  if (!m) return null;
  try { return JSON.parse('"' + m[1] + '"'); } catch { return null; }
}

function sessionFiles(dir) {
  const out = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      const p = path.join(dir, e.name);
      try { out.push({ p, mtime: fs.statSync(p).mtimeMs }); } catch { /* vanished */ }
    }
  } catch { /* no dir */ }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function claudeJsonPath(configDir, isDefault) {
  return isDefault ? path.join(process.env.TALLY_HOME || os.homedir(), '.claude.json') : path.join(configDir, '.claude.json');
}

function listProjects(configDir, isDefault) {
  const root = path.join(configDir, 'projects');
  const byKey = new Map();
  const dirIndex = new Map(); // lowercased encoded name -> sessions info

  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { /* none */ }
  for (const e of entries) {
    const files = sessionFiles(path.join(root, e.name));
    const info = { sessions: files.length, lastUsed: files.length ? files[0].mtime : null };
    dirIndex.set(e.name.toLowerCase(), info);
    let cwd = null;
    for (const f of files.slice(0, 4)) { cwd = cwdFromTranscript(f.p); if (cwd) break; }
    if (!cwd) continue;
    const resolved = path.resolve(cwd);
    const key = resolved.toLowerCase();
    const prev = byKey.get(key);
    if (!prev || (info.lastUsed || 0) > (prev.lastUsed || 0)) byKey.set(key, { path: resolved, ...info });
  }

  // Folders Claude Code knows about but that may have no saved chats yet.
  try {
    const j = JSON.parse(fs.readFileSync(claudeJsonPath(configDir, isDefault), 'utf8'));
    for (const p of Object.keys(j.projects || {})) {
      const resolved = path.resolve(p);
      const key = resolved.toLowerCase();
      if (byKey.has(key)) continue;
      const info = dirIndex.get(encodeProjectPath(resolved).toLowerCase()) || { sessions: 0, lastUsed: null };
      byKey.set(key, { path: resolved, ...info });
    }
  } catch { /* no .claude.json */ }

  return [...byKey.values()]
    .filter((p) => isDir(p.path))
    .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || a.path.localeCompare(b.path))
    .slice(0, 60);
}

function folderInfo(configDir, folder) {
  const files = sessionFiles(path.join(configDir, 'projects', encodeProjectPath(folder)));
  return { path: path.resolve(folder), sessions: files.length, lastUsed: files.length ? files[0].mtime : null, exists: isDir(folder) };
}

module.exports = { listProjects, folderInfo, isDir, encodeProjectPath, claudeJsonPath };
