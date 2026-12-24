'use strict';
// The AI Hub page: other AI coding tools on this computer. Uses the helpers that app.js
// defines (E, Fmt, setHTML, main, toast, tipHtml, tipAttr, ICONS).

/* exported Hub */
const Hub = (() => {
  const st = { tools: null, loading: false };
  const TOOL_COLORS = { codex: '#F4F4F5', gemini: '#A9B9CB', cursor: '#BDBDC4', windsurf: '#A3C2B5' };

  async function loadTools() {
    if (st.loading) return;
    st.loading = true;
    try { st.tools = await tally.hub.tools(); } catch { st.tools = st.tools || []; }
    st.loading = false;
    if (state.view === 'tools') drawTools();
  }

  function limitLine(l) {
    if (!l || !l.primary) return '';
    const w = l.primary;
    const span = w.windowMinutes >= 1440 ? `${Math.round(w.windowMinutes / 1440)}-day` : w.windowMinutes ? `${Math.round(w.windowMinutes / 60)}-hour` : '';
    const reset = w.resetsAt ? ` · resets ${E(Fmt.resetDay(new Date(w.resetsAt).toISOString()))}` : '';
    const color = Fmt.level(w.usedPercent) || '#E4E4E7';
    return `<div class="bar-row" style="margin-top:12px"><div class="top"><span>${E(l.plan ? l.plan.charAt(0).toUpperCase() + l.plan.slice(1) + ' plan' : 'Plan')}${span ? ' · ' + span + ' window' : ''}</span><b class="num">${Fmt.pct(w.usedPercent)}%</b></div>
      ${bar(w.usedPercent, color, tipHtml('Plan limit (from Codex logs)', [[color, 'Used', Fmt.pct(w.usedPercent) + '%']], `As of <span data-ago="${l.at}"></span>${reset}`))}</div>`;
  }

  function toolCard(t) {
    const color = TOOL_COLORS[t.id] || '#E4E4E7';
    const head = `<div class="card-head"><div class="avatar" style="background:${color}">${E(t.name.charAt(0))}</div>
      <div class="card-title"><div class="name">${E(t.name)}</div><div class="email">${t.installed ? (t.lastActivity ? `Last active <span data-ago="${t.lastActivity}"></span>` : 'Installed') : 'Not found on this computer'}</div></div>
      <button class="btn hub-dash" data-act="hubopen" data-url="${E(t.dashboard)}" title="Open its usage dashboard">Dashboard</button></div>`;
    if (!t.installed) return `<div class="card hub-tool off" style="--c:${color}">${head}<div class="hint" style="margin:14px 0 0">${E(t.note)}</div></div>`;
    if (t.kind === 'presence') return `<div class="card hub-tool" style="--c:${color}">${head}<div class="hint" style="margin:14px 0 0">${E(t.note)}</div></div>`;
    const top = Object.entries(t.models || {}).sort((a, b) => b[1].total - a[1].total).slice(0, 3);
    const dayMax = Math.max(1, ...(t.days || []).map((d) => d.total));
    const chart = (t.days || []).map((d, i) => {
      const tip = tipHtml(new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }),
        [[color, 'Tokens', Fmt.tokens(d.total)], ['', 'Output', Fmt.tokens(d.output)], ['', 'Turns', String(d.turns)]]);
      return `<div class="col ${i === t.days.length - 1 ? 'today' : ''}" ${tipAttr(tip)}><div class="stack" style="height:${Math.max(2, (d.total / dayMax) * 100)}%;background:linear-gradient(180deg,${color},${color}55)"></div><div class="lbl">${Fmt.dayLabel(d.date)}</div></div>`;
    }).join('');
    return `<div class="card hub-tool" style="--c:${color}">${head}
      <div class="hub-stats">
        <div><span>Today</span><b class="num">${Fmt.tokens(t.today ? t.today.total : 0)}</b></div>
        <div><span>Last 7 days</span><b class="num">${Fmt.tokens(t.week ? t.week.total : 0)}</b></div>
        <div><span>Turns</span><b class="num">${t.week ? t.week.turns : 0}</b></div>
        <div><span>Sessions</span><b class="num">${t.sessions || 0}</b></div>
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
    if (!st.tools) { setHTML(el, '<div class="hint">Looking for AI tools…</div>'); return; }
    setHTML(el, `<div class="grid">${st.tools.map(toolCard).join('')}</div>`);
    fillTimes(el);
  }

  function render(full) {
    if (full || !$('#hubTools')) {
      main._html = null;
      main.dataset.ids = '';
      main.innerHTML = `<div class="page-head"><div><h1>AI Hub</h1><p>Your other AI tools, side by side with your Claude Code accounts. Everything here is read on this computer.</p></div>
          <button class="btn" data-act="hubrefresh">${ICONS.refresh}Refresh</button></div>
        <div class="hub-section ${ANIM}"><h2>Coding tools</h2><div id="hubTools"></div></div>`;
      loadTools();
    }
    drawTools();
  }

  // Clicks on hub controls (called from app.js' click handler). Returns true when handled.
  async function onClick(act, el) {
    if (act === 'hubopen') { if (!await tally.hub.open(el.dataset.url)) toast('That link is not allowed.'); return true; }
    if (act === 'hubrefresh') { loadTools(); return true; }
    return false;
  }

  return { render, onClick, refresh: () => state.view === 'tools' && loadTools() };
})();
