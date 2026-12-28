'use strict';
// Tally v1.3 UI: Claude Code integration (MCP server, status line). Loaded after app.js, whose helpers
// (state, $, E, toast, avatar, ICONS, TallyExt…) are shared through the page's global scope.

const V13 = {
  call: (channel, ...args) => tally.v13(channel, ...args),
};

// ---------- Settings: Claude Code integration ----------
TallyExt.settings.push(() => `<div class="panel settings ${ANIM}" id="v13Integration"><h3>${tr('Claude Code integration')}</h3>
  <div class="hint" style="margin:0 0 6px">${tr("Let Claude Code read Tally's data. <b>MCP server</b>: Claude can ask for your limits, saved chats and activity (read-only, no tokens or emails). <b>Status line</b>: each terminal shows its account's plan and session/weekly use.")}</div>
  <div class="int-list" id="v13IntList"><div class="hint">${tr('Loading…')}</div></div>
  <div class="hint" style="margin:10px 0 0">${tr('Changes apply to new Claude Code sessions. Each change backs up the file it edits first.')}</div>
</div>`);

function chip(kind, text) {
  return `<em class="int-chip ${kind}">${E(text)}</em>`;
}

async function fillIntegration() {
  const box = $('#v13IntList');
  if (!box) return;
  let rows;
  try { rows = await V13.call('v13:integration:list'); } catch (e) { box.innerHTML = `<div class="hint">${E(e.message)}</div>`; return; }
  if (!rows.length) { box.innerHTML = `<div class="hint">${tr('Add an account first.')}</div>`; return; }
  box.style.setProperty('--int-cols', 2);
  box.innerHTML = `<div class="int-row int-head"><span></span><span>${tr('MCP server')}</span><span>${tr('Status line')}</span></div>` + rows.map((r) => {
    const a = acc(r.id) || r;
    const mcp = r.mcp.error ? chip('err', tr('Config unreadable'))
      : r.mcp.ours ? chip('on', tr('Added')) : r.mcp.installed ? chip('err', tr('Name in use')) : chip('', tr('Off##integration'));
    const mcpBtn = r.mcp.ours
      ? `<button class="btn" data-v13="mcp-remove" data-id="${r.id}">${tr('Remove')}</button>`
      : `<button class="btn" data-v13="mcp-add" data-id="${r.id}" ${r.mcp.installed || r.mcp.error ? 'disabled' : ''}>${tr('Add')}</button>`;
    const sl = r.statusLine;
    const slChip = sl.state === 'error' ? chip('err', tr('Settings unreadable'))
      : sl.state === 'ours' ? chip('on', sl.chained ? tr('On · after yours') : tr('On##status line'))
        : sl.state === 'other' ? chip('warn', tr('Custom##status line')) : chip('', tr('Off##integration'));
    const slBtn = sl.state === 'ours'
      ? `<button class="btn" data-v13="sl-disable" data-id="${r.id}">${tr('Turn off')}</button>`
      : `<button class="btn" data-v13="sl-enable" data-id="${r.id}" ${sl.state === 'error' ? 'disabled' : ''}>${tr('Turn on')}</button>`;
    return `<div class="int-row"><span class="int-acc">${avatar(a, 26)}<b>${E(r.label)}</b></span><span class="int-cell">${mcp}${mcpBtn}</span><span class="int-cell">${slChip}${slBtn}</span></div>`;
  }).join('');
}

// Fill the panel whenever Settings is drawn.
const v13Observer = new MutationObserver(() => {
  const box = $('#v13IntList');
  if (box && !box.dataset.filled) { box.dataset.filled = '1'; fillIntegration(); }
});
v13Observer.observe(main, { childList: true });

async function v13Action(btn) {
  const id = btn.dataset.id;
  const what = btn.dataset.v13;
  btn.disabled = true;
  let r;
  try {
    if (what === 'mcp-add') r = await V13.call('v13:mcp:add', id);
    else if (what === 'mcp-remove') r = await V13.call('v13:mcp:remove', id);
    else return V13.handlers[what] && V13.handlers[what](btn);
  } finally { btn.disabled = false; }
  if (r && r.ok) toast(what === 'mcp-add' ? tr('Tally added to Claude Code for this account') : tr('Tally removed from Claude Code for this account'), 3500);
  else if (r) toast(r.error || tr('Could not change the Claude Code config'), 6000);
  fillIntegration();
}

