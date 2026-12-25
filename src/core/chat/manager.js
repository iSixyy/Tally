'use strict';
// Chats inside Tally. Keeps the chat records, runs one engine per open chat (Claude Code
// headless by default, the Anthropic API optionally), reports re-read data, and compacts a
// chat into a fresh session seeded with a summary once it passes its context budget.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ChatStore } = require('./store');
const { ClaudeCodeSession, runOneShot } = require('./claudeCodeEngine');
const { ApiChat, API_MODELS } = require('./apiEngine');
const { readMessages, lastContext, digest } = require('./transcript');
const budgetLib = require('./budget');
const cli = require('./cli');
const intel = require('./intel');

const IDLE_CLOSE_MS = 15 * 60 * 1000;
const CLI_MODELS = [
  { id: 'opus', label: 'Opus', engine: 'cli' },
  { id: 'sonnet', label: 'Sonnet', engine: 'cli' },
  { id: 'haiku', label: 'Haiku', engine: 'cli' },
];
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ccId = (sessionId) => 'cc:' + sessionId;
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

class ChatManager {
  // deps: { userData, store, snapshot(accountId), isDefaultDir, emit(event),
  //         listSessions(accounts), findTranscript(roots, id), realProjects(acc),
  //         secrets, ollama, ollamaUrl(), claudePath?, spawnImpl?, createApiClient?(key) }
  constructor(deps) {
    this.deps = deps;
    this.chats = deps.chatStore || new ChatStore(deps.userData);
    this.live = new Map(); // chatId -> { kind: 'cli'|'api', session, timer, permissions: Map }
    this.compacting = new Set();
    this.promptDir = path.join(deps.userData, 'chat-prompts');
  }

  emit(chatId, type, payload = {}) { this.deps.emit({ chatId, type, ...payload }); }

  account(id) {
    const a = this.deps.store.find(id);
    if (!a) throw new Error('Account not found');
    return a;
  }

  claudePath() {
    const p = this.deps.claudePath || cli.findClaude();
    if (!p) throw new Error('Claude Code was not found. Install it, sign in, and try again.');
    return p;
  }

  apiKey() {
    const s = this.deps.secrets;
    return s && s.get ? s.get('anthropic-api') : null;
  }

  createApiClient() {
    const key = this.apiKey();
    if (!key) throw new Error('Add an Anthropic API key on the AI Hub to use the API engine.');
    if (this.deps.createApiClient) return this.deps.createApiClient(key);
    const Anthropic = require('@anthropic-ai/sdk');
    return new Anthropic({ apiKey: key, maxRetries: 2, timeout: 10 * 60 * 1000 });
  }

  // ---------- listing ----------
  accounts() {
    return this.deps.store.accounts.map((a) => {
      const snap = (this.deps.snapshot && this.deps.snapshot(a.id)) || {};
      const plan = snap.profile && snap.profile.plan ? snap.profile.plan.name : null;
      return { id: a.id, label: a.label, plan, color: a.color, status: snap.status || 'unknown' };
    });
  }

  models(accountId) {
    this.account(accountId);
    const list = CLI_MODELS.map((m) => ({ ...m }));
    if (this.apiKey()) {
      list.push(
        { id: API_MODELS.opus, label: 'Opus (API key)', engine: 'api' },
        { id: API_MODELS.sonnet, label: 'Sonnet (API key)', engine: 'api' },
        { id: API_MODELS.haiku, label: 'Haiku (API key)', engine: 'api' },
      );
    }
    return list;
  }

