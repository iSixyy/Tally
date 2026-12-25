'use strict';
/* global Attach, state, $, E, main, ANIM, setHTML, toast, ICONS, TallyExt, fillTimes, tally, tipHtml, tipAttr */
// Chat page: pick an account and a model, browse chats in project folders, and talk to the
// model with a live re-read meter. Talks only to `window.tally.chat` (the chat engine);
// every call is guarded so the page still explains itself when the engine is missing.
// Shared helpers from app.js (state, $, E, setHTML, toast, ICONS, TallyExt, go, ANIM) are
// globals of the page.

// ---------- pure helpers (unit-tested) ----------
const ChatUI = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function tokens(n) {
    n = Number(n) || 0;
    if (n >= 999.5e3) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(n));
  }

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
        { key: 'new', label: 'New', value: input, pct: part(input) },
        { key: 'reread', label: 'Re-read', value: cacheRead, pct: part(cacheRead) },
        { key: 'write', label: 'Cache write', value: cacheWrite, pct: part(cacheWrite) },
        { key: 'output', label: 'Output', value: output, pct: part(output) },
      ],
    };
  }

  // Folders with their chats, newest first, filtered by a search on titles and folder names.
  function groupProjects(projects, query) {
    const q = String(query || '').trim().toLowerCase();
    return (projects || [])
      .map((p) => {
        const name = p.name || String(p.folder || '').split(/[\\/]/).filter(Boolean).pop() || p.folder || 'Folder';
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
  // message again as it grows. Tool rows shown on their own move into it.
  function upsertMessage(messages, msg) {
    const ids = new Set((msg.tools || []).map((t) => t.id).filter(Boolean));
    let removed = false;
    for (let i = messages.length - 1; i >= 0 && ids.size; i--) {
      const m = messages[i];
      if (m.role === 'tool' && m.tools && m.tools[0] && ids.has(m.tools[0].id)) { messages.splice(i, 1); removed = true; }
    }
    const at = msg.id ? messages.findIndex((m) => m.id === msg.id) : -1;
    if (at >= 0) { messages[at] = msg; return { index: at, added: false, removed }; }
    messages.push(msg);
    return { index: messages.length - 1, added: true, removed };
  }

  const EFFORT_LABEL = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

  // "claude-sonnet-5-5" -> "Sonnet 5.5", for models that are not in the account's list.
  function prettyModel(id) {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(String(id || ''));
    return m ? m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2] + (m[3] ? '.' + m[3] : '') : String(id || '');
  }

  // One line about what Claude is doing, from a status event.
  function statusText(ev) {
    switch (ev && ev.state) {
      case 'requesting': return 'Waiting for Claude…';
      case 'thinking': return 'Thinking…';
      case 'writing': return 'Writing…';
      case 'tool': return `Using ${ev.tool || 'a tool'}…`;
      case 'compacting': return 'Claude Code is compacting its context…';
      case 'retrying': return `Claude is busy, retrying${ev.attempt ? ` (${ev.attempt}${ev.max ? ' of ' + ev.max : ''})` : ''}…`;
      default: return 'Starting Claude Code…';
    }
  }

  // Applies a tool event to the message list: completes a pending call or adds a new one.
  function applyTool(messages, ev) {
    const list = messages;
    if (ev.id) {
      for (let i = list.length - 1; i >= 0; i--) {
        const t = (list[i].tools || []).find((x) => x.id === ev.id);
        if (!t) continue;
        if (ev.output != null) Object.assign(t, { output: ev.output, truncated: !!ev.truncated, error: !!ev.error });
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
    list.push({ id: 'tool-' + list.length + '-' + Date.now(), role: 'tool', text: '', tools: [{ id: ev.id, name: ev.name, input: ev.input, output: ev.output == null ? null : ev.output, truncated: !!ev.truncated, error: !!ev.error }] });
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

  return { esc, tokens, md, meter, groupProjects, applyTool, upsertMessage, prettyModel, statusText, EFFORT_LABEL, chatIdOf, meterView, estimateTokens, cleanTitle };
})();


// ---------- page (browser only) ----------
// One section with two panes that never change shape: history on the left, the
// conversation on the right. Picking an account, a model or a folder happens in place
// (menus and a welcome card inside the right pane), never on a separate screen.
if (typeof document !== 'undefined' && typeof TallyExt !== 'undefined') {
  (() => {
    const { md, groupProjects, applyTool, upsertMessage, prettyModel, statusText, EFFORT_LABEL, chatIdOf, tokens, meterView, estimateTokens, cleanTitle } = ChatUI;
    // window.__chatMock only exists when a developer loads chatMock.js by hand.
    const api = () => window.__chatMock || (window.tally && window.tally.chat) || null;
    const brain = () => (window.tally && window.tally.brain) || null;
    const render = () => (window.ChatRender && typeof window.ChatRender.message === 'function' ? window.ChatRender : null);
    const LS = { account: 'tally.chat.account', model: 'tally.chat.model', collapsed: 'tally.chat.collapsed', folder: 'tally.chat.folder' };

    const CH = {
      accounts: null,
      accountId: localStorage.getItem(LS.account) || null,
      models: null,
      modelsError: null,
      model: (() => { try { return JSON.parse(localStorage.getItem(LS.model) || 'null'); } catch { return null; } })(), // default for new chats: { id, key, label, engine, effort }
      projects: null,
      query: '',
      collapsed: new Set((() => { try { return JSON.parse(localStorage.getItem(LS.collapsed) || '[]'); } catch { return []; } })()),
      newFolder: localStorage.getItem(LS.folder) || null,
      suggestion: null,
      open: null, // { chat, messages, context, usage, streaming, streamText, pendingFrame }
      error: null,
      bodyKey: '',
      stick: true,
      renaming: null, // chat id being renamed inline
    };

    const MARK = '<svg class="cm-mark" viewBox="0 0 24 24"><rect x="2.5" y="2.5" width="19" height="19" rx="6"/><path d="M7.5 9l3 3-3 3M12.5 15.5h4"/></svg>';
    const IC = {
      send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
      stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
      fold: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
      plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
      x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
      down: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
      brain: '<svg viewBox="0 0 24 24"><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/></svg>',
      compact: '<svg viewBox="0 0 24 24"><path d="M4 9h16M4 15h16M9 4l3 3 3-3M9 20l3-3 3 3"/></svg>',
      gauge: '<svg viewBox="0 0 24 24"><path d="M4 17a8.5 8.5 0 1 1 16 0M12 15l4-5"/><circle cx="12" cy="15.5" r="1.4"/></svg>',
      fresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
      branch: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11c0 4-6 3-10 6"/></svg>',
      search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
      spark: '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>',
    };

    const accountLive = (id) => (typeof state !== 'undefined' && state.accounts ? state.accounts.find((a) => a.id === id) : null);
    const currentAccount = () => (CH.accounts || []).find((a) => a.id === CH.accountId) || null;
    // The listed model for an id (or the short alias older chats were saved with).
    const findModel = (id, engine) => {
      const list = (CH.models || []).filter((m) => m.id && m.engine === (engine || 'cli'));
      return list.find((m) => m.id === id) || list.find((m) => m.alias && m.alias === id) || null;
    };
    const folderName = (f) => String(f || '').split(/[\\/]/).filter(Boolean).pop() || f || '';
    // The one place the model and effort shown anywhere come from: the open chat's own
    // choice, else what Claude Code reports it is using, else the default for new chats.
    function active() {
      if (!CH.open) {
        if (!CH.model) return { id: null, label: 'Model', efforts: [], effort: null, applied: null };
        const m = findModel(CH.model.id, CH.model.engine);
        return { id: CH.model.id, key: CH.model.key, label: (m || CH.model).label || prettyModel(CH.model.id).replace(/^[a-z]/, (x) => x.toUpperCase()), efforts: m ? m.efforts : [], effort: CH.model.effort || null, applied: null };
      }
      const c = CH.open.chat;
      const a = c.applied || {};
      const id = c.model || a.model || null;
      const m = id ? findModel(id, c.engine) : (CH.models || []).find((x) => x.isDefault);
      return { id: m ? m.id : id, key: m && m.key, label: m ? m.label : prettyModel(id) || 'Default model', efforts: m ? m.efforts : [], effort: c.effort || null, applied: a.effort || null };
    }
    const call = async (fn, ...args) => {
      const a = api();
      if (!a || typeof a[fn] !== 'function') throw new Error('The chat engine is not available.');
      return a[fn](...args);
    };
    const tip = (title, rows, foot) => (typeof tipHtml === 'function' && typeof tipAttr === 'function' ? tipAttr(tipHtml(title, rows, foot)) : '');
    const sessionPct = (id) => { const l = accountLive(id); return l && l.usage && l.usage.session ? Math.round(l.usage.session.percent) : null; };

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
      if (!a || a.status === 'signed_out') { if (!quiet) toast('That account needs a sign-in first.'); drawAll(); return; }
      if (CH.accountId !== id) CH.open = null;
      CH.accountId = id;
      localStorage.setItem(LS.account, id);
      CH.models = null;
      CH.projects = null;
      drawAll();
      await Promise.all([loadModels(), loadProjects()]);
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
      toast('Model: ' + m.label);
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
      toast('Effort: ' + (effort ? EFFORT_LABEL[effort] : 'automatic'));
      drawAll();
    }

    function takeChat(o, chat) {
      if (!chat) return;
      Object.assign(o.chat, { id: chat.id, model: chat.model, effort: chat.effort || null, source: 'tally' });
    }

    const errText = (e) => String((e && e.message) || e || 'Something went wrong.').replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

    // ---------- skeleton ----------
    function draw(full) {
      if (full || !$('#chatRoot')) {
        main._html = null;
        main.dataset.ids = '';
        CH.bodyKey = '';
        main.innerHTML = `<div class="chat-root lg-surface ${ANIM}" id="chatRoot">
          <aside class="chat-side lg-panel" id="chatSide">
            <div class="cs-acct" id="chatAcct"></div>
            <div class="cs-actions">
              <button class="lg-btn lg-btn--primary cs-new" data-chat="new" title="New chat in the selected folder">${IC.plus}<span>New chat</span></button>
              <button class="lg-btn lg-btn--ghost cs-other" data-chat="newother" title="New chat in another folder">${ICONS.folder}</button>
            </div>
            <label class="cs-search lg-input">${IC.search}<input id="chatSearch" placeholder="Search chats and folders" spellcheck="false"/></label>
            <div class="cs-list lg-scroll" id="chatSideList"></div>
          </aside>
          <section class="chat-pane" id="chatPane">
            <header class="cp-head" id="chatHead"></header>
            <div class="cp-body">
              <div class="cp-msgs lg-scroll" id="chatMsgs"></div>
              <button class="cp-jump lg-chip" id="chatJump" data-chat="jump" hidden>${IC.down}Jump to latest</button>
            </div>
            <div class="cp-status" id="chatStatus" role="status" hidden></div>
            <footer class="cp-foot" id="chatComposer"></footer>
          </section>
        </div>`;
        $('#chatSearch').value = CH.query;
        $('#chatMsgs').addEventListener('scroll', onScroll, { passive: true });
      }
      drawAll();
    }

    function drawAll() {
      if (!$('#chatRoot')) return;
      drawSide();
      refreshHead();
      drawBody();
      drawComposer();
    }

    // ---------- left pane: account switcher + history in folders ----------
    function acctChip() {
      const a = currentAccount();
      if (!api()) return `<div class="cs-chip lg-chip is-disabled">${MARK}<span class="cs-chip-l"><b>Claude Code</b><span>Engine not available</span></span></div>`;
      const s = a ? sessionPct(a.id) : null;
      const sub = a ? [a.plan, s == null ? '' : s + '% session'].filter(Boolean).join(' · ') : (CH.accounts == null ? 'Loading accounts…' : 'Choose an account');
      return `<button class="cs-chip lg-chip" data-chat="acctmenu" title="Switch account">${MARK}
        <span class="cs-chip-l"><b>${E(a ? a.label : 'Claude Code')}</b><span>${E(sub)}</span></span>
        ${s != null ? `<span class="cs-use" title="Session ${s}%"><i style="width:${Math.min(100, s)}%"></i></span>` : ''}${IC.down}</button>`;
    }

    function drawSide() {
      const acct = $('#chatAcct');
      const el = $('#chatSideList');
      if (!acct || !el) return;
      setHTML(acct, acctChip());
      const v = view();
      if (v === 'noengine' || v === 'accounts') {
        setHTML(el, `<div class="cs-empty">${v === 'accounts' ? 'Pick an account to see its chats.' : 'Chats appear here.'}</div>`);
        return;
      }
      if (CH.renaming && el.querySelector('.cr-rename')) return; // don't wipe a rename in progress
      const groups = CH.projects ? groupProjects(CH.projects, CH.query) : null;
      const openId = CH.open && CH.open.chat.id;
      const html = groups == null ? '<div class="cs-empty">Loading chats…</div>'
        : groups.length ? groups.map((g) => {
          const shut = CH.collapsed.has(g.folder) && !CH.query;
          const sel = !CH.open && CH.newFolder === g.folder;
          return `<div class="cf ${shut ? 'shut' : ''}">
            <div class="cf-head ${sel ? 'is-active' : ''}"><button class="cf-toggle" data-chat="fold" data-folder="${E(g.folder)}" title="${E(g.folder)}">${IC.fold}<span class="cf-ic">${ICONS.folder}</span><span class="cf-n">${E(g.name)}</span></button>
              <em class="cf-count">${g.chats.length}</em>
              <button class="cf-new" data-chat="newin" data-folder="${E(g.folder)}" title="New chat in ${E(g.name)}">${IC.plus}</button></div>
            <div class="cf-list">${g.chats.map((c) => rowHtml(c, openId)).join('') || '<div class="cs-empty small">No chats yet</div>'}</div></div>`;
        }).join('') : `<div class="cs-empty">${CH.query ? 'Nothing matches your search.' : 'No chats yet. Start one with New chat.'}</div>`;
      if (setHTML(el, html)) fillTimes(el);
    }

    function rowHtml(c, openId) {
      const ctx = c.contextTokens ? `<span class="cr-ctx">${tokens(c.contextTokens)}</span>` : '';
      return `<div class="cr ${c.id === openId ? 'is-active' : ''}" data-row="${E(c.id)}">
        <button class="cr-open" data-chat="openchat" data-id="${E(c.id)}" title="${E(c.title || 'Untitled')} · double-click to rename">
          <span class="cr-t">${E(c.title || 'Untitled')}</span>
          <span class="cr-m">${c.source === 'claude-code' ? '<em class="cr-src" title="Started in Claude Code">CLI</em>' : ''}${ctx}<span data-ago="${Number(c.updatedAt) || ''}"></span></span></button>
        <span class="cr-acts"><button class="cr-act" data-chat="renamerow" data-id="${E(c.id)}" title="Rename">${ICONS.edit}</button>
          ${c.source === 'tally' ? `<button class="cr-act danger" data-chat="remove" data-id="${E(c.id)}" title="Delete chat">${IC.x}</button>` : ''}</span></div>`;
    }

    // ---------- header: title, folder, model, sticky context meter, actions ----------
    const segColor = (k) => ({ new: '#FAFAFA', reread: '#7C7C85', write: '#B4B4BB', output: '#3DD6B5' }[k] || '#E4E4E7');

    function ringSvg(pct) {
      const r = 9;
      const c = 2 * Math.PI * r;
      return `<svg class="mt-ring" viewBox="0 0 24 24"><circle class="mt-track" cx="12" cy="12" r="${r}"/>${pct > 0 ? `<circle class="mt-val" cx="12" cy="12" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(2)}"/>` : ''}</svg>`;
    }

    function meterHtml() {
      const o = CH.open;
      const mv = meterView(o && o.usage, o && o.context);
      const rows = mv.segments.filter((x) => x.value).map((x) => [segColor(x.key), x.label, tokens(x.value)]);
      rows.unshift(['', 'Context now', mv.label]);
      const foot = mv.budget
        ? `${Math.round(mv.raw)}% of the context budget${mv.hasUsage ? ` · ${Math.round(mv.rereadShare * 100)}% of the last message was re-read` : ''}${mv.warn ? '. Compact or start fresh to re-read less.' : ''}`
        : 'No context budget set';
      const segs = mv.segments.map((x) => `<i class="mt-${x.key}" style="width:${x.pct}%"></i>`).join('');
      return `<div class="cp-meter ${mv.warn ? 'warn' : ''} ${mv.over ? 'over' : ''}" ${tip(mv.hasUsage ? 'Last message' : 'Context', rows, foot)}>
        ${ringSvg(mv.pct)}<span class="mt-txt"><b>${E(mv.label)}</b><span class="mt-split">${segs || '<i class="mt-none"></i>'}</span></span></div>`;
    }

    function modelChip(cls) {
      const a = active();
      const eff = a.effort ? EFFORT_LABEL[a.effort] : a.applied ? `Auto (${EFFORT_LABEL[a.applied] || a.applied})` : 'Auto';
      return `<button class="lg-chip cp-model ${cls || ''}" data-chat="modelmenu" title="${CH.open ? 'Model for this chat' : 'Model for new chats'}${a.id ? ' · ' + E(a.id) : ''}">${IC.spark}<span>${E(a.label)}</span>${IC.down}</button>`
        + (cls && a.efforts.length ? `<button class="lg-chip cp-model cp-effort ${cls || ''}" data-chat="effortmenu" title="Effort: how much Claude thinks before answering">${IC.gauge}<span>${E(eff)}</span>${IC.down}</button>` : '');
    }

    // The line above the composer: what Claude is doing while it answers.
    function drawStatus() {
      const el = $('#chatStatus');
      if (!el) return;
      const o = CH.open;
      const waiting = o && o.messages.some((m) => m.role === 'permission' && !m.decision);
      el.hidden = !(o && o.streaming);
      if (!el.hidden) setHTML(el, `<i class="cr-spin"></i><span>${E(waiting ? 'Waiting for your permission' : statusText(o.status))}</span>`);
    }

    function headHtml() {
      const v = view();
      const b = brain();
      if (v === 'noengine' || v === 'accounts' || v === 'models') {
        const t = v === 'noengine' ? 'Chat' : v === 'accounts' ? 'Choose an account' : CH.modelsError ? 'Models not available' : 'Loading models';
        return `<div class="cp-title-box"><h2 class="cp-title static">${t}</h2><div class="cp-crumb"><span class="cp-note">Tally keeps every chat lean so each message re-reads as little as possible.</span></div></div>`;
      }
      if (v === 'new') {
        return `<div class="cp-title-box"><h2 class="cp-title static">New chat</h2>
            <div class="cp-crumb"><button class="lg-chip cp-folder" data-chat="foldermenu" title="Folder for the new chat">${ICONS.folder}<span>${E(CH.newFolder ? folderName(CH.newFolder) : 'Choose a folder')}</span>${IC.down}</button></div></div>
          <div class="cp-tools">${modelChip()}<div class="cp-meter idle" ${tip('Context', [], 'A new chat starts with almost nothing to re-read.')}>${ringSvg(0)}<span class="mt-txt"><b>0</b><span class="mt-split"><i class="mt-none"></i></span></span></div></div>`;
      }
      const o = CH.open;
      const c = o.chat;
      const engine = c.engine === 'api' ? 'API' : 'CLI';
      return `<div class="cp-title-box">
          <div class="cp-title-row" id="chatTitleRow"><h2 class="cp-title" data-chat="renamehead" title="Double-click or press F2 to rename">${E(c.title || 'New chat')}</h2>
            <button class="cp-pencil" data-chat="renamepen" title="Rename (F2)">${ICONS.edit}</button></div>
          <div class="cp-crumb"><button class="cp-path" data-chat="copypath" title="${E(c.folder || '')} · click to copy">${ICONS.folder}<span>${E(folderName(c.folder))}</span></button>
            <em class="cp-engine" title="${engine === 'CLI' ? 'Runs your own Claude Code' : 'Uses your API key'}">${engine}</em>
            ${c.parentId ? `<button class="cp-path" data-chat="openchat" data-id="${E(c.parentId)}">${IC.branch}<span>from another chat</span></button>` : ''}</div></div>
        <div class="cp-tools">${modelChip()}<div id="chatMeter">${meterHtml()}</div>
          <div class="cp-acts">
            ${b && typeof b.openMemory === 'function' ? `<button class="lg-btn lg-btn--ghost cp-act" data-chat="memory" title="Project memory">${IC.brain}</button>` : ''}
            <button class="lg-btn lg-btn--ghost cp-act" data-chat="compact" title="Compact: summarise and continue with a small context" ${o.streaming ? 'disabled' : ''}>${IC.compact}</button>
            <button class="lg-btn lg-btn--ghost cp-act" data-chat="fresh" title="Start fresh in this folder">${IC.fresh}</button>
          </div></div>`;
    }

    function refreshHead() {
      const h = $('#chatHead');
      if (!h) return;
      if (CH.renaming && h.querySelector('.cr-rename')) return;
      setHTML(h, headHtml());
    }
    const refreshMeter = () => { const m = $('#chatMeter'); if (m && CH.open) setHTML(m, meterHtml()); };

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
        el.innerHTML = o.messages.map(rowMsg).join('') || '<div class="cp-hello lg-card"><b>Say hello.</b><span>The first message sets up the context. Keep it focused: every later message re-reads it.</span></div>';
        CH.stick = true;
        scrollDown(true);
        return;
      }
      el.innerHTML = `<div class="cp-welcome">${welcomeHtml(v)}</div>`;
      fillTimes(el);
      drawSuggestion();
    }

    function welcomeHtml(v) {
      if (v === 'noengine') {
        return `<div class="cw-head"><div class="cw-ic">${MARK}</div><h3>Chat engine not available</h3>
          <p>This build of Tally has the Chat page but not its engine. Update Tally to chat here.</p></div>`;
      }
      if (v === 'accounts') {
        const list = CH.accounts;
        const cards = list == null ? '<div class="cs-empty">Loading accounts…</div>' : list.length ? list.map((a) => {
          const live = accountLive(a.id);
          const s = sessionPct(a.id);
          const w = live && live.usage && live.usage.weekly ? Math.round(live.usage.weekly.percent) : null;
          const off = a.status === 'signed_out';
          return `<button class="cw-acct lg-card ${off ? 'is-disabled' : ''}" data-chat="account" data-id="${E(a.id)}" ${off ? 'disabled' : ''} style="--c:${E(a.color || '#E4E4E7')}">
            <span class="cw-acct-top">${MARK}<span>Claude Code</span>${a.plan ? `<em>${E(a.plan)}</em>` : ''}</span>
            <b>${E(a.label)}</b>
            <span class="cw-acct-use">${off ? 'Not signed in' : a.status === 'expired' ? 'Session expired · Claude Code renews it' : `Session <b>${s == null ? '–' : s + '%'}</b> · Weekly <b>${w == null ? '–' : w + '%'}</b>`}</span></button>`;
        }).join('') : '<div class="cs-empty">No accounts yet. Add one from the sidebar.</div>';
        return `<div class="cw-head"><div class="cw-ic">${MARK}</div><h3>Which account do you want to chat with?</h3>
          <p>Chats run on your own Claude Code with that account's plan. You can switch from the account chip at any time.</p>${CH.error ? `<p class="cw-err">${E(CH.error)}</p>` : ''}</div>
          <div class="cw-grid">${cards}</div>`;
      }
      if (v === 'models') {
        if (CH.models == null) return `<div class="cw-head"><div class="cw-ic">${IC.spark}</div><h3>Asking Claude Code for this account's models…</h3></div>`;
        return `<div class="cw-head"><div class="cw-ic">${IC.spark}</div><h3>Claude Code did not list any model</h3>
          <p class="cw-err">${E(CH.modelsError || 'This account has no models available.')}</p></div>
          <div class="cw-actions"><button class="lg-btn lg-btn--primary" data-chat="reloadmodels">${IC.fresh}Try again</button></div>`;
      }
      // a new chat
      const proj = (CH.projects || []).find((p) => p.folder === CH.newFolder);
      const recent = proj ? [...(proj.chats || [])].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)).slice(0, 4) : [];
      return `<div class="cw-head"><div class="cw-ic">${IC.spark}</div><h3>${CH.newFolder ? `New chat in <span class="cw-folder">${E(folderName(CH.newFolder))}</span>` : 'Choose a folder to start'}</h3>
          <p>${CH.newFolder ? E(CH.newFolder) : 'Chats are saved per folder, so the same folder keeps its history.'}</p></div>
        <div id="chatSuggest"></div>
        ${CH.newFolder ? '' : `<div class="cw-actions"><button class="lg-btn lg-btn--primary" data-chat="newother">${ICONS.folder}Choose a folder</button></div>`}
        ${recent.length ? `<div class="cw-recent"><div class="cw-label">Continue a recent chat</div>${recent.map((c) => `<button class="cw-chat lg-card" data-chat="openchat" data-id="${E(c.id)}"><b>${E(c.title || 'Untitled')}</b><span>${c.contextTokens ? tokens(c.contextTokens) + ' context · ' : ''}<span data-ago="${Number(c.updatedAt) || ''}"></span></span></button>`).join('')}</div>` : ''}
        <div class="cw-tips"><span>${IC.compact}Long chats are compacted automatically</span><span>${IC.branch}Branch side questions instead of asking in a long chat</span></div>`;
    }

    function drawSuggestion() {
      const s = CH.suggestion;
      const box = $('#chatSuggest');
      if (!box) return;
      const differs = s && s.model && active().key !== s.key;
      box.innerHTML = s && s.model ? `<div class="cw-suggest lg-chip">${IC.spark}<span>Suggested: <b>${E(s.label || prettyModel(s.model))}</b>${s.reason ? ' — ' + E(s.reason) : ''}</span>${differs && view() !== 'models' ? `<button class="lg-btn lg-btn--ghost" data-chat="model" data-id="${E(s.key)}">Use it</button>` : ''}</div>` : '';
    }

    // ---------- attached files ----------
    // The tray, the paper clip, pasting and dropping live in attach.js.
    const attached = Attach.create({
      call: (...a) => call(...a),
      errText: (e) => errText(e),
      pathOf: (file) => (api().pathOf ? api().pathOf(file) : ''),
      ready: () => view() === 'chat' || (view() === 'new' && !!CH.newFolder),
      model: () => { const a = active(); return a.id ? findModel(a.id, CH.open ? CH.open.chat.engine : CH.model && CH.model.engine) : null; },
      target: () => ({ accountId: (CH.open && CH.open.chat.accountId) || CH.accountId, model: active().id, engine: CH.open ? CH.open.chat.engine : CH.model && CH.model.engine }),
      changed: () => updateEstimate(),
    });

    // ---------- composer ----------
    function drawComposer() {
      const c = $('#chatComposer');
      if (!c) return;
      const v = view();
      const t = $('#chatInput');
      const keep = t ? t.value : '';
      const busy = !!(CH.open && CH.open.streaming);
      const ready = (v === 'chat' || v === 'new') && !(v === 'new' && !CH.newFolder);
      const placeholder = v === 'chat' ? 'Message…' : v === 'new' ? (CH.newFolder ? 'Ask anything about ' + folderName(CH.newFolder) + '…' : 'Choose a folder first') : v === 'models' ? 'Pick a model to start' : 'Choose an account to start';
      const html = `<div class="cp-composer lg-input ${ready ? '' : 'is-disabled'} ${busy ? 'busy' : ''}">
          <textarea id="chatInput" rows="1" placeholder="${E(placeholder)}" spellcheck="true" ${ready ? '' : 'disabled'}></textarea>
          <div class="cp-composer-bar"><span class="cp-chips">${v === 'chat' || v === 'new' ? modelChip('small') : ''}</span><span class="cp-est" id="chatEst"></span><span class="cp-kbd">Enter to send · Shift+Enter for a new line</span>
            ${busy ? `<button class="cp-send stop" data-chat="stop" title="Stop">${IC.stop}</button>` : `<button class="cp-send" data-chat="send" title="Send (Enter)" ${ready ? '' : 'disabled'}>${IC.send}</button>`}</div></div>`;
      const focused = document.activeElement && document.activeElement.id === 'chatInput';
      c.innerHTML = html;
      const n = $('#chatInput');
      drawStatus();
      attached.draw();
      if (n) { n.value = keep; grow(n); updateEstimate(); if (ready && (focused || v === 'chat' || v === 'new')) n.focus(); }
    }

    function grow(t) {
      t.style.height = 'auto';
      const max = 8 * 21 + 14;
      t.style.height = Math.min(max, Math.max(22, t.scrollHeight)) + 'px';
      t.style.overflowY = t.scrollHeight > max ? 'auto' : 'hidden';
    }

    function updateEstimate() {
      const e = $('#chatEst');
      const t = $('#chatInput');
      if (!e || !t) return;
      const n = estimateTokens(t.value) + attached.tokens();
      e.textContent = n ? '~' + tokens(n) + ' tokens' : '';
    }

    // ---------- conversation rows ----------
    function innerMsg(m, i) {
      const R = render();
      const canBranch = !!m.id && !String(m.id).startsWith('local-') && m.role === 'assistant';
      if (R) {
        if (m.role === 'summary' && R.summary) return R.summary(m);
        if (m.role === 'tool' && R.tool) return R.tool((m.tools && m.tools[0]) || {}, { index: i, id: m.id });
        if (m.role === 'permission' && R.permission) return R.permission(m);
        if (m.role === 'error' && R.error) return R.error(m);
        if (m.role === 'notice') return `<div class="cm-notice">${E(m.text)}</div>`;
        if (m.role === 'user' || m.role === 'assistant') return R.message(m, { index: i, canBranch });
      }
      return fallbackMsg(m, canBranch);
    }

    function fallbackMsg(m, canBranch) {
      if (m.role === 'summary') {
        return `<div class="cm-div"><span>${E(m.text && m.text.startsWith('Context compacted') ? m.text.split('\n')[0] : 'Context compacted')}</span>
          ${m.summary ? `<details><summary>Summary kept</summary><div class="cm-body">${md(m.summary)}</div></details>` : ''}</div>`;
      }
      if (m.role === 'tool') {
        const t = (m.tools && m.tools[0]) || {};
        const input = typeof t.input === 'string' ? t.input : JSON.stringify(t.input == null ? '' : t.input, null, 1);
        return `<details class="cm-tool"><summary><span class="cm-tool-n">${E(t.name || 'tool')}</span><span class="cm-tool-i">${E(String(input || '').replace(/\s+/g, ' ').slice(0, 90))}</span>
          ${t.output == null ? '<em class="cm-run">running…</em>' : ''}${t.truncated ? '<em class="cm-trunc">trimmed</em>' : ''}</summary>
          <pre class="cm-code"><code>${E(String(input || '').slice(0, 4000))}</code></pre>${t.output != null ? `<pre class="cm-code out"><code>${E(String(t.output).slice(0, 8000))}</code></pre>` : ''}</details>`;
      }
      if (m.role === 'permission') {
        return `<div class="cm-perm"><div><b>${E(m.tool || 'A tool')}</b> wants to run</div>
          <pre class="cm-code"><code>${E(typeof m.input === 'string' ? m.input : JSON.stringify(m.input, null, 1)).slice(0, 3000)}</code></pre>
          ${m.decision ? `<div class="cm-perm-done">${m.decision === 'allow' ? 'Allowed' : m.decision === 'deny' ? 'Denied' : 'Not answered'}</div>`
            : `<div class="cm-perm-a"><button class="lg-btn lg-btn--primary" data-cr="allow" data-req="${E(m.requestId)}">Allow</button><button class="lg-btn" data-cr="deny" data-req="${E(m.requestId)}">Deny</button></div>`}</div>`;
      }
      if (m.role === 'notice') return `<div class="cm-notice">${E(m.text)}</div>`;
      if (m.role === 'error') return `<div class="cm-err">${E(m.text)}</div>`;
      const branches = (m.branches || []).map((b) => `<button class="cm-link" data-chat="openchat" data-id="${E(b)}">${IC.branch}branch</button>`).join(' ');
      const meta = (m.usage ? `<span>${tokens((m.usage.input || 0) + (m.usage.cacheRead || 0) + (m.usage.cacheWrite || 0))} in · ${tokens(m.usage.output)} out</span>` : '')
        + (canBranch ? `<button class="cm-link cm-branch" data-cr="branch" data-id="${E(m.id)}" title="Ask from this point in a new chat, without the rest of the history">${IC.branch}Branch</button>` : '')
        + branches;
      return `<div class="cm-msg ${m.role === 'user' ? 'me' : 'ai'}"><div class="cm-body">${m.role === 'user' ? `<p>${E(m.text).replace(/\n/g, '<br/>')}</p>` : md(m.text)}</div>${meta ? `<div class="cm-meta">${meta}</div>` : ''}</div>`;
    }

    const rowMsg = (m, i) => `<div class="cm-row cm-row--${E(m.role || 'assistant')}" data-i="${i}">${innerMsg(m, i)}</div>`;

    function onScroll() {
      const box = $('#chatMsgs');
      if (!box) return;
      CH.stick = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      const j = $('#chatJump');
      if (j) j.hidden = CH.stick || view() !== 'chat';
    }

    function scrollDown(force) {
      const box = $('#chatMsgs');
      if (!box) return;
      if (force || CH.stick) box.scrollTop = box.scrollHeight;
      const j = $('#chatJump');
      if (j) j.hidden = !!force || CH.stick || view() !== 'chat';
    }

    function appendMessage(m) {
      const box = $('#chatMsgs');
      if (!box || view() !== 'chat') return;
      const hello = box.querySelector('.cp-hello');
      if (hello) hello.remove();
      const stream = box.querySelector('.cm-row.streaming');
      const html = rowMsg(m, CH.open.messages.indexOf(m));
      if (stream) stream.insertAdjacentHTML('beforebegin', html); else box.insertAdjacentHTML('beforeend', html);
      scrollDown();
    }

    function redrawMessages() { CH.bodyKey = ''; drawBody(); }

    // The chips in the composer, without touching what the user is typing.
    function refreshChips() {
      const bar = document.querySelector('#chatComposer .cp-chips');
      if (bar) bar.innerHTML = modelChip('small');
    }

    function replaceMessage(i) {
      const box = $('#chatMsgs');
      const el = box && box.querySelector(`.cm-row[data-i="${i}"]`);
      if (!el) return appendMessage(CH.open.messages[i]);
      el.outerHTML = rowMsg(CH.open.messages[i], i);
    }

    // Streaming: only the growing message is touched, at most once per frame.
    function paintStream() {
      const o = CH.open;
      if (!o) return;
      o.pendingFrame = 0;
      if (!o.streamText) return; // the finished message is already on the page
      const box = $('#chatMsgs');
      if (!box || view() !== 'chat') return;
      let el = box.querySelector('.cm-row.streaming');
      const R = render();
      if (!el) {
        const hello = box.querySelector('.cp-hello');
        if (hello) hello.remove();
        box.insertAdjacentHTML('beforeend', '<div class="cm-row cm-row--assistant streaming"></div>');
        el = box.querySelector('.cm-row.streaming');
      }
      el.innerHTML = R && R.streaming ? R.streaming(o.streamText)
        : `<div class="cm-msg ai"><div class="cm-body">${md(o.streamText)}</div><div class="cm-meta"><span class="cm-typing">writing…</span></div></div>`;
      scrollDown();
    }

    function endStream() {
      const box = $('#chatMsgs');
      const el = box && box.querySelector('.cm-row.streaming');
      if (el) el.remove();
      if (CH.open) CH.open.streamText = '';
    }

    // ---------- chats ----------
    async function openChat(id) {
      if (!id) return;
      try {
        const r = await call('open', id);
        CH.open = { chat: r.chat, messages: r.messages || [], context: r.context || null, usage: null, streaming: !!r.busy, status: null, streamText: '', pendingFrame: 0 };
        for (const p of r.pending || []) CH.open.messages.push(permMessage(p));
        const last = [...CH.open.messages].reverse().find((m) => m.usage);
        if (last) CH.open.usage = { ...last.usage, budget: (r.context && r.context.budget) || last.usage.budget };
        if (r.chat && r.chat.folder) CH.newFolder = r.chat.folder;
        drawAll();
      } catch (e) { toast(errText(e), 4000); }
    }

    const permMessage = (p) => ({ id: 'perm-' + p.requestId, role: 'permission', requestId: p.requestId, tool: p.tool, input: p.input, title: p.title });

    // Requests nobody can answer any more (stopped, or the turn ended).
    function closePermissions(o, requestId) {
      o.messages.forEach((m, i) => {
        if (m.role !== 'permission' || m.decision || (requestId && m.requestId !== requestId)) return;
        m.decision = 'cancelled';
        replaceMessage(i);
      });
    }

    function newChat(folder) {
      CH.open = null;
      if (folder) { CH.newFolder = folder; localStorage.setItem(LS.folder, folder); }
      drawAll();
    }

    async function startChat(text, files) {
      const folder = CH.newFolder;
      if (!folder) { toast('Choose a folder first.'); return false; }
      if (!CH.model) { drawAll(); return false; }
      try {
        const chat = await call('create', { accountId: CH.accountId, folder, model: CH.model.id, effort: CH.model.effort || null, engine: CH.model.engine });
        await openChat(chatIdOf(chat));
        if (!CH.open) return false; // it could not be opened, and already said why
        await sendText(text, files);
        loadProjects();
        return true;
      } catch (e) { toast(errText(e), 5000); return false; }
    }

    async function sendText(text, files = []) {
      const o = CH.open;
      if (!o || (!text.trim() && !files.length) || o.streaming) return;
      const m = { id: 'local-' + Date.now(), role: 'user', text, at: Date.now(), ...(files.length ? { attachments: files } : {}) };
      o.messages.push(m);
      CH.stick = true;
      appendMessage(m);
      o.streaming = true;
      o.status = null;
      o.streamText = '';
      drawComposer();
      refreshHead();
      try {
        const r = await call('send', { chatId: o.chat.id, text, files: files.map((f) => f.id) });
        // Writing in a Claude Code chat makes it a Tally chat with a new id.
        if (r && r.chatId && CH.open === o && o.chat.id !== r.chatId) { o.chat.id = r.chatId; loadProjects(); }
      } catch (e) { onEvent({ chatId: o.chat.id, type: 'error', message: errText(e) }); }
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
      host.innerHTML = `<div class="cr-rename"><input class="lg-input" maxlength="120" aria-label="Chat title"/></div>`;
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
          } catch (er) { toast(errText(er) || 'This chat cannot be renamed.'); }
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
        if (o && o.chat.id === ev.chatId && ev.newChatId) o.chat.id = ev.newChatId;
        loadProjects();
        return;
      }
      const here = o && o.chat.id === ev.chatId && state.view === 'chat';
      if (!o || o.chat.id !== ev.chatId) {
        if (ev.type === 'done' || ev.type === 'compacted') loadProjects();
        return;
      }
      switch (ev.type) {
        case 'delta':
          o.streaming = true;
          o.streamText += ev.text || '';
          if (here && !o.pendingFrame) o.pendingFrame = requestAnimationFrame(paintStream);
          break;
        case 'status':
          o.status = ev;
          if (here) drawStatus();
          break;
        case 'model':
          Object.assign(o.chat, { model: ev.model, effort: ev.effort, applied: ev.applied });
          if (here) { refreshHead(); refreshChips(); }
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
            const local = [...o.messages].reverse().find((x) => x.role === 'user' && String(x.id).startsWith('local-'));
            if (local) { Object.assign(local, msg); if (here) replaceMessage(o.messages.indexOf(local)); break; }
          }
          if (msg.text) endStream();
          const r = upsertMessage(o.messages, msg);
          if (here) { if (r.removed) redrawMessages(); else if (r.added) appendMessage(msg); else replaceMessage(r.index); }
          break;
        }
        case 'usage':
          o.usage = { input: ev.input, cacheRead: ev.cacheRead, cacheWrite: ev.cacheWrite, output: ev.output, contextTokens: ev.contextTokens, budget: ev.budget };
          if (ev.budget) o.context = { ...(o.context || {}), budget: ev.budget, tokens: ev.contextTokens };
          if (here) refreshMeter();
          break;
        case 'permission': {
          const p = permMessage(ev);
          o.messages.push(p);
          if (here) { appendMessage(p); drawStatus(); }
          break;
        }
        case 'permission-cancel':
          closePermissions(o, ev.requestId);
          break;
        case 'compacted': {
          const before = meterView(o.usage, o.context).ctx;
          const after = Math.round(String(ev.summary || '').length / 4);
          const d = { id: 'sum-' + Date.now(), role: 'summary', text: `Context compacted: ${tokens(before)} → ${tokens(after)}`, summary: ev.summary || '', before, after };
          o.messages.push(d);
          o.usage = null;
          o.context = { ...(o.context || {}), tokens: after };
          if (ev.newSessionId) o.chat.sessionId = ev.newSessionId;
          if (here) { appendMessage(d); refreshMeter(); }
          loadProjects();
          break;
        }
        case 'done':
          if (o.streamText) { const msg = { id: 'local-ai-' + Date.now(), role: 'assistant', text: o.streamText }; endStream(); o.messages.push(msg); if (here) appendMessage(msg); }
          o.streaming = false;
          closePermissions(o);
          if (ev.stopped) { const n = { id: 'note-' + Date.now(), role: 'notice', text: 'Stopped' }; o.messages.push(n); if (here) appendMessage(n); }
          if (here) { drawComposer(); refreshHead(); }
          loadProjects();
          break;
        case 'error': {
          endStream();
          o.streaming = false;
          closePermissions(o);
          const er = { id: 'err-' + Date.now(), role: 'error', text: ev.message || 'Something went wrong.' };
          o.messages.push(er);
          if (here) { appendMessage(er); drawComposer(); refreshHead(); }
          break;
        }
      }
    }

    // ---------- menus (account, model, folder) ----------
    function closeMenu() { const m = document.querySelector('#chatRoot .cp-menu'); if (m) m.remove(); }

    function openMenu(anchor, items, heading) {
      closeMenu();
      const root = $('#chatRoot');
      if (!root || !anchor) return;
      const menu = document.createElement('div');
      menu.className = 'cp-menu lg-menu lg-scroll';
      menu.innerHTML = (heading ? `<div class="cp-menu-h">${E(heading)}</div>` : '') + items.map((it, i) => (it.divider ? '<div class="lg-divider"></div>'
        : `<button class="cp-menu-i ${it.active ? 'is-active' : ''} ${it.disabled ? 'is-disabled' : ''}" data-mi="${i}" ${it.disabled ? 'disabled' : ''}>
          ${it.icon || ''}<span class="cp-menu-l"><b>${E(it.label)}</b>${it.sub ? `<span>${E(it.sub)}</span>` : ''}</span>${it.tag ? `<em>${E(it.tag)}</em>` : ''}</button>`)).join('');
      root.appendChild(menu);
      const r = anchor.getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      const w = Math.max(240, r.width);
      let left = r.left - rr.left;
      if (left + w > rr.width - 8) left = Math.max(8, rr.width - w - 8);
      menu.style.minWidth = w + 'px';
      menu.style.left = left + 'px';
      menu.style.top = (r.bottom - rr.top + 6) + 'px';
      const mh = menu.getBoundingClientRect().height;
      if (r.bottom + mh + 8 > window.innerHeight) menu.style.top = Math.max(8, r.top - rr.top - mh - 6) + 'px';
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
      if (!list.length) { toast('No accounts yet. Add one from the sidebar.'); return; }
      openMenu(anchor, list.map((a) => {
        const s = sessionPct(a.id);
        return {
          icon: MARK,
          label: a.label,
          sub: a.status === 'signed_out' ? 'Not signed in' : [a.plan, s == null ? '' : s + '% session'].filter(Boolean).join(' · '),
          active: a.id === CH.accountId,
          disabled: a.status === 'signed_out',
          run: () => chooseAccount(a.id),
        };
      }), 'Claude Code accounts');
    }

    function modelMenu(anchor) {
      const models = CH.models || [];
      if (!models.length) { toast('No models yet.'); return; }
      const cur = active().key;
      // A chat stays on the engine it started with.
      const list = CH.open ? models.filter((m) => m.engine === (CH.open.chat.engine || 'cli')) : models;
      const item = (m) => ({
        icon: IC.spark,
        label: m.label || m.id,
        sub: m.description || m.id,
        active: m.key === cur,
        disabled: !!m.disabled,
        tag: CH.suggestion && CH.suggestion.key === m.key ? 'Suggested' : m.isDefault ? 'Default' : '',
        run: () => chooseModel(m.key),
      });
      const own = list.filter((m) => m.engine !== 'api').map(item);
      const viaKey = list.filter((m) => m.engine === 'api').map(item);
      openMenu(anchor, [...own, ...(own.length && viaKey.length ? [{ divider: true }] : []), ...viaKey], CH.open ? 'Model for this chat' : 'Model for new chats');
    }

    function effortMenu(anchor) {
      const a = active();
      if (!a.efforts.length) return;
      openMenu(anchor, [
        { icon: IC.gauge, label: 'Auto', sub: "The model's own default" + (!a.effort && a.applied ? ': ' + (EFFORT_LABEL[a.applied] || a.applied) : ''), active: !a.effort, run: () => chooseEffort(null) },
        { divider: true },
        ...a.efforts.map((e) => ({ icon: IC.gauge, label: EFFORT_LABEL[e] || e, sub: EFFORT_HINT[e] || '', active: a.effort === e, run: () => chooseEffort(e) })),
      ], `Effort for ${a.label}`);
    }
    const EFFORT_HINT = { low: 'Fastest, uses the fewest tokens', medium: 'Balanced', high: 'Thinks more on hard tasks', xhigh: 'For long coding work', max: 'Thinks the most, uses the most tokens' };

    function folderMenu(anchor) {
      const folders = (CH.projects || []).map((p) => p.folder);
      openMenu(anchor, [
        ...folders.map((f) => ({ icon: ICONS.folder, label: folderName(f), sub: f, active: f === CH.newFolder, run: () => newChat(f) })),
        ...(folders.length ? [{ divider: true }] : []),
        { icon: IC.plus, label: 'Another folder…', run: pickFolder },
      ], 'Folder');
    }

    async function pickFolder() {
      const p = await tally.pickWorkDir();
      if (p) newChat(p);
    }

    // ---------- clicks, keys, input ----------
    document.addEventListener('click', async (e) => {
      if (!e.target.closest('.cp-menu')) closeMenu();
      const cr = e.target.closest('[data-cr]');
      if (cr && cr.closest('#chatRoot')) { e.stopPropagation(); onRenderAction(cr); return; }
      const b = e.target.closest('[data-chat]');
      if (!b || !b.closest('#chatRoot')) return;
      e.stopPropagation();
      const o = CH.open;
      switch (b.dataset.chat) {
        case 'acctmenu': accountMenu(b); break;
        case 'modelmenu': modelMenu(b); break;
        case 'effortmenu': effortMenu(b); break;
        case 'reloadmodels': loadModels().then(drawAll); drawAll(); break;
        case 'foldermenu': folderMenu(b); break;
        case 'account': chooseAccount(b.dataset.id); break;
        case 'model': chooseModel(b.dataset.id); break;
        case 'fold': {
          const f = b.dataset.folder;
          if (!CH.collapsed.delete(f)) CH.collapsed.add(f);
          localStorage.setItem(LS.collapsed, JSON.stringify([...CH.collapsed]));
          drawSide();
          break;
        }
        case 'openchat': if (!CH.renaming && e.detail < 2) openChat(b.dataset.id); break;
        case 'new': newChat((o && o.chat.folder) || CH.newFolder); break;
        case 'newin': newChat(b.dataset.folder); break;
        case 'newother': pickFolder(); break;
        case 'jump': CH.stick = true; scrollDown(true); break;
        case 'send': submit(); break;
        case 'stop': if (o) { try { await call('stop', o.chat.id); } catch (er) { toast(errText(er)); } } break;
        case 'compact':
          if (!o || o.streaming) break;
          toast('Compacting…');
          try { await call('compact', o.chat.id); } catch (er) { toast(errText(er), 5000); }
          break;
        case 'fresh': if (o) newChat(o.chat.folder); break;
        case 'renamehead': if (o && e.detail >= 2) startRename(o.chat.id); break;
        case 'renamepen': if (o) startRename(o.chat.id); break;
        case 'renamerow': startRename(b.dataset.id); break;
        case 'copypath':
          if (o && o.chat.folder) { try { await navigator.clipboard.writeText(o.chat.folder); toast('Folder path copied'); } catch { toast(o.chat.folder, 5000); } }
          break;
        case 'remove':
          if (!confirm('Delete this chat from Tally?')) break;
          try {
            await call('remove', b.dataset.id);
            if (o && o.chat.id === b.dataset.id) newChat(o.chat.folder);
            loadProjects();
          } catch (er) { toast(errText(er)); }
          break;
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
        try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Could not copy.'); }
        return;
      }
      if (act === 'toggle') { const box = el.closest('[data-cr-box]') || el.parentElement; if (box) box.classList.toggle('is-open'); return; }
      if (!o) return;
      if (act === 'allow' || act === 'deny') {
        const allow = act === 'allow';
        const p = o.messages.find((x) => x.role === 'permission' && x.requestId === el.dataset.req);
        let ok = false;
        try { ok = await call('permission', { chatId: o.chat.id, requestId: el.dataset.req, allow }); } catch (er) { toast(errText(er)); }
        if (p) { p.decision = ok === false ? 'cancelled' : allow ? 'allow' : 'deny'; replaceMessage(o.messages.indexOf(p)); }
        drawStatus();
        return;
      }
      if (act === 'retry') {
        const last = [...o.messages].reverse().find((x) => x.role === 'user');
        const files = (last && last.attachments) || [];
        // Files of a chat that was opened again are not kept, only shown.
        if (files.some((f) => !f.id)) { toast('Attach the files again to retry.', 4000); return; }
        if (last && !o.streaming) sendText(last.text, files);
        return;
      }
      if (act === 'branch') {
        const text = await textModal({ title: 'Branch from here', text: 'Opens a new chat seeded with a short summary and this message, so the rest of the history is not re-read.', placeholder: 'What do you want to ask?', ok: 'Branch' });
        if (text == null || !text.trim()) return;
        try {
          const r = await call('branch', { chatId: o.chat.id, messageId: el.dataset.id, text });
          loadProjects();
          const id = chatIdOf(r);
          if (id) openChat(id);
        } catch (er) { toast(errText(er), 5000); }
      }
    }

    function textModal({ title, text, placeholder, ok = 'Save' }) {
      return new Promise((resolve) => {
        const m = $('#modal');
        const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
        m.innerHTML = `<div class="modal"><h2>${E(title)}</h2>${text ? `<p>${E(text)}</p>` : ''}
          <div class="field"><textarea class="input" id="chatModalIn" rows="4" placeholder="${E(placeholder || '')}"></textarea></div>
          <div class="modal-actions"><button class="btn" data-act="mclose">Cancel</button><button class="btn primary" id="fgo">${E(ok)}</button></div></div>`;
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
      if (CH.open && CH.open.streaming) return;
      const wait = attached.blocked();
      if (wait) { toast(wait, 5000); return; }
      const files = attached.take();
      t.value = '';
      grow(t);
      updateEstimate();
      if (v === 'new') {
        const ok = await startChat(text, files);
        if (!ok) { attached.giveBack(files); const n = $('#chatInput'); if (n) { n.value = text; grow(n); updateEstimate(); } }
      } else sendText(text, files);
    }

    document.addEventListener('input', (e) => {
      if (e.target.id === 'chatSearch') { CH.query = e.target.value; drawSide(); }
      if (e.target.id === 'chatInput') { grow(e.target); updateEstimate(); if (view() === 'new') suggest(e.target.value); }
    });

    document.addEventListener('keydown', (e) => {
      if (!$('#chatRoot') || state.view !== 'chat') return;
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
        draw(true);
        loadAccounts();
        return;
      }
      if (full || !$('#chatRoot')) {
        draw(true);
        if (CH.accountId && !CH.projects) loadProjects();
        return;
      }
      // Live account updates (usage %) only touch the account chip; the conversation is left alone.
      const acct = $('#chatAcct');
      if (acct) setHTML(acct, acctChip());
    };
    // Lets chatMock.js (dev only) attach its events after loading.
    window.__chatOnEvent = onEvent;

    // "Open in Chat" from the waste report: find the account that has this chat, then open it.
    window.addEventListener('tally-chat-open', async (e) => {
      const sid = e.detail && e.detail.sessionId;
      if (!sid || !api()) return;
      const id = 'cc:' + sid;
      try {
        if (!CH.accounts) CH.accounts = await call('accounts');
        for (const a of CH.accounts || []) {
          if (a.status === 'signed_out') continue;
          const projects = await call('projects', a.id);
          if (projects.some((p) => (p.chats || []).some((c) => c.id === id))) {
            if (CH.accountId !== a.id) await chooseAccount(a.id, true);
            await openChat(id);
            return;
          }
        }
        toast('That chat was not found in your linked accounts.');
      } catch (er) { toast(errText(er) || 'Could not open that chat.'); }
    });
  })();
}
