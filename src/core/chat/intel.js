'use strict';
// Bridge to the intelligence layer (project memory, code index, model router), built in
// parallel in src/core/memory.js, codeIndex.js and router.js. Each call falls back to a
// simple local version when a module isn't there, so the chat engine always works.

const fs = require('fs');
const path = require('path');
const { tr } = require('../i18n');

function load(name) {
  try { return require(`../${name}`); } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(name)) return null;
    throw e;
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', '.venv', 'venv', '__pycache__', 'target', '.idea', '.vscode']);
const TEXT_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|json|md|txt|css|scss|html|py|rb|go|rs|java|kt|cs|php|c|h|cpp|hpp|sh|ps1|yml|yaml|toml|ini|sql|vue|svelte)$/i;

function walk(folder, { maxFiles = 2000, maxDepth = 8 } = {}) {
  const out = [];
  const visit = (dir, depth) => {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= maxFiles) return;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) visit(p, depth + 1); }
      else if (e.isFile() && TEXT_EXT.test(e.name)) out.push(p);
    }
  };
  visit(folder, 0);
  return out;
}

async function memoryFor(folder, { maxTokens = 1500 } = {}) {
  const m = load('memory');
  if (m && typeof m.forPrompt === 'function') {
    try { return String((await m.forPrompt(folder, { maxTokens })) || ''); } catch { return ''; }
  }
  return '';
}

// Fallback search: lines matching all query words, with a little context.
function grepSearch(folder, query, k) {
  const words = String(query || '').toLowerCase().split(/\W+/).filter((w) => w.length > 1).slice(0, 6);
  if (!words.length) return [];
  const hits = [];
  for (const file of walk(folder)) {
    let text;
    try {
      if (fs.statSync(file).size > 300 * 1024) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch { continue; }
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      const l = line.toLowerCase();
      const score = words.filter((w) => l.includes(w)).length;
      if (score === words.length || (words.length > 2 && score >= words.length - 1)) {
        const start = Math.max(0, i - 2);
        const end = Math.min(lines.length, i + 3);
        hits.push({ file: path.relative(folder, file).replace(/\\/g, '/'), start: start + 1, end, text: lines.slice(start, end).join('\n'), score });
      }
    });
    if (hits.length > k * 20) break;
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, k);
}

async function codeSearch(folder, query, k = 8) {
  const m = load('codeIndex');
  if (m && typeof m.search === 'function') {
    try { return await m.search(folder, query, k); } catch { /* fall back */ }
  }
  return grepSearch(folder, query, k);
}

async function routeSuggest({ text, folder, history }) {
  const m = load('router');
  if (m && typeof m.suggest === 'function') {
    try { return await m.suggest({ text, folder, history }); } catch { /* fall back */ }
  }
  const t = String(text || '');
  if (/\b(architect|design|refactor|debug|race|deadlock|security|migrat|plan)\w*/i.test(t) || t.length > 1500) return { model: 'opus', reason: tr('Looks like a complex task.') };
  if (t.length < 160 && !/[{}();=]/.test(t)) return { model: 'haiku', reason: tr('Short, simple request.') };
  return { model: 'sonnet', reason: tr('Everyday coding task.') };
}

// A small map of the folder for the API engine's stable prefix: top-level layout only.
function repoMap(folder, maxChars = 3000) {
  const files = walk(folder, { maxFiles: 400, maxDepth: 3 }).map((f) => path.relative(folder, f).replace(/\\/g, '/'));
  let text = files.join('\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n[…more files…]';
  return text;
}

module.exports = { memoryFor, codeSearch, routeSuggest, repoMap, walk, grepSearch };
