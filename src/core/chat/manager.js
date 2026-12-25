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
const catalog = require('./models');
const { readMessages, lastContext, digest, usageOf } = require('./transcript');
const budgetLib = require('./budget');
const cli = require('./cli');
const intel = require('./intel');
const { Tray, toContent, CLAUDE_ACCEPTS } = require('./attachments');
const { Savings, startSaving } = require('./savings');

const IDLE_CLOSE_MS = 15 * 60 * 1000;
const MODELS_TTL_MS = 60 * 60 * 1000;
const LIMIT_NAMES = { five_hour: 'session limit', seven_day: 'weekly limit', seven_day_opus: 'weekly Opus limit', seven_day_sonnet: 'weekly Sonnet limit' };
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ccId = (sessionId) => 'cc:' + sessionId;
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

// Claude Code treats short 8.3 paths (C:\Users\ADMINI~1) as suspicious; use the real one.
function longPath(folder) {
  try { return fs.realpathSync.native(folder); } catch { return folder; }
}

class ChatManager {
  // deps: { userData, store, snapshot(accountId), isDefaultDir, emit(event),
  //         listSessions(accounts), findTranscript(roots, id), realProjects(acc),
  //         secrets, ollama, ollamaUrl(), claudePath?, spawnImpl?, createApiClient?(key) }
  constructor(deps) {
    this.deps = deps;
    this.chats = deps.chatStore || new ChatStore(deps.userData);
    this.live = new Map(); // chatId -> { kind: 'cli'|'api', session, timer, permissions: Map }
    this.compacting = new Set();
    this.closing = new Map(); // chatId -> promise, while an old Claude Code process exits
    this.modelLists = new Map(); // 'cli:<account>' | 'api' -> { at, list: Promise }
    this.tray = new Tray(); // attached files that are not sent yet, or whose answer is pending
    this.savings = new Savings(deps.userData);
    this.promptDir = path.join(deps.userData, 'chat-prompts');
  }

  emit(chatId, type, payload = {}) { this.deps.emit({ chatId, type, ...payload }); }

  account(id) {
    const a = this.deps.store.find(id);
    if (!a) throw new Error('Account not found');
    return a;
  }

