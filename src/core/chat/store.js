'use strict';
// Tally's own chat records, in userData/chats.json: title, account, folder, engine, model,
// budget, the chain of Claude Code sessions a chat went through (compactions start new
// ones), the branch it came from, and timestamps. API-engine histories live in one file
// per chat under userData/chats/.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { clampBudget, DEFAULT_BUDGET } = require('./budget');

const ID = /^[a-z0-9-]{8,64}$/i;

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

  save() { writeJson(this.file, this.data); }

  settings() {
    return { budget: DEFAULT_BUDGET, summarizer: 'claude', ollamaModel: '', outputLimits: { enabled: false, bashChars: 30000, mcpTokens: 25000 }, permissionMode: 'default', ...this.data.settings };
  }

  updateSettings(patch) {
    const s = this.settings();
    if ('budget' in patch) s.budget = clampBudget(patch.budget);
    if ('summarizer' in patch) s.summarizer = patch.summarizer === 'ollama' ? 'ollama' : 'claude';
    if ('ollamaModel' in patch) s.ollamaModel = String(patch.ollamaModel || '').trim().slice(0, 120);
    if ('permissionMode' in patch) s.permissionMode = ['default', 'acceptEdits', 'plan'].includes(patch.permissionMode) ? patch.permissionMode : 'default';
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
  create({ accountId, folder, model, effort, engine, title, sessions = [], parent = null, budget }) {
    const now = Date.now();
    const chat = {
      id: crypto.randomUUID(),
      title: String(title || '').slice(0, 120) || 'New chat',
      accountId,
      folder: path.resolve(folder),
      engine: engine === 'api' ? 'api' : 'cli',
      model: model ? String(model) : null,
      effort: effort ? String(effort) : null,
      budget: clampBudget(budget || this.settings().budget),
      sessions, // Claude Code session ids, oldest first; the last one is current
      parent, // { chatId, messageId } for a branch
      contextTokens: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.data.chats[chat.id] = chat;
    this.save();
    return chat;
  }

  update(id, patch) {
    const chat = this.get(id);
    if (!chat) return null;
    const allowed = ['title', 'model', 'effort', 'budget', 'sessions', 'contextTokens', 'seed', 'compactions', 'saving'];
    for (const k of allowed) if (k in patch) chat[k] = k === 'budget' ? clampBudget(patch[k]) : patch[k];
    chat.updatedAt = Date.now();
    this.save();
    return chat;
  }

  remove(id) {
    if (!this.get(id)) return false;
    delete this.data.chats[id];
    this.save();
    try { fs.unlinkSync(this.stateFile(id)); } catch { /* none */ }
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
}

module.exports = { ChatStore };