// The account already has a status line: ask before touching it.
function askStatusLine(id, current) {
  return new Promise((resolve) => {
    const m = $('#modal');
    const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
    m.innerHTML = `<div class="modal"><h2>${tr('This account has a status line')}</h2>
      <p>${tr('It runs {command}. What should Tally do?', { command: `<span class="path">${E(current || tr('a custom command'))}</span>` })}</p>
      <div class="opt-grid">
        <button class="opt" data-mode="chain"><b>${tr('Show both')}</b><span>${tr("Keep yours and add Tally's plan and limits after it.")}</span></button>
        <button class="opt" data-mode="replace"><b>${tr('Replace it')}</b><span>${tr("Show only Tally's line. Yours comes back when you turn Tally's off.")}</span></button>
      </div>
      <div class="modal-actions"><button class="btn" data-mode="">${tr('Cancel')}</button></div></div>`;
    m.hidden = false;
    m.onclick = (e) => {
      if (e.target === m) return close(null);
      const b = e.target.closest('[data-mode]');
      if (b) close(b.dataset.mode || null);
    };
  });
}

V13.handlers = {
  'sl-enable': async (btn) => {
    const id = btn.dataset.id;
    let r = await V13.call('v13:statusline:enable', { id });
    if (r && r.code === 'HAS_STATUS_LINE') {
      const mode = await askStatusLine(id, r.current);
      if (!mode) return;
      r = await V13.call('v13:statusline:enable', { id, mode });
    }
    if (r && r.ok) toast(tr('Status line on. It shows in new Claude Code sessions of this account.'), 4000);
    else if (r) toast(r.error || tr('Could not change the status line'), 6000);
    fillIntegration();
  },
  'sl-disable': async (btn) => {
    const r = await V13.call('v13:statusline:disable', btn.dataset.id);
    if (r && r.ok) toast(r.restored ? tr('Status line off. Your previous one is back.') : tr('Status line off.'), 3500);
    else if (r) toast(r.error || tr('Could not change the status line'), 6000);
    fillIntegration();
  },
};

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-v13]');
  if (!btn || btn.disabled) return;
  e.preventDefault();
  v13Action(btn);
});

// ---------- Settings: sync configuration between accounts ----------
TallyExt.settings.push(() => `<div class="panel settings ${ANIM}"><h3>${tr('Sync configuration')}</h3>
  <div class="set-row"><div class="l"><b>${tr('Copy settings between accounts')}</b><span>${tr('Copy chosen settings.json keys, MCP servers, agents, commands and skills from one account to others. You see a preview first, everything is backed up, and any sync can be undone. Sign-ins and chats are never copied.')}</span></div><button class="btn" data-v13="sync-open">${tr('Sync…')}</button></div>
  <div id="v13SyncHistory"></div>
</div>`);

async function fillSyncHistory() {
  const box = $('#v13SyncHistory');
  if (!box) return;
  let rows = [];
  try { rows = await V13.call('v13:sync:history'); } catch { /* none */ }
  const items = rows.flatMap((r) => r.backups.map((b) => ({ ...b, id: r.id, label: r.label })));
  box.innerHTML = items.length ? `<div class="side-label">${tr('Recent syncs')}</div>` + items.slice(0, 8).map((b) => `
    <div class="share-row"><span>${E(b.label)} <em class="hint" style="margin:0;font-style:normal">${tr('from {account}', { account: E(b.from) })} · ${trn(b.count, '{n} change', '{n} changes')} · ${Fmt.ago(b.at)}</em></span>
      ${b.undone ? `<em class="int-chip">${tr('Undone')}</em>` : `<button class="btn" data-v13="sync-undo" data-id="${b.id}" data-stamp="${E(b.stamp)}">${tr('Undo')}</button>`}</div>`).join('') : '';
}

const v13SyncObserver = new MutationObserver(() => {
  const box = $('#v13SyncHistory');
  if (box && !box.dataset.filled) { box.dataset.filled = '1'; fillSyncHistory(); }
});
v13SyncObserver.observe(main, { childList: true });

