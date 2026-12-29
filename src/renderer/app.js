'use strict';

// Eight account colours that stay apart, also for colour-blind people, in this order (new
// accounts take them in turn, see core/store.js). Warnings have their own: Fmt.level.
const PALETTE = ['#2DA8DE', '#B29E00', '#B75D8E', '#6E7E01', '#6378D6', '#BA6924', '#B682E2', '#1A9485'];
const SHADES = { output: '#EEF2E6', input: '#A9BAB0', cacheWrite: '#6F877D', cacheRead: '#3F574F' };
const CHALK = '#EEF2E6'; // chat history that belongs to several accounts, so to none of their colours

I18N.use(tally.language);

const state = { accounts: [], settings: {}, view: 'overview', detailId: null };
// Extension points for feature scripts loaded after this one (see v13.js): extra pages,
// extra Settings panels and extra buttons on each Sessions row.
const TallyExt = { views: {}, settings: [], sessionActions: [] };
const shownEmails = new Set(); // account ids whose email the user clicked to see
let ANIM = 'fade-in'; // entrance animation only on full renders
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');
const E = Fmt.esc;
const ICONS = Object.fromEntries(Object.keys(Pixel.GRIDS).map((name) => [name, Pixel.icon(name)]));

// Meters are counted, not poured: what is new since the last drawing appears in steps, and
// everything does the first time. A value that goes down just changes.
const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const METERS = '.bar > span, .mini-bars span, .tm-on, .chart .stack, .spark i';
const meterValue = (n) => (parseFloat((n.ownerSVGElement || n).style.getPropertyValue('--v')) || 0) / 100;
function countMeters(el, before) {
  const now = el.querySelectorAll(METERS);
  if (before && before.length !== now.length) return;
  now.forEach((n, i) => {
    const to = meterValue(n);
    const from = before ? before[i] : 0;
    if (to < 0.005 || to - from < 0.001) return;
    const missing = Math.round((1 - from / to) * 100);
    const start = n.matches('.stack, .spark i') ? `inset(${missing}% 0 0 0)` : `inset(0 ${missing}% 0 0)`;
    n.animate([{ clipPath: start }, { clipPath: 'inset(0)' }], { duration: 420, easing: `steps(${Math.max(3, Math.round((to - from) * 20))})` });
  });
}

// The control that took the place of one that was drawn again.
function sameControl(el) {
  if (el.isConnected) return el;
  const selector = Fmt.selectorOf(el);
  return selector ? document.querySelector(selector) : null;
}

// Replace markup only when it changed, so hover and scroll survive live updates. The keyboard
// focus stays on its control; not in a text field, where what was being typed is gone.
function setHTML(el, html) {
  if (!el || el._html === html) return false;
  const focused = el.contains(document.activeElement) && !document.activeElement.matches('input, textarea') ? document.activeElement : null;
  const animate = !calmMotion.matches && !document.hidden;
  const before = animate && el._html != null ? [...el.querySelectorAll(METERS)].map(meterValue) : null;
  el._html = html;
  el.innerHTML = html;
  const again = focused && sameControl(focused);
  if (again) again.focus({ preventScroll: true });
  if (animate) countMeters(el, before);
  return true;
}

// ---------- helpers ----------
function acc(id) { return state.accounts.find((a) => a.id === id); }
function privateText(a, s) { return shownEmails.has(a.id) ? String(s || '') : Fmt.maskEmail(s); }
function emailButton(a) {
  const shown = shownEmails.has(a.id);
  return `<button class="email-toggle" data-email="${a.id}" title="${shown ? tr('Hide email') : tr('Show email')}" aria-pressed="${shown}">${E(privateText(a, a.profile.email))}</button>`;
}
function colorFor(a, p, meter) { return Fmt.level(p, meter) || a.color; }
const inRange = (p) => (p == null ? 0 : Math.min(100, Math.max(0, p)));

// A percentage as a number. Past the critical level it also gets a sign, not only a colour.
function percent(p, meter) {
  const critical = p != null && p >= ((meter && meter.critical) || 90);
  return `<span class="pct num">${critical ? ICONS.alert : ''}${p == null ? '–' : Fmt.pct(p)}<small>${p == null ? '' : '%'}</small></span>`;
}
const strokes = (name, p) => Pixel.tally(p, { label: E(p == null ? tr('{name}: no data yet', { name }) : tr('{name}: {pct}% used', { name, pct: Fmt.pct(p) })) });

// What is above zero always shows at least one block.
function bar(p, color, tip) {
  const v = inRange(p);
  return `<div class="bar" style="--c:${color}" ${tip ? `data-tip="${E(tip)}"` : ''}><span style="--v:${v}%${v ? ';--least:calc(var(--px) * 2)' : ''}"></span></div>`;
}

// ---------- tooltips ----------
// Tooltip content is HTML built here (user text already escaped), stored escaped in data-tip.
function tipHtml(title, rows, foot) {
  return `<div class="tt-t">${title}</div>`
    + rows.map(([color, label, value]) => `<div class="tt-r">${color ? `<i style="background:${color}"></i>` : ''}<span>${label}</span><b>${value}</b></div>`).join('')
    + (foot ? `<div class="tt-f">${foot}</div>` : '');
}
const tipAttr = (html) => `data-tip="${E(html)}"`;

const replies = (n) => trn(n, '{n} reply', '{n} replies');
const familyName = (name) => (name === 'Other' ? tr('Other') : name); // the families of core/localUsage.js
const subscriptionName = (status) => ({ active: tr('active'), trialing: tr('on trial'), past_due: tr('payment due'), canceled: tr('cancelled') }[status] || status);
const tokensText = (n) => tr('{n} tokens', { n: Fmt.tokens(n) });
const dayTitle = (date, today) => I18N.day(date) + (today ? ` · ${tr('Today')}` : '');
const until = (iso) => `<span data-reset="${E(iso || '')}"></span>`; // the time left, filled in by fillTimes()

function hourStarts(n) {
  const now = Math.floor(Date.now() / 3600000) * 3600000;
  return Array.from({ length: n }, (_, i) => now - (n - 1 - i) * 3600000);
}

function breakdownRows(d) {
  return [
    [SHADES.output, tr('Output'), Fmt.tokens(d.output)],
    [SHADES.input, tr('Input'), Fmt.tokens(d.input)],
    [SHADES.cacheWrite, tr('Cache write'), Fmt.tokens(d.cacheWrite)],
    [SHADES.cacheRead, tr('Cache read'), Fmt.tokens(d.cacheRead)],
  ];
}

function limitTip(name, l, color, localTokens) {
  if (!l) return tipHtml(E(name), [], tr('No data yet'));
  const p = Math.min(100, l.percent);
  const rows = [[color, tr('Used'), Fmt.pct(p) + '%'], ['#35504A', tr('Remaining'), Fmt.pct(Math.max(0, 100 - p)) + '%']];
  if (localTokens != null) rows.push(['', tr('Tokens in window (this PC)'), Fmt.tokens(localTokens)]);
  const foot = l.resetsAt ? tr('Resets {day} · in {time}', { day: E(Fmt.resetDay(l.resetsAt)), time: until(l.resetsAt) }) : '';
  return tipHtml(E(name), rows, foot);
}

// Tokens per hour, one small column each.
function sparkline(values, color) {
  const max = Math.max(1, ...values);
  const starts = hourStarts(values.length);
  return values.map((v, i) => `<div ${tipAttr(tipHtml(`${I18N.hour(starts[i])} – ${I18N.hour(starts[i] + 3600000)}`, [[color, tr('Tokens'), Fmt.tokens(v)]], i === values.length - 1 ? tr('Current hour') : ''))}><i class="${v ? 'on' : ''}" style="--v:${v ? Math.max(12, (v / max) * 100).toFixed(1) : 0}%"></i></div>`).join('');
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
    label: g.accounts.length > 1 ? tr('Shared history') : g.accounts[0].label,
    labelHtml: g.accounts.length > 1 ? tr('Shared · {accounts}', { accounts: g.accounts.map((a) => E(a.label)).join(', ') }) : E(g.accounts[0].label),
    color: g.accounts.length > 1 ? CHALK : g.accounts[0].color,
  }));
}
const sharedTag = (a) => (a.sharedWith > 1 ? ` <span class="stag" ${tipAttr(tipHtml(tr('Shared chat history'), [], tr("Tokens of all {n} accounts that share history — transcripts don't record which account sent each message.", { n: a.sharedWith })))}>${tr('shared')}</span>` : '');