  async projects(accountId) {
    const acc = this.account(accountId);
    const groups = new Map();
    const add = (folder, chat) => {
      const key = path.resolve(folder).toLowerCase();
      if (!groups.has(key)) groups.set(key, { folder: path.resolve(folder), name: path.basename(folder) || folder, chats: [] });
      groups.get(key).chats.push(chat);
    };
    for (const c of this.chats.list().filter((x) => x.accountId === accountId)) {
      add(c.folder, { id: c.id, title: c.title, updatedAt: c.updatedAt, source: 'tally', engine: c.engine, model: c.model, contextTokens: c.contextTokens || 0 });
    }
    let sessions;
    try { sessions = await this.deps.listSessions(this.deps.store.accounts); } catch { sessions = []; }
    for (const s of sessions) {
      if (!s.accountIds || !s.accountIds.includes(acc.id) || !s.folder) continue;
      if (this.chats.bySession(s.id)) continue;
      add(s.folder, { id: ccId(s.id), title: s.name || s.title || 'Untitled chat', updatedAt: s.lastUsed, source: 'claude-code', engine: 'cli', model: null, contextTokens: null });
    }
    const out = [...groups.values()];
    for (const g of out) g.chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out.sort((a, b) => (b.chats[0].updatedAt || 0) - (a.chats[0].updatedAt || 0));
  }

  // ---------- chats ----------
  create({ accountId, folder, model, engine }) {
    this.account(accountId);
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('That folder does not exist.');
    const eng = engine === 'api' ? 'api' : 'cli';
    if (eng === 'api' && !this.apiKey()) throw new Error('Add an Anthropic API key on the AI Hub to use the API engine.');
    return this.chats.create({ accountId, folder, model: model || 'sonnet', engine: eng });
  }

  transcriptFiles(chat) {
    const acc = this.deps.store.find(chat.accountId);
    const roots = acc ? [this.deps.realProjects(acc)].filter(Boolean) : [];
    return (chat.sessions || []).map((id) => this.deps.findTranscript(roots, id));
  }

  async loadMessages(chat) {
    if (chat.engine === 'api') {
      const st = this.chats.readState(chat.id) || {};
      return Array.isArray(st.display) ? st.display : [];
    }
    const files = this.transcriptFiles(chat);
    const msgs = [];
    if (chat.seed) msgs.push({ id: `seed-${chat.id}`, role: 'summary', text: chat.seed, tools: [], usage: null, at: null });
    const compactions = chat.compactions || [];
    for (let i = 0; i < files.length; i++) {
      const c = compactions.find((x) => x.toSession === chat.sessions[i]);
      if (c) msgs.push({ id: `summary-${chat.sessions[i]}`, role: 'summary', text: c.summary, tools: [], usage: null, at: c.at ? new Date(c.at).toISOString() : null });
      if (files[i]) msgs.push(...await readMessages([files[i]]));
    }
    return msgs;
  }

  async open(chatId) {
    if (String(chatId).startsWith('cc:')) {
      const sid = String(chatId).slice(3);
      if (!SESSION_ID.test(sid)) throw new Error('Unknown chat');
      const linked = this.chats.bySession(sid);
      if (linked) return this.open(linked.id);
      const s = await this.findSession(sid);
      if (!s) throw new Error('That chat no longer exists.');
      const roots = s.accountIds.map((id) => this.deps.store.find(id)).filter(Boolean).map((a) => this.deps.realProjects(a)).filter(Boolean);
      const file = this.deps.findTranscript(roots, sid);
      const messages = file ? await readMessages([file]) : [];
      const chat = { id: chatId, title: s.name || s.title || 'Untitled chat', accountId: s.ownerId || s.accountIds[0], folder: s.folder, engine: 'cli', model: null, budget: this.chats.settings().budget, sessions: [sid], source: 'claude-code' };
      return { chat, messages, context: { tokens: lastContext(messages), budget: chat.budget } };
    }
    const chat = this.chats.get(chatId);
    if (!chat) throw new Error('Unknown chat');
    const messages = await this.loadMessages(chat);
    const tokens = chat.contextTokens || lastContext(messages);
    return { chat: { ...chat, source: 'tally' }, messages, context: { tokens, budget: chat.budget } };
  }

  async findSession(sid) {
    let sessions;
    try { sessions = await this.deps.listSessions(this.deps.store.accounts); } catch { return null; }
    return sessions.find((x) => x.id === sid) || null;
  }