function openSyncModal() {
  const m = $('#modal');
  const list = state.accounts;
  if (list.length < 2) { toast(tr('Add a second account to sync settings between them.')); return; }
  const sel = { source: list[0].id, targets: new Set(), settingsKeys: new Set(), mcpServers: new Set(), dirs: new Set() };
  let opts = null;
  let preview = null;
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  const check = (group, value, label, on) => `<label class="check v13-check"><input type="checkbox" data-group="${group}" value="${E(value)}" ${on ? 'checked' : ''}/> ${label}</label>`;

  const draw = () => {
    const optsHtml = !opts ? `<div class="hint">${tr('Loading…')}</div>` : opts.error ? `<div class="hint">${E(opts.error)}</div>` : `
      <div class="v13-sync-cols">
        <div><div class="side-label">${tr('settings.json keys')}</div>${opts.settingsKeys.length ? opts.settingsKeys.map((k) => check('settingsKeys', k, `<code>${E(k)}</code>${k === 'env' ? ` <em class="int-chip warn">${tr('may hold keys')}</em>` : ''}`, sel.settingsKeys.has(k))).join('') : `<div class="hint">${tr('None')}</div>`}</div>
        <div><div class="side-label">${tr('MCP servers')}</div>${opts.mcpServers.length ? opts.mcpServers.map((k) => check('mcpServers', k, `<code>${E(k)}</code>`, sel.mcpServers.has(k))).join('') : `<div class="hint">${tr('None')}</div>`}</div>
        <div><div class="side-label">${tr('Folders')}</div>${['agents', 'commands', 'skills'].map((d) => check('dirs', d, `${d}/ <span class="hint" style="margin:0">${trn(opts.dirs[d], '{n} file', '{n} files')}</span>`, sel.dirs.has(d))).join('')}</div>
      </div>`;
    const previewHtml = !preview ? '' : `<div class="v13-preview">${preview.map((t) => {
      if (t.error) return `<div class="share-row"><span>${E(t.label || '')}</span><em class="int-chip err">${E(t.error)}</em></div>`;
      const todo = t.changes.filter((c) => c.action !== 'same');
      return `<div class="v13-preview-acc"><b>${E(t.label)}</b> <span class="hint" style="margin:0">${todo.length ? trn(todo.length, '{n} change', '{n} changes') : tr('already the same')}</span>
        ${todo.length ? `<ul>${todo.slice(0, 40).map((c) => `<li><em class="int-chip ${c.action === 'add' ? 'on' : 'warn'}">${c.action === 'add' ? tr('add') : tr('update')}</em> ${c.kind === 'setting' ? tr('setting') : c.kind === 'mcp' ? tr('MCP server') : tr('file')} <code>${E(c.name)}</code></li>`).join('')}${todo.length > 40 ? `<li class="hint">${tr('…and {n} more', { n: todo.length - 40 })}</li>` : ''}</ul>` : ''}</div>`;
    }).join('')}</div>`;
    m.innerHTML = `<div class="modal v13-sync">
      <h2>${tr('Sync configuration')}</h2><p>${tr('Copy from one account to others. Nothing changes until you press Apply.')}</p>
      <div class="field"><label>${tr('From')}</label><div class="seg">${list.map((a) => `<button class="${a.id === sel.source ? 'on' : ''}" data-src="${a.id}">${E(a.label)}</button>`).join('')}</div></div>
      <div class="field"><label>${tr('To')}</label><div>${list.filter((a) => a.id !== sel.source).map((a) => check('targets', a.id, E(a.label), sel.targets.has(a.id))).join('')}</div></div>
      ${optsHtml}
      ${previewHtml}
      <div class="modal-actions"><button class="btn" data-sync="cancel">${tr('Cancel')}</button><button class="btn" data-sync="preview">${tr('Preview')}</button><button class="btn primary" data-sync="apply" ${preview ? '' : 'disabled'}>${tr('Apply')}</button></div>
    </div>`;
  };

  const loadOptions = async () => {
    opts = null; preview = null; draw();
    const r = await V13.call('v13:sync:options', sel.source);
    opts = r.ok ? r : { error: r.error };
    draw();
  };
  const selection = () => ({ settingsKeys: [...sel.settingsKeys], mcpServers: [...sel.mcpServers], dirs: [...sel.dirs] });
  const ready = () => {
    if (!sel.targets.size) { toast(tr('Choose at least one account to copy to.')); return false; }
    if (!sel.settingsKeys.size && !sel.mcpServers.size && !sel.dirs.size) { toast(tr('Choose what to copy.')); return false; }
    return true;
  };

  m.hidden = false;
  loadOptions();
  m.onclick = async (e) => {
    if (e.target === m) return close();
    const src = e.target.closest('[data-src]');
    if (src) { sel.source = src.dataset.src; sel.targets.delete(sel.source); sel.settingsKeys.clear(); sel.mcpServers.clear(); sel.dirs.clear(); loadOptions(); return; }
    const box = e.target.closest('input[data-group]');
    if (box) { const set = sel[box.dataset.group]; if (box.checked) set.add(box.value); else set.delete(box.value); preview = null; draw(); return; }
    const b = e.target.closest('[data-sync]');
    if (!b) return;
    if (b.dataset.sync === 'cancel') return close();
    if (!ready()) return;
    const args = { sourceId: sel.source, targetIds: [...sel.targets], selection: selection() };
    if (b.dataset.sync === 'preview') {
      const r = await V13.call('v13:sync:preview', args);
      preview = r.ok ? r.targets : null;
      if (!r.ok) toast(r.error, 5000);
      draw();
    } else if (b.dataset.sync === 'apply') {
      b.disabled = true;
      const r = await V13.call('v13:sync:apply', args);
      if (!r.ok) { toast(r.error, 6000); b.disabled = false; return; }
      const failed = r.results.filter((x) => x.error);
      const changed = r.results.reduce((n, x) => n + (x.changed || 0), 0);
      close();
      toast(failed.length ? `${failed.map((x) => x.label).join(', ')}: ${failed[0].error}` : trn(changed, 'Synced: {n} change. You can undo it in Settings.', 'Synced: {n} changes. You can undo it in Settings.'), 6000);
      const hist = $('#v13SyncHistory');
      if (hist) fillSyncHistory();
    }
  };
}

