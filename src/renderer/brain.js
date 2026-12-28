'use strict';
/* exported TallyBrain */
// Token-saving brain UI: project memory editor, "Token saving" settings (router and code
// index) and the waste report on the Activity page. Loaded after app.js and uses its shared
// helpers (state, $, E, toast, TallyExt, Fmt, tipHtml, tipAttr, go, ANIM, main).

const TallyBrain = (() => {
  const B = tally.brain;
  const folderName = (f) => String(f || '').split(/[\\/]/).filter(Boolean).pop() || f;
  const approxTokens = (text) => Math.round(String(text || '').length / 4);
  const st = { waste: null, wasteLoading: false, wasteError: null, progress: null };

  // ---------- project memory editor ----------
  const madeBy = (source) => ({ seed: tr("from the project's files"), ollama: 'Ollama', claude: 'Claude' }[source] || tr('by you'));

  async function openMemory(folder) {
    if (!folder) { toast(tr('Pick a project folder first.')); return; }
    const r = await B.memory(folder);
    if (!r.ok) { toast(r.error, 5000); return; }
    let mem = r.memory;
    let provider = 'ollama';
    const m = $('#modal');
    const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
    const draw = () => {
      const signedIn = state.accounts.filter((a) => a.status !== 'signed_out');
      m.innerHTML = `<div class="modal brain-mem">
        <h2>${tr('Project memory')}</h2>
        <p><b>${E(folderName(folder))}</b><br/>${tr("Sent at the start of every chat in this folder so the model doesn't re-read the repo. Keep it short: architecture, conventions, decisions, gotchas.")}</p>
        <div class="hint" style="margin:0 0 8px">${mem.saved ? `${mem.updatedAt ? tr('Saved {ago}', { ago: `<span data-ago="${mem.updatedAt}"></span>` }) : tr('Saved')} · ${E(madeBy(mem.source))}` : tr("Not saved yet: this is a first draft from the project's files.")} · ${tr('{n} tokens approx.', { n: `<b class="num" id="brainMemTok">${I18N.number(approxTokens(mem.text))}</b>` })}</div>
        <textarea class="input brain-mem-text" id="brainMemText" spellcheck="false">${E(mem.text)}</textarea>
        <div class="brain-mem-refresh">
          <span class="hint" style="margin:0">${tr('Refresh with a cheap model:')}</span>
          <div class="seg"><button class="${provider === 'ollama' ? 'on' : ''}" data-mprov="ollama">${tr('Local (Ollama)')}</button><button class="${provider === 'claude' ? 'on' : ''}" data-mprov="claude">Claude Code · Haiku</button></div>
          ${provider === 'claude' ? `<select class="input" id="brainMemAcc" style="max-width:200px">${signedIn.map((a) => `<option value="${a.id}">${E(a.label)}</option>`).join('')}</select>` : ''}
          <button class="btn" data-mact="refresh">${tr('Refresh')}</button>
        </div>
        <div class="modal-actions" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
          <div style="display:flex;gap:8px"><button class="btn" data-mact="reset" title="${tr("Throw away the saved memory and start again from the project's files")}">${tr('Reset')}</button><button class="btn" data-mact="export" title="${tr('Write it to TALLY_MEMORY.md in the project')}">${tr('Export')}</button></div>
          <div style="display:flex;gap:8px"><button class="btn" data-act="mclose">${tr('Cancel')}</button><button class="btn primary" data-mact="save">${tr('Save')}</button></div>
        </div></div>`;
      fillTimes(m);
      const ta = $('#brainMemText', m);
      ta.oninput = () => { $('#brainMemTok', m).textContent = I18N.number(approxTokens(ta.value)); };
    };
    m.hidden = false;
    m.ondblclick = null;
    draw();
    m.onclick = async (e) => {
      if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(); return; }
      const p = e.target.closest('[data-mprov]');
      if (p) { mem = { ...mem, text: $('#brainMemText', m).value }; provider = p.dataset.mprov; draw(); return; }
      const b = e.target.closest('[data-mact]');
      if (!b) return;
      const act = b.dataset.mact;
      b.disabled = true;
      let res;
      if (act === 'save') res = await B.saveMemory(folder, $('#brainMemText', m).value);
      else if (act === 'reset') { if (!await askUser({ title: tr('Reset memory?'), text: tr('The saved memory of this project is replaced with a draft made from its files.'), ok: tr('Reset'), danger: true })) { b.disabled = false; return; } res = await B.resetMemory(folder); }
      else if (act === 'export') res = await B.exportMemory(folder);
      else if (act === 'refresh') { b.textContent = tr('Refreshing…'); res = await B.refreshMemory(folder, provider, provider === 'claude' ? ($('#brainMemAcc', m) || {}).value : null); }
      if (!res || !res.ok) { toast((res && res.error) || tr('Something went wrong'), 6000); b.disabled = false; if (act === 'refresh') b.textContent = tr('Refresh'); return; }
      if (act === 'export') { toast(tr('Saved as {file}', { file: res.file })); b.disabled = false; return; }
      mem = res.memory;
      if (act === 'save') { toast(tr('Memory saved')); close(); return; }
      toast(act === 'refresh' ? tr('Memory refreshed and saved') : tr('Memory reset'));
      draw();
    };
  }
  // tally.brain.openMemory(folder) from any page fires this event (see preload.js).
  window.addEventListener('tally-open-memory', (e) => openMemory(e.detail));

  // ---------- Settings: Token saving ----------
  TallyExt.settings.push(() => `<div class="panel settings ${ANIM}" id="brainSettings"><h3>${tr('Token saving')}</h3>
    <div class="hint" style="margin:0 0 6px">${tr("Tally keeps chats small: a model router suggests the cheapest model that fits, a local code index lets Claude fetch snippets instead of whole files (through Tally's MCP server), and each project has a short memory so new chats don't re-read the repo.")}</div>
    <div id="brainRouter"><div class="hint">${tr('Loading…')}</div></div>
    <div id="brainIndexes" style="margin-top:6px"></div>
    <div id="brainMemories" style="margin-top:6px"></div>
  </div>`);

  async function fillRouter() {
    const box = $('#brainRouter');
    if (!box) return;
    const s = await B.routerSettings();
    const seg = (val) => ['haiku', 'sonnet', 'opus'].map((x) => `<button class="${s.defaultModel === x ? 'on' : ''}" data-brain="router-default" data-val="${x}">${x[0].toUpperCase() + x.slice(1)}</button>`).join('');
    box.innerHTML = `
      <div class="set-row"><div class="l"><b>${tr('Model router')}</b><span>${tr('Suggests Haiku, Sonnet or Opus for each message. It only suggests: you always choose.')}</span></div>${switchHtml(s.enabled, 'data-brain="router-toggle"')}</div>
      <div class="set-row"><div class="l"><b>${tr('Default model')}</b><span>${tr('Used when nothing points to a cheaper or stronger one.')}</span></div><div class="seg">${seg()}</div></div>
      <div class="set-row"><div class="l"><b>${tr('Thresholds')}</b><span>${tr('Short simple asks up to this many characters go to Haiku; asks longer than the second go to Opus.')}</span></div>
        <div class="brain-nums"><label>Haiku ≤ <input class="input" type="number" id="brainHaiku" value="${s.haikuMaxChars}" min="50" max="5000"/></label><label>Opus ≥ <input class="input" type="number" id="brainOpus" value="${s.opusMinChars}" min="500" max="50000"/></label><button class="btn" data-brain="router-save">${tr('Save')}</button></div></div>
      <div class="set-row"><div class="l"><b>${tr('Ask a local model when unsure')}</b><span>${tr('Uses Ollama to rate hard or easy when the rules land on the default. Stays on this computer.')}</span></div>${switchHtml(s.useLocalClassifier, 'data-brain="router-local"')}</div>
      <div class="set-row"><div class="l"><b>${tr('Try it')}</b><span id="brainTryOut">${tr('Type a message to see the suggestion.')}</span></div><input class="input" id="brainTry" style="max-width:320px" placeholder="${tr('e.g. fix the typo in the README')}"/></div>`;
    nameSwitches(box);
    const input = $('#brainTry');
    let timer;
    input.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const out = $('#brainTryOut');
        if (!input.value.trim()) { out.textContent = tr('Type a message to see the suggestion.'); return; }
        const r = await B.route({ text: input.value });
        out.innerHTML = `<span class="brain-try-model">${E(r.model[0].toUpperCase() + r.model.slice(1))}</span> · ${E(r.reason)}`;
      }, 250);
    };
  }

  async function fillIndexes() {
    const box = $('#brainIndexes');
    if (!box) return;
    const list = await B.indexes();
    const p = st.progress;
    box.innerHTML = `<div class="set-row" style="align-items:flex-start"><div class="l"><b>${tr('Code index')}</b><span>${tr('Projects Claude can search with <span class="path">search_code</span> once Tally\'s MCP server is added to the account (Claude Code integration, above). Skips .gitignored, binary, big and private files (.env, keys).')}</span>
      ${p && !p.finished ? `<div class="hint" style="margin:6px 0 0">${tr('Indexing {folder}… {done} of {total} files', { folder: E(folderName(p.folder)), done: p.done || 0, total: p.total || 0 })} <button class="btn hub-dash" data-brain="index-cancel">${tr('Stop')}</button></div>` : ''}</div>
      <button class="btn" data-brain="index-add">${tr('Index a folder')}</button></div>
      ${list.length ? `<div class="brain-list">${list.map((f) => `<div class="brain-row"><span class="fm"><b>${E(folderName(f.folder))}</b><span class="path">${E(f.folder)}</span></span>
        <span class="hint" style="margin:0">${trn(f.files, '{n} file', '{n} files')} · ${trn(f.chunks, '{n} chunk', '{n} chunks')}${f.truncated ? ` · ${tr('capped')}` : ''} · <span data-ago="${f.builtAt}"></span></span>
        <span class="brain-acts"><button class="btn hub-dash" data-brain="memory" data-folder="${E(f.folder)}">${tr('Memory')}</button><button class="btn hub-dash" data-brain="index-build" data-folder="${E(f.folder)}">${tr('Update')}</button><button class="btn hub-dash danger" data-brain="index-remove" data-folder="${E(f.folder)}">${tr('Remove')}</button></span></div>`).join('')}</div>` : ''}`;
    fillTimes(box);
  }

  async function fillMemories() {
    const box = $('#brainMemories');
    if (!box) return;
    const list = await B.memories();
    box.innerHTML = `<div class="set-row" style="align-items:flex-start"><div class="l"><b>${tr('Project memories')}</b><span>${tr('Short notes sent with every chat of a project. Edit one, or create it for any folder.')}</span></div><button class="btn" data-brain="memory-add">${tr("Edit a project's memory")}</button></div>
      ${list.length ? `<div class="brain-list">${list.map((f) => `<div class="brain-row"><span class="fm"><b>${E(folderName(f.folder))}</b><span class="path">${E(f.folder)}</span></span>
        <span class="hint" style="margin:0">${E(madeBy(f.source))} · <span data-ago="${f.updatedAt}"></span></span>
        <span class="brain-acts"><button class="btn hub-dash" data-brain="memory" data-folder="${E(f.folder)}">${tr('Edit')}</button></span></div>`).join('')}</div>` : ''}`;
    fillTimes(box);
  }

  const settingsObserver = new MutationObserver(() => {
    const box = $('#brainSettings');
    if (box && !box.dataset.filled) { box.dataset.filled = '1'; fillRouter(); fillIndexes(); fillMemories(); }
  });
  settingsObserver.observe(main, { childList: true });

  B.onIndexProgress((p) => {
    st.progress = p;
    if (p.finished) { st.progress = null; }
    if ($('#brainIndexes')) fillIndexes();
  });

  async function buildIndex(folder) {
    toast(tr('Indexing {folder}…', { folder: folderName(folder) }));
    const r = await B.buildIndex(folder);
    st.progress = null;
    if (!r.ok) toast(r.error, 6000);
    else {
      const { files, reused, truncated } = r.result;
      toast(trn(files, 'Indexed {n} file', 'Indexed {n} files') + (reused ? ` (${tr('{n} unchanged', { n: I18N.number(reused) })})` : '') + (truncated ? ` · ${tr('capped at {n} files', { n: I18N.number(20000) })}` : ''), 4000);
    }
    fillIndexes();
  }

  async function saveRouter(patch) {
    await B.saveRouterSettings(patch);
    fillRouter();
  }

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-brain]');
    if (!b || b.closest('#modal')) return;
    const what = b.dataset.brain;
    const folder = b.dataset.folder;
    if (what === 'router-toggle') { saveRouter({ enabled: !b.classList.contains('on') }); return; }
    if (what === 'router-local') { saveRouter({ useLocalClassifier: !b.classList.contains('on') }); return; }
    if (what === 'router-default') { saveRouter({ defaultModel: b.dataset.val }); return; }
    if (what === 'router-save') { saveRouter({ haikuMaxChars: $('#brainHaiku').value, opusMinChars: $('#brainOpus').value }); toast(tr('Router saved')); return; }
    if (what === 'index-add') { const f = await B.pickFolder(); if (f) buildIndex(f); return; }
    if (what === 'index-build') { buildIndex(folder); return; }
    if (what === 'index-cancel') { B.cancelIndex(); return; }
    if (what === 'index-remove') { if (await askUser({ title: tr('Remove index?'), text: tr('Claude can no longer search the code of {folder} through Tally until you index it again.', { folder: folderName(folder) }), ok: tr('Remove'), danger: true })) { await B.removeIndex(folder); fillIndexes(); } return; }
    if (what === 'memory') { openMemory(folder); return; }
    if (what === 'memory-add') { const f = await B.pickFolder(); if (f) { await openMemory(f); } return; }
    if (what === 'waste-refresh') { loadWaste(true); return; }
    if (what === 'waste-open') { openChat(b.dataset.id, folder); return; }
  });

  // ---------- Activity: waste report ----------
  window.addEventListener('tally-language', () => { st.waste = null; });

  async function loadWaste(force) {
    if (st.wasteLoading) return;
    if (st.waste && !force && Date.now() - st.waste.generatedAt < 5 * 60 * 1000) return;
    st.wasteLoading = true;
    drawWaste();
    const r = await B.waste();
    st.wasteLoading = false;
    if (r.ok) { st.waste = r.report; st.wasteError = null; } else st.wasteError = r.error;
    drawWaste();
  }

  function openChat(id, folder) {
    if (document.querySelector('.nav-item[data-view="chat"]')) {
      go('chat');
      window.dispatchEvent(new CustomEvent('tally-chat-open', { detail: { sessionId: id, folder } }));
    } else {
      go('sessions');
    }
  }

  const SUGGEST_ICON = { compact: ICONS.compact, trim: ICONS.minus, split: ICONS.branch, memory: ICONS.memory };

  function drawWaste() {
    const box = $('#brainWaste');
    if (!box) return;
    const w = st.waste;
    const head = `<h3>${tr('Where tokens go to re-reading')} <span>${w ? `${tr('last {n} days · budget {budget} · updated {ago}', { n: w.days, budget: I18N.about(w.budget), ago: `<span data-ago="${w.generatedAt}"></span>` })}` : ''} <button class="btn hub-dash" data-brain="waste-refresh">${st.wasteLoading ? tr('Reading chats…') : tr('Refresh')}</button></span></h3>`;
    if (st.wasteError) { setHTML(box, head + `<div class="hint">${E(st.wasteError)}</div>`); return; }
    if (!w) { setHTML(box, head + `<div class="loading">${Pixel.counting()}${tr('Reading your recent chats…')}</div>`); return; }
    if (!w.chats.length) { setHTML(box, head + `<div class="hint">${tr('No recent chats to analyse.')}</div>`); return; }
    const t = w.totals;
    const tiles = `<div class="brain-tiles">
      <div><span>${tr('Re-read share')}</span><b class="num">${Math.round(t.rereadRatio * 100)}%</b><em>${tr('of everything sent was old context')}</em></div>
      <div><span>${tr('Re-read tokens')}</span><b class="num">${Fmt.tokens(t.cacheRead)}</b><em>${trn(t.chats, 'across {n} chat', 'across {n} chats')}</em></div>
      <div><span>${tr('Avoidable')}</span><b class="num">${Fmt.tokens(t.avoidable)}</b><em>${tr('with a {budget} context budget', { budget: I18N.about(w.budget) })}</em></div>
    </div>`;
    const rows = w.chats.slice(0, 10).map((c) => {
      const tip = tipHtml(E(c.title || tr('Untitled chat')), [
        ['', tr('Replies'), String(c.turns)], ['', tr('Largest context'), Fmt.tokens(c.maxContext)], ['', tr('Re-read'), Fmt.tokens(c.cacheRead)], ['', tr('New input'), Fmt.tokens(c.input + c.cacheWrite)], ['', tr('Output'), Fmt.tokens(c.output)],
      ], c.topTools.length ? tr('Biggest tool outputs: {list}', { list: c.topTools.map((x) => `${E(x.tool)} ${Fmt.tokens(x.tokens)}`).join(', ') }) : '');
      return `<div class="brain-chat" ${tipAttr(tip)}>
        <div class="brain-chat-top"><b>${E(c.title || tr('Untitled chat'))}</b><span class="hint" style="margin:0">${E(folderName(c.folder) || '')} · <span data-ago="${c.lastUsed}"></span></span>
          <span class="brain-chat-num">${tr('{n} avoidable', { n: `<b class="num">${Fmt.tokens(c.avoidable)}</b>` })}</span><button class="btn hub-dash" data-brain="waste-open" data-id="${E(c.id)}" data-folder="${E(c.folder || '')}">${tr('Open in Chat')}</button></div>
        ${c.suggestions.map((s) => `<div class="brain-sugg"><i>${SUGGEST_ICON[s.kind] || ICONS.bulb}</i>${E(s.text)}</div>`).join('')}
      </div>`;
    }).join('');
    setHTML(box, head + tiles + `<div class="brain-chats">${rows}</div>`);
    fillTimes(box);
  }

  // Adds the waste panel under the Activity page (app.js draws the page; this appends to it).
  const baseActivity = window.renderActivity;
  if (typeof baseActivity === 'function') {
    window.renderActivity = function renderActivityWithWaste(...args) {
      const out = baseActivity.apply(this, args);
      if (!$('#brainWaste')) main.insertAdjacentHTML('beforeend', `<div class="panel ${ANIM}" id="brainWaste"></div>`);
      drawWaste();
      loadWaste(false);
      return out;
    };
  }

  return { openMemory, loadWaste };
})();
