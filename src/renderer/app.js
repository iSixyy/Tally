'use strict';

// Onyx theme: shaded whites first, then muted tones that still tell accounts apart.
const PALETTE = ['#F4F4F5', '#BDBDC4', '#8A8A94', '#D8CBB5', '#A9B9CB', '#BBADC9', '#A3C2B5', '#C9ADAD'];
const MODEL_COLORS = { Opus: '#F4F4F5', Sonnet: '#B4B4BB', Haiku: '#7C7C85', Fable: '#D8CBB5', Other: '#4A4A52' };
const SHADES = { output: '#FAFAFA', input: '#B4B4BB', cacheWrite: '#7C7C85', cacheRead: '#3A3A41' };

const state = { accounts: [], settings: {}, view: 'overview', detailId: null };
// Extension points for feature scripts loaded after this one (see v13.js): extra pages,
// extra Settings panels and extra buttons on each Sessions row.
const TallyExt = { views: {}, settings: [], sessionActions: [] };
const shownEmails = new Set(); // account ids whose email the user clicked to see
let ANIM = 'fade-in'; // entrance animation only on full renders
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');
const E = Fmt.esc;

// Bars, rings and chart columns move from their old value to the new one instead of jumping,
// and grow from zero the first time they are drawn. Only transform and opacity move, so the
// page is not laid out or painted again on every frame.
const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const METERS = '.bar > span, .mini-bars span, .ring .val, .chart .stack';
function meterValue(n) { // 0 to 1
  if (n.classList.contains('val')) return 1 - n.getAttribute('stroke-dashoffset') / n.getAttribute('stroke-dasharray');
  return parseFloat(n.classList.contains('stack') ? n.style.height : n.style.width) / 100 || 0;
}
function glideMeters(el, before) {
  const now = el.querySelectorAll(METERS);
  if (before && before.length !== now.length) return;
  now.forEach((n, i) => {
    const to = meterValue(n);
    const from = before ? before[i] : 0;
    if (to < 0.005 || Math.abs(to - from) < 0.001) return;
    const start = n.classList.contains('val') ? { transform: `rotate(${(from - to) * 360}deg)` }
      : { transform: n.classList.contains('stack') ? `scaleY(${from / to})` : `scaleX(${from / to})` };
    if (!before) start.opacity = 0;
    n.animate([start, {}], { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  });
}

// Replace markup only when it changed, so hover and scroll survive live updates.
function setHTML(el, html) {
  if (!el || el._html === html) return false;
  const animate = !calmMotion.matches && !document.hidden;
  const before = animate && el._html != null ? [...el.querySelectorAll(METERS)].map(meterValue) : null;
  el._html = html;
  el.innerHTML = html;
  if (animate) glideMeters(el, before);
  return true;
}

const ICONS = {
  terminal: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  key: '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg>',
  gauge: '<svg viewBox="0 0 24 24"><path d="M12 14l4-4M3.3 17a9 9 0 1 1 17.4 0"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  import: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4"/></svg>',
  clear: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4V5a1 1 0 0 1 1-1h10v1"/></svg>',
  export: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
};

// ---------- helpers ----------
function acc(id) { return state.accounts.find((a) => a.id === id); }
function privateText(a, s) { return shownEmails.has(a.id) ? String(s || '') : Fmt.maskEmail(s); }
function emailButton(a) {
  const shown = shownEmails.has(a.id);
  return `<button class="email-toggle" data-email="${a.id}" title="${shown ? 'Hide email' : 'Show email'}" aria-pressed="${shown}">${E(privateText(a, a.profile.email))}</button>`;
}
function colorFor(a, p, meter) { return Fmt.level(p, meter) || a.color; }

function ring(p, color, size = 74, stroke = 7) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = p == null ? 0 : Math.min(100, Math.max(0, p));
  return `<div class="ring"><svg viewBox="0 0 ${size} ${size}">
    <circle class="track" cx="${size / 2}" cy="${size / 2}" r="${r}"/>
    <circle class="val" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${color}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - v / 100)}"/>
  </svg><div class="pct num"><span>${p == null ? '–' : Fmt.pct(p)}<small>${p == null ? '' : '%'}</small></span></div></div>`;
}

function bar(p, color, tip) {
  const v = p == null ? 0 : Math.min(100, Math.max(0, p));
  return `<div class="bar" ${tip ? `data-tip="${E(tip)}"` : ''}><span style="width:${v}%;background:${color}"></span></div>`;
}

// ---------- tooltips ----------
// Tooltip content is HTML built here (user text already escaped), stored escaped in data-tip.
function tipHtml(title, rows, foot) {
  return `<div class="tt-t">${title}</div>`
    + rows.map(([color, label, value]) => `<div class="tt-r">${color ? `<i style="background:${color}"></i>` : ''}<span>${label}</span><b>${value}</b></div>`).join('')
    + (foot ? `<div class="tt-f">${foot}</div>` : '');
}
const tipAttr = (html) => `data-tip="${E(html)}"`;

function hourLabel(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric' });
}

function hourStarts(n) {
  const now = Math.floor(Date.now() / 3600000) * 3600000;
  return Array.from({ length: n }, (_, i) => now - (n - 1 - i) * 3600000);
}

function breakdownRows(d, color) {
  return [
    [SHADES.output, 'Output', Fmt.tokens(d.output)],
    [SHADES.input, 'Input', Fmt.tokens(d.input)],
    [SHADES.cacheWrite, 'Cache write', Fmt.tokens(d.cacheWrite)],
    [SHADES.cacheRead, 'Cache read', Fmt.tokens(d.cacheRead)],
  ];
}

function limitTip(name, l, color, localTokens) {
  if (!l) return tipHtml(E(name), [], 'No data yet');
  const p = Math.min(100, l.percent);
  const rows = [[color, 'Used', Fmt.pct(p) + '%'], ['#3a3a48', 'Remaining', Fmt.pct(Math.max(0, 100 - p)) + '%']];
  if (localTokens != null) rows.push(['', 'Tokens in window (this PC)', Fmt.tokens(localTokens)]);
  const foot = l.resetsAt ? `Resets ${E(Fmt.resetDay(l.resetsAt))} · in <span data-reset="${E(l.resetsAt)}"></span>` : '';
  return tipHtml(E(name), rows, foot);
}

function sparkline(values, color) {
  const w = 200, h = 30, n = values.length;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [((i + 0.5) / n) * w, h - 3 - (v / max) * (h - 8)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const id = 'g' + color.replace('#', '');
  const starts = hourStarts(n);
  const hits = values.map((v, i) => `<div ${tipAttr(tipHtml(`${hourLabel(starts[i])} – ${hourLabel(starts[i] + 3600000)}`, [[color, 'Tokens', Fmt.tokens(v)]], i === n - 1 ? 'Current hour' : ''))} style="--y:${(pts[i][1] / h) * 100}%"><i></i></div>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <path d="${line} L${pts[n - 1][0]} ${h} L${pts[0][0]} ${h} Z" fill="url(#${id})" stroke="none"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
  </svg><div class="spark-hits">${hits}</div>`;
}

// Accounts that share chat history read the same transcripts: count their tokens once.
function historyGroups(list) {
  const groups = new Map();
  for (const a of list) {
    const key = a.localKey || a.id;
    if (!groups.has(key)) groups.set(key, { key, accounts: [], local: a.local });
    const g = groups.get(key);
    g.accounts.push(a);
    if (!g.local && a.local) g.local = a.local;
  }
  return [...groups.values()].map((g) => ({
    ...g,
    shared: g.accounts.length > 1,
    label: g.accounts.length > 1 ? 'Shared history' : g.accounts[0].label,
    labelHtml: g.accounts.length > 1 ? `Shared · ${g.accounts.map((a) => E(a.label)).join(', ')}` : E(g.accounts[0].label),
    color: g.accounts.length > 1 ? '#E4E4E7' : g.accounts[0].color,
  }));
}
const sharedTag = (a) => (a.sharedWith > 1 ? ` <span class="stag" ${tipAttr(tipHtml('Shared chat history', [], `Tokens of all ${a.sharedWith} accounts that share history — transcripts don't record which account sent each message.`))}>shared</span>` : '');

function planBadge(a) {
  const plan = a.profile && a.profile.plan;
  if (!plan) return '<span class="badge">Detecting…</span>';
  return `<span class="badge ${E(plan.key)}">${E(plan.name)}</span>`;
}

function avatar(a, size) {
  const dim = size ? `width:${size}px;height:${size}px;border-radius:${Math.round(size / 3.1)}px;font-size:${Math.round(size * 0.38)}px;` : '';
  return `<div class="avatar" style="${dim}background:${a.color}">${E(Fmt.initials(a.label))}</div>`;
}

function stateBlock(a) {
  if (a.status === 'ok' || (a.status === 'loading' && a.usage)) return '';
  if (a.status === 'loading') {
    return `<div class="overlay-state"><div class="ico">${ICONS.refresh}</div><div class="txt"><b>Connecting…</b><span>Reading credentials and usage</span></div></div>`;
  }
  if (a.status === 'signed_out') {
    return `<div class="overlay-state"><div class="ico">${ICONS.key}</div><div class="txt"><b>Waiting for sign-in</b><span>Finish logging in from the terminal window.</span></div>
      <button class="btn primary" data-act="login" data-id="${a.id}">${ICONS.key}Log in</button></div>`;
  }
  if (a.status === 'expired') {
    return `<div class="overlay-state"><div class="ico">${ICONS.key}</div><div class="txt"><b>Session expired</b><span>${E(a.error || 'Log in again to resume tracking.')}</span></div>
      <button class="btn primary" data-act="login" data-id="${a.id}">${ICONS.key}Log in</button></div>`;
  }
  return '';
}

function errorLine(a) {
  if (a.status !== 'error') return '';
  return `<div class="hint" style="color:#ff8f99;margin:0 0 10px">⚠ ${E(a.error || 'Could not reach the API')} — showing last known data.</div>`;
}

// ---------- sidebar ----------
function renderSidebar() {
  $('#accCount').textContent = state.accounts.length;
  setHTML($('#sideAccounts'), state.accounts.map((a) => {
    const s = a.usage && a.usage.session ? a.usage.session.percent : null;
    const w = a.usage && a.usage.weekly ? a.usage.weekly.percent : null;
    const meter = a.usage && a.usage.meter;
    const sub = a.profile && a.profile.plan ? a.profile.plan.name : a.status === 'ok' ? '' : a.status.replace('_', ' ');
    const tip = tipHtml(E(a.label), [
      [colorFor(a, s, meter), 'Session', s == null ? '–' : Fmt.pct(s) + '%'],
      [colorFor(a, w, meter), 'Weekly', w == null ? '–' : Fmt.pct(w) + '%'],
    ], E(a.profile && a.profile.email ? privateText(a, a.profile.email) : a.configDir));
    return `<button class="side-acc ${state.view === 'detail' && state.detailId === a.id ? 'active' : ''}" data-open="${a.id}" ${tipAttr(tip)}>
      ${avatar(a, 30)}
      <div class="meta"><div class="name">${E(a.label)}${a.active ? '<i class="dot-live"></i>' : ''}</div><div class="sub">${E(sub)}</div></div>
      <div class="mini-bars">
        <div><span style="width:${s || 0}%;background:${colorFor(a, s, meter)}"></span></div>
        <div><span style="width:${w || 0}%;background:${colorFor(a, w, meter)}"></span></div>
      </div>
    </button>`;
  }).join(''));
}

// ---------- overview ----------
function renderOverview() {
  const list = state.accounts;
  if (!list.length) {
    setHTML(main, `<div class="page-head"><div><h1>${Fmt.greeting()}</h1><p>Connect your Claude Code accounts to start tracking usage.</p></div></div>
      <div class="empty ${ANIM}"><h2>No accounts yet</h2><p>Tally looks for signed-in Claude Code folders like <span class="path">%USERPROFILE%\\.claude</span>.<br/>Add a new account or import an existing folder.</p>
      <div class="row"><button class="btn primary" data-act="add">${ICONS.plus}Add account</button><button class="btn" data-act="discover">${ICONS.search}Scan again</button></div></div>`);
    return;
  }
  const ok = list.filter((a) => a.usage && Fmt.signedIn(a));
  const active = list.filter((a) => a.active).length;
  const groups = historyGroups(list);
  const tokensToday = groups.reduce((s, g) => s + (g.local ? g.local.today.total : 0), 0);
  const tokensWeek = groups.reduce((s, g) => s + (g.local ? g.local.week.total : 0), 0);
  const hottest = Fmt.busiestSession(list);
  const coolest = Fmt.mostHeadroom(list);

  const ids = list.map((a) => a.id).join(',');
  if (main.dataset.ids !== ids || !$('#ovGrid')) {
    main._html = null;
    main.dataset.ids = ids;
    main.innerHTML = `<div class="page-head" id="ovHead"></div><div class="tiles ${ANIM}" id="ovTiles"></div>
      <div class="grid" id="ovGrid">${list.map((a) => `<div class="card-slot ${ANIM}" data-slot="${a.id}"></div>`).join('')}</div>`;
  }
  setHTML($('#ovHead'), `<div><h1>${Fmt.greeting()}</h1><p>${list.length} account${list.length === 1 ? '' : 's'} · ${active ? `<b style="color:var(--ok)">${active} active now</b>` : 'no live sessions'}</p></div>`);
  setHTML($('#ovTiles'), `
      <div class="tile"><div class="k">${ICONS.user}Accounts</div><div class="v num">${list.length}<small>${ok.length} online</small></div><div class="h">${planSummary(list)}</div></div>
      <div class="tile"><div class="k">${ICONS.gauge}Busiest session</div><div class="v num">${hottest ? Fmt.pct(hottest.usage.session.percent) + '<small>%</small>' : '–'}</div><div class="h">${hottest ? E(hottest.label) + ' · resets in <span data-reset="' + E(hottest.usage.session.resetsAt || '') + '"></span>' : 'No data yet'}</div></div>
      <div class="tile"><div class="k">${ICONS.bolt}Most headroom</div><div class="v num">${coolest ? Fmt.pct(Math.max(0, 100 - coolest.p)) + '<small>% left</small>' : '–'}</div><div class="h">${coolest ? E(coolest.a.label) : 'No data yet'}</div></div>
      <div class="tile"><div class="k">${ICONS.cal}Tokens today</div><div class="v num">${Fmt.tokens(tokensToday)}</div><div class="h">${Fmt.tokens(tokensWeek)} this week · all accounts</div></div>`);
  for (const a of list) setHTML(main.querySelector(`[data-slot="${a.id}"]`), card(a));
}

function planSummary(list) {
  const counts = {};
  for (const a of list) {
    const n = a.profile && a.profile.plan ? a.profile.plan.name : null;
    if (n) counts[n] = (counts[n] || 0) + 1;
  }
  const parts = Object.entries(counts).map(([k, v]) => `${v}× ${E(k)}`);
  return parts.length ? parts.join(' · ') : 'Detecting plans…';
}

function card(a) {
  const u = a.usage;
  const meter = u && u.meter;
  const s = u && u.session;
  const w = u && u.weekly;
  const others = u ? u.limits.filter((l) => l !== s && l.kind !== (s && s.kind) && l.kind !== (w && w.kind)) : [];
  const email = a.profile && a.profile.email ? emailButton(a) : E(a.configDir);
  const body = stateBlock(a) || `
    ${errorLine(a)}
    <div class="rings">
      <div class="ring-box" ${tipAttr(limitTip('Current session · 5h', s, colorFor(a, s && s.percent, meter), a.local && a.local.session.total))}>${ring(s ? s.percent : null, colorFor(a, s && s.percent, meter))}
        <div class="ring-info"><div class="t">Session</div><div class="r">Resets in <b data-reset="${E(s && s.resetsAt || '')}"></b></div>
        <div class="r">${a.local ? Fmt.tokens(a.local.session.total) + ' tokens' + sharedTag(a) : ''}</div></div></div>
      <div class="ring-box" ${tipAttr(limitTip('Weekly · all models', w, colorFor(a, w && w.percent, meter), a.local && a.local.week.total))}>${ring(w ? w.percent : null, colorFor(a, w && w.percent, meter))}
        <div class="ring-info"><div class="t">Weekly</div><div class="r">Resets in <b data-reset="${E(w && w.resetsAt || '')}"></b></div>
        <div class="r">${a.local ? Fmt.tokens(a.local.week.total) + ' tokens' + sharedTag(a) : ''}</div></div></div>
    </div>
    ${others.length ? `<div class="bars">${others.map((l) => `<div class="bar-row"><div class="top"><span>${E(l.label)}</span><b class="num">${Fmt.pct(l.percent)}%</b></div>${bar(l.percent, colorFor(a, l.percent, meter), limitTip(l.label, l, colorFor(a, l.percent, meter)))}</div>`).join('')}</div>` : ''}`;
  return `<div class="card" style="--c:${a.color}" data-open="${a.id}">
    <div class="card-head">${avatar(a)}
      <div class="card-title"><div class="name">${E(a.label)}${a.active ? '<span class="badge live"><i class="dot-live"></i>Live</span>' : ''}</div><div class="email">${email}</div></div>
      ${planBadge(a)}
    </div>
    ${body}
    <div class="card-foot">
      <div class="foot-stat">Today<br/><b class="num">${a.local ? Fmt.tokens(a.local.today.total) : '–'}</b></div>
      <div class="spark" style="--c:${a.color}">${a.local ? sparkline(a.local.hours, a.color) : ''}</div>
      <div class="card-actions">
        <button class="icon-btn" title="Open Claude Code with this account" data-act="terminal" data-id="${a.id}">${ICONS.terminal}</button>
        <button class="icon-btn" title="Refresh now" data-act="refresh" data-id="${a.id}">${ICONS.refresh}</button>
      </div>
    </div>
  </div>`;
}

// ---------- detail ----------
function renderDetail(full) {
  const a = acc(state.detailId);
  if (!a) { go('overview'); return; }
  if (full || !$('#detailStats')) {
    main._html = null;
    main.innerHTML = `
      <button class="back" data-act="back">${ICONS.back}All accounts</button>
      <div class="page-head" id="detailHead"></div>
      <div class="detail-grid">
        <div id="detailStats"></div>
        <div>
          <div class="panel" id="detailInfo"></div>
          <div class="panel">${accountForm(a)}</div>
        </div>
      </div>`;
  }
  const u = a.usage;
  const meter = u && u.meter;
  const s = u && u.session;
  const w = u && u.weekly;
  setHTML($('#detailHead'), `<div style="display:flex;align-items:center;gap:14px">${avatar(a, 52)}
      <div><h1 style="display:flex;align-items:center;gap:10px">${E(a.label)} ${planBadge(a)}${a.active ? '<span class="badge live"><i class="dot-live"></i>Live</span>' : ''}</h1>
      <p>${a.profile && a.profile.email ? emailButton(a) : 'Not signed in'}${a.profile && a.profile.orgName ? ' · ' + E(privateText(a, a.profile.orgName)) : ''}</p></div></div>
    <div style="display:flex;gap:8px">
      <button class="btn" data-act="refresh" data-id="${a.id}">${ICONS.refresh}Refresh</button>
      <button class="btn primary" data-act="terminal" data-id="${a.id}">${ICONS.terminal}Open Claude Code</button>
    </div>`);

  const L = a.local;
  const days = L ? L.days : [];
  const dayMax = Math.max(1, ...days.map((d) => d.total));
  const todayStr = days.length ? days[days.length - 1].date : '';
  setHTML($('#detailStats'), `
    ${stateBlock(a) ? `<div class="panel">${stateBlock(a)}</div>` : ''}
    ${a.status === 'error' ? `<div class="panel">${errorLine(a)}</div>` : ''}
    <div class="panel">
      <h3>Plan limits <span>updated <span data-ago="${(u && u.fetchedAt) || ''}"></span></span></h3>
      <div class="big-rings">
        <div class="ring-col" ${tipAttr(limitTip('Current session · 5h', s, colorFor(a, s && s.percent, meter), L && L.session.total))}>${ring(s ? s.percent : null, colorFor(a, s && s.percent, meter), 120, 10)}<div><b>Current session</b><div class="hint" style="margin:2px 0 0">Resets in <span data-reset="${E(s && s.resetsAt || '')}"></span></div></div></div>
        <div class="ring-col" ${tipAttr(limitTip('Weekly · all models', w, colorFor(a, w && w.percent, meter), L && L.week.total))}>${ring(w ? w.percent : null, colorFor(a, w && w.percent, meter), 120, 10)}<div><b>Weekly</b><div class="hint" style="margin:2px 0 0">${w && w.resetsAt ? 'Resets ' + E(Fmt.resetDay(w.resetsAt)) : '—'}</div></div></div>
        <div style="flex:1;display:flex;flex-direction:column;gap:12px">
          ${(u ? u.limits.filter((l) => l !== s && l !== w) : []).map((l) => `<div class="bar-row"><div class="top"><span>${E(l.label)}</span><b class="num">${Fmt.pct(l.percent)}%</b></div>${bar(l.percent, colorFor(a, l.percent, meter), limitTip(l.label, l, colorFor(a, l.percent, meter)))}
            <div class="hint" style="margin:5px 0 0">Resets in <span data-reset="${E(l.resetsAt || '')}"></span></div></div>`).join('') || `<div class="hint" style="margin:0">${u ? 'No model-specific weekly limits on this plan.' : 'No limit data yet.'}</div><div class="hint" style="margin:0">Session window: 5 hours from your first message. Weekly window: 7 days.</div>`}
          ${u && u.extra ? `<div class="bar-row"><div class="top"><span>Extra usage</span><b class="num">${u.extra.used != null ? u.extra.used.toFixed(2) : '–'} / ${u.extra.limit != null ? u.extra.limit.toFixed(2) : '∞'} ${E(u.extra.currency)}</b></div>${bar(u.extra.percent, a.color)}</div>` : ''}
        </div>
      </div>
    </div>
    <div class="panel">
      <h3>Local activity · last 7 days <span>${a.sharedWith > 1 ? `shared history · ${a.sharedWith} accounts` : "from this machine's Claude Code logs"}</span></h3>
      <div class="chart">${days.map((d) => {
        const h = Math.max(2, (d.total / dayMax) * 100);
        const title = new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
        const tip = tipHtml(title + (d.date === todayStr ? ' · Today' : ''), breakdownRows(d, a.color), `<b>${Fmt.tokens(d.total)}</b> tokens · ${d.messages} replies`);
        return `<div class="col ${d.date === todayStr ? 'today' : ''}" ${tipAttr(tip)}><div class="cv num">${d.total ? Fmt.tokens(d.total) : ''}</div><div class="stack" style="height:${h}%;background:linear-gradient(180deg,${a.color},${a.color}55)"></div><div class="lbl">${Fmt.dayLabel(d.date)}</div></div>`;
      }).join('')}</div>
      <div class="legend"><span>Week so far: <b class="num">${L ? Fmt.tokens(L.week.output) : '–'}</b> output · <b class="num">${L ? Fmt.tokens(L.week.input + L.week.cacheWrite) : '–'}</b> input + cache write · <b class="num">${L ? Fmt.tokens(L.week.cacheRead) : '–'}</b> cache read</span></div>
    </div>
    <div class="panel">
      <h3>Last 24 hours <span>${L ? Fmt.tokens(L.hours.reduce((x, y) => x + y, 0)) + ' tokens' : ''}</span></h3>
      ${L ? hourChart(L.hours, a.color) : '<div class="hint">No local activity yet.</div>'}
    </div>
    <div class="panel">
      <h3>This week by model <span>${L ? L.week.messages + ' replies' : ''}</span></h3>
      ${L && Object.keys(L.models).length ? Object.entries(L.models).sort((x, y) => y[1].total - x[1].total).map(([m, v]) => `
        <div class="bar-row" style="margin-bottom:12px"><div class="top"><span>${E(m)}</span><b class="num">${Fmt.tokens(v.total)} · ${v.messages} replies</b></div>${bar((v.total / Math.max(1, L.week.total)) * 100, MODEL_COLORS[m] || '#6c6c7e',
          tipHtml(E(m) + ' · this week', breakdownRows(v, a.color), `${Fmt.pct((v.total / Math.max(1, L.week.total)) * 100)}% of the week's tokens · ${v.messages} replies`))}</div>`).join('') : '<div class="hint">No local activity this week.</div>'}
    </div>`);

  setHTML($('#detailInfo'), `<h3>Details</h3>
    <dl class="kv">
      <dt>Plan</dt><dd>${a.profile && a.profile.plan ? E(a.profile.plan.name) : '—'}</dd>
      <dt>Subscription</dt><dd>${a.profile && a.profile.plan && a.profile.plan.status ? E(a.profile.plan.status) : '—'}</dd>
      <dt>Rate-limit tier</dt><dd>${a.profile && a.profile.plan && a.profile.plan.tier ? E(a.profile.plan.tier) : '—'}</dd>
      <dt>Session tokens</dt><dd class="num">${L ? Fmt.tokens(L.session.total) : '–'}</dd>
      <dt>Week tokens</dt><dd class="num">${L ? Fmt.tokens(L.week.total) : '–'}</dd>
      <dt>Output this week</dt><dd class="num">${L ? Fmt.tokens(L.week.output) : '–'}</dd>
      <dt>Last activity</dt><dd>${L && L.lastActivity ? `<span data-ago="${L.lastActivity}"></span>` : '—'}</dd>
      <dt>Chat history</dt><dd>${historyLabel(a)}</dd>
    </dl>
    <div class="field" style="margin:16px 0 0"><label>Config folder</label><div class="path">${E(a.configDir)}</div></div>`);
}

function hourChart(values, color) {
  const starts = hourStarts(values.length);
  const max = Math.max(1, ...values);
  return `<div class="chart hours">${values.map((v, i) => {
    const tip = tipHtml(`${hourLabel(starts[i])} – ${hourLabel(starts[i] + 3600000)}${i === values.length - 1 ? ' · now' : ''}`, [[color, 'Tokens', Fmt.tokens(v)]]);
    const lbl = i % 6 === 0 || i === values.length - 1 ? hourLabel(starts[i]) : '';
    return `<div class="col ${i === values.length - 1 ? 'today' : ''}" ${tipAttr(tip)}><div class="stack" style="height:${v ? Math.max(3, (v / max) * 100) : 2}%;background:${v ? `linear-gradient(180deg,${color},${color}66)` : 'rgba(255,255,255,0.05)'}"></div><div class="lbl">${lbl}</div></div>`;
  }).join('')}</div>`;
}

function historyLabel(a) {
  if (a.shareError) return `<span style="color:#ff8f99" ${tipAttr(tipHtml('Could not link history', [], E(a.shareError)))}>Not linked ⚠</span>`;
  if (a.history === 'hub') return a.sharedWith > 1 ? 'Shared · main copy' : 'Main copy';
  if (a.history === 'shared') return 'Shared';
  return 'Separate';
}

function accountForm(a) {
  return `<h3>Account settings</h3>
    <div class="field"><label>Name</label><input class="input" id="fLabel" value="${E(a.label)}" maxlength="40"/></div>
    <div class="field"><label>Color</label><div class="swatches">${PALETTE.map((c) => `<button class="swatch ${c.toLowerCase() === String(a.color).toLowerCase() ? 'on' : ''}" style="background:${c}" data-color="${c}"></button>`).join('')}</div></div>
    <div class="field"><label>Default folder (pre-selected when opening Claude Code)</label><div class="row-inline"><input class="input" id="fWork" value="${E(a.workDir || '')}" placeholder="Most recent folder"/><button class="btn" data-act="pickwork">${ICONS.folder}</button></div></div>
    <div class="field"><label>Notes / context</label><textarea class="input" id="fNotes" placeholder="What is this account used for?">${E(a.notes || '')}</textarea></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn primary" data-act="save" data-id="${a.id}">Save</button>
      <button class="btn" data-act="folder" data-id="${a.id}">${ICONS.folder}Open folder</button>
      <button class="btn" data-act="login" data-id="${a.id}">${ICONS.key}Re-login</button>
      <button class="btn danger" data-act="remove" data-id="${a.id}" style="margin-left:auto">Remove</button>
    </div>`;
}

// ---------- activity ----------
function renderActivity(full) {
  const list = state.accounts;
  const rows = list.map((a) => {
    const L = a.local;
    const u = a.usage;
    return `<tr data-open="${a.id}" style="cursor:pointer">
      <td><div class="who">${avatar(a)}${E(a.label)}</div></td>
      <td>${planBadge(a)}</td>
      <td class="r num">${u && u.session ? Fmt.pct(u.session.percent) + '%' : '–'}</td>
      <td class="r num">${u && u.weekly ? Fmt.pct(u.weekly.percent) + '%' : '–'}</td>
      <td class="r num">${L ? Fmt.tokens(L.today.total) + sharedTag(a) : '–'}</td>
      <td class="r num">${L ? Fmt.tokens(L.week.total) : '–'}</td>
      <td class="r num">${L ? L.week.messages : '–'}</td>
      <td class="r">${L && L.lastActivity ? `<span data-ago="${L.lastActivity}"></span>` : '—'}</td>
    </tr>`;
  }).join('');

  // combined 7-day chart, stacked by chat history (shared accounts count once)
  const groups = historyGroups(list).filter((g) => g.local);
  const days = groups.length ? groups[0].local.days.map((d) => d.date) : [];
  const totals = days.map((date) => groups.reduce((s, g) => s + (g.local.days.find((d) => d.date === date) || { total: 0 }).total, 0));
  const max = Math.max(1, ...totals);
  const chart = days.map((date, i) => {
    const segs = groups.map((g) => {
      const d = g.local.days.find((x) => x.date === date);
      return d && totals[i] ? `<span style="height:${(d.total / totals[i]) * 100}%;background:${g.color}"></span>` : '';
    }).join('');
    const rows = groups.map((g) => {
      const d = g.local.days.find((x) => x.date === date);
      return [g.color, g.labelHtml, `${Fmt.tokens(d ? d.total : 0)} · ${d ? d.messages : 0} replies`];
    });
    const title = new Date(date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    const tip = tipHtml(title + (i === days.length - 1 ? ' · Today' : ''), rows, `<b>${Fmt.tokens(totals[i])}</b> tokens total`);
    return `<div class="col ${i === days.length - 1 ? 'today' : ''}" ${tipAttr(tip)}><div class="cv num">${totals[i] ? Fmt.tokens(totals[i]) : ''}</div><div class="stack" style="height:${Math.max(2, (totals[i] / max) * 100)}%">${segs}</div><div class="lbl">${Fmt.dayLabel(date)}</div></div>`;
  }).join('');

  // Each panel has its own slot, so a live update only touches the one that changed.
  if (full || !$('#actChart')) {
    main._html = null;
    main.innerHTML = `<div class="page-head"><div><h1>Activity</h1><p>Token activity recorded by Claude Code on this machine, per account.</p></div></div>
      <div class="panel ${ANIM}" id="actChart"></div><div class="panel ${ANIM}" id="actSavings"></div><div class="panel ${ANIM}" id="actTable"></div>`;
  }
  setHTML($('#actChart'), `<h3>Last 7 days · all accounts</h3><div class="chart">${chart || '<div class="hint">No activity yet.</div>'}</div>
      <div class="legend">${groups.map((g) => `<span><i style="background:${g.color}"></i>${g.labelHtml}</span>`).join('')}</div>`);
  SavingsUI.draw($('#actSavings'), groups.map((g) => g.local));
  setHTML($('#actTable'), `<table class="table"><thead><tr><th>Account</th><th>Plan</th><th class="r">Session</th><th class="r">Weekly</th><th class="r">Today</th><th class="r">This week</th><th class="r">Replies</th><th class="r">Last active</th></tr></thead><tbody>${rows}</tbody></table>`);
}

// ---------- sessions ----------
const SESSIONS_SHOWN = 30;
const sess = { list: null, filter: '', all: false, loading: false, expanded: new Set() };

async function loadSessions() {
  if (sess.loading) return;
  sess.loading = true;
  try { sess.list = await tally.listSessions(); } catch { sess.list = sess.list || []; }
  sess.loading = false;
  if (state.view === 'sessions') renderSessionList();
}

const folderName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const sessionTitle = (s) => s.name || s.title || folderName(s.folder);

function setSessionFilter(text) {
  sess.filter = text;
  $('#sessClear').hidden = !text;
  renderSessionList();
}

function renderSessions(full) {
  if (full || !$('#sessList')) {
    main._html = null;
    main.innerHTML = `<div class="page-head"><div><h1>Sessions</h1><p>Your saved chats. Continue any of them with the account you choose.</p></div></div>
      <div class="row-inline ${ANIM}"><div class="search"><input class="input" id="sessFilter" placeholder="Search by name or folder…" value="${E(sess.filter)}"/>
          <button class="icon-btn" id="sessClear" title="Clear search" data-act="sessclear" ${sess.filter ? '' : 'hidden'}>${ICONS.clear}</button></div>
        ${Hub.sessionsToolbar()}<button class="btn" data-act="sessexport" title="Save the listed chats as a .txt">${ICONS.export}Export</button></div>
      <div id="hubSmartInfo"></div><div id="sessList" class="${ANIM}"></div>`;
    Hub.drawSmartInfo();
    $('#sessFilter').oninput = (e) => setSessionFilter(e.target.value);
    loadSessions();
  }
  renderSessionList();
}

const copyLine = (s, what, text) => `<span class="sess-line"><span class="path">${E(text)}</span><button class="icon-btn sess-copy" title="Copy ${what}" data-act="${what === 'folder' ? 'sesscopyfolder' : 'sesscopycommand'}" data-id="${s.id}">${ICONS.copy}</button></span>`;

// Whose chat it is, and if it is a copy, unless it took the place of its original.
function ownerTag(s, replaces) {
  const a = acc(s.ownerId);
  const text = [s.copyOf && !replaces ? 'Copy' : '', a ? a.label : s.ownerGone ? 'Account not in Tally' : ''].filter(Boolean).join(' · ');
  return text ? `<em class="sess-owner"${a ? ` style="--c:${E(a.color)}"` : ''}>${E(text)}</em>` : '';
}

function sessionRow(s, { indent = false, earlier = 0 } = {}) {
  const by = s.open && acc(s.open.accountId);
  const right = s.open
    ? `<span class="badge live"><i class="dot-live"></i>${by ? E(by.label) : 'Open'}${s.open.status === 'busy' ? ' · working' : ''}</span>`
    : s.folderExists ? `<button class="btn" data-act="sesscontinue" data-id="${s.id}">${ICONS.terminal}Continue</button>`
      : '<span class="hint" style="margin:0">Folder not found</span>';
  const shown = sess.expanded.has(s.id);
  const toggle = earlier ? `<button class="sess-earlier" data-act="sessearlier" data-id="${s.id}">${shown ? 'Hide' : 'Show'} ${earlier} earlier version${earlier === 1 ? '' : 's'}</button>` : '';
  return `<div class="sess-row ${indent ? 'copy' : ''}">
    <span class="fi">${ICONS.chat}</span>
    <div class="fm"><b><span class="sess-title">${E(sessionTitle(s))}</span>${ownerTag(s, earlier > 0)}<button class="icon-btn sess-edit" title="Rename" data-act="sessrename" data-id="${s.id}">${ICONS.edit}</button></b>${copyLine(s, 'folder', s.folder)}${copyLine(s, 'command', s.command)}${toggle}</div>
    <span class="fs">${Fmt.ago(s.lastUsed)}<br/>${Fmt.bytes(s.size)}</span>
    <div class="sess-go">${TallyExt.sessionActions.map((fn) => fn(s)).join('')}${right}</div>
  </div>`;
}

const members = (g) => [g.head, ...g.copies, ...g.earlier];

// A chat and its copies are found together.
function filteredGroups() {
  const q = sess.filter.trim().toLowerCase();
  const all = Fmt.groupCopies(sess.list || []);
  const smart = q && Hub.rankGroups(all, q, members); // smart search (hub.js), when it is on
  if (smart) return smart;
  return all
    .filter((g) => !q || members(g).some((s) => [s.name, s.title, s.folder].some((t) => t && t.toLowerCase().includes(q))));
}

function groupRows(g) {
  const earlier = sess.expanded.has(g.head.id) ? g.earlier : [];
  return sessionRow(g.head, { earlier: g.earlier.length }) + [...g.copies, ...earlier].map((s) => sessionRow(s, { indent: true })).join('');
}

async function copySession(id, what) {
  if (!await tally.copySession(id, what)) toast('That chat no longer exists.');
  else {
    const s = (sess.list || []).find((x) => x.id === id);
    if (what === 'folder') toast('Folder copied');
    else if (s && s.configDir) toast(`Command copied. Run it in the folder of the chat, with CLAUDE_CONFIG_DIR set to ${s.configDir}`, 8000);
    else toast('Command copied. Run it in the folder of the chat');
  }
}

async function exportSessions() {
  const r = await tally.exportSessions(filteredGroups().flatMap(members).map((s) => s.id));
  if (r.ok) toast(`${r.count} chat${r.count === 1 ? '' : 's'} exported`);
  else if (r.error) toast(r.error, 4000);
}

function renderSessionList() {
  const el = $('#sessList');
  if (!el) return;
  if (!sess.list) { setHTML(el, '<div class="panel"><div class="hint" style="margin:0">Loading chats…</div></div>'); return; }
  const q = sess.filter.trim().toLowerCase();
  const groups = filteredGroups();
  // A chat and its copies stay together, so they are all listed as open if one of them is.
  const isOpen = (g) => members(g).some((s) => s.open);
  const open = groups.filter(isOpen);
  const rest = groups.filter((g) => !isOpen(g));
  const shown = sess.all || q ? rest : rest.slice(0, SESSIONS_SHOWN);
  const more = rest.length - shown.length;
  setHTML(el, `${open.length ? `<div class="panel"><h3>Open now <span>${open.flatMap(members).filter((s) => s.open).length}</span></h3>${open.map(groupRows).join('')}</div>` : ''}
    <div class="panel"><h3>Recent <span>${rest.length}</span></h3>${shown.map(groupRows).join('') || `<div class="hint" style="margin:0">${q ? 'No chat matches.' : 'No saved chats yet.'}</div>`}
      ${more ? `<div style="text-align:center;margin-top:12px"><button class="btn" data-act="sessall">Show ${more} more</button></div>` : ''}</div>`);
}

const SIGN_IN = { signed_out: 'Signed out', expired: 'Sign-in expired' };

function openSessionModal(id) {
  const s = (sess.list || []).find((x) => x.id === id);
  if (!s) return;
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
  const list = Fmt.byHeadroom(state.accounts.filter((a) => s.accountIds.includes(a.id)));
  const owner = acc(s.ownerId);
  let opening = false; // checking the chat takes a moment, and a double click must not open it twice
  m.ondblclick = null;
  m.innerHTML = `<div class="modal"><h2>Continue “${E(sessionTitle(s))}”</h2>
    <p>Choose the account to continue with. It opens in <span class="path">${E(s.folder)}</span></p>
    <div class="folder-list">${list.map((a) => {
      const left = Fmt.headroom(a.usage);
      const tag = !owner && !s.ownerGone ? '' : owner && a.id === owner.id ? '<em>This chat</em>' : '<em class="warn">Makes a copy</em>';
      return `<button class="folder-row" data-acc="${a.id}" ${a.status === 'signed_out' ? 'disabled' : ''}>${avatar(a, 32)}
        <span class="fm"><b>${E(a.label)}${tag}</b><span>${E(a.profile && a.profile.plan ? a.profile.plan.name : '')}</span></span>
        <span class="fs">${SIGN_IN[a.status] ? SIGN_IN[a.status] : left == null ? 'No limit data' : `<b>${Fmt.pct(Math.max(0, left))}%</b> left`}</span></button>`;
    }).join('')}</div>
    ${s.ownerGone || (owner && list.length > 1) ? `<div class="hint" style="margin:14px 0 0">This chat belongs to ${owner ? `<b>${E(owner.label)}</b>` : 'an account that is not in Tally'}. If you write in it with another account, Claude Code continues in a copy, and the new messages are only saved there.</div>` : ''}
    <div class="hint" style="margin:14px 0 0">This chat takes ${Fmt.bytes(s.size)}. Continuing a long chat uses more of the account's limit, because Claude reads it again.</div>
    <div class="modal-actions"><button class="btn" data-act="mclose">Cancel</button></div></div>`;
  m.hidden = false;
  m.onclick = async (e) => {
    if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(); return; }
    const row = e.target.closest('[data-acc]');
    if (!row || opening) return;
    opening = true;
    const r = await tally.openSession(s.id, row.dataset.acc);
    opening = false;
    if (r && r.ok) { close(); toast(`Opening “${sessionTitle(s)}”…`); setTimeout(loadSessions, 4000); } else { toast((r && r.error) || 'Could not open terminal', 4000); loadSessions(); }
  };
}

function openRenameModal(id) {
  const s = (sess.list || []).find((x) => x.id === id);
  if (!s) return;
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
  m.ondblclick = null;
  m.innerHTML = `<div class="modal"><h2>Rename session</h2><p>The name is only used in Tally. Leave it empty to use the chat's own title.</p>
    <div class="field"><input class="input" id="sessName" maxlength="80" value="${E(s.inherited ? '' : s.name || '')}" placeholder="${E(s.inherited ? s.name : s.title || folderName(s.folder))}"/></div>
    <div class="modal-actions"><button class="btn" data-act="mclose">Cancel</button><button class="btn primary" id="fgo">Save</button></div></div>`;
  m.hidden = false;
  $('#sessName').select();
  m.onclick = async (e) => {
    if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(); return; }
    if (!e.target.closest('#fgo')) return;
    await tally.renameSession(s.id, $('#sessName').value);
    close();
    loadSessions();
  };
}

// ---------- settings ----------
function renderSettings() {
  const s = state.settings;
  const toggle = (key) => `<button class="toggle ${s[key] ? 'on' : ''}" data-toggle="${key}"></button>`;
  const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button class="${String(s[key]) === String(v) ? 'on' : ''}" data-seg="${key}" data-val="${v}">${l}</button>`).join('')}</div>`;
  main._html = null;
  main.dataset.ids = '';
  main.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>Tally ${E(state.version || '')} · everything stays on this computer.</p></div></div>
    <div class="panel settings ${ANIM}">
      <div class="set-row"><div class="l"><b>Refresh interval</b><span>How often each account's limits are fetched. Live activity triggers extra refreshes automatically.</span></div>${seg('interval', [[300, '5m'], [600, '10m'], [900, '15m']])}</div>
      <div class="set-row"><div class="l"><b>Usage alerts</b><span>Desktop notification when a limit crosses the threshold, 95% and 100%.</span></div>${toggle('notify')}</div>
      <div class="set-row"><div class="l"><b>Alert threshold</b><span>First warning level.</span></div>${seg('warnAt', [[70, '70%'], [80, '80%'], [90, '90%']])}</div>
      <div class="set-row"><div class="l"><b>Renew expired sessions</b><span>When an account's access token has expired, renew it and save it back so Claude Code keeps working.</span></div>${toggle('autoRefreshTokens')}</div>
      <div class="set-row"><div class="l"><b>Terminal</b><span>Shell used by “Open Claude Code”.</span></div>${seg('terminal', [['cmd', 'Command Prompt'], ['powershell', 'PowerShell']])}</div>
      <div class="set-row"><div class="l"><b>Keep running in tray</b><span>Closing the window keeps Tally monitoring in the system tray.</span></div>${toggle('closeToTray')}</div>
      <div class="set-row"><div class="l"><b>Launch at sign-in</b><span>Start Tally minimized when Windows starts.</span></div>${toggle('launchAtLogin')}</div>
      <div class="set-row"><div class="l"><b>Always on top</b><span>Keep the window above other apps.</span></div>${toggle('alwaysOnTop')}</div>
      <div class="set-row"><div class="l"><b>Animations</b><span>Windows can turn animations off for every app. Choose On to keep them in Tally anyway. Applies the next time Tally starts.</span></div>${seg('animations', [['system', 'Like Windows'], ['on', 'On'], ['off', 'Off']])}</div>
      ${state.discord ? `<div class="set-row"><div class="l"><b>Show in Discord</b><span>Your Discord profile shows that you use Tally, and the model and effort while Claude works in a Tally chat. Never your chats, folders, accounts or usage.</span></div>${toggle('discordPresence')}</div>` : ''}
    </div>
    <div class="panel settings ${ANIM}"><h3>AI Hub</h3>
      <div class="set-row"><div class="l"><b>API keys, Ollama and summaries</b><span>API keys (encrypted), the Ollama address and the weekly summary are set on the AI Hub page.</span></div><button class="btn" data-act="hubgo">Open AI Hub</button></div>
    </div>
    <div class="panel settings ${ANIM}"><h3>Chat history</h3>
      <div class="set-row"><div class="l"><b>Share chat history across accounts</b><span>Every account reads and writes the same chats, so after switching accounts “Continue last” and “Pick a chat” show the same conversations. Chats live in <span class="path">${E(state.hub || '')}</span>.</span></div><button class="toggle ${s.shareHistory ? 'on' : ''}" data-share-toggle></button></div>
      <div class="share-list">${state.accounts.map((a) => `<div class="share-row">${avatar(a, 26)}<span>${E(a.label)}</span><em class="hs ${a.shareError ? 'err' : a.history}">${historyLabel(a)}</em></div>`).join('')}</div>
      <div class="hint" style="margin:10px 0 0">Prompt history (↑ in the terminal) and per-folder permissions stay per account. Close Claude Code windows before turning this on or off.</div>
    </div>
    <div class="panel settings ${ANIM}"><h3>Accounts</h3>
      <div class="set-row"><div class="l"><b>Scan for accounts</b><span>Looks for signed-in folders: %USERPROFILE%\\.claude, .claude-*, and %USERPROFILE%\\.claude-accounts\\*.</span></div><button class="btn" data-act="discover">${ICONS.search}Scan</button></div>
    </div>`;
  for (const panel of TallyExt.settings) main.insertAdjacentHTML('beforeend', panel());
}

// ---------- modal: add account ----------
function openAddModal() {
  const m = $('#modal');
  let mode = 'new';
  const draw = () => {
    m.innerHTML = `<div class="modal">
      <h2>Add account</h2><p>Each account lives in its own Claude Code config folder, so sessions and history stay separate.</p>
      <div class="opt-grid">
        <button class="opt ${mode === 'new' ? 'on' : ''}" data-mode="new">${ICONS.plus}<b>Sign in new account</b><span>Creates a folder and opens a terminal running <i>claude auth login</i>.</span></button>
        <button class="opt ${mode === 'import' ? 'on' : ''}" data-mode="import">${ICONS.import}<b>Import folder</b><span>Pick an existing Claude Code config folder that is already signed in.</span></button>
      </div>
      ${mode === 'new' ? `
        <div class="field"><label>Name</label><input class="input" id="mLabel" placeholder="e.g. Work, Client A, Personal" maxlength="40"/></div>
        <div class="field"><label>Working folder (optional)</label><div class="row-inline"><input class="input" id="mWork" placeholder="Home folder"/><button class="btn" data-act="mpick">${ICONS.folder}</button></div></div>
        <div class="hint">Your browser will open to sign in. Tally detects the plan automatically once the login finishes.</div>` : `
        <div class="hint">Typical locations: <span class="path">C:\\Users\\you\\.claude</span> or any folder you use with <span class="path">CLAUDE_CONFIG_DIR</span>.</div>`}
      <div class="modal-actions"><button class="btn" data-act="mclose">Cancel</button><button class="btn primary" data-act="mgo">${mode === 'new' ? 'Create & sign in' : 'Choose folder…'}</button></div>
    </div>`;
    const l = $('#mLabel', m); if (l) l.focus();
  };
  m.hidden = false;
  draw();
  m.onclick = async (e) => {
    if (e.target === m) { close(); return; }
    const opt = e.target.closest('[data-mode]');
    if (opt) { mode = opt.dataset.mode; draw(); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'mclose') close();
    if (b.dataset.act === 'mpick') { const p = await tally.pickWorkDir(); if (p) $('#mWork', m).value = p; }
    if (b.dataset.act === 'mgo') {
      if (mode === 'new') {
        const label = $('#mLabel', m).value.trim();
        if (!label) { $('#mLabel', m).focus(); return; }
        const r = await tally.createAccount({ label, workDir: $('#mWork', m).value.trim() });
        close();
        if (r.ok) { toast('Complete the sign-in in the terminal window'); setTimeout(() => go('detail', r.id), 400); }
      } else {
        const r = await tally.importAccount();
        if (r.ok) { close(); toast('Account imported'); } else if (r.error) toast(r.error, 5000);
      }
    }
  };
  function close() { m.hidden = true; m.innerHTML = ''; m.onclick = null; }
}

// ---------- modal: open Claude Code in a folder ----------
// Claude Code saves chats per folder, so picking the folder is what keeps the context.
async function openLaunchModal(id) {
  const a = acc(id);
  if (!a) return;
  const m = $('#modal');
  let folders = null;
  let selected = null;
  let filter = '';
  let mode = localStorage.getItem('tally.launchMode') || 'continue';
  let remember = false;

  const cur = () => (folders || []).find((f) => f.path === selected);
  // The preferred mode is kept; folders without saved chats can only start a new one.
  const effMode = () => { const f = cur(); return f && f.sessions ? mode : 'new'; };
  const MODES = [
    ['new', 'New chat', 'Start a fresh conversation in this folder'],
    ['continue', 'Continue last', 'Reopen the most recent chat of this folder'],
    ['resume', 'Pick a chat', 'Choose from this folder\'s saved chats'],
  ];

  const drawList = () => {
    const list = $('#flist', m);
    if (!list) return;
    if (!folders) { list.innerHTML = '<div class="hint" style="padding:14px">Loading folders…</div>'; return; }
    const q = filter.toLowerCase();
    const shown = folders.filter((f) => !q || f.path.toLowerCase().includes(q));
    list.innerHTML = shown.map((f) => {
      const name = f.path.split(/[\\/]/).filter(Boolean).pop() || f.path;
      const isDefault = a.workDir && f.path.toLowerCase() === a.workDir.toLowerCase();
      return `<button class="folder-row ${f.path === selected ? 'on' : ''}" data-path="${E(f.path)}">
        <span class="fi">${ICONS.folder}</span>
        <span class="fm"><b>${E(name)}${isDefault ? '<em>Default</em>' : ''}${f.custom ? '<em>Picked</em>' : ''}</b><span class="path">${E(f.path)}</span></span>
        <span class="fs">${f.sessions ? `<b>${f.sessions}</b> chat${f.sessions === 1 ? '' : 's'}` : 'No chats yet'}<br/><span>${f.lastUsed ? Fmt.ago(f.lastUsed) : ''}</span></span>
      </button>`;
    }).join('') || `<div class="hint" style="padding:14px">${folders.length ? 'No folder matches.' : 'No folders used yet with this account. Use Browse to pick one.'}</div>`;
  };

  const drawFoot = () => {
    const f = cur();
    const hasChats = !!(f && f.sessions);
    const eff = effMode();
    const seg = $('#fmode', m);
    if (seg) {
      seg.innerHTML = MODES.map(([k, l, d]) => {
        const disabled = k !== 'new' && !hasChats;
        return `<button class="${eff === k ? 'on' : ''}" data-mode="${k}" ${disabled ? 'disabled' : ''} ${tipAttr(tipHtml(l, [], disabled ? 'This folder has no saved chats yet' : d))}>${l}</button>`;
      }).join('');
    }
    const go = $('#fgo', m);
    if (go) go.disabled = !f;
    const sel = $('#fsel', m);
    if (sel) sel.innerHTML = f ? `Opens in <span class="path">${E(f.path)}</span>` : 'Select a folder';
  };

  m.innerHTML = `<div class="modal launch">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:4px">${avatar(a, 36)}<div><h2>Open Claude Code</h2><div class="hint" style="margin:0">${E(a.label)}${a.profile && a.profile.email ? ' · ' + emailButton(a) : ''}</div></div></div>
    <p>Choose the folder to work in. Chats are saved per folder, so opening the same folder keeps its history.</p>
    <div class="row-inline" style="margin-bottom:10px">
      <input class="input" id="ffilter" placeholder="Filter folders…"/>
      <button class="btn" data-act="fbrowse">${ICONS.folder}Browse…</button>
    </div>
    <div class="folder-list" id="flist"></div>
    <div class="launch-foot">
      <div class="field" style="margin:0"><label>Start with</label><div class="seg" id="fmode"></div></div>
      <label class="check"><input type="checkbox" id="fremember"/> Make this the default folder</label>
    </div>
    <div class="modal-actions" style="align-items:center"><div class="hint" id="fsel" style="margin:0 auto 0 0;max-width:60%"></div>
      <button class="btn" data-act="mclose">Cancel</button><button class="btn primary" id="fgo" data-act="fgo">${ICONS.terminal}Open</button></div>
  </div>`;
  m.hidden = false;
  drawList();
  drawFoot();

  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
  const launch = async () => {
    const f = cur();
    if (!f) return;
    localStorage.setItem('tally.launchMode', mode);
    const r = await tally.openTerminal(a.id, f.path, effMode(), remember);
    if (r && r.ok) { close(); toast(`Opening Claude Code in ${f.path.split(/[\\/]/).pop()}…`); } else toast((r && r.error) || 'Could not open terminal', 4000);
  };

  $('#ffilter', m).oninput = (e) => { filter = e.target.value; drawList(); };
  $('#fremember', m).onchange = (e) => { remember = e.target.checked; };
  m.onclick = async (e) => {
    if (e.target === m) { close(); return; }
    const row = e.target.closest('.folder-row');
    if (row) { selected = row.dataset.path; drawList(); drawFoot(); return; }
    const md = e.target.closest('[data-mode]');
    if (md && !md.disabled) { mode = md.dataset.mode; drawFoot(); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'mclose') close();
    if (b.dataset.act === 'fgo') launch();
    if (b.dataset.act === 'fbrowse') {
      const p = await tally.pickWorkDir();
      if (!p) return;
      const info = await tally.folderInfo(a.id, p);
      folders = folders || [];
      let f = folders.find((x) => x.path.toLowerCase() === info.path.toLowerCase());
      if (!f) { f = { ...info, custom: true }; folders.unshift(f); }
      selected = f.path;
      filter = '';
      $('#ffilter', m).value = '';
      drawList();
      drawFoot();
      $('#fgo', m).focus(); // so Enter opens it instead of browsing again
    }
  };
  m.ondblclick = (e) => { if (e.target.closest('.folder-row')) launch(); };

  folders = await tally.listProjects(a.id);
  const def = a.workDir && folders.find((f) => f.path.toLowerCase() === a.workDir.toLowerCase());
  if (a.workDir && !def) {
    const info = await tally.folderInfo(a.id, a.workDir);
    if (info && info.exists) folders.unshift(info);
  }
  selected = (def || folders[0] || {}).path || null;
  drawList();
  drawFoot();
  const on = $('.folder-row.on', m);
  if (on) on.scrollIntoView({ block: 'nearest' });
}

// ---------- tooltip engine ----------
const tipEl = document.createElement('div');
tipEl.className = 'tip';
document.body.appendChild(tipEl);
const mouse = { x: -1, y: -1 };
let tipSrc = null;

let hotEl = null;
function setHot(el) {
  if (hotEl === el) return;
  if (hotEl) { hotEl.classList.remove('hot'); const c = hotEl.closest('.chart'); if (c) c.classList.remove('has-hot'); }
  hotEl = el;
  if (el) { el.classList.add('hot'); const c = el.closest('.chart'); if (c) c.classList.add('has-hot'); }
}

function updateTip(target) {
  const el = target && target.closest ? target.closest('[data-tip]') : null;
  setHot(el);
  if (!el || mouse.x < 0) { tipEl.classList.remove('show'); tipSrc = null; return; }
  if (tipSrc !== el.dataset.tip) { tipSrc = el.dataset.tip; tipEl.innerHTML = tipSrc; fillTimes(tipEl); }
  const pad = 14;
  const r = tipEl.getBoundingClientRect();
  let x = mouse.x + pad;
  let y = mouse.y + pad;
  if (x + r.width > window.innerWidth - 8) x = mouse.x - r.width - pad;
  if (y + r.height > window.innerHeight - 8) y = mouse.y - r.height - pad;
  tipEl.style.transform = `translate(${Math.round(Math.max(8, x))}px, ${Math.round(Math.max(8, y))}px)`;
  tipEl.classList.add('show');
}

document.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; updateTip(e.target); });
document.addEventListener('mouseleave', () => { mouse.x = -1; updateTip(null); });
document.addEventListener('mousedown', () => tipEl.classList.remove('show'));
main.addEventListener('scroll', () => updateTip(mouse.x < 0 ? null : document.elementFromPoint(mouse.x, mouse.y)), { passive: true });
function refreshTip() { if (mouse.x >= 0) updateTip(document.elementFromPoint(mouse.x, mouse.y)); }

// ---------- routing & rendering ----------
function go(view, id) {
  state.view = view;
  if (id) state.detailId = id;
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  render(true);
  main.scrollTop = 0;
}

function render(full) {
  ANIM = full ? 'fade-in' : '';
  renderSidebar();
  if (state.view === 'overview') renderOverview();
  else if (state.view === 'sessions') renderSessions(full);
  else if (state.view === 'activity') renderActivity(full);
  else if (state.view === 'tools') Hub.render(full);
  else if (state.view === 'settings') { if (full) renderSettings(); }
  else if (state.view === 'detail') renderDetail(full);
  else if (TallyExt.views[state.view]) TallyExt.views[state.view](full);
  updateLive();
  fillTimes();
  refreshTip();
}

function updateLive() {
  const pill = $('#livePill');
  // The oldest data on screen, so one fresh account doesn't make the others look fresh.
  const last = Fmt.oldestData(state.accounts);
  const okCount = state.accounts.filter((a) => a.status === 'ok').length;
  const retrying = state.accounts.some((a) => a.status === 'error' && a.usage);
  pill.classList.toggle('on', okCount > 0 && !retrying);
  pill.classList.toggle('warn', retrying);
  $('#liveText').textContent = state.accounts.length === 0 ? 'No accounts'
    : retrying ? `Retrying · data from ${Fmt.ago(last)}`
    : okCount ? `Live · updated ${Fmt.ago(last)}` : 'Offline';
}

function fillTimes(root = document) {
  root.querySelectorAll('[data-reset]').forEach((el) => {
    const v = el.dataset.reset ? Fmt.countdown(el.dataset.reset) : '—';
    if (el.textContent !== v) el.textContent = v;
  });
  root.querySelectorAll('[data-ago]').forEach((el) => {
    const v = el.dataset.ago ? Fmt.ago(Number(el.dataset.ago)) : 'never';
    if (el.textContent !== v) el.textContent = v;
  });
}

function tick() {
  if (document.hidden) return;
  fillTimes();
  updateLive();
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// Dialogs are emptied at once when they close; what was removed fades out in a copy that
// nothing can click or find.
new MutationObserver((list) => {
  const m = $('#modal');
  const box = list.flatMap((r) => [...r.removedNodes]).filter((n) => n.nodeType === 1 && n.classList.contains('modal')).pop();
  if (!m.hidden || !box || calmMotion.matches || document.hidden) return;
  const ghost = document.createElement('div');
  ghost.className = 'modal-ghost';
  ghost.inert = true;
  box.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  ghost.append(box);
  document.body.append(ghost);
  box.animate([{}, { transform: 'scale(0.98)' }], { duration: 140, easing: 'ease-in' });
  ghost.animate([{}, { opacity: 0 }], { duration: 140, easing: 'ease-in' }).finished.finally(() => ghost.remove());
}).observe($('#modal'), { childList: true, attributes: true, attributeFilter: ['hidden'] });

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const mail = e.target.closest('[data-email]');
  if (mail) {
    const a = acc(mail.dataset.email);
    if (!a) return;
    if (!shownEmails.delete(a.id)) shownEmails.add(a.id);
    if (mail.closest('#modal')) mail.outerHTML = emailButton(a); // render() does not redraw dialogs
    render(false);
    return;
  }

  const nav = e.target.closest('.nav-item');
  if (nav) { go(nav.dataset.view); return; }

  const act = e.target.closest('[data-act]');
  if (act && !act.closest('#modal')) {
    e.stopPropagation();
    const id = act.dataset.id;
    if (act.dataset.act.startsWith('hub') && await Hub.onClick(act.dataset.act, act)) return; // AI Hub page (hub.js)
    switch (act.dataset.act) {
      case 'add': openAddModal(); break;
      case 'discover': { const n = await tally.discover(); toast(n ? `Found ${n} new account${n > 1 ? 's' : ''}` : 'No new accounts found'); break; }
      case 'terminal': openLaunchModal(id); break;
      case 'login': await tally.login(id); toast('Complete the sign-in in the terminal window'); break;
      case 'refresh': spinOnce(act); await tally.refresh(id); break;
      case 'folder': tally.openFolder(id); break;
      case 'back': go('overview'); break;
      case 'sesscontinue': openSessionModal(id); break;
      case 'sessrename': openRenameModal(id); break;
      case 'sesscopyfolder': copySession(id, 'folder'); break;
      case 'sesscopycommand': copySession(id, 'command'); break;
      case 'sessearlier': if (!sess.expanded.delete(id)) sess.expanded.add(id); renderSessionList(); break;
      case 'sessclear': $('#sessFilter').value = ''; setSessionFilter(''); $('#sessFilter').focus(); break;
      case 'sessexport': exportSessions(); break;
      case 'sessall': sess.all = true; renderSessionList(); break;
      case 'pickwork': { const p = await tally.pickWorkDir(); if (p) $('#fWork').value = p; break; }
      case 'save': {
        await tally.updateAccount(id, { label: $('#fLabel').value.trim() || 'Account', workDir: $('#fWork').value.trim(), notes: $('#fNotes').value });
        toast('Saved');
        break;
      }
      case 'remove': {
        const a = acc(id);
        if (confirm(`Remove “${a.label}” from Tally?\n\nThe Claude Code folder and its sign-in are not deleted.`)) {
          await tally.removeAccount(id);
          go('overview');
        }
        break;
      }
    }
    return;
  }

  const sw = e.target.closest('[data-color]');
  if (sw) {
    await tally.updateAccount(state.detailId, { color: sw.dataset.color });
    document.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === sw));
    return;
  }

  const sh = e.target.closest('[data-share-toggle]');
  if (sh) {
    const on = !state.settings.shareHistory;
    const msg = on
      ? 'Share chat history across all accounts?\n\nEach account\'s existing chats are merged into the main history and its chat folders are linked to it. Nothing is deleted; if two files clash, the older one is kept in a backup folder.\n\nClose all Claude Code windows first.'
      : 'Stop sharing chat history?\n\nShared chats stay in the main account. The other accounts start with their own, empty history.';
    if (!confirm(msg)) return;
    sh.classList.add('busy');
    const r = await tally.setSharedHistory(on);
    state.settings = r.settings;
    const failed = r.results.filter((x) => !x.ok);
    if (failed.length) toast(`${failed.map((f) => f.label).join(', ')}: ${failed[0].error}`, 7000);
    else toast(on ? `Chat history shared across ${r.results.length + 1} account${r.results.length ? 's' : ''}${r.backup ? ' · clashing files backed up' : ''}` : 'Accounts now keep separate chat history', 4000);
    setTimeout(() => { if (state.view === 'settings') renderSettings(); }, 700);
    return;
  }

  const tg = e.target.closest('[data-toggle]');
  if (tg) {
    const key = tg.dataset.toggle;
    state.settings = await tally.updateSettings({ [key]: !state.settings[key] });
    tg.classList.toggle('on', !!state.settings[key]);
    if (key === 'alwaysOnTop') $('#btnPin').classList.toggle('on', !!state.settings.alwaysOnTop);
    return;
  }

  const sg = e.target.closest('[data-seg]');
  if (sg) {
    const key = sg.dataset.seg;
    const raw = sg.dataset.val;
    state.settings = await tally.updateSettings({ [key]: isNaN(Number(raw)) ? raw : Number(raw) });
    sg.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === sg));
    return;
  }

  const open = e.target.closest('[data-open]');
  if (open) go('detail', open.dataset.open);
});

function spinOnce(btn) {
  btn.classList.add('spin');
  setTimeout(() => btn.classList.remove('spin'), 1200);
}

$('#btnAdd').onclick = openAddModal;
$('#btnMin').onclick = () => tally.minimize();
$('#btnMax').onclick = () => tally.maximize();
$('#btnClose').onclick = () => tally.close();
$('#btnRefreshAll').onclick = () => { spinOnce($('#btnRefreshAll')); tally.refreshAll(); };
$('#btnPin').onclick = async () => {
  state.settings = await tally.updateSettings({ alwaysOnTop: !state.settings.alwaysOnTop });
  $('#btnPin').classList.toggle('on', !!state.settings.alwaysOnTop);
  if (state.view === 'settings') renderSettings();
};
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'r') { e.preventDefault(); $('#btnRefreshAll').click(); }
  if (e.key === 'Escape' && !$('#modal').hidden) { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
  if (e.key === 'Enter' && !$('#modal').hidden) {
    const g = $('#fgo');
    // Enter on a focused button, such as Cancel, presses that button.
    if (g && !g.disabled && !e.target.closest('button')) { e.preventDefault(); g.click(); }
  }
});

// While the window is hidden (tray) or minimized, keep the data but skip drawing it.
let stale = false;
tally.onState((s) => {
  state.accounts = s.accounts;
  if (state.view === 'detail' && !acc(state.detailId)) state.view = 'overview';
  if (document.hidden) { stale = true; return; }
  render(false);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !stale) return;
  stale = false;
  render(false);
});

(async function init() {
  const s = await tally.getState();
  Object.assign(state, s);
  $('#btnPin').classList.toggle('on', !!state.settings.alwaysOnTop);
  render(true);
  setInterval(tick, 1000);
  setInterval(() => { if (state.view === 'sessions' && !document.hidden) loadSessions(); }, 5000);
})();