function planBadge(a) {
  const plan = a.profile && a.profile.plan;
  if (!plan) return a.status === 'loading' || a.status === 'ok' ? `<span class="badge">${tr('Detecting…')}</span>` : '';
  return `<span class="badge ${E(plan.key)}">${E(plan.name)}</span>`;
}
const liveBadge = (a) => (a.active ? `<span class="badge live"><i class="dot-live"></i>${tr('Live')}</span>` : '');

function avatar(a, size) {
  return `<div class="avatar" style="--c:${a.color};color:${Fmt.inkOn(a.color)}${size ? `;width:${size}px;height:${size}px` : ''}" aria-hidden="true">${E(Fmt.initials(a.label))}</div>`;
}

function stateBlock(a) {
  const box = (icon, title, text, button = '') => `<div class="overlay-state"><div class="ico">${icon}</div><div class="txt"><b>${title}</b><span>${text}</span></div>${button}</div>`;
  const login = `<button class="btn primary" data-act="login" data-id="${a.id}">${ICONS.key}${tr('Log in')}</button>`;
  if (a.status === 'ok' || (a.status === 'loading' && a.usage)) return '';
  if (a.status === 'loading') return box(Pixel.counting(), tr('Connecting…'), tr('Reading credentials and usage'));
  if (a.status === 'signed_out') return box(ICONS.key, tr('Waiting for sign-in'), tr('Finish logging in from the terminal window.'), login);
  if (a.status === 'expired') return box(ICONS.key, tr('Session expired'), E(a.error || tr('Log in again to resume tracking.')), login);
  return '';
}

function errorLine(a) {
  if (a.status !== 'error') return '';
  return `<div class="err-line">${ICONS.alert}<span>${tr('{error} — showing last known data.', { error: E(a.error || tr('Could not reach the API')) })}</span></div>`;
}

// ---------- sidebar ----------
function renderSidebar() {
  $('#accCount').textContent = state.accounts.length;
  setHTML($('#sideAccounts'), state.accounts.map((a) => {
    const s = a.usage && a.usage.session ? a.usage.session.percent : null;
    const w = a.usage && a.usage.weekly ? a.usage.weekly.percent : null;
    const meter = a.usage && a.usage.meter;
    const sub = a.profile && a.profile.plan ? a.profile.plan.name : Fmt.status(a);
    const tip = tipHtml(E(a.label), [
      [colorFor(a, s, meter), tr('Session'), s == null ? '–' : Fmt.pct(s) + '%'],
      [colorFor(a, w, meter), tr('Weekly'), w == null ? '–' : Fmt.pct(w) + '%'],
    ], E(a.profile && a.profile.email ? privateText(a, a.profile.email) : a.configDir));
    const here = state.view === 'detail' && state.detailId === a.id;
    const ticks = (p) => `<div style="--c:${colorFor(a, p, meter)}"><span style="--v:${inRange(p)}%${p ? ';--least:var(--px)' : ''}"></span></div>`;
    return `<button class="side-acc ${here ? 'active' : ''}" data-open="${a.id}" ${here ? 'aria-current="page"' : ''} ${tipAttr(tip)}>
      ${avatar(a, 28)}
      <div class="meta"><div class="name"><span>${E(a.label)}</span>${a.active ? '<i class="dot-live"></i>' : ''}</div><div class="sub">${E(sub)}</div></div>
      <div class="mini-bars">${ticks(s)}${ticks(w)}</div>
    </button>`;
  }).join(''));
}

// ---------- overview ----------
// The limit of an account that is closest to its end, among the ones that still count.
function tightest(a) {
  const { session, weekly } = Fmt.currentLimits(a);
  return [session && { name: tr('session'), l: session }, weekly && { name: tr('week'), l: weekly }].filter(Boolean)
    .sort((x, y) => y.l.percent - x.l.percent)[0] || null;
}

// What Tally has to say, the most useful first. A click on it goes to the next one.
function petFacts(list, groups) {
  const b = (a) => `<b>${E(a.label)}</b>`;
  const facts = [];
  const near = list.map((a) => ({ a, t: tightest(a) })).filter(({ a, t }) => t && Fmt.level(t.l.percent, a.usage.meter))
    .sort((x, y) => y.t.l.percent - x.t.l.percent);
  if (near.length) {
    const { a, t } = near[0];
    facts.push(tr('{account} has used {pct}% of its {limit}. It resets in {time}.', { account: b(a), pct: Fmt.pct(t.l.percent), limit: t.name, time: until(t.l.resetsAt) }));
  }
  const room = Fmt.mostHeadroom(list);
  if (room && list.length > 1) facts.push(tr('{account} has the most room: {pct}% left.', { account: b(room.a), pct: Fmt.pct(Math.max(0, 100 - room.p)) }));
  const out = list.filter((a) => !Fmt.signedIn(a));
  if (out.length) facts.push(trn(out.length, '{account} needs you to log in again.', '{n} accounts need you to log in again.', { account: b(out[0]) }));
  const live = list.filter((a) => a.active);
  if (live.length) facts.push(trn(live.length, '{account} is working right now.', '{n} accounts are working right now.', { account: b(live[0]) }));
  const days = groups.filter((g) => g.local).reduce((sum, g) => {
    g.local.days.forEach((d) => sum.set(d.date, (sum.get(d.date) || 0) + d.total));
    return sum;
  }, new Map());
  const [date, most] = [...days].sort((x, y) => y[1] - x[1])[0] || [];
  if (most) facts.push(tr('The busiest day this week was {day}: {n} tokens.', { day: I18N.day(date, { weekday: 'long' }), n: Fmt.tokens(most) }));
  if (!near.length) facts.unshift(tr('All quiet. No limit is close.'));
  return facts;
}

const talk = { at: 0 };
function drawPet(list, groups) {
  const facts = list.length ? petFacts(list, groups) : [tr("Hi! I'm Tally. Add an account and I'll keep count for you.")];
  const say = $('#ovSay');
  const pet = $('#ovPet tally-pet');
  if (!say || !pet) return;
  if (setHTML(say, facts[talk.at % facts.length])) {
    say.classList.remove('is-new');
    void say.offsetWidth; // starts the animation again
    say.classList.add('is-new');
  }
  const busiest = Fmt.busiestSession(list);
  const level = busiest ? busiest.usage.session.percent : null;
  const hour = new Date().getHours();
  const mood = !list.length ? 'idle' : busiest && Fmt.level(level, { ...busiest.usage.meter, warning: 90 }) ? 'worry'
    : !list.some((a) => a.active) && (hour >= 23 || hour < 6) ? 'sleep' : 'idle';
  if (pet.getAttribute('state') !== mood) pet.setAttribute('state', mood);
  if (pet.getAttribute('level') !== String(level ?? '')) pet.setAttribute('level', level ?? '');
  $('#ovPet').dataset.tip = tipHtml('Tally', busiest ? [[colorFor(busiest, level, busiest.usage.meter), tr('{account} · session', { account: E(busiest.label) }), Fmt.pct(level) + '%']] : [], tr('Each lit ring on the tail is 20% of the busiest session.'));
}

// The greeting, with Tally on the savannah at this hour of the day.
const heroHtml = () => `<section class="hero ${ANIM}"><tally-scene></tally-scene><div class="hero-say" id="ovHead"></div>
    <div class="hero-pet"><button class="bubble" id="ovSay" data-act="petsay" aria-live="polite"></button>
      <button class="pet-btn" id="ovPet" data-act="petsay" aria-label="${tr('Tally, the mascot. Press to hear something else')}"><tally-pet zoom="2"></tally-pet></button></div></section>`;