V13.handlers['sync-open'] = () => openSyncModal();
V13.handlers['sync-undo'] = async (btn) => {
  const r = await V13.call('v13:sync:undo', { id: btn.dataset.id, stamp: btn.dataset.stamp });
  toast(r.ok ? trn(r.restored, 'Undone: {n} change restored.', 'Undone: {n} changes restored.') : r.error, 5000);
  fillSyncHistory();
};

// ---------- Library: prompts and CLAUDE.md templates ----------
const lib = { items: null, tab: 'prompt', q: '', tag: '' };

async function loadLibrary() {
  const r = await V13.call('v13:library:list');
  lib.items = r.ok ? r.items : [];
  if (!r.ok) toast(r.error, 5000);
  drawLibraryList();
}

TallyExt.views.library = (full) => {
  if (!full && $('#libList')) return; // nothing here depends on account updates
  main._html = null;
  main.dataset.ids = '';
  main.innerHTML = `<div class="page-head"><div><h1>${tr('Library')}</h1><p>${tr('Prompts and CLAUDE.md templates you reuse across projects and accounts.')}</p></div>
      <button class="btn primary" data-v13="lib-new">${ICONS.plus}${tr('New##prompt or template')}</button></div>
    <div class="row-inline lib-bar ${ANIM}">
      <div class="seg" id="libTabs"></div>
      <input class="input" id="libSearch" placeholder="${tr('Search…')}" value="${E(lib.q)}"/>
    </div>
    <div class="lib-tags" id="libTags"></div>
    <div class="lib-list ${ANIM}" id="libList"><div class="hint">${tr('Loading…')}</div></div>`;
  $('#libSearch').oninput = (e) => { lib.q = e.target.value; drawLibraryList(); };
  loadLibrary();
};

