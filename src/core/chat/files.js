'use strict';
// Files of a project for "@" in the text box: listed in the background, without what git
// ignores, and ranked by what the user has typed so far.

const fs = require('fs');
const path = require('path');
const { ALWAYS_IGNORED, PRIVATE, parseIgnore, ignored } = require('../codeIndex');

const MAX_FILES = 20000;
const KEEP_MS = 20000;
const AT_ONCE = 16; // folders read at the same time
// Pictures and PDFs can be cited too; these can not be read by anyone.
const USELESS = /\.(exe|dll|so|dylib|bin|class|jar|obj|o|pyc|zip|gz|7z|rar|tar|iso|woff2?|ttf|otf|eot|mp[34]|wav|mov|avi|webm|psd|wasm|sqlite|db|lock|map)$/i;

const lists = new Map(); // folder -> { at, files: Promise }

// Every file of a folder, up to max (a little over it when there are more).
async function read(folder, max = MAX_FILES) {
  const files = [];
  const queue = [{ dir: folder, rel: '', rules: [] }];
  const one = async ({ dir, rel, rules }) => {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.isFile() && e.name === '.gitignore')) {
      try { rules = rules.concat(parseIgnore(await fs.promises.readFile(path.join(dir, '.gitignore'), 'utf8'), rel)); } catch { /* unreadable */ }
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!ALWAYS_IGNORED.has(e.name) && !ignored(rules, child, true)) queue.push({ dir: path.join(dir, e.name), rel: child, rules });
      } else if (e.isFile() && e.name !== '.git' && !USELESS.test(e.name) && !PRIVATE.test(child) && !ignored(rules, child, false)) files.push(child);
    }
  };
  while (queue.length && files.length < max) await Promise.all(queue.splice(0, AT_ONCE).map(one));
  return files.slice(0, max);
}

function list(folder) {
  const key = path.resolve(folder);
  if (path.parse(key).root === key) return Promise.resolve([]); // never a whole drive
  const hit = lists.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.files;
  const files = read(key);
  lists.set(key, { at: Date.now(), files });
  if (lists.size > 5) lists.delete(lists.keys().next().value);
  return files;
}

// How well a path answers what was typed: higher is better, -1 is no match. Among equals the
// name with less left to type wins, then the one closer to the top.
function score(file, query) {
  if (!query) return 0;
  const p = file.toLowerCase();
  const name = p.slice(p.lastIndexOf('/', p.length - 2) + 1);
  if (p.startsWith(query)) return 500 - Math.min(90, p.length - query.length);
  const far = Math.min(60, Math.abs(name.length - query.length)) + Math.min(30, p.split('/').length);
  if (name.startsWith(query)) return 400 - far;
  if (name.includes(query)) return 300 - far;
  if (p.includes(query)) return 200 - far;
  // Every letter in order: "chjs" finds "chat.js".
  let i = 0;
  for (const c of name) if (c === query[i]) i++;
  return i === query.length && query.length > 1 ? 100 - far : -1;
}

// The best matches for what was typed after "@". Folders end in "/", to go on typing inside
// them. recent: files of this chat, shown first while nothing is typed.
function find(files, typed, { recent = [], max = 30 } = {}) {
  const query = String(typed || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const folders = new Set();
  for (const f of files) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) folders.add(f.slice(0, i + 1));
  const known = new Set(files);
  const first = query ? [] : recent.filter((f) => known.has(f));
  const rest = [...folders, ...files]
    .filter((f) => !(f.endsWith('/') && f.toLowerCase() === query) && !first.includes(f) && (query || !f.slice(0, -1).includes('/'))) // nothing typed: what is at the top
    .map((f) => [f, score(f, query)])
    .filter(([, s]) => s >= 0)
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]))
    .map(([f]) => f);
  return [...first, ...rest].slice(0, max);
}

module.exports = { read, list, find, score };