function renderOverview() {
  const list = state.accounts;
  if (!list.length) {
    if (setHTML(main, `${heroHtml()}<div class="empty ${ANIM}" style="border-top:0;border-radius:0 0 var(--n2) var(--n2)"><h2>${tr('No accounts yet')}</h2><p>${tr('Tally looks for signed-in Claude Code folders like <span class="path">%USERPROFILE%\\.claude</span>.<br/>Add a new account or import an existing folder.')}</p>
      <div class="row"><button class="btn primary" data-act="add">${ICONS.plus}${tr('Add account')}</button><button class="btn" data-act="discover">${ICONS.search}${tr('Scan again')}</button></div></div>`)) {
      $('#ovHead').innerHTML = `<h1>${Fmt.greeting()}</h1><p>${tr('Nothing to count yet')}</p>`;
      $('#ovPet tally-pet').play('wave');
    }
    main.dataset.ids = '';
    drawPet(list, []);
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
    main.innerHTML = `${heroHtml()}<div class="tiles ${ANIM}" id="ovTiles"></div>
      <div class="grid" id="ovGrid">${list.map((a) => `<div class="card-slot ${ANIM}" data-slot="${a.id}"></div>`).join('')}</div>`;
  }
  setHTML($('#ovHead'), `<h1>${Fmt.greeting()}</h1><p>${trn(list.length, '{n} account', '{n} accounts')} · ${active ? `<span class="on">${trn(active, '{n} active now##one', '{n} active now')}</span>` : tr('no live sessions')}</p>`);
  drawPet(list, groups);
  setHTML($('#ovTiles'), `
      <div class="tile"><div class="k">${ICONS.cal}${tr('Tokens today')}</div><div class="v num">${Fmt.tokens(tokensToday)}</div><div class="h">${tr('{n} this week · all accounts', { n: Fmt.tokens(tokensWeek) })}</div></div>
      <div class="tile"><div class="k">${ICONS.bolt}${tr('Most headroom')}</div><div class="v num">${coolest ? Fmt.pct(Math.max(0, 100 - coolest.p)) + `<small>${tr('% left')}</small>` : '–'}</div><div class="h">${coolest ? E(coolest.a.label) : tr('No data yet')}</div></div>
      <div class="tile"><div class="k">${ICONS.gauge}${tr('Busiest session')}</div><div class="v num">${hottest ? Fmt.pct(hottest.usage.session.percent) + '<small>%</small>' : '–'}</div><div class="h">${hottest ? tr('{account} · resets in {time}', { account: E(hottest.label), time: until(hottest.usage.session.resetsAt) }) : tr('No data yet')}</div></div>
      <div class="tile"><div class="k">${ICONS.user}${tr('Accounts')}</div><div class="v num">${list.length}<small> ${tr('{n} online', { n: ok.length })}</small></div><div class="h">${planSummary(list)}</div></div>`);
  for (const a of list) setHTML(main.querySelector(`[data-slot="${a.id}"]`), card(a));
}

function planSummary(list) {
  const counts = {};
  for (const a of list) {
    const n = a.profile && a.profile.plan ? a.profile.plan.name : null;
    if (n) counts[n] = (counts[n] || 0) + 1;
  }
  const parts = Object.entries(counts).map(([k, v]) => `${v}× ${E(k)}`);
  return parts.length ? parts.join(' · ') : tr('Detecting plans…');
}

// One limit on a card: its strokes (each one is 5%), the number and when it starts again.
function limitMeter(a, name, longName, l, tokens) {
  const meter = a.usage && a.usage.meter;
  const p = l ? l.percent : null;
  const color = colorFor(a, p, meter);
  return `<div class="meter" style="--c:${color}" ${tipAttr(limitTip(longName, l, color, tokens))}>
      <div class="meter-top"><span class="t">${name}</span>${percent(p, meter)}</div>${strokes(name, p)}
      <div class="meter-foot"><div>${tr('Resets in {time}', { time: `<b data-reset="${E((l && l.resetsAt) || '')}"></b>` })}</div><div>${tokens != null ? tokensText(tokens) + sharedTag(a) : '&nbsp;'}</div></div></div>`;
}

function limitBar(a, l) {
  const color = colorFor(a, l.percent, a.usage.meter);
  return `<div class="bar-row"><div class="top"><span>${E(I18N.limit(l.label))}</span><b class="num">${Fmt.pct(l.percent)}%</b></div>${bar(l.percent, color, limitTip(I18N.limit(l.label), l, color))}</div>`;
}

function card(a) {
  const u = a.usage;
  const s = u && u.session;
  const w = u && u.weekly;
  const others = u ? u.limits.filter((l) => l !== s && l.kind !== (s && s.kind) && l.kind !== (w && w.kind)) : [];
  const email = a.profile && a.profile.email ? emailButton(a) : E(a.configDir);
  const body = stateBlock(a) || `
    ${errorLine(a)}
    <div class="meters">${limitMeter(a, tr('Session'), tr('Current session · 5h'), s, a.local && a.local.session.total)}${limitMeter(a, tr('Weekly'), tr('Weekly · all models'), w, a.local && a.local.week.total)}</div>
    ${others.length ? `<div class="bars">${others.map((l) => limitBar(a, l)).join('')}</div>` : ''}`;
  return `<div class="card" style="--c:${a.color}" data-open="${a.id}">
    <div class="card-head">${avatar(a)}
      <div class="card-title"><div class="name"><button class="card-open" data-open="${a.id}">${E(a.label)}</button>${liveBadge(a)}</div><div class="email">${email}</div></div>
      ${planBadge(a)}
    </div>
    ${body}
    <div class="card-foot">
      <div class="foot-stat">${tr('Today')}<b class="num">${a.local ? Fmt.tokens(a.local.today.total) : '–'}</b></div>
      <div class="spark" style="--c:${a.color}">${a.local ? sparkline(a.local.hours, a.color) : ''}</div>
      <div class="card-actions">
        <button class="icon-btn" title="${tr('Open Claude Code with this account')}" aria-label="${tr('Open Claude Code with {account}', { account: E(a.label) })}" data-act="terminal" data-id="${a.id}">${ICONS.terminal}</button>
        <button class="icon-btn" title="${tr('Refresh now')}" aria-label="${tr('Refresh {account}', { account: E(a.label) })}" data-act="refresh" data-id="${a.id}">${ICONS.refresh}</button>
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
      <button class="back" data-act="back">${ICONS.back}${tr('All accounts')}</button>
      <div class="page-head" id="detailHead"></div>
      <div class="detail-grid">
        <div class="detail-main"><tally-pet class="detail-pet" pose="peek"></tally-pet><div id="detailStats"></div></div>
        <div>
          <div class="panel" id="detailInfo"></div>
          <div class="panel">${accountForm(a)}</div>
        </div>
      </div>`;
  }
  const u = a.usage;
  const s = u && u.session;
  const w = u && u.weekly;
  setHTML($('#detailHead'), `<div class="detail-id">${avatar(a)}
      <div><h1>${E(a.label)} ${planBadge(a)}${liveBadge(a)}</h1>
      <p>${a.profile && a.profile.email ? emailButton(a) : tr('Not signed in')}${a.profile && a.profile.orgName ? ' · ' + E(privateText(a, a.profile.orgName)) : ''}</p></div></div>
    <div class="detail-go">
      <button class="btn" data-act="refresh" data-id="${a.id}">${ICONS.refresh}${tr('Refresh')}</button>
      <button class="btn primary" data-act="terminal" data-id="${a.id}">${ICONS.terminal}${tr('Open Claude Code')}</button>
    </div>`);
  const pet = $('.detail-pet');
  const tight = tightest(a);
  pet.setAttribute('level', tight ? tight.l.percent : '');
  pet.setAttribute('state', !Fmt.signedIn(a) ? 'wait' : tight && tight.l.percent >= ((u.meter && u.meter.critical) || 90) ? 'worry' : a.active ? 'look' : 'idle');

  const L = a.local;
  const days = L ? L.days : [];
  const dayMax = Math.max(1, ...days.map((d) => d.total));
  const todayStr = days.length ? days[days.length - 1].date : '';
  const limitRow = (name, l, tokens, note) => {
    const p = l ? l.percent : null;
    const color = colorFor(a, p, u && u.meter);
    return `<div class="limit" style="--c:${color}" ${tipAttr(limitTip(name, l, color, tokens))}><span class="t">${name}</span>${percent(p, u && u.meter)}${strokes(name, p)}
        <div class="hint">${note}${tokens != null ? `<br/>${tr('{n} tokens on this PC', { n: Fmt.tokens(tokens) })}` : ''}</div></div>`;
  };
  setHTML($('#detailStats'), `
    ${stateBlock(a) ? `<div class="panel">${stateBlock(a)}</div>` : ''}
    ${a.status === 'error' ? `<div class="panel">${errorLine(a)}</div>` : ''}
    <div class="panel">
      <h3>${tr('Plan limits <span>updated {time}</span>', { time: `<span data-ago="${(u && u.fetchedAt) || ''}"></span>` })}</h3>
      <div class="limits">
        ${limitRow(tr('Current session'), s, L && L.session.total, tr('Resets in {time}', { time: until(s && s.resetsAt) }))}
        ${limitRow(tr('Weekly'), w, L && L.week.total, w && w.resetsAt ? tr('Resets {day}', { day: E(Fmt.resetDay(w.resetsAt)) }) : '—')}
        ${(u ? u.limits.filter((l) => l !== s && l !== w) : []).map((l) => `<div>${limitBar(a, l)}<div class="hint" style="margin:5px 0 0">${tr('Resets in {time}', { time: until(l.resetsAt) })}</div></div>`).join('')
          || `<div class="hint" style="margin:0">${tr('{limits} Session window: 5 hours from your first message. Weekly window: 7 days.', { limits: u ? tr('No model-specific weekly limits on this plan.') : tr('No limit data yet.') })}</div>`}
        ${u && u.extra ? `<div class="bar-row"><div class="top"><span>${tr('Extra usage')}</span><b class="num">${u.extra.used != null ? I18N.number(u.extra.used, 2) : '–'} / ${u.extra.limit != null ? I18N.number(u.extra.limit, 2) : '∞'} ${E(u.extra.currency)}</b></div>${bar(u.extra.percent, a.color)}</div>` : ''}
      </div>
    </div>
    <div class="panel">
      <h3>${tr('Local activity · last 7 days')} <span>${a.sharedWith > 1 ? tr('shared history · {n} accounts', { n: a.sharedWith }) : tr("from this machine's Claude Code logs")}</span></h3>
      <div class="chart">${days.map((d) => {
        const tip = tipHtml(dayTitle(d.date, d.date === todayStr), breakdownRows(d), `${tr('{n} tokens', { n: `<b>${Fmt.tokens(d.total)}</b>` })} · ${replies(d.messages)}`);
        return `<div class="col ${d.date === todayStr ? 'today' : ''}" ${tipAttr(tip)}><div class="cv num">${d.total ? Fmt.tokens(d.total) : ''}</div><div class="stack" style="--v:${((d.total / dayMax) * 100).toFixed(1)}%;background:${d.total ? a.color : 'var(--line)'}"></div><div class="lbl">${Fmt.dayLabel(d.date)}</div></div>`;
      }).join('')}</div>
      <div class="legend"><span>${tr('Week so far: {output} output · {cacheWrite} input + cache write · {cacheRead} cache read', { output: `<b class="num">${L ? Fmt.tokens(L.week.output) : '–'}</b>`, cacheWrite: `<b class="num">${L ? Fmt.tokens(L.week.input + L.week.cacheWrite) : '–'}</b>`, cacheRead: `<b class="num">${L ? Fmt.tokens(L.week.cacheRead) : '–'}</b>` })}</span></div>
    </div>
    <div class="panel">
      <h3>${tr('Last 24 hours')} <span>${L ? tokensText(L.hours.reduce((x, y) => x + y, 0)) : ''}</span></h3>
      ${L ? hourChart(L.hours, a.color) : `<div class="hint">${tr('No local activity yet.')}</div>`}
    </div>
    <div class="panel">
      <h3>${tr('This week by model')} <span>${L ? replies(L.week.messages) : ''}</span></h3>
      ${L && Object.keys(L.models).length ? Object.entries(L.models).sort((x, y) => y[1].total - x[1].total).map(([m, v]) => `
        <div class="bar-row" style="margin-bottom:12px"><div class="top"><span>${E(familyName(m))}</span><b class="num">${Fmt.tokens(v.total)} · ${replies(v.messages)}</b></div>${bar((v.total / Math.max(1, L.week.total)) * 100, a.color,
          tipHtml(`${E(familyName(m))} · ${tr('this week')}`, breakdownRows(v), `${tr("{pct}% of the week's tokens", { pct: Fmt.pct((v.total / Math.max(1, L.week.total)) * 100) })} · ${replies(v.messages)}`))}</div>`).join('') : `<div class="hint">${tr('No local activity this week.')}</div>`}
    </div>`);

  setHTML($('#detailInfo'), `<h3>${tr('Details')}</h3>
    <dl class="kv">
      <dt>${tr('Plan')}</dt><dd>${a.profile && a.profile.plan ? E(a.profile.plan.name) : '—'}</dd>
      <dt>${tr('Subscription')}</dt><dd>${a.profile && a.profile.plan && a.profile.plan.status ? E(subscriptionName(a.profile.plan.status)) : '—'}</dd>
      <dt>${tr('Rate-limit tier')}</dt><dd>${a.profile && a.profile.plan && a.profile.plan.tier ? E(a.profile.plan.tier) : '—'}</dd>
      <dt>${tr('Session tokens')}</dt><dd class="num">${L ? Fmt.tokens(L.session.total) : '–'}</dd>
      <dt>${tr('Week tokens')}</dt><dd class="num">${L ? Fmt.tokens(L.week.total) : '–'}</dd>
      <dt>${tr('Output this week')}</dt><dd class="num">${L ? Fmt.tokens(L.week.output) : '–'}</dd>
      <dt>${tr('Last activity')}</dt><dd>${L && L.lastActivity ? `<span data-ago="${L.lastActivity}"></span>` : '—'}</dd>
      <dt>${tr('Chat history')}</dt><dd>${historyLabel(a)}</dd>
    </dl>
    <div class="field" style="margin:16px 0 0"><label>${tr('Config folder')}</label><div class="path">${E(a.configDir)}</div></div>`);
}