  // Turns a Claude Code chat into a Tally chat the first time the user writes in it.
  async adopt(chatId) {
    const sid = String(chatId).slice(3);
    const linked = this.chats.bySession(sid);
    if (linked) return linked;
    const s = await this.findSession(sid);
    if (!s) throw new Error('That chat no longer exists.');
    if (s.open) throw new Error('That chat is open in Claude Code right now. Close it there first.');
    const accountId = (s.ownerId && this.deps.store.find(s.ownerId)) ? s.ownerId : s.accountIds.find((id) => this.deps.store.find(id));
    if (!accountId) throw new Error('No account in Tally shares this chat.');
    const chat = this.chats.create({ accountId, folder: s.folder, model: 'sonnet', engine: 'cli', title: s.name || s.title || 'Untitled chat', sessions: [sid] });
    return chat;
  }

  // ---------- engine B ----------
  async promptFile(chat) {
    const memory = await intel.memoryFor(chat.folder, { maxTokens: 1500 });
    const parts = [];
    if (memory.trim()) parts.push(`Project memory kept by Tally:\n${memory.trim()}`);
    if (chat.seed) parts.push(chat.seed);
    if (!parts.length) return null;
    fs.mkdirSync(this.promptDir, { recursive: true });
    const file = path.join(this.promptDir, `${chat.id}.md`);
    fs.writeFileSync(file, parts.join('\n\n'), 'utf8');
    return file;
  }

  async startCli(chat) {
    const acc = this.account(chat.accountId);
    const settings = this.chats.settings();
    const resumeId = chat.pendingFresh ? null : (chat.sessions || [])[chat.sessions.length - 1] || null;
    if (resumeId) {
      // Two windows writing to the same chat would corrupt it.
      const open = await this.findSession(resumeId);
      if (open && open.open) throw new Error('This chat is open in Claude Code right now. Close it there first.');
    }
    const session = new ClaudeCodeSession({
      claudePath: this.claudePath(),
      cwd: chat.folder,
      env: cli.cliEnv({ configDir: acc.configDir, isDefault: this.deps.isDefaultDir(acc.configDir), extra: cli.outputLimitEnv(settings.outputLimits) }),
      model: chat.model,
      resumeId,
      appendPromptFile: await this.promptFile(chat),
      permissionMode: settings.permissionMode,
      spawnImpl: this.deps.spawnImpl,
    });
    const entry = { kind: 'cli', session, permissions: new Map(), timer: null };
    this.live.set(chat.id, entry);
    session.on('session', ({ sessionId }) => {
      const c = this.chats.get(chat.id);
      if (c && !(c.sessions || []).includes(sessionId)) {
        const compactions = (c.compactions || []).map((x) => (x.toSession === null ? { ...x, toSession: sessionId } : x));
        this.chats.update(chat.id, { sessions: [...(c.sessions || []), sessionId], compactions });
        if (c.pendingFresh) { delete c.pendingFresh; this.chats.save(); }
      }
    });
    session.on('delta', (text) => this.emit(chat.id, 'delta', { text }));
    session.on('tool', (t) => this.emit(chat.id, 'tool', t));
    session.on('message', (m) => this.emit(chat.id, 'message', { message: m }));
    session.on('usage', (u) => {
      const c = this.chats.get(chat.id);
      this.chats.update(chat.id, { contextTokens: u.contextTokens });
      this.emit(chat.id, 'usage', { ...u, budget: c ? c.budget : null });
    });
    session.on('permission', (p) => {
      entry.permissions.set(p.requestId, p.input);
      this.emit(chat.id, 'permission', p);
    });
    session.on('done', (d) => {
      this.touch(chat.id);
      if (d.ok) this.emit(chat.id, 'done', {});
      else this.emit(chat.id, 'error', { message: String(d.error || 'Claude Code stopped with an error') });
      this.afterTurn(chat.id);
    });
    session.on('exit', ({ code, message }) => {
      if (this.live.get(chat.id) === entry) this.live.delete(chat.id);
      clearTimeout(entry.timer);
      if (code && message) this.emit(chat.id, 'error', { message });
    });
    session.start();
    this.touch(chat.id);
    return entry;
  }

