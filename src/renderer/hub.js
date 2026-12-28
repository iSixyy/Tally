'use strict';
// The AI Hub page (other AI coding tools, API spend, local models, weekly summary) and smart chat
// search on the Sessions page. Uses the
// helpers that app.js defines (E, Fmt, setHTML, main, toast, tipHtml, tipAttr, ICONS).

/* exported Hub */
const Hub = (() => {
  const st = { tools: null, loading: false, spend: null, keys: null, spendLoading: false, ollama: null, settings: null };
  const COLOR = '#A9BAB0'; // other tools are drawn in chalk: the eight colours belong to accounts
  const KEY_FOR = { anthropic: 'anthropic-admin', openai: 'openai-admin', openrouter: 'openrouter', claudeapi: 'anthropic-api' };
  const KEY_NAME = { get claudeapi() { return tr('Anthropic API (summaries)'); } };
  const KEY_HELP = {
    get anthropic() { return tr('An Admin API key (sk-ant-admin…) from the Claude Console. It can read usage and cost; Tally only reads.'); },
    get openai() { return tr('An admin key from the OpenAI platform (Organization → Admin keys).'); },
    get openrouter() { return tr('Any OpenRouter API key. Tally reads the usage of that key.'); },
    get claudeapi() { return tr('A regular Anthropic API key (sk-ant-api…) from the Claude Console. It is used only when you ask for a weekly summary with the Anthropic API, and that use is billed to your API account.'); },
  };

  // ---------- setup guides ----------
  let guidesCache = null;
  window.addEventListener('tally-language', () => { guidesCache = null; st.tools = null; st.spend = null; });
  const inlineCode = (t) => E(t).replace(/`([^`]+)`/g, '<span class="path">$1</span>');

  async function guideModal(id) {
    try { guidesCache = guidesCache || await tally.hub.guides(); } catch { guidesCache = {}; }
    const g = guidesCache[id];
    if (!g) { toast(tr('No guide for this one yet.')); return; }
    const m = $('#modal');
    const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
    const steps = g.steps.map((s, i) => `<li class="guide-step"><div>${inlineCode(s.text)}</div>
      ${s.cmd ? `<div class="guide-cmd"><code>${E(s.cmd)}</code>
        <button class="btn hub-dash" data-gact="copy" data-i="${i}">${tr('Copy')}</button>
        ${s.run ? `<button class="btn hub-dash" data-gact="run" data-i="${i}" title="${tr('Opens a terminal and runs this command')}">${ICONS.terminal}${tr('Run')}</button>` : ''}</div>` : ''}</li>`).join('');
    m.ondblclick = null;
    m.innerHTML = `<div class="modal guide">
      <h2>${E(g.title)}</h2><p>${E(g.intro || '')}</p>
      <ol class="guide-steps">${steps}</ol>
      ${(g.notes || []).map((n) => `<div class="hint" style="margin:10px 0 0">${inlineCode(n)}</div>`).join('')}
      <div class="modal-actions" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div style="display:flex;gap:8px;flex-wrap:wrap">${(g.links || []).map((l) => `<button class="btn" data-gact="link" data-url="${E(l.url)}">${E(l.label)}</button>`).join('')}</div>
        <button class="btn primary" data-act="mclose">${tr('Done##close')}</button></div></div>`;
    m.hidden = false;
    m.onclick = async (e) => {
      if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(); return; }
      const b = e.target.closest('[data-gact]');
      if (!b) return;
      if (b.dataset.gact === 'link') { if (!await tally.hub.open(b.dataset.url)) toast(tr('That link is not allowed.')); return; }
      const step = g.steps[Number(b.dataset.i)];
      if (b.dataset.gact === 'copy') {
        try { await navigator.clipboard.writeText(step.cmd); toast(tr('Command copied')); } catch { toast(tr('Could not copy; select it and press Ctrl+C.')); }
        return;
      }
      if (b.dataset.gact === 'run') {
        const res = await tally.hub.runGuideStep(id, Number(b.dataset.i));
        toast(res.ok ? tr('Running in a new terminal…') : res.error, res.ok ? 2600 : 5000);
      }
    };
  }

  const downloadButton = (id) => {
    const d = guidesCache && guidesCache[id] && guidesCache[id].download;
    return d ? `<button class="btn" data-act="hubdownload" data-id="${id}" title="${E(d.hint || '')}">${ICONS.import}${tr('Download')}</button>` : '';
  };
  const guideButton = (id, only) => `<button class="btn ${only ? '' : 'ghost'}" data-act="hubguide" data-id="${id}">${only ? tr('How to set up') : tr('Guide')}</button>`;

  // ---------- coding tools ----------
  async function loadTools() {
    if (st.loading) return;
    st.loading = true;
    try {
      const [tools, g] = await Promise.all([tally.hub.tools(), guidesCache ? guidesCache : tally.hub.guides()]);
      st.tools = tools;
      guidesCache = g;
    } catch { st.tools = st.tools || []; }
    st.loading = false;
    if (state.view === 'tools') { drawTools(); drawOllama(); }
  }

  function limitLine(l) {
    if (!l || !l.primary) return '';
    const w = l.primary;
    const span = w.windowMinutes >= 1440 ? trn(Math.round(w.windowMinutes / 1440), '{n}-day window##one', '{n}-day window')
      : w.windowMinutes ? trn(Math.round(w.windowMinutes / 60), '{n}-hour window##one', '{n}-hour window') : '';
    const reset = w.resetsAt ? ` · ${tr('resets {day}', { day: E(Fmt.resetDay(new Date(w.resetsAt).toISOString())) })}` : '';
    const color = Fmt.level(w.usedPercent) || COLOR;
    const plan = l.plan ? tr('{name} plan', { name: l.plan.charAt(0).toUpperCase() + l.plan.slice(1) }) : tr('Plan');
    return `<div class="bar-row" style="margin-top:12px"><div class="top"><span>${E(plan)}${span ? ' · ' + span : ''}</span><b class="num">${Fmt.pct(w.usedPercent)}%</b></div>
      ${bar(w.usedPercent, color, tipHtml(tr('Plan limit (from Codex logs)'), [[color, tr('Used'), Fmt.pct(w.usedPercent) + '%']], tr('As of {ago}', { ago: `<span data-ago="${l.at}"></span>` }) + reset))}</div>`;
  }

  function toolCard(t) {
    const color = COLOR;
    const status = t.installed ? (t.lastActivity ? `${tr('Last active {ago}', { ago: `<span data-ago="${t.lastActivity}"></span>` })}` : tr('Installed')) : tr('Not found on this computer');
    const head = `<div class="card-head"><div class="avatar" style="--c:${color}">${E(t.name.charAt(0))}</div>
      <div class="card-title"><div class="name">${E(t.name)}</div><div class="email">${status}</div></div>
      ${t.installed ? guideButton(t.id, false) : ''}<button class="btn ghost hub-dash" data-act="hubopen" data-url="${E(t.dashboard)}" title="${tr('Open its usage dashboard')}">${ICONS.external}${tr('Dashboard')}</button></div>`;
    if (!t.installed) return `<div class="card hub-tool off" style="--c:${color}">${head}<div class="hint" style="margin:14px 0 0">${E(t.note)}</div>
      <div class="hub-actions">${downloadButton(t.id)}${guideButton(t.id, !downloadButton(t.id))}</div></div>`;
    if (t.kind === 'presence') return `<div class="card hub-tool" style="--c:${color}">${head}<div class="hint" style="margin:14px 0 0">${E(t.note)}</div></div>`;
    const top = Object.entries(t.models || {}).sort((a, b) => b[1].total - a[1].total).slice(0, 3);
    const days = t.days || [];
    const dayMax = Math.max(1, ...days.map((d) => d.total));
    const chart = days.map((d, i) => {
      const tip = tipHtml(I18N.day(d.date),
        [[color, tr('Tokens'), Fmt.tokens(d.total)], ['', tr('Output'), Fmt.tokens(d.output)], ['', tr('Turns'), String(d.turns)]]);
      return `<div class="col ${i === days.length - 1 ? 'today' : ''}" ${tipAttr(tip)}><div class="stack" style="--v:${((d.total / dayMax) * 100).toFixed(1)}%;background:${d.total ? color : 'var(--line)'}"></div><div class="lbl">${Fmt.dayLabel(d.date)}</div></div>`;
    }).join('');
    return `<div class="card hub-tool" style="--c:${color}">${head}
      <div class="hub-stats">
        <div><span>${tr('Today')}</span><b class="num">${Fmt.tokens(t.today ? t.today.total : 0)}</b></div>
        <div><span>${tr('Last 7 days')}</span><b class="num">${Fmt.tokens(t.week ? t.week.total : 0)}</b></div>
        <div><span>${tr('Turns')}</span><b class="num">${t.week ? t.week.turns : 0}</b></div>
        <div><span>${tr('Sessions')}</span><b class="num">${t.sessions || 0}</b></div>
      </div>
      <div class="chart hub-mini">${chart}</div>
      ${top.length ? `<div class="hint" style="margin:10px 0 0">${top.map(([m, v]) => `${E(m)} · ${Fmt.tokens(v.total)}`).join('<br/>')}</div>` : ''}
      ${limitLine(t.limits)}
      <div class="hint" style="margin:10px 0 0">${E(t.note)}</div>
    </div>`;
  }

  function drawTools() {
    const el = $('#hubTools');
    if (!el) return;
    if (!st.tools) { setHTML(el, `<div class="loading">${Pixel.counting()}${tr('Looking for AI tools…')}</div>`); return; }
    setHTML(el, `<div class="grid">${st.tools.map(toolCard).join('')}</div>`);
    fillTimes(el);
  }

  // ---------- API spend ----------
  async function loadSpend(force) {
    if (st.spendLoading) return;
    st.spendLoading = true;
    try { [st.spend, st.keys] = await Promise.all([tally.hub.spend(!!force), tally.hub.keys()]); } catch { st.spend = st.spend || []; }
    st.spendLoading = false;
    if (state.view === 'tools') { drawSpend(); drawWeekly(); }
  }

  const money = (v) => (v == null ? '–' : I18N.money(Number(v)));

  function spendCard(p) {
    const status = p.connected ? (p.at ? `${tr('Updated {ago}', { ago: `<span data-ago="${p.at}"></span>` })}` : tr('Connected')) : tr('Not connected');
    const head = `<div class="card-head"><div class="avatar" style="--c:${COLOR}">$</div>
      <div class="card-title"><div class="name">${E(p.name)}</div><div class="email">${status}</div></div>
      <button class="btn ghost hub-dash" data-act="hubopen" data-url="${E(p.dashboard)}">${ICONS.external}${tr('Dashboard')}</button></div>`;
    if (!p.connected) {
      return `<div class="card hub-tool off">${head}<div class="hint" style="margin:14px 0 0">${E(KEY_HELP[p.id])}</div>
        <div class="hub-actions"><button class="btn" data-act="hubkey" data-id="${p.id}">${ICONS.plug}${tr('Connect')}</button><button class="btn ghost" data-act="hubguide" data-id="${p.id}">${tr('How to get a key')}</button></div></div>`;
    }
    const until = p.dataUntil ? I18N.date(p.dataUntil, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    const body = p.error
      ? `<div class="err-line">${ICONS.alert}<span>${E(p.error)}</span></div>`
      : `<div class="hub-stats" style="grid-template-columns:repeat(2,1fr)">
          <div><span>${tr('Today (UTC)')}</span><b class="num">${money(p.today)}</b></div>
          <div><span>${tr('This month')}</span><b class="num">${money(p.month)}</b></div></div>
        ${p.limitRemaining != null ? `<div class="hub-kv"><span>${tr('Key limit left')}</span><b>${money(p.limitRemaining)}</b></div>` : ''}
        ${until ? `<div class="hub-kv"><span>${tr('Complete data until')}</span><b>${E(until)}</b></div>` : ''}
        <div class="hint" style="margin:10px 0 0">${E(p.note || '')}</div>`;
    return `<div class="card hub-tool">${head}${body}
      <div class="hub-actions"><button class="btn" data-act="hubkey" data-id="${p.id}">${tr('Change key')}</button>${guideButton(p.id, false)}<button class="btn danger" data-act="hubkeydel" data-id="${p.id}">${tr('Disconnect')}</button></div></div>`;
  }

  function drawSpend() {
    const el = $('#hubSpend');
    if (!el) return;
    if (!st.spend) { setHTML(el, `<div class="hint">${tr('Loading…')}</div>`); return; }
    const warn = st.keys && !st.keys.secure ? `<div class="err-line" style="margin:0 0 12px">${ICONS.alert}<span>${tr('Secure storage is not available on this computer, so keys cannot be saved.')}</span></div>` : '';
    setHTML(el, warn + `<div class="grid">${st.spend.map(spendCard).join('')}</div>`);
    fillTimes(el);
  }

  function keyModal(id) {
    const p = (st.spend || []).find((x) => x.id === id) || (KEY_NAME[id] ? { id, name: KEY_NAME[id] } : null);
    if (!p) return;
    const m = $('#modal');
    const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
    m.innerHTML = `<div class="modal"><h2>${tr('Connect {name}', { name: E(p.name) })}</h2><p>${E(KEY_HELP[id])}</p>
      <div class="field"><label>${tr('API key')}</label><input class="input" id="hubKey" type="password" autocomplete="off" spellcheck="false" placeholder="${tr('Paste the key')}"/></div>
      <div class="hint">${tr('The key is encrypted with the secure storage of your system and only sent to {name}. Tally never shows it again.', { name: E(p.name) })}</div>
      <div class="modal-actions"><button class="btn" data-act="mclose">${tr('Cancel')}</button><button class="btn primary" id="fgo">${tr('Save')}</button></div></div>`;
    m.hidden = false;
    $('#hubKey').focus();
    m.onclick = async (e) => {
      if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(); return; }
      if (!e.target.closest('#fgo')) return;
      const r = await tally.hub.setKey(KEY_FOR[id], $('#hubKey').value);
      if (!r.ok) { toast(r.error, 5000); return; }
      close();
      toast(tr('Key saved'));
      loadSpend(true);
      drawWeekly();
    };
  }

  // ---------- local models (Ollama) ----------
  async function loadOllama() {
    try { [st.ollama, st.settings] = await Promise.all([tally.hub.ollama(), tally.hub.settings()]); } catch { st.ollama = { running: false }; }
    if (state.view === 'tools') { drawOllama(); drawWeekly(); }
  }

  const gb = (n) => (n ? I18N.number(n / 1e9, n >= 1e10 ? 0 : 1) + ' GB' : '–');

  function drawOllama() {
    const el = $('#hubOllama');
    if (!el) return;
    const o = st.ollama;
    if (!o) { setHTML(el, `<div class="hint">${tr('Checking…')}</div>`); return; }
    const url = (st.settings && st.settings.ollamaUrl) || o.url || '';
    const head = `<div class="card-head"><div class="avatar" style="--c:${COLOR}">O</div>
      <div class="card-title"><div class="name">Ollama ${o.version ? `<span class="hint" style="margin:0">v${E(o.version)}</span>` : ''}</div><div class="email">${E(url)}</div></div>
      <span class="hub-pill ${o.running ? 'ok' : ''}">${o.running ? tr('Running##Ollama') : tr('Not running##Ollama')}</span></div>`;
    const loaded = new Map((o.loaded || []).map((m) => [m.name, m]));
    const rows = (o.models || []).map((m) => {
      const l = loaded.get(m.name);
      const meta = [m.parameters, m.quantization, gb(m.size)].filter(Boolean).join(' · ');
      return `<div class="hub-kv"><span>${E(m.name)}${m.embedding ? ` <em class="stag">embeddings</em>` : ''}</span><b>${E(meta)}${l ? ` · <span style="color:var(--ok)">${l.vram ? tr('loaded, {size} VRAM', { size: gb(l.vram) }) : tr('loaded')}</span>` : ''}</b></div>`;
    }).join('');
    const body = o.running
      ? (rows || `<div class="hint" style="margin:14px 0 0">${tr('No models installed yet. Run <span class="path">ollama pull llama3.2</span>.')}</div>`)
      : `<div class="hint" style="margin:14px 0 0">${tr('Install Ollama and start it to use local models for smart search and summaries. Nothing leaves your computer. Press "Guide" for the steps.')}</div>`;
    setHTML(el, `<div class="panel">${head}<div style="margin-top:12px">${body}</div>
      <div class="hub-actions"><input class="input" id="hubOllamaUrl" style="max-width:280px" value="${E(url)}" spellcheck="false"/><button class="btn" data-act="hubollamaurl">${tr('Save address')}</button><button class="btn" data-act="hubollama">${ICONS.refresh}${tr('Check again')}</button>${o.running ? guideButton('ollama', false) : downloadButton('ollama') + guideButton('ollama', !downloadButton('ollama'))}</div></div>`);
  }

  // ---------- weekly summary ----------
  const week = { latest: null, busy: false, loaded: false };

  async function loadWeekly() {
    try { week.latest = await tally.hub.weekly(); } catch { week.latest = null; }
    week.loaded = true;
    if (state.view === 'tools') drawWeekly();
  }

  // A small, safe Markdown subset: headings, bullets and bold. Everything is escaped first.
  function markdown(text) {
    const out = [];
    let list = false;
    for (const raw of String(text || '').split('\n')) {
      const line = E(raw).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
      const h = line.match(/^#{1,4}\s+(.*)$/);
      const li = line.match(/^\s*[-*]\s+(.*)$/);
      if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${li[1]}</li>`); continue; }
      if (list) { out.push('</ul>'); list = false; }
      if (h) out.push(`<h4>${h[1]}</h4>`);
      else if (line.trim()) out.push(`<p>${line}</p>`);
    }
    if (list) out.push('</ul>');
    return out.join('');
  }

  function drawWeekly() {
    const el = $('#hubWeekly');
    if (!el) return;
    const cfg = st.settings || { summaryProvider: 'ollama', summaryModel: '' };
    const anthropic = cfg.summaryProvider === 'anthropic';
    const keyOk = st.keys && st.keys.saved && st.keys.saved['anthropic-api'];
    const chatModels = ((st.ollama && st.ollama.models) || []).filter((m) => !m.embedding).map((m) => m.name);
    const modelPick = anthropic
      ? `<span class="hint" style="margin:0">${tr('Model: {name}', { name: E((window.tally && window.tally.currentModels && window.tally.currentModels.opus) || tr('the current Opus')) })} · ${keyOk ? tr('key saved') : tr('no key yet')}</span><button class="btn hub-dash" data-act="hubkey" data-id="claudeapi">${keyOk ? tr('Change key') : tr('Add key')}</button>`
      : `<select class="input" id="hubSumModel" style="max-width:240px">${['', ...chatModels].map((m) => `<option value="${E(m)}" ${m === cfg.summaryModel ? 'selected' : ''}>${m ? E(m) : tr('First installed chat model')}</option>`).join('')}</select>`;
    const privacy = anthropic
      ? tr('Sends a short digest (folder names, chat names and a few of your prompts from this week) to Anthropic.')
      : tr('Runs on this computer with Ollama. Nothing leaves your computer.');
    const l = week.latest;
    const result = l
      ? `<div class="hub-summary">${markdown(l.text)}</div><div class="hint" style="margin:10px 0 0">${trn(l.chats, 'Written {ago} by {model} ({where}) from {n} chat.', 'Written {ago} by {model} ({where}) from {n} chats.',
        { ago: `<span data-ago="${l.at}"></span>`, model: E(l.model || l.provider), where: l.provider === 'anthropic' ? tr('Anthropic API') : tr('Ollama, on this computer') })}</div>`
      : `<div class="hint" style="margin:0">${week.loaded ? tr('No summary yet.') : tr('Loading…')}</div>`;
    setHTML(el, `<div class="panel">
      <div class="hub-actions" style="margin:0 0 14px">
        <div class="seg"><button class="${anthropic ? '' : 'on'}" data-act="hubsumprov" data-id="ollama">${tr('Local (Ollama)')}</button><button class="${anthropic ? 'on' : ''}" data-act="hubsumprov" data-id="anthropic">${tr('Anthropic API')}</button></div>
        ${modelPick}
        <button class="btn primary" data-act="hubsumgen" ${week.busy ? 'disabled' : ''}>${week.busy ? tr('Writing…') : tr("Write this week's summary")}</button>
      </div>
      <div class="hint" style="margin:0 0 14px">${E(privacy)}</div>
      ${result}</div>`);
    fillTimes(el);
    const sel = $('#hubSumModel');
    if (sel) sel.onchange = async () => { const r = await tally.hub.setSettings({ summaryModel: sel.value }); if (r.ok) st.settings = r.settings; };
  }

  async function generateWeekly() {
    week.busy = true;
    drawWeekly();
    const r = await tally.hub.generateWeekly();
    week.busy = false;
    if (r.ok) { week.latest = r.result; toast(tr('Summary ready')); } else toast(r.error, 6000);
    drawWeekly();
  }

  // ---------- smart chat search (Sessions page) ----------
  // Off by default. When on, a search asks the local index (Ollama embeddings) and the
  // chats are ranked by meaning; until the answer arrives, or if it fails, the plain
  // text search is used.
  const smart = { on: localStorage.getItem('tally.smartSearch') === '1', status: null, q: '', scores: null, error: null, timer: null, progress: null };
  const MIN_SCORE = 0.45;

  function sessionsToolbar() {
    return `<button class="btn ${smart.on ? 'primary' : ''}" data-act="hubsmart" title="${tr('Search by meaning with a local model (Ollama)')}">${ICONS.search}${tr('Smart')}</button>`;
  }

  async function loadSmartStatus() {
    try { smart.status = await tally.hub.searchStatus(); } catch { smart.status = null; }
    drawSmartInfo();
  }

  function drawSmartInfo() {
    const el = $('#hubSmartInfo');
    if (!el) return;
    if (!smart.on) { setHTML(el, ''); return; }
    const s = smart.status;
    let text;
    if (smart.progress && !smart.progress.finished) text = `${tr('Indexing chats… {done} of {total}', { done: smart.progress.done || 0, total: smart.progress.total || 0 })} <button class="btn hub-dash" data-act="hubsmartcancel">${tr('Stop')}</button>`;
    else if (smart.error) text = `${tr('{error} Plain text search is used.', { error: `<span class="bad">${E(smart.error)}</span>` })}`;
    else if (s && s.indexed && s.model === s.embedModel) text = `${trn(s.indexed, 'Smart search on · {n} chat indexed with {model}.', 'Smart search on · {n} chats indexed with {model}.', { model: E(s.model) })} <button class="btn hub-dash" data-act="hubsmartbuild">${tr('Update index')}</button>`;
    else text = `${tr('Smart search needs an index of your chats, made on this computer with {model}.', { model: E((s && s.embedModel) || tr('an embedding model')) })} <button class="btn hub-dash" data-act="hubsmartbuild">${tr('Build index')}</button>`;
    setHTML(el, `<div class="hint hub-smart">${text}</div>`);
  }

  async function buildIndex() {
    smart.error = null;
    const r = await tally.hub.buildSearch();
    if (!r.ok) { smart.error = r.error; drawSmartInfo(); return; }
    smart.progress = { done: 0, total: 0 };
    drawSmartInfo();
  }

  tally.hub.onSearchProgress((p) => {
    smart.progress = p;
    if (p.finished) {
      smart.progress = null;
      if (p.error) smart.error = p.error;
      else toast(p.cancelled ? tr('Indexing stopped') : trn(p.indexed, 'Search index ready · {n} chat', 'Search index ready · {n} chats'));
      smart.scores = null;
      loadSmartStatus();
      if (state.view === 'sessions') renderSessionList();
      return;
    }
    drawSmartInfo();
  });

  function ask(q) {
    clearTimeout(smart.timer);
    smart.timer = setTimeout(async () => {
      const r = await tally.hub.search(q);
      if (q !== smart.q) return; // a newer search is on its way
      if (r.ok) { smart.scores = new Map(r.results.map((x) => [x.id, x.score])); smart.error = null; } else { smart.scores = null; smart.error = r.error; }
      drawSmartInfo();
      if (state.view === 'sessions') renderSessionList();
    }, 350);
  }

  // Groups ranked by meaning, or null to fall back to the plain text filter.
  function rankGroups(groups, q, members) {
    if (!smart.on || !smart.status || !smart.status.indexed) return null;
    if (q !== smart.q) { smart.q = q; smart.scores = null; ask(q); return null; }
    if (!smart.scores) return null;
    const text = (g) => members(g).some((s) => [s.name, s.title, s.folder].some((t) => t && t.toLowerCase().includes(q)));
    const score = (g) => Math.max(0, ...members(g).map((s) => smart.scores.get(s.id) || 0));
    return groups
      .map((g) => ({ g, s: score(g), t: text(g) }))
      .filter((x) => x.t || x.s >= MIN_SCORE)
      .sort((a, b) => (b.s + (b.t ? 0.2 : 0)) - (a.s + (a.t ? 0.2 : 0)))
      .map((x) => x.g);
  }

  async function toggleSmart(btn) {
    smart.on = !smart.on;
    localStorage.setItem('tally.smartSearch', smart.on ? '1' : '0');
    btn.classList.toggle('primary', smart.on);
    smart.q = '';
    smart.scores = null;
    smart.error = null;
    if (smart.on) await loadSmartStatus(); else drawSmartInfo();
    renderSessionList();
  }

  if (smart.on) loadSmartStatus();

  // ---------- page ----------
  function render(full) {
    if (full || !$('#hubTools')) {
      main._html = null;
      main.dataset.ids = '';
      main.innerHTML = `<div class="page-head"><div><h1>AI Hub</h1><p>${tr('Your other AI tools, side by side with your Claude Code accounts. Usage is read on this computer; API spend only with keys you add.')}</p></div>
          <button class="btn" data-act="hubrefresh">${ICONS.refresh}${tr('Refresh')}</button></div>
        <div class="hub-section ${ANIM}"><h2>${tr('Coding tools')}</h2><div id="hubTools"></div></div>
        <div class="hub-section ${ANIM}"><h2>${tr('API spend <span class="hint">with your own keys, today and this month</span>')}</h2><div id="hubSpend"></div></div>
        <div class="hub-section ${ANIM}"><h2>${tr('Local models <span class="hint">Ollama on this computer</span>')}</h2><div id="hubOllama"></div></div>
        <div class="hub-section ${ANIM}"><h2>${tr('Weekly summary <span class="hint">what you worked on, written only when you ask</span>')}</h2><div id="hubWeekly"></div></div>`;
      loadTools();
      loadSpend(false);
      loadOllama();
      loadWeekly();
    }
    drawTools();
    drawSpend();
    drawOllama();
    drawWeekly();
  }

  // Clicks on hub controls (called from app.js' click handler). Returns true when handled.
  async function onClick(act, el) {
    if (act === 'hubopen') { if (!await tally.hub.open(el.dataset.url)) toast(tr('That link is not allowed.')); return true; }
    if (act === 'hubrefresh') { loadTools(); loadSpend(true); loadOllama(); return true; }
    if (act === 'hubgo') { go('tools'); return true; }
    if (act === 'hubsumgen') { if (!week.busy) generateWeekly(); return true; }
    if (act === 'hubsumprov') {
      const r = await tally.hub.setSettings({ summaryProvider: el.dataset.id });
      if (r.ok) st.settings = r.settings;
      drawWeekly();
      return true;
    }
    if (act === 'hubsmart') { toggleSmart(el); return true; }
    if (act === 'hubsmartbuild') { buildIndex(); return true; }
    if (act === 'hubsmartcancel') { await tally.hub.cancelSearch(); return true; }
    if (act === 'hubollama') { st.ollama = null; drawOllama(); loadOllama(); return true; }
    if (act === 'hubollamaurl') {
      const r = await tally.hub.setSettings({ ollamaUrl: $('#hubOllamaUrl').value });
      if (!r.ok) { toast(r.error, 4000); return true; }
      st.settings = r.settings;
      toast(tr('Address saved'));
      loadOllama();
      return true;
    }
    if (act === 'hubguide') { guideModal(el.dataset.id); return true; }
    if (act === 'hubdownload') {
      const r = await tally.hub.download(el.dataset.id);
      if (!r.ok) toast(r.error, 5000);
      else toast(r.type === 'url' ? tr('Opening the download page…') : tr('Installing in a new terminal…'));
      return true;
    }
    if (act === 'hubkey') { keyModal(el.dataset.id); return true; }
    if (act === 'hubkeydel') {
      if (await askUser({ title: tr('Disconnect?'), text: tr('The saved key is deleted from this computer.'), ok: tr('Disconnect'), danger: true })) { await tally.hub.deleteKey(KEY_FOR[el.dataset.id]); loadSpend(true); }
      return true;
    }
    return false;
  }

  return { render, onClick, sessionsToolbar, drawSmartInfo, rankGroups };
})();
