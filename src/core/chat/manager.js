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
const commandList = require('./commands');
const projectFiles = require('./files');
const { readMessages, stopAgents, lastContext, digest, findParent, usageOf, shownFiles } = require('./transcript');
const { ImageStore, resolveMedia } = require('./images');
const budgetLib = require('./budget');
const cli = require('./cli');
const intel = require('./intel');
const { Tray, toContent, CLAUDE_ACCEPTS } = require('./attachments');
const { Savings, startSaving } = require('./savings');
const { cleanStyle, cleanRule, answersText } = require('./answers');
const { chatToMarkdown } = require('./exportMd');
const { readSubagents, mergeSubagents } = require('./subagents');
const { FolderWatch } = require('./folderWatch');
const { join, preview } = require('./changes');
const I18N = require('../i18n');

const { tr, mark } = I18N;

const IDLE_CLOSE_MS = 15 * 60 * 1000;
// A chat over its budget is compacted once nobody has written in it for this long. The cache of
// the API lasts five minutes, so a message before that is still cheap with the whole chat.
const AWAY_MS = 4 * 60 * 1000;
const BUDGET_WARN = 0.8; // a notice when a chat reaches this share of its budget
const TITLE_CHARS = 60;
// Never allowed for a whole chat: approving a plan is a decision made each time.
const NOT_ALWAYS = ['ExitPlanMode'];
const MODELS_TTL_MS = 60 * 60 * 1000;
const LIMIT_NAMES = { five_hour: mark('session limit'), seven_day: mark('weekly limit'), seven_day_opus: mark('weekly Opus limit'), seven_day_sonnet: mark('weekly Sonnet limit') };
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ccId = (sessionId) => 'cc:' + sessionId;
// Sent with every chat, so it stays short.
const PICTURES_NOTE = 'This chat shows pictures. To show the user an image file, write ![what it is](path/to/file.png) in your answer.';
const DELTA_MS = 16; // streamed text goes to the page at most once per frame
// What an edit changes in a chat record, to put back when it cannot be sent.
const EDIT_FIELDS = ['sessions', 'cuts', 'resumeAt', 'compactions', 'seed', 'replaced', 'contextTokens', 'pendingFresh', 'base', 'saving'];
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
// Not a failure: the chat is busy for a moment, and the same message can go after it.
const notYet = (text) => Object.assign(new Error(text), { notYet: true });

// Claude Code treats short 8.3 paths (C:\Users\ADMINI~1) as suspicious; use the real one.
function longPath(folder) {
  try { return fs.realpathSync.native(folder); } catch { return folder; }
}

class ChatManager {
  // deps: { userData, store, snapshot(accountId), isDefaultDir, emit(event),
  //         listSessions(accounts), isOpen(sessionId), findTranscript(roots, id), realProjects(acc),
  //         secrets, ollama, ollamaUrl(), claudePath?, spawnImpl?, createApiClient?(key), awayMs? }
  constructor(deps) {
    this.deps = deps;
    this.chats = deps.chatStore || new ChatStore(deps.userData);
    this.live = new Map(); // chatId -> { kind: 'cli'|'api', session, timer, permissions: Map }
    this.compacting = new Map(); // chatId -> { auto, stop, done }: its summary is being written
    this.resting = new Map(); // chatId -> { model, accountId, warm, timer }: over its budget, compacted once the user is away
    this.working = new Set(); // chats with a message on its way to the engine
    this.apiBusy = new Set(); // API chats that are answering
    this.deltas = new Map(); // chatId -> { text, timer }: streamed text not sent to the page yet
    this.active = null; // the account picked on the page: it runs every chat
    this.images = new ImageStore();
    this.media = new Map(); // token -> video file the page may play
    this.mediaKey = crypto.randomBytes(16).toString('hex');
    this.closing = new Map(); // chatId -> promise, while an old Claude Code process exits
    this.modelLists = new Map(); // 'cli:<account>' (models and commands) | 'api' -> { at, list: Promise }
    this.tray = new Tray(); // attached files that are not sent yet, or whose answer is pending
    this.savings = new Savings(deps.userData);
    this.promptDir = path.join(deps.userData, 'chat-prompts');
    this.budgetWarned = new Set(); // chats already told they are near their budget
    this.edits = new Map(); // file -> the chat that edited it last (folderWatch.js)
  }

  // Streamed text is joined for a moment; any other event of that chat sends it first, so the
  // page always gets things in order.
  emit(chatId, type, payload = {}) {
    if (type === 'delta') {
      const d = this.deltas.get(chatId);
      if (d) d.text += payload.text;
      else this.deltas.set(chatId, { text: payload.text, timer: setTimeout(() => this.flushDelta(chatId), DELTA_MS) });
      return;
    }
    this.flushDelta(chatId);
    this.deps.emit({ chatId, type, ...payload });
  }

  flushDelta(chatId) {
    const d = this.deltas.get(chatId);
    if (!d) return;
    clearTimeout(d.timer);
    this.deltas.delete(chatId);
    this.deps.emit({ chatId, type: 'delta', text: d.text });
  }

  isBusy(chatId) {
    const entry = this.live.get(chatId);
    return this.apiBusy.has(chatId) || !!(entry && entry.kind === 'cli' && entry.session.busy);
  }

  // The model and effort of a chat that is being answered now, as "Opus 5.6 (high)", or null
  // when none is. Without a known effort, only the model.
  workingModel() {
    const id = [...this.live.keys(), ...this.apiBusy].find((x) => this.isBusy(x));
    if (!id) return null;
    const chat = this.chats.get(id) || {};
    const applied = (this.live.get(id) || {}).applied || {};
    const model = catalog.prettyModel(applied.model || chat.model) || 'Default model';
    const effort = applied.effort || chat.effort;
    return effort ? `${model} (${effort})` : model;
  }

  // One message at a time per chat: a second one while the process starts would start two.
  async exclusive(chatId, fn) {
    if (this.compacting.has(chatId)) throw notYet(tr('This chat is being compacted; try again in a moment.'));
    if (this.working.has(chatId)) throw notYet(tr('The last message is still being sent. Try again in a moment.'));
    this.working.add(chatId);
    try { return await fn(); } finally { this.working.delete(chatId); }
  }

  account(id) {
    const a = this.deps.store.find(id);
    if (!a) throw new Error(tr('Account not found'));
    return a;
  }

  // Looked up again every hour, or at once if the file is gone (Claude Code updates itself).
  async claudePath() {
    if (this.deps.claudePath) return this.deps.claudePath;
    if (this.cliFile && Date.now() - this.cliFile.at < MODELS_TTL_MS && fs.existsSync(this.cliFile.path)) return this.cliFile.path;
    const p = await cli.newestClaude();
    this.cliFile = p ? { path: p, at: Date.now() } : null;
    if (!p) throw new Error(tr('Claude Code was not found. Install it, sign in, and try again.'));
    return p;
  }

  apiKey() {
    const s = this.deps.secrets;
    return s && s.get ? s.get('anthropic-api') : null;
  }

  createApiClient() {
    const key = this.apiKey();
    if (!key) throw new Error(tr('Add an Anthropic API key on the AI Hub to use the API engine.'));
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

  async cliModels(acc) { return (await this.cliOffer(acc)).models; }

  // What Claude Code offers an account outside of any project: { models, commands }.
  cliOffer(acc) {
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
      ...(own.status === 'fulfilled' ? own.value : [failed('cli', tr('Claude Code models unavailable'), own.reason)]),
      ...(api.status === 'fulfilled' ? api.value : [failed('api', tr('API key models unavailable'), api.reason)]),
    ];
  }

