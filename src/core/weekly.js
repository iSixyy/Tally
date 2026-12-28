'use strict';
// "What you worked on this week", written by a model from a short digest of the week's
// Claude Code chats: their folders, names, first and last prompts, size and whether they
// are still open. Ollama (local) by default, or the Anthropic API with the user's key.

const fs = require('fs');
const path = require('path');
const { userPrompts } = require('./semantic');
const { CURRENT_MODELS } = require('./pricing');
const I18N = require('./i18n');

const { tr } = I18N;

const WEEK = 7 * 24 * 3600 * 1000;
const END = 128 * 1024;
const MAX_CHATS = 40;
const PROMPT_CHARS = 160;
const DIGEST_CHARS = 12000;
const ANTHROPIC_MODEL = CURRENT_MODELS.opus;

function readEnds(file, size) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const read = (from, len) => { const b = Buffer.alloc(len); return b.toString('utf8', 0, fs.readSync(fd, b, 0, len, from)); };
    if (size <= 2 * END) { const all = read(0, size); return { head: all, tail: all }; }
    return { head: read(0, END), tail: read(size - END, END) };
  } catch {
    return { head: '', tail: '' };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

const folderName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
const clip = (t) => (t.length > PROMPT_CHARS ? t.slice(0, PROMPT_CHARS - 1) + '…' : t);

// chats: [{ id, file, name, title, folder, size, lastUsed, open }] (newest first or not).
function digest(chats, { now = Date.now(), read = readEnds } = {}) {
  const week = chats.filter((c) => c.lastUsed >= now - WEEK).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, MAX_CHATS);
  const byFolder = new Map();
  for (const c of week) {
    const ends = c.file ? read(c.file, c.size) : { head: '', tail: '' };
    const first = userPrompts(ends.head, 2);
    const lastAll = userPrompts(ends.tail, 50);
    const last = lastAll.length ? lastAll[lastAll.length - 1] : null;
    const item = {
      name: c.name || c.title || null,
      first: first.map(clip),
      last: last && !first.includes(last) ? clip(last) : null,
      sizeMb: Math.round((c.size || 0) / 1e5) / 10,
      day: new Date(c.lastUsed).toLocaleDateString('en-US', { weekday: 'short' }),
      open: !!c.open,
    };
    const key = folderName(c.folder);
    if (!byFolder.has(key)) byFolder.set(key, []);
    byFolder.get(key).push(item);
  }
  const lines = [];
  for (const [folder, items] of byFolder) {
    lines.push(`## ${folder} (${items.length} chat${items.length === 1 ? '' : 's'})`);
    for (const it of items) {
      const tags = [it.day, it.sizeMb >= 5 ? `long (${it.sizeMb} MB)` : null, it.open ? 'still open' : null].filter(Boolean).join(', ');
      lines.push(`- ${it.name ? JSON.stringify(it.name) : 'Untitled'} [${tags}]`);
      for (const p of it.first) lines.push(`  - asked: ${p}`);
      if (it.last) lines.push(`  - last: ${it.last}`);
    }
  }
  let text = lines.join('\n');
  if (text.length > DIGEST_CHARS) text = text.slice(0, DIGEST_CHARS) + '\n(cut for length)';
  return { text, chats: week.length, folders: byFolder.size, from: now - WEEK, to: now };
}

// The recap is for the user, so it comes in the language of the app.
const system = () => [
  'You write a short weekly recap for a developer from a digest of their Claude Code chats.',
  `Use only what the digest says; do not invent work. Write in ${I18N.LANGUAGES[I18N.language].english}, in Markdown, with these sections:`,
  `"## ${tr('What you worked on')}" (one bullet per project folder, one sentence each),`,
  `"## ${tr('Main tasks')}" (up to 6 bullets), and`,
  `"## ${tr('Long or unfinished chats')}" (chats marked long or still open, with what seems left to do).`,
  'Keep it under 250 words. No preamble.',
].join(' ');

function prompt(d) {
  return `Digest of the last 7 days (${d.chats} chats in ${d.folders} folders):\n\n${d.text}`;
}

async function withOllama(d, { url, model, chat }) {
  return chat(url, model, [{ role: 'system', content: system() }, { role: 'user', content: prompt(d) }]);
}

async function withAnthropic(d, { key, makeClient }) {
  const client = makeClient(key);
  const res = await client.beta.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: system(),
    messages: [{ role: 'user', content: prompt(d) }],
  });
  if (res.stop_reason === 'refusal') throw new Error(tr('The model declined to write this summary.'));
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  if (!text) throw new Error(tr('The model returned no text.'));
  return { text, model: res.model || ANTHROPIC_MODEL };
}

function anthropicClient(key) {
  const Anthropic = require('@anthropic-ai/sdk');
  return new Anthropic({ apiKey: key, maxRetries: 1, timeout: 120000 });
}

class Weekly {
  constructor(file) { this.file = file; }

  latest() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; }
  }

  save(result) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(result, null, 2));
    fs.renameSync(tmp, this.file);
  }

  // opts: { provider: 'ollama'|'anthropic', ollama: { url, model, chat }, anthropic: { key, makeClient } }
  async generate(chats, opts) {
    const d = digest(chats, { now: opts.now });
    if (!d.chats) throw new Error(tr('No Claude Code chats in the last 7 days.'));
    let text;
    let model;
    if (opts.provider === 'anthropic') {
      if (!opts.anthropic || !opts.anthropic.key) throw new Error(tr('Add an Anthropic API key first.'));
      ({ text, model } = await withAnthropic(d, { makeClient: anthropicClient, ...opts.anthropic }));
    } else {
      if (!opts.ollama || !opts.ollama.model) throw new Error(tr('No Ollama chat model found. Run: ollama pull llama3.2'));
      text = await withOllama(d, opts.ollama);
      model = opts.ollama.model;
    }
    const result = { at: Date.now(), provider: opts.provider === 'anthropic' ? 'anthropic' : 'ollama', model, chats: d.chats, folders: d.folders, from: d.from, to: d.to, text: String(text).trim() };
    this.save(result);
    return result;
  }
}

module.exports = { Weekly, digest, system, ANTHROPIC_MODEL };