  // Looked up again every hour, or at once if the file is gone (Claude Code updates itself).
  async claudePath() {
    if (this.deps.claudePath) return this.deps.claudePath;
    if (this.cliFile && Date.now() - this.cliFile.at < MODELS_TTL_MS && fs.existsSync(this.cliFile.path)) return this.cliFile.path;
    const p = await cli.newestClaude();
    this.cliFile = p ? { path: p, at: Date.now() } : null;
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

  // Keeps a list for an hour; a failed request is not kept, so the next call tries again.
  cachedList(key, load) {
    const hit = this.modelLists.get(key);
    if (hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.list;
    const list = load();
    this.modelLists.set(key, { at: Date.now(), list });
    list.catch(() => { const cur = this.modelLists.get(key); if (cur && cur.list === list) this.modelLists.delete(key); });
    return list;
  }

  cliModels(acc) {
    return this.cachedList('cli:' + acc.id, async () => {
      fs.mkdirSync(this.deps.userData, { recursive: true });
      return catalog.askCli({
        claudePath: await this.claudePath(),
        cwd: this.deps.userData, // neutral folder: no project settings
        env: cli.cliEnv({ configDir: acc.configDir, isDefault: this.deps.isDefaultDir(acc.configDir) }),
        spawnImpl: this.deps.spawnImpl,
      });
    });
  }

  apiModels() {
    const id = crypto.createHash('sha256').update(String(this.apiKey())).digest('hex').slice(0, 16);
    return this.cachedList('api:' + id, async () => {
      const found = [];
      for await (const m of this.createApiClient().models.list({ limit: 100 })) found.push(m);
      return catalog.fromApi(found);
    });
  }

  // What this account can really use: Claude Code's own list, plus the API's when there is a
  // key. A list that cannot be read shows as a disabled entry with the reason.
  async models(accountId) {
    const acc = this.account(accountId);
    const [own, api] = await Promise.allSettled([this.cliModels(acc), this.apiKey() ? this.apiModels() : Promise.resolve([])]);
    if (own.status === 'rejected' && !(api.status === 'fulfilled' && api.value.length)) throw own.reason;
    const failed = (engine, label, e) => ({ key: engine + ':unavailable', id: null, label, description: e.message, engine, efforts: [], disabled: true });
    return [
      ...(own.status === 'fulfilled' ? own.value : [failed('cli', 'Claude Code models unavailable', own.reason)]),
      ...(api.status === 'fulfilled' ? api.value : [failed('api', 'API key models unavailable', api.reason)]),
    ];
  }

  // The listed model for an id, or an error: a chat never runs with a made-up model.
  async pickModel(accountId, model, engine) {
    const list = engine === 'api' ? await this.apiModels() : await this.cliModels(this.account(accountId));
    const m = catalog.findModel(list, model, engine);
    if (!m) throw new Error(`${catalog.prettyModel(model) || 'That model'} is not available for this account. Pick another model.`);
    return m;
  }

  checkEffort(m, effort) {
    if (!effort) return null;
    if (!m.efforts.includes(effort)) throw new Error(m.efforts.length ? `${m.label} supports these effort levels: ${m.efforts.join(', ')}.` : `${m.label} has no effort setting.`);
    return effort;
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
      add(c.folder, { id: c.id, title: c.title, updatedAt: c.updatedAt, source: 'tally', engine: c.engine, model: c.model, effort: c.effort || null, contextTokens: c.contextTokens || 0 });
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
  async create({ accountId, folder, model, effort, engine }) {
    this.account(accountId);
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('That folder does not exist.');
    const eng = engine === 'api' ? 'api' : 'cli';
    if (eng === 'api' && !this.apiKey()) throw new Error('Add an Anthropic API key on the AI Hub to use the API engine.');
    if (!model) {
      if (eng === 'api') throw new Error('Pick a model first.');
      return this.chats.create({ accountId, folder, engine: eng });
    }
    const m = await this.pickModel(accountId, model, eng);
    return this.chats.create({ accountId, folder, model: m.id, effort: this.checkEffort(m, effort), engine: eng });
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
      const chat = { id: chatId, title: s.name || s.title || 'Untitled chat', accountId: s.ownerId || s.accountIds[0], folder: s.folder, engine: 'cli', model: this.lastModel(messages), effort: null, budget: this.chats.settings().budget, sessions: [sid], source: 'claude-code' };
      return { chat, messages, context: { tokens: lastContext(messages), budget: chat.budget }, busy: false, pending: [] };
    }
    const chat = this.chats.get(chatId);
    if (!chat) throw new Error('Unknown chat');
    const messages = await this.loadMessages(chat);
    const tokens = chat.contextTokens || lastContext(messages);
    // What is still going on, for a page that left this chat and came back.
    const live = this.live.get(chatId);
    const busy = !!live && (live.kind === 'cli' ? live.session.busy : !!live.busy);
    return {
      chat: { ...chat, source: 'tally', applied: (live && live.applied) || null },
      messages,
      context: { tokens, budget: chat.budget },
      busy,
      pending: live ? [...live.permissions.values()] : [],
    };
  }

  // The model that wrote the last answer.
  lastModel(messages) {
    const m = [...messages].reverse().find((x) => x.role === 'assistant' && x.model);
    return m ? m.model : null;
  }

  // The Tally record of a chat, adopting a Claude Code one first. The window is told the
  // new id before anything else uses it.
  async own(chatId) {
    if (!String(chatId).startsWith('cc:')) {
      const chat = this.chats.get(chatId);
      if (!chat) throw new Error('Unknown chat');
      return chat;
    }
    const chat = await this.adopt(chatId);
    this.emit(chatId, 'adopted', { newChatId: chat.id });
    return chat;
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
    const accountId = (s.ownerId && this.deps.store.find(s.ownerId)) ? s.ownerId : s.accountIds.find((id) => this.deps.store.find(id));
    if (!accountId) throw new Error('No account in Tally shares this chat.');
    // Keep the model the chat was using if the account still has it, else Claude Code's default.
    const file = this.deps.findTranscript([this.deps.realProjects(this.account(accountId))].filter(Boolean), sid);
    const used = file ? this.lastModel(await readMessages([file])) : null;
    const model = used ? await this.pickModel(accountId, used, 'cli').then((m) => m.id, () => null) : null;
    const chat = this.chats.create({ accountId, folder: s.folder, model, engine: 'cli', title: s.name || s.title || 'Untitled chat', sessions: [sid] });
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
    if (this.closing.has(chat.id)) await this.closing.get(chat.id);
    const acc = this.account(chat.accountId);
    const settings = this.chats.settings();
    if (!fs.existsSync(chat.folder)) throw new Error(`The folder of this chat no longer exists: ${chat.folder}`);
    if (chat.model) {
      // Chats saved with a short alias, or with a model that was retired since.
      const m = await this.pickModel(chat.accountId, chat.model, 'cli');
      const effort = m.efforts.includes(chat.effort) ? chat.effort : null;
      if (m.id !== chat.model || effort !== (chat.effort || null)) this.chats.update(chat.id, { model: m.id, effort });
    }
    let resumeId = chat.pendingFresh ? null : (chat.sessions || [])[chat.sessions.length - 1] || null;
    // A session stopped before it saved anything cannot be resumed.
    if (resumeId && !this.deps.findTranscript([this.deps.realProjects(acc)].filter(Boolean), resumeId)) resumeId = null;
    // Two processes writing to one session would corrupt it, so a chat that is open in a
    // terminal continues here in a copy with the whole history.
    const other = resumeId ? await this.findSession(resumeId) : null;
    const fork = !!(other && other.open);
    const session = new ClaudeCodeSession({
      claudePath: await this.claudePath(),
      cwd: longPath(chat.folder),
      env: cli.cliEnv({ configDir: acc.configDir, isDefault: this.deps.isDefaultDir(acc.configDir), extra: cli.outputLimitEnv(settings.outputLimits) }),
      model: chat.model,
      effort: chat.effort,
      resumeId,
      fork,
      appendPromptFile: await this.promptFile(chat),
      permissionMode: settings.permissionMode,
      spawnImpl: this.deps.spawnImpl,
    });
    const entry = { kind: 'cli', session, permissions: new Map(), timer: null, applied: null, failed: false };
    this.live.set(chat.id, entry);
    session.on('session', ({ sessionId }) => {
      const c = this.chats.get(chat.id);
      if (c && !(c.sessions || []).includes(sessionId)) {
        // A copy holds the history of the session it came from, so it takes its place.
        const from = fork ? resumeId : null;
        const compactions = (c.compactions || []).map((x) => (x.toSession === from ? { ...x, toSession: sessionId } : x));
        this.chats.update(chat.id, { sessions: [...(c.sessions || []).filter((id) => id !== from), sessionId], compactions });
        if (fork) this.emit(chat.id, 'notice', { text: 'This chat is also open in Claude Code, so it continues here in its own copy. The other window is not affected.' });
        if (c.pendingFresh) { delete c.pendingFresh; this.chats.save(); }
      }
      this.reportApplied(chat.id, entry);
    });
    session.on('status', (s) => this.emit(chat.id, 'status', s));
    session.on('notice', (n) => this.emit(chat.id, 'notice', n));
    session.on('limit', ({ window: w, resetsAt }) => {
      if (entry.limitSaid) return;
      entry.limitSaid = true;
      const at = resetsAt ? ` It resets ${new Date(resetsAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.` : '';
      this.emit(chat.id, 'notice', { text: `This account is close to its ${LIMIT_NAMES[w] || 'usage limit'}.${at}` });
    });
    session.on('delta', (text) => this.emit(chat.id, 'delta', { text }));
    session.on('tool', (t) => this.emit(chat.id, 'tool', t));
    session.on('message', (m) => this.emit(chat.id, 'message', { message: m }));
    session.on('usage', (u) => {
      const c = this.chats.get(chat.id);
      this.chats.update(chat.id, { contextTokens: u.contextTokens });
      this.emit(chat.id, 'usage', { ...u, budget: c ? c.budget : null });
    });
    session.on('request', (u) => this.countRequest(chat.id, u, entry.applied && entry.applied.model));
    // Its own compaction would have shrunk the uncompacted chat too, so counting starts over.
    session.on('own-compact', () => { if ((this.chats.get(chat.id) || {}).saving) this.chats.update(chat.id, { saving: null }); });
    session.on('permission', (p) => {
      entry.permissions.set(p.requestId, p);
      this.emit(chat.id, 'permission', p);
    });
    session.on('permission-cancel', ({ requestId }) => {
      if (entry.permissions.delete(requestId)) this.emit(chat.id, 'permission-cancel', { requestId });
    });
    session.on('done', (d) => {
      this.touch(chat.id);
      entry.permissions.clear();
      entry.failed = !d.ok;
      this.releaseFiles(entry, d.ok);
      if (d.ok) this.emit(chat.id, 'done', { stopped: !!d.stopped });
      else this.emit(chat.id, 'error', { message: d.error });
      if (d.ok && !d.stopped) this.afterTurn(chat.id);
    });
    session.on('exit', ({ message }) => {
      const current = this.live.get(chat.id) === entry;
      if (current) this.live.delete(chat.id);
      clearTimeout(entry.timer);
      // A failed turn already said why; a process Tally closed on purpose has nothing to say.
      if (current && message && !entry.failed) this.emit(chat.id, 'error', { message });
    });
    session.start();
    this.touch(chat.id);
    return entry;
  }

  // Tells the page the model and effort Claude Code is really using.
  async reportApplied(chatId, entry) {
    const a = await entry.session.applied();
    if (!a || this.live.get(chatId) !== entry) return;
    entry.applied = a;
    const c = this.chats.get(chatId);
    if (c) this.emit(chatId, 'model', { model: c.model, effort: c.effort || null, applied: a });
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
    if (entry.kind !== 'cli') { entry.session.stop(); return; }
    if (!entry.session.closed) {
      const gone = new Promise((resolve) => { entry.session.once('exit', resolve); setTimeout(resolve, 5000).unref(); });
      this.closing.set(chatId, gone);
      gone.then(() => { if (this.closing.get(chatId) === gone) this.closing.delete(chatId); });
    }
    entry.session.close();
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
    const m = await this.pickModel(chat.accountId, chat.model, 'api');
    const session = new ApiChat({ folder: chat.folder, model: m.id, effort: m.efforts.includes(chat.effort) ? chat.effort : null, maxOutput: m.maxOutput, state, prefix: state.prefix, createClient: () => this.createApiClient(), codeSearch: intel.codeSearch });
    entry = { kind: 'api', session, state, permissions: new Map() };
    this.live.set(chat.id, entry);
    return entry;
  }

  saveApi(chat, entry, extraDisplay = []) {
    const st = entry.state;
    st.display = [...(st.display || []), ...extraDisplay].slice(-400);
    this.chats.writeState(chat.id, { ...entry.session.toJSON(), prefix: st.prefix, display: st.display });
  }

  // ---------- attached files ----------
  // What the model of a chat (or the one picked for a new chat) can read.
  async reader({ accountId, model, engine }) {
    const eng = engine === 'api' ? 'api' : 'cli';
    const m = model ? await this.pickModel(accountId, model, eng) : null;
    return { engine: eng, label: m ? m.label : 'Claude', accepts: (m && m.accepts) || CLAUDE_ACCEPTS };
  }

  async attach({ accountId, model, engine, file }) {
    return this.tray.add(file || {}, await this.reader({ accountId, model, engine }));
  }

  detach(ids) { this.tray.drop(ids); return true; }

  // Files stay until their answer arrives, so a failed message can be sent again.
  releaseFiles(entry, ok) {
    if (ok && entry.files) this.tray.drop(entry.files);
    entry.files = null;
  }

  // One request to the model: adds what it did not have to read again.
  countRequest(chatId, usage, applied) {
    const c = this.chats.get(chatId);
    if (!c || !c.saving) return;
    this.chats.update(chatId, { saving: this.savings.request(c.saving, usage, c.model || applied) });
  }

  // ---------- sending ----------
  async send({ chatId, text, files }) {
    const body = String(text || '').trim();
    const ids = Array.isArray(files) ? files : [];
    if (!body && !ids.length) throw new Error('Empty message');
    let chat = await this.own(chatId);
    if (this.compacting.has(chat.id)) throw new Error('This chat is being compacted; try again in a moment.');
    const attached = ids.length ? this.tray.take(ids, await this.reader(chat)) : [];
    const content = toContent(attached, body);
    if (budgetLib.shouldCompact(chat.contextTokens, chat.budget)) {
      await this.compact(chat.id);
      chat = this.chats.get(chat.id);
    }
    if (chat.title === 'New chat') this.chats.update(chat.id, { title: (body || attached.map((f) => f.name).join(', ')).replace(/\s+/g, ' ').slice(0, 60) });
    const userMsg = { id: crypto.randomUUID(), role: 'user', text: body, tools: [], usage: null, at: new Date().toISOString(), ...(attached.length ? { attachments: attached.map(Tray.meta) } : {}) };
    if (chat.engine === 'api') {
      const live = this.live.get(chat.id);
      if (live && live.busy) throw new Error('Still answering. Stop it or wait.');
      this.emit(chat.id, 'message', { message: userMsg });
      this.runApi(chat, content, userMsg, ids);
    } else {
      let entry = this.live.get(chat.id);
      if (!entry) entry = await this.startCli(chat);
      if (entry.session.busy) throw new Error('Claude is still answering. Stop it or wait.');
      this.emit(chat.id, 'message', { message: userMsg });
      entry.failed = false;
      entry.files = ids;
      if (!entry.session.send(content)) throw new Error('Claude Code closed. Send the message again.');
      this.touch(chat.id);
    }
    return { ok: true, chatId: chat.id };
  }

  async runApi(chat, content, userMsg, ids = []) {
    let entry;
    try {
      entry = await this.apiChat(chat);
      entry.busy = true;
      const shown = [userMsg];
      const last = await entry.session.send(content, (type, payload) => {
        if (type === 'message') shown.push(payload.message);
        if (type === 'usage') {
          this.chats.update(chat.id, { contextTokens: payload.contextTokens });
          this.countRequest(chat.id, payload);
          this.emit(chat.id, 'usage', { ...payload, budget: chat.budget });
        } else this.emit(chat.id, type, payload);
      });
      this.saveApi(chat, entry, shown);
      if (last) this.chats.update(chat.id, { contextTokens: last.contextTokens });
      this.tray.drop(ids);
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
    const { input } = entry.permissions.get(requestId);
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
      this.savings.spent(usageOf(res.usage), API_MODELS.haiku);
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    }
    const acc = this.account(chat.accountId);
    const r = await runOneShot({
      claudePath: await this.claudePath(),
      cwd: this.deps.userData, // neutral folder: no project instructions loaded for a summary
      env: cli.cliEnv({ configDir: acc.configDir, isDefault: this.deps.isDefaultDir(acc.configDir) }),
      model: 'haiku',
      prompt,
      spawnImpl: this.deps.spawnImpl,
    });
    this.savings.spent(r.usage, 'haiku');
    return r.text;
  }

  async compact(anyId) {
    const chat = await this.own(anyId);
    const chatId = chat.id;
    if (this.compacting.has(chatId)) return null;
    this.compacting.add(chatId);
    try {
      const live = this.live.get(chatId);
      if (live && live.kind === 'cli' && live.session.busy) throw new Error('Wait until Claude finishes answering.');
      const messages = await this.loadMessages(chat);
      if (!messages.length) return null;
      const summary = await this.summarize(chat, digest(messages));
      const saving = startSaving(chat.saving, 'compact', chat.contextTokens || lastContext(messages));
      const previous = (chat.sessions || [])[chat.sessions.length - 1] || null;
      const seed = budgetLib.seedText(summary, { previousSessionId: previous });
      this.closeLive(chatId);
      if (chat.engine === 'api') {
        const entry = await this.apiChat(chat);
        entry.session.compactTo(seed);
        entry.state.prefix = await this.apiPrefix(chat);
        entry.session.prefix = entry.state.prefix;
        this.saveApi(chat, entry, [{ id: `summary-${Date.now()}`, role: 'summary', text: summary, tools: [], usage: null, at: new Date().toISOString() }]);
        this.chats.update(chatId, { contextTokens: estimateTokens(seed), saving });
        this.emit(chatId, 'compacted', { summary, newSessionId: null });
        return summary;
      }
      // Engine B: the next start is a fresh session seeded with the summary.
      const compactions = [...(chat.compactions || []), { at: Date.now(), summary, fromSession: previous, toSession: null }];
      this.chats.update(chatId, { seed, compactions, contextTokens: estimateTokens(seed), saving });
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
      model: src.model,
      effort: src.effort,
      engine: src.engine === 'api' ? 'api' : 'cli',
      title: `Branch: ${String(text || (picked && picked.text) || src.title).replace(/\s+/g, ' ').slice(0, 50)}`,
      parent: { chatId: src.id, messageId: messageId || null },
    });
    // Asking in the main chat would have sent everything up to that message.
    this.chats.update(chat.id, { seed, saving: startSaving(null, 'branch', (picked && picked.usage && picked.usage.contextTokens) || lastContext(upTo)) });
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
    const chat = await this.own(chatId);
    const m = await this.pickModel(chat.accountId, model, chat.engine);
    // An effort the new model does not have goes back to that model's default.
    const effort = m.efforts.includes(chat.effort) ? chat.effort : null;
    const entry = this.live.get(chat.id);
    if (entry && entry.kind === 'cli') {
      await entry.session.setModel(m.id);
      if (effort !== (chat.effort || null)) await entry.session.setEffort(effort);
    }
    if (entry && entry.kind === 'api') Object.assign(entry.session, { model: m.id, effort, maxOutput: m.maxOutput });
    this.chats.update(chat.id, { model: m.id, effort });
    if (entry && entry.kind === 'cli') await this.reportApplied(chat.id, entry);
    return this.chats.get(chat.id);
  }

  // effort null goes back to the model's own default.
  async setEffort({ chatId, effort }) {
    const chat = await this.own(chatId);
    const entry = this.live.get(chat.id);
    const model = chat.model || (entry && entry.applied && entry.applied.model);
    let level = null;
    if (effort) {
      const list = model ? null : await this.cliModels(this.account(chat.accountId));
      const m = model ? await this.pickModel(chat.accountId, model, chat.engine) : list.find((x) => x.isDefault) || list[0];
      level = this.checkEffort(m, effort);
    }
    if (entry && entry.kind === 'cli') await entry.session.setEffort(level);
    if (entry && entry.kind === 'api') entry.session.effort = level;
    this.chats.update(chat.id, { effort: level });
    if (entry && entry.kind === 'cli') await this.reportApplied(chat.id, entry);
    return this.chats.get(chat.id);
  }

  async rename({ chatId, title }) {
    const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t) throw new Error('Empty title');
    const chat = await this.own(chatId);
    return this.chats.update(chat.id, { title: t });
  }

  remove(chatId) {
    this.closeLive(chatId);
    try { fs.unlinkSync(path.join(this.promptDir, `${chatId}.md`)); } catch { /* none */ }
    return this.chats.remove(chatId);
  }

  // The router thinks in families; the suggestion is the account's current model of that one.
  async routeSuggest({ text, folder, accountId }) {
    const s = await intel.routeSuggest({ text, folder, history: [] });
    if (!s || !accountId) return null;
    const list = await this.cliModels(this.account(accountId));
    const m = list.find((x) => x.alias === s.model) || list.find((x) => x.family === s.model);
    return m ? { model: m.id, key: m.key, label: m.label, reason: s.reason } : null;
  }

  closeAll() {
    for (const id of [...this.live.keys()]) this.closeLive(id);
  }
}

module.exports = { ChatManager };