  // The listed model for an id, or an error: a chat never runs with a made-up model.
  async pickModel(accountId, model, engine) {
    const list = engine === 'api' ? await this.apiModels() : await this.cliModels(this.account(accountId));
    const m = catalog.findModel(list, model, engine);
    if (!m) throw new Error(tr('{model} is not available for this account. Pick another model.', { model: catalog.prettyModel(model) || tr('That model') }));
    return m;
  }

  // Auto mode depends on the model; every other mode works everywhere.
  checkMode(m, mode) {
    if (!['default', 'acceptEdits', 'auto', 'plan'].includes(mode)) throw new Error(tr('Unknown permission mode'));
    if (mode === 'auto' && m && !m.auto) throw new Error(tr('{model} does not support auto mode.', { model: m.label }));
    return mode;
  }

  // The user's default mode, or "ask" when the model cannot do it.
  defaultMode(m) {
    const mode = this.chats.settings().permissionMode;
    return mode === 'auto' && m && !m.auto ? 'default' : mode;
  }

  checkEffort(m, effort) {
    if (!effort) return null;
    if (!m.efforts.includes(effort)) throw new Error(m.efforts.length ? tr('{model} supports these effort levels: {list}.', { model: m.label, list: m.efforts.join(', ') }) : tr('{model} has no effort setting.', { model: m.label }));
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
    for (const c of this.chats.list().filter((x) => this.reaches(accountId, x))) {
      add(c.folder, { id: c.id, title: c.title, updatedAt: c.updatedAt, source: 'tally', engine: c.engine, model: c.model, effort: c.effort || null, contextTokens: c.contextTokens || 0 });
    }
    let sessions;
    try { sessions = await this.deps.listSessions(this.deps.store.accounts); } catch { sessions = []; }
    // The version of a chat before a message was edited is hidden, unless it is the user's own
    // Claude Code chat or is open there right now.
    const replaced = new Set(this.chats.list().flatMap((c) => (c.replaced || []).filter((id) => id !== c.adopted)));
    for (const s of sessions) {
      if (replaced.has(s.id) && !s.open) continue;
      if (!s.accountIds || !s.accountIds.includes(acc.id) || !s.folder) continue;
      if (this.chats.bySession(s.id)) continue;
      add(s.folder, { id: ccId(s.id), title: s.name || s.title || tr('Untitled chat'), updatedAt: s.lastUsed, source: 'claude-code', engine: 'cli', model: null, contextTokens: null });
    }
    const out = [...groups.values()];
    for (const g of out) g.chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out.sort((a, b) => (b.chats[0].updatedAt || 0) - (a.chats[0].updatedAt || 0));
  }

  // ---------- chats ----------
  async create({ accountId, folder, model, effort, mode, engine, answers, rule }) {
    this.account(accountId);
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(tr('That folder does not exist.'));
    const eng = engine === 'api' ? 'api' : 'cli';
    if (eng === 'api' && !this.apiKey()) throw new Error(tr('Add an Anthropic API key on the AI Hub to use the API engine.'));
    const style = { answers: cleanStyle(answers), rule: cleanRule(rule) };
    if (!model) {
      if (eng === 'api') throw new Error(tr('Pick a model first.'));
      return this.chats.create({ accountId, folder, mode: mode ? this.checkMode(null, mode) : undefined, engine: eng, ...style });
    }
    const m = await this.pickModel(accountId, model, eng);
    return this.chats.create({ accountId, folder, model: m.id, effort: this.checkEffort(m, effort), mode: eng === 'cli' ? (mode ? this.checkMode(m, mode) : this.defaultMode(m)) : undefined, engine: eng, ...style });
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
    const compactions = chat.compactions || [];
    // What the first session was seeded with (a branch). Later seeds are the compactions below.
    const first = compactions.length ? compactions[0].fromSeed : chat.seed;
    if (first) msgs.push({ id: `seed-${chat.id}`, role: 'summary', text: first, tools: [], usage: null, at: null });
    const addSummary = (c, id) => msgs.push({ id: `summary-${id}`, role: 'summary', text: c.summary, tools: [], usage: null, at: c.at ? new Date(c.at).toISOString() : null });
    for (let i = 0; i < files.length; i++) {
      const c = compactions.find((x) => x.toSession === chat.sessions[i]);
      if (c) addSummary(c, chat.sessions[i]);
      if (files[i]) msgs.push(...await readMessages([files[i]], { images: this.images, until: (chat.cuts && chat.cuts[chat.sessions[i]]) || null }));
    }
    const pending = compactions.find((x) => !x.toSession);
    if (pending) addSummary(pending, 'pending'); // the next message starts from it
    const found = this.chats.readChanges(chat.id);
    if (found.size) for (const m of msgs) for (const t of m.tools || []) if (found.has(t.id)) t.changes = join(t.changes, found.get(t.id));
    return msgs;
  }

  async open(chatId) {
    if (String(chatId).startsWith('cc:')) {
      const sid = String(chatId).slice(3);
      if (!SESSION_ID.test(sid)) throw new Error(tr('Unknown chat'));
      const linked = this.chats.bySession(sid);
      if (linked) return this.open(linked.id);
      const s = await this.findSession(sid);
      if (!s) throw new Error(tr('That chat no longer exists.'));
      const roots = s.accountIds.map((id) => this.deps.store.find(id)).filter(Boolean).map((a) => this.deps.realProjects(a)).filter(Boolean);
      const file = this.deps.findTranscript(roots, sid);
      const messages = file ? await readMessages([file], { images: this.images }) : [];
      if (!s.open) stopAgents(messages);
      const chat = { id: chatId, mode: this.chats.settings().permissionMode, title: s.name || s.title || tr('Untitled chat'), accountId: s.accountIds.includes(this.active) ? this.active : s.ownerId || s.accountIds[0], folder: s.folder, engine: 'cli', model: this.lastModel(messages), effort: null, budget: this.chats.settings().budget, sessions: [sid], source: 'claude-code' };
      return { chat, messages, context: { tokens: lastContext(messages), budget: chat.budget }, busy: false, pending: [], subagents: await readSubagents([file]) };
    }
    const chat = this.chats.get(chatId);
    if (!chat) throw new Error(tr('Unknown chat'));
    const messages = this.markReviewable(chat, await this.loadMessages(chat));
    const tokens = chat.contextTokens || lastContext(messages);
    // What is still going on, for a page that left this chat and came back.
    const live = this.live.get(chatId);
    const agents = (live && live.subagents) || [];
    stopAgents(messages, (id) => agents.some((a) => a.id === id && a.background));
    const subagents = mergeSubagents(await this.subagentsOf(chat), live && live.subagents);
    const busy = this.isBusy(chatId); // after the waits above, so the page does not start with old news
    const run = this.compacting.get(chatId);
    return {
      chat: { ...chat, source: 'tally', applied: (live && live.applied) || null },
      messages,
      context: { tokens, budget: chat.budget },
      busy,
      compacting: run ? (run.auto ? 'auto' : 'asked') : null,
      pending: live ? [...live.permissions.values()] : [],
      subagents,
    };
  }

