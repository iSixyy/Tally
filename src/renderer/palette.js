'use strict';
/* global $, E, ICONS, Fmt, Pick, state, main, tally, avatar, go, toast, renderSettings, openAddModal, TallyExt */
// The command palette, Ctrl+K on any page: go to a chat, an account, a folder, a page or a
// setting, or do something, by typing part of its name.
(() => {
  const MAX_ROWS = 60;
  const RECENT = 6;
  const tags = () => ({ page: tr('Page'), chat: tr('Chat'), account: tr('Account'), folder: tr('Folder'), setting: tr('Setting'), action: tr('Action') });
  let chats = []; // of every account; the last list shows until the new one comes
  let folders = [];
  let rows = []; // of the Settings page, read each time it opens
  let list = null; // while it is open

  // Everything comes from what is on the page, so it says the same and in the same language.
  const pages = () => [...document.querySelectorAll('.nav-item')].map((n) => ({
    kind: 'page', name: n.querySelector('span').textContent, icon: n.querySelector('svg').outerHTML, run: () => go(n.dataset.view),
  }));

  const accounts = () => state.accounts.map((a) => {
    const plan = a.profile && a.profile.plan ? a.profile.plan.name : '';
    const s = a.usage && a.usage.session ? tr('Session {n}%', { n: Fmt.pct(a.usage.session.percent) }) : '';
    return { kind: 'account', name: a.label, about: [plan, s].filter(Boolean).join(' · '), icon: avatar(a, 22), run: () => go('detail', a.id) };
  });

  function actions() {
    const chat = TallyExt.chat;
    const press = (id) => () => $(id).click();
    return [
      { name: tr('New chat'), about: chat.folder(), icon: ICONS.plus, run: () => chat.start() },
      { name: tr('New chat in another folder…'), icon: ICONS.folder, run: async () => { const p = await tally.pickWorkDir(); if (p) chat.start(p); } },
      ...chat.actions().map((a) => ({ name: a.about, about: '/' + a.name, icon: ICONS.prompt, run: a.run })),
      { name: tr('Add account'), icon: ICONS.plus, run: openAddModal },
      { name: tr('Refresh all accounts'), about: 'Ctrl+R', icon: ICONS.refresh, run: press('#btnRefreshAll') },
      { name: state.settings.alwaysOnTop ? tr('Stop keeping Tally on top') : tr('Keep Tally on top'), icon: ICONS.pin, run: press('#btnPin') },
    ].map((x) => ({ kind: 'action', ...x }));
  }

  // The rows of the Settings page, read from a copy of it.
  const nameOf = (el) => (el.tagName === 'H3' ? el.firstChild : el).textContent.trim();
  const ROWS = '.set-row .l b:first-child, .panel.settings > h3';
  function settings() {
    const copy = document.createElement('div');
    renderSettings(copy);
    return [...copy.querySelectorAll(ROWS)].map((el) => ({
      kind: 'setting', name: nameOf(el), about: (el.tagName === 'B' && el.nextElementSibling ? el.nextElementSibling.textContent : ''), icon: ICONS.settings, run: () => showSetting(nameOf(el)),
    }));
  }
  function showSetting(name) {
    go('settings');
    const el = [...main.querySelectorAll(ROWS)].find((x) => nameOf(x) === name);
    if (!el) return;
    const row = el.closest('.set-row') || el;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('is-found');
    setTimeout(() => row.classList.remove('is-found'), 1800);
    const control = row.querySelector('.on, button, input, select');
    if (control) control.focus({ preventScroll: true });
  }

  // One account after another: they read the same files, and the first one leaves them read.
  async function loadChats() {
    const seen = new Map();
    const dirs = new Map();
    for (const a of await tally.chat.accounts()) {
      if (a.status === 'signed_out') continue;
      for (const p of await tally.chat.projects(a.id).catch(() => [])) {
        const at = Math.max(0, ...p.chats.map((c) => Number(c.updatedAt) || 0));
        if (!dirs.has(p.folder)) dirs.set(p.folder, { kind: 'folder', name: p.name, about: p.folder, at, icon: ICONS.folder, run: () => TallyExt.chat.start(p.folder) });
        for (const c of p.chats) {
          if (!seen.has(c.id)) seen.set(c.id, { kind: 'chat', name: Fmt.chatTitle(c), folder: p.name, at: Number(c.updatedAt) || 0, icon: ICONS.chat, run: () => openChat(c.id) });
        }
      }
    }
    const newest = (map) => [...map.values()].sort((x, y) => y.at - x.at);
    chats = newest(seen);
    folders = newest(dirs);
  }
  async function openChat(id) {
    try { if (!await TallyExt.chat.show(id)) toast(tr('That chat is not there any more.')); } catch (e) { toast(e.message, 5000); }
  }

  function found(typed) {
    const titled = (section, items) => items.map((x) => ({ ...x, section }));
    if (!typed.trim()) return [...titled(tr('Recent chats'), chats.slice(0, RECENT)), ...titled(tr('Pages'), pages()), ...titled(tr('Accounts'), accounts()), ...titled(tr('Actions'), actions())];
    const kinds = tags();
    return Pick.rank([...actions(), ...pages(), ...chats, ...accounts(), ...folders, ...rows], typed, { more: (x) => `${x.about || ''} ${x.folder || ''} ${kinds[x.kind]}` }).slice(0, MAX_ROWS);
  }

  const about = (x) => (x.kind === 'chat' ? [x.folder, x.at ? Fmt.ago(x.at) : ''].filter(Boolean).join(' · ') : x.about || '');
  const row = (x) => `${x.icon}<b>${E(x.name)}</b><span>${E(about(x))}</span>${x.section ? '' : `<em>${E(tags()[x.kind])}</em>`}`;

  function close() {
    const m = $('#modal');
    list = null;
    m.hidden = true;
    m.innerHTML = '';
    m.onclick = null;
  }

  function choose(x) {
    close();
    setTimeout(x.run, 0); // once the page behind the dialog is back
  }

  function open() {
    const m = $('#modal');
    m.innerHTML = `<div class="modal palette"><h2 hidden>${tr('Go to…')}</h2>
      <label class="pal-in px-input">${ICONS.search}<input id="palIn" placeholder="${tr('Go to a chat, account, folder or setting…')}" aria-label="${tr('Go to…')}" spellcheck="false" autocomplete="off"/></label>
      <div class="pal-list px-scroll" id="palList" aria-label="${tr('Results')}"></div></div>`;
    m.hidden = false;
    rows = settings();
    const input = $('#palIn');
    const mine = list = Pick.list({ box: $('#palList'), input, row, choose });
    const draw = () => { const items = found(input.value); mine.draw(items, items.length ? '' : tr('Nothing with that name.')); };
    m.onclick = (e) => { if (e.target === m) close(); };
    input.oninput = draw;
    input.onkeydown = (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) mine.step(step);
      else if (e.key === 'Enter' && !e.isComposing) { if (mine.current()) choose(mine.current()); } else if (e.key !== 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
    };
    draw();
    input.focus();
    // Chats come from the disk. A choice that was already being made is not moved.
    loadChats().then(() => { if (list === mine && !mine.moved()) draw(); }, () => { /* the rest still works */ });
  }

  $('#btnFind').onclick = open;
  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
    e.preventDefault();
    if (list && !$('#modal').hidden) close(); else if (!$('.shell').inert) open(); // never over another dialog
  });
})();
