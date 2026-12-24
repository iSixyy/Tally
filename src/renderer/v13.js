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
