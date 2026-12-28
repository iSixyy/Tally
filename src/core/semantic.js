'use strict';
// Smart chat search: each chat gets a short summary (its names, folder and first prompts),
// turned into an embedding by a local Ollama model and kept in an index file in userData.
// Searching compares the embedding of the question with them. Nothing leaves the computer.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tr } = require('./i18n');

const HEAD = 256 * 1024; // the first prompts are at the start; chats can be hundreds of MB
const PROMPTS = 3;
const PROMPT_CHARS = 300;
const SUMMARY_CHARS = 1500;
const BATCH = 16;

const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

function readHead(file, bytes = HEAD) {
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

// What the person typed, not tool results, commands or injected context.
function userPrompts(text, max = PROMPTS) {
  const out = [];
  for (const line of text.split('\n')) {
    if (out.length >= max) break;
    if (!line.includes('"user"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.type !== 'user' || o.isMeta || !o.message) continue;
    const c = o.message.content;
    let t = '';
    if (typeof c === 'string') t = c;
    else if (Array.isArray(c)) t = c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ');
    t = t.replace(/\s+/g, ' ').trim();
    if (!t || t.startsWith('<')) continue; // <command-name>, <system-reminder>, …
    out.push(t.slice(0, PROMPT_CHARS));
  }
  return out;
}

function summaryText(s, prompts) {
  return [s.name, s.title, folderName(s.folder), ...prompts].filter(Boolean).join('\n').slice(0, SUMMARY_CHARS);
}

function normalize(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => Math.round((x / n) * 1e5) / 1e5);
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length && i < b.length; i++) s += a[i] * b[i]; return s; };
const hash = (t) => crypto.createHash('sha1').update(t).digest('hex');

class SemanticIndex {
  // embed(model, texts) -> Promise<number[][]>
  constructor(file, { embed, read = readHead } = {}) {
    this.file = file;
    this.embed = embed;
    this.read = read;
    this.data = null;
    this.building = null;
    this.progress = null;
  }

  load() {
    if (this.data) return this.data;
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = null; }
    if (!this.data || typeof this.data.items !== 'object') this.data = { model: null, items: {} };
    return this.data;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }

  status() {
    const d = this.load();
    return { model: d.model, indexed: Object.values(d.items).filter((i) => i.v).length, building: !!this.building, progress: this.progress };
  }

  // sessions: [{ id, file, name, title, folder, size, lastUsed }]. Only new or changed
  // summaries are embedded; chats that are gone are dropped. Cancellable between batches.
  build(sessions, { model, onProgress = () => {}, signal = {} } = {}) {
    if (this.building) return this.building;
    this.building = this.run(sessions, { model, onProgress, signal }).finally(() => { this.building = null; this.progress = null; });
    return this.building;
  }

  async run(sessions, { model, onProgress, signal }) {
    const d = this.load();
    if (d.model !== model) { d.model = model; d.items = {}; }
    const wanted = new Set(sessions.map((s) => s.id));
    for (const id of Object.keys(d.items)) if (!wanted.has(id)) delete d.items[id];
    const queue = [];
    for (const s of sessions) {
      const item = d.items[s.id];
      const stamp = s.size + '|' + s.lastUsed + '|' + (s.name || '');
      if (item && item.stamp === stamp && item.v) continue;
      const text = summaryText(s, s.file ? userPrompts(this.read(s.file)) : []);
      if (!text) continue;
      const h = hash(text);
      if (item && item.hash === h && item.v) { item.stamp = stamp; continue; }
      queue.push({ id: s.id, stamp, hash: h, text });
    }
    let done = 0;
    this.progress = { done, total: queue.length };
    onProgress(this.progress);
    for (let i = 0; i < queue.length; i += BATCH) {
      if (signal.cancelled) break;
      const batch = queue.slice(i, i + BATCH);
      const vectors = await this.embed(model, batch.map((b) => b.text));
      batch.forEach((b, k) => { d.items[b.id] = { stamp: b.stamp, hash: b.hash, v: normalize(vectors[k]) }; });
      done += batch.length;
      this.progress = { done, total: queue.length };
      onProgress(this.progress);
      this.save();
    }
    this.save();
    return { embedded: done, queued: queue.length, indexed: Object.values(d.items).filter((x) => x.v).length, cancelled: !!signal.cancelled };
  }

  // Chats ranked by how close their summary is to the question.
  async search(query, { model, limit = 60 } = {}) {
    const d = this.load();
    if (!d.model || d.model !== model) throw new Error(tr('Build the search index first'));
    const q = String(query || '').trim().slice(0, 500);
    if (!q) return [];
    const [v] = await this.embed(model, [q]);
    const qv = normalize(v);
    return Object.entries(d.items)
      .filter(([, item]) => item.v)
      .map(([id, item]) => ({ id, score: Math.round(dot(qv, item.v) * 1000) / 1000 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}

// Finds the transcript of each chat id under the given chat folders.
function sessionFiles(roots) {
  const out = new Map();
  for (const root of roots) {
    let dirs;
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { continue; }
    for (const dir of dirs) {
      let names;
      try { names = fs.readdirSync(path.join(root, dir.name)); } catch { continue; }
      for (const n of names) if (n.endsWith('.jsonl')) out.set(n.slice(0, -6), path.join(root, dir.name, n));
    }
  }
  return out;
}

module.exports = { SemanticIndex, userPrompts, summaryText, normalize, sessionFiles };