function hourChart(values, color) {
  const starts = hourStarts(values.length);
  const max = Math.max(1, ...values);
  return `<div class="chart hours">${values.map((v, i) => {
    const tip = tipHtml(`${I18N.hour(starts[i])} – ${I18N.hour(starts[i] + 3600000)}${i === values.length - 1 ? ` · ${tr('now')}` : ''}`, [[color, tr('Tokens'), Fmt.tokens(v)]]);
    const lbl = i % 6 === 0 || i === values.length - 1 ? I18N.hour(starts[i]) : '';
    return `<div class="col ${i === values.length - 1 ? 'today' : ''}" ${tipAttr(tip)}><div class="stack" style="--v:${v ? Math.max(4, (v / max) * 100).toFixed(1) : 0}%;background:${v ? color : 'var(--line)'}"></div><div class="lbl">${lbl}</div></div>`;
  }).join('')}</div>`;
}

function historyLabel(a) {
  if (a.shareError) return `<span class="bad" ${tipAttr(tipHtml(tr('Could not link history'), [], E(a.shareError)))}>${tr('Not linked')}</span>`;
  if (a.history === 'hub') return a.sharedWith > 1 ? tr('Shared · main copy') : tr('Main copy');
  if (a.history === 'shared') return tr('Shared');
  return tr('Separate');
}

