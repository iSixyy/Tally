'use strict';
// Idea 6: files are not sent twice. For each chat Tally remembers which files the model has
// already seen and their hash. Reading an unchanged file again returns a short note; a
// changed one returns only the lines that differ. Paths can never leave the chat folder.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILE_BYTES = 400 * 1024;
const MAX_TRACKED = 200;

function hash(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

// Resolves rel inside folder, following symlinks, or throws.
function insideFolder(folder, rel) {
  const base = fs.realpathSync.native(folder);
  const target = path.resolve(base, String(rel || ''));
  let real;
  try { real = fs.realpathSync.native(target); } catch { throw new Error(`File not found: ${rel}`); }
  const r = path.relative(base, real);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('That path is outside the chat folder');
  return real;
}

// The changed region between two versions, by common prefix and suffix of lines.
function lineDiff(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
  const removed = a.slice(start, endA + 1);
  const added = b.slice(start, endB + 1);
  return { start: start + 1, removed, added };
}

class FileTracker {
  constructor(state) {
    this.seen = new Map(Object.entries((state && state.seen) || {})); // rel -> { hash, text }
  }

  toJSON() {
    return { seen: Object.fromEntries(this.seen) };
  }

  reset() { this.seen.clear(); }

  read(folder, rel) {
    const file = insideFolder(folder, rel);
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error(`${rel} is not a file`);
    if (st.size > MAX_FILE_BYTES) throw new Error(`${rel} is too big to read whole (${Math.round(st.size / 1024)} KB); search it instead`);
    const text = fs.readFileSync(file, 'utf8');
    const key = path.relative(fs.realpathSync.native(folder), file).replace(/\\/g, '/');
    const h = hash(text);
    const prev = this.seen.get(key);
    this.remember(key, h, text);
    if (!prev) return { kind: 'full', path: key, text };
    if (prev.hash === h) return { kind: 'unchanged', path: key, text: `${key} is unchanged since you last read it in this conversation; use that copy.` };
    const d = lineDiff(prev.text, text);
    const changed = d.removed.length + d.added.length;
    if (changed > 400 || changed > text.split('\n').length / 2) return { kind: 'full', path: key, text };
    const body = [
      `${key} changed since you last read it. Only the changed lines are shown (line ${d.start}):`,
      ...d.removed.map((l) => `- ${l}`),
      ...d.added.map((l) => `+ ${l}`),
    ].join('\n');
    return { kind: 'diff', path: key, text: body };
  }

  remember(key, h, text) {
    this.seen.delete(key);
    this.seen.set(key, { hash: h, text });
    while (this.seen.size > MAX_TRACKED) this.seen.delete(this.seen.keys().next().value);
  }
}

module.exports = { FileTracker, insideFolder, lineDiff, hash, MAX_FILE_BYTES };
