'use strict';
/* global Attach, Complete, Fmt, Pixel, state, $, E, main, ANIM, setHTML, toast, ICONS, TallyExt, fillTimes, tally, tipHtml, tipAttr, avatar, colorFor, askUser, go */
// Chat page: pick an account and a model, browse chats in project folders, and talk to the
// model with a live re-read meter. Talks only to `window.tally.chat` (the chat engine);
// every call is guarded so the page still explains itself when the engine is missing.
// Shared helpers from app.js (state, $, E, setHTML, toast, ICONS, askUser, TallyExt, ANIM) are
// globals of the page.

// ---------- pure helpers (unit-tested) ----------
const ChatUI = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const tokens = (n) => I18N.compact(Number(n) || 0);

  // Inline formatting on text that is ALREADY escaped: code, bold, italics. No links, no HTML.
  function inline(s) {
    return s
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')
      .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>');
  }

  // Safe markdown: everything is escaped first, then only a few block and inline forms are
  // recognised. Raw HTML in the text always shows as text.
  function md(text) {
    const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    const out = [];
    const parts = src.split(/^```/m);
    parts.forEach((part, i) => {
      if (i % 2 === 1) {
        const nl = part.indexOf('\n');
        const lang = nl >= 0 ? part.slice(0, nl).trim() : '';
        const code = nl >= 0 ? part.slice(nl + 1) : part;
        out.push(`<pre class="cm-code"${lang ? ` data-lang="${esc(lang.slice(0, 20))}"` : ''}><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
        return;
      }
      let list = null;
      const flush = () => { if (list) { out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = null; } };
      let para = [];
      const flushPara = () => { if (para.length) { out.push(`<p>${para.join('<br/>')}</p>`); para = []; } };
      for (const raw of part.split('\n')) {
        const line = esc(raw);
        let m;
        if (!raw.trim()) { flushPara(); flush(); continue; }
        if ((m = raw.match(/^(#{1,3})\s+(.*)$/))) { flushPara(); flush(); out.push(`<h${m[1].length + 2} class="cm-h">${inline(esc(m[2]))}</h${m[1].length + 2}>`); continue; }
        if ((m = raw.match(/^\s*[-*]\s+(.*)$/))) { flushPara(); if (!list || list.tag !== 'ul') { flush(); list = { tag: 'ul', items: [] }; } list.items.push(`<li>${inline(esc(m[1]))}</li>`); continue; }
        if ((m = raw.match(/^\s*\d+[.)]\s+(.*)$/))) { flushPara(); if (!list || list.tag !== 'ol') { flush(); list = { tag: 'ol', items: [] }; } list.items.push(`<li>${inline(esc(m[1]))}</li>`); continue; }
        flush();
        para.push(inline(line));
      }
      flushPara();
      flush();
    });
    return out.join('');
  }

  // Re-read meter: what the last message cost and how full the context is.
  function meter(usage, budget) {
    const u = usage || {};
    const input = Number(u.input) || 0;
    const cacheRead = Number(u.cacheRead) || 0;
    const cacheWrite = Number(u.cacheWrite) || 0;
    const output = Number(u.output) || 0;
    const context = Number(u.contextTokens) || input + cacheRead + cacheWrite;
    const b = Number(u.budget || budget) || 0;
    const sum = input + cacheRead + cacheWrite + output;
    const part = (v) => (sum ? (v / sum) * 100 : 0);
    const pct = b ? Math.min(100, (context / b) * 100) : 0;
    return {
      context,
      budget: b,
      pct,
      warn: !!b && pct >= 80,
      full: !!b && pct >= 100,
      rereadShare: input + cacheRead + cacheWrite ? cacheRead / (input + cacheRead + cacheWrite) : 0,
      segments: [
        { key: 'new', label: tr('New##tokens'), value: input, pct: part(input) },
        { key: 'reread', label: tr('Re-read'), value: cacheRead, pct: part(cacheRead) },
        { key: 'write', label: tr('Cache write'), value: cacheWrite, pct: part(cacheWrite) },
        { key: 'output', label: tr('Output'), value: output, pct: part(output) },
      ],
    };
  }


  // Folders with their chats, newest first, filtered by a search on titles and folder names.
  function groupProjects(projects, query) {
    const q = String(query || '').trim().toLowerCase();
    return (projects || [])
      .map((p) => {
        const name = p.name || String(p.folder || '').split(/[\\/]/).filter(Boolean).pop() || p.folder || tr('Folder');
        const folderHit = !q || name.toLowerCase().includes(q) || String(p.folder || '').toLowerCase().includes(q);
        const chats = [...(p.chats || [])]
          .filter((c) => folderHit || String(c.title || '').toLowerCase().includes(q))
          .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        return { folder: p.folder, name, chats, last: chats.length ? Number(chats[0].updatedAt) || 0 : 0, match: folderHit || chats.length > 0 };
      })
      .filter((p) => p.match)
      .sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
  }

  // Puts a message in the list, or replaces the one with the same id: the engine sends a
  // message again as it grows. Tool rows shown on their own move into it; `gone` lists where
  // they were, last one first.
  function upsertMessage(messages, msg) {
    const ids = new Set((msg.tools || []).map((t) => t.id).filter(Boolean));
    const gone = [];
    for (let i = messages.length - 1; i >= 0 && ids.size; i--) {
      const m = messages[i];
      if (m.role === 'tool' && m.tools && m.tools[0] && ids.has(m.tools[0].id)) { messages.splice(i, 1); gone.push(i); }
    }
    const at = msg.id ? messages.findIndex((m) => m.id === msg.id) : -1;
    if (at >= 0) { messages[at] = msg; return { index: at, added: false, gone }; }
    messages.push(msg);
    return { index: messages.length - 1, added: true, gone };
  }

  // The row drawn when the user pressed Send, once the engine confirms that message with its
  // real id. Null when the message is already in the list, or was sent from somewhere else.
  function localRow(messages, msg) {
    if (messages.some((m) => msg.id && m.id === msg.id)) return null;
    return messages.findLast((m) => m.role === 'user' && String(m.id).startsWith('local-')) || null;
  }

  const EFFORT_LABEL = { get low() { return tr('Low'); }, get medium() { return tr('Medium'); }, get high() { return tr('High'); }, get xhigh() { return tr('Extra high'); }, get max() { return tr('Max'); } };

  // "claude-sonnet-5-5" -> "Sonnet 5.5", for models that are not in the account's list.
  function prettyModel(id) {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(String(id || ''));
    return m ? m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2] + (m[3] ? '.' + m[3] : '') : String(id || '');
  }

  // What Claude Code says about a model: in English, and in pieces such as "Opus 5.6 · For complex
  // work and everyday tasks". A piece that is not here is shown as it comes. The id at the end is
  // there when an organization chooses the versions.
  const MODEL_SAYS = [
    mark('For complex work and everyday tasks'),
    mark('For your toughest challenges'),
    mark('Most efficient for simpler tasks'),
    mark('Fastest for quick answers'),
    mark('Newer version available'),
    mark('select {name} for {model}'),
    mark('{model} with 1M context'),
    mark('Draws from usage credits'),
    mark('{input}/{output} per Mtok'),
    mark('Use the default model (currently {model})'),
  ].map((text) => [text, new RegExp(`^${text.replace(/[()]/g, '\\$&').replace(/\{(\w+)\}/g, '(?<$1>.+)')}(?<id> \\(claude-[^()]+\\))?$`)]);

  function modelAbout(text) {
    return String(text || '').split(' · ').map((piece) => {
      const known = MODEL_SAYS.find(([, is]) => is.test(piece));
      const values = known ? known[1].exec(piece).groups : {};
      return tr(known ? known[0] : piece, values) + (values.id || '');
    }).join(' · ').replace(/\$(\d+(?:\.(\d+))?)/g, (all, n, cents = '') => I18N.money(Number(n), cents.length));
  }

  // One line about what Claude is doing, from a status event. nameOf: how a file is called here.
  function statusText(ev, nameOf = String) {
    switch (ev && ev.state) {
      case 'requesting': return tr('Waiting for Claude…');
      case 'thinking': return tr('Thinking…');
      case 'writing': return tr('Writing…');
      case 'tool':
        if (ev.file) return ev.lines ? trn(ev.lines, 'Writing {file} · {n} line…', 'Writing {file} · {n} lines…', { file: nameOf(ev.file) }) : tr('Editing {file}…', { file: nameOf(ev.file) });
        return ev.tool ? tr('Using {tool}…', { tool: ev.tool }) : tr('Using a tool…');
      case 'compacting': return tr('Claude Code is compacting its context…');
      case 'retrying': return !ev.attempt ? tr('Claude is busy, retrying…')
        : ev.max ? tr('Claude is busy, retrying ({n} of {max})…', { n: ev.attempt, max: ev.max }) : tr('Claude is busy, retrying ({n})…', { n: ev.attempt });
      default: return tr('Starting Claude Code…');
    }
  }

  // What Claude does between two texts is one block on the page: the calls of several messages,
  // drawn in the row of the first one. A permission that was given leaves nothing to show.
  const fromClaude = (m) => m.role === 'assistant' || m.role === 'tool';
  const isStep = (m) => fromClaude(m) && !!(m.tools || []).length && !String(m.text || '').trim();
  const isGiven = (m) => m.role === 'permission' && m.decision === 'allow' && m.tool !== 'ExitPlanMode';

  // The message whose row shows message i, or -1 when nothing shows it.
  function hostOf(messages, i) {
    if (isGiven(messages[i])) return -1;
    let at = i;
    for (let k = i - 1; k >= 0 && isStep(messages[at]); k--) {
      if (isGiven(messages[k])) continue;
      if (!fromClaude(messages[k])) break;
      at = k;
    }
    return at;
  }

  // The calls in the row of a message of Claude: its own and the ones of the steps after it.
  // last: the message they end with.
  function blockOf(messages, at) {
    const tools = [...(messages[at].tools || [])];
    let last = at;
    for (let k = at + 1; k < messages.length && (isGiven(messages[k]) || isStep(messages[k])); k++) {
      if (isStep(messages[k])) { tools.push(...messages[k].tools); last = k; }
    }
    return { tools, last };
  }

  // The messages with a row of their own. from: the start of one of those rows.
  function hosts(messages, from, to) {
    const list = [];
    for (let i = from; i < to; i++) {
      if (isGiven(messages[i])) continue;
      list.push(i);
      if (fromClaude(messages[i])) i = blockOf(messages, i).last;
    }
    return list;
  }

  // Where to start to draw this many rows before a message.
  function pageStart(messages, end, rows) {
    let from = end;
    for (let n = 0; from > 0 && n < rows;) {
      const host = hostOf(messages, from - 1);
      if (host >= 0) n++;
      from = host >= 0 ? host : from - 1;
    }
    return from;
  }

  // The rows to look at again when a message arrives or changes: its own, and the ones it leaves,
  // joins or parts. shown: whether it has a row now.
  function rowsAround(messages, i) {
    const near = messages[i] ? [i] : [];
    for (const step of [-1, 1]) {
      let k = i + step;
      while (messages[k] && isGiven(messages[k])) k += step;
      if (messages[k]) near.push(k);
    }
    const all = new Set(near.flatMap((k) => [hostOf(messages, k), k]));
    return [...all].filter((k) => k >= 0).sort((a, b) => a - b).map((k) => ({ i: k, shown: hostOf(messages, k) === k }));
  }

  // Applies a tool event to the message list: completes a pending call or adds a new one.
  function applyTool(messages, ev) {
    const list = messages;
    if (ev.id) {
      for (let i = list.length - 1; i >= 0; i--) {
        const t = (list[i].tools || []).find((x) => x.id === ev.id);
        if (!t) continue;
        if (ev.output != null) Object.assign(t, { output: ev.output, truncated: !!ev.truncated, error: !!ev.error }, ev.images ? { images: ev.images } : null);
        if (ev.changes) t.changes = ev.changes; // the files it changed; a command says it a moment later
        if (ev.status !== undefined) t.status = ev.status; // of an agent that works in the background
        return { index: i, added: false };
      }
    }
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m.role !== 'tool') break;
      const t = m.tools && m.tools[0];
      if (t && !ev.id && t.name === ev.name && t.output == null && ev.output != null) {
        t.output = ev.output;
        t.truncated = !!ev.truncated;
        return { index: i, added: false };
      }
    }
    list.push({ id: 'tool-' + list.length + '-' + Date.now(), role: 'tool', text: '', tools: [{ id: ev.id, name: ev.name, input: ev.input, output: ev.output == null ? null : ev.output, truncated: !!ev.truncated, error: !!ev.error, ...(ev.images ? { images: ev.images } : {}), ...(ev.changes ? { changes: ev.changes } : {}) }] });
    return { index: list.length - 1, added: true };
  }

  const chatIdOf = (r) => (r && (r.id || r.chatId || (r.chat && r.chat.id))) || null;

  // What the header meter shows. Copes with no usage yet, a missing budget and a context
  // that is over budget (the bar stops at 100%, the numbers stay true).
  function meterView(usage, context) {
    const ctxInfo = context || {};
    const mt = meter(usage, ctxInfo.budget);
    const ctx = usage ? mt.context : Number(ctxInfo.tokens) || 0;
    const budget = mt.budget || Number(ctxInfo.budget) || 0;
    const raw = budget ? (ctx / budget) * 100 : 0;
    return {
      ctx,
      budget,
      raw,
      pct: Math.max(0, Math.min(100, raw)),
      over: budget > 0 && raw > 100,
      warn: budget > 0 && raw >= 80,
      hasUsage: !!usage,
      segments: usage ? mt.segments : [],
      rereadShare: mt.rereadShare,
      label: budget ? tokens(ctx) + ' / ' + tokens(budget) : tokens(ctx),
    };
  }

  // Rough token count of a draft (about 4 characters per token).
  const estimateTokens = (text) => Math.ceil(String(text || '').trim().length / 4);

  // A title the user typed: trimmed, single line, at most 120 characters; null when empty.
  function cleanTitle(text) {
    const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 120);
    return t || null;
  }

  // Claude keeps what a chat sent in a cache for a while after each request: an hour on a
  // subscription, five minutes on the API. The answers say which (usage.cacheMinutes). Until
  // then the next message reads the chat from there; later it writes all of it again, which
  // costs much more. A small chat is not worth a warning.
  const CACHE_MINUTES = 5; // when no answer said it
  const COLD_MIN_TOKENS = 20000;
  // { tokens, minutes it lasts, left (ms), idle (ms), soon, cold }, or null for a small chat.
  function cacheState(messages, contextTokens, now = Date.now()) {
    const tokens = Number(contextTokens) || 0;
    if (tokens < COLD_MIN_TOKENS) return null;
    let sentAt = 0;
    let minutes = 0;
    for (let i = (messages || []).length - 1; i >= 0 && !(sentAt && minutes); i--) {
      const m = messages[i];
      if (m.role === 'summary') break; // the session before it is not used any more
      if (!m.usage) continue;
      sentAt = sentAt || m.usage.sentAt || new Date(m.at || 0).getTime() || 0;
      minutes = minutes || m.usage.cacheMinutes || 0;
    }
    if (!sentAt) return null;
    minutes = minutes || CACHE_MINUTES;
    const left = Math.max(0, sentAt + minutes * 60000 - now);
    return { tokens, minutes, left, idle: now - sentAt, soon: left > 0 && left <= Math.max(2, minutes / 6) * 60000, cold: !left };
  }

  // "48m", and by the second near the end: "1:07".
  function leftText(ms) {
    const s = Math.ceil(ms / 1000);
    return s >= 120 ? tr('{n}m', { n: Math.floor(s / 60) }) : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  // "25 minutes", "3 hours", "2 days"
  function idleText(ms) {
    const min = Math.floor(ms / 60000);
    if (min < 120) return trn(min, '{n} minute', '{n} minutes');
    return min < 48 * 60 ? tr('{n} hours', { n: Math.floor(min / 60) }) : tr('{n} days', { n: Math.floor(min / 1440) });
  }

  // What the mascot does above the text box: a state of mascot.js. The first that applies wins.
  const TOOL_POSE = { read: 'look', search: 'look', web: 'look', edit: 'write' };
  function petState({ compacting, streaming, waiting, status, kind, failed, tight, cold }) {
    if (compacting) return 'pack';
    if (waiting) return 'wait';
    if (streaming) {
      const now = (status && status.state) || '';
      if (now === 'tool') return TOOL_POSE[kind] || 'tool';
      return { thinking: 'think', writing: 'write', compacting: 'pack', retrying: 'retry' }[now] || 'idle';
    }
    if (failed) return 'error';
    if (tight) return 'worry';
    return cold ? 'sleep' : 'idle';
  }

  // Indexes of the messages whose text, summary or changed files contain the query, ignoring case.
  function findHits(messages, query) {
    const q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return [];
    const hits = [];
    (messages || []).forEach((m, i) => {
      const files = ((m && m.tools) || []).flatMap((t) => t.changes || []).map((c) => String(c.path || '').replace(/\\/g, '/'));
      const text = [(m && m.text) || '', (m && m.summary) || '', ...files].join('\n').toLowerCase();
      if (text.includes(q)) hits.push(i);
    });
    return hits;
  }

  // The label of the answers chip: the style, and "+ rule" when the user wrote one.
  function answersLabel(answers, rule) {
    const style = { brief: tr('Brief'), thorough: tr('Thorough') }[answers] || tr('Normal##answers');
    return String(rule || '').trim() ? tr('{style} + rule', { style }) : style;
  }

  // What the subagents chip and its panel add up to. Share of the tokens that were re-read.
  function subagentsSummary(list) {
    const subs = list || [];
    const sum = (f) => subs.reduce((s, x) => s + (Number(f(x)) || 0), 0);
    const tokens = sum((x) => x.tokens && x.tokens.total);
    const reread = sum((x) => x.tokens && x.tokens.cacheRead);
    return {
      count: subs.length,
      running: subs.filter((x) => x.status === 'running').length,
      tokens,
      rereadShare: tokens ? reread / tokens : 0,
      toolCount: sum((x) => x.toolCount),
      cost: sum((x) => x.cost),
    };
  }

  // "42s", "1m 05s"; empty when unknown.
  function durationText(ms) {
    const s = Math.round((Number(ms) || 0) / 1000);
    if (s <= 0) return '';
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  }

  // What the tokens would cost at the API list prices. Not billed on a subscription.
  function usdText(n) {
    const v = Number(n) || 0;
    if (v <= 0) return I18N.money(0);
    return v < 0.01 ? '< ' + I18N.money(0.01) : I18N.money(v, v < 10 ? 2 : 0);
  }

  return { esc, tokens, md, meter, groupProjects, applyTool, upsertMessage, localRow, prettyModel, modelAbout, statusText, EFFORT_LABEL, chatIdOf, meterView, estimateTokens, cleanTitle, cacheState, leftText, idleText, petState, findHits, answersLabel, subagentsSummary, durationText, usdText, hostOf, blockOf, hosts, pageStart, rowsAround };
})();