function drawLibraryList() {
  const listBox = $('#libList');
  if (!listBox || !lib.items) return;
  const ofTab = lib.items.filter((i) => i.kind === lib.tab);
  $('#libTabs').innerHTML = [['prompt', tr('Prompts')], ['claudemd', tr('CLAUDE.md templates')]].map(([k, l]) =>
    `<button class="${lib.tab === k ? 'on' : ''}" data-libtab="${k}">${l} <span class="hint" style="margin:0">${lib.items.filter((i) => i.kind === k).length}</span></button>`).join('');
  const tags = [...new Set(ofTab.flatMap((i) => i.tags))].sort();
  if (lib.tag && !tags.includes(lib.tag)) lib.tag = '';
  $('#libTags').innerHTML = tags.map((t) => `<button class="lib-tag ${lib.tag === t ? 'on' : ''}" data-libtag="${E(t)}">#${E(t)}</button>`).join('');
  const q = lib.q.trim().toLowerCase();
  const shown = ofTab.filter((i) => (!lib.tag || i.tags.includes(lib.tag)) && (!q || [i.title, i.body, ...i.tags].some((t) => t.toLowerCase().includes(q))));
  listBox.innerHTML = shown.map((i) => `<div class="lib-card">
      <div class="lib-head"><b>${E(i.title)}</b><span class="lib-card-tags">${i.tags.map((t) => `<em>#${E(t)}</em>`).join('')}</span></div>
      <pre class="lib-body">${E(i.body.slice(0, 400))}${i.body.length > 400 ? '…' : ''}</pre>
      <div class="lib-actions">
        <span class="hint" style="margin:0">${tr('Updated {ago}', { ago: Fmt.ago(i.updatedAt) })}</span>
        <button class="btn" data-v13="lib-copy" data-id="${i.id}">${tr('Copy')}</button>
        ${i.kind === 'claudemd' ? `<button class="btn" data-v13="lib-apply" data-id="${i.id}">${tr('Apply to folder…')}</button>` : ''}
        <button class="btn" data-v13="lib-edit" data-id="${i.id}">${tr('Edit')}</button>
        <button class="btn danger" data-v13="lib-delete" data-id="${i.id}">${tr('Delete')}</button>
      </div></div>`).join('') || `<div class="empty"><tally-pet state="${lib.items.length ? 'look' : 'sleep'}"></tally-pet><h2>${lib.items.length ? tr('Nothing matches') : tr('Your library is empty')}</h2><p>${lib.tab === 'prompt' ? tr('Save prompts you use often to copy them in one click.') : tr('Save CLAUDE.md templates and apply them to any project folder.')}</p></div>`;
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-libtab]');
  if (tab) { lib.tab = tab.dataset.libtab; lib.tag = ''; drawLibraryList(); return; }
  const tag = e.target.closest('[data-libtag]');
  if (tag) { lib.tag = lib.tag === tag.dataset.libtag ? '' : tag.dataset.libtag; drawLibraryList(); }
});

function editLibraryItem(item) {
  const m = $('#modal');
  const it = item || { kind: lib.tab, title: '', tags: [], body: '' };
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  const heading = it.kind === 'claudemd' ? (item ? tr('Edit CLAUDE.md template') : tr('New CLAUDE.md template')) : (item ? tr('Edit prompt') : tr('New prompt'));
  m.innerHTML = `<div class="modal lib-edit"><h2>${heading}</h2>
    <div class="field"><label>${tr('Title')}</label><input class="input" id="libTitle" maxlength="120" value="${E(it.title)}"/></div>
    <div class="field"><label>${tr('Tags (comma separated)')}</label><input class="input" id="libTagsIn" value="${E(it.tags.join(', '))}" placeholder="${tr('review, backend')}"/></div>
    <div class="field"><label>${it.kind === 'claudemd' ? tr('CLAUDE.md content') : tr('Prompt')}</label><textarea class="input lib-text" id="libText">${E(it.body)}</textarea></div>
    <div class="modal-actions"><button class="btn" data-libedit="cancel">${tr('Cancel')}</button><button class="btn primary" data-libedit="save">${tr('Save')}</button></div></div>`;
  m.hidden = false;
  $('#libTitle').focus();
  m.onclick = async (e) => {
    if (e.target === m) return close();
    const b = e.target.closest('[data-libedit]');
    if (!b) return;
    if (b.dataset.libedit === 'cancel') return close();
    const r = await V13.call('v13:library:save', { id: item && item.id, kind: it.kind, title: $('#libTitle').value, tags: $('#libTagsIn').value, body: $('#libText').value });
    if (!r.ok) { toast(r.error, 5000); return; }
    close();
    toast(tr('Saved'));
    loadLibrary();
  };
}

async function applyTemplateFlow(item) {
  const folder = await V13.call('v13:library:pick-folder');
  if (!folder) return;
  const p = await V13.call('v13:library:preview', folder);
  if (!p.ok) { toast(p.error, 5000); return; }
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  m.innerHTML = `<div class="modal lib-apply"><h2>${tr('Apply template')}</h2>
    <p><b>${E(item.title)}</b><br/>${p.exists ? tr('This folder already has a CLAUDE.md. It will be backed up before it changes.') : tr('This folder has no CLAUDE.md yet. One will be created.')}<br/><span class="path">${E(p.file)}</span></p>
    <div class="lib-compare">
      ${p.exists ? `<div><div class="side-label">${tr('Current')}</div><pre class="lib-body">${E(p.current.slice(0, 3000))}</pre></div>` : ''}
      <div><div class="side-label">${tr('Template')}</div><pre class="lib-body">${E(item.body.slice(0, 3000))}</pre></div>
    </div>
    <div class="modal-actions"><button class="btn" data-libapply="">${tr('Cancel')}</button>
      ${p.exists ? `<button class="btn" data-libapply="append">${tr('Add to the end')}</button><button class="btn primary" data-libapply="replace">${tr('Replace')}</button>` : `<button class="btn primary" data-libapply="create">${tr('Create CLAUDE.md')}</button>`}</div></div>`;
  m.hidden = false;
  m.onclick = async (e) => {
    if (e.target === m) return close();
    const b = e.target.closest('[data-libapply]');
    if (!b) return;
    if (!b.dataset.libapply) return close();
    const r = await V13.call('v13:library:apply', { id: item.id, folder, mode: b.dataset.libapply });
    close();
    toast(r.ok ? (r.backup ? tr('CLAUDE.md updated. The previous version was backed up next to it.') : tr('CLAUDE.md created.')) : r.error, 5000);
  };
}

const libItem = (id) => (lib.items || []).find((i) => i.id === id);
V13.handlers['lib-new'] = () => editLibraryItem(null);
V13.handlers['lib-edit'] = (btn) => editLibraryItem(libItem(btn.dataset.id));
V13.handlers['lib-copy'] = async (btn) => {
  const r = await V13.call('v13:library:copy', btn.dataset.id);
  toast(r.ok ? tr('Copied to the clipboard') : r.error);
};
V13.handlers['lib-apply'] = (btn) => applyTemplateFlow(libItem(btn.dataset.id));
V13.handlers['lib-delete'] = async (btn) => {
  const it = libItem(btn.dataset.id);
  if (!it || !await askUser({ title: it.kind === 'claudemd' ? tr('Delete template?') : tr('Delete prompt?'), text: tr('“{title}” is removed from your library.', { title: it.title }), ok: tr('Delete'), danger: true })) return;
  await V13.call('v13:library:remove', it.id);
  loadLibrary();
};

// ---------- Sessions: hand off a chat to another AI ----------

TallyExt.sessionActions.push((s) => `<button class="icon-btn sess-handoff" title="${tr('Hand off to another AI (Markdown)')}" aria-label="${tr('Hand off to another AI')}" data-v13="handoff" data-id="${s.id}">${ICONS.external}</button>`);

async function openHandoff(id) {
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  m.innerHTML = `<div class="modal lib-apply"><h2>${tr('Hand off to another AI')}</h2><div class="loading">${Pixel.counting()}${tr('Preparing a summary of this chat…')}</div></div>`;
  m.hidden = false;
  const r = await V13.call('v13:handoff', { id, action: 'preview' });
  if (m.hidden) return;
  if (!r.ok) { close(); toast(r.error, 6000); return; }
  m.innerHTML = `<div class="modal lib-apply"><h2>${tr('Hand off to another AI')}</h2>
    <p>${tr('A clean Markdown summary to paste into Cursor, Codex or any other assistant: what was asked, files changed, commands run, where it ended and the last messages. {n}K characters.', { n: Math.round(r.length / 1000) })}</p>
    <pre class="lib-body handoff-preview">${E(r.markdown)}${r.length > r.markdown.length ? '\n…' : ''}</pre>
    <div class="modal-actions"><button class="btn" data-ho="">${tr('Close')}</button><button class="btn" data-ho="save">${tr('Save as .md…')}</button><button class="btn primary" data-ho="copy">${tr('Copy Markdown')}</button></div></div>`;
  m.onclick = async (e) => {
    if (e.target === m) return close();
    const b = e.target.closest('[data-ho]');
    if (!b) return;
    if (!b.dataset.ho) return close();
    const out = await V13.call('v13:handoff', { id, action: b.dataset.ho });
    if (out.ok) { close(); toast(b.dataset.ho === 'copy' ? tr('Copied. Paste it into the other assistant.') : tr('Saved.'), 4000); } else if (out.error) toast(out.error, 5000);
  };
}

V13.handlers.handoff = (btn) => openHandoff(btn.dataset.id);
