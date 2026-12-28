'use strict';
// Tally's own chat records, in userData/chats.json: title, account, folder, engine, model,
// budget, the chain of Claude Code sessions a chat went through (compactions start new
// ones), the branch it came from, and timestamps. API-engine histories live in one file
// per chat under userData/chats/, and so do the lines that commands changed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { clampBudget, DEFAULT_BUDGET } = require('./budget');
const { cleanStyle, cleanRule } = require('./answers');
const { join } = require('./changes');

const ID = /^[a-z0-9-]{8,64}$/i;
const SAVE_DELAY_MS = 1000;
const MAX_CHANGES = 4 * 1024 * 1024; // of one chat; the oldest ones go first

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

class ChatStore {
  constructor(userData) {
    this.file = path.join(userData, 'chats.json');
    this.dir = path.join(userData, 'chats');
    this.data = { version: 1, chats: {}, settings: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.chats && typeof raw.chats === 'object') this.data = { ...this.data, ...raw };
    } catch (e) {
      // A damaged file is kept aside instead of being overwritten.
      if (e.code !== 'ENOENT') { try { fs.copyFileSync(this.file, this.file + '.damaged'); } catch { /* ignore */ } }
    }
  }

  save() {
    writeJson(this.file, this.data);
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }

  // For changes that come many times per answer or outside a user action: one write a moment
  // later. A failed write (a virus scanner holding the file, say) is tried again.
  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveSoon(); this.flush(); }, SAVE_DELAY_MS);
    this.saveTimer.unref();
  }

  // Writes what is waiting. Never throws.
  flush() {
    if (!this.saveTimer) return;
    try { this.save(); } catch { /* the timer is still set and tries again */ }
  }

  settings() {
    return { budget: DEFAULT_BUDGET, summarizer: 'claude', ollamaModel: '', outputLimits: { enabled: false, bashChars: 30000, mcpTokens: 25000 }, permissionMode: 'default', ...this.data.settings };
  }

  updateSettings(patch) {
    const s = this.settings();
    if ('budget' in patch) s.budget = clampBudget(patch.budget);
    if ('summarizer' in patch) s.summarizer = patch.summarizer === 'ollama' ? 'ollama' : 'claude';
    if ('ollamaModel' in patch) s.ollamaModel = String(patch.ollamaModel || '').trim().slice(0, 120);
    if ('permissionMode' in patch) s.permissionMode = ['default', 'acceptEdits', 'auto', 'plan'].includes(patch.permissionMode) ? patch.permissionMode : 'default';
    if ('outputLimits' in patch && patch.outputLimits && typeof patch.outputLimits === 'object') {
      const o = patch.outputLimits;
      s.outputLimits = { enabled: !!o.enabled, bashChars: Number(o.bashChars) || 30000, mcpTokens: Number(o.mcpTokens) || 25000 };
    }
    this.data.settings = s;
    this.save();
    return s;
  }

  list() { return Object.values(this.data.chats); }

  get(id) { return ID.test(String(id)) ? this.data.chats[id] || null : null; }

  // model null = whatever Claude Code uses by default; effort null = the model's default.
  create({ accountId, folder, model, effort, mode, engine, title, sessions = [], adopted = null, parent = null, budget, answers, rule }) {
    const now = Date.now();
    const chat = {
      id: crypto.randomUUID(),
      title: String(title || '').slice(0, 120) || 'New chat',
      accountId,
      folder: path.resolve(folder),
      engine: engine === 'api' ? 'api' : 'cli',
      model: model ? String(model) : null,
      effort: effort ? String(effort) : null,
      mode: mode || this.settings().permissionMode, // default (ask), acceptEdits, auto, plan
      budget: clampBudget(budget || this.settings().budget),
      answers: cleanStyle(answers), // Normal, Brief or Thorough (answers.js)
      rule: cleanRule(rule), // the user's own rule for this chat
      allowed: [], // tools the user let run without asking, in this chat only
      sessions, // Claude Code session ids, oldest first; the last one is current
      ...(adopted ? { adopted } : {}), // the user's own Claude Code chat this one continues
      parent, // { chatId, messageId } for a branch
      contextTokens: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.data.chats[chat.id] = chat;
    this.save();
    return chat;
  }

  // later: write it to disk a moment later (see saveSoon).
  update(id, patch, { later = false } = {}) {
    const chat = this.get(id);
    if (!chat) return null;
    const allowed = ['title', 'accountId', 'model', 'effort', 'mode', 'budget', 'sessions', 'contextTokens', 'seed', 'compactions',
      'saving', // what compactions and branches avoid re-reading (savings.js)
      'cuts', // { sessionId: message id }: that message and what follows it were edited away
      'resumeAt', // { session, at }: where the next start continues from
      'pendingFresh', // the next start is a new session seeded with `seed`
      'base', // context a fresh session already has at its first answer
      'replaced', // sessions an edit left behind, hidden from the history list
      'answers', 'rule', // how Claude answers in this chat (answers.js)
      'allowed', // tool names allowed without asking in this chat
      'places']; // other folders Claude worked in (folderWatch.js)
    for (const k of allowed) if (k in patch) chat[k] = k === 'budget' ? clampBudget(patch[k]) : patch[k];
    chat.updatedAt = Date.now();
    if (later) this.saveSoon(); else this.save();
    return chat;
  }

  remove(id) {
    if (!this.get(id)) return false;
    delete this.data.chats[id];
    this.save();
    for (const file of [this.stateFile(id), this.changesFile(id)]) { try { fs.unlinkSync(file); } catch { /* none */ } }
    return true;
  }

  // Which Tally chat already continues a Claude Code session, if any.
  bySession(sessionId) {
    return this.list().find((c) => Array.isArray(c.sessions) && c.sessions.includes(sessionId)) || null;
  }

  stateFile(id) { return path.join(this.dir, `${id}.json`); }

  readState(id) {
    try { return JSON.parse(fs.readFileSync(this.stateFile(id), 'utf8')); } catch { return null; }
  }

  writeState(id, state) { writeJson(this.stateFile(id), state); }

  // What commands and subagents changed in files. Claude Code does not save it with the chat, so
  // Tally does: one line per tool each time something is found.
  changesFile(id) { return path.join(this.dir, `${id}.changes.jsonl`); }

  addChanges(id, toolId, changes) {
    if (!this.get(id)) return;
    const file = this.changesFile(id);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.appendFileSync(file, JSON.stringify({ id: toolId, changes }) + '\n', { mode: 0o600 });
      if (fs.statSync(file).size <= MAX_CHANGES) return;
      const text = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file + '.tmp', text.slice(text.indexOf('\n', text.length - MAX_CHANGES / 2) + 1), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    } catch { /* the chat only shows less when it is opened again */ }
  }

  // tool id -> its changes
  readChanges(id) {
    const out = new Map();
    let text = '';
    try { text = fs.readFileSync(this.changesFile(id), 'utf8'); } catch { /* none */ }
    for (const line of text.split('\n')) {
      let o = null;
      try { o = line && JSON.parse(line); } catch { /* cut short */ }
      if (o && o.id && Array.isArray(o.changes)) out.set(o.id, join(out.get(o.id), o.changes));
    }
    return out;
  }
}

module.exports = { ChatStore };