// ---------- page (browser only) ----------
// One section with two panes that never change shape: history on the left, the
// conversation on the right. Picking an account, a model or a folder happens in place
// (menus and a welcome card inside the right pane), never on a separate screen.
if (typeof document !== 'undefined' && typeof TallyExt !== 'undefined') {
  (() => {
    const { md, groupProjects, applyTool, upsertMessage, localRow, prettyModel, modelAbout, statusText, EFFORT_LABEL, chatIdOf, tokens, meterView, estimateTokens, cleanTitle, cacheState, leftText, idleText, petState, findHits, answersLabel, subagentsSummary, durationText, usdText, hostOf, blockOf, hosts, pageStart, rowsAround } = ChatUI;
    // window.__chatMock only exists when a developer loads chatMock.js by hand.
    const api = () => window.__chatMock || (window.tally && window.tally.chat) || null;
    const brain = () => (window.tally && window.tally.brain) || null;
    const render = () => (window.ChatRender && typeof window.ChatRender.message === 'function' ? window.ChatRender : null);
    const LS = { account: 'tally.chat.account', model: 'tally.chat.model', collapsed: 'tally.chat.collapsed', mode: 'tally.chat.mode', folder: 'tally.chat.folder', answers: 'tally.chat.answers' };
    // How Claude answers (answers.js): the styles come from the engine, so the page lists what it knows.
    const answerStyles = () => (window.tally && window.tally.answerStyles) || {};

    const CH = {
      accounts: null,
      accountId: localStorage.getItem(LS.account) || null,
      models: null,
      modelsError: null,
      model: (() => { try { return JSON.parse(localStorage.getItem(LS.model) || 'null'); } catch { return null; } })(), // default for new chats: { id, key, label, engine, effort }
      mode: localStorage.getItem(LS.mode) || 'default', // permission mode for new chats
      projects: null,
      query: '',
      collapsed: new Set((() => { try { return JSON.parse(localStorage.getItem(LS.collapsed) || '[]'); } catch { return []; } })()),
      newFolder: localStorage.getItem(LS.folder) || null,
      suggestion: null,
      open: null, // { chat, messages, context, usage, streaming, compacting: 'auto'|'asked'|null, streamText, pendingFrame, cachedFor }
      error: null,
      bodyKey: '',
      stick: true,
      lastTop: 0,
      renaming: null, // chat id being renamed inline
      answers: localStorage.getItem(LS.answers) || 'normal', // how Claude answers, for new chats
      rule: '', // the rule typed for a chat that is not started yet
      queues: new Map(), // chat id -> { items: [{ text, files }], paused, tries }: written while Claude answers
      find: null, // { q, hits, at } while the find bar is open
      editor: null, // the code editor of this computer, to open a file at a line
    };

    const accountLive = (id) => (typeof state !== 'undefined' && state.accounts ? state.accounts.find((a) => a.id === id) : null);
    const currentAccount = () => (CH.accounts || []).find((a) => a.id === CH.accountId) || null;
    // The listed model for an id (or the short alias older chats were saved with).
    const findModel = (id, engine) => {
      const list = (CH.models || []).filter((m) => m.id && m.engine === (engine || 'cli'));
      return list.find((m) => m.id === id) || list.find((m) => m.alias && m.alias === id) || null;
    };
    const folderName = (f) => String(f || '').split(/[\\/]/).filter(Boolean).pop() || f || '';
    const fileName = (f, o) => { const R = render(); const p = R && R.shortPath(f, o.chat.folder); return p ? p.dir + p.name : f; }; // from the folder of the chat
    // The one place the model and effort shown anywhere come from: the open chat's own
    // choice, else what Claude Code reports it is using, else the default for new chats.
    function active() {
      if (!CH.open) {
        if (!CH.model) return { id: null, label: tr('Model'), efforts: [], effort: null, applied: null };
        const m = findModel(CH.model.id, CH.model.engine);
        return { id: CH.model.id, key: CH.model.key, label: (m || CH.model).label || prettyModel(CH.model.id).replace(/^[a-z]/, (x) => x.toUpperCase()), efforts: m ? m.efforts : [], effort: CH.model.effort || null, applied: null };
      }
      const c = CH.open.chat;
      const a = c.applied || {};
      const id = c.model || a.model || null;
      const m = id ? findModel(id, c.engine) : (CH.models || []).find((x) => x.isDefault);
      return { id: m ? m.id : id, key: m && m.key, label: m ? m.label : prettyModel(id) || tr('Default model'), efforts: m ? m.efforts : [], effort: c.effort || null, applied: a.effort || null };
    }
    const call = async (fn, ...args) => {
      const a = api();
      if (!a || typeof a[fn] !== 'function') throw new Error(tr('The chat engine is not available.'));
      return a[fn](...args);
    };
    const tip = (title, rows, foot) => (typeof tipHtml === 'function' && typeof tipAttr === 'function' ? tipAttr(tipHtml(title, rows, foot)) : '');
    const sessionPct = (id) => { const l = accountLive(id); return l && l.usage && l.usage.session ? Math.round(l.usage.session.percent) : null; };
    // An account as everywhere else in Tally: its tile, and its session counted in strokes.
    const tile = (a, size) => avatar({ label: a.label, color: (accountLive(a.id) || a).color || '#EEF2E6' }, size);
    function sessionStrokes(id) {
      const s = sessionPct(id);
      if (s == null) return '';
      const l = accountLive(id);
      return `<span class="cs-use" style="--c:${colorFor(l, s, l.usage.meter)}" title="${tr('Session {pct}%', { pct: s })}">${Pixel.tally(s, { groups: 1 })}</span>`;
    }

    // Which content the right pane shows; the layout around it stays the same.
    function view() {
      if (!api()) return 'noengine';
      if (!CH.accountId || !currentAccount()) return 'accounts';
      // An open chat already has its own model; the default model only matters for new chats.
      if (CH.open) return 'chat';
      return CH.model && !CH.modelsError ? 'new' : 'models';
    }

    // ---------- loading ----------
    async function loadAccounts() {
      try { CH.accounts = await call('accounts'); CH.error = null; } catch (e) { CH.accounts = []; CH.error = e.message; }
      if (CH.accountId && !currentAccount()) CH.accountId = null;
      if (CH.accountId) await chooseAccount(CH.accountId, true);
      else drawAll();
    }

    async function chooseAccount(id, quiet) {
      const a = (CH.accounts || []).find((x) => x.id === id);
      if (!a || a.status === 'signed_out') { if (!quiet) toast(tr('That account needs a sign-in first.')); drawAll(); return; }
      const o = CH.open;
      const changed = CH.accountId !== id;
      try { await call('useAccount', { accountId: id }); } catch (er) { toast(errText(er), 5000); return; }
      CH.accountId = id;
      localStorage.setItem(LS.account, id);
      CH.models = null;
      CH.projects = null;
      drawAll();
      await Promise.all([loadModels(), loadProjects()]);
      if (CH.accountId !== id) return; // switched again meanwhile
      // The open chat stays: every account that shares the history continues it.
      if (o && changed && CH.open === o) {
        if (!(CH.projects || []).some((p) => (p.chats || []).some((c) => c.id === o.chat.id))) {
          CH.open = null;
          toast(tr('{account} does not share the history of that chat. Turn on Settings → Chat history to use it from any account.', { account: a.label }), 6000);
        } else {
          o.chat.applied = null;
          toast(o.streaming ? tr('This answer finishes with the other account; the next message uses {account}.', { account: a.label }) : tr('This chat continues with {account}.', { account: a.label }), 4000);
        }
      }
      suggest('');
      drawAll();
    }

    // The real list for this account. The saved default stays if the account still has it,
    // else Claude Code's own default takes its place.
    async function loadModels() {
      const id = CH.accountId;
      CH.models = null;
      CH.modelsError = null;
      try {
        const list = await call('models', id);
        if (CH.accountId !== id) return;
        CH.models = list || [];
      } catch (e) {
        if (CH.accountId !== id) return;
        CH.models = [];
        CH.modelsError = e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      }
      if (CH.modelsError) return;
      const usable = CH.models.filter((m) => m.id && !m.disabled);
      const keep = CH.model && findModel(CH.model.id, CH.model.engine);
      const pick = keep || usable.find((m) => m.isDefault) || usable[0];
      if (pick) saveDefault(pick, CH.model && CH.model.effort); else CH.model = null;
    }

    async function loadProjects() {
      if (!CH.accountId) return;
      try { CH.projects = await call('projects', CH.accountId); } catch { CH.projects = []; }
      const mine = CH.open && CH.projects.flatMap((p) => p.chats || []).find((c) => c.id === CH.open.chat.id);
      if (mine && mine.title && mine.title !== CH.open.chat.title) { CH.open.chat.title = mine.title; refreshHead(); }
      if (!CH.newFolder && CH.projects.length) CH.newFolder = CH.projects[0].folder;
      drawSide();
      if (view() === 'new') { CH.bodyKey = ''; drawBody(); refreshHead(); }
    }

    let suggestTimer = null;
    function suggest(text) {
      clearTimeout(suggestTimer);
      if (!text.trim()) { CH.suggestion = null; drawSuggestion(); return; }
      suggestTimer = setTimeout(async () => {
        try {
          CH.suggestion = await call('routeSuggest', { text, folder: (CH.open && CH.open.chat.folder) || CH.newFolder || null, accountId: CH.accountId });
        } catch { CH.suggestion = null; }
        drawSuggestion();
      }, 400);
    }

    function saveDefault(m, effort) {
      CH.model = { id: m.id, key: m.key, label: m.label, engine: m.engine, effort: m.efforts.includes(effort) ? effort : null };
      localStorage.setItem(LS.model, JSON.stringify(CH.model));
    }

    // Changes the open chat, or the default for new ones. What shows afterwards is what the
    // engine answered, never what was asked for.
    async function chooseModel(key) {
      const m = (CH.models || []).find((x) => x.key === key);
      if (!m || !m.id) return;
      const o = CH.open;
      if (o) {
        try { takeChat(o, await call('setModel', { chatId: o.chat.id, model: m.id })); } catch (er) { toast(errText(er), 5000); return; }
      } else saveDefault(m, CH.model && CH.model.effort);
      toast(tr('Model: {name}', { name: m.label }));
      drawAll();
    }

    async function chooseEffort(effort) {
      const o = CH.open;
      if (o) {
        try { takeChat(o, await call('setEffort', { chatId: o.chat.id, effort })); } catch (er) { toast(errText(er), 5000); return; }
      } else {
        const m = findModel(CH.model.id, CH.model.engine);
        if (m) saveDefault(m, effort);
      }
      toast(tr('Effort: {level}', { level: effort ? EFFORT_LABEL[effort] : tr('default##effort') }));
      drawAll();
    }

    function takeChat(o, chat) {
      if (!chat) return;
      Object.assign(o.chat, { id: chat.id, model: chat.model, effort: chat.effort || null, mode: chat.mode, source: 'tally' });
    }

    const errText = (e) => String((e && e.message) || e || tr('Something went wrong.')).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

    // ---------- skeleton ----------
    function draw(full) {
      if (full || !$('#chatRoot')) {
        main._html = null;
        main.dataset.ids = '';
        CH.bodyKey = '';
        CH.composer = null;
        main.innerHTML = `<div class="chat-root ${ANIM}" id="chatRoot">
          <aside class="chat-side px-panel" id="chatSide">
            <div class="cs-acct" id="chatAcct"></div>
            <div class="cs-actions">
              <button class="px-btn px-btn--primary cs-new" data-chat="new" title="${tr('New chat in the selected folder')}">${ICONS.plus}<span>${tr('New chat')}</span></button>
              <button class="px-btn px-btn--ghost cs-other" data-chat="newother" title="${tr('New chat in another folder')}">${ICONS.folder}</button>
            </div>
            <label class="cs-search px-input">${ICONS.search}<input id="chatSearch" placeholder="${tr('Search chats and folders')}" spellcheck="false"/></label>
            <div class="cs-list px-scroll" id="chatSideList"></div>
          </aside>
          <section class="chat-pane" id="chatPane">
            <header class="cp-head" id="chatHead"></header>
            <div class="cp-body">
              <div class="cp-find" id="chatFind" hidden></div>
              <div class="cp-msgs px-scroll" id="chatMsgs"></div>
              <button class="cp-jump px-chip" id="chatJump" data-chat="jump">${ICONS.down}${tr('Jump to latest')}</button>
            </div>
            <div class="cp-status" id="chatStatus" hidden>
              <button class="pet-btn" data-chat="pet" aria-label="${tr('Tally, the mascot. Press to hear what the next message costs')}"><tally-pet pose="peek"></tally-pet></button>
              <div class="bubble left" id="chatSay" role="status" hidden></div>
            </div>
            <footer class="cp-foot" id="chatComposer"></footer>
          </section>
        </div>`;
        $('#chatSearch').value = CH.query;
        $('#chatMsgs').addEventListener('scroll', onScroll, { passive: true });
        new MutationObserver(linkRows).observe($('#chatMsgs'), { childList: true });
        // The status line, a long draft or a smaller window take room from the conversation.
        new ResizeObserver(() => { if (view() === 'chat') scrollDown(); }).observe($('#chatMsgs'));
        new ResizeObserver(fitBar).observe($('#chatComposer'));
      }
      drawAll();
    }

    // The chat on screen: Tally only notifies about the others.
    function tellOnScreen() {
      const a = api();
      if (a && a.onScreen) a.onScreen(state.view === 'chat' && CH.open ? CH.open.chat.id : null);
    }
    window.addEventListener('tally-view', tellOnScreen);

    function drawAll() {
      tellOnScreen();
      if (!$('#chatRoot')) return;
      drawSide();
      refreshHead();
      drawBody();
      drawComposer();
    }

    // ---------- left pane: account switcher + history in folders ----------
    function acctChip() {
      const a = currentAccount();
      if (!api()) return `<div class="cs-chip px-card is-disabled">${ICONS.prompt}<span class="cs-chip-l"><b>Claude Code</b><span>${tr('Engine not available')}</span></span></div>`;
      const s = a ? sessionPct(a.id) : null;
      const sub = a ? [a.plan, s == null ? '' : s + '%'].filter(Boolean).join(' · ') : (CH.accounts == null ? tr('Loading accounts…') : tr('Choose an account'));
      return `<button class="cs-chip px-card" data-chat="acctmenu" title="${tr('Switch account')}">${a ? tile(a, 32) : ICONS.prompt}
        <span class="cs-chip-l"><b>${E(a ? a.label : 'Claude Code')}</b><span>${E(sub)}</span></span>${a ? sessionStrokes(a.id) : ''}${ICONS.down}</button>`;
    }

    function drawSide() {
      const acct = $('#chatAcct');
      const el = $('#chatSideList');
      if (!acct || !el) return;
      setHTML(acct, acctChip());
      const v = view();
      if (v === 'noengine' || v === 'accounts') {
        setHTML(el, `<div class="cs-empty">${v === 'accounts' ? tr('Pick an account to see its chats.') : tr('Chats appear here.')}</div>`);
        return;
      }
      if (CH.renaming && el.querySelector('.cr-rename')) return; // don't wipe a rename in progress
      const groups = CH.projects ? groupProjects(CH.projects, CH.query) : null;
      const openId = CH.open && CH.open.chat.id;
      const html = groups == null ? `<div class="cs-empty">${tr('Loading chats…')}</div>`
        : groups.length ? groups.map((g) => {
          const shut = CH.collapsed.has(g.folder) && !CH.query;
          const sel = !CH.open && CH.newFolder === g.folder;
          return `<div class="cf ${shut ? 'shut' : ''}">
            <div class="cf-head ${sel ? 'is-active' : ''}"><button class="cf-toggle" data-chat="fold" data-folder="${E(g.folder)}" title="${E(g.folder)}">${ICONS.next}<span class="cf-ic">${ICONS.folder}</span><span class="cf-n">${E(g.name)}</span></button>
              <em class="cf-count">${g.chats.length}</em>
              <button class="cf-new" data-chat="newin" data-folder="${E(g.folder)}" title="${tr('New chat in {folder}', { folder: E(g.name) })}">${ICONS.plus}</button></div>
            <div class="cf-list">${g.chats.map((c) => rowHtml(c, openId)).join('') || `<div class="cs-empty small">${tr('No chats yet')}</div>`}</div></div>`;
        }).join('') : `<div class="cs-empty">${CH.query ? tr('Nothing matches your search.') : tr('No chats yet. Start one with New chat.')}</div>`;
      if (setHTML(el, html)) fillTimes(el);
    }

    function rowHtml(c, openId) {
      const ctx = c.contextTokens ? `<span class="cr-ctx">${tokens(c.contextTokens)}</span>` : '';
      return `<div class="cr ${c.id === openId ? 'is-active' : ''}" data-row="${E(c.id)}">
        <button class="cr-open" data-chat="openchat" data-id="${E(c.id)}" title="${tr('{title} · double-click to rename', { title: E(Fmt.chatTitle(c)) })}">
          <span class="cr-t">${E(Fmt.chatTitle(c))}</span>
          <span class="cr-m">${c.source === 'claude-code' ? `<em class="cr-src" title="${tr('Started in Claude Code')}">CLI</em>` : ''}${ctx}<span data-ago="${Number(c.updatedAt) || ''}"></span></span></button>
        <span class="cr-acts"><button class="cr-act" data-chat="renamerow" data-id="${E(c.id)}" title="${tr('Rename')}">${ICONS.edit}</button>
          ${c.source === 'tally' ? `<button class="cr-act danger" data-chat="remove" data-id="${E(c.id)}" title="${tr('Delete chat')}">${ICONS.x}</button>` : ''}</span></div>`;
    }

    // ---------- header: title, folder, model, sticky context meter, actions ----------
    function meterHtml() {
      const o = CH.open;
      const mv = meterView(o && o.usage, o && o.context);
      const rows = mv.segments.filter((x) => x.value).map((x) => [`var(--mt-${x.key})`, x.label, tokens(x.value)]);
      rows.unshift(['', tr('Context now'), mv.label]);
      const foot = mv.budget
        ? tr('{pct}% of the context budget', { pct: Math.round(mv.raw) }) + (mv.hasUsage ? ` · ${tr('{pct}% of the last message was re-read', { pct: Math.round(mv.rereadShare * 100) })}` : '')
          + (mv.warn ? `. ${tr('Compact or start fresh to re-read less.')}` : '')
        : tr('No context budget set');
      const segs = mv.segments.map((x) => `<i class="mt-${x.key}" style="width:${x.pct}%"></i>`).join('');
      return `<div class="cp-meter ${mv.warn ? 'warn' : ''} ${mv.over ? 'over' : ''}" ${tip(mv.hasUsage ? tr('Last message') : tr('Context'), rows, foot)}>
        ${Pixel.tally(mv.pct, { groups: 1 })}<span class="mt-txt"><b>${E(mv.label)}</b><span class="mt-split${segs ? ' is-on' : ''}">${segs || '<i class="mt-none"></i>'}</span></span></div>`;
    }

    function modelChip(cls) {
      const a = active();
      const eff = a.effort ? EFFORT_LABEL[a.effort] : a.applied ? EFFORT_LABEL[a.applied] || a.applied : tr('Default');
      return `<button class="px-chip cp-model ${cls || ''}" data-chat="modelmenu" title="${CH.open ? tr('Model for this chat') : tr('Model for new chats')}${a.id ? ' · ' + E(a.id) : ''}">${ICONS.robot}<span>${E(a.label)}</span>${ICONS.down}</button>`
        + (cls && a.efforts.length ? `<button class="px-chip cp-model cp-effort ${cls || ''}" data-chat="effortmenu" title="${tr('Effort: how much Claude thinks before answering')}">${ICONS.gauge}<span>${E(eff)}</span>${ICONS.down}</button>` : '');
    }

    // Who approves what Claude does. Auto needs a model that supports it.
    const MODES = {
      default: { get label() { return tr('Ask##permission mode'); }, get sub() { return tr('Asks before running commands or changing files'); }, icon: 'shield' },
      acceptEdits: { get label() { return tr('Accept edits'); }, get sub() { return tr('Changes files freely, asks before commands'); }, icon: 'edit' },
      auto: { get label() { return tr('Auto##permission mode'); }, get sub() { return tr('Works on its own; Claude Code blocks risky actions'); }, icon: 'bolt' },
      plan: { get label() { return tr('Plan'); }, get sub() { return tr('Only reads and proposes a plan first'); }, icon: 'list' },
    };
    const autoOk = () => { const a = active(); const m = (CH.models || []).find((x) => x.key === a.key); return !m || !!m.auto; };
    function modeChip() {
      if ((CH.open ? CH.open.chat.engine : CH.model && CH.model.engine) === 'api') return '';
      let id = (CH.open ? CH.open.chat.mode : CH.mode) || 'default';
      if (id === 'auto' && !autoOk()) id = 'default';
      const m = MODES[id] || MODES.default;
      return `<button class="px-chip cp-model small cp-mode is-${id}" data-chat="modemenu" title="${E(m.sub)}">${ICONS[m.icon]}<span>${m.label}</span>${ICONS.down}</button>`;
    }

    function modeMenu(anchor) {
      const cur = (CH.open ? CH.open.chat.mode : CH.mode) || 'default';
      const items = Object.entries(MODES).map(([id, m]) => {
        const off = id === 'auto' && !autoOk();
        return { icon: ICONS[m.icon], label: m.label, sub: off ? tr('{model} does not support it', { model: active().label }) : m.sub, active: id === cur, disabled: off, run: () => chooseMode(id) };
      });
      // Tools allowed for this chat with "Allow in this chat": taken back all at once.
      const allowed = (CH.open && CH.open.chat.allowed) || [];
      if (allowed.length) items.push({ divider: true }, { icon: ICONS.x, label: tr('Ask again for these tools'), sub: `${allowed.join(', ')} · ${tr('allowed in this chat')}`, run: forgetAllowed });
      openMenu(anchor, items, tr('What Claude may do'));
    }

    async function forgetAllowed() {
      const o = CH.open;
      if (!o) return;
      try {
        await call('forgetTools', { chatId: o.chat.id });
        o.chat.allowed = [];
        toast(tr('Claude asks again in this chat'));
      } catch (er) { toast(errText(er), 5000); }
    }

    async function chooseMode(mode) {
      const o = CH.open;
      if (o) {
        try { takeChat(o, await call('setMode', { chatId: o.chat.id, mode })); } catch (er) { toast(errText(er), 5000); return; }
      }
      // The last choice is also the default for new chats, except plan, which is per task.
      if (!o || mode !== 'plan') { CH.mode = mode; localStorage.setItem(LS.mode, mode); }
      toast(tr('Mode: {name}', { name: MODES[mode].label }));
      drawAll();
    }

    // ---------- Tally, looking over the composer ----------
    // It acts out what Claude is doing and says it in a bubble. At rest it hides behind the edge:
    // asleep when the cache of the chat went cold, worried when the session is almost used up.
    const contextNow = (o) => (o.usage && o.usage.contextTokens) || (o.context && o.context.tokens) || 0;
    const chatAccount = (o) => accountLive(CH.accountId) || accountLive(o.chat.accountId);
    let cacheTimer = null;
    const said = { text: '', at: 0, timer: null }; // what it answers when it is clicked

    // The cache of the open chat. It belongs to one model and one account, so after a change
    // of either (moved) the next message starts a new one.
    const cachedFor = (o) => ({ model: o.chat.model || (o.chat.applied || {}).model || null, accountId: o.chat.accountId });
    function cacheNow(o) {
      const c = cacheState(o.messages, contextNow(o));
      if (!c || c.cold || !o.cachedFor) return c;
      const full = (id) => (findModel(id, o.chat.engine) || { id }).id;
      const { model, accountId } = o.cachedFor;
      const now = cachedFor(o).model;
      const moved = o.chat.engine !== 'api' && CH.accountId !== accountId ? 'account' : now && model && full(now) !== full(model) ? 'model' : null;
      return moved ? { ...c, left: 0, soon: false, cold: true, moved } : c;
    }

    // How long the next message still finds this chat in the cache, counted down next to the text box.
    function drawCache(c) {
      const el = $('#chatCache');
      if (!el) return;
      const before = el.hidden || el.textContent;
      showCache(el, c);
      if (before !== (el.hidden || el.textContent)) fitBar();
    }

    function showCache(el, c) {
      el.hidden = !c;
      if (!c) return;
      el.className = `cp-cache ${c.cold ? 'is-cold' : c.soon ? 'is-soon' : ''}`;
      setHTML(el, `${ICONS.clock}<span>${E(c.cold ? tr('Cache cold') : tr('Cache {left}', { left: leftText(c.left) }))}</span>`);
      const n = tokens(c.tokens);
      const again = tr('The next message writes the {n} tokens of this chat again, which costs much more. Compact first to send fewer.', { n });
      const foot = !c.cold ? tr('Until then, the next message reads the {n} tokens of this chat from the cache. Later it writes them again, which costs much more.', { n })
        : c.moved === 'account' ? tr('Each account has its own cache.') + ' ' + again : c.moved === 'model' ? tr('Each model has its own cache.') + ' ' + again : again;
      el.dataset.tip = tipHtml(tr('Prompt cache'), [['', tr('Lasts'), c.minutes === 60 ? tr('1 hour after each message') : tr('{n} minutes after each message', { n: c.minutes })]], foot);
    }

    function drawStatus() {
      const el = $('#chatStatus');
      if (!el) return;
      const o = view() === 'chat' ? CH.open : null;
      el.hidden = !o;
      clearTimeout(cacheTimer);
      const cache = o && !o.streaming && !o.compacting ? cacheNow(o) : null;
      drawCache(cache);
      if (cache && !cache.cold) cacheTimer = setTimeout(drawStatus, cache.left <= 121000 ? 1000 : (cache.left % 60000) + 250);
      if (!o) return;
      const R = render();
      const waiting = o.messages.some((m) => m.role === 'permission' && !m.decision);
      const last = o.messages[o.messages.length - 1];
      const a = chatAccount(o);
      const level = a ? sessionPct(a.id) : null;
      const does = petState({
        compacting: o.compacting, streaming: o.streaming, waiting, status: o.status,
        kind: R && o.status && o.status.tool ? R.toolKind(o.status.tool) : '',
        failed: !!last && last.role === 'error',
        tight: level != null && level >= (a.usage.meter ? a.usage.meter.critical : 90),
        cold: !!cache && cache.cold && !cache.moved,
      });
      const busy = o.compacting ? tr('Compacting this chat…') : waiting ? tr('Waiting for your permission') : o.streaming ? statusText(o.status, (f) => fileName(f, o)) : '';
      const pet = el.querySelector('tally-pet');
      const put = (name, v) => { if (pet.getAttribute(name) !== String(v)) pet.setAttribute(name, v); };
      put('state', does);
      put('level', level == null ? '' : level);
      el.firstElementChild.dataset.tip = tipHtml('Tally', level == null ? [] : [[colorFor(a, level, a.usage.meter), tr('{account} · session', { account: E(a.label) }), level + '%']], tr('Each lit ring on the tail is 20% of the session.'));
      const say = $('#chatSay');
      const html = busy ? `${waiting ? ICONS.shield : Pixel.counting()}<span>${E(busy)}</span>` : said.text ? `<span>${E(said.text)}</span>` : '';
      setHTML(say, html);
      say.hidden = !html;
      el.classList.toggle('is-up', !!html || does === 'error' || does === 'worry');
      el.classList.toggle('is-asking', !!busy && waiting);
      el.classList.toggle('is-asleep', does === 'sleep');
    }

    // Does something once, such as a jump when an answer is ready, and goes back to the rest.
    function petPlays(what) {
      const pet = $('#chatStatus tally-pet');
      if (pet) pet.play(what);
    }

    // A click on Tally: what the next message costs, and then how the session is going.
    function petTalks() {
      const o = CH.open;
      if (!o) return;
      petPlays('pet');
      if (o.streaming || o.compacting) return;
      const n = tokens(contextNow(o));
      const a = chatAccount(o);
      const level = a && sessionPct(a.id);
      const cache = cacheNow(o);
      const notes = [
        cache && cache.cold ? tr('This chat went cold: the next message writes its {n} tokens again. Compact it first to send fewer.', { n })
          : cache ? tr('The next message re-reads {n} tokens, if you send it in the next {left}.', { n, left: leftText(cache.left) })
            : contextNow(o) ? tr('The next message re-reads {n} tokens.', { n }) : tr('Nothing to re-read yet. Ask away!'),
        ...(level == null ? [] : [tr('{account} has used {pct}% of its session.', { account: a.label, pct: level })]),
      ];
      said.text = notes[said.at++ % notes.length];
      clearTimeout(said.timer);
      said.timer = setTimeout(() => { said.text = ''; drawStatus(); }, 7000);
      drawStatus();
    }

    // Summarises the chat; Tally packs the bag meanwhile.
    async function compactNow() {
      const o = CH.open;
      if (!o || o.streaming || o.compacting) return false;
      o.compacting = 'asked';
      drawStatus();
      refreshHead();
      try { await call('compact', o.chat.id); return true; } catch (er) { toast(errText(er), 5000); return false; } finally {
        o.compacting = null;
        if (CH.open === o) { drawStatus(); refreshHead(); }
      }
    }

    function headHtml() {
      const v = view();
      const b = brain();
      if (v === 'noengine' || v === 'accounts' || v === 'models') {
        const t = v === 'noengine' ? tr('Chat') : v === 'accounts' ? tr('Choose an account') : CH.modelsError ? tr('Models not available') : tr('Loading models');
        return `<div class="cp-title-box"><h2 class="cp-title static">${t}</h2><div class="cp-crumb"><span class="cp-note">${tr('Tally keeps every chat lean so each message re-reads as little as possible.')}</span></div></div>`;
      }
      if (v === 'new') {
        return `<div class="cp-title-box"><h2 class="cp-title static">${tr('New chat')}</h2>
            <div class="cp-crumb"><button class="px-chip cp-folder" data-chat="foldermenu" title="${tr('Folder for the new chat')}">${ICONS.folder}<span>${E(CH.newFolder ? folderName(CH.newFolder) : tr('Choose a folder'))}</span>${ICONS.down}</button></div></div>
          <div class="cp-tools">${modelChip()}<div class="cp-meter idle" ${tip(tr('Context'), [], tr('A new chat starts with almost nothing to re-read.'))}>${Pixel.tally(0, { groups: 1 })}<span class="mt-txt"><b>0</b><span class="mt-split"><i class="mt-none"></i></span></span></div></div>`;
      }
      const o = CH.open;
      const c = o.chat;
      const engine = c.engine === 'api' ? 'API' : 'CLI';
      return `<div class="cp-title-box">
          <div class="cp-title-row" id="chatTitleRow"><h2 class="cp-title" data-chat="renamehead" title="${tr('Double-click or press F2 to rename')}">${E(Fmt.chatTitle(c))}</h2>
            <button class="cp-pencil" data-chat="renamepen" title="${tr('Rename (F2)')}">${ICONS.edit}</button></div>
          <div class="cp-crumb"><button class="cp-path" data-chat="copypath" title="${tr('{folder} · click to copy', { folder: E(c.folder || '') })}">${ICONS.folder}<span>${E(folderName(c.folder))}</span></button>
            <em class="cp-engine" title="${engine === 'CLI' ? tr('Runs your own Claude Code') : tr('Uses your API key')}">${engine}</em>
            ${c.parentId ? `<button class="cp-path" data-chat="openchat" data-id="${E(c.parentId)}">${ICONS.branch}<span>${tr('from another chat')}</span></button>` : ''}</div></div>
        <div class="cp-tools">${modelChip()}<div id="chatMeter">${meterHtml()}</div><span id="chatSubs" class="cp-subs-wrap">${subsChip()}</span>
          <div class="cp-acts">
            ${b && typeof b.openMemory === 'function' ? `<button class="px-btn px-btn--ghost cp-act" data-chat="memory" title="${tr('Project memory')}">${ICONS.memory}</button>` : ''}
            <button class="px-btn px-btn--ghost cp-act" data-chat="find" title="${tr('Find in this chat (Ctrl+F)')}">${ICONS.search}</button>
            <button class="px-btn px-btn--ghost cp-act" data-chat="export" title="${tr('Save this chat as Markdown')}">${ICONS.export}</button>
            <button class="px-btn px-btn--ghost cp-act" data-chat="compact" title="${tr('Compact: summarise and continue with a small context')}" ${o.streaming || o.compacting ? 'disabled' : ''}>${ICONS.compact}</button>
            <button class="px-btn px-btn--ghost cp-act" data-chat="fresh" title="${tr('Start fresh in this folder')}">${ICONS.refresh}</button>
          </div></div>`;
    }

    function refreshHead() {
      const h = $('#chatHead');
      if (!h) return;
      if (CH.renaming && h.querySelector('.cr-rename')) return;
      setHTML(h, headHtml());
    }
    const refreshMeter = () => { const m = $('#chatMeter'); if (m && CH.open) setHTML(m, meterHtml()); };

    // ---------- subagents: a chip next to the context meter, and a panel that opens on click ----------
    const SUB_LABEL = { get running() { return tr('Running##subagent'); }, get done() { return tr('Done##subagent'); }, get failed() { return tr('Failed##subagent'); } };

    // One can work on in the background after the answer that started it.
    const subRuns = (x) => x.status === 'running' && (!!x.background || CH.open.streaming);

    function subsChip() {
      const list = (CH.open && CH.open.subagents) || [];
      if (!list.length) return '';
      const s = subagentsSummary(list);
      const live = list.some(subRuns);
      return `<button class="cp-subs ${live ? 'is-running' : ''}" data-chat="subs" aria-haspopup="dialog" title="${tr('Subagents this chat started: what each one spent and how it worked')}">${ICONS.agents}<span>${tr('Subagents')}</span><b>${s.count}</b>${live ? '<i class="cp-subs-dot"></i>' : ''}</button>`;
    }

    function subCard(x) {
      const t = x.tokens || {};
      const total = t.total || 0;
      const stateCls = x.status === 'done' ? 'is-done' : x.status === 'failed' ? 'is-failed' : subRuns(x) ? 'is-running' : 'is-stopped';
      const label = stateCls === 'is-stopped' ? tr('Stopped##subagent') : SUB_LABEL[x.status];
      const split = [['new', t.input], ['reread', t.cacheRead], ['write', t.cacheWrite], ['output', t.output]]
        .filter(([, v]) => v)
        .map(([k, v]) => `<i class="mt-${k}" style="width:${(v / total) * 100}%"></i>`).join('');
      const facts = [tr('{n} tokens', { n: tokens(total) }), trn(x.toolCount || 0, '{n} tool call', '{n} tool calls'), durationText(x.durationMs), x.model ? prettyModel(x.model) : '', x.cost ? usdText(x.cost) : '']
        .filter(Boolean).join(' · ');
      // The panel shows the last steps; the numbers are the real step numbers of the subagent.
      const shown = x.steps || [];
      const hidden = Math.max(0, (x.toolCount || 0) - shown.length);
      const earlier = hidden ? `<p class="cp-sub-more">${trn(hidden, '{n} earlier step not shown', '{n} earlier steps not shown')}</p>` : '';
      const steps = shown.map((s) => `<li class="${s.error ? 'is-err' : ''}"><b>${E(s.tool)}</b>${s.target ? `<span>${E(s.target)}</span>` : ''}</li>`).join('');
      return `<section class="cp-sub ${stateCls}">
          <header><b class="cp-sub-type">${E(x.type || 'agent')}</b><span class="cp-sub-desc">${E(x.description || tr('Subagent'))}</span><em>${label}</em></header>
          <div class="cp-sub-facts">${E(facts)}</div>
          ${total ? `<span class="mt-split cp-sub-split${split ? ' is-on' : ''}" title="${tr('New, re-read, cache write, output')}">${split}</span>` : ''}
          ${shown.length ? `<details data-k="${E(x.id)}:steps"><summary data-k="${E(x.id)}:steps">${tr('How it worked')}</summary>${earlier}<ol class="cp-sub-steps" start="${hidden + 1}">${steps}</ol></details>` : ''}
          ${x.prompt ? `<details data-k="${E(x.id)}:task"><summary data-k="${E(x.id)}:task">${tr('Task given')}</summary><div class="cp-sub-text">${E(x.prompt)}</div></details>` : ''}
          ${x.answer ? `<details data-k="${E(x.id)}:answer"><summary data-k="${E(x.id)}:answer">${tr('Answer')}</summary><div class="cp-sub-text">${E(x.answer)}</div></details>` : ''}
        </section>`;
    }

    function subsPanelBody() {
      const list = (CH.open && CH.open.subagents) || [];
      const s = subagentsSummary(list);
      const head = `<div class="cp-menu-h">${tr('Subagents')} · ${s.count} · ${tr('{n} tokens', { n: tokens(s.tokens) })}${s.cost ? ` · ${tr('{cost} at API prices', { cost: usdText(s.cost) })}` : ''}</div>`;
      return head + list.map(subCard).join('')
        + `<p class="cp-sub-foot">${tr('Subagents work in their own context. Their messages stay out of this chat; only their answer comes back.')}</p>`;
    }

    function openSubs(anchor) {
      closeMenu();
      const root = $('#chatRoot');
      if (!root || !anchor) return;
      const panel = document.createElement('div');
      panel.className = 'cp-menu cp-subs-panel px-menu px-scroll';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', tr('Subagents'));
      setHTML(panel, subsPanelBody());
      root.appendChild(panel);
      placeMenu(panel, anchor, root, 400);
    }

    // Keeps the chip and an open panel in step with the subagents as they run. Details that
    // were open stay open.
    function refreshSubs() {
      const chip = $('#chatSubs');
      if (chip && CH.open) setHTML(chip, subsChip());
      const panel = document.querySelector('#chatRoot .cp-subs-panel:not(.is-out)');
      if (!panel || !CH.open) return;
      const kept = new Set([...panel.querySelectorAll('details[open]')].map((d) => d.dataset.k));
      if (!setHTML(panel, subsPanelBody())) return;
      panel.querySelectorAll('details[data-k]').forEach((d) => { if (kept.has(d.dataset.k)) d.open = true; });
    }

    // ---------- right pane body: welcome cards or the conversation ----------
    function drawBody() {
      const el = $('#chatMsgs');
      if (!el) return;
      const v = view();
      const key = [v, CH.open ? CH.open.chat.id : '', CH.modelsError || '', v === 'new' ? CH.newFolder : '', CH.models ? CH.models.length : '-', CH.accounts ? CH.accounts.length : '-', v === 'new' && CH.projects ? CH.projects.length : ''].join(':');
      if (key === CH.bodyKey) return;
      CH.bodyKey = key;
      if (v === 'chat') {
        const o = CH.open;
        CH.editing = null;
        o.from = pageStart(o.messages, o.messages.length, PAGE);
        el.innerHTML = rowsHtml(o.from, o.messages.length) || `<div class="cp-hello"><b>${tr('Say hello.')}</b><span>${tr('The first message sets up the context. Keep it focused: every later message re-reads it.')}</span></div>`;
        hydrate(el);
        settle(el);
        CH.stick = true;
        scrollDown(true);
        return;
      }
      el.innerHTML = `<div class="cp-welcome">${welcomeHtml(v)}</div>`;
      fillTimes(el);
      settle(el);
      drawSuggestion();
    }

    const PAGE = 30; // rows drawn at once; a long chat opens as fast as a short one
    const motion = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const settle = (el) => { if (motion()) el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'steps(4)' }); };

    // Draws the rows above the ones on screen, without moving what the user is reading.
    function drawOlder() {
      const o = CH.open;
      const box = $('#chatMsgs');
      if (!o || !box || !o.from || view() !== 'chat') return;
      const first = box.querySelector('.cm-row');
      const before = first ? first.getBoundingClientRect().top : 0;
      const start = pageStart(o.messages, o.from, PAGE);
      box.style.overflowAnchor = 'none'; // this step is measured here; the browser handles the rest
      const html = rowsHtml(start, o.from);
      o.from = start;
      box.insertAdjacentHTML('afterbegin', html);
      hydrate(box);
      if (first) box.scrollTop += first.getBoundingClientRect().top - before;
      box.style.overflowAnchor = '';
    }

    function welcomeHtml(v) {
      if (v === 'noengine') {
        return `<div class="cw-head"><tally-pet state="sleep"></tally-pet><h3>${tr('Chat engine not available')}</h3>
          <p>${tr('This build of Tally has the Chat page but not its engine. Update Tally to chat here.')}</p></div>`;
      }
      if (v === 'accounts') {
        const list = CH.accounts;
        const cards = list == null ? `<div class="cs-empty">${tr('Loading accounts…')}</div>` : list.length ? list.map((a) => {
          const live = accountLive(a.id);
          const s = sessionPct(a.id);
          const w = live && live.usage && live.usage.weekly ? Math.round(live.usage.weekly.percent) : null;
          const off = a.status === 'signed_out';
          return `<button class="cw-acct px-card ${off ? 'is-disabled' : ''}" data-chat="account" data-id="${E(a.id)}" ${off ? 'disabled' : ''}>
            ${tile(a, 36)}<span class="cw-acct-l"><b>${E(a.label)}</b><span>${E(a.plan || 'Claude Code')}</span></span>${sessionStrokes(a.id)}
            <span class="cw-acct-use">${off ? tr('Not signed in') : a.status === 'expired' ? tr('Session expired. Claude Code renews it') : `${tr('Session {session} · Weekly {weekly}', { session: `<b>${s == null ? '–' : s + '%'}</b>`, weekly: `<b>${w == null ? '–' : w + '%'}</b>` })}`}</span></button>`;
        }).join('') : `<div class="cs-empty">${tr('No accounts yet. Add one from the sidebar.')}</div>`;
        return `<div class="cw-head"><tally-pet state="wave"></tally-pet><h3>${tr('Which account do you want to chat with?')}</h3>
          <p>${tr("Chats run on your own Claude Code with that account's plan. You can switch from the account chip at any time.")}</p>${CH.error ? `<p class="cw-err">${E(CH.error)}</p>` : ''}</div>
          <div class="cw-grid">${cards}</div>`;
      }
      if (v === 'models') {
        if (CH.models == null) return `<div class="cw-head"><tally-pet state="think"></tally-pet><h3>${tr("Asking Claude Code for this account's models…")}</h3></div>`;
        return `<div class="cw-head"><tally-pet state="error"></tally-pet><h3>${tr('Claude Code did not list any model')}</h3>
          <p class="cw-err">${E(CH.modelsError || tr('This account has no models available.'))}</p></div>
          <div class="cw-actions"><button class="px-btn px-btn--primary" data-chat="reloadmodels">${ICONS.refresh}${tr('Try again')}</button></div>`;
      }
      // a new chat
      const proj = (CH.projects || []).find((p) => p.folder === CH.newFolder);
      const recent = proj ? [...(proj.chats || [])].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)).slice(0, 4) : [];
      return `<div class="cw-head"><tally-pet level="${sessionPct(CH.accountId) ?? ''}"></tally-pet><h3>${CH.newFolder ? `${tr('New chat in {folder}', { folder: `<span class="cw-folder">${E(folderName(CH.newFolder))}</span>` })}` : tr('Choose a folder to start')}</h3>
          <p>${CH.newFolder ? E(CH.newFolder) : tr('Chats are saved per folder, so the same folder keeps its history.')}</p></div>
        <div id="chatSuggest"></div>
        ${CH.newFolder ? '' : `<div class="cw-actions"><button class="px-btn px-btn--primary" data-chat="newother">${ICONS.folder}${tr('Choose a folder')}</button></div>`}
        ${recent.length ? `<div class="cw-recent"><div class="cw-label">${tr('Continue a recent chat')}</div>${recent.map((c) => `<button class="cw-chat px-card" data-chat="openchat" data-id="${E(c.id)}"><b>${E(c.title || tr('Untitled'))}</b><span>${c.contextTokens ? `${tr('{n} context', { n: tokens(c.contextTokens) })} · ` : ''}<span data-ago="${Number(c.updatedAt) || ''}"></span></span></button>`).join('')}</div>` : ''}
        <div class="cw-tips"><span>${ICONS.compact}${tr('Long chats are compacted automatically')}</span><span>${ICONS.branch}${tr('Branch side questions instead of asking in a long chat')}</span></div>`;
    }

    function drawSuggestion() {
      const s = CH.suggestion;
      const box = $('#chatSuggest');
      if (!box) return;
      const differs = s && s.model && active().key !== s.key;
      box.innerHTML = s && s.model ? `<div class="cw-suggest px-card">${ICONS.bulb}<span>${tr('Suggested: {model}{reason}', { model: `<b>${E(s.label || prettyModel(s.model))}</b>`, reason: s.reason ? '. ' + E(s.reason) : '' })}</span>${differs && view() !== 'models' ? `<button class="px-btn px-btn--ghost" data-chat="model" data-id="${E(s.key)}" data-effort="${E(s.effort || '')}">${tr('Use it')}</button>` : ''}</div>` : '';
    }

    // ---------- attached files ----------
    // The tray, the paper clip, pasting and dropping live in attach.js.
    const attached = Attach.create({
      call: (...a) => call(...a),
      errText: (e) => errText(e),
      pathOf: (file) => (api().pathOf ? api().pathOf(file) : ''),
      ready: () => view() === 'chat' || (view() === 'new' && !!CH.newFolder),
      model: () => { const a = active(); return a.id ? findModel(a.id, CH.open ? CH.open.chat.engine : CH.model && CH.model.engine) : null; },
      target: () => ({ accountId: CH.accountId, model: active().id, engine: CH.open ? CH.open.chat.engine : CH.model && CH.model.engine }),
      changed: () => updateEstimate(),
    });

    // ---------- "/" and "@" in the text box ----------
    // Tally's own actions, by the names they have in Claude Code. ready: it can be done now.
    const chatFolder = () => (CH.open ? CH.open.chat.folder : CH.newFolder);
    const chip = (menu) => $(`#chatComposer [data-chat="${menu}"]`);
    const OWN = {
      compact: { get about() { return tr('Summarise this chat and continue with a small context'); }, ready: () => !!CH.open && !CH.open.streaming && !CH.open.compacting, run: () => compactNow() },
      clear: { get about() { return tr('Start a new chat in this folder'); }, ready: () => true, run: () => newChat(chatFolder()) },
      model: { get about() { return tr('Choose the model'); }, ready: () => true, run: () => modelMenu(chip('modelmenu')) },
      effort: { get about() { return tr('Choose how much Claude thinks before answering'); }, ready: () => active().efforts.length > 0, run: () => effortMenu(chip('effortmenu')) },
      rename: { get about() { return tr('Rename this chat'); }, ready: () => !!CH.open, run: () => startRename(CH.open.chat.id) },
      export: { get about() { return tr('Save this chat as Markdown'); }, ready: () => !!CH.open, run: () => exportChat() },
      memory: { get about() { return tr('Open the memory of this project'); }, ready: () => !!(brain() && brain().openMemory), run: () => brain().openMemory(chatFolder()) },
    };

    // What "/" offers: Claude Code's commands and skills, the prompts of the Library and the
    // actions above. A command of the user with the same name as one of those wins.
    async function slashItems() {
      const viaKey = (CH.open ? CH.open.chat.engine : CH.model && CH.model.engine) === 'api';
      const [commands, library] = await Promise.all([
        viaKey ? [] : call('commands', { chatId: CH.open && CH.open.chat.id, accountId: CH.accountId, folder: chatFolder() }).catch(() => []),
        tally.v13('v13:library:list').then((r) => (r && r.items) || [], () => []),
      ]);
      const own = Object.entries(OWN).filter(([name, c]) => c.ready() && !commands.some((x) => x.name === name)).map(([name, c]) => ({ name, description: c.about, from: 'tally', run: c.run }));
      const prompts = library.filter((x) => x.kind === 'prompt' && x.body.trim()).map((x) => ({ name: x.title, description: x.body.replace(/\s+/g, ' ').trim().slice(0, 200), from: 'library', body: x.body.trim() }));
      return [...commands, ...prompts, ...own];
    }

    const complete = Complete.create({
      commands: slashItems,
      files: (query) => call('files', { folder: chatFolder(), query, recent: CH.open ? Complete.recentFiles(CH.open.messages, CH.open.chat.folder) : [] }),
      folder: () => folderName(chatFolder()),
      changed: () => updateEstimate(),
    });

    // A message that is only the name of one of Tally's actions: does it instead of sending it.
    function ownCommand(text) {
      const name = (/^\/([a-z]+)\s*$/.exec(text) || [])[1];
      const listed = complete.known(name);
      if (!name || !Object.hasOwn(OWN, name) || (listed && !listed.run)) return false;
      if (!OWN[name].ready()) { toast(tr('/{name} is not available right now.', { name })); return true; }
      setDraft('');
      OWN[name].run();
      return true;
    }

    // ---------- composer ----------
    function drawComposer() {
      const c = $('#chatComposer');
      if (!c) return;
      const v = view();
      const busy = !!(CH.open && CH.open.streaming);
      const ready = (v === 'chat' || v === 'new') && !(v === 'new' && !CH.newFolder);
      const placeholder = v === 'chat' ? (busy ? tr('Claude is answering. Your message waits and is sent after it…') : tr('Message… / for commands, @ for files')) : v === 'new' ? (CH.newFolder ? tr('Ask anything about {folder}… / for commands, @ for files', { folder: folderName(CH.newFolder) }) : tr('Choose a folder first')) : v === 'models' ? tr('Pick a model to start') : tr('Choose an account to start');
      if (!$('#chatInput')) {
        c.innerHTML = `<div class="cp-composer px-input"><div class="cp-queue" id="chatQueue" hidden></div><textarea id="chatInput" rows="1" spellcheck="true" aria-autocomplete="list"></textarea>
          <div class="cp-composer-bar"><span class="cp-chips"></span><span class="cp-cache" id="chatCache" hidden></span><span class="cp-est" id="chatEst"></span><span class="cp-kbd">${tr('Shift+Enter: new line')}</span>
            <button class="cp-send" id="chatSend"><span class="cp-send-i">${ICONS.send}</span><span class="cp-stop-i">${ICONS.stop}</span></button></div></div>`;
      }
      const box = c.firstElementChild;
      box.classList.toggle('is-disabled', !ready);
      box.classList.toggle('busy', busy);
      const t = $('#chatInput');
      if (t.placeholder !== placeholder) t.placeholder = placeholder;
      const wasOff = t.disabled;
      t.disabled = !ready;
      const b = $('#chatSend');
      b.classList.toggle('stop', busy);
      b.dataset.chat = busy ? 'stop' : 'send';
      b.title = busy ? tr('Stop') : tr('Send (Enter)');
      b.disabled = !busy && !ready;
      refreshChips();
      drawStatus();
      attached.draw();
      drawQueue();
      updateEstimate();
      const key = v + ':' + (CH.open ? CH.open.chat.id : CH.newFolder);
      if (ready && (wasOff || CH.composer !== key)) t.focus();
      CH.composer = key;
    }

    function updateEstimate() {
      const e = $('#chatEst');
      const t = $('#chatInput');
      if (!e || !t) return;
      const n = estimateTokens(t.value) + attached.tokens();
      const text = n ? '~' + tr('{n} tokens', { n: tokens(n) }) : '';
      if (text === e.textContent) return;
      e.textContent = text;
      fitBar();
    }

    // Changes the text box from here: a message that was sent, or one that comes back.
    function setDraft(text) {
      const t = $('#chatInput');
      if (!t) return;
      t.value = text;
      complete.close();
      updateEstimate();
    }

    // ---------- conversation rows ----------
    function innerMsg(m, i) {
      const R = render();
      const canBranch = !!m.id && !String(m.id).startsWith('local-') && m.role === 'assistant';
      if (R) {
        if (m.role === 'summary' && R.summary) return R.summary(m);
        if (m.role === 'permission' && R.permission) return R.permission(m, { folder: CH.open.chat.folder });
        if (m.role === 'error' && R.error) return R.error(m);
        if (m.role === 'notice') return `<div class="cm-notice">${E(m.text)}</div>`;
        if (m.role === 'user') return R.message(m, { canEdit: canEdit(m) });
        if (m.role === 'assistant' || m.role === 'tool') return R.message(m, workOpts(i));
      }
      return fallbackMsg(m, canBranch);
    }

    // The user's own messages after the last compaction: what came before is only a summary.
    function canEdit(m) {
      const o = CH.open;
      if (!o || m.role !== 'user' || !m.id || String(m.id).startsWith('local-')) return false;
      for (let i = o.messages.length - 1; i >= 0; i--) {
        if (o.messages[i] === m) return true;
        if (o.messages[i].role === 'summary') return o.chat.engine !== 'api';
      }
      return false;
    }

    function fallbackMsg(m, canBranch) {
      if (m.role === 'summary') {
        return `<div class="cm-div"><span>${E(m.text || tr('Context compacted'))}</span>
          ${m.summary ? `<details><summary>${tr('Summary kept')}</summary><div class="cm-body">${md(m.summary)}</div></details>` : ''}</div>`;
      }
      if (m.role === 'tool') {
        const t = (m.tools && m.tools[0]) || {};
        const input = typeof t.input === 'string' ? t.input : JSON.stringify(t.input == null ? '' : t.input, null, 1);
        return `<details class="cm-tool"><summary><span class="cm-tool-n">${E(t.name || 'tool')}</span><span class="cm-tool-i">${E(String(input || '').replace(/\s+/g, ' ').slice(0, 90))}</span>
          ${t.output == null ? `<em class="cm-run">${tr('running…')}</em>` : ''}${t.truncated ? `<em class="cm-trunc">${tr('trimmed')}</em>` : ''}</summary>
          <pre class="cm-code"><code>${E(String(input || '').slice(0, 4000))}</code></pre>${t.output != null ? `<pre class="cm-code out"><code>${E(String(t.output).slice(0, 8000))}</code></pre>` : ''}</details>`;
      }
      if (m.role === 'permission') {
        return `<div class="cm-perm"><div>${tr('{tool} wants to run', { tool: `<b>${E(m.tool || tr('A tool'))}</b>` })}</div>
          <pre class="cm-code"><code>${E(typeof m.input === 'string' ? m.input : JSON.stringify(m.input, null, 1)).slice(0, 3000)}</code></pre>
          ${m.decision ? `<div class="cm-perm-done">${m.decision === 'allow' ? tr('Allowed') : m.decision === 'deny' ? tr('Denied') : tr('Not answered')}</div>`
            : `<div class="cm-perm-a"><button class="px-btn px-btn--primary" data-cr="allow" data-req="${E(m.requestId)}">${tr('Allow')}</button><button class="px-btn" data-cr="deny" data-req="${E(m.requestId)}">${tr('Deny')}</button></div>`}</div>`;
      }
      if (m.role === 'notice') return `<div class="cm-notice">${E(m.text)}</div>`;
      if (m.role === 'error') return `<div class="cm-err">${E(m.text)}</div>`;
      const branches = (m.branches || []).map((b) => `<button class="cm-link" data-chat="openchat" data-id="${E(b)}">${ICONS.branch}${tr('branch')}</button>`).join(' ');
      const meta = (m.usage ? `<span>${tr('{input} in · {output} out', { input: tokens((m.usage.input || 0) + (m.usage.cacheRead || 0) + (m.usage.cacheWrite || 0)), output: tokens(m.usage.output) })}</span>` : '')
        + (canBranch ? `<button class="cm-link cm-branch" data-cr="branch" data-id="${E(m.id)}" title="${tr('Ask from this point in a new chat, without the rest of the history')}">${ICONS.branch}${tr('Branch')}</button>` : '')
        + branches;
      return `<div class="cm-msg ${m.role === 'user' ? 'me' : 'ai'}"><div class="cm-body">${m.role === 'user' ? `<p>${E(m.text).replace(/\n/g, '<br/>')}</p>` : md(m.text)}</div>${meta ? `<div class="cm-meta">${meta}</div>` : ''}</div>`;
    }

    // What the row of a message of Claude shows besides its text.
    function workOpts(i) {
      const o = CH.open;
      const { tools, last } = blockOf(o.messages, i);
      const id = tools.length ? tools[0].id : '';
      const end = o.messages[last];
      return {
        tools,
        last: end,
        canBranch: end.role === 'assistant' && !!end.id && !String(end.id).startsWith('local-'),
        folder: o.chat.folder,
        editor: CH.editor,
        idle: !o.streaming,
        live: o.streaming && !o.streamText && last === o.messages.length - 1,
        isOpen: (k) => o.opened.get(`${id}|${k}`),
      };
    }

    const rowMsg = (m, i) => `<div class="cm-row cm-row--${E(m.role === 'tool' ? 'assistant' : m.role || 'assistant')}" data-i="${i}">${innerMsg(m, i)}</div>`;
    const rowsHtml = (from, to) => hosts(CH.open.messages, from, to).map((i) => rowMsg(CH.open.messages[i], i)).join('');
    const rowOf = (i) => document.querySelector(`#chatMsgs > .cm-row[data-i="${i}"]`);

    // Opens or folds a part of a row that is only drawn when somebody wants to see it.
    function expand(el) {
      const o = CH.open;
      const row = el.closest('.cm-row');
      const box = el.closest('[data-k]');
      if (!o || !row || !box) return;
      const i = Number(row.dataset.i);
      const key = `${el.closest('[data-block]').dataset.block}|${box.dataset.k}`;
      const draw = (is) => { o.opened.set(key, is); fillRow(row, o.messages[i], i); };
      const was = o.opened.get(key);
      if (was === undefined) { draw(false); void row.offsetHeight; } // folded first, so it can open
      draw(!was);
    }

    // What a row looks like because of the others: steps followed by more of the same answer join
    // it as one list, and a chat without rows centres its welcome.
    function linkRows() {
      const box = $('#chatMsgs');
      if (!box) return;
      const rows = box.querySelectorAll(':scope > .cm-row');
      box.classList.toggle('is-empty', !rows.length);
      const ai = (row) => !!row && row.classList.contains('cm-row--assistant');
      rows.forEach((row, i) => row.classList.toggle('is-joined', ai(row) && ai(rows[i + 1]) && !!row.querySelector(':scope > .cr-msg--steps')));
    }

    function onScroll() {
      const box = $('#chatMsgs');
      if (!box) return;
      // Only scrolling up lets go of the end: a picture that loads also moves it away.
      const top = box.scrollTop;
      if (box.scrollHeight - top - box.clientHeight < 120) CH.stick = true;
      else if (top < CH.lastTop - 1) CH.stick = false;
      CH.lastTop = top;
      const j = $('#chatJump');
      if (j) j.classList.toggle('is-on', !CH.stick && view() === 'chat');
      if (box.scrollTop < 900) drawOlder();
    }

    // Past the end on purpose: the browser stops at the bottom, and nothing is measured.
    function scrollDown(force, smooth) {
      const box = $('#chatMsgs');
      if (!box || !(force || CH.stick)) return;
      if (smooth && motion()) box.scrollTo({ top: 1e9, behavior: 'smooth' }); else box.scrollTop = 1e9;
      const j = $('#chatJump');
      if (j) j.classList.remove('is-on');
    }

    // ---------- pictures ----------
    // Rows are drawn with empty places for pictures; this asks for each one and fades it in.
    // A path that is not a picture on this computer leaves no trace.
    const pics = new Map(); // key -> promise of { url, kind, path, name }
    function loadPic(key, get) {
      if (!pics.has(key)) {
        const p = get().catch(() => null);
        pics.set(key, p);
        p.then((r) => { if (!r) pics.delete(key); }); // the file may exist later
        if (pics.size > 300) pics.delete(pics.keys().next().value);
      }
      return pics.get(key);
    }
    // A gallery takes room only while one of its places has, or may have, a picture.
    const fitGallery = (b) => { const g = b.parentElement; if (g && g.classList.contains('cr-gallery')) g.hidden = [...g.children].every((x) => x.hidden); };
    function hydrate(root) {
      const o = CH.open;
      if (!o) return;
      const chatId = o.chat.id;
      const fromFile = (file) => loadPic(chatId + '|' + file, () => call('fileImage', { chatId, file }));
      root.querySelectorAll('.cr-thumb:not([data-on])').forEach(async (b) => {
        b.dataset.on = '1';
        fitGallery(b);
        const r = b.dataset.img
          ? await loadPic(b.dataset.img, async () => { const url = await call('image', b.dataset.img); return url && { url, name: tr('Picture') }; })
          : await fromFile(b.dataset.imgPath);
        if (r) showPic(b, r, o); else { b.hidden = true; fitGallery(b); }
      });
      // Picture files named in an answer show under it.
      root.querySelectorAll('.cr-msg--assistant code[data-img-path]:not([data-on])').forEach(async (c) => {
        c.dataset.on = '1';
        const r = await fromFile(c.dataset.imgPath);
        const body = c.closest('.cr-body');
        if (!r) delete c.dataset.on; // Claude may still be about to make it
        if (!r || !body || [...body.querySelectorAll('.cr-thumb')].some((t) => t._pic && t._pic.path === r.path)) return;
        let g = body.querySelector(':scope > .cr-gallery');
        if (!g) { g = document.createElement('div'); g.className = 'cr-gallery'; g._own = true; body.appendChild(g); }
        const b = document.createElement('button');
        Object.assign(b, { type: 'button', className: 'cr-thumb', title: r.name });
        Object.assign(b.dataset, { cr: 'image', imgPath: c.dataset.imgPath, on: '1' });
        g.appendChild(b);
        fitGallery(b);
        showPic(b, r, o);
      });
    }
    function showPic(b, r, o) {
      b._pic = r;
      const done = (el) => { b.appendChild(el); b.classList.add('is-on'); if (CH.open === o) scrollDown(); };
      if (r.kind === 'video') { showVideo(b, r, done); return; }
      const img = new Image();
      img.alt = r.name || '';
      img.decoding = 'async';
      img.src = r.url;
      img.decode().then(() => done(img), () => { b.hidden = true; fitGallery(b); });
    }
    // A still frame with a play button; it plays in the preview.
    function showVideo(b, r, done) {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'metadata';
      v.tabIndex = -1;
      b.classList.add('is-video');
      b.insertAdjacentHTML('beforeend', window.ImageViewer ? window.ImageViewer.PLAY : '');
      v.addEventListener('loadedmetadata', () => done(v), { once: true });
      // A format this app cannot play still has a card, to find the file.
      v.addEventListener('error', () => { const n = document.createElement('span'); n.className = 'cr-thumb-n'; n.textContent = r.name || tr('Video'); done(n); }, { once: true });
      v.src = r.url;
    }
    const picItem = (el) => {
      const media = el.querySelector('img, video');
      return { src: el._pic.url, kind: el._pic.kind, name: el._pic.name, path: el._pic.path, el, media, width: media && (media.naturalWidth || media.videoWidth), height: media && (media.naturalHeight || media.videoHeight) };
    };
    function openPic(b) {
      if (!b._pic || !window.ImageViewer) return;
      // The same file named twice shows once, from the thumbnail that was clicked.
      const same = (x, y) => (x._pic.path ? x._pic.path === y._pic.path : x._pic.url === y._pic.url);
      const on = [...document.querySelectorAll('#chatMsgs .cr-thumb.is-on')];
      const all = on.filter((x, i) => x === b || (!same(x, b) && on.findIndex((y) => same(x, y)) === i));
      const chatId = CH.open.chat.id;
      window.ImageViewer.open(all.map(picItem), all.indexOf(b), {
        onToast: toast,
        onReveal: (it) => { call('showImage', { chatId, file: it.path }).catch((er) => toast(errText(er))); },
      });
    }

    function appendMessage(m) {
      const box = $('#chatMsgs');
      if (!box || view() !== 'chat') return;
      const hello = box.querySelector('.cp-hello');
      if (hello) hello.remove();
      const stream = box.querySelector('.cm-row.streaming');
      const at = CH.open.messages.indexOf(m);
      if (stream && m.role === 'assistant' && m.text) {
        // The finished message takes the place of the one being written, without a jump.
        stream.className = 'cm-row cm-row--assistant';
        stream.dataset.i = at;
        render().endStream(stream.querySelector('.cr-md'));
      }
      replaceMessage(at);
      scrollDown(false, m.role === 'user');
    }

    // Redraws a row in place, and only if it changed. Cards the user opened stay open.
    function fillRow(el, m, i) {
      const html = innerMsg(m, i);
      if (el._html === html) return;
      el._html = html;
      const R = render();
      if (R) R.patch(el, html); else el.innerHTML = html;
      linkRows();
      hydrate(el);
    }

    // Tool rows that moved into a message: they go, and the rows after them count one less.
    function dropRows(gone) {
      const o = CH.open;
      for (const at of gone) {
        document.querySelectorAll('#chatMsgs > .cm-row[data-i]').forEach((r) => {
          const i = Number(r.dataset.i);
          if (i === at) r.remove(); else if (i > at) r.dataset.i = i - 1;
        });
        if (at < o.from) o.from--;
      }
    }

    // The chips in the composer, without touching what the user is typing.
    function refreshChips() {
      const bar = document.querySelector('#chatComposer .cp-chips');
      const v = view();
      if (bar) setHTML(bar, v === 'chat' || v === 'new' ? modelChip('small') + answersChip() + modeChip() : '');
      fitBar();
    }

    // The labels grow with the language, the mode and the user's rule. With no room left the bar
    // gives these up, one after another, instead of printing one thing over the next (chat.css).
    const GIVE_UP = ['no-hint', 'no-icons', 'no-arrows', 'no-time', 'is-short'];
    function fitBar() {
      const bar = document.querySelector('#chatComposer .cp-composer-bar');
      if (!bar || !bar.clientWidth) return;
      const chips = bar.querySelector('.cp-chips');
      bar.classList.remove(...GIVE_UP);
      for (const less of GIVE_UP) {
        if (chips.scrollWidth <= chips.clientWidth && bar.scrollWidth <= bar.clientWidth) return;
        bar.classList.add(less);
      }
    }

    // How Claude answers: Normal, Brief or Thorough, and the user's own rule (answers.js).
    function answersChip() {
      const o = CH.open;
      const style = (o ? o.chat.answers : CH.answers) || 'normal';
      const rule = (o ? o.chat.rule : CH.rule) || '';
      return `<button class="px-chip cp-model small cp-answers" data-chat="answersmenu" title="${tr("How long and how detailed Claude's answers are")}${rule ? `. ${tr('Your rule: {rule}', { rule: E(rule) })}` : ''}">${ICONS.answers}<span>${E(answersLabel(style, rule))}</span>${ICONS.down}</button>`;
    }

    function answersMenu(anchor) {
      const o = CH.open;
      const style = (o ? o.chat.answers : CH.answers) || 'normal';
      const rule = (o ? o.chat.rule : CH.rule) || '';
      const items = Object.entries(answerStyles()).map(([id, s]) => ({ icon: ICONS.answers, label: tr(s.label), sub: tr(s.sub), active: id === style, run: () => saveAnswers(id, rule) }));
      items.push({ divider: true }, { icon: ICONS.edit, label: tr('Custom rule…'), sub: rule || tr('One rule for this chat, e.g. "refactor it, but do not touch the API"'), run: editRule });
      if (rule) items.push({ icon: ICONS.x, label: tr('Remove the rule'), run: () => saveAnswers(style, '') });
      openMenu(anchor, items, tr('How Claude answers'));
    }

    // Changes the style and rule of the open chat, or the draft for the next new chat.
    async function saveAnswers(answers, rule) {
      const o = CH.open;
      if (o) {
        try {
          const saved = await call('setAnswers', { chatId: o.chat.id, answers, rule });
          takeChat(o, saved);
          Object.assign(o.chat, { answers: saved.answers, rule: saved.rule });
        } catch (er) { toast(errText(er), 5000); return; }
      } else {
        CH.answers = answers;
        localStorage.setItem(LS.answers, answers);
        CH.rule = rule;
      }
      const label = tr((answerStyles()[answers] || {}).label || answers);
      toast(rule ? tr('Answers: {style}, with your rule', { style: label }) : tr('Answers: {style}', { style: label }));
      refreshChips();
    }

    async function editRule() {
      const o = CH.open;
      const style = (o ? o.chat.answers : CH.answers) || 'normal';
      const current = (o ? o.chat.rule : CH.rule) || '';
      const text = await textModal({ title: tr('Custom rule'), text: tr('One rule for this chat, added to the instructions it starts with. Say what to do and what not to do, for example: "refactor it, but do not touch the API".'), value: current, placeholder: tr('Your rule'), ok: tr('Save rule') });
      if (text == null) return;
      await saveAnswers(style, text.replace(/\s+/g, ' ').trim());
    }

    // Draws a message, new or changed, and the rows that change with it: its steps are shown with
    // the ones around them.
    function replaceMessage(i) {
      const o = CH.open;
      const box = $('#chatMsgs');
      if (!box || view() !== 'chat') return;
      for (const { i: k, shown } of rowsAround(o.messages, i)) {
        if (k < o.from) continue;
        const row = rowOf(k);
        if (!shown) { if (row) row.remove(); continue; }
        if (row) { fillRow(row, o.messages[k], k); continue; }
        const next = [...box.children].find((r) => r.classList.contains('streaming') || Number(r.dataset.i) > k);
        const t = document.createElement('template');
        t.innerHTML = rowMsg(o.messages[k], k);
        const fresh = t.content.firstChild;
        fresh.classList.add('enter');
        box.insertBefore(fresh, next || null);
        hydrate(fresh);
      }
    }

    // Streaming: text arrives in bursts, so it is shown at a steady pace that catches up with
    // what is waiting. Only the last unfinished block is redrawn, at most 30 times a second, and
    // the page sleeps in between: a fast display would otherwise wake it 165 times.
    const PACE = 32;
    function nextPaint(o) {
      if (o.pendingFrame) return;
      const wait = PACE - (performance.now() - (o.paintedAt || 0));
      o.pendingFrame = setTimeout(() => { o.pendingFrame = requestAnimationFrame(paintStream); }, Math.max(0, wait));
    }
    function paintStream(now) {
      const o = CH.open;
      if (!o) return;
      o.pendingFrame = 0;
      if (!o.streamText) return; // the finished message is already on the page
      const box = $('#chatMsgs');
      const R = render();
      if (!box || view() !== 'chat' || !R) return;
      o.paintedAt = now;
      let el = box.querySelector('.cm-row.streaming');
      if (!el) {
        const hello = box.querySelector('.cp-hello');
        if (hello) hello.remove();
        box.insertAdjacentHTML('beforeend', `<div class="cm-row cm-row--assistant streaming enter">${R.streaming()}</div>`);
        el = box.lastElementChild;
        o.shown = 0;
        replaceMessage(o.messages.length - 1); // the steps before it are over
      }
      const waiting = o.streamText.length - o.shown;
      o.shown += motion() ? Math.min(waiting, Math.max(4, Math.ceil(waiting * 0.26))) : waiting;
      R.streamInto(el.querySelector('.cr-md'), o.streamText.slice(0, o.shown));
      scrollDown();
      if (o.shown < o.streamText.length) nextPaint(o);
    }

    // keepRow: the finished message is about to take over the row.
    function endStream(keepRow) {
      const box = $('#chatMsgs');
      const el = box && box.querySelector('.cm-row.streaming');
      if (el && !keepRow) el.remove();
      if (CH.open) { CH.open.streamText = ''; CH.open.shown = 0; }
    }

    // ---------- chats ----------
    async function openChat(id) {
      if (!id) return;
      try {
        const r = await call('open', id);
        closeFind();
        CH.rule = '';
        said.text = '';
        CH.open = { chat: r.chat, messages: normalizeSummaries(r.messages || []), context: r.context || null, usage: null, streaming: !!r.busy, compacting: r.compacting || null, status: null, streamText: '', pendingFrame: 0, subagents: r.subagents || [], cachedFor: cachedFor(r), opened: new Map() };
        for (const p of r.pending || []) CH.open.messages.push(permMessage(p));
        const last = [...CH.open.messages].reverse().find((m) => m.usage);
        if (last) CH.open.usage = { ...last.usage, budget: (r.context && r.context.budget) || last.usage.budget };
        if (r.chat && r.chat.folder) CH.newFolder = r.chat.folder;
        CH.bodyKey = ''; // also when it is the chat already on screen
        drawAll();
      } catch (e) { toast(errText(e), 4000); }
    }

    // Goes to a chat from anywhere: a notification, the command palette, the waste report.
    // False when no account in Tally has it.
    async function showChat(id) {
      if (state.view !== 'chat') go('chat');
      await CH.loading; // the page may be opening for the first time
      if (CH.open && CH.open.chat.id === id) return true;
      // The account in use first: any other is only needed when it does not share this chat.
      for (const a of [...(CH.accounts || [])].sort((x, y) => (y.id === CH.accountId) - (x.id === CH.accountId))) {
        if (a.status === 'signed_out') continue;
        const projects = await call('projects', a.id);
        if (!projects.some((p) => (p.chats || []).some((c) => c.id === id))) continue;
        if (CH.accountId !== a.id) await chooseAccount(a.id, true);
        await openChat(id);
        return true;
      }
      return false;
    }

    const permMessage = (p) => ({ id: 'perm-' + p.requestId, role: 'permission', requestId: p.requestId, tool: p.tool, input: p.input, title: p.title, changes: p.changes, agent: p.agent });

    // Requests nobody can answer any more: one that was taken back, or the ones of an answer that
    // ended. A subagent can work on after it, and still waits for what it asked.
    function closePermissions(o, requestId) {
      o.messages.forEach((m, i) => {
        if (m.role !== 'permission' || m.decision || (requestId ? m.requestId !== requestId : m.agent)) return;
        m.decision = 'cancelled';
        replaceMessage(i);
      });
    }

    function newChat(folder) {
      CH.open = null;
      CH.rule = '';
      closeFind();
      if (folder) { CH.newFolder = folder; localStorage.setItem(LS.folder, folder); }
      drawAll();
    }

    async function startChat(text, files) {
      const folder = CH.newFolder;
      if (!folder) { toast(tr('Choose a folder first.')); return false; }
      if (!CH.model) { drawAll(); return false; }
      try {
        const chat = await call('create', { accountId: CH.accountId, folder, model: CH.model.id, effort: CH.model.effort || null, mode: CH.mode === 'auto' && !autoOk() ? 'default' : CH.mode, engine: CH.model.engine, answers: CH.answers, rule: CH.rule });
        CH.rule = ''; // the rule belongs to this chat now
        await openChat(chatIdOf(chat));
        if (!CH.open) return false; // it could not be opened, and already said why
        await sendText(text, files);
        loadProjects();
        return true;
      } catch (e) { toast(errText(e), 5000); return false; }
    }

    // queued: the message came from the queue. "Not yet" is not a failure: the message waits in the
    // queue. A real failure pauses the queue, so nothing is sent without the user's say-so.
    async function sendText(text, files = [], queued = false) {
      const o = CH.open;
      if (!o || (!text.trim() && !files.length) || o.streaming) return false;
      const m = { id: 'local-' + Date.now(), role: 'user', text, at: Date.now(), ...(files.length ? { attachments: files } : {}) };
      o.messages.push(m);
      CH.stick = true;
      appendMessage(m);
      // The message sent now uses the latest summary, so that summary can no longer be corrected here.
      o.messages.forEach((x, i) => { if (x.editable) { x.editable = false; replaceMessage(i); } });
      o.streaming = true;
      o.status = null;
      o.streamText = '';
      drawComposer();
      refreshHead();
      let busy = false;
      try {
        const r = await call('send', { chatId: o.chat.id, text, files: files.map((f) => f.id) });
        if (r && r.notYet) { busy = true; throw new Error(r.message); }
        // Writing in a Claude Code chat makes it a Tally chat with a new id.
        if (r && r.chatId && CH.open === o && o.chat.id !== r.chatId) { o.chat.id = r.chatId; loadProjects(); }
        const q = CH.queues.get(o.chat.id);
        if (q) q.tries = 0;
        return true;
      } catch (e) {
        // Nothing was sent: the text and files go back to where they were written.
        const at = o.messages.indexOf(m);
        if (at >= 0) o.messages.splice(at, 1);
        o.streaming = false;
        if (CH.open === o && state.view === 'chat') { if (at >= 0) dropRows([at]); drawComposer(); refreshHead(); }
        const msg = errText(e);
        if (queued || busy) {
          const q = queueOf(o.chat.id);
          q.items.unshift({ text, files });
          q.tries += 1;
          if (busy && q.tries <= QUEUE_TRIES) setTimeout(() => drainQueue(o.chat.id), 1500); else { q.paused = true; toast(msg, 6000); }
          drawQueue();
          return false;
        }
        putBack(text);
        attached.giveBack(files);
        toast(msg, 6000);
        return false;
      }
    }

    // ---------- messages written while Claude answers ----------
    const QUEUE_TRIES = 40; // a minute of "not yet"
    const queueOf = (id) => { if (!CH.queues.has(id)) CH.queues.set(id, { items: [], paused: false, tries: 0 }); return CH.queues.get(id); };

    function queueText(text, files) {
      queueOf(CH.open.chat.id).items.push({ text, files });
      drawQueue();
    }

    // The next queued message goes once the answer before it has ended.
    function drainQueue(chatId) {
      const o = CH.open;
      const q = CH.queues.get(chatId);
      if (!q || !q.items.length || q.paused || !o || o.chat.id !== chatId || o.streaming || o.compacting === 'asked' || view() !== 'chat') { drawQueue(); return; }
      const next = q.items.shift();
      drawQueue();
      sendText(next.text, next.files, true);
    }

    function drawQueue() {
      const box = $('#chatQueue');
      if (!box) return;
      const o = CH.open;
      const q = o && CH.queues.get(o.chat.id);
      const items = q ? q.items : [];
      box.hidden = !items.length;
      if (!items.length) { box.innerHTML = ''; return; }
      const n = items.length;
      box.innerHTML = `<div class="cp-queue-h"><span>${q.paused ? trn(n, 'Paused · {n} message waiting', 'Paused · {n} messages waiting') : trn(n, '{n} message waiting, sent when Claude finishes', '{n} messages waiting, sent when Claude finishes')}</span>
        ${q.paused ? `<button class="px-btn px-btn--ghost" data-chat="queuego">${tr('Send now')}</button>` : ''}<button class="px-btn px-btn--ghost" data-chat="queueclear">${tr('Discard')}</button></div>`
        + items.map((it, i) => `<div class="cp-queue-i"><span>${E(String(it.text || '').replace(/\s+/g, ' ').slice(0, 140) || tr('Attached files'))}</span><button class="cp-queue-x" data-chat="queuedrop" data-i="${i}" title="${tr('Remove from the queue')}">${ICONS.x}</button></div>`).join('');
    }

    // ---------- a cold cache: ask before a long chat is written again at full price ----------
    function choiceModal({ title, text, choices, pet }) {
      return new Promise((resolve) => {
        const m = $('#modal');
        const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
        m.innerHTML = `<div class="modal ask"><tally-pet pose="peek" state="${pet}"></tally-pet><h2>${E(title)}</h2><p>${E(text)}</p>
          <div class="modal-actions"><button class="btn" data-act="mclose">${tr('Cancel')}</button>${choices.map(([k, l], i) => `<button class="btn ${i === 0 ? 'primary' : ''}" data-choice="${E(k)}">${E(l)}</button>`).reverse().join('')}</div></div>`;
        m.hidden = false;
        m.onclick = (e) => {
          if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(null); return; }
          const b = e.target.closest('[data-choice]');
          if (b) close(b.dataset.choice);
        };
      });
    }


    // ---------- export ----------
    async function exportChat() {
      const o = CH.open;
      if (!o) return;
      try {
        const r = await call('exportMarkdown', { chatId: o.chat.id });
        if (r && r.ok) toast(tr('Saved {file}', { file: String(r.file).split(/[\\/]/).pop() }));
      } catch (er) { toast(errText(er), 5000); }
    }

    // Summary rows read back from a chat keep their summary in `summary`, as the ones made now do.
    function normalizeSummaries(messages) {
      for (const m of messages) {
        if (m.role === 'summary' && m.summary == null) {
          m.summary = m.text;
          m.text = String(m.id || '').startsWith('seed-') ? tr('Carried over from another chat') : tr('Context compacted');
        }
      }
      return messages;
    }

    // Corrects the summary the next message will start from, while it is still unused.
    async function reviewSummary(id) {
      const o = CH.open;
      const i = o ? o.messages.findIndex((m) => m.id === id) : -1;
      if (i < 0 || !o.messages[i].editable) return;
      const row = o.messages[i];
      const text = await textModal({ title: tr('Review the summary'), text: tr('This is what Claude knows about the chat from now on. Fix anything it got wrong or left out: the next message starts from this text.'), value: row.summary || '', rows: 14, ok: tr('Save summary') });
      if (text == null || !text.trim()) return;
      try {
        const r = await call('editSummary', { chatId: o.chat.id, summary: text });
        row.summary = (r && r.summary) || text.trim();
        replaceMessage(i);
        toast(tr('Summary saved. Claude continues from it.'));
      } catch (er) { toast(errText(er), 6000); }
    }

    // ---------- find in this chat ----------
    function openFind() {
      const o = CH.open;
      const bar = $('#chatFind');
      if (!o || !bar || view() !== 'chat') return;
      if (bar.hidden) {
        CH.find = CH.find || { q: '', hits: [], at: -1 };
        bar.hidden = false;
        bar.innerHTML = `<label class="cp-find-box px-input">${ICONS.search}<input id="chatFindIn" placeholder="${tr('Find in this chat')}" spellcheck="false"/></label>
          <span class="cp-find-n" id="chatFindN"></span>
          <button class="px-btn px-btn--ghost cp-act" data-chat="findprev" title="${tr('Previous (Shift+Enter)')}">${ICONS.up}</button>
          <button class="px-btn px-btn--ghost cp-act" data-chat="findnext" title="${tr('Next (Enter)')}">${ICONS.down}</button>
          <button class="px-btn px-btn--ghost cp-act" data-chat="findclose" title="${tr('Close (Esc)')}">${ICONS.x}</button>`;
        $('#chatFindIn').value = CH.find.q;
      }
      $('#chatFindIn').focus();
      $('#chatFindIn').select();
      runFind($('#chatFindIn').value);
    }

    // The newest hit is shown first; the count tells how many there are.
    function runFind(q) {
      const o = CH.open;
      const f = CH.find;
      if (!o || !f) return;
      f.q = String(q || '');
      f.hits = findHits(o.messages, f.q);
      f.at = f.hits.length - 1;
      if (f.hits.length) showHit(f.hits[f.at]); else clearHighlight();
      findCount();
    }

    function goFind(step) {
      const f = CH.find;
      if (!f || !f.hits.length) return;
      f.at = (f.at + step + f.hits.length) % f.hits.length;
      showHit(f.hits[f.at]);
      findCount();
    }

    function showHit(i) {
      const o = CH.open;
      while (o.from > i) drawOlder(); // the rows above the ones on screen are drawn on demand
      const row = rowOf(hostOf(o.messages, i));
      CH.stick = false; // the view stays on the hit, even when an answer arrives
      if (row) row.scrollIntoView({ block: 'center' });
      highlightIn(row, CH.find.q);
    }

    function highlightIn(row, q) {
      clearHighlight();
      if (!row || !q || !window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return;
      const needle = q.toLowerCase();
      const ranges = [];
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const s = n.data.toLowerCase();
        for (let k = s.indexOf(needle); k >= 0; k = s.indexOf(needle, k + needle.length)) {
          const r = document.createRange();
          r.setStart(n, k);
          r.setEnd(n, k + needle.length);
          ranges.push(r);
        }
      }
      if (ranges.length) CSS.highlights.set('chat-find', new Highlight(...ranges));
    }

    function clearHighlight() {
      if (window.CSS && CSS.highlights) CSS.highlights.delete('chat-find');
    }

    function findCount() {
      const n = $('#chatFindN');
      const f = CH.find;
      if (!n || !f) return;
      n.textContent = f.hits.length ? tr('{n} of {total}', { n: f.at + 1, total: f.hits.length }) : (f.q ? tr('No matches') : '');
    }

    function closeFind() {
      const bar = $('#chatFind');
      clearHighlight();
      CH.find = null;
      if (bar) { bar.hidden = true; bar.innerHTML = ''; }
    }

    function putBack(text) {
      const t = $('#chatInput');
      if (t) setDraft(text + (t.value.trim() ? '\n' + t.value : ''));
    }

    // Shows a chat as it was before an edit that did not go through, with the new text ready
    // to send again.
    async function undoEdit(id, edit) {
      await openChat(id);
      const o = CH.open;
      if (!edit || !o || o.chat.id !== id) return;
      const at = o.messages.findIndex((m) => m.id === edit.id);
      while (at >= 0 && o.from > at) drawOlder();
      const row = at >= 0 && rowOf(at);
      if (!row) { putBack(edit.text); return; }
      openEdit(row, edit.text);
      row.scrollIntoView({ block: 'center' });
    }

    // Inline rename, in the header or in the list. Enter saves, Esc cancels, empty restores.
    function startRename(id) {
      if (!id || CH.renaming) return;
      const inHead = !!(CH.open && CH.open.chat.id === id && $('#chatTitleRow'));
      const host = inHead ? $('#chatTitleRow') : document.querySelector(`#chatSideList .cr[data-row="${CSS.escape(id)}"]`);
      if (!host) return;
      const current = inHead ? CH.open.chat.title : ((CH.projects || []).flatMap((p) => p.chats || []).find((c) => c.id === id) || {}).title;
      CH.renaming = id;
      const restore = host.innerHTML;
      host.innerHTML = `<div class="cr-rename"><input class="px-input" maxlength="120" aria-label="${tr('Chat title')}"/></div>`;
      const input = host.querySelector('input');
      input.value = current || '';
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const title = cleanTitle(input.value);
        if (save && title && title !== current) {
          try {
            const saved = await call('rename', { chatId: id, title });
            // Renaming a Claude Code chat makes it a Tally chat with a new id.
            if (CH.open && (CH.open.chat.id === id || (saved && CH.open.chat.id === saved.id))) CH.open.chat.title = title;
            for (const p of CH.projects || []) for (const c of p.chats || []) if (c.id === id) c.title = title;
          } catch (er) { toast(errText(er) || tr('This chat cannot be renamed.')); }
        }
        CH.renaming = null;
        host.innerHTML = restore;
        const h = $('#chatHead');
        if (h) h._html = null;
        const l = $('#chatSideList');
        if (l) l._html = null;
        refreshHead();
        drawSide();
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('click', (e) => e.stopPropagation());
    }

    // ---------- engine events ----------
    function onEvent(ev) {
      if (!ev || !ev.chatId) return;
      const o = CH.open;
      if (ev.type === 'adopted') {
        if (o && o.chat.id === ev.chatId && ev.newChatId) { o.chat.id = ev.newChatId; tellOnScreen(); }
        loadProjects();
        return;
      }
      // The chat is being read again: what happens meanwhile is shown on top of that.
      if (CH.reopening && CH.reopening.id === ev.chatId) { CH.reopening.then.push(ev); return; }
      const here = o && o.chat.id === ev.chatId && state.view === 'chat';
      if (!o || o.chat.id !== ev.chatId) {
        if (ev.type === 'done' || ev.type === 'compacted' || ev.type === 'title') loadProjects();
        return;
      }
      switch (ev.type) {
        case 'delta':
          if (!o.streaming) { o.streaming = true; if (here) { drawComposer(); refreshSubs(); } }
          o.streamText += ev.text || '';
          if (here) nextPaint(o);
          break;
        case 'status':
          o.status = ev;
          if (here) drawStatus();
          break;
        case 'model':
          Object.assign(o.chat, { model: ev.model, effort: ev.effort, applied: ev.applied });
          if (here) { refreshHead(); refreshChips(); }
          break;
        case 'account':
          o.chat.accountId = ev.accountId;
          break;
        case 'mode':
          o.chat.mode = ev.mode;
          if (here) refreshChips();
          break;
        case 'notice': {
          const n = { id: 'note-' + Date.now(), role: 'notice', text: ev.text };
          o.messages.push(n);
          if (here) appendMessage(n);
          break;
        }
        case 'tool': {
          const r = applyTool(o.messages, ev);
          if (here) { if (r.added) appendMessage(o.messages[r.index]); else replaceMessage(r.index); }
          break;
        }
        case 'message': {
          const msg = ev.message || {};
          if (msg.role === 'user') {
            const local = localRow(o.messages, msg);
            if (local) { Object.assign(local, msg); if (here) replaceMessage(o.messages.indexOf(local)); break; }
          }
          const known = msg.id && o.messages.some((x) => x.id === msg.id);
          if (msg.text) endStream(!known);
          const r = upsertMessage(o.messages, msg);
          if (here) { dropRows(r.gone); if (r.added) appendMessage(msg); else replaceMessage(r.index); }
          break;
        }
        case 'usage':
          o.usage = { input: ev.input, cacheRead: ev.cacheRead, cacheWrite: ev.cacheWrite, output: ev.output, contextTokens: ev.contextTokens, budget: ev.budget };
          if (ev.budget) o.context = { ...(o.context || {}), budget: ev.budget, tokens: ev.contextTokens };
          o.cachedFor = cachedFor(o);
          if (here) refreshMeter();
          break;
        case 'subagents':
          o.subagents = ev.subagents || [];
          if (here) refreshSubs();
          break;
        case 'permission': {
          const p = permMessage(ev);
          o.messages.push(p);
          if (here) { appendMessage(p); drawStatus(); }
          break;
        }
        case 'permission-cancel':
          closePermissions(o, ev.requestId);
          if (here) drawStatus();
          break;
        // Also when it was answered in a notification.
        case 'permission-answered': {
          const p = o.messages.find((m) => m.role === 'permission' && m.requestId === ev.requestId);
          if (!p || p.decision) break;
          p.decision = ev.allow ? 'allow' : 'deny';
          if (here) { replaceMessage(o.messages.indexOf(p)); drawStatus(); }
          break;
        }
        case 'compacting': {
          o.compacting = ev.on ? (ev.auto ? 'auto' : 'asked') : null;
          if (here) { drawStatus(); refreshHead(); }
          const q = CH.queues.get(o.chat.id);
          if (q && q.items.length && ev.failed) q.paused = true;
          if (!ev.on) drainQueue(o.chat.id);
          break;
        }
        case 'compacted': {
          const before = meterView(o.usage, o.context).ctx;
          const after = Math.round(String(ev.summary || '').length / 4);
          // editable: the next message starts from this summary, so it can be checked first.
          const d = { id: 'sum-' + Date.now(), role: 'summary', text: tr('Context compacted: {before} → {after}', { before: tokens(before), after: tokens(after) }), summary: ev.summary || '', before, after, editable: true };
          o.messages.push(d);
          o.usage = null;
          o.context = { ...(o.context || {}), tokens: after };
          if (ev.newSessionId) o.chat.sessionId = ev.newSessionId;
          if (here) { appendMessage(d); refreshMeter(); }
          loadProjects();
          break;
        }
        // An edit was accepted, but Claude Code closed before saving it, so it was undone.
        case 'restored': {
          const again = CH.reopening = { id: ev.chatId, then: o.messages.filter((m, i) => m.role === 'error' && i === o.messages.length - 1).map((m) => ({ chatId: ev.chatId, type: 'error', message: m.text })) };
          undoEdit(ev.chatId, o.edit).finally(() => { CH.reopening = null; again.then.forEach(onEvent); });
          break;
        }
        case 'done': {
          o.edit = null;
          if (o.streamText) { const msg = { id: 'local-ai-' + Date.now(), role: 'assistant', text: o.streamText }; endStream(true); o.messages.push(msg); if (here) appendMessage(msg); }
          o.streaming = false;
          closePermissions(o);
          if (here) replaceMessage(o.messages.length - 1); // nothing is running any more
          if (ev.stopped) { const n = { id: 'note-' + Date.now(), role: 'notice', text: tr('Stopped##subagent') }; o.messages.push(n); if (here) appendMessage(n); }
          // Stopping keeps the queue for the user to send; a finished answer sends the next one.
          const q = CH.queues.get(o.chat.id);
          if (q && q.items.length && ev.stopped) q.paused = true;
          if (here) { drawComposer(); refreshHead(); if (!ev.stopped) petPlays('done'); }
          loadProjects();
          if (!ev.stopped) drainQueue(o.chat.id); // waits for the chat page if another page is open
          break;
        }
        case 'error': {
          endStream();
          o.streaming = false;
          closePermissions(o);
          if (here) replaceMessage(o.messages.length - 1);
          const er = { id: 'err-' + Date.now(), role: 'error', text: ev.message || tr('Something went wrong.') };
          o.messages.push(er);
          // A failed answer pauses the queue: the messages wait until the user sends them.
          const q = CH.queues.get(o.chat.id);
          if (q && q.items.length) q.paused = true;
          if (here) { appendMessage(er); drawComposer(); refreshHead(); }
          break;
        }
        case 'title':
          o.chat.title = ev.title;
          if (here) refreshHead();
          loadProjects();
          break;
      }
    }

    // ---------- menus (account, model, folder) ----------
    function closeMenu() {
      const m = document.querySelector('#chatRoot .cp-menu:not(.is-out)');
      if (!m) return;
      if (m.contains(document.activeElement)) $('#chatInput').focus(); // on with the message
      m.classList.add('is-out');
      setTimeout(() => m.remove(), 130);
    }

    // Puts a popup under its anchor, or above it when there is no room, inside the chat page.
    function placeMenu(menu, anchor, root, minWidth) {
      const r = anchor.getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      menu.style.minWidth = Math.max(minWidth, r.width) + 'px';
      const { width, height: mh } = menu.getBoundingClientRect(); // its texts can make it wider
      menu.style.left = Math.max(8, Math.min(r.left - rr.left, rr.width - width - 8)) + 'px';
      menu.style.top = (r.bottom - rr.top + 6) + 'px';
      if (r.bottom + mh + 8 > window.innerHeight) { menu.style.top = Math.max(8, r.top - rr.top - mh - 6) + 'px'; menu.classList.add('is-up'); }
    }

    function openMenu(anchor, items, heading) {
      closeMenu();
      const root = $('#chatRoot');
      if (!root || !anchor) return;
      const menu = document.createElement('div');
      menu.className = 'cp-menu px-menu px-scroll';
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', heading || '');
      menu.innerHTML = (heading ? `<div class="cp-menu-h">${E(heading)}</div>` : '') + items.map((it, i) => (it.divider ? '<div class="px-divider"></div>'
        : `<button role="menuitem" class="cp-menu-i ${it.active ? 'is-active' : ''} ${it.disabled ? 'is-disabled' : ''}" data-mi="${i}" ${it.disabled ? 'disabled' : ''}>
          ${it.icon || ''}<span class="cp-menu-l"><b>${E(it.label)}</b>${it.sub ? `<span>${E(it.sub)}</span>` : ''}</span>${it.tag ? `<em>${E(it.tag)}</em>` : ''}</button>`)).join('');
      root.appendChild(menu);
      placeMenu(menu, anchor, root, 240);
      // The arrows go through it, from the choice in use; Esc closes it (closeMenu).
      const rows = [...menu.querySelectorAll('.cp-menu-i:not(:disabled)')];
      const at = rows.findIndex((b) => b.classList.contains('is-active'));
      if (rows.length) rows[Math.max(0, at)].focus();
      menu.addEventListener('keydown', (e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (!step || !rows.length) return;
        e.preventDefault();
        rows[(rows.indexOf(document.activeElement) + step + rows.length) % rows.length].focus();
      });
      menu.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mi]');
        if (!b) return;
        e.stopPropagation();
        closeMenu();
        const it = items[Number(b.dataset.mi)];
        if (it && it.run) it.run();
      });
    }

    function accountMenu(anchor) {
      const list = CH.accounts || [];
      if (!list.length) { toast(tr('No accounts yet. Add one from the sidebar.')); return; }
      openMenu(anchor, list.map((a) => {
        const s = sessionPct(a.id);
        return {
          icon: tile(a, 28),
          label: a.label,
          sub: a.status === 'signed_out' ? tr('Not signed in') : [a.plan, s == null ? '' : tr('{pct}% session', { pct: s })].filter(Boolean).join(' · '),
          active: a.id === CH.accountId,
          disabled: a.status === 'signed_out',
          run: () => chooseAccount(a.id),
        };
      }), tr('Claude Code accounts'));
    }

    function modelMenu(anchor) {
      const models = CH.models || [];
      if (!models.length) { toast(tr('No models yet.')); return; }
      const cur = active().key;
      // A chat stays on the engine it started with.
      const list = CH.open ? models.filter((m) => m.engine === (CH.open.chat.engine || 'cli')) : models;
      const item = (m) => ({
        icon: ICONS.robot,
        label: m.label || m.id,
        sub: modelAbout(m.description) || m.id,
        active: m.key === cur,
        disabled: !!m.disabled,
        tag: CH.suggestion && CH.suggestion.key === m.key ? tr('Suggested') : m.isDefault ? tr('Default') : '',
        run: () => chooseModel(m.key),
      });
      const own = list.filter((m) => m.engine !== 'api').map(item);
      const viaKey = list.filter((m) => m.engine === 'api').map(item);
      openMenu(anchor, [...own, ...(own.length && viaKey.length ? [{ divider: true }] : []), ...viaKey], CH.open ? tr('Model for this chat') : tr('Model for new chats'));
    }

    function effortMenu(anchor) {
      const a = active();
      if (!a.efforts.length) return;
      openMenu(anchor, [
        { icon: ICONS.gauge, label: tr('Default'), sub: !a.effort && a.applied ? tr("The model's own default: {level}", { level: EFFORT_LABEL[a.applied] || a.applied }) : tr("The model's own default"), active: !a.effort, run: () => chooseEffort(null) },
        { divider: true },
        ...a.efforts.map((e) => ({ icon: ICONS.gauge, label: EFFORT_LABEL[e] || e, sub: EFFORT_HINT[e] || '', active: a.effort === e, run: () => chooseEffort(e) })),
      ], tr('Effort for {model}', { model: a.label }));
    }
    const EFFORT_HINT = { get low() { return tr('Fastest, uses the fewest tokens'); }, get medium() { return tr('Balanced: quick, and good for most work'); }, get high() { return tr('Slower: thinks more on hard tasks'); }, get xhigh() { return tr('Slower still: for long coding work'); }, get max() { return tr('The slowest, uses the most tokens: only for the hardest problems'); } };

    function folderMenu(anchor) {
      const folders = (CH.projects || []).map((p) => p.folder);
      openMenu(anchor, [
        ...folders.map((f) => ({ icon: ICONS.folder, label: folderName(f), sub: f, active: f === CH.newFolder, run: () => newChat(f) })),
        ...(folders.length ? [{ divider: true }] : []),
        { icon: ICONS.plus, label: tr('Another folder…'), run: pickFolder },
      ], tr('Folder'));
    }

    async function pickFolder() {
      const p = await tally.pickWorkDir();
      if (p) newChat(p);
    }

    // ---------- clicks, keys, input ----------
    document.addEventListener('click', async (e) => {
      // A click on the subagents chip closes its panel when it is open, and opens it when not.
      const subsWasOpen = !!document.querySelector('#chatRoot .cp-subs-panel:not(.is-out)');
      if (!e.target.closest('.cp-menu')) closeMenu();
      const cr = e.target.closest('[data-cr]');
      if (cr && cr.closest('#chatRoot')) { e.stopPropagation(); onRenderAction(cr); return; }
      const b = e.target.closest('[data-chat]');
      if (!b || !b.closest('#chatRoot')) return;
      e.stopPropagation();
      const o = CH.open;
      switch (b.dataset.chat) {
        case 'acctmenu': accountMenu(b); break;
        case 'subs': if (!subsWasOpen) openSubs(b); break;
        case 'pet': petTalks(); break;
        case 'modelmenu': modelMenu(b); break;
        case 'effortmenu': effortMenu(b); break;
        case 'modemenu': modeMenu(b); break;
        case 'reloadmodels': loadModels().then(drawAll); drawAll(); break;
        case 'foldermenu': folderMenu(b); break;
        case 'account': chooseAccount(b.dataset.id); break;
        case 'model':
          // "Use it" on a suggestion takes its effort too, when the model has that level.
          chooseModel(b.dataset.id).then(() => { if (b.dataset.effort) return chooseEffort(b.dataset.effort); });
          break;
        case 'find': openFind(); break;
        case 'export': exportChat(); break;
        case 'answersmenu': answersMenu(b); break;
        case 'findprev': goFind(-1); break;
        case 'findnext': goFind(1); break;
        case 'findclose': closeFind(); { const t = $('#chatInput'); if (t) t.focus(); } break;
        case 'queuego': {
          const q = o && CH.queues.get(o.chat.id);
          if (q) { q.paused = false; q.tries = 0; drainQueue(o.chat.id); }
          drawQueue();
          break;
        }
        case 'queueclear': { const q = o && CH.queues.get(o.chat.id); if (q) q.items = []; drawQueue(); break; }
        case 'queuedrop': { const q = o && CH.queues.get(o.chat.id); if (q) q.items.splice(Number(b.dataset.i), 1); drawQueue(); break; }
        case 'fold': {
          const f = b.dataset.folder;
          if (!CH.collapsed.delete(f)) CH.collapsed.add(f);
          localStorage.setItem(LS.collapsed, JSON.stringify([...CH.collapsed]));
          b.closest('.cf').classList.toggle('shut', CH.collapsed.has(f));
          $('#chatSideList')._html = null;
          break;
        }
        case 'openchat': if (!CH.renaming && e.detail < 2) openChat(b.dataset.id); break;
        case 'new': newChat((o && o.chat.folder) || CH.newFolder); break;
        case 'newin': newChat(b.dataset.folder); break;
        case 'newother': pickFolder(); break;
        case 'jump': CH.stick = true; scrollDown(true, true); break;
        case 'send': submit(); break;
        case 'stop': if (o) { try { await call('stop', o.chat.id); } catch (er) { toast(errText(er)); } } break;
        case 'compact': compactNow(); break;
        case 'fresh': if (o) newChat(o.chat.folder); break;
        case 'renamehead': if (o && e.detail >= 2) startRename(o.chat.id); break;
        case 'renamepen': if (o) startRename(o.chat.id); break;
        case 'renamerow': startRename(b.dataset.id); break;
        case 'copypath':
          if (o && o.chat.folder) { try { await navigator.clipboard.writeText(o.chat.folder); toast(tr('Folder path copied')); } catch { toast(o.chat.folder, 5000); } }
          break;
        case 'remove': {
          const c = (CH.projects || []).flatMap((p) => p.chats || []).find((x) => x.id === b.dataset.id) || {};
          const name = { chat: Fmt.chatTitle(c) };
          const sure = { title: tr('Delete this chat?'), ok: tr('Delete'), danger: true,
            text: c.engine === 'api' ? tr('“{chat}” leaves Tally. Its messages are deleted from this computer.', name) : tr('“{chat}” leaves Tally. What Claude Code keeps in its own history is not deleted.', name) };
          if (!await askUser(sure)) break;
          try {
            await call('remove', b.dataset.id);
            if (CH.open && CH.open.chat.id === b.dataset.id) newChat(CH.open.chat.folder);
            loadProjects();
          } catch (er) { toast(errText(er)); }
          break;
        }
        case 'memory': { const br = brain(); if (br && typeof br.openMemory === 'function') br.openMemory(o ? o.chat.folder : CH.newFolder); break; }
      }
    });

    // Double-click a chat in the list to rename it.
    document.addEventListener('dblclick', (e) => {
      const row = e.target.closest('#chatSideList .cr');
      if (row && !e.target.closest('.cr-acts')) { e.preventDefault(); startRename(row.dataset.row); }
    });

    // Actions on rendered messages (copy, branch, allow, deny, toggle, retry).
    async function onRenderAction(el) {
      const o = CH.open;
      const act = el.dataset.cr;
      // ChatRender handles some actions itself (copy, toggle); doing them here too would
      // copy twice or open and close a box in the same click.
      const R = render();
      if (R && (Array.isArray(R.HANDLED_ACTIONS) ? R.HANDLED_ACTIONS.includes(act) : (act === 'copy' && R.handlesCopy))) return;
      if (act === 'copy') {
        const row = el.closest('.cm-row');
        const src = row && row.querySelector('pre code, .cm-body');
        const text = el.dataset.copy || (src ? src.innerText : '');
        try { await navigator.clipboard.writeText(text); toast(tr('Copied')); } catch { toast(tr('Could not copy.')); }
        return;
      }
      if (act === 'toggle') { const box = el.closest('[data-cr-box]') || el.parentElement; if (box) box.classList.toggle('is-open'); return; }
      if (!o) return;
      if (act === 'allow' || act === 'deny' || act === 'allowchat') {
        const allow = act !== 'deny';
        const always = act === 'allowchat'; // this tool, for the rest of this chat only
        const p = o.messages.find((x) => x.role === 'permission' && x.requestId === el.dataset.req);
        let ok = false;
        try { ok = await call('permission', { chatId: o.chat.id, requestId: el.dataset.req, allow, always }); } catch (er) { toast(errText(er)); }
        const applied = ok !== false && allow;
        if (p) { p.decision = ok === false ? 'cancelled' : allow ? 'allow' : 'deny'; p.always = always && applied; replaceMessage(o.messages.indexOf(p)); }
        if (always && applied && p) {
          o.chat.allowed = [...new Set([...(o.chat.allowed || []), p.tool])];
          toast(tr('{tool} runs without asking in this chat. Take it back from the mode menu.', { tool: p.tool }), 5000);
        }
        drawStatus();
        return;
      }
      if (act === 'editsummary') { reviewSummary(el.dataset.id); return; }
      if (act === 'image') { openPic(el); return; }
      if (act === 'expand') { expand(el); return; }
      if (act === 'openfile' || act === 'showfile') {
        const ok = await call('openFile', { file: el.dataset.path, line: Number(el.dataset.line) || 0, folder: act === 'showfile' }).catch(() => false);
        if (!ok) toast(tr('That file is not there any more.'));
        return;
      }
      if (act === 'copypath') { try { await navigator.clipboard.writeText(el.dataset.path); toast(tr('Path copied')); } catch { toast(el.dataset.path, 5000); } return; }
      if (act === 'edit') { startEdit(el); return; }
      if (act === 'editcancel') { cancelEdit(); return; }
      if (act === 'editsend') { sendEdit(); return; }
      if (act === 'retry') {
        const last = [...o.messages].reverse().find((x) => x.role === 'user');
        const files = (last && last.sent) || [];
        // Files of an edited message or a chat that was opened again are only shown.
        if (last && !files.length && [...(last.images || []), ...(last.attachments || [])].length) { toast(tr('Attach the files again to retry.'), 4000); return; }
        if (last && !o.streaming) sendText(last.text, files);
        return;
      }
      if (act === 'branch') {
        const text = await textModal({ title: tr('Branch from here'), text: tr('Opens a new chat seeded with a short summary and this message, so the rest of the history is not re-read.'), placeholder: tr('What do you want to ask?'), ok: tr('Branch') });
        if (text == null || !text.trim()) return;
        try {
          const r = await call('branch', { chatId: o.chat.id, messageId: el.dataset.id, text });
          loadProjects();
          const id = chatIdOf(r);
          if (id) openChat(id);
        } catch (er) { toast(errText(er), 5000); }
      }
    }

    // ---------- editing a sent message ----------
    function startEdit(el) {
      const row = el.closest('.cm-row');
      if (row) openEdit(row);
    }

    function openEdit(row, text) {
      cancelEdit();
      const m = CH.open.messages[Number(row.dataset.i)];
      if (!m) return;
      const main_ = row.querySelector('.cr-main');
      const box = document.createElement('div');
      box.className = 'cr-edit';
      box._own = true;
      box.innerHTML = `<textarea aria-label="${tr('Edit message')}"></textarea><div class="cr-edit-bar"><span>${tr('The chat continues from here. Files already changed stay as they are.')}</span>
        <button type="button" class="px-btn px-btn--ghost" data-cr="editcancel">${tr('Cancel')}</button><button type="button" class="px-btn px-btn--primary" data-cr="editsend">${tr('Send')}</button></div>`;
      main_.appendChild(box);
      row.classList.add('is-editing');
      CH.editing = { id: m.id, row, box };
      const t = box.querySelector('textarea');
      t.value = text == null ? m.text : text;
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
      t.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendEdit(); }
      });
    }

    function cancelEdit() {
      if (!CH.editing) return;
      CH.editing.row.classList.remove('is-editing');
      CH.editing.box.remove();
      CH.editing = null;
    }

    async function sendEdit() {
      const o = CH.open;
      const ed = CH.editing;
      if (!o || !ed) return;
      const text = ed.box.querySelector('textarea').value;
      if (!text.trim()) return;
      if (o.streaming) {
        // Editing while Claude answers stops that answer first.
        try { await call('stop', o.chat.id); } catch { /* it may have just finished */ }
        for (let i = 0; i < 60 && o.streaming; i++) await new Promise((r) => { setTimeout(r, 100); });
        if (CH.open !== o) return;
        if (o.streaming) { toast(tr('Claude is still stopping. Try again in a moment.')); return; }
      }
      const at = o.messages.findIndex((m) => m.id === ed.id);
      if (at < 0) { cancelEdit(); return; }
      const old = o.messages[at];
      cancelEdit();
      o.messages.length = at;
      o.from = Math.min(o.from, at);
      document.querySelectorAll('#chatMsgs .cm-row').forEach((r) => { if (Number(r.dataset.i) >= at) r.remove(); });
      const m = { id: 'local-' + Date.now(), role: 'user', text, at: Date.now(), images: old.images, attachments: old.attachments };
      o.messages.push(m);
      Object.assign(o, { streaming: true, status: null, streamText: '', usage: null, edit: { id: old.id, text } });
      CH.stick = true;
      appendMessage(m);
      drawComposer();
      try {
        const r = await call('edit', { chatId: o.chat.id, messageId: old.id, text });
        if (r && r.chatId && CH.open === o) o.chat.id = r.chatId;
      } catch (er) {
        toast(errText(er), 5000);
        if (CH.open === o) await undoEdit(o.chat.id, o.edit); else putBack(text);
      }
    }

    function textModal({ title, text, placeholder, value = '', rows = 4, ok = tr('Save') }) {
      return new Promise((resolve) => {
        const m = $('#modal');
        const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
        m.innerHTML = `<div class="modal"><h2>${E(title)}</h2>${text ? `<p>${E(text)}</p>` : ''}
          <div class="field"><textarea class="input" id="chatModalIn" rows="${Number(rows) || 4}" placeholder="${E(placeholder || '')}">${E(value)}</textarea></div>
          <div class="modal-actions"><button class="btn" data-act="mclose">${tr('Cancel')}</button><button class="btn primary" id="fgo">${E(ok)}</button></div></div>`;
        m.hidden = false;
        const input = $('#chatModalIn');
        input.focus();
        m.onclick = (e) => {
          if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(null); return; }
          if (e.target.closest('#fgo')) close(input.value);
        };
      });
    }

    async function submit() {
      const t = $('#chatInput');
      const text = t ? t.value : '';
      if (!text.trim() && !attached.count()) return;
      const v = view();
      if (v !== 'chat' && v !== 'new') return;
      if (ownCommand(text)) return;
      const wait = attached.blocked();
      if (wait) { toast(wait, 5000); return; }
      // Written while Claude answers, or while the chat is compacted because the user asked for it:
      // it waits its turn, in order. A compaction that Tally began by itself stops for a message.
      if (v === 'chat' && CH.open && (CH.open.streaming || CH.open.compacting === 'asked')) {
        const files = attached.take();
        setDraft('');
        queueText(text, files);
        return;
      }
      if (v === 'chat' && CH.open) {
        const cache = cacheNow(CH.open);
        if (cache && cache.cold && !cache.moved) {
          const choice = await choiceModal({
            pet: 'sleep',
            title: tr('This chat has gone cold'),
            text: tr('Your last message was {ago} ago, and Claude only keeps a chat in its cache for {lasts}. This message writes its {n} tokens again, which costs much more than reading them from there. Compact first to send a much smaller context, then review the summary before you send.',
              { ago: idleText(cache.idle), lasts: cache.minutes === 60 ? tr('an hour') : tr('{n} minutes', { n: cache.minutes }), n: tokens(cache.tokens) }),
            choices: [['compact', tr('Compact first')], ['send', tr('Send anyway')]],
          });
          if (!choice) return; // the text stays in the box
          if (choice === 'compact') { if (await compactNow()) toast(tr('Compacted. Check the summary, then send your message.'), 5000); return; }
        }
      }
      const files = attached.take();
      setDraft('');
      if (v === 'new') {
        const ok = await startChat(text, files);
        if (!ok) { attached.giveBack(files); setDraft(text); }
      } else sendText(text, files);
    }

    document.addEventListener('input', (e) => {
      if (e.target.id === 'chatSearch') { CH.query = e.target.value; drawSide(); }
      if (e.target.id === 'chatInput') { complete.update(); updateEstimate(); if (view() === 'new') suggest(e.target.value); }
      if (e.target.id === 'chatFindIn') runFind(e.target.value);
    });

    document.addEventListener('keydown', (e) => {
      if (!$('#chatRoot') || state.view !== 'chat') return;
      if (complete.key(e)) { e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 'f' && CH.open) { e.preventDefault(); openFind(); return; }
      if (e.target.id === 'chatFindIn') {
        if (e.key === 'Enter') { e.preventDefault(); goFind(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') { e.preventDefault(); closeFind(); const t = $('#chatInput'); if (t) t.focus(); }
        return;
      }
      if (e.key === 'Escape') closeMenu();
      if (e.key === 'F2' && CH.open && !e.target.closest('input, textarea')) { e.preventDefault(); startRename(CH.open.chat.id); return; }
      if (e.target.id !== 'chatInput' || e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      submit();
    });

    // ---------- view hook ----------
    let started = false;
    TallyExt.views.chat = (full) => {
      if (!started) {
        started = true;
        const a = api();
        if (a && typeof a.onEvent === 'function') a.onEvent(onEvent);
        call('editor').then((name) => { CH.editor = name; }).catch(() => {}); // without one, a file can still be shown in its folder
        draw(true);
        CH.loading = loadAccounts();
        return;
      }
      if (full || !$('#chatRoot')) {
        draw(true);
        if (CH.accountId && !CH.projects) loadProjects();
        if (CH.open) drainQueue(CH.open.chat.id); // messages that waited while another page was open
        return;
      }
      // Live account updates (usage %) only touch the account chip and Tally; the conversation is left alone.
      const acct = $('#chatAcct');
      if (acct) setHTML(acct, acctChip());
      drawStatus();
    };
    // For the command palette (palette.js), from any page.
    TallyExt.chat = {
      show: showChat,
      folder: () => folderName(chatFolder()),
      async start(folder) {
        if (state.view !== 'chat') go('chat');
        await CH.loading;
        newChat(folder || chatFolder());
      },
      // What can be done with the chat on screen.
      actions: () => (state.view === 'chat' && CH.open ? Object.entries(OWN).filter(([name, c]) => name !== 'clear' && c.ready()).map(([name, c]) => ({ name, about: c.about, run: c.run })) : []),
    };
    // Lets chatMock.js (dev only) attach its events after loading.
    window.__chatOnEvent = onEvent;

    // "Open in Chat" from the waste report: find the account that has this chat, then open it.
    window.addEventListener('tally-chat-open', async (e) => {
      const sid = e.detail && e.detail.sessionId;
      if (!sid || !api()) return;
      try {
        if (!await showChat('cc:' + sid)) toast(tr('That chat was not found in your linked accounts.'));
      } catch (er) { toast(errText(er) || tr('Could not open that chat.')); }
    });
    // A click on a notification.
    if (api() && api().onShow) api().onShow((id) => showChat(id).catch((er) => toast(errText(er), 5000)));
  })();
}