function accountForm(a) {
  return `<h3>${tr('Account settings')}</h3>
    <div class="field"><label for="fLabel">${tr('Name')}</label><input class="input" id="fLabel" value="${E(a.label)}" maxlength="40"/></div>
    <div class="field"><label>${tr('Color')}</label><div class="swatches">${PALETTE.map((c, i) => `<button class="swatch ${c.toLowerCase() === String(a.color).toLowerCase() ? 'on' : ''}" style="background:${c}" data-color="${c}" aria-label="${tr('Color {n}', { n: i + 1 })}"></button>`).join('')}</div></div>
    <div class="field"><label for="fWork">${tr('Default folder (pre-selected when opening Claude Code)')}</label><div class="row-inline"><input class="input" id="fWork" value="${E(a.workDir || '')}" placeholder="${tr('Most recent folder')}"/><button class="btn" data-act="pickwork" aria-label="${tr('Choose a folder')}">${ICONS.folder}</button></div></div>
    <div class="field"><label for="fNotes">${tr('Notes / context')}</label><textarea class="input" id="fNotes" placeholder="${tr('What is this account used for?')}">${E(a.notes || '')}</textarea></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn primary" data-act="save" data-id="${a.id}">${tr('Save')}</button>
      <button class="btn" data-act="folder" data-id="${a.id}">${ICONS.folder}${tr('Open folder')}</button>
      <button class="btn" data-act="login" data-id="${a.id}">${ICONS.key}${tr('Re-login')}</button>
      <button class="btn danger" data-act="remove" data-id="${a.id}" style="margin-left:auto">${tr('Remove')}</button>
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
  const dayOf = (g, date) => g.local.days.find((d) => d.date === date);
  const totals = days.map((date) => groups.reduce((s, g) => s + (dayOf(g, date) || { total: 0 }).total, 0));
  const max = Math.max(1, ...totals);
  const chart = days.map((date, i) => {
    const segs = groups.map((g) => {
      const d = dayOf(g, date);
      return d && d.total ? `<span style="flex:${d.total} 0 var(--px);background:${g.color}"></span>` : '';
    }).join('');
    const rows = groups.map((g) => {
      const d = dayOf(g, date);
      return [g.color, g.labelHtml, `${Fmt.tokens(d ? d.total : 0)} · ${replies(d ? d.messages : 0)}`];
    });
    const tip = tipHtml(dayTitle(date, i === days.length - 1), rows, `${tr('{n} tokens total', { n: `<b>${Fmt.tokens(totals[i])}</b>` })}`);
    return `<div class="col ${i === days.length - 1 ? 'today' : ''}" ${tipAttr(tip)}><div class="cv num">${totals[i] ? Fmt.tokens(totals[i]) : ''}</div><div class="stack" style="--v:${((totals[i] / max) * 100).toFixed(1)}%${totals[i] ? '' : ';background:var(--line)'}">${segs}</div><div class="lbl">${Fmt.dayLabel(date)}</div></div>`;
  }).join('');
  const weekTotal = totals.reduce((s, t) => s + t, 0);

  // Each panel has its own slot, so a live update only touches the one that changed.
  if (full || !$('#actChart')) {
    main._html = null;
    main.innerHTML = `<div class="page-head"><div><h1>${tr('Activity')}</h1><p>${tr('Token activity recorded by Claude Code on this machine, per account.')}</p></div></div>
      <div class="panel ${ANIM}" id="actChart"></div><div class="panel ${ANIM}" id="actSavings"></div><div class="panel ${ANIM}" id="actTable"></div>`;
  }
  setHTML($('#actChart'), `<h3>${tr('Last 7 days · all accounts <span>{n} tokens</span>', { n: Fmt.tokens(weekTotal) })}</h3>${chart ? `<div class="chart-with"><div class="chart">${chart}</div>
      <div class="legend">${groups.map((g) => `<span><i style="background:${g.color}"></i>${g.labelHtml}<b class="num">${Fmt.tokens(g.local.days.reduce((s, d) => s + d.total, 0))}</b></span>`).join('')}</div></div>` : `<div class="hint" style="margin:0">${tr('No activity yet.')}</div>`}`);
  SavingsUI.draw($('#actSavings'), groups.map((g) => g.local));
  setHTML($('#actTable'), `<table class="table"><thead><tr><th>${tr('Account')}</th><th>${tr('Plan')}</th><th class="r">${tr('Session')}</th><th class="r">${tr('Weekly')}</th><th class="r">${tr('Today')}</th><th class="r">${tr('This week')}</th><th class="r">${tr('Replies')}</th><th class="r">${tr('Last active')}</th></tr></thead><tbody>${rows}</tbody></table>`);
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
    main.innerHTML = `<div class="page-head"><div><h1>${tr('Sessions')}</h1><p>${tr('Your saved chats. Continue any of them with the account you choose.')}</p></div></div>
      <div class="row-inline ${ANIM}"><div class="search"><input class="input" id="sessFilter" placeholder="${tr('Search by name or folder…')}" value="${E(sess.filter)}"/>
          <button class="icon-btn" id="sessClear" title="${tr('Clear search')}" data-act="sessclear" ${sess.filter ? '' : 'hidden'}>${ICONS.x}</button></div>
        ${Hub.sessionsToolbar()}<button class="btn" data-act="sessexport" title="${tr('Save the listed chats as a .txt')}">${ICONS.export}${tr('Export')}</button></div>
      <div id="hubSmartInfo"></div><div id="sessList" class="${ANIM}"></div>`;
    Hub.drawSmartInfo();
    $('#sessFilter').oninput = (e) => setSessionFilter(e.target.value);
    loadSessions();
  }
  renderSessionList();
}

const copyLine = (s, what, text) => `<span class="sess-line"><span class="path">${E(text)}</span><button class="icon-btn sess-copy" title="${what === 'folder' ? tr('Copy folder') : tr('Copy command')}" data-act="${what === 'folder' ? 'sesscopyfolder' : 'sesscopycommand'}" data-id="${s.id}">${ICONS.copy}</button></span>`;

// Whose chat it is, and if it is a copy, unless it took the place of its original.
function ownerTag(s, replaces) {
  const a = acc(s.ownerId);
  const text = [s.copyOf && !replaces ? tr('Copy##a copy') : '', a ? a.label : s.ownerGone ? tr('Account not in Tally') : ''].filter(Boolean).join(' · ');
  return text ? `<em class="sess-owner"${a ? ` style="--c:${E(a.color)}"` : ''}>${E(text)}</em>` : '';
}

function sessionRow(s, { indent = false, earlier = 0 } = {}) {
  const by = s.open && acc(s.open.accountId);
  const right = s.open
    ? `<span class="badge live"><i class="dot-live"></i>${by ? E(by.label) : tr('Open##is open')}${s.open.status === 'busy' ? ` · ${tr('working')}` : ''}</span>`
    : s.folderExists ? `<button class="btn" data-act="sesscontinue" data-id="${s.id}">${ICONS.terminal}${tr('Continue')}</button>`
      : `<span class="hint" style="margin:0">${tr('Folder not found')}</span>`;
  const shown = sess.expanded.has(s.id);
  const earlierText = shown ? trn(earlier, 'Hide {n} earlier version', 'Hide {n} earlier versions') : trn(earlier, 'Show {n} earlier version', 'Show {n} earlier versions');
  const toggle = earlier ? `<button class="sess-earlier" data-act="sessearlier" data-id="${s.id}">${earlierText}</button>` : '';
  return `<div class="sess-row ${indent ? 'copy' : ''}">
    <span class="fi">${ICONS.chat}</span>
    <div class="fm"><b><span class="sess-title">${E(sessionTitle(s))}</span>${ownerTag(s, earlier > 0)}<button class="icon-btn sess-edit" title="${tr('Rename')}" data-act="sessrename" data-id="${s.id}">${ICONS.edit}</button></b>${copyLine(s, 'folder', s.folder)}${copyLine(s, 'command', s.command)}${toggle}</div>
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
  if (!await tally.copySession(id, what)) toast(tr('That chat no longer exists.'));
  else {
    const s = (sess.list || []).find((x) => x.id === id);
    if (what === 'folder') toast(tr('Folder copied'));
    else if (s && s.configDir) toast(tr('Command copied. Run it in the folder of the chat, with CLAUDE_CONFIG_DIR set to {configDir}', { configDir: s.configDir }), 8000);
    else toast(tr('Command copied. Run it in the folder of the chat'));
  }
}

async function exportSessions() {
  const r = await tally.exportSessions(filteredGroups().flatMap(members).map((s) => s.id));
  if (r.ok) toast(trn(r.count, '{n} chat exported', '{n} chats exported'));
  else if (r.error) toast(r.error, 4000);
}

function renderSessionList() {
  const el = $('#sessList');
  if (!el) return;
  if (!sess.list) { setHTML(el, `<div class="panel loading">${Pixel.counting()}${tr('Loading chats…')}</div>`); return; }
  const q = sess.filter.trim().toLowerCase();
  const groups = filteredGroups();
  // A chat and its copies stay together, so they are all listed as open if one of them is.
  const isOpen = (g) => members(g).some((s) => s.open);
  const open = groups.filter(isOpen);
  const rest = groups.filter((g) => !isOpen(g));
  const shown = sess.all || q ? rest : rest.slice(0, SESSIONS_SHOWN);
  const more = rest.length - shown.length;
  if (!groups.length) {
    setHTML(el, `<div class="empty"><tally-pet state="${q ? 'look' : 'sleep'}"></tally-pet><h2>${q ? tr('No chat matches') : tr('No saved chats yet')}</h2><p>${q ? tr('Try another word, or part of the folder name.') : tr('Chats you have with Claude Code show up here.')}</p></div>`);
    return;
  }
  setHTML(el, `${open.length ? `<div class="panel"><h3>${tr('Open now')} <span>${open.flatMap(members).filter((s) => s.open).length}</span></h3>${open.map(groupRows).join('')}</div>` : ''}
    <div class="panel"><h3>${tr('Recent')} <span>${rest.length}</span></h3>${shown.map(groupRows).join('') || `<div class="hint" style="margin:0">${tr('Nothing else.')}</div>`}
      ${more ? `<div style="text-align:center;margin-top:12px"><button class="btn" data-act="sessall">${tr('Show {n} more', { n: more })}</button></div>` : ''}</div>`);
}

const signInText = (status) => ({ signed_out: tr('Signed out'), expired: tr('Sign-in expired') }[status]);

