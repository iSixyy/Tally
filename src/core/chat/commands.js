'use strict';
// What "/" offers in the text box of a chat: the commands and skills of Claude Code, its own
// and the user's. Claude Code lists them when a session starts. A chat without a session yet
// takes the project's from its .claude folders: starting Claude Code there just to ask would
// already run the hooks of the project.

const fs = require('fs');
const path = require('path');

// Tally has its own way for these, or they only do something in a terminal.
const HIDDEN = new Set(['agents', 'auto-mode-setup', 'autocompact', 'clear', 'color', 'compact', 'config', 'doctor', 'effort', 'fast', 'focus',
  'heapdump', 'list-agents', 'loop', 'mcp', 'model', 'output-style', 'reload-plugins', 'reload-skills', 'rename', 'workflow-launch-exec']);
const NAME = /^(?!__)[\p{L}\p{N}_][\p{L}\p{N}_:.-]*$/u;
const ORDER = ['project', 'user', 'plugin', 'claude'];
const MAX_FILES = 300;

const oneLine = (s, max = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
const sorted = (list) => list.sort((a, b) => ORDER.indexOf(a.from) - ORDER.indexOf(b.from) || a.name.localeCompare(b.name));

// The `commands` of Claude Code's initialize response as { name, description, hint, from }.
// from: 'project' and 'user' are the user's own, 'claude' comes with Claude Code.
function fromCli(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || !NAME.test(String(c.name || '')) || HIDDEN.has(c.name) || out.some((x) => x.name === c.name)) continue;
    const end = String(c.descriptionEnding || '');
    const text = String(c.description || '');
    const from = c.builtin ? 'claude' : ['project', 'user'].includes(c.source) ? c.source : String(c.name).includes(':') ? 'plugin' : 'claude';
    out.push({ name: c.name, description: oneLine(end && text.endsWith(end) ? text.slice(0, -end.length) : text), hint: oneLine(c.argumentHint, 80), from });
  }
  return sorted(out);
}

// The header of a command or skill file: "key: value" lines between two "---".
function frontmatter(text) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(src);
  const data = {};
  let key = null;
  for (const line of m ? m[1].split('\n') : []) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      data[key] = /^[|>][+-]?$/.test(kv[2]) ? '' : kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    } else if (key && /^\s+\S/.test(line)) data[key] = `${data[key]} ${line.trim()}`.trim();
  }
  return { data, body: m ? src.slice(m[0].length) : src };
}

function readHead(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(8192);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function entry(name, file, from) {
  const text = readHead(file);
  if (text == null || !NAME.test(name)) return null;
  const { data, body } = frontmatter(text);
  if (/^false$/i.test(data['user-invocable'] || '')) return null;
  const first = body.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean);
  return { name, description: oneLine(data.description || first), hint: oneLine(data['argument-hint'], 80), from };
}

// The folder itself and the ones above it, up to the root of its repository.
function upToRepo(folder) {
  const all = [];
  for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
    all.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return all;
    if (path.dirname(dir) === dir) return all.slice(0, 1); // not in a repository
  }
}

// The commands (.claude/commands/**/*.md, "sub/x.md" is "/sub:x") and skills
// (.claude/skills/<name>/SKILL.md) of a project, read from its files.
function fromFolder(folder) {
  const out = new Map();
  if (!folder) return [];
  const add = (c) => { if (c && !out.has(c.name) && out.size < MAX_FILES) out.set(c.name, c); };
  const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
  const visit = (dir, prefix, depth) => {
    for (const e of list(dir)) {
      if (e.isDirectory() && depth < 4) visit(path.join(dir, e.name), `${prefix}${e.name}:`, depth + 1);
      else if (/\.md$/i.test(e.name)) add(entry(prefix + e.name.replace(/\.md$/i, ''), path.join(dir, e.name), 'project'));
    }
  };
  for (const dir of upToRepo(folder)) {
    visit(path.join(dir, '.claude', 'commands'), '', 0);
    for (const e of list(path.join(dir, '.claude', 'skills'))) add(entry(e.name, path.join(dir, '.claude', 'skills', e.name, 'SKILL.md'), 'project'));
  }
  return [...out.values()];
}

// What a chat without a session can use: the project's own first, as Claude Code does.
function merge(project, general) {
  return sorted([...project, ...general.filter((c) => !project.some((p) => p.name === c.name))]);
}

module.exports = { fromCli, fromFolder, merge, frontmatter };
