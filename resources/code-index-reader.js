'use strict';
// Reads Tally's local code index and searches it. Plain Node with no dependencies, so it runs
// both inside the app and in the Tally MCP server (started by Claude Code). Read-only: it only
// opens files that the index lists, inside folders the user indexed in Tally.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_SNIPPET_LINES = 200;
const MAX_SNIPPET_CHARS = 40 * 1024;
const RESULT_LINES = 60;

const norm = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
const folderKey = (folder) => crypto.createHash('sha1').update(norm(folder)).digest('hex').slice(0, 16);

// "parseHTTPRequest_v2" -> ["parse", "http", "request", "v2", "parsehttprequest_v2"]
function tokenize(text) {
  const out = [];
  const words = String(text || '').match(/[A-Za-z_$][A-Za-z0-9_$]*|\d+/g) || [];
  for (const w of words) {
    const lower = w.toLowerCase();
    if (lower.length < 2 || lower.length > 40) continue;
    const parts = w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_$]+/);
    if (parts.length > 1) for (const p of parts) { const l = p.toLowerCase(); if (l.length >= 2) out.push(l); }
    out.push(lower);
  }
  return out;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// Folders the user indexed: [{ folder, key, builtAt, files, chunks }]
function listIndexed(dir) {
  const list = readJson(path.join(dir, 'folders.json'));
  return Array.isArray(list) ? list.filter((f) => f && f.folder && f.key) : [];
}

function loadIndex(dir, folder) {
  if (!dir || !folder) return null;
  const idx = readJson(path.join(dir, folderKey(folder) + '.json'));
  return idx && idx.version === 1 && norm(idx.folder) === norm(folder) ? idx : null;
}

// The indexed folder that contains `p` (the deepest one), or null.
function indexedFolderFor(dir, p) {
  if (!p) return null;
  const target = norm(p);
  let best = null;
  for (const f of listIndexed(dir)) {
    const n = norm(f.folder);
    if (target === n || target.startsWith(n + path.sep.toLowerCase()) || target.startsWith(n + '/')) {
      if (!best || n.length > norm(best.folder).length) best = f;
    }
  }
  return best ? best.folder : null;
}

function readLines(file, start, end) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const s = Math.max(1, start);
  const e = Math.min(lines.length, end);
  let out = lines.slice(s - 1, e).join('\n');
  if (out.length > MAX_SNIPPET_CHARS) out = out.slice(0, MAX_SNIPPET_CHARS) + '\n… (cut)';
  return { text: out, start: s, end: Math.max(s, e), total: lines.length };
}

// BM25 over the index chunks, with boosts for symbol names and file paths.
function searchIndex(idx, query, k = 8) {
  if (!idx || !Array.isArray(idx.files)) return [];
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) return [];
  const chunks = [];
  for (const f of idx.files) for (const c of f.chunks || []) chunks.push({ f, c });
  if (!chunks.length) return [];
  const df = new Map();
  let totalLen = 0;
  for (const { c } of chunks) {
    totalLen += c.len || 1;
    for (const t of terms) if (c.terms && c.terms[t]) df.set(t, (df.get(t) || 0) + 1);
  }
  const N = chunks.length;
  const avg = totalLen / N;
  const K1 = 1.2;
  const B = 0.75;
  const scored = [];
  for (const { f, c } of chunks) {
    let score = 0;
    for (const t of terms) {
      const tf = c.terms ? c.terms[t] || 0 : 0;
      if (!tf) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + B * ((c.len || 1) / avg))));
    }
    const lowerPath = f.path.toLowerCase();
    for (const t of terms) if (lowerPath.includes(t)) score += 0.6;
    for (const s of f.symbols || []) {
      if (s.line < c.start || s.line > c.end) continue;
      const name = s.name.toLowerCase();
      for (const t of terms) if (name === t) score += 3; else if (name.includes(t)) score += 1;
    }
    if (score > 0) scored.push({ f, c, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, Math.min(50, k))).map(({ f, c, score }) => ({ file: f.path, start: c.start, end: c.end, score: Math.round(score * 100) / 100 }));
}

// Results with their current text, read from disk and kept short.
function search(dir, folder, query, k = 8) {
  const idx = loadIndex(dir, folder);
  if (!idx) return [];
  const out = [];
  for (const r of searchIndex(idx, query, k)) {
    const abs = path.join(idx.folder, r.file);
    try {
      const end = Math.min(r.end, r.start + RESULT_LINES - 1);
      out.push({ file: r.file, start: r.start, end, text: readLines(abs, r.start, end).text, score: r.score });
    } catch { /* deleted since the index was built */ }
  }
  return out;
}

// A bounded slice of a file the index lists. Throws with a readable message otherwise.
function readSnippet(dir, folder, file, start = 1, end = start + 79) {
  const idx = loadIndex(dir, folder);
  if (!idx) throw new Error('That folder is not indexed in Tally.');
  const rel = path.isAbsolute(file) ? path.relative(idx.folder, file) : String(file);
  const clean = rel.split(/[\\/]+/).filter(Boolean).join('/');
  if (!clean || clean.startsWith('..')) throw new Error('Only files inside the indexed folder can be read.');
  const entry = idx.files.find((f) => f.path.toLowerCase() === clean.toLowerCase());
  if (!entry) throw new Error(`${clean} is not in the index (ignored, too big, binary or private).`);
  const s = Math.max(1, Math.floor(Number(start) || 1));
  const e = Math.min(s + MAX_SNIPPET_LINES - 1, Math.max(s, Math.floor(Number(end) || s)));
  const r = readLines(path.join(idx.folder, entry.path), s, e);
  return { file: entry.path, start: r.start, end: r.end, totalLines: r.total, text: r.text };
}

module.exports = { tokenize, folderKey, norm, listIndexed, loadIndex, indexedFolderFor, searchIndex, search, readSnippet, MAX_SNIPPET_LINES };
