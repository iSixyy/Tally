'use strict';
// Tally v1.3 UI: Claude Code integration (MCP server, status line). Loaded after app.js, whose helpers
// (state, $, E, toast, avatar, ICONS, TallyExt…) are shared through the page's global scope.

const V13 = {
  call: (channel, ...args) => tally.v13(channel, ...args),
};

// ---------- Settings: Claude Code integration ----------
TallyExt.settings.push(() => `<div class="panel settings ${ANIM}" id="v13Integration"><h3>Claude Code integration</h3>
  <div class="hint" style="margin:0 0 6px">Let Claude Code read Tally's data. <b>MCP server</b>: Claude can ask for your limits, saved chats and activity (read-only, no tokens or emails). <b>Status line</b>: each terminal shows its account's plan and session/weekly use.</div>
  <div class="int-list" id="v13IntList"><div class="hint">Loading…</div></div>
  <div class="hint" style="margin:10px 0 0">Changes apply to new Claude Code sessions. Each change backs up the file it edits first.</div>
</div>`);

function chip(kind, text) {
  return `<em class="int-chip ${kind}">${E(text)}</em>`;
}

async function fillIntegration() {
  const box = $('#v13IntList');
  if (!box) return;
  let rows;
  try { rows = await V13.call('v13:integration:list'); } catch (e) { box.innerHTML = `<div class="hint">${E(e.message)}</div>`; return; }
  if (!rows.length) { box.innerHTML = '<div class="hint">Add an account first.</div>'; return; }
  box.style.setProperty('--int-cols', 2);
  box.innerHTML = `<div class="int-row int-head"><span></span><span>MCP server</span><span>Status line</span></div>` + rows.map((r) => {
    const a = acc(r.id) || r;
    const mcp = r.mcp.error ? chip('err', 'Config unreadable')
      : r.mcp.ours ? chip('on', 'Added') : r.mcp.installed ? chip('err', 'Name in use') : chip('', 'Off');
    const mcpBtn = r.mcp.ours
      ? `<button class="btn" data-v13="mcp-remove" data-id="${r.id}">Remove</button>`
      : `<button class="btn" data-v13="mcp-add" data-id="${r.id}" ${r.mcp.installed || r.mcp.error ? 'disabled' : ''}>Add</button>`;
    const sl = r.statusLine;
    const slChip = sl.state === 'error' ? chip('err', 'Settings unreadable')
      : sl.state === 'ours' ? chip('on', sl.chained ? 'On · after yours' : 'On')
        : sl.state === 'other' ? chip('warn', 'Custom') : chip('', 'Off');
    const slBtn = sl.state === 'ours'
      ? `<button class="btn" data-v13="sl-disable" data-id="${r.id}">Turn off</button>`
      : `<button class="btn" data-v13="sl-enable" data-id="${r.id}" ${sl.state === 'error' ? 'disabled' : ''}>Turn on</button>`;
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
  if (r && r.ok) toast(what === 'mcp-add' ? 'Tally added to Claude Code for this account' : 'Tally removed from Claude Code for this account', 3500);
  else if (r) toast(r.error || 'Could not change the Claude Code config', 6000);
  fillIntegration();
}

// The account already has a status line: ask before touching it.
function askStatusLine(id, current) {
  return new Promise((resolve) => {
    const m = $('#modal');
    const close = (v) => { m.hidden = true; m.innerHTML = ''; m.onclick = null; resolve(v); };
    m.innerHTML = `<div class="modal"><h2>This account has a status line</h2>
      <p>It runs <span class="path">${E(current || 'a custom command')}</span>. What should Tally do?</p>
      <div class="opt-grid">
        <button class="opt" data-mode="chain"><b>Show both</b><span>Keep yours and add Tally's plan and limits after it.</span></button>
        <button class="opt" data-mode="replace"><b>Replace it</b><span>Show only Tally's line. Yours comes back when you turn Tally's off.</span></button>
      </div>
      <div class="modal-actions"><button class="btn" data-mode="">Cancel</button></div></div>`;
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
    if (r && r.ok) toast('Status line on. It shows in new Claude Code sessions of this account.', 4000);
    else if (r) toast(r.error || 'Could not change the status line', 6000);
    fillIntegration();
  },
  'sl-disable': async (btn) => {
    const r = await V13.call('v13:statusline:disable', btn.dataset.id);
    if (r && r.ok) toast(r.restored ? 'Status line off. Your previous one is back.' : 'Status line off.', 3500);
    else if (r) toast(r.error || 'Could not change the status line', 6000);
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
TallyExt.settings.push(() => `<div class="panel settings ${ANIM}"><h3>Sync configuration</h3>
  <div class="set-row"><div class="l"><b>Copy settings between accounts</b><span>Copy chosen settings.json keys, MCP servers, agents, commands and skills from one account to others. You see a preview first, everything is backed up, and any sync can be undone. Sign-ins and chats are never copied.</span></div><button class="btn" data-v13="sync-open">Sync…</button></div>
  <div id="v13SyncHistory"></div>
</div>`);

async function fillSyncHistory() {
  const box = $('#v13SyncHistory');
  if (!box) return;
  let rows = [];
  try { rows = await V13.call('v13:sync:history'); } catch { /* none */ }
  const items = rows.flatMap((r) => r.backups.map((b) => ({ ...b, id: r.id, label: r.label })));
  box.innerHTML = items.length ? `<div class="side-label">Recent syncs</div>` + items.slice(0, 8).map((b) => `
    <div class="share-row"><span>${E(b.label)} <em class="hint" style="margin:0;font-style:normal">from ${E(b.from)} · ${b.count} change${b.count === 1 ? '' : 's'} · ${Fmt.ago(b.at)}</em></span>
      ${b.undone ? '<em class="int-chip">Undone</em>' : `<button class="btn" data-v13="sync-undo" data-id="${b.id}" data-stamp="${E(b.stamp)}">Undo</button>`}</div>`).join('') : '';
}

const v13SyncObserver = new MutationObserver(() => {
  const box = $('#v13SyncHistory');
  if (box && !box.dataset.filled) { box.dataset.filled = '1'; fillSyncHistory(); }
});
v13SyncObserver.observe(main, { childList: true });

function openSyncModal() {
  const m = $('#modal');
  const list = state.accounts;
  if (list.length < 2) { toast('Add a second account to sync settings between them.'); return; }
  const sel = { source: list[0].id, targets: new Set(), settingsKeys: new Set(), mcpServers: new Set(), dirs: new Set() };
  let opts = null;
  let preview = null;
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  const check = (group, value, label, on) => `<label class="check v13-check"><input type="checkbox" data-group="${group}" value="${E(value)}" ${on ? 'checked' : ''}/> ${label}</label>`;

  const draw = () => {
    const optsHtml = !opts ? '<div class="hint">Loading…</div>' : opts.error ? `<div class="hint">${E(opts.error)}</div>` : `
      <div class="v13-sync-cols">
        <div><div class="side-label">settings.json keys</div>${opts.settingsKeys.length ? opts.settingsKeys.map((k) => check('settingsKeys', k, `<code>${E(k)}</code>${k === 'env' ? ' <em class="int-chip warn">may hold keys</em>' : ''}`, sel.settingsKeys.has(k))).join('') : '<div class="hint">None</div>'}</div>
        <div><div class="side-label">MCP servers</div>${opts.mcpServers.length ? opts.mcpServers.map((k) => check('mcpServers', k, `<code>${E(k)}</code>`, sel.mcpServers.has(k))).join('') : '<div class="hint">None</div>'}</div>
        <div><div class="side-label">Folders</div>${['agents', 'commands', 'skills'].map((d) => check('dirs', d, `${d}/ <span class="hint" style="margin:0">${opts.dirs[d]} file${opts.dirs[d] === 1 ? '' : 's'}</span>`, sel.dirs.has(d))).join('')}</div>
      </div>`;
    const previewHtml = !preview ? '' : `<div class="v13-preview">${preview.map((t) => {
      if (t.error) return `<div class="share-row"><span>${E(t.label || '')}</span><em class="int-chip err">${E(t.error)}</em></div>`;
      const todo = t.changes.filter((c) => c.action !== 'same');
      return `<div class="v13-preview-acc"><b>${E(t.label)}</b> <span class="hint" style="margin:0">${todo.length ? `${todo.length} change${todo.length === 1 ? '' : 's'}` : 'already the same'}</span>
        ${todo.length ? `<ul>${todo.slice(0, 40).map((c) => `<li><em class="int-chip ${c.action === 'add' ? 'on' : 'warn'}">${c.action}</em> ${c.kind === 'setting' ? 'setting' : c.kind === 'mcp' ? 'MCP server' : 'file'} <code>${E(c.name)}</code></li>`).join('')}${todo.length > 40 ? `<li class="hint">…and ${todo.length - 40} more</li>` : ''}</ul>` : ''}</div>`;
    }).join('')}</div>`;
    m.innerHTML = `<div class="modal v13-sync">
      <h2>Sync configuration</h2><p>Copy from one account to others. Nothing changes until you press Apply.</p>
      <div class="field"><label>From</label><div class="seg">${list.map((a) => `<button class="${a.id === sel.source ? 'on' : ''}" data-src="${a.id}">${E(a.label)}</button>`).join('')}</div></div>
      <div class="field"><label>To</label><div>${list.filter((a) => a.id !== sel.source).map((a) => check('targets', a.id, E(a.label), sel.targets.has(a.id))).join('')}</div></div>
      ${optsHtml}
      ${previewHtml}
      <div class="modal-actions"><button class="btn" data-sync="cancel">Cancel</button><button class="btn" data-sync="preview">Preview</button><button class="btn primary" data-sync="apply" ${preview ? '' : 'disabled'}>Apply</button></div>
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
    if (!sel.targets.size) { toast('Choose at least one account to copy to.'); return false; }
    if (!sel.settingsKeys.size && !sel.mcpServers.size && !sel.dirs.size) { toast('Choose what to copy.'); return false; }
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
      toast(failed.length ? `${failed.map((x) => x.label).join(', ')}: ${failed[0].error}` : `Synced: ${changed} change${changed === 1 ? '' : 's'}. You can undo it in Settings.`, 6000);
      const hist = $('#v13SyncHistory');
      if (hist) fillSyncHistory();
    }
  };
}

V13.handlers['sync-open'] = () => openSyncModal();
V13.handlers['sync-undo'] = async (btn) => {
  const r = await V13.call('v13:sync:undo', { id: btn.dataset.id, stamp: btn.dataset.stamp });
  toast(r.ok ? `Undone: ${r.restored} change${r.restored === 1 ? '' : 's'} restored.` : r.error, 5000);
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
  main.innerHTML = `<div class="page-head"><div><h1>Library</h1><p>Prompts and CLAUDE.md templates you reuse across projects and accounts.</p></div>
      <button class="btn primary" data-v13="lib-new">${ICONS.plus}New</button></div>
    <div class="row-inline lib-bar ${ANIM}">
      <div class="seg" id="libTabs"></div>
      <input class="input" id="libSearch" placeholder="Search…" value="${E(lib.q)}"/>
    </div>
    <div class="lib-tags" id="libTags"></div>
    <div class="lib-list ${ANIM}" id="libList"><div class="hint">Loading…</div></div>`;
  $('#libSearch').oninput = (e) => { lib.q = e.target.value; drawLibraryList(); };
  loadLibrary();
};

function drawLibraryList() {
  const listBox = $('#libList');
  if (!listBox || !lib.items) return;
  const ofTab = lib.items.filter((i) => i.kind === lib.tab);
  $('#libTabs').innerHTML = [['prompt', 'Prompts'], ['claudemd', 'CLAUDE.md templates']].map(([k, l]) =>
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
        <span class="hint" style="margin:0">Updated ${Fmt.ago(i.updatedAt)}</span>
        <button class="btn" data-v13="lib-copy" data-id="${i.id}">Copy</button>
        ${i.kind === 'claudemd' ? `<button class="btn" data-v13="lib-apply" data-id="${i.id}">Apply to folder…</button>` : ''}
        <button class="btn" data-v13="lib-edit" data-id="${i.id}">Edit</button>
        <button class="btn danger" data-v13="lib-delete" data-id="${i.id}">Delete</button>
      </div></div>`).join('') || `<div class="empty"><tally-pet state="${lib.items.length ? 'look' : 'sleep'}"></tally-pet><h2>${lib.items.length ? 'Nothing matches' : 'Your library is empty'}</h2><p>${lib.tab === 'prompt' ? 'Save prompts you use often to copy them in one click.' : 'Save CLAUDE.md templates and apply them to any project folder.'}</p></div>`;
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
  m.innerHTML = `<div class="modal lib-edit"><h2>${item ? 'Edit' : 'New'} ${it.kind === 'claudemd' ? 'CLAUDE.md template' : 'prompt'}</h2>
    <div class="field"><label>Title</label><input class="input" id="libTitle" maxlength="120" value="${E(it.title)}"/></div>
    <div class="field"><label>Tags (comma separated)</label><input class="input" id="libTagsIn" value="${E(it.tags.join(', '))}" placeholder="review, backend"/></div>
    <div class="field"><label>${it.kind === 'claudemd' ? 'CLAUDE.md content' : 'Prompt'}</label><textarea class="input lib-text" id="libText">${E(it.body)}</textarea></div>
    <div class="modal-actions"><button class="btn" data-libedit="cancel">Cancel</button><button class="btn primary" data-libedit="save">Save</button></div></div>`;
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
    toast('Saved');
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
  m.innerHTML = `<div class="modal lib-apply"><h2>Apply template</h2>
    <p><b>${E(item.title)}</b><br/>${p.exists ? 'This folder already has a CLAUDE.md. It will be backed up before it changes.' : 'This folder has no CLAUDE.md yet. One will be created.'}<br/><span class="path">${E(p.file)}</span></p>
    <div class="lib-compare">
      ${p.exists ? `<div><div class="side-label">Current</div><pre class="lib-body">${E(p.current.slice(0, 3000))}</pre></div>` : ''}
      <div><div class="side-label">Template</div><pre class="lib-body">${E(item.body.slice(0, 3000))}</pre></div>
    </div>
    <div class="modal-actions"><button class="btn" data-libapply="">Cancel</button>
      ${p.exists ? '<button class="btn" data-libapply="append">Add to the end</button><button class="btn primary" data-libapply="replace">Replace</button>' : '<button class="btn primary" data-libapply="create">Create CLAUDE.md</button>'}</div></div>`;
  m.hidden = false;
  m.onclick = async (e) => {
    if (e.target === m) return close();
    const b = e.target.closest('[data-libapply]');
    if (!b) return;
    if (!b.dataset.libapply) return close();
    const r = await V13.call('v13:library:apply', { id: item.id, folder, mode: b.dataset.libapply });
    close();
    toast(r.ok ? (r.backup ? 'CLAUDE.md updated. The previous version was backed up next to it.' : 'CLAUDE.md created.') : r.error, 5000);
  };
}

const libItem = (id) => (lib.items || []).find((i) => i.id === id);
V13.handlers['lib-new'] = () => editLibraryItem(null);
V13.handlers['lib-edit'] = (btn) => editLibraryItem(libItem(btn.dataset.id));
V13.handlers['lib-copy'] = async (btn) => {
  const r = await V13.call('v13:library:copy', btn.dataset.id);
  toast(r.ok ? 'Copied to the clipboard' : r.error);
};
V13.handlers['lib-apply'] = (btn) => applyTemplateFlow(libItem(btn.dataset.id));
V13.handlers['lib-delete'] = async (btn) => {
  const it = libItem(btn.dataset.id);
  if (!it || !await askUser({ title: it.kind === 'claudemd' ? 'Delete template?' : 'Delete prompt?', text: `“${it.title}” is removed from your library.`, ok: 'Delete', danger: true })) return;
  await V13.call('v13:library:remove', it.id);
  loadLibrary();
};

// ---------- Sessions: hand off a chat to another AI ----------

TallyExt.sessionActions.push((s) => `<button class="icon-btn sess-handoff" title="Hand off to another AI (Markdown)" aria-label="Hand off to another AI" data-v13="handoff" data-id="${s.id}">${ICONS.external}</button>`);

async function openHandoff(id) {
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  m.innerHTML = `<div class="modal lib-apply"><h2>Hand off to another AI</h2><div class="loading">${Pixel.counting()}Preparing a summary of this chat…</div></div>`;
  m.hidden = false;
  const r = await V13.call('v13:handoff', { id, action: 'preview' });
  if (m.hidden) return;
  if (!r.ok) { close(); toast(r.error, 6000); return; }
  m.innerHTML = `<div class="modal lib-apply"><h2>Hand off to another AI</h2>
    <p>A clean Markdown summary to paste into Cursor, Codex or any other assistant: what was asked, files changed, commands run, where it ended and the last messages. ${Math.round(r.length / 1000)}K characters.</p>
    <pre class="lib-body handoff-preview">${E(r.markdown)}${r.length > r.markdown.length ? '\n…' : ''}</pre>
    <div class="modal-actions"><button class="btn" data-ho="">Close</button><button class="btn" data-ho="save">Save as .md…</button><button class="btn primary" data-ho="copy">Copy Markdown</button></div></div>`;
  m.onclick = async (e) => {
    if (e.target === m) return close();
    const b = e.target.closest('[data-ho]');
    if (!b) return;
    if (!b.dataset.ho) return close();
    const out = await V13.call('v13:handoff', { id, action: b.dataset.ho });
    if (out.ok) { close(); toast(b.dataset.ho === 'copy' ? 'Copied. Paste it into the other assistant.' : 'Saved.', 4000); } else if (out.error) toast(out.error, 5000);
  };
}

V13.handlers.handoff = (btn) => openHandoff(btn.dataset.id);