function openSessionModal(id) {
  const s = (sess.list || []).find((x) => x.id === id);
  if (!s) return;
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
  const list = Fmt.byHeadroom(state.accounts.filter((a) => s.accountIds.includes(a.id)));
  const owner = acc(s.ownerId);
  let opening = false; // checking the chat takes a moment, and a double click must not open it twice
  m.ondblclick = null;
  m.innerHTML = `<div class="modal"><h2>${tr('Continue chat')}</h2>
    <p><b>${E(sessionTitle(s))}</b><br/>${tr('Choose the account to continue with. It opens in {folder}', { folder: `<span class="path">${E(s.folder)}</span>` })}</p>
    <div class="folder-list">${list.map((a) => {
      const left = Fmt.headroom(a.usage);
      const tag = !owner && !s.ownerGone ? '' : owner && a.id === owner.id ? `<em>${tr('This chat')}</em>` : `<em class="warn">${tr('Makes a copy')}</em>`;
      return `<button class="folder-row" data-acc="${a.id}" ${a.status === 'signed_out' ? 'disabled' : ''}>${avatar(a, 32)}
        <span class="fm"><b>${E(a.label)}${tag}</b><span>${E(a.profile && a.profile.plan ? a.profile.plan.name : '')}</span></span>
        <span class="fs">${signInText(a.status) || (left == null ? tr('No limit data') : `${tr('{left} left', { left: `<b>${Fmt.pct(Math.max(0, left))}%</b>` })}`)}</span></button>`;
    }).join('')}</div>
    ${s.ownerGone || (owner && list.length > 1) ? `<div class="hint" style="margin:14px 0 0">${tr('This chat belongs to {account}. If you write in it with another account, Claude Code continues in a copy, and the new messages are only saved there.', { account: owner ? `<b>${E(owner.label)}</b>` : tr('an account that is not in Tally') })}</div>` : ''}
    <div class="hint" style="margin:14px 0 0">${tr("This chat takes {size}. Continuing a long chat uses more of the account's limit, because Claude reads it again.", { size: Fmt.bytes(s.size) })}</div>
    <div class="modal-actions"><button class="btn" data-act="mclose">${tr('Cancel')}</button></div></div>`;
  m.hidden = false;
  m.onclick = async (e) => {
    if (e.target === m || e.target.closest('[data-act="mclose"]')) { close(); return; }
    const row = e.target.closest('[data-acc]');
    if (!row || opening) return;
    opening = true;
    const r = await tally.openSession(s.id, row.dataset.acc);
    opening = false;
    if (r && r.ok) { close(); toast(tr('Opening “{chat}”…', { chat: sessionTitle(s) })); setTimeout(loadSessions, 4000); } else { toast((r && r.error) || tr('Could not open terminal'), 4000); loadSessions(); }
  };
}

function openRenameModal(id) {
  const s = (sess.list || []).find((x) => x.id === id);
  if (!s) return;
  const m = $('#modal');
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; m.ondblclick = null; };
  m.ondblclick = null;
  m.innerHTML = `<div class="modal"><h2>${tr('Rename session')}</h2><p>${tr("The name is only used in Tally. Leave it empty to use the chat's own title.")}</p>
    <div class="field"><input class="input" id="sessName" maxlength="80" value="${E(s.inherited ? '' : s.name || '')}" placeholder="${E(s.inherited ? s.name : s.title || folderName(s.folder))}"/></div>
    <div class="modal-actions"><button class="btn" data-act="mclose">${tr('Cancel')}</button><button class="btn primary" id="fgo">${tr('Save')}</button></div></div>`;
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
// An on/off control. nameSwitches() gives it the title of its row, for screen readers.
const switchHtml = (on, attrs) => `<button class="toggle ${on ? 'on' : ''}" role="switch" aria-checked="${!!on}" ${attrs}></button>`;
function flip(el, on) { el.classList.toggle('on', !!on); el.setAttribute('aria-checked', String(!!on)); }
function nameSwitches(root) {
  root.querySelectorAll('.set-row .toggle:not([aria-label])').forEach((t) => t.setAttribute('aria-label', t.closest('.set-row').querySelector('.l b').textContent));
}

