'use strict';
// Shared chat history: each account's chat folders become directory junctions that point
// to the hub (the main ~/.claude), so every account sees and continues the same chats.
// Junctions need no admin rights on Windows.

const fs = require('fs');
const path = require('path');
const { tr } = require('./i18n');

// Folders Claude Code uses per conversation: transcripts, rewind checkpoints, todos and
// task lists, plans.
const SHARED_ITEMS = ['projects', 'file-history', 'todos', 'plans', 'tasks'];

function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function real(p) {
  try { return fs.realpathSync.native(p); } catch { return null; }
}

function isLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}

// True when both paths end up in the same place, through any link on the way.
function samePlace(a, b) {
  const [ra, rb] = [real(a), real(b)];
  return !!ra && !!rb && samePath(ra, rb);
}

// The folder does not have to be the link itself: people also link the whole account folder,
// or the main one to it. Merging a folder into itself would delete every chat in it.
function itemLinked(configDir, hub, item) {
  return samePlace(path.join(configDir, item), path.join(hub, item));
}

function status(configDir, hub) {
  if (samePath(configDir, hub)) return { hub: true, shared: true, items: {} };
  const items = {};
  for (const it of SHARED_ITEMS) items[it] = itemLinked(configDir, hub, it);
  return { hub: false, shared: SHARED_ITEMS.every((it) => items[it]), items };
}

function moveFile(src, dst) {
  try {
    fs.renameSync(src, dst);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e; // different drive: copy then delete
    fs.copyFileSync(src, dst);
    fs.unlinkSync(src);
  }
}

// Compares two files of the same size, in chunks because transcripts can be large.
function sameContent(a, b) {
  const chunk = 1024 * 1024;
  const bufA = Buffer.alloc(chunk);
  const bufB = Buffer.alloc(chunk);
  let fa;
  let fb;
  try {
    fa = fs.openSync(a, 'r');
    fb = fs.openSync(b, 'r');
    for (;;) {
      const na = fs.readSync(fa, bufA, 0, chunk, null);
      const nb = fs.readSync(fb, bufB, 0, chunk, null);
      if (na !== nb || bufA.compare(bufB, 0, nb, 0, na) !== 0) return false;
      if (na === 0) return true;
    }
  } finally {
    if (fa !== undefined) fs.closeSync(fa);
    if (fb !== undefined) fs.closeSync(fb);
  }
}

// Moves everything from src into dst. Name clashes keep the newer file in dst and
// park the other one in backupDir, so nothing is ever lost.
function mergeInto(src, dst, backupDir, stats) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (!isLink(s) && samePlace(s, d)) {
      if (!isLink(d)) continue; // src became a link to dst meanwhile: this is the only copy
      fs.unlinkSync(d); // the shared one was only a link to this one, which moves there now
    }
    if (e.isDirectory() && !isLink(s)) {
      mergeInto(s, d, path.join(backupDir, e.name), stats);
      try { fs.rmdirSync(s); } catch { /* not empty: something was kept */ }
      continue;
    }
    if (!fs.existsSync(d)) {
      moveFile(s, d);
      stats.moved++;
      continue;
    }
    const ss = fs.statSync(s);
    const ds = fs.statSync(d);
    const files = ss.isFile() && ds.isFile();
    if (ss.size === ds.size && (!files || sameContent(s, d))) {
      fs.unlinkSync(s); // already present
      stats.same++;
      continue;
    }
    fs.mkdirSync(backupDir, { recursive: true });
    if (ss.mtimeMs > ds.mtimeMs) {
      moveFile(d, path.join(backupDir, e.name));
      moveFile(s, d);
    } else {
      moveFile(s, path.join(backupDir, e.name));
    }
    stats.conflicts++;
  }
}

// Links one account to the hub, merging its existing chats into the shared history first.
function enable(configDir, hub) {
  const stats = { moved: 0, same: 0, conflicts: 0, backup: null };
  if (samePath(configDir, hub)) return stats;
  const inside = (parent, child) => { const r = path.relative(path.resolve(parent), path.resolve(child)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
  if (inside(hub, configDir) || inside(configDir, hub)) {
    throw new Error(tr('This account folder is nested with the main Claude folder; it cannot be linked.'));
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupRoot = path.join(hub, 'tally-merge-backups', path.basename(configDir) + '-' + stamp);
  for (const it of SHARED_ITEMS) {
    const p = path.join(configDir, it);
    const target = path.join(hub, it);
    fs.mkdirSync(target, { recursive: true });
    if (itemLinked(configDir, hub, it)) continue;
    if (isLink(p)) fs.unlinkSync(p); // stale link pointing elsewhere
    if (fs.existsSync(p)) {
      try {
        mergeInto(p, target, path.join(backupRoot, it), stats);
        if (isLink(p)) fs.unlinkSync(p); else fs.rmSync(p, { recursive: true, force: true });
      } catch (e) {
        const err = new Error(e.code === 'EBUSY' || e.code === 'EPERM'
          ? tr('Some chat files are in use. Close every Claude Code window of this account and try again.')
          : e.message);
        err.code = e.code;
        throw err;
      }
    }
    fs.symlinkSync(target, p, 'junction');
  }
  if (stats.conflicts) stats.backup = backupRoot;
  return stats;
}

// Unlinks an account: it gets its own empty chat folders again. Shared chats stay in the hub.
function disable(configDir, hub) {
  if (samePath(configDir, hub)) return;
  for (const it of SHARED_ITEMS) {
    const p = path.join(configDir, it);
    if (isLink(p)) fs.unlinkSync(p);
    fs.mkdirSync(p, { recursive: true });
  }
}

module.exports = { SHARED_ITEMS, status, enable, disable, real };
