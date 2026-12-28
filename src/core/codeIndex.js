'use strict';
// Local code index per project folder: files that git would keep (respecting .gitignore),
// cut into chunks with term counts and symbol names, so a model can fetch the few relevant
// snippets instead of reading whole files. Built on this computer, stored in Tally's data
// folder, updated incrementally (unchanged files are reused). Nothing leaves the PC.

const fs = require('fs');
const path = require('path');
const reader = require('../../resources/code-index-reader');
const { tr } = require('./i18n');

const MAX_FILES = 20000;
const MAX_FILE_BYTES = 512 * 1024;
const CHUNK_LINES = 60;
const CHUNK_OVERLAP = 10;
const MAX_TERMS = 200;

const ALWAYS_IGNORED = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', 'coverage', 'vendor',
  'target', '__pycache__', '.venv', 'venv', '.idea', '.vscode', '.cache', '.turbo', '.gradle', 'bin', 'obj']);
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|bmp|svgz|pdf|zip|gz|7z|rar|tar|exe|dll|so|dylib|bin|class|jar|woff2?|ttf|otf|eot|mp[34]|wav|mov|avi|webm|psd|lock|map|min\.js|wasm|sqlite|db)$/i;
// Never indexed, so the MCP can never hand them to a model.
const PRIVATE = /(^|[\\/])(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|ed25519|ecdsa)(\.pub)?|\.npmrc|\.pypirc|\.netrc|credentials(\.json)?|\.credentials\.json|secrets?\.(json|ya?ml))$/i;

let baseDir = null;

/** Where indexes are stored (Tally's data folder + /code-index). Called once by the main process. */
function configure({ dir }) { baseDir = dir; }
function indexDir() { return baseDir; }

// ---------- .gitignore (the common subset: globs, **, dir/, !negation, anchored /) ----------
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}

function parseIgnore(text, base = '') {
  const rules = [];
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.startsWith('/') || line.includes('/');
    line = line.replace(/^\//, '');
    const body = globToRegExp(line);
    const prefix = base ? base.replace(/[.+^${}()|[\]\\]/g, '\\$&') + '/' : '';
    const re = new RegExp('^' + prefix + (anchored ? '' : '(?:.*/)?') + body + '(?:/.*)?$');
    rules.push({ re, negate, dirOnly });
  }
  return rules;
}

function ignored(rules, rel, isDir) {
  let out = false;
  for (const r of rules) {
    // Folders are checked before the walk goes into them, so "dir/" rules only need folders.
    if (r.dirOnly && !isDir) continue;
    if (r.re.test(rel)) out = !r.negate;
  }
  return out;
}

// ---------- symbols ----------
const SYMBOL_PATTERNS = [
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, 'function'],
  [/^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, 'type'],
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*class\s+([A-Za-z_]\w*)\s*[:(]/, 'class'],
  [/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 'function'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*(?:pub\s+)?(?:struct|enum|trait|impl)\s+([A-Za-z_]\w*)/, 'type'],
  [/^\s*(?:public|private|protected|internal|static|\s)*(?:class|interface|record|struct)\s+([A-Za-z_]\w*)/, 'class'],
  [/^\s*(?:static\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/, 'method'],
];

function symbolsOf(lines) {
  const out = [];
  for (let i = 0; i < lines.length && out.length < 500; i++) {
    const line = lines[i];
    if (line.length > 400) continue;
    for (const [re, kind] of SYMBOL_PATTERNS) {
      const m = line.match(re);
      if (m && !/^(if|for|while|switch|catch|return|function)$/.test(m[1])) { out.push({ name: m[1], kind, line: i + 1 }); break; }
    }
  }
  return out;
}

function chunksOf(lines) {
  const out = [];
  const step = CHUNK_LINES - CHUNK_OVERLAP;
  for (let start = 0; start < lines.length; start += step) {
    const end = Math.min(lines.length, start + CHUNK_LINES);
    const counts = {};
    let len = 0;
    for (let i = start; i < end; i++) for (const t of reader.tokenize(lines[i])) { counts[t] = (counts[t] || 0) + 1; len++; }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, MAX_TERMS);
    if (top.length) out.push({ start: start + 1, end, len: Math.max(1, len), terms: Object.fromEntries(top) });
    if (end >= lines.length) break;
  }
  return out;
}