// box: somewhere else to draw them, to read what they say (palette.js).
function renderSettings(box = main) {
  const s = state.settings;
  const toggle = (key) => switchHtml(s[key], `data-toggle="${key}"`);
  const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => { const on = String(s[key]) === String(v); return `<button class="${on ? 'on' : ''}" aria-pressed="${on}" data-seg="${key}" data-val="${v}">${l}</button>`; }).join('')}</div>`;
  if (box === main) { main._html = null; main.dataset.ids = ''; }
  box.innerHTML = `<div class="page-head"><div><h1>${tr('Settings')}</h1><p>${tr('Tally {version} · your data stays on this computer.', { version: E(state.version || '') })}</p></div></div>
    <div class="panel settings ${ANIM}">
      <div class="set-row"><div class="l"><b>${tr('Language')}</b><span>${tr('The language of Tally. Claude answers in the one you write to it in.')}</span></div>${seg('language', [['system', tr('Like Windows')], ...Object.entries(I18N.LANGUAGES).map(([id, l]) => [id, l.name])])}</div>
      <div class="set-row"><div class="l"><b>${tr('Refresh interval')}</b><span>${tr("How often each account's limits are fetched. Live activity triggers extra refreshes automatically.")}</span></div>${seg('interval', [[300, '5m'], [600, '10m'], [900, '15m']])}</div>
      <div class="set-row"><div class="l"><b>${tr('Usage alerts')}</b><span>${tr('Desktop notification when a limit crosses the threshold, 95% and 100%.')}</span></div>${toggle('notify')}</div>
      <div class="set-row"><div class="l"><b>${tr('Alert threshold')}</b><span>${tr('First warning level.')}</span></div>${seg('warnAt', [[70, '70%'], [80, '80%'], [90, '90%']])}</div>
      <div class="set-row"><div class="l"><b>${tr('Chat notifications')}</b><span>${tr('Tells you when Claude finishes or needs a permission in a chat you are not looking at. You can allow or deny from the notification.')}</span></div>${toggle('notifyChats')}</div>
      <div class="set-row"><div class="l"><b>${tr('Renew expired sessions')}</b><span>${tr("When an account's access token has expired, renew it and save it back so Claude Code keeps working.")}</span></div>${toggle('autoRefreshTokens')}</div>
      <div class="set-row"><div class="l"><b>${tr('Terminal')}</b><span>${tr('Shell used by “Open Claude Code”.')}</span></div>${seg('terminal', [['cmd', tr('Command Prompt')], ['powershell', 'PowerShell']])}</div>
      <div class="set-row"><div class="l"><b>${tr('Keep running in tray')}</b><span>${tr('Closing the window keeps Tally monitoring in the system tray.')}</span></div>${toggle('closeToTray')}</div>
      <div class="set-row"><div class="l"><b>${tr('Launch at sign-in')}</b><span>${tr('Start Tally minimized when Windows starts.')}</span></div>${toggle('launchAtLogin')}</div>
      <div class="set-row"><div class="l"><b>${tr('Always on top')}</b><span>${tr('Keep the window above other apps.')}</span></div>${toggle('alwaysOnTop')}</div>
      <div class="set-row"><div class="l"><b>${tr('Show Tally')}</b><span>${tr('The lemur that keeps count: on the Overview, on top of the chat box and in dialogs. Its tail lights a ring for every 20% of a limit.')}</span></div>${toggle('mascot')}</div>
      <div class="set-row"><div class="l"><b>${tr('Animations')}</b><span>${tr('Windows can turn animations off for every app. Choose On to keep them in Tally anyway. Applies the next time Tally starts.')}</span></div>${seg('animations', [['system', tr('Like Windows')], ['on', tr('On##animations')], ['off', tr('Off##animations')]])}</div>
      ${state.discord ? `<div class="set-row"><div class="l"><b>${tr('Show in Discord')}</b><span>${tr('Your Discord profile shows that you use Tally, and the model and effort while Claude works in a Tally chat. Never your chats, folders, accounts or usage.')}</span></div>${toggle('discordPresence')}</div>` : ''}
      ${state.online ? `<div class="set-row"><div class="l"><b>${tr('People online')}</b><span>${tr('Shows in the title bar how many people have Tally open right now. While it is open, Tally keeps a connection to its own counter, which only counts connections. Tally sends it nothing about you, your accounts or your chats. Turn it off and you are not counted either.')}</span></div>${toggle('showOnline')}</div>` : ''}
    </div>
    <div class="panel settings ${ANIM}"><h3>AI Hub</h3>
      <div class="set-row"><div class="l"><b>${tr('API keys, Ollama and summaries')}</b><span>${tr('API keys (encrypted), the Ollama address and the weekly summary are set on the AI Hub page.')}</span></div><button class="btn" data-act="hubgo">${tr('Open AI Hub')}</button></div>
    </div>
    <div class="panel settings ${ANIM}"><h3>${tr('Chat history')}</h3>
      <div class="set-row"><div class="l"><b>${tr('Share chat history across accounts')}</b><span>${tr('Every account reads and writes the same chats, so after switching accounts “Continue last” and “Pick a chat” show the same conversations. Chats live in {hub}.', { hub: `<span class="path">${E(state.hub || '')}</span>` })}</span></div>${switchHtml(s.shareHistory, 'data-share-toggle')}</div>
      <div class="share-list">${state.accounts.map((a) => `<div class="share-row">${avatar(a, 26)}<span>${E(a.label)}</span><em class="hs ${a.shareError ? 'err' : a.history}">${historyLabel(a)}</em></div>`).join('')}</div>
      <div class="hint" style="margin:10px 0 0">${tr('Prompt history (↑ in the terminal) and per-folder permissions stay per account. Close Claude Code windows before turning this on or off.')}</div>
    </div>
    <div class="panel settings ${ANIM}"><h3>${tr('Accounts')}</h3>
      <div class="set-row"><div class="l"><b>${tr('Scan for accounts')}</b><span>${tr('Looks for signed-in folders: %USERPROFILE%\\.claude, .claude-*, and %USERPROFILE%\\.claude-accounts\\*.')}</span></div><button class="btn" data-act="discover">${ICONS.search}${tr('Scan')}</button></div>
    </div>`;
  for (const panel of TallyExt.settings) box.insertAdjacentHTML('beforeend', panel());
  nameSwitches(box);
}

// ---------- modal: add account ----------
function openAddModal() {
  const m = $('#modal');
  let mode = 'new';
  const draw = () => {
    m.innerHTML = `<div class="modal">
      <h2>${tr('Add account')}</h2><p>${tr('Each account lives in its own Claude Code config folder, so sessions and history stay separate.')}</p>
      <div class="opt-grid">
        <button class="opt ${mode === 'new' ? 'on' : ''}" data-mode="new">${ICONS.plus}<b>${tr('Sign in new account')}</b><span>${tr('Creates a folder and opens a terminal running <i>claude auth login</i>.')}</span></button>
        <button class="opt ${mode === 'import' ? 'on' : ''}" data-mode="import">${ICONS.import}<b>${tr('Import folder')}</b><span>${tr('Pick an existing Claude Code config folder that is already signed in.')}</span></button>
      </div>
      ${mode === 'new' ? `
        <div class="field"><label>${tr('Name')}</label><input class="input" id="mLabel" placeholder="${tr('e.g. Work, Client A, Personal')}" maxlength="40"/></div>
        <div class="field"><label>${tr('Working folder (optional)')}</label><div class="row-inline"><input class="input" id="mWork" placeholder="${tr('Home folder')}"/><button class="btn" data-act="mpick">${ICONS.folder}</button></div></div>
        <div class="hint">${tr('Your browser will open to sign in. Tally detects the plan automatically once the login finishes.')}</div>` : `
        <div class="hint">${tr('Typical locations: <span class="path">C:\\Users\\you\\.claude</span> or any folder you use with <span class="path">CLAUDE_CONFIG_DIR</span>.')}</div>`}
      <div class="modal-actions"><button class="btn" data-act="mclose">${tr('Cancel')}</button><button class="btn primary" data-act="mgo">${mode === 'new' ? tr('Create & sign in') : tr('Choose folder…')}</button></div>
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
        if (r.ok) { toast(tr('Complete the sign-in in the terminal window')); setTimeout(() => go('detail', r.id), 400); }
      } else {
        const r = await tally.importAccount();
        if (r.ok) { close(); toast(tr('Account imported')); } else if (r.error) toast(r.error, 5000);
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
    ['new', tr('New chat'), tr('Start a fresh conversation in this folder')],
    ['continue', tr('Continue last'), tr('Reopen the most recent chat of this folder')],
    ['resume', tr('Pick a chat'), tr("Choose from this folder's saved chats")],
  ];

  const drawList = () => {
    const list = $('#flist', m);
    if (!list) return;
    if (!folders) { list.innerHTML = `<div class="loading" style="padding:14px">${Pixel.counting()}${tr('Loading folders…')}</div>`; return; }
    const q = filter.toLowerCase();
    const shown = folders.filter((f) => !q || f.path.toLowerCase().includes(q));
    list.innerHTML = shown.map((f) => {
      const name = f.path.split(/[\\/]/).filter(Boolean).pop() || f.path;
      const isDefault = a.workDir && f.path.toLowerCase() === a.workDir.toLowerCase();
      return `<button class="folder-row ${f.path === selected ? 'on' : ''}" data-path="${E(f.path)}">
        <span class="fi">${ICONS.folder}</span>
        <span class="fm"><b>${E(name)}${isDefault ? `<em>${tr('Default##folder')}</em>` : ''}${f.custom ? `<em>${tr('Picked##folder')}</em>` : ''}</b><span class="path">${E(f.path)}</span></span>
        <span class="fs">${f.sessions ? trn(f.sessions, '<b>{n}</b> chat', '<b>{n}</b> chats') : tr('No chats yet')}<br/><span>${f.lastUsed ? Fmt.ago(f.lastUsed) : ''}</span></span>
      </button>`;
    }).join('') || `<div class="hint" style="padding:14px">${folders.length ? tr('No folder matches.') : tr('No folders used yet with this account. Use Browse to pick one.')}</div>`;
  };

  const drawFoot = () => {
    const f = cur();
    const hasChats = !!(f && f.sessions);
    const eff = effMode();
    const seg = $('#fmode', m);
    if (seg) {
      seg.innerHTML = MODES.map(([k, l, d]) => {
        const disabled = k !== 'new' && !hasChats;
        return `<button class="${eff === k ? 'on' : ''}" data-mode="${k}" ${disabled ? 'disabled' : ''} ${tipAttr(tipHtml(l, [], disabled ? tr('This folder has no saved chats yet') : d))}>${l}</button>`;
      }).join('');
    }
    const go = $('#fgo', m);
    if (go) go.disabled = !f;
    const sel = $('#fsel', m);
    if (sel) sel.innerHTML = f ? `${tr('Opens in {folder}', { folder: `<span class="path">${E(f.path)}</span>` })}` : tr('Select a folder');
  };

  m.innerHTML = `<div class="modal launch">
    <div class="launch-id">${avatar(a)}<div><h2>${tr('Open Claude Code')}</h2><div class="hint" style="margin:0">${E(a.label)}${a.profile && a.profile.email ? ' · ' + emailButton(a) : ''}</div></div></div>
    <p>${tr('Choose the folder to work in. Chats are saved per folder, so opening the same folder keeps its history.')}</p>
    <div class="row-inline" style="margin-bottom:10px">
      <input class="input" id="ffilter" placeholder="${tr('Filter folders…')}"/>
      <button class="btn" data-act="fbrowse">${ICONS.folder}${tr('Browse…')}</button>
    </div>
    <div class="folder-list" id="flist"></div>
    <div class="launch-foot">
      <div class="field" style="margin:0"><label>${tr('Start with')}</label><div class="seg" id="fmode"></div></div>
      <label class="check"><input type="checkbox" id="fremember"/> ${tr('Make this the default folder')}</label>
    </div>
    <div class="modal-actions" style="align-items:center"><div class="hint" id="fsel" style="margin:0 auto 0 0;max-width:60%"></div>
      <button class="btn" data-act="mclose">${tr('Cancel')}</button><button class="btn primary" id="fgo" data-act="fgo">${ICONS.terminal}${tr('Open')}</button></div>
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
    if (r && r.ok) { close(); toast(tr('Opening Claude Code in {folder}…', { folder: f.path.split(/[\\/]/).pop() })); } else toast((r && r.error) || tr('Could not open terminal'), 4000);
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
  document.querySelectorAll('.nav-item').forEach((n) => {
    const here = n.dataset.view === view;
    n.classList.toggle('active', here);
    if (here) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
  });
  render(true);
  main.scrollTop = 0;
  window.dispatchEvent(new CustomEvent('tally-view', { detail: view }));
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
  $('#liveText').textContent = state.accounts.length === 0 ? tr('No accounts')
    : retrying ? tr('Retrying · data from {ago}', { ago: Fmt.ago(last) })
    : okCount ? tr('Live · updated {ago}', { ago: Fmt.ago(last) }) : tr('Offline');
}

function fillTimes(root = document) {
  root.querySelectorAll('[data-reset]').forEach((el) => {
    const v = el.dataset.reset ? Fmt.countdown(el.dataset.reset) : '—';
    if (el.textContent !== v) el.textContent = v;
  });
  root.querySelectorAll('[data-ago]').forEach((el) => {
    const v = Fmt.ago(Number(el.dataset.ago));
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

// ---------- dialogs ----------
// After a dialog, the focus goes back to the control that had it; if that is gone, to the page in the menu.
function giveFocusBack(el) {
  const to = el && (sameControl(el) || $('.nav-item.active'));
  if (to) to.focus({ preventScroll: true });
}

// Tally asks before something that can't be taken back with a click. Resolves to true or false.
let closeAsk = null;
function askUser({ title, text, ok = tr('Continue'), cancel = tr('Cancel'), danger = false }) {
  if (closeAsk) closeAsk(false);
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-backdrop ask-backdrop';
    back.innerHTML = `<div class="modal ask" role="alertdialog" aria-modal="true" aria-labelledby="askTitle" aria-describedby="askText"><tally-pet pose="peek" state="wait"></tally-pet>
      <h2 id="askTitle">${E(title)}</h2><p id="askText">${E(text)}</p>
      <div class="modal-actions"><button class="btn" data-ask="no">${E(cancel)}</button><button class="btn primary ${danger ? 'danger' : ''}" data-ask="yes">${E(ok)}</button></div></div>`;
    const focused = document.activeElement;
    const behind = [$('.shell'), $('#modal')].filter((n) => !n.inert);
    behind.forEach((n) => { n.inert = true; });
    closeAsk = (yes) => {
      closeAsk = null;
      behind.forEach((n) => { n.inert = false; });
      back.remove();
      giveFocusBack(focused);
      resolve(yes);
    };
    back.onclick = (e) => {
      const b = e.target.closest('[data-ask]');
      if (b || e.target === back) closeAsk(!!b && b.dataset.ask === 'yes');
    };
    document.body.append(back);
    back.querySelector(danger ? '[data-ask="no"]' : '[data-ask="yes"]').focus();
  });
}

// Escape does what a click next to the dialog does, so each one ends the way it should.
function dismissModal() {
  const m = $('#modal');
  m.click();
  if (m.hidden) return;
  m.hidden = true;
  m.innerHTML = '';
  m.onclick = null;
  m.ondblclick = null;
}

// The page behind a dialog can't be reached with the keyboard, and gets the focus back later.
let focusedBefore = null;
document.addEventListener('focusin', (e) => { if (!e.target.closest('#modal, .ask-backdrop')) focusedBefore = e.target; });

// Dialogs are emptied at once when they close; what was removed fades out in a copy that
// nothing can click or find.
new MutationObserver((list) => {
  const m = $('#modal');
  const shell = $('.shell');
  if (!m.hidden && m.firstElementChild) {
    const box = m.firstElementChild;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const title = box.querySelector('h2');
    if (title) box.setAttribute('aria-label', title.textContent);
    const back = focusedBefore;
    shell.inert = true;
    focusedBefore = back;
    if (!box.contains(document.activeElement)) { box.tabIndex = -1; box.focus({ preventScroll: true }); }
  } else if (m.hidden && shell.inert && !closeAsk) {
    shell.inert = false;
    giveFocusBack(focusedBefore);
  }
  const box = list.flatMap((r) => [...r.removedNodes]).filter((n) => n.nodeType === 1 && n.classList.contains('modal')).pop();
  if (!m.hidden || !box || calmMotion.matches || document.hidden) return;
  const ghost = document.createElement('div');
  ghost.className = 'modal-ghost';
  ghost.inert = true;
  box.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  ghost.append(box);
  document.body.append(ghost);
  box.animate([{ clipPath: 'inset(-4px)' }, { clipPath: 'inset(48% 0)' }], { duration: 110, easing: 'steps(3)' }).finished.finally(() => ghost.remove());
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
      case 'discover': { const n = await tally.discover(); toast(n ? trn(n, 'Found {n} new account', 'Found {n} new accounts') : tr('No new accounts found')); break; }
      case 'terminal': openLaunchModal(id); break;
      case 'login': await tally.login(id); toast(tr('Complete the sign-in in the terminal window')); break;
      case 'refresh': spinOnce(act); await tally.refresh(id); break;
      case 'folder': tally.openFolder(id); break;
      case 'back': go('overview'); break;
      case 'petsay': talk.at++; $('#ovPet tally-pet').play('pet'); drawPet(state.accounts, historyGroups(state.accounts)); fillTimes($('#ovSay')); break;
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
        await tally.updateAccount(id, { label: $('#fLabel').value.trim() || tr('Account'), workDir: $('#fWork').value.trim(), notes: $('#fNotes').value });
        toast(tr('Saved'));
        break;
      }
      case 'remove': {
        const a = acc(id);
        if (await askUser({ title: tr('Remove account?'), text: tr('“{account}” leaves Tally. Its Claude Code folder and its sign-in are not deleted.', { account: a.label }), ok: tr('Remove'), danger: true })) {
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
    const sure = on
      ? { title: tr('Share chat history?'), text: tr("Each account's existing chats are merged into the main history and its chat folders are linked to it. Nothing is deleted; if two files clash, the older one is kept in a backup folder.\n\nClose all Claude Code windows first."), ok: tr('Share') }
      : { title: tr('Stop sharing?'), text: tr('Shared chats stay in the main account. The other accounts start with their own, empty history.'), ok: tr('Stop sharing') };
    if (!await askUser(sure)) return;
    sh.classList.add('busy');
    const r = await tally.setSharedHistory(on);
    state.settings = r.settings;
    const failed = r.results.filter((x) => !x.ok);
    if (failed.length) toast(`${failed.map((f) => f.label).join(', ')}: ${failed[0].error}`, 7000);
    else if (!on) toast(tr('Accounts now keep separate chat history'), 4000);
    else toast(trn(r.results.length + 1, 'Chat history shared across {n} account', 'Chat history shared across {n} accounts') + (r.backup ? ` · ${tr('clashing files backed up')}` : ''), 4000);
    setTimeout(() => { if (state.view === 'settings') renderSettings(); }, 700);
    return;
  }

  const tg = e.target.closest('[data-toggle]');
  if (tg) {
    const key = tg.dataset.toggle;
    state.settings = await tally.updateSettings({ [key]: !state.settings[key] });
    flip(tg, state.settings[key]);
    if (key === 'alwaysOnTop') showPin();
    if (key === 'mascot') showPets();
    if (key === 'showOnline') showOnline();
    return;
  }

  const sg = e.target.closest('[data-seg]');
  if (sg) {
    const key = sg.dataset.seg;
    const raw = sg.dataset.val;
    if (key === 'language') { await setLanguage(raw); return; }
    state.settings = await tally.updateSettings({ [key]: isNaN(Number(raw)) ? raw : Number(raw) });
    pick(sg);
    return;
  }

  const open = e.target.closest('[data-open]');
  if (open) go('detail', open.dataset.open);
});

// ---------- language ----------
// The texts that are in index.html, as they are there: in English.
const PAGE_TEXTS = [...document.querySelectorAll('[data-tr]')].map((el) => ({ el, text: el.children.length ? '' : el.textContent.trim(), title: el.title, label: el.getAttribute('aria-label') }));

function showPageTexts() {
  document.documentElement.lang = I18N.language;
  for (const { el, text, title, label } of PAGE_TEXTS) {
    if (text) el.textContent = tr(text);
    if (title) el.title = tr(title);
    if (label) el.setAttribute('aria-label', tr(label));
  }
}

// Draws the page again instead of loading it again, so nothing that is open or half written is lost.
async function setLanguage(choice) {
  const r = await tally.setLanguage(choice);
  state.settings = r.settings;
  I18N.use(r.language);
  showPageTexts();
  showOnline();
  window.dispatchEvent(new CustomEvent('tally-language')); // texts kept from the main process are asked for again
  render(true);
  const chosen = $('[data-seg="language"].on');
  if (chosen) chosen.focus({ preventScroll: true });
}

// Marks the chosen option of a .seg.
function pick(button) {
  button.parentElement.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b === button); b.setAttribute('aria-pressed', String(b === button)); });
}

function showPin() {
  $('#btnPin').classList.toggle('on', !!state.settings.alwaysOnTop);
  $('#btnPin').setAttribute('aria-pressed', String(!!state.settings.alwaysOnTop));
}
const showPets = () => document.documentElement.classList.toggle('no-pets', state.settings.mascot === false);

// How many people have Tally open. Nothing is shown while the number is not known.
function showOnline() {
  const n = state.settings.showOnline ? state.onlineCount : null;
  $('#onlinePill').hidden = n == null;
  if (n != null) $('#onlineText').textContent = trn(n, '{n} person online', '{n} people online');
}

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
  showPin();
  if (state.view === 'settings') renderSettings();
};
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'r') { e.preventDefault(); $('#btnRefreshAll').click(); }
  if (closeAsk) { if (e.key === 'Escape') closeAsk(false); return; }
  if (e.key === 'Escape' && !$('#modal').hidden) { dismissModal(); return; }
  if (e.key === 'Enter' && !$('#modal').hidden) {
    const g = $('#fgo');
    // Enter on a focused button, such as Cancel, presses that button.
    if (g && !g.disabled && !e.target.closest('button')) { e.preventDefault(); g.click(); }
  }
});

tally.onOnline((count) => { state.onlineCount = count; showOnline(); });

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
  showPageTexts();
  const s = await tally.getState();
  Object.assign(state, s);
  showPin();
  showPets();
  showOnline();
  render(true);
  setInterval(tick, 1000);
  setInterval(() => { if (state.view === 'sessions' && !document.hidden) loadSessions(); }, 5000);
})();