  // Subagents Claude Code kept for this chat's sessions. API chats have none.
  async subagentsOf(chat) {
    if (chat.engine === 'api') return [];
    return readSubagents(this.transcriptFiles(chat));
  }

  // The summary a chat is about to continue from can be corrected, until a message uses it.
  markReviewable(chat, messages) {
    if (chat.engine === 'api') {
      const at = messages.map((m) => m.role).lastIndexOf('summary');
      const used = at >= 0 && messages.slice(at + 1).some((m) => m.role === 'user');
      if (at >= 0 && !used && String(messages[at].id).startsWith('summary-')) messages[at] = { ...messages[at], editable: true };
      return messages;
    }
    return chat.pendingFresh ? messages.map((m) => (m.id === 'summary-pending' ? { ...m, editable: true } : m)) : messages;
  }

  // The model that wrote the last answer.
  lastModel(messages) {
    const m = [...messages].reverse().find((x) => x.role === 'assistant' && x.model);
    return m ? m.model : null;
  }

  // ---------- the account that runs a chat ----------
  useAccount({ accountId }) {
    this.active = this.account(accountId).id;
    return true;
  }

  // True when this account can continue the chat: it reads the same Claude Code history.
  reaches(accountId, chat) {
    if (accountId === chat.accountId || chat.engine === 'api') return true;
    const root = (id) => { const a = this.deps.store.find(id); return a ? this.deps.realProjects(a) : null; };
    const to = root(accountId);
    const from = root(chat.accountId);
    if (from && to) return path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase();
    // The account it was using is no longer in Tally: what counts is where its history is.
    const last = (chat.sessions || [])[chat.sessions.length - 1];
    return !last || !!(to && this.deps.findTranscript([to], last));
  }

  // Hands the chat to the account picked on the page. The history is shared, so the next
  // message continues the same conversation; an answer in progress ends where it started.
  async toActive(chat) {
    const id = this.active;
    if (!id || id === chat.accountId || !this.deps.store.find(id)) return chat;
    if (this.isBusy(chat.id) || this.working.has(chat.id) || this.compacting.has(chat.id)) return chat;
    if (!this.reaches(id, chat)) throw new Error(tr('This chat is saved in an account that does not share its history with the one you picked. Turn on Settings → Chat history to use it from any account.'));
    const patch = { accountId: id };
    let lost = null;
    if (chat.engine !== 'api' && chat.model) {
      const m = catalog.findModel(await this.cliModels(this.account(id)), chat.model, 'cli');
      if (!m) { lost = catalog.prettyModel(chat.model); Object.assign(patch, { model: null, effort: null }); }
      if (chat.mode === 'auto' && m && !m.auto) patch.mode = 'default';
    }
    // The list may have taken a moment: another call can have moved it or started an answer.
    if (chat.accountId === id || this.isBusy(chat.id) || this.working.has(chat.id) || !this.chats.get(chat.id)) return chat;
    this.closeLive(chat.id);
    this.chats.update(chat.id, patch);
    this.emit(chat.id, 'account', { accountId: id });
    if (lost) this.emit(chat.id, 'notice', { text: tr('{model} is not available for this account, so the chat continues with its default model.', { model: lost }) });
    return this.chats.get(chat.id);
  }