  touch(chatId) {
    const entry = this.live.get(chatId);
    if (!entry || entry.kind !== 'cli') return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { if (!entry.session.busy) this.closeLive(chatId); }, IDLE_CLOSE_MS);
  }

  closeLive(chatId) {
    const entry = this.live.get(chatId);
    if (!entry) return;
    this.live.delete(chatId);
    clearTimeout(entry.timer);
    if (entry.kind === 'cli') entry.session.close();
    else entry.session.stop();
  }

  // ---------- engine A ----------
  async apiPrefix(chat) {
    const memory = await intel.memoryFor(chat.folder, { maxTokens: 2000 });
    const map = intel.repoMap(chat.folder);
    return [memory.trim() ? `Project memory:\n${memory.trim()}` : '', map ? `Files in the project:\n${map}` : ''].filter(Boolean).join('\n\n');
  }

  async apiChat(chat) {
    let entry = this.live.get(chat.id);
    if (entry) return entry;
    const state = this.chats.readState(chat.id) || {};
    if (!state.prefix) state.prefix = await this.apiPrefix(chat); // kept stable so it stays cached
    const session = new ApiChat({ folder: chat.folder, model: chat.model, state, prefix: state.prefix, createClient: () => this.createApiClient(), codeSearch: intel.codeSearch });
    entry = { kind: 'api', session, state, permissions: new Map() };
    this.live.set(chat.id, entry);
    return entry;
  }

  saveApi(chat, entry, extraDisplay = []) {
    const st = entry.state;
    st.display = [...(st.display || []), ...extraDisplay].slice(-400);
    this.chats.writeState(chat.id, { ...entry.session.toJSON(), prefix: st.prefix, display: st.display });
  }

  // ---------- sending ----------
  async send({ chatId, text }) {
    const body = String(text || '').trim();
    if (!body) throw new Error('Empty message');
    const adopting = String(chatId).startsWith('cc:');
    let chat = adopting ? await this.adopt(chatId) : this.chats.get(chatId);
    if (!chat) throw new Error('Unknown chat');
    // Tell the window (still on the cc: id) the new id before any reply event uses it.
    if (adopting) this.emit(chatId, 'adopted', { newChatId: chat.id });
    if (this.compacting.has(chat.id)) throw new Error('This chat is being compacted; try again in a moment.');
    if (budgetLib.shouldCompact(chat.contextTokens, chat.budget)) {
      await this.compact(chat.id);
      chat = this.chats.get(chat.id);
    }
    if (chat.title === 'New chat') this.chats.update(chat.id, { title: body.replace(/\s+/g, ' ').slice(0, 60) });
    const userMsg = { id: crypto.randomUUID(), role: 'user', text: body, tools: [], usage: null, at: new Date().toISOString() };
    if (chat.engine === 'api') {
      const live = this.live.get(chat.id);
      if (live && live.busy) throw new Error('Still answering. Stop it or wait.');
      this.emit(chat.id, 'message', { message: userMsg });
      this.runApi(chat, body, userMsg);
    } else {
      let entry = this.live.get(chat.id);
      if (!entry) entry = await this.startCli(chat);
      if (entry.session.busy) throw new Error('Claude is still answering. Stop it or wait.');
      this.emit(chat.id, 'message', { message: userMsg });
      entry.session.send(body);
      this.touch(chat.id);
    }
    return { ok: true, chatId: chat.id };
  }

  async runApi(chat, body, userMsg) {
    let entry;
    try {
      entry = await this.apiChat(chat);
      entry.busy = true;
      const shown = [userMsg];
      const last = await entry.session.send(body, (type, payload) => {
        if (type === 'message') shown.push(payload.message);
        if (type === 'usage') {
          this.chats.update(chat.id, { contextTokens: payload.contextTokens });
          this.emit(chat.id, 'usage', { ...payload, budget: chat.budget });
        } else this.emit(chat.id, type, payload);
      });
      this.saveApi(chat, entry, shown);
      if (last) this.chats.update(chat.id, { contextTokens: last.contextTokens });
      this.emit(chat.id, 'done', {});
      this.afterTurn(chat.id);
    } catch (e) {
      if (entry) this.saveApi(chat, entry, [userMsg]);
      this.emit(chat.id, 'error', { message: e && e.name === 'APIUserAbortError' ? 'Stopped.' : (e && e.message) || 'The API request failed' });
    } finally {
      if (entry) entry.busy = false;
    }
  }

  // After each answer: compact in the background once the chat is over its budget.
  afterTurn(chatId) {
    const chat = this.chats.get(chatId);
    if (!chat || !budgetLib.shouldCompact(chat.contextTokens, chat.budget) || this.compacting.has(chatId)) return;
    this.compact(chatId).catch((e) => this.emit(chatId, 'error', { message: `Compaction failed: ${e.message}` }));
  }

  stop(chatId) {
    const entry = this.live.get(chatId);
    if (!entry) return false;
    if (entry.kind === 'cli') entry.session.interrupt();
    else entry.session.stop();
    return true;
  }

  permission({ chatId, requestId, allow }) {
    const entry = this.live.get(chatId);
    if (!entry || entry.kind !== 'cli' || !entry.permissions.has(requestId)) return false;
    const input = entry.permissions.get(requestId);
    entry.permissions.delete(requestId);
    return entry.session.answerPermission(requestId, !!allow, input);
  }

  // ---------- compaction (ideas 1-2) ----------
  async summarize(chat, digestText, { maxWords } = {}) {
    const settings = this.chats.settings();
    const prompt = budgetLib.summaryPrompt(digestText) + (maxWords ? `\nKeep it under ${maxWords} words.` : '');
    if (settings.summarizer === 'ollama' && this.deps.ollama) {
      const url = this.deps.ollamaUrl ? this.deps.ollamaUrl() : undefined;
      let model = settings.ollamaModel;
      if (!model) {
        const st = await this.deps.ollama.status(url);
        const m = (st.models || []).find((x) => !x.embedding);
        if (!m) throw new Error('Ollama has no chat model; pull one or switch the summarizer to Claude.');
        model = m.name;
      }
      return (await this.deps.ollama.chat(url, model, [{ role: 'user', content: prompt }])).trim();
    }
    if (chat.engine === 'api') {
      const client = this.createApiClient();
      const res = await client.messages.create({ model: API_MODELS.haiku, max_tokens: 4000, messages: [{ role: 'user', content: prompt }] });
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    }
    const acc = this.account(chat.accountId);
    const r = await runOneShot({
      claudePath: this.claudePath(),
      cwd: this.deps.userData, // neutral folder: no project instructions loaded for a summary
      env: cli.cliEnv({ configDir: acc.configDir, isDefault: this.deps.isDefaultDir(acc.configDir) }),
      model: 'haiku',
      prompt,
      spawnImpl: this.deps.spawnImpl,
    });
    return r.text;
  }

  async compact(chatId) {
    const chat = this.chats.get(chatId);
    if (!chat) throw new Error('Unknown chat');
    if (this.compacting.has(chatId)) return null;
    this.compacting.add(chatId);
    try {
      const live = this.live.get(chatId);
      if (live && live.kind === 'cli' && live.session.busy) throw new Error('Wait until Claude finishes answering.');
      const messages = await this.loadMessages(chat);
      if (!messages.length) return null;
      const summary = await this.summarize(chat, digest(messages));
      const previous = (chat.sessions || [])[chat.sessions.length - 1] || null;
      const seed = budgetLib.seedText(summary, { previousSessionId: previous });
      this.closeLive(chatId);
      if (chat.engine === 'api') {
        const entry = await this.apiChat(chat);
        entry.session.compactTo(seed);
        entry.state.prefix = await this.apiPrefix(chat);
        entry.session.prefix = entry.state.prefix;
        this.saveApi(chat, entry, [{ id: `summary-${Date.now()}`, role: 'summary', text: summary, tools: [], usage: null, at: new Date().toISOString() }]);
        this.chats.update(chatId, { contextTokens: estimateTokens(seed) });
        this.emit(chatId, 'compacted', { summary, newSessionId: null });
        return summary;
      }
      // Engine B: the next start is a fresh session seeded with the summary.
      const compactions = [...(chat.compactions || []), { at: Date.now(), summary, fromSession: previous, toSession: null }];
      this.chats.update(chatId, { seed, compactions, contextTokens: estimateTokens(seed) });
      const c = this.chats.get(chatId);
      c.pendingFresh = true;
      this.chats.save();
      this.emit(chatId, 'compacted', { summary, newSessionId: null });
      return summary;
    } finally {
      this.compacting.delete(chatId);
    }
  }

  // ---------- branches (idea 10) ----------
  async branch({ chatId, messageId, text }) {
    const opened = await this.open(chatId);
    const src = opened.chat;
    const idx = opened.messages.findIndex((m) => m.id === messageId);
    const picked = idx >= 0 ? opened.messages[idx] : null;
    const upTo = idx >= 0 ? opened.messages.slice(0, idx + 1) : opened.messages;
    let summary;
    const lastSummary = [...upTo].reverse().find((m) => m.role === 'summary');
    try {
      summary = upTo.length > 6 ? await this.summarize({ ...src, engine: src.engine || 'cli' }, digest(upTo, 20000), { maxWords: 250 }) : (lastSummary ? lastSummary.text : '');
    } catch {
      summary = lastSummary ? lastSummary.text.slice(0, 2000) : digest(upTo.slice(-6), 3000);
    }
    const seed = budgetLib.branchSeed({ summary, message: picked ? picked.text : '', question: '' });
    const accountId = src.accountId;
    const chat = this.chats.create({
      accountId,
      folder: src.folder,
      model: src.model || 'sonnet',
      engine: src.engine === 'api' ? 'api' : 'cli',
      title: `Branch: ${String(text || (picked && picked.text) || src.title).replace(/\s+/g, ' ').slice(0, 50)}`,
      parent: { chatId: src.id, messageId: messageId || null },
    });
    this.chats.update(chat.id, { seed });
    if (chat.engine === 'api') {
      const entry = await this.apiChat(this.chats.get(chat.id));
      entry.session.compactTo(seed);
      this.saveApi(chat, entry, [{ id: `seed-${chat.id}`, role: 'summary', text: seed, tools: [], usage: null, at: new Date().toISOString() }]);
    }
    if (text && String(text).trim()) await this.send({ chatId: chat.id, text });
    return this.chats.get(chat.id);
  }

  // ---------- small edits ----------
  async setModel({ chatId, model }) {
    const chat = this.chats.get(chatId);
    if (!chat) throw new Error('Unknown chat');
    const m = String(model || '');
    if (!/^[a-z0-9.-]{2,60}$/i.test(m)) throw new Error('Unknown model');
    this.chats.update(chatId, { model: m });
    const entry = this.live.get(chatId);
    if (entry && entry.kind === 'cli') await entry.session.setModel(m);
    if (entry && entry.kind === 'api') entry.session.model = m;
    return this.chats.get(chatId);
  }

  rename({ chatId, title }) {
    const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t) throw new Error('Empty title');
    return this.chats.update(chatId, { title: t });
  }

  remove(chatId) {
    this.closeLive(chatId);
    try { fs.unlinkSync(path.join(this.promptDir, `${chatId}.md`)); } catch { /* none */ }
    return this.chats.remove(chatId);
  }

  routeSuggest({ text, folder }) {
    return intel.routeSuggest({ text, folder, history: [] });
  }

  closeAll() {
    for (const id of [...this.live.keys()]) this.closeLive(id);
  }
}

module.exports = { ChatManager, CLI_MODELS };
