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
  box.innerHTML = items.length ? `<div class="side-label" style="padding:10px 0 6px">Recent syncs</div>` + items.slice(0, 8).map((b) => `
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
