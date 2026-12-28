'use strict';
// Windows notifications about chats nobody is looking at: Claude finished, stopped with an
// error, or waits for a permission. This decides what to say and when; main.js shows it.

const path = require('path');
const { tr } = require('../i18n');

const END_WAIT_MS = 1500; // a queued message goes out right after an answer: that is not the end
const TEXT_CHARS = 180; // what a notification has room for
// "Allow" is only offered when everything Claude asks for can be read in the notification.
const ASK_CHARS = 100;
const ASK_LINES = 3;
const NAME_CHARS = 38; // the chat it is about, on a line of its own

// The part of a request that says it all, and what else may come with it without hiding anything.
const ALL_SAID = { Bash: 'command', PowerShell: 'command', Read: 'file_path', WebFetch: 'url', WebSearch: 'query' };
const HARMLESS = new Set(['description', 'timeout', 'run_in_background', 'prompt', 'offset', 'limit', 'allowed_domains', 'blocked_domains']);

function cut(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).replace(/\s+\S*$/, '').trimEnd() + '…';
}

// Markdown as one short line of plain text.
function plain(markdown, max = TEXT_CHARS) {
  return cut(String(markdown || '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/gm, '')
    .replace(/^[\s|:-]+$/gm, ' ') // rulers of tables
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim(), max);
}

const title = (tool) => {
  if (/^(bash|powershell)$/i.test(tool)) return tr('Claude wants to run a command');
  if (/^(edit|multiedit|write|notebookedit)$/i.test(tool)) return tr('Claude wants to change a file');
  if (/^read$/i.test(tool)) return tr('Claude wants to read a file');
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return tr('Claude wants to use {tool}', { tool: mcp ? `${mcp[1]} · ${mcp[2]}` : tool });
};

// A permission request as { title, text, whole }. whole: nothing is left out of the text.
function describe({ tool, input }, folder) {
  const name = String(tool || '');
  const i = input && typeof input === 'object' ? input : {};
  if (name === 'ExitPlanMode') return { title: tr('Claude has a plan for you'), text: plain(i.plan), whole: false };
  const key = ALL_SAID[name];
  const file = i.file_path || i.notebook_path || i.path;
  let text;
  let whole;
  if (key && i[key]) {
    text = String(i[key]).trim();
    whole = Object.keys(i).every((k) => k === key || HARMLESS.has(k));
  } else if (file) {
    // What would be written does not fit here, so a change is always reviewed in Tally.
    const rel = folder ? path.relative(folder, String(file)) : '';
    text = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : String(file);
    whole = false;
  } else {
    text = Object.keys(i).length ? JSON.stringify(i) : '';
    whole = true;
  }
  const lines = text.split('\n');
  if (text.length <= ASK_CHARS && lines.length <= ASK_LINES) return { title: title(name), text, whole };
  return { title: title(name), text: cut(lines.slice(0, ASK_LINES).join('\n') + (lines.length > ASK_LINES ? ' …' : ''), ASK_CHARS), whole: false };
}

class ChatNotices {
  // deps: { wanted() -> the user wants them, sees(chatId) -> that chat is on screen,
  //         chat(chatId) -> { title, folder }, open(chatId), answer({ chatId, requestId, allow }),
  //         show({ title, body, buttons, stay, onClick, onButton }) -> { close() } | null }
  constructor(deps, { wait = END_WAIT_MS } = {}) {
    this.deps = deps;
    this.wait = wait;
    this.shown = new Map(); // key -> { chatId, toast, agent }
    this.said = new Map(); // chatId -> the last answer
    this.ending = new Map(); // chatId -> timer of a notice about to be shown
  }

  onEvent(ev) {
    const id = ev.chatId;
    if (ev.type === 'message') {
      const m = ev.message || {};
      if (m.role === 'user') { this.forget(id); return; } // the chat goes on
      if (m.role === 'assistant' && m.text) this.said.set(id, m.text);
    } else if (ev.type === 'permission') this.ask(ev);
    else if (ev.type === 'permission-cancel' || ev.type === 'permission-answered') this.close(`${id} ${ev.requestId}`);
    else if (ev.type === 'done' || ev.type === 'error') {
      this.closeAll(id, true);
      if (ev.stopped) { this.said.delete(id); return; }
      clearTimeout(this.ending.get(id));
      const t = setTimeout(() => { this.ending.delete(id); this.end(ev); }, this.wait);
      if (t.unref) t.unref();
      this.ending.set(id, t);
    }
  }

  ask(ev) {
    if (!this.deps.wanted() || this.deps.sees(ev.chatId)) return;
    const { chatId, requestId } = ev;
    const chat = this.deps.chat(chatId) || {};
    const r = describe(ev, chat.folder);
    const open = () => this.deps.open(chatId);
    const answer = (allow) => () => this.deps.answer({ chatId, requestId, allow });
    // A plan is read before it is approved, and saying no to it means more planning.
    const buttons = ev.tool === 'ExitPlanMode' ? [[tr('Read the plan'), open]]
      : [r.whole ? [tr('Allow'), answer(true)] : [tr('Review'), open], [tr('Deny'), answer(false)]];
    this.put(`${chatId} ${requestId}`, chatId, { title: r.title, body: [plain(chat.title, NAME_CHARS), r.text].filter(Boolean).join('\n'), buttons, stay: true, agent: ev.agent });
  }

  end(ev) {
    const id = ev.chatId;
    const text = this.said.get(id);
    this.said.delete(id);
    if (!this.deps.wanted() || this.deps.sees(id)) return;
    const failed = ev.type === 'error';
    const name = plain((this.deps.chat(id) || {}).title, NAME_CHARS);
    this.put(`${id} end`, id, { title: failed ? tr('Claude stopped with an error') : tr('Claude has finished'), body: [name, plain(failed ? ev.message : text)].filter(Boolean).join('\n'), buttons: [], stay: false });
  }

  // stay: on screen until it is answered.
  put(key, chatId, { title: head, body, buttons, stay, agent }) {
    this.close(key);
    const toast = this.deps.show({
      title: head,
      body,
      stay,
      buttons: buttons.map(([label]) => label),
      onClick: () => { this.shown.delete(key); this.deps.open(chatId); },
      onButton: (i) => { this.shown.delete(key); if (buttons[i]) buttons[i][1](); },
    });
    if (toast) this.shown.set(key, { chatId, toast, agent });
  }

  close(key) {
    const n = this.shown.get(key);
    if (!n) return;
    this.shown.delete(key);
    n.toast.close();
  }

  // ended: the answer is over, but its subagents may work on and still wait for a permission.
  closeAll(chatId, ended) {
    for (const [key, n] of [...this.shown]) if (n.chatId === chatId && !(ended && n.agent)) this.close(key);
  }

  // The user is looking at this chat now, or it goes on: what was said about it is old.
  seen(chatId) {
    clearTimeout(this.ending.get(chatId));
    this.ending.delete(chatId);
    this.closeAll(chatId);
  }

  forget(chatId) {
    this.seen(chatId);
    this.said.delete(chatId);
  }

  stop() {
    for (const id of [...this.ending.keys()]) this.seen(id);
    for (const key of [...this.shown.keys()]) this.close(key);
  }
}

module.exports = { ChatNotices, describe, plain };