// ---------- walk ----------
function walk(folder, { maxFiles = MAX_FILES } = {}) {
  const files = [];
  let truncated = false;
  const visit = (dir, rel, rules) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    let local = rules;
    if (entries.some((e) => e.isFile() && e.name === '.gitignore')) {
      try { local = rules.concat(parseIgnore(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), rel)); } catch { /* unreadable */ }
    }
    for (const e of entries) {
      if (files.length >= maxFiles) { truncated = true; return; }
      if (e.isSymbolicLink()) continue;
      const childRel = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (ALWAYS_IGNORED.has(e.name) || ignored(local, childRel, true)) continue;
        visit(path.join(dir, e.name), childRel, local);
      } else if (e.isFile()) {
        if (BINARY_EXT.test(e.name) || PRIVATE.test(childRel) || ignored(local, childRel, false)) continue;
        files.push(childRel);
      }
    }
  };
  visit(folder, '', []);
  return { files, truncated };
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function validFolder(folder) {
  const abs = path.resolve(String(folder || ''));
  if (!folder || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(tr('That folder does not exist.'));
  if (path.parse(abs).root === abs) throw new Error(tr('Pick a project folder, not a whole drive.'));
  return abs;
}

/**
 * Builds or updates the index of a folder. Unchanged files are reused.
 * @returns {Promise<{ folder, files, chunks, reused, truncated, builtAt }>}
 */
async function build(folder, { onProgress, signal, dir = baseDir } = {}) {
  if (!dir) throw new Error(tr('The code index is not configured.'));
  const abs = validFolder(folder);
  const prev = reader.loadIndex(dir, abs);
  const old = new Map(((prev && prev.files) || []).map((f) => [f.path, f]));
  const { files, truncated } = walk(abs);
  const out = [];
  let reused = 0;
  for (let i = 0; i < files.length; i++) {
    if (signal && signal.cancelled) throw new Error(tr('Cancelled'));
    const rel = files[i];
    const full = path.join(abs, rel);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.size > MAX_FILE_BYTES || st.size === 0) continue;
    const before = old.get(rel);
    if (before && before.size === st.size && before.mtime === st.mtimeMs) { out.push(before); reused++; continue; }
    let buf;
    try { buf = fs.readFileSync(full); } catch { continue; }
    if (looksBinary(buf)) continue;
    const lines = buf.toString('utf8').split(/\r?\n/);
    out.push({ path: rel, size: st.size, mtime: st.mtimeMs, lines: lines.length, symbols: symbolsOf(lines), chunks: chunksOf(lines) });
    if (onProgress && i % 50 === 0) onProgress({ done: i, total: files.length });
    if (i % 25 === 0) await new Promise((r) => setImmediate(r));
  }
  const idx = { version: 1, folder: abs, builtAt: Date.now(), truncated, files: out };
  writeJson(path.join(dir, reader.folderKey(abs) + '.json'), idx);
  const chunks = out.reduce((s, f) => s + f.chunks.length, 0);
  const list = reader.listIndexed(dir).filter((f) => reader.norm(f.folder) !== reader.norm(abs));
  list.push({ folder: abs, key: reader.folderKey(abs), builtAt: idx.builtAt, files: out.length, chunks, truncated });
  writeJson(path.join(dir, 'folders.json'), list);
  if (onProgress) onProgress({ done: files.length, total: files.length, finished: true });
  return { folder: abs, files: out.length, chunks, reused, truncated, builtAt: idx.builtAt };
}

function remove(folder, { dir = baseDir } = {}) {
  if (!dir) return false;
  try { fs.unlinkSync(path.join(dir, reader.folderKey(folder) + '.json')); } catch { /* not there */ }
  const list = reader.listIndexed(dir);
  const next = list.filter((f) => reader.norm(f.folder) !== reader.norm(folder));
  if (next.length !== list.length) writeJson(path.join(dir, 'folders.json'), next);
  return next.length !== list.length;
}

/** Index status of a folder: { indexed, files, chunks, builtAt, truncated }. */
function status(folder, { dir = baseDir } = {}) {
  const hit = dir && folder ? reader.listIndexed(dir).find((f) => reader.norm(f.folder) === reader.norm(folder)) : null;
  return hit ? { indexed: true, ...hit } : { indexed: false, folder: folder || null };
}

function list({ dir = baseDir } = {}) { return dir ? reader.listIndexed(dir) : []; }

/**
 * Contract: search(folder, query, k) -> [{ file, start, end, text, score }]
 * Synchronous; returns [] when the folder is not indexed or nothing matches.
 */
function search(folder, query, k = 8) {
  if (!baseDir || !folder) return [];
  try { return reader.search(baseDir, folder, query, k); } catch { return []; }
}

module.exports = { configure, indexDir, build, remove, status, list, search, walk, parseIgnore, ignored, symbolsOf, chunksOf, MAX_FILE_BYTES, ALWAYS_IGNORED, PRIVATE };
