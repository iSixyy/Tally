'use strict';
// Prompt library and CLAUDE.md templates, kept in Tally's data folder. Templates can be
// applied to a project folder; an existing CLAUDE.md is never overwritten silently and is
// backed up before it changes.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJsonAtomic } = require('./integration');
const { tr, mark } = require('./i18n');

const KINDS = ['prompt', 'claudemd'];
const MAX_BODY = 200 * 1024;

const STARTERS = [
  {
    kind: 'prompt',
    title: mark('Careful code review'),
    tags: [mark('review')],
    body: mark('Review the changes on this branch for correctness bugs first, then readability. For each finding give the file and line, what goes wrong and a concrete fix. Skip style nits unless they hide a bug.'),
  },
  {
    kind: 'claudemd',
    title: mark('Project basics'),
    tags: [mark('starter')],
    body: mark('# Project notes for Claude\n\n## Commands\n- Install: `npm ci`\n- Test: `npm test`\n- Lint: `npm run lint`\n\n## Conventions\n- Keep changes small and focused.\n- Add tests for new logic.\n- Never commit secrets.\n'),
  },
];

function clean(item) {
  const kind = KINDS.includes(item.kind) ? item.kind : 'prompt';
  const title = String(item.title || '').trim().slice(0, 120) || (kind === 'prompt' ? tr('Untitled prompt') : tr('Untitled template'));
  const tags = [...new Set((Array.isArray(item.tags) ? item.tags : String(item.tags || '').split(','))
    .map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 12);
  const body = String(item.body || '');
  if (body.length > MAX_BODY) throw new Error(tr('That text is too long (200 KB max).'));
  return { kind, title, tags, body };
}

class Library {
  constructor(file) {
    this.file = file;
    this.items = null;
  }

  load() {
    if (this.items) return this.items;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.items = Array.isArray(data.items) ? data.items : [];
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(tr('The library file could not be read: {error}', { error: e.message }), { cause: e });
      const now = Date.now();
      // Starters sit in the past, so anything the user saves is always listed above them.
      this.items = STARTERS.map((s, i) => ({ id: crypto.randomUUID(), ...s, title: tr(s.title), body: tr(s.body), tags: s.tags.map((t) => tr(t)), createdAt: now - STARTERS.length + i, updatedAt: now - STARTERS.length + i }));
      this.persist();
    }
    return this.items;
  }

  persist() {
    writeJsonAtomic(this.file, { version: 1, items: this.items });
  }

  list() {
    return [...this.load()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id) {
    return this.load().find((x) => x.id === id) || null;
  }

  save(item) {
    const items = this.load();
    const data = clean(item);
    // Strictly newer than every item, so two saves in the same millisecond keep their order.
    const now = Math.max(Date.now(), ...items.map((x) => (x.updatedAt || 0) + 1));
    const existing = item.id && items.find((x) => x.id === item.id);
    if (existing) Object.assign(existing, data, { updatedAt: now });
    else items.push({ id: crypto.randomUUID(), ...data, createdAt: now, updatedAt: now });
    this.persist();
    return existing || items[items.length - 1];
  }

  remove(id) {
    const items = this.load();
    const i = items.findIndex((x) => x.id === id);
    if (i < 0) return false;
    items.splice(i, 1);
    this.persist();
    return true;
  }
}

// What applying a template to `folder` would find there.
function preview(folder) {
  const file = path.join(folder, 'CLAUDE.md');
  if (!fs.statSync(folder).isDirectory()) throw new Error(tr('That is not a folder.'));
  const exists = fs.existsSync(file);
  return { file, exists, current: exists ? fs.readFileSync(file, 'utf8').slice(0, 20000) : '' };
}

// mode: create (only if there is no CLAUDE.md) | replace | append. replace and append back up
// the existing file as CLAUDE.md.<stamp>.bak first.
function applyTemplate(folder, body, mode) {
  const { file, exists } = preview(folder);
  const current = exists ? fs.readFileSync(file, 'utf8') : ''; // the whole file, not the preview
  if (!['create', 'replace', 'append'].includes(mode)) throw new Error(tr('Choose how to apply the template.'));
  if (exists && mode === 'create') throw new Error(tr('This folder already has a CLAUDE.md. Choose replace or append.'));
  let backup = null;
  if (exists) {
    backup = `${file}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
    fs.copyFileSync(file, backup);
  }
  const text = exists && mode === 'append'
    ? current.replace(/\s*$/, '') + '\n\n' + String(body).replace(/^\s+/, '')
    : String(body);
  fs.writeFileSync(file, text.endsWith('\n') ? text : text + '\n');
  return { file, backup, mode: exists ? mode : 'create' };
}

module.exports = { Library, preview, applyTemplate, KINDS };
