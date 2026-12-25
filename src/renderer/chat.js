'use strict';
/* global state, $, E, main, ANIM, setHTML, toast, ICONS, TallyExt, fillTimes, tally */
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

  // Applies a tool event to the message list: completes a pending call or adds a new one.
  function applyTool(messages, ev) {
    const list = messages;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m.role !== 'tool') break;
      const t = m.tools && m.tools[0];
      if (t && t.name === ev.name && t.output == null && ev.output != null) {
        t.output = ev.output;
        t.truncated = !!ev.truncated;
        return { index: i, added: false };
      }
    }
    list.push({ id: 'tool-' + list.length + '-' + Date.now(), role: 'tool', text: '', tools: [{ name: ev.name, input: ev.input, output: ev.output == null ? null : ev.output, truncated: !!ev.truncated }] });
    return { index: list.length - 1, added: true };
  }

  const chatIdOf = (r) => (r && (r.id || r.chatId || (r.chat && r.chat.id))) || null;

  return { esc, tokens, md, meter, groupProjects, applyTool, chatIdOf };
})();

// ---------- page (browser only) ----------
if (typeof document !== 'undefined' && typeof TallyExt !== 'undefined') {
  (() => {
    const { md, meter, groupProjects, applyTool, chatIdOf, tokens } = ChatUI;
    // window.__chatMock only exists when a developer loads chatMock.js by hand.
    const api = () => window.__chatMock || (window.tally && window.tally.chat) || null;
    const brain = () => (window.tally && window.tally.brain) || null;
    const LS = { account: 'tally.chat.account', model: 'tally.chat.model', collapsed: 'tally.chat.collapsed' };

    const CH = {
      accounts: null,
      accountId: localStorage.getItem(LS.account) || null,
      models: null,
      model: (() => { try { return JSON.parse(localStorage.getItem(LS.model) || 'null'); } catch { return null; } })(),
      step: 'account', // account | model | home | chat
      projects: null,
      query: '',
      collapsed: new Set((() => { try { return JSON.parse(localStorage.getItem(LS.collapsed) || '[]'); } catch { return []; } })()),
      newFolder: null,
      suggestion: null,
      open: null, // { chat, messages, context, usage, streaming, streamText, streamIdx, pendingFrame }
      error: null,
    };

    const PROVIDER_MARK = '<svg class="cm-mark" viewBox="0 0 24 24"><rect x="2.5" y="2.5" width="19" height="19" rx="6"/><path d="M7.5 9l3 3-3 3M12.5 15.5h4"/></svg>';
    const IC = {
      send: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
      stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
      branch: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11c0 4-6 3-10 6"/></svg>',
      fold: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
      plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
      x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
      brain: '<svg viewBox="0 0 24 24"><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/></svg>',
      compact: '<svg viewBox="0 0 24 24"><path d="M4 9h16M4 15h16M9 4l3 3 3-3M9 20l3-3 3 3"/></svg>',
      fresh: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/><circle cx="12" cy="12" r="9"/></svg>',
    };

    const accountState = (id) => (typeof state !== 'undefined' && state.accounts ? state.accounts.find((a) => a.id === id) : null);
    const currentAccount = () => (CH.accounts || []).find((a) => a.id === CH.accountId) || null;
    const modelLabel = (id) => ((CH.models || []).find((m) => m.id === id) || {}).label || id || 'Model';
    const folderName = (f) => String(f || '').split(/[\\/]/).filter(Boolean).pop() || f || '';
    const call = async (fn, ...args) => {
      const a = api();
      if (!a || typeof a[fn] !== 'function') throw new Error('The chat engine is not available.');
      return a[fn](...args);
    };

    // ---------- loading ----------
    async function loadAccounts() {
      try { CH.accounts = await call('accounts'); CH.error = null; } catch (e) { CH.accounts = []; CH.error = e.message; }
      if (CH.accountId && !currentAccount()) CH.accountId = null;
      if (CH.accountId) await chooseAccount(CH.accountId, true);
      else { CH.step = 'account'; draw(true); }
    }

    async function chooseAccount(id, quiet) {
      const a = (CH.accounts || []).find((x) => x.id === id);
      if (!a || a.status === 'signed_out') { if (!quiet) toast('That account needs a sign-in first.'); CH.step = 'account'; draw(true); return; }
      CH.accountId = id;
      localStorage.setItem(LS.account, id);
      CH.models = null;
      CH.projects = null;
      CH.step = CH.model && CH.model.accountId === id ? 'home' : 'model';
      draw(true);
      try { CH.models = await call('models', id); } catch (e) { CH.models = []; toast(e.message, 4000); }
      if (CH.model && !CH.models.some((m) => m.id === CH.model.id)) { CH.model = null; CH.step = 'model'; }
      suggest('');
      loadProjects();
      draw(true);
    }

    async function loadProjects() {
      if (!CH.accountId) return;
      try { CH.projects = await call('projects', CH.accountId); } catch { CH.projects = []; }
      drawSide();
      if (CH.step === 'home') drawMain();
    }

    let suggestTimer = null;
    function suggest(text) {
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(async () => {
        try {
          CH.suggestion = await call('routeSuggest', { text, folder: CH.newFolder || (CH.open && CH.open.chat.folder) || null, accountId: CH.accountId });
        } catch { CH.suggestion = null; }
        drawSuggestion();
      }, text ? 400 : 0);
    }

    function pickModel(id) {
      const m = (CH.models || []).find((x) => x.id === id);
      if (!m) return;
      CH.model = { id: m.id, engine: m.engine, accountId: CH.accountId };
      localStorage.setItem(LS.model, JSON.stringify(CH.model));
      CH.step = CH.open ? 'chat' : 'home';
      draw(true);
    }

    // ---------- skeleton ----------
    // full: rebuild the page skeleton; otherwise reuse it (keeps focus and scroll).
    function draw(full) {
      if (full || !$('#chatRoot')) {
        main._html = null;
        main.dataset.ids = '';
        main.innerHTML = `<div class="chat-page ${ANIM}" id="chatRoot"><aside class="chat-side" id="chatSide">
            <div id="chatSideTop"></div>
            <div class="chat-search"><input class="input" id="chatSearch" placeholder="Search chats…" spellcheck="false"/></div>
            <button class="btn chat-newother" data-chat="newother">${IC.plus}New chat in another folder</button>
            <div class="chat-folders" id="chatSideList"></div></aside><section class="chat-main" id="chatMain"></section></div>`;
        $('#chatSearch').value = CH.query;
      }
      $('#chatRoot').classList.toggle('no-side', CH.step === 'account' || !api());
      drawSide();
      drawMain();
    }

    // ---------- side panel: account chip + history in folders ----------
    function drawSide() {
      const top = $('#chatSideTop');
      const el = $('#chatSideList');
      if (!top || !el || CH.step === 'account' || !api()) return;
      const a = currentAccount();
      const live = a ? accountState(a.id) : null;
      const groups = CH.projects ? groupProjects(CH.projects, CH.query) : null;
      const openId = CH.open && CH.open.chat.id;
      const rows = groups == null ? '<div class="hint" style="padding:10px">Loading chats…</div>'
        : groups.length ? groups.map((g) => {
          const shut = CH.collapsed.has(g.folder) && !CH.query;
          return `<div class="cf ${shut ? 'shut' : ''}">
            <div class="cf-head"><button class="cf-toggle" data-chat="fold" data-folder="${E(g.folder)}" title="${E(g.folder)}">${IC.fold}<span>${E(g.name)}</span><em>${g.chats.length}</em></button>
              <button class="icon-btn cf-new" data-chat="newin" data-folder="${E(g.folder)}" title="New chat in ${E(g.name)}">${IC.plus}</button></div>
            <div class="cf-list">${g.chats.map((c) => `<div class="cr ${c.id === openId ? 'on' : ''}">
              <button class="cr-open" data-chat="openchat" data-id="${E(c.id)}" title="${E(c.title || 'Untitled')}"><span class="cr-t">${E(c.title || 'Untitled')}</span>
                <span class="cr-m">${c.source === 'claude-code' ? '<em class="cr-src">CLI</em>' : ''}${c.contextTokens ? tokens(c.contextTokens) + ' ctx · ' : ''}<span data-ago="${Number(c.updatedAt) || ''}"></span></span></button>
              ${c.source === 'tally' ? `<button class="icon-btn cr-del" data-chat="remove" data-id="${E(c.id)}" title="Delete chat">${IC.x}</button>` : ''}</div>`).join('')}</div></div>`;
        }).join('') : `<div class="hint" style="padding:10px">${CH.query ? 'No chat matches.' : 'No chats yet. Start one.'}</div>`;
      setHTML(top, `<button class="ca-chip" data-chat="accounts" title="Change account">${PROVIDER_MARK}<span class="ca-l"><b>${E(a ? a.label : 'Account')}</b><span>${E((a && a.plan) || '')}${live && live.usage && live.usage.session ? ' · ' + Math.round(live.usage.session.percent) + '% session' : ''}</span></span><em>Change</em></button>
        <button class="ca-model" data-chat="models" title="Change model">Model · <b>${E(CH.model ? modelLabel(CH.model.id) : 'choose')}</b></button>`);
      if (setHTML(el, rows)) fillTimes(el);
    }

    // ---------- main area ----------
    function drawMain() {
      const el = $('#chatMain');
      if (!el) return;
      if (!api()) {
        el.innerHTML = `<div class="chat-empty"><div class="chat-empty-ic">${PROVIDER_MARK}</div><h2>Chat engine not available</h2>
          <p>This build of Tally has the Chat page but not its engine yet. Update Tally to chat here.</p></div>`;
        return;
      }
      if (CH.step === 'account') return drawAccounts(el);
      if (CH.step === 'model') return drawModels(el);
      if (CH.step === 'home') return drawHome(el);
      if (CH.step === 'chat') return drawChat(el);
    }

    function drawAccounts(el) {
      const list = CH.accounts;
      const cards = list == null ? '<div class="hint">Loading accounts…</div>'
        : list.length ? list.map((a) => {
          const live = accountState(a.id);
          const s = live && live.usage && live.usage.session ? Math.round(live.usage.session.percent) : null;
          const w = live && live.usage && live.usage.weekly ? Math.round(live.usage.weekly.percent) : null;
          const off = a.status === 'signed_out' || a.status === 'expired';
          return `<button class="ca-card ${off ? 'off' : ''}" data-chat="account" data-id="${E(a.id)}" ${a.status === 'signed_out' ? 'disabled' : ''} style="--c:${E(a.color || '#E4E4E7')}">
            <div class="ca-top">${PROVIDER_MARK}<span class="ca-prov">Claude Code</span>${a.plan ? `<span class="badge">${E(a.plan)}</span>` : ''}</div>
            <b class="ca-name">${E(a.label)}</b>
            <div class="ca-use">${off ? `<span class="hint" style="margin:0">${a.status === 'expired' ? 'Session expired' : 'Not signed in'}</span>`
              : `<span>Session <b>${s == null ? '–' : s + '%'}</b></span><span>Weekly <b>${w == null ? '–' : w + '%'}</b></span>`}</div></button>`;
        }).join('') : '<div class="hint">No accounts yet. Add one from the sidebar.</div>';
      el.innerHTML = `<div class="chat-step"><h1>Chat</h1><p>Choose the account to chat with. Tally keeps the context lean so every message re-reads as little as possible.</p>
        ${CH.error ? `<div class="hint" style="color:#ff8f99">${E(CH.error)}</div>` : ''}
        <div class="ca-grid">${cards}</div></div>`;
    }

    function drawModels(el) {
      const a = currentAccount();
      const models = CH.models;
      el.innerHTML = `<div class="chat-step"><button class="back" data-chat="accounts">${ICONS.back}Accounts</button>
        <h1>Choose a model</h1><p>For <b>${E(a ? a.label : '')}</b>. Lighter models re-read the same context for less.</p>
        <div id="chatSuggest"></div>
        <div class="cm-models">${models == null ? '<div class="hint">Loading models…</div>' : models.length ? models.map((m) => `<button class="cm-model ${CH.model && CH.model.id === m.id ? 'on' : ''}" data-chat="model" data-id="${E(m.id)}">
          <b>${E(m.label || m.id)}</b><span>${m.engine === 'api' ? 'API key' : 'Your Claude Code'}</span><em class="cm-sug-tag" data-sug="${E(m.id)}">Suggested</em></button>`).join('') : '<div class="hint">No models for this account.</div>'}</div></div>`;
      drawSuggestion();
    }

    function drawSuggestion() {
      const s = CH.suggestion;
      document.querySelectorAll('[data-sug]').forEach((t) => t.classList.toggle('show', !!s && t.dataset.sug === s.model));
      const box = $('#chatSuggest');
      if (!box) return;
      const differs = s && s.model && (!CH.model || CH.model.id !== s.model) && (CH.models || []).some((m) => m.id === s.model);
      box.innerHTML = s && s.model ? `<div class="cm-suggest">Suggested: <b>${E(modelLabel(s.model))}</b>${s.reason ? ' — ' + E(s.reason) : ''}${differs && CH.step !== 'model' ? ` <button class="btn hub-dash" data-chat="model" data-id="${E(s.model)}">Use it</button>` : ''}</div>` : '';
    }

    function drawHome(el) {
      const typed = ($('#chatInput') || {}).value || '';
      const folders = (CH.projects || []).map((p) => p.folder);
      if (!CH.newFolder && folders.length) CH.newFolder = folders[0];
      el.innerHTML = `<div class="chat-step chat-home"><h1>New chat</h1>
        <p>Model <b>${E(CH.model ? modelLabel(CH.model.id) : '')}</b> · <button class="linkish" data-chat="models">change</button></p>
        <div class="field"><label>Folder</label><div class="row-inline">
          <select class="input" id="chatFolder">${folders.map((f) => `<option value="${E(f)}" ${f === CH.newFolder ? 'selected' : ''}>${E(folderName(f))} — ${E(f)}</option>`).join('')}
            ${CH.newFolder && !folders.includes(CH.newFolder) ? `<option value="${E(CH.newFolder)}" selected>${E(folderName(CH.newFolder))} — ${E(CH.newFolder)}</option>` : ''}</select>
          <button class="btn" data-chat="pickfolder">${ICONS.folder}Browse…</button></div></div>
        <div id="chatSuggest"></div>
        ${composer('Ask anything about this folder…')}</div>`;
      drawSuggestion();
      const t = $('#chatInput');
      if (t) { t.value = typed; t.focus(); }
    }

    function composer(placeholder) {
      const busy = CH.open && CH.open.streaming;
      return `<div class="chat-composer"><textarea class="input" id="chatInput" rows="3" placeholder="${E(placeholder)}" spellcheck="true"></textarea>
        ${busy ? `<button class="btn" data-chat="stop" title="Stop">${IC.stop}Stop</button>` : `<button class="btn primary" data-chat="send" title="Send (Enter)">${IC.send}Send</button>`}</div>
        <div class="hint chat-kbd">Enter to send · Shift+Enter for a new line</div>`;
    }

    // ---------- conversation ----------
    function messageHtml(m, i) {
      if (m.role === 'summary') {
        return `<div class="cm-div" data-i="${i}"><span>${E(m.text && m.text.startsWith('Context compacted') ? m.text.split('\n')[0] : 'Context compacted')}</span>
          ${m.summary ? `<details><summary>Summary kept</summary><div class="cm-body">${md(m.summary)}</div></details>` : ''}</div>`;
      }
      if (m.role === 'tool') {
        const t = (m.tools && m.tools[0]) || {};
        const input = typeof t.input === 'string' ? t.input : JSON.stringify(t.input == null ? '' : t.input, null, 1);
        return `<details class="cm-tool" data-i="${i}"><summary><span class="cm-tool-n">${E(t.name || 'tool')}</span><span class="cm-tool-i">${E(String(input || '').replace(/\s+/g, ' ').slice(0, 90))}</span>
          ${t.output == null ? '<em class="cm-run">running…</em>' : ''}${t.truncated ? '<em class="cm-trunc">trimmed</em>' : ''}</summary>
          <pre class="cm-code"><code>${E(String(input || '').slice(0, 4000))}</code></pre>${t.output != null ? `<pre class="cm-code out"><code>${E(String(t.output).slice(0, 8000))}</code></pre>` : ''}</details>`;
      }
      if (m.role === 'permission') {
        return `<div class="cm-perm" data-i="${i}" data-req="${E(m.requestId)}"><div><b>${E(m.tool || 'A tool')}</b> wants to run</div>
          <pre class="cm-code"><code>${E(typeof m.input === 'string' ? m.input : JSON.stringify(m.input, null, 1)).slice(0, 3000)}</code></pre>
          ${m.answer ? `<div class="hint" style="margin:0">${m.answer === 'allow' ? 'Allowed' : 'Denied'}</div>`
            : `<div class="cm-perm-a"><button class="btn primary" data-chat="allow" data-req="${E(m.requestId)}">Allow</button><button class="btn" data-chat="deny" data-req="${E(m.requestId)}">Deny</button></div>`}</div>`;
      }
      if (m.role === 'error') return `<div class="cm-err" data-i="${i}">${E(m.text)}</div>`;
      const branches = (m.branches || []).map((b) => `<button class="linkish" data-chat="openchat" data-id="${E(b)}">${IC.branch}branch</button>`).join(' ');
      const meta = (m.usage ? `<span>${tokens((m.usage.input || 0) + (m.usage.cacheRead || 0) + (m.usage.cacheWrite || 0))} in · ${tokens(m.usage.output)} out</span>` : '')
        + (m.id && !String(m.id).startsWith('local-') ? `<button class="linkish cm-branch" data-chat="branch" data-mid="${E(m.id)}" title="Ask from this point in a new chat, without the rest of the history">${IC.branch}Branch</button>` : '')
        + branches;
      return `<div class="cm-msg ${m.role === 'user' ? 'me' : 'ai'}" data-i="${i}">
        <div class="cm-body">${m.role === 'user' ? `<p>${E(m.text).replace(/\n/g, '<br/>')}</p>` : md(m.text)}</div>${meta ? `<div class="cm-meta">${meta}</div>` : ''}</div>`;
    }

    function meterHtml() {
      const o = CH.open;
      const mt = meter(o.usage, o.context && o.context.budget);
      const ctx = o.usage ? mt.context : (o.context && o.context.tokens) || 0;
      const budget = mt.budget || (o.context && o.context.budget) || 0;
      const pct = budget ? Math.min(100, (ctx / budget) * 100) : 0;
      const warn = budget && pct >= 80;
      const segs = mt.segments.map((s) => `<span class="mt-${s.key}" style="width:${s.pct}%" title="${E(s.label)}: ${tokens(s.value)}"></span>`).join('');
      return `<div class="cm-meter ${warn ? 'warn' : ''}">
        <div class="mt-row"><span>Context <b>${tokens(ctx)}</b>${budget ? ` of ${tokens(budget)}` : ''}</span>
          <div class="mt-ctx"><span style="width:${pct}%"></span></div>
          ${o.usage ? `<span class="mt-last">Last message: ${mt.segments.filter((s) => s.value).map((s) => `<i class="mt-dot mt-${s.key}"></i>${E(s.label)} ${tokens(s.value)}`).join(' · ')}</span>` : ''}</div>
        ${o.usage ? `<div class="mt-split">${segs}</div>` : ''}
        ${warn ? `<div class="mt-warn">This chat re-reads ${tokens(ctx)} tokens per message — compact it or start fresh.</div>` : ''}</div>`;
    }

    function headHtml() {
      const o = CH.open;
      const c = o.chat;
      const b = brain();
      return `<div class="ch-top"><div class="ch-t"><button class="ch-title" data-chat="rename" title="Rename">${E(c.title || 'New chat')}</button>
          <span class="hint" style="margin:0">${E(folderName(c.folder))}${c.parentId ? ` · <button class="linkish" data-chat="openchat" data-id="${E(c.parentId)}">${IC.branch}from another chat</button>` : ''}</span></div>
        <div class="ch-acts">
          <select class="input ch-model" id="chatModelSel" title="Model">${(CH.models || []).map((m) => `<option value="${E(m.id)}" ${m.id === (c.model || (CH.model && CH.model.id)) ? 'selected' : ''}>${E(m.label || m.id)}</option>`).join('')}</select>
          ${b && typeof b.openMemory === 'function' ? `<button class="btn" data-chat="memory" title="Project memory">${IC.brain}Memory</button>` : ''}
          <button class="btn" data-chat="compact" title="Summarise and continue with a small context" ${o.streaming ? 'disabled' : ''}>${IC.compact}Compact</button>
          <button class="btn" data-chat="fresh" title="New chat in this folder with the same model">${IC.fresh}Start fresh</button>
        </div></div><div id="chatMeter">${meterHtml()}</div>`;
    }

    function drawChat(el) {
      const o = CH.open;
      if (!o) { CH.step = 'home'; return drawHome(el); }
      el.innerHTML = `<div class="ch-wrap"><div id="chatHead">${headHtml()}</div>
        <div class="ch-msgs" id="chatMsgs">${o.messages.map(messageHtml).join('') || '<div class="hint chat-first">Say hello. The first message sets up the context.</div>'}</div>
        <div id="chatComposer">${composer('Message…')}</div></div>`;
      scrollDown(true);
      const t = $('#chatInput');
      if (t) t.focus();
    }

    const refreshHead = () => { const h = $('#chatHead'); if (h && CH.open) h.innerHTML = headHtml(); };
    const refreshMeter = () => { const m = $('#chatMeter'); if (m && CH.open) m.innerHTML = meterHtml(); };
    const refreshComposer = () => {
      const c = $('#chatComposer');
      if (!c) return;
      const t = $('#chatInput');
      const keep = t ? t.value : '';
      c.innerHTML = composer('Message…');
      const n = $('#chatInput');
      if (n) { n.value = keep; n.focus(); }
    };

    function scrollDown(force) {
      const box = $('#chatMsgs');
      if (!box) return;
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
      if (force || near) box.scrollTop = box.scrollHeight;
    }

    function appendMessage(m) {
      const box = $('#chatMsgs');
      if (!box) return;
      const first = box.querySelector('.chat-first');
      if (first) first.remove();
      const i = CH.open.messages.indexOf(m);
      box.insertAdjacentHTML('beforeend', messageHtml(m, i));
      scrollDown();
    }

    function replaceMessage(i) {
      const box = $('#chatMsgs');
      const el = box && box.querySelector(`[data-i="${i}"]`);
      if (!el) return appendMessage(CH.open.messages[i]);
      el.outerHTML = messageHtml(CH.open.messages[i], i);
    }

    // Streaming: only the growing message is touched, at most once per frame.
    function paintStream() {
      const o = CH.open;
      if (!o) return;
      o.pendingFrame = 0;
      const box = $('#chatMsgs');
      if (!box) return;
      let el = box.querySelector('.cm-msg.streaming');
      if (!el) {
        const first = box.querySelector('.chat-first');
        if (first) first.remove();
        box.insertAdjacentHTML('beforeend', '<div class="cm-msg ai streaming"><div class="cm-body"></div><div class="cm-meta"><span class="cm-typing">writing…</span></div></div>');
        el = box.querySelector('.cm-msg.streaming');
      }
      el.querySelector('.cm-body').innerHTML = md(o.streamText);
      scrollDown();
    }

    function endStream() {
      const box = $('#chatMsgs');
      const el = box && box.querySelector('.cm-msg.streaming');
      if (el) el.remove();
      if (CH.open) CH.open.streamText = '';
    }

    async function openChat(id) {
      if (!id) return;
      try {
        const r = await call('open', id);
        CH.open = { chat: r.chat, messages: r.messages || [], context: r.context || null, usage: null, streaming: false, streamText: '', pendingFrame: 0 };
        const last = [...CH.open.messages].reverse().find((m) => m.usage);
        if (last) CH.open.usage = { ...last.usage, budget: (r.context && r.context.budget) || last.usage.budget };
        CH.step = 'chat';
        draw(false);
      } catch (e) { toast(e.message || 'Could not open that chat.', 4000); }
    }

    async function startChat(text) {
      const folder = ($('#chatFolder') && $('#chatFolder').value) || CH.newFolder;
      if (!folder) { toast('Choose a folder first.'); return; }
      if (!CH.model) { CH.step = 'model'; draw(true); return; }
      try {
        const chat = await call('create', { accountId: CH.accountId, folder, model: CH.model.id, engine: CH.model.engine });
        const id = ChatUI.chatIdOf(chat);
        await openChat(id);
        if (text) await sendText(text);
        loadProjects();
      } catch (e) { toast(e.message || 'Could not start the chat.', 4000); }
    }

    async function sendText(text) {
      const o = CH.open;
      if (!o || !text.trim() || o.streaming) return;
      const m = { id: 'local-' + Date.now(), role: 'user', text, at: Date.now() };
      o.messages.push(m);
      appendMessage(m);
      o.streaming = true;
      o.streamText = '';
      refreshComposer();
      refreshHead();
      try {
        const r = await call('send', { chatId: o.chat.id, text });
        // Writing in a Claude Code chat makes it a Tally chat with a new id.
        if (r && r.chatId && CH.open === o && o.chat.id !== r.chatId) { o.chat.id = r.chatId; loadProjects(); }
      } catch (e) { onEvent({ chatId: o.chat.id, type: 'error', message: e.message }); }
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
          endStream();
          o.messages.push(msg);
          if (here) appendMessage(msg);
          break;
        }
        case 'usage':
          o.usage = { input: ev.input, cacheRead: ev.cacheRead, cacheWrite: ev.cacheWrite, output: ev.output, contextTokens: ev.contextTokens, budget: ev.budget };
          if (ev.budget) o.context = { ...(o.context || {}), budget: ev.budget, tokens: ev.contextTokens };
          if (here) refreshMeter();
          break;
        case 'permission': {
          const p = { id: 'perm-' + ev.requestId, role: 'permission', requestId: ev.requestId, tool: ev.tool, input: ev.input };
          o.messages.push(p);
          if (here) appendMessage(p);
          break;
        }
        case 'compacted': {
          const before = o.usage ? meter(o.usage).context : (o.context && o.context.tokens) || 0;
          const after = Math.round(String(ev.summary || '').length / 4);
          const d = { id: 'sum-' + Date.now(), role: 'summary', text: `Context compacted: ${tokens(before)} → ${tokens(after)}`, summary: ev.summary || '' };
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
          if (here) { refreshComposer(); refreshHead(); }
          loadProjects();
          break;
        case 'error': {
          endStream();
          o.streaming = false;
          const er = { id: 'err-' + Date.now(), role: 'error', text: ev.message || 'Something went wrong.' };
          o.messages.push(er);
          if (here) { appendMessage(er); refreshComposer(); refreshHead(); }
          break;
        }
      }
    }

    // ---------- modals ----------
    function textModal({ title, text, placeholder, value = '', ok = 'Save', multiline }) {
      return new Promise((resolve) => {
        const m = $('#modal');
        const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
        m.innerHTML = `<div class="modal"><h2>${E(title)}</h2>${text ? `<p>${E(text)}</p>` : ''}
          <div class="field">${multiline ? `<textarea class="input" id="chatModalIn" rows="4" placeholder="${E(placeholder || '')}">${E(value)}</textarea>`
            : `<input class="input" id="chatModalIn" maxlength="120" placeholder="${E(placeholder || '')}" value="${E(value)}"/>`}</div>
          <div class="modal-actions"><button class="btn" data-act="mclose">Cancel</button><button class="btn primary" id="fgo">${E(ok)}</button></div></div>`;
        m.hidden = false;
        const input = $('#chatModalIn');
        input.focus();
        if (!multiline) input.select();
        m.onclick = (e) => {
          if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(null); return; }
          if (e.target.closest('#fgo')) close(input.value);
        };
      });
    }

    // ---------- clicks and keys ----------
    document.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-chat]');
      if (!b || !b.closest('#chatRoot')) return;
      e.stopPropagation();
      const o = CH.open;
      switch (b.dataset.chat) {
        case 'account': chooseAccount(b.dataset.id); break;
        case 'accounts': CH.step = 'account'; CH.open = null; draw(true); break;
        case 'models': CH.step = 'model'; draw(false); break;
        case 'model': pickModel(b.dataset.id); break;
        case 'fold': {
          const f = b.dataset.folder;
          if (!CH.collapsed.delete(f)) CH.collapsed.add(f);
          localStorage.setItem(LS.collapsed, JSON.stringify([...CH.collapsed]));
          drawSide();
          break;
        }
        case 'openchat': openChat(b.dataset.id); break;
        case 'newin': CH.open = null; CH.newFolder = b.dataset.folder; CH.step = CH.model ? 'home' : 'model'; draw(false); break;
        case 'newother':
        case 'pickfolder': {
          const p = await tally.pickWorkDir();
          if (!p) break;
          CH.open = null;
          CH.newFolder = p;
          CH.step = CH.model ? 'home' : 'model';
          draw(false);
          break;
        }
        case 'send': {
          const t = $('#chatInput');
          const text = t ? t.value : '';
          if (!text.trim()) break;
          if (t) t.value = '';
          if (CH.step === 'home') startChat(text);
          else sendText(text);
          break;
        }
        case 'stop': if (o) { try { await call('stop', o.chat.id); } catch (er) { toast(er.message); } } break;
        case 'allow':
        case 'deny': {
          if (!o) break;
          const allow = b.dataset.chat === 'allow';
          const p = o.messages.find((x) => x.role === 'permission' && x.requestId === b.dataset.req);
          if (p) { p.answer = allow ? 'allow' : 'deny'; replaceMessage(o.messages.indexOf(p)); }
          try { await call('permission', { chatId: o.chat.id, requestId: b.dataset.req, allow }); } catch (er) { toast(er.message); }
          break;
        }
        case 'compact':
          if (!o || o.streaming) break;
          toast('Compacting…');
          try { await call('compact', o.chat.id); } catch (er) { toast(er.message, 4000); }
          break;
        case 'fresh': if (o) { CH.newFolder = o.chat.folder; CH.open = null; CH.step = 'home'; draw(false); } break;
        case 'branch': {
          if (!o) break;
          const text = await textModal({ title: 'Branch from here', text: 'Opens a new chat with the conversation up to this message, so the rest of the history is not re-read.', placeholder: 'What do you want to ask?', ok: 'Branch', multiline: true });
          if (text == null) break;
          try {
            const r = await call('branch', { chatId: o.chat.id, messageId: b.dataset.mid, text });
            const id = chatIdOf(r);
            loadProjects();
            if (id) openChat(id);
          } catch (er) { toast(er.message, 4000); }
          break;
        }
        case 'rename': {
          if (!o) break;
          const title = await textModal({ title: 'Rename chat', value: o.chat.title || '', ok: 'Save' });
          if (title == null || !title.trim()) break;
          try { await call('rename', { chatId: o.chat.id, title: title.trim() }); o.chat.title = title.trim(); refreshHead(); loadProjects(); } catch (er) { toast(er.message); }
          break;
        }
        case 'remove':
          if (!confirm('Delete this chat from Tally?')) break;
          try {
            await call('remove', b.dataset.id);
            if (o && o.chat.id === b.dataset.id) { CH.open = null; CH.step = 'home'; drawMain(); }
            loadProjects();
          } catch (er) { toast(er.message); }
          break;
        case 'memory': { const br = brain(); if (br && typeof br.openMemory === 'function') br.openMemory(o ? o.chat.folder : CH.newFolder); break; }
      }
    });

    document.addEventListener('change', async (e) => {
      if (e.target.id === 'chatModelSel' && CH.open) {
        const id = e.target.value;
        try { await call('setModel', { chatId: CH.open.chat.id, model: id }); CH.open.chat.model = id; toast('Model: ' + modelLabel(id)); } catch (er) { toast(er.message); }
      }
      if (e.target.id === 'chatFolder') { CH.newFolder = e.target.value; suggest(($('#chatInput') || {}).value || ''); }
    });

    document.addEventListener('input', (e) => {
      if (e.target.id === 'chatSearch') { CH.query = e.target.value; drawSide(); }
      if (e.target.id === 'chatInput' && CH.step === 'home') suggest(e.target.value);
    });

    document.addEventListener('keydown', (e) => {
      if (e.target.id !== 'chatInput' || e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      const send = document.querySelector('#chatRoot [data-chat="send"]');
      if (send) send.click();
    });

    // ---------- view hook ----------
    let started = false;
    TallyExt.views.chat = (full) => {
      if (!started || full || !$('#chatRoot')) {
        if (!started) {
          started = true;
          const a = api();
          if (a && typeof a.onEvent === 'function') a.onEvent(onEvent);
          draw(true);
          loadAccounts();
          return;
        }
        draw(true);
        if (CH.step !== 'account' && !CH.projects) loadProjects();
        return;
      }
      // Live account updates (usage %) only touch the side panel; the conversation is left alone.
      drawSide();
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
      } catch (er) { toast(er.message || 'Could not open that chat.'); }
    });
  })();
}