  // The Tally record of a chat, adopting a Claude Code one first. The window is told the
  // new id before anything else uses it.
  async own(chatId, { move = true } = {}) {
    if (!String(chatId).startsWith('cc:')) {
      const chat = this.chats.get(chatId);
      if (!chat) throw new Error(tr('Unknown chat'));
      return move ? this.toActive(chat) : chat;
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
    if (!s) throw new Error(tr('That chat no longer exists.'));
    const known = (id) => !!id && !!this.deps.store.find(id);
    const accountId = [s.accountIds.includes(this.active) ? this.active : null, s.ownerId, ...s.accountIds].find(known);
    if (!accountId) throw new Error(tr('No account in Tally shares this chat.'));
    // Keep the model the chat was using if the account still has it, else Claude Code's default.
    const file = this.deps.findTranscript([this.deps.realProjects(this.account(accountId))].filter(Boolean), sid);
    const used = file ? this.lastModel(await readMessages([file])) : null;
    const m = used ? await this.pickModel(accountId, used, 'cli').catch(() => null) : null;
    // Another call may have adopted it during the waits above.
    return this.chats.bySession(sid) || this.chats.create({ accountId, folder: s.folder, model: m && m.id, mode: this.defaultMode(m), engine: 'cli', title: s.name || s.title || tr('Untitled chat'), sessions: [sid], adopted: sid });
  }

  // ---------- engine B ----------
  async promptFile(chat) {
    const memory = await intel.memoryFor(chat.folder, { maxTokens: 1500 });
    const parts = [PICTURES_NOTE];
    const style = answersText({ answers: chat.answers, rule: chat.rule, engine: 'cli' });
    if (style) parts.push(style);
    if (memory.trim()) parts.push(`Project memory kept by Tally:\n${memory.trim()}`);
    if (chat.seed) parts.push(chat.seed);
    fs.mkdirSync(this.promptDir, { recursive: true });
    const file = path.join(this.promptDir, `${chat.id}.md`);
    fs.writeFileSync(file, parts.join('\n\n'), 'utf8');
    return file;
  }

  // undo: the chat before the edit this start is for, put back if the process ends too early.
  async startCli(chat, undo = null) {
    if (this.closing.has(chat.id)) await this.closing.get(chat.id);
    const acc = this.account(chat.accountId);
    const settings = this.chats.settings();
    if (!fs.existsSync(chat.folder)) throw new Error(tr('The folder of this chat no longer exists: {folder}', { folder: chat.folder }));
    if (chat.model) {
      // Chats saved with a short alias, or with a model that was retired since.
      const m = await this.pickModel(chat.accountId, chat.model, 'cli');
      const effort = m.efforts.includes(chat.effort) ? chat.effort : null;
      const mode = chat.mode === 'auto' && !m.auto ? 'default' : chat.mode;
      const moved = mode !== chat.mode;
      if (m.id !== chat.model || effort !== (chat.effort || null) || moved) this.chats.update(chat.id, { model: m.id, effort, mode });
      if (moved) this.emit(chat.id, 'mode', { mode });
    }
    let resumeId = chat.pendingFresh ? null : (chat.sessions || [])[chat.sessions.length - 1] || null;
    // A session stopped before it saved anything cannot be resumed.
    if (resumeId && !this.deps.findTranscript([this.deps.realProjects(acc)].filter(Boolean), resumeId)) resumeId = null;
    // Two processes writing to one session would corrupt it, so a chat that is open in a
    // terminal continues here in a copy with the whole history.
    const elsewhere = !!resumeId && await this.deps.isOpen(resumeId).catch(() => false);
    const resumeAt = resumeId && chat.resumeAt && chat.resumeAt.session === resumeId ? chat.resumeAt.at : null;
    const fork = elsewhere || !!resumeAt;
    // Everything slow comes first: the model or mode may change until the process starts.
    const claudePath = await this.claudePath();
    const appendPromptFile = await this.promptFile(chat);
    if (this.quit || !this.chats.get(chat.id)) throw new Error(tr('This chat was closed.'));
    const cwd = longPath(chat.folder);
    const session = new ClaudeCodeSession({
      claudePath,
      cwd,
      env: cli.cliEnv({ configDir: acc.configDir, isDefault: this.deps.isDefaultDir(acc.configDir), extra: cli.outputLimitEnv(settings.outputLimits) }),
      model: chat.model,
      effort: chat.effort,
      resumeId,
      resumeAt,
      fork,
      images: this.images,
      appendPromptFile,
      permissionMode: chat.mode || settings.permissionMode,
      spawnImpl: this.deps.spawnImpl,
    });
    const entry = { kind: 'cli', session, permissions: new Map(), timer: null, applied: null, failed: false, undo: undo || (fork ? this.snapshot(chat) : null) };
    entry.watch = new FolderWatch({
      folder: cwd,
      places: chat.places || [],
      edits: this.edits,
      moved: (places) => this.chats.update(chat.id, { places }, { later: true }),
      found: (toolId, changes) => { session.addChanges(toolId, changes); this.chats.addChanges(chat.id, toolId, changes); },
    });
    session.on('tool-start', (t) => entry.watch.begin(t));
    session.on('tool-end', ({ id, ...result }) => entry.watch.end(id, result));
    let measured = !!resumeId; // the first answer of a fresh session shows its starting size
    session.on('session', ({ sessionId }) => {
      const c = this.chats.get(chat.id);
      if (!c) return;
      if (!(c.sessions || []).includes(sessionId)) {
        // A copy holds the history of the session it came from, so it takes its place.
        // Claude Code can also make one by itself, for a chat another account started.
        const from = resumeId;
        const compactions = (c.compactions || []).map((x) => (x.toSession === from ? { ...x, toSession: sessionId } : x));
        const cuts = Object.fromEntries(Object.entries(c.cuts || {}).filter(([id]) => id !== from));
        this.chats.update(chat.id, { sessions: [...(c.sessions || []).filter((id) => id !== from), sessionId], compactions, cuts, resumeAt: null, pendingFresh: false }, { later: true });
        this.chats.flush();
        if (elsewhere) this.emit(chat.id, 'notice', { text: tr('This chat is also open in Claude Code, so it continues here in its own copy. The other window is not affected.') });
      }
      this.reportApplied(chat.id, entry);
    });
    session.on('mode', (mode) => { this.chats.update(chat.id, { mode }, { later: true }); this.emit(chat.id, 'mode', { mode }); });
    session.on('status', (s) => this.emit(chat.id, 'status', s));
    session.on('subagents', (list) => { entry.subagents = list; this.touch(chat.id); this.emit(chat.id, 'subagents', { subagents: list }); });
    session.on('notice', (n) => this.emit(chat.id, 'notice', n));
    session.on('limit', ({ window: w, resetsAt }) => {
      if (entry.limitSaid) return;
      entry.limitSaid = true;
      const at = resetsAt ? ` ${tr('It resets {time}.', { time: I18N.dayTime(resetsAt) })}` : '';
      this.emit(chat.id, 'notice', { text: tr('This account is close to its {limit}.', { limit: LIMIT_NAMES[w] ? tr(LIMIT_NAMES[w]) : tr('usage limit') }) + at });
    });
    session.on('delta', (text) => this.emit(chat.id, 'delta', { text }));
    session.on('tool', (t) => this.emit(chat.id, 'tool', t));
    session.on('message', (m) => this.emit(chat.id, 'message', { message: m }));
    session.on('usage', (u) => {
      const c = this.chats.get(chat.id);
      this.chats.update(chat.id, { contextTokens: u.contextTokens, ...(measured ? {} : { base: u.contextTokens }) }, { later: true });
      measured = true;
      this.emit(chat.id, 'usage', { ...u, budget: c ? c.budget : null });
      this.warnBudget(chat.id, u.contextTokens, c ? c.budget : null);
    });
    session.on('request', (u) => this.countRequest(chat.id, u, entry.applied && entry.applied.model));
    // Its own compaction would have shrunk the uncompacted chat too, so counting starts over.
    session.on('own-compact', () => { if ((this.chats.get(chat.id) || {}).saving) this.chats.update(chat.id, { saving: null }); });
    session.on('permission', (p) => {
      // A tool the user allowed for this chat runs without asking again.
      if (this.allowedHere(chat.id, p.tool)) { session.answerPermission(p.requestId, true, p.input); return; }
      const changes = preview(p.tool, p.input, cwd);
      const asked = changes ? { ...p, changes } : p;
      entry.permissions.set(p.requestId, asked);
      this.emit(chat.id, 'permission', asked);
    });
    session.on('permission-cancel', ({ requestId }) => {
      if (entry.permissions.delete(requestId)) this.emit(chat.id, 'permission-cancel', { requestId });
    });
    session.on('done', (d) => {
      this.touch(chat.id);
      this.chats.flush();
      if (entry.undo && this.sessionSaved(chat.id)) entry.undo = null;
      // A subagent can work on after the answer, and still waits for what it asked.
      for (const [id, p] of entry.permissions) if (!p.agent) entry.permissions.delete(id);
      entry.failed = !d.ok;
      entry.watch.idle({ stopped: !!d.stopped });
      this.releaseFiles(entry, d.ok);
      if (d.ok) this.emit(chat.id, 'done', { stopped: !!d.stopped });
      else this.emit(chat.id, 'error', { message: d.error });
      if (d.ok) this.afterTurn(chat.id);
    });
    session.on('exit', ({ message }) => {
      const current = this.live.get(chat.id) === entry;
      if (current) this.live.delete(chat.id);
      clearTimeout(entry.timer);
      entry.watch.close();
      for (const requestId of entry.permissions.keys()) this.emit(chat.id, 'permission-cancel', { requestId });
      this.chats.flush();
      // It ended by itself before the copy it was writing existed. Without this the chat
      // would point at nothing and its history would be gone.
      if (current && entry.undo && this.chats.get(chat.id) && !this.sessionSaved(chat.id)) {
        this.restore(chat.id, entry.undo);
        if (undo) this.emit(chat.id, 'restored');
      }
      // A failed turn already said why; a process Tally closed on purpose has nothing to say.
      if (current && message && !entry.failed) this.emit(chat.id, 'error', { message });
    });
    session.start(); // may throw; the chat then has no process
    this.live.set(chat.id, entry);
    this.touch(chat.id);
    return entry;
  }

  // Whether the session a chat is on now has its file.
  sessionSaved(chatId) {
    const c = this.chats.get(chatId);
    return !!c && !c.resumeAt && !c.pendingFresh && !!this.transcriptFiles(c).pop();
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
    entry.timer = setTimeout(() => { if (!entry.session.busy && !entry.permissions.size) this.closeLive(chatId); }, IDLE_CLOSE_MS);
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
    const style = answersText({ answers: chat.answers, rule: chat.rule, engine: 'api' });
    return [style ? `How to answer:\n${style}` : '', memory.trim() ? `Project memory:\n${memory.trim()}` : '', map ? `Files in the project:\n${map}` : ''].filter(Boolean).join('\n\n');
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
    // A failed message that was sent again is only in the history once.
    if (entry.session.resent && extraDisplay.length && st.display && st.display.length && st.display[st.display.length - 1].role === 'user') st.display = st.display.slice(0, -1);
    entry.session.resent = false;
    st.display = [...(st.display || []), ...extraDisplay].slice(-400);
    if (this.chats.get(chat.id)) this.chats.writeState(chat.id, { ...entry.session.toJSON(), prefix: st.prefix, display: st.display });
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

  // ---------- writing helpers: "/" and "@" ----------
  // The commands and skills a message can start with in this chat, or in a new one of that folder.
  async commands({ chatId, accountId, folder }) {
    const entry = this.live.get(chatId);
    const own = entry && entry.kind === 'cli' ? await entry.session.commands() : null;
    if (own) return commandList.fromCli(own);
    const offer = await this.cliOffer(this.account(accountId)).catch(() => null);
    return commandList.merge(commandList.fromFolder(folder), (offer && offer.commands) || []);
  }

  // Files of the project that match what was typed after "@". recent: files of the chat, shown first.
  async files({ folder, query, recent }) {
    if (!folder) return [];
    const base = path.resolve(folder);
    const inside = (Array.isArray(recent) ? recent : []).slice(0, 20).map((f) => path.relative(base, path.resolve(base, String(f))).replace(/\\/g, '/'));
    return projectFiles.find(await projectFiles.list(base), query, { recent: [...new Set(inside)] });
  }

  // Files stay until their answer arrives, so a failed message can be sent again.
  releaseFiles(entry, ok) {
    if (ok && entry.files) this.tray.drop(entry.files);
    entry.files = null;
  }

  // One request to the model: adds what it did not have to read again.
  countRequest(chatId, usage, applied) {
    const c = this.chats.get(chatId);
    if (!c || !c.saving) return;
    this.chats.update(chatId, { saving: this.savings.request(c.saving, usage, c.model || applied) }, { later: true });
  }

  // ---------- sending ----------
  // Answers { ok, chatId }, or { notYet, message } when the chat is busy for a moment: the page
  // only gets the text of an error, in the user's language, so it could not tell them apart.
  async send({ chatId, text, files }) {
    const body = String(text || '').trim();
    const ids = Array.isArray(files) ? files : [];
    if (!body && !ids.length) throw new Error(tr('Empty message'));
    try {
      return await this.goOn(chatId, async () => {
        const chat = await this.own(chatId);
        return this.exclusive(chat.id, () => this.deliver(chat, body, { ids }));
      });
    } catch (e) {
      if (!e.notYet) throw e;
      return { ok: false, notYet: true, message: e.message };
    }
  }

  // The user goes on with a chat that Tally was going to compact, or is compacting by itself:
  // that stops, so the message does not wait for it. If nothing is sent after all, it is due again.
  async goOn(chatId, fn) {
    const rest = this.resting.get(chatId);
    if (rest) clearTimeout(rest.timer);
    const run = this.compacting.get(chatId);
    if (run && run.auto) { run.stop.abort(); await run.done.catch(() => { /* told where it runs */ }); }
    try { return await fn(); } finally {
      if (rest && this.resting.get(chatId) === rest) this.rest(chatId, rest);
    }
  }

  // edit: { messageId, files, attachments, undo } when the message replaces an earlier one;
  // its files are sent again with it.
  async deliver(chat, body, { ids = [], edit = null } = {}) {
    if (this.isBusy(chat.id)) throw notYet(tr('Claude is still answering. Stop it or wait.'));
    const attached = ids.length ? this.tray.take(ids, await this.reader(chat)) : [];
    let content = toContent(attached, body);
    if (edit && edit.files.length) content = [...edit.files, { type: 'text', text: body }];
    if (this.needsCompact(chat) && !this.isWarm(chat)) {
      await this.compactNow(chat);
      if (!this.chats.get(chat.id)) throw new Error(tr('This chat was closed.'));
    }
    if (chat.title === 'New chat') {
      const shown = (body || attached.map((f) => f.name).join(', ')).replace(/\s+/g, ' ').slice(0, TITLE_CHARS);
      this.chats.update(chat.id, { title: shown });
      this.writeTitle(chat.id, body, shown).catch(() => { /* the first words stay as the title */ });
    }
    // The API engine's history is saved with the chat, so its pictures travel as thumbnails.
    const files = chat.engine === 'api' ? { attachments: edit ? edit.attachments : attached.map(Tray.meta) } : shownFiles(content, this.images);
    const userMsg = { id: crypto.randomUUID(), role: 'user', text: body, tools: [], usage: null, at: new Date().toISOString(), images: [], attachments: [], ...files, ...(attached.length ? { sent: attached.map(Tray.meta) } : {}) }; // sent: for Retry
    if (chat.engine === 'api') {
      this.apiBusy.add(chat.id);
      this.runApi(chat, content, userMsg, ids);
    } else {
      const entry = this.live.get(chat.id) || await this.startCli(chat, edit && edit.undo);
      entry.failed = false;
      entry.files = ids;
      entry.watch.turn();
      if (!entry.session.send(content, userMsg.id)) throw new Error(tr('Claude Code closed. Send the message again.'));
      this.touch(chat.id);
    }
    this.wake(chat.id); // its answer decides again
    // Only now is it certain that the message went out; answers always arrive later.
    if (edit) this.emit(chat.id, 'rewound', { messageId: edit.messageId });
    this.emit(chat.id, 'message', { message: userMsg });
    return { ok: true, chatId: chat.id };
  }

  async runApi(chat, content, userMsg, ids = []) {
    let entry;
    let ok = false;
    let stopped = false;
    const shown = [userMsg];
    try {
      entry = await this.apiChat(chat);
      const last = await entry.session.send(content, (type, payload) => {
        if (type === 'message') shown.push(payload.message);
        if (type === 'usage') {
          this.chats.update(chat.id, { contextTokens: payload.contextTokens }, { later: true });
          this.countRequest(chat.id, payload);
          this.emit(chat.id, 'usage', { ...payload, budget: chat.budget });
          this.warnBudget(chat.id, payload.contextTokens, chat.budget);
        } else this.emit(chat.id, type, payload);
      });
      this.saveApi(chat, entry, shown);
      if (last) this.chats.update(chat.id, { contextTokens: last.contextTokens }, { later: true });
      ok = true;
      this.apiBusy.delete(chat.id);
      this.tray.drop(ids);
      this.emit(chat.id, 'done', {});
    } catch (e) {
      this.apiBusy.delete(chat.id);
      if (entry && !ok) { try { this.saveApi(chat, entry, shown); } catch { /* the error below matters more */ } }
      stopped = !!e && e.name === 'APIUserAbortError';
      this.emit(chat.id, 'error', { message: stopped ? tr('Stopped.') : (e && e.message) || tr('The API request failed'), stopped });
    }
    this.chats.flush();
    if (ok || stopped) this.afterTurn(chat.id);
  }

  // Over the budget, and a summary would really make it smaller: Claude Code's own prompt and
  // tools are always there, so with a small budget every answer would be compacted for nothing.
  needsCompact(chat) {
    if (!budgetLib.shouldCompact(chat.contextTokens, chat.budget)) return false;
    return !chat.base || chat.contextTokens - chat.base > budgetLib.clampBudget(chat.budget) / 4;
  }

  // After each answer: a chat over its budget is compacted once the user has been away for a while.
  // Doing it at once made the next message wait for the summary, and Claude read again what it
  // had just worked with.
  afterTurn(chatId) {
    this.wake(chatId);
    const chat = this.chats.get(chatId);
    if (chat && !this.quit && this.needsCompact(chat)) this.rest(chatId, { model: chat.model, accountId: chat.accountId, warm: true, timer: null });
  }

  rest(chatId, r) {
    clearTimeout(r.timer);
    r.timer = setTimeout(() => this.compactAway(chatId, r), this.deps.awayMs == null ? AWAY_MS : this.deps.awayMs);
    this.resting.set(chatId, r);
  }

  wake(chatId) {
    const r = this.resting.get(chatId);
    if (!r) return;
    clearTimeout(r.timer);
    this.resting.delete(chatId);
  }

  // The last answer was a moment ago, with this model and account: the next message reads the whole
  // chat from Claude's cache, so it goes at once instead of waiting for a summary.
  isWarm(chat) {
    const r = this.resting.get(chat.id);
    return !!r && r.warm && r.model === chat.model && r.accountId === chat.accountId;
  }

  async compactAway(chatId, r) {
    const goesOn = () => this.resting.get(chatId) !== r || this.working.has(chatId) || this.isBusy(chatId);
    if (goesOn() || !this.needsCompact(this.chats.get(chatId))) return;
    // It closes Claude Code, and with it a subagent that works on or waits for an answer.
    const live = this.live.get(chatId);
    if (live && (live.permissions.size || (live.subagents || []).some((a) => a.background))) { this.rest(chatId, r); return; }
    try {
      const chat = await this.toActive(this.chats.get(chatId));
      if (!goesOn()) await this.compactNow(chat, { auto: true });
    } catch (e) {
      this.wake(chatId); // the next message tries it again before it goes
      this.emit(chatId, 'error', { message: tr('Compaction failed: {error}', { error: e.message }) });
    }
  }

  stop(chatId) {
    const entry = this.live.get(chatId);
    if (!entry) return false;
    if (entry.kind === 'cli') entry.session.interrupt();
    else entry.session.stop();
    return true;
  }

  // allow + always: the tool is allowed for the rest of this chat (only this chat, only this tool).
  permission({ chatId, requestId, allow, always }) {
    const entry = this.live.get(chatId);
    if (!entry || entry.kind !== 'cli' || !entry.permissions.has(requestId)) return false;
    const { input, tool, toolId } = entry.permissions.get(requestId);
    entry.permissions.delete(requestId);
    this.touch(chatId);
    if (allow && always) this.allowTool(chatId, tool);
    if (allow) entry.watch.started(toolId);
    const sent = entry.session.answerPermission(requestId, !!allow, input);
    // Answered on the page or in a notification: the other one has to know.
    if (sent) this.emit(chatId, 'permission-answered', { requestId, allow: !!allow });
    return sent;
  }

  allowedHere(chatId, tool) {
    const c = this.chats.get(chatId);
    return !!c && !!tool && !NOT_ALWAYS.includes(tool) && (c.allowed || []).includes(tool);
  }

  allowTool(chatId, tool) {
    const c = this.chats.get(chatId);
    if (!c || !tool || NOT_ALWAYS.includes(tool)) return;
    const allowed = [...new Set([...(c.allowed || []), String(tool)])].slice(0, 50);
    this.chats.update(chatId, { allowed });
  }

  // Takes back what was allowed for a chat: the tools named, or all of them.
  forgetTools({ chatId, tools }) {
    const c = this.chats.get(chatId);
    if (!c) throw new Error(tr('Unknown chat'));
    const drop = Array.isArray(tools) ? tools.map(String) : null;
    return this.chats.update(chatId, { allowed: drop ? (c.allowed || []).filter((t) => !drop.includes(t)) : [] });
  }

  // Once per crossing of 80% of the budget: the user can finish the step before Tally compacts.
  warnBudget(chatId, contextTokens, budget) {
    const b = budgetLib.clampBudget(budget);
    const ctx = Number(contextTokens) || 0;
    if (ctx < b * BUDGET_WARN) { this.budgetWarned.delete(chatId); return; }
    if (this.budgetWarned.has(chatId)) return;
    this.budgetWarned.add(chatId);
    this.emit(chatId, 'notice', { text: tr('This chat is at {pct}% of its context budget ({n} of {budget}). Past the budget, Tally compacts it when you have not written for {min} minutes, and shows you the summary to check. You can also compact it now.', { pct: Math.round((ctx / b) * 100), n: I18N.about(ctx), budget: I18N.about(b), min: AWAY_MS / 60000 }) });
  }

  // ---------- compaction (ideas 1-2) ----------
  // The model on this computer that writes summaries and titles, when the summarizer is Ollama;
  // null when it is Claude (or Ollama is not there). Nothing is sent to Anthropic for it.
  async localModel() {
    const settings = this.chats.settings();
    if (settings.summarizer !== 'ollama' || !this.deps.ollama) return null;
    const url = this.deps.ollamaUrl ? this.deps.ollamaUrl() : undefined;
    let model = settings.ollamaModel;
    if (!model) {
      const st = await this.deps.ollama.status(url);
      const m = (st.models || []).find((x) => !x.embedding);
      if (!m) throw new Error(tr('Ollama has no chat model; pull one or switch the summarizer to Claude.'));
      model = m.name;
    }
    return { url, model };
  }

  // With the local summarizer on, a short title is written from the first message. Otherwise the
  // first words stand as the title, as before.
  async writeTitle(chatId, text, shown) {
    const body = String(text || '').trim();
    if (!body) return;
    const local = await this.localModel().catch(() => null);
    if (!local) return;
    const raw = await this.deps.ollama.chat(local.url, local.model, [{ role: 'user', content: `Write a title of at most six words for a chat that starts with the message below. Answer with the title only: no quotes, no full stop.\n\n${body.slice(0, 1500)}` }]);
    const line = String(raw || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
    const title = line.replace(/^["'`#*\s]+|["'`*.\s]+$/g, '').replace(/\s+/g, ' ').slice(0, TITLE_CHARS);
    const cur = this.chats.get(chatId);
    // Only if the user has not renamed the chat meanwhile.
    if (!title || !cur || cur.title !== shown) return;
    this.chats.update(chatId, { title });
    this.emit(chatId, 'title', { title });
  }

  async summarize(chat, digestText, { maxWords, signal } = {}) {
    const prompt = budgetLib.summaryPrompt(digestText) + (maxWords ? `\nKeep it under ${maxWords} words.` : '');
    // The local model is preferred; when it does not answer, Claude writes the summary and the chat says so.
    let why = null;
    try {
      const local = await this.localModel();
      if (local) return (await this.deps.ollama.chat(local.url, local.model, [{ role: 'user', content: prompt }], { signal })).trim();
    } catch (e) {
      if (signal && signal.aborted) throw e;
      why = e.message;
    }
    if (why) this.emit(chat.id, 'notice', { text: tr('Local summaries are on, but Ollama did not answer ({error}). Claude writes this summary.', { error: why }) });
    if (chat.engine === 'api') {
      const client = this.createApiClient();
      const res = await client.messages.create({ model: API_MODELS.haiku, max_tokens: 4000, messages: [{ role: 'user', content: prompt }] }, { signal });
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
      signal,
      spawnImpl: this.deps.spawnImpl,
    });
    this.savings.spent(r.usage, 'haiku');
    return r.text;
  }

  async compact(anyId) {
    const chat = await this.own(anyId);
    if (this.compacting.has(chat.id)) return this.compacting.get(chat.id).done;
    return this.exclusive(chat.id, () => this.compactNow(chat));
  }

  // auto: nobody asked for it, so it gives way to a message (goOn). The page is told when it
  // starts and ends; until the summary is written, the chat stays as it is.
  async compactNow(chat, { auto = false } = {}) {
    if (this.compacting.has(chat.id)) return null;
    const run = { auto, stop: new AbortController(), done: null };
    this.compacting.set(chat.id, run);
    run.done = this.shorten(chat, run);
    return run.done;
  }

  async shorten(chat, { auto, stop: { signal } }) {
    const chatId = chat.id;
    let failed = false;
    this.emit(chatId, 'compacting', { on: true, auto });
    try {
      if (this.isBusy(chatId)) throw notYet(tr('Wait until Claude finishes answering.'));
      const messages = await this.loadMessages(chat);
      if (!messages.length || signal.aborted) return null;
      const summary = await this.summarize(chat, digest(messages), { signal }).catch((e) => { if (!signal.aborted) throw e; });
      // Stopped, removed, or Claude Code began to answer by itself: the chat goes on as it was.
      if (!summary || signal.aborted || !this.chats.get(chatId) || this.isBusy(chatId)) return null;
      const saving = startSaving(chat.saving, 'compact', chat.contextTokens || lastContext(messages));
      const previous = (chat.sessions || [])[chat.sessions.length - 1] || null;
      const seed = budgetLib.seedText(summary, { previousSessionId: previous });
      this.wake(chatId);
      this.closeLive(chatId);
      this.budgetWarned.delete(chatId);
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
      // One that no session started from yet is replaced; its notes are part of this summary.
      // fromSeed: what the session before was seeded with, for editing a message in it.
      const unused = (chat.compactions || []).find((c) => !c.toSession);
      const compactions = [...(chat.compactions || []).filter((c) => c.toSession), { at: Date.now(), summary, fromSession: previous, fromSeed: (unused ? unused.fromSeed : chat.seed) || null, toSession: null }];
      this.chats.update(chatId, { seed, compactions, contextTokens: estimateTokens(seed), pendingFresh: true, resumeAt: null, base: null, saving });
      this.emit(chatId, 'compacted', { summary, newSessionId: null });
      return summary;
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      this.compacting.delete(chatId);
      this.emit(chatId, 'compacting', { on: false, failed });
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
      title: tr('Branch: {title}', { title: String(text || (picked && picked.text) || src.title).replace(/\s+/g, ' ').slice(0, 50) }),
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
    const mode = chat.mode === 'auto' && !m.auto ? 'default' : chat.mode;
    const entry = this.live.get(chat.id);
    if (entry && entry.kind === 'cli') {
      // Each change is recorded once Claude Code took it, so a refused one never leaves the
      // chat saying something else than what runs. Auto goes first: the new model lacks it.
      if (mode !== chat.mode) {
        await entry.session.setMode(mode);
        this.chats.update(chat.id, { mode });
        this.emit(chat.id, 'mode', { mode });
      }
      await entry.session.setModel(m.id);
      this.chats.update(chat.id, { model: m.id });
      if (effort !== (chat.effort || null)) await entry.session.setEffort(effort);
    }
    if (entry && entry.kind === 'api') Object.assign(entry.session, { model: m.id, effort, maxOutput: m.maxOutput });
    this.chats.update(chat.id, { model: m.id, effort, mode });
    if (entry && entry.kind === 'cli') await this.reportApplied(chat.id, entry);
    return this.chats.get(chat.id);
  }

  // effort null goes back to the model's own default.
  async setEffort({ chatId, effort }) {
    const chat = await this.own(chatId);
    const model = this.modelOf(chat);
    let level = null;
    if (effort) {
      const list = model ? null : await this.cliModels(this.account(chat.accountId));
      const m = model ? await this.pickModel(chat.accountId, model, chat.engine) : list.find((x) => x.isDefault) || list[0];
      level = this.checkEffort(m, effort);
    }
    const entry = this.live.get(chat.id); // after the waits above: it may have started meanwhile
    if (entry && entry.kind === 'cli') await entry.session.setEffort(level);
    if (entry && entry.kind === 'api') entry.session.effort = level;
    this.chats.update(chat.id, { effort: level });
    if (entry && entry.kind === 'cli') await this.reportApplied(chat.id, entry);
    return this.chats.get(chat.id);
  }

  modelOf(chat) {
    const entry = this.live.get(chat.id);
    return chat.model || (entry && entry.applied && entry.applied.model) || null;
  }

  // Who approves what: ask every time, accept edits, auto (Claude Code decides) or plan only.
  async setMode({ chatId, mode }) {
    const chat = await this.own(chatId);
    if (chat.engine === 'api') throw new Error(tr('The API engine only reads files, so it has no permission modes.'));
    const model = this.modelOf(chat);
    this.checkMode(mode === 'auto' && model ? await this.pickModel(chat.accountId, model, 'cli') : null, mode);
    const entry = this.live.get(chat.id); // after the waits above: it may have started meanwhile
    if (entry) {
      try { await entry.session.setMode(mode); } catch (e) {
        if (this.live.get(chat.id) === entry) throw e; // else it closed: the next start uses the mode
      }
    }
    return this.chats.update(chat.id, { mode });
  }

  // ---------- editing a sent message ----------
  // The chat goes back to just before that message and continues with the new text. The old
  // version stays in Claude Code's own history; files Claude changed meanwhile stay changed.
  async edit({ chatId, messageId, text }) {
    const body = String(text || '').trim();
    if (!body) throw new Error(tr('Empty message'));
    if (!messageId) throw new Error(tr('That message can no longer be edited.'));
    return this.goOn(chatId, () => this.resend(chatId, messageId, body));
  }

  async resend(chatId, messageId, body) {
    const chat = await this.own(chatId);
    return this.exclusive(chat.id, async () => {
      if (this.isBusy(chat.id)) throw new Error(tr('Stop the answer before editing a message.'));
      const old = (await this.loadMessages(chat)).find((m) => m.id === messageId);
      const undo = this.snapshot(chat);
      // A rewind that fails changes nothing.
      const files = chat.engine === 'api' ? await this.rewindApi(chat, messageId) : await this.rewindCli(chat, messageId);
      try {
        return await this.deliver(chat, body, { edit: { messageId, files, attachments: (old && old.attachments) || [], undo } });
      } catch (e) {
        // Nothing was sent, so the chat goes back to how it was.
        this.closeLive(chat.id);
        this.restore(chat.id, undo);
        throw e;
      }
    });
  }

  snapshot(chat) {
    return structuredClone({
      fields: Object.fromEntries(EDIT_FIELDS.map((k) => [k, chat[k]])),
      state: chat.engine === 'api' ? this.chats.readState(chat.id) : null,
    });
  }

  restore(chatId, { fields, state }) {
    this.chats.update(chatId, structuredClone(fields), { later: true });
    this.chats.flush();
    if (state && this.chats.get(chatId)) this.chats.writeState(chatId, state);
  }

  async rewindCli(chat, messageId) {
    const files = this.transcriptFiles(chat);
    let i = -1;
    let found = null;
    for (let k = files.length - 1; k >= 0 && !found; k--) if (files[k]) { found = await findParent(files[k], messageId); i = k; }
    if (!found) throw new Error(tr('That message can no longer be edited.'));
    const sid = chat.sessions[i];
    const before = (await readMessages([files[i]], { until: messageId })).length > 0;
    if (before && !found.parent) throw new Error(tr('That message can no longer be edited.'));
    const kept = chat.sessions.slice(0, i);
    const all = chat.compactions || [];
    const compactions = all.filter((c) => c.toSession === sid || kept.includes(c.toSession));
    const into = compactions.find((c) => c.toSession === sid);
    // What this session was seeded with: the first compaction after it remembers that.
    const next = all.find((c) => !compactions.includes(c));
    let seed = chat.seed || null;
    if (next) seed = 'fromSeed' in next ? next.fromSeed : (into ? budgetLib.seedText(into.summary, { previousSessionId: into.fromSession }) : null);
    const cuts = Object.fromEntries(Object.entries(chat.cuts || {}).filter(([id]) => kept.includes(id)));
    const patch = before
      ? { sessions: [...kept, sid], cuts: { ...cuts, [sid]: messageId }, resumeAt: { session: sid, at: found.parent }, compactions, pendingFresh: false }
      // Nothing came before it: a fresh session, with the summary it started from if any.
      : { sessions: kept, cuts, resumeAt: null, compactions: compactions.map((c) => (c === into ? { ...c, toSession: null } : c)), pendingFresh: true };
    // Over the budget the next message compacts what is left first, as in any chat.
    const contextTokens = before ? lastContext(await this.loadMessages({ ...chat, ...patch, seed })) : estimateTokens(seed);
    this.closeLive(chat.id);
    this.chats.update(chat.id, { ...patch, seed, contextTokens, base: null, replaced: [...new Set([...(chat.replaced || []), ...chat.sessions.slice(i)])],
      // Going back past a compaction brings the old context back: nothing is avoided any more.
      ...(compactions.length < all.length ? { saving: null } : {}) });
    return found.files;
  }

  async rewindApi(chat, messageId) {
    const entry = await this.apiChat(chat);
    const shown = entry.state.display || [];
    const at = shown.findIndex((m) => m.id === messageId && m.role === 'user');
    const after = at >= 0 ? shown.slice(at + 1) : [];
    const files = at < 0 || after.some((m) => m.role === 'summary') ? null : entry.session.rewind(after.filter((m) => m.role === 'user').length);
    if (!files) throw new Error(tr('That message can no longer be edited.'));
    entry.state.display = shown.slice(0, at);
    this.saveApi(chat, entry);
    this.chats.update(chat.id, { contextTokens: lastContext(entry.state.display) });
    return files;
  }

  // ---------- how Claude answers (answers.js) ----------
  // The instructions are read when a session starts, so the change applies from the next
  // message; the cached start of an API chat is rebuilt once.
  async setAnswers({ chatId, answers, rule }) {
    const chat = await this.own(chatId);
    const next = { answers: cleanStyle(answers), rule: cleanRule(rule) };
    if (next.answers === (chat.answers || 'normal') && next.rule === (chat.rule || '')) return chat;
    return this.exclusive(chat.id, async () => {
      if (this.isBusy(chat.id)) throw new Error(tr('Wait until Claude finishes answering.'));
      this.closeLive(chat.id);
      this.chats.update(chat.id, next);
      // They come before the chat, so the cache no longer holds it: over the budget, it compacts first.
      if (this.resting.has(chat.id)) this.resting.get(chat.id).warm = false;
      if (chat.engine === 'api') {
        const st = this.chats.readState(chat.id);
        if (st) { st.prefix = await this.apiPrefix(this.chats.get(chat.id)); this.chats.writeState(chat.id, st); }
      }
      return this.chats.get(chat.id);
    });
  }

  // ---------- reviewing a summary ----------
  // Corrects the summary the chat continues from. Only while no message has used it yet.
  async editSummary({ chatId, summary }) {
    const text = String(summary || '').trim();
    if (!text) throw new Error(tr('The summary cannot be empty.'));
    const chat = await this.own(chatId, { move: false });
    return this.exclusive(chat.id, async () => {
      if (this.isBusy(chat.id)) throw new Error(tr('Wait until Claude finishes answering.'));
      const inUse = tr('The summary is already in use. Edit it before sending the next message.');
      if (chat.engine === 'api') return this.editApiSummary(chat, text, inUse);
      const pending = (chat.compactions || []).find((c) => !c.toSession);
      if (!chat.pendingFresh || !pending) throw new Error(inUse);
      const seed = budgetLib.seedText(text, { previousSessionId: pending.fromSession });
      const compactions = (chat.compactions || []).map((c) => (c === pending ? { ...c, summary: text } : c));
      this.chats.update(chat.id, { seed, compactions, contextTokens: estimateTokens(seed) });
      return { summary: text };
    });
  }

  async editApiSummary(chat, text, inUse) {
    const entry = await this.apiChat(chat);
    const shown = entry.state.display || [];
    const at = shown.map((m) => m.role).lastIndexOf('summary');
    const used = at >= 0 && shown.slice(at + 1).some((m) => m.role === 'user');
    if (at < 0 || used || !String(shown[at].id).startsWith('summary-')) throw new Error(inUse);
    const seed = budgetLib.seedText(text);
    entry.session.compactTo(seed);
    entry.state.display = shown.map((m, i) => (i === at ? { ...m, text } : m));
    this.saveApi(chat, entry);
    this.chats.update(chat.id, { contextTokens: estimateTokens(seed) });
    return { summary: text };
  }

  // ---------- export ----------
  // The chat as Markdown; the page asks for where to save it.
  async exportMarkdown({ chatId }) {
    const opened = await this.open(chatId);
    const c = opened.chat;
    const model = c.model || this.lastModel(opened.messages);
    return { title: c.title || tr('Chat'), markdown: chatToMarkdown({ title: c.title, folder: c.folder, model, engine: c.engine }, opened.messages) };
  }

  // ---------- pictures ----------
  image(id) { return this.images.url(String(id)); }

  // A picture or video Claude wrote a path to: { url, path, name, kind } or null when there is
  // none. A video is played from its file, through an address that only works for it.
  async fileImage({ chatId, file }) {
    const chat = this.chats.get(chatId);
    const folder = chat ? chat.folder : (await this.findSession(String(chatId).slice(3)) || {}).folder;
    const f = folder && resolveMedia(folder, file);
    if (!f) return null;
    if (f.kind === 'video') {
      const token = crypto.createHash('sha256').update(this.mediaKey + f.path).digest('hex').slice(0, 32);
      this.media.set(token, f);
      return { url: `tally-media://file/${token}`, kind: 'video', path: f.path, name: path.basename(f.path) };
    }
    const data = await fs.promises.readFile(f.path);
    return { url: `data:${f.mime};base64,${data.toString('base64')}`, kind: 'image', path: f.path, name: path.basename(f.path) };
  }

  async rename({ chatId, title }) {
    const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t) throw new Error(tr('Empty title'));
    const chat = await this.own(chatId, { move: false });
    return this.chats.update(chat.id, { title: t });
  }

  remove(chatId) {
    this.flushDelta(chatId);
    this.wake(chatId);
    if (this.compacting.has(chatId)) this.compacting.get(chatId).stop.abort();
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
    return m ? { model: m.id, key: m.key, label: m.label, reason: s.reason, effort: m.efforts.includes(s.effort) ? s.effort : null } : null;
  }

  closeAll() {
    this.quit = true;
    for (const id of [...this.resting.keys()]) this.wake(id);
    for (const run of this.compacting.values()) run.stop.abort();
    for (const id of [...this.deltas.keys()]) this.flushDelta(id);
    for (const id of [...this.live.keys()]) this.closeLive(id);
    this.chats.flush();
  }
}

module.exports = { ChatManager };
