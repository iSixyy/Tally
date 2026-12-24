'use strict';
// Tally v1.3 UI: Claude Code integration (MCP server). Loaded after app.js, whose helpers
// (state, $, E, toast, avatar, ICONS, TallyExt…) are shared through the page's global scope.

const V13 = {
  call: (channel, ...args) => tally.v13(channel, ...args),
};

// ---------- Settings: Claude Code integration ----------
TallyExt.settings.push(() => `<div class="panel settings ${ANIM}" id="v13Integration"><h3>Claude Code integration</h3>
  <div class="hint" style="margin:0 0 6px">Let Claude Code read Tally's data. <b>MCP server</b>: Claude can ask for your limits, saved chats and activity (read-only, no tokens or emails).</div>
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
  box.innerHTML = `<div class="int-row int-head"><span></span><span>MCP server</span></div>` + rows.map((r) => {
    const a = acc(r.id) || r;
    const mcp = r.mcp.error ? chip('err', 'Config unreadable')
      : r.mcp.ours ? chip('on', 'Added') : r.mcp.installed ? chip('err', 'Name in use') : chip('', 'Off');
    const mcpBtn = r.mcp.ours
      ? `<button class="btn" data-v13="mcp-remove" data-id="${r.id}">Remove</button>`
      : `<button class="btn" data-v13="mcp-add" data-id="${r.id}" ${r.mcp.installed || r.mcp.error ? 'disabled' : ''}>Add</button>`;
    return `<div class="int-row"><span class="int-acc">${avatar(a, 26)}<b>${E(r.label)}</b></span><span class="int-cell">${mcp}${mcpBtn}</span></div>`;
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

V13.handlers = {};

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-v13]');
  if (!btn || btn.disabled) return;
  e.preventDefault();
  v13Action(btn);
});
