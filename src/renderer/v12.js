'use strict';
/* global state, sess, E, tipHtml, tipAttr, setHTML, render, acc, avatar, bar, toast, Fmt, tally, ICONS, switchHtml, flip, pick, nameSwitches */
// Window side of the v1.2 features. Loaded after app.js: it wraps a few of its views
// (cards, account page, settings, the launch and session dialogs) and adds its own panels,
// so app.js stays almost untouched.

(function v12() {
  const X = tally.x;
  let xs = null; // v1.2 state from the main process
  let sessionFolder = null; // folder of the chat whose "Continue" dialog is being built

  // ---------- formatting ----------
  const money = (n) => {
    if (n == null) return '–';
    if (n >= 1000) return I18N.money(n / 1000, n >= 1e4 ? 0 : 1, 'K');
    return I18N.money(n, n >= 100 ? 0 : 2);
  };
  const clock = I18N.time;
  const dayClock = (ms) => {
    const d = new Date(ms);
    const today = new Date();
    const sameDay = d.toDateString() === today.toDateString();
    return sameDay ? clock(ms) : I18N.dayTime(ms);
  };
  const pricesOf = () => I18N.day(xs.pricesAsOf, { year: 'numeric', month: 'short', day: 'numeric' });
  const mb = (n) => I18N.number(n / 1048576);
  const base = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;
  const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();
  const data = (id) => (xs && xs.accounts && xs.accounts[id]) || {};

  // The account assigned to a folder or its closest assigned parent.
  function projectFor(folder) {
    if (!xs || !folder) return null;
    const f = norm(folder);
    let best = null;
    for (const p of xs.projects) {
      const k = norm(p.path);
      if ((f === k || f.startsWith(k + '\\') || f.startsWith(k + '/')) && (!best || k.length > norm(best.path).length)) best = p;
    }
    return best;
  }

  // ---------- pace forecast + cost on the cards ----------
  function paceText(f, kind) {
    if (!f || f.already || !f.beforeReset) return '';
    const at = { pct: f.target, time: dayClock(f.eta) };
    return kind === 'session' ? tr('Session {pct}% by {time}', at) : tr('Weekly {pct}% by {time}', at);
  }

  function paceTip(f, kind) {
    const name = kind === 'session' ? tr('Current session') : tr('Weekly limit');
    return tipHtml(tr('At this pace · {limit}', { limit: E(name) }), [
      ['', tr('Reaches {pct}%', { pct: f.target }), E(dayClock(f.eta))],
      ['', tr('Pace'), tr('{pct}% per hour', { pct: I18N.number(f.perHour, 1) })],
    ], tr('Estimated from the readings of the last hours. It changes as your pace changes.'));
  }

  function cardStrip(a) {
    const d = data(a.id);
    const parts = [];
    for (const kind of ['session', 'weekly']) {
      const f = d.forecast && d.forecast[kind];
      const text = paceText(f, kind);
      if (text) parts.push(`<span class="v12-pace ${kind}" ${tipAttr(paceTip(f, kind))}>${ICONS.clock}${E(text)}</span>`);
    }
    if (d.cost && d.cost.week > 0) {
      const tip = tipHtml(tr('API-equivalent cost'), [
        ['', tr('This session'), money(d.cost.session)],
        ['', tr('Today'), money(d.cost.today)],
        ['', tr('This week'), money(d.cost.week)],
      ], tr('What these tokens would cost on the Anthropic API (prices of {date}). Your plan is not billed per token.', { date: pricesOf() }) + (d.cost.shared ? ` ${tr('Shared history: tokens of all linked accounts.')}` : ''));
      parts.push(`<span class="v12-cost" ${tipAttr(tip)}>≈ ${money(d.cost.week)} <small>${tr('API-eq. this week')}</small></span>`);
    }
    const sw = xs && xs.modelSwitch && xs.modelSwitch[a.id];
    if (sw && sw.state && sw.state.active) {
      parts.push(`<span class="v12-switch" ${tipAttr(tipHtml(tr('Model switch'), [], tr('New sessions of this account use Sonnet until the weekly reset ({limit} passed {pct}%).', { limit: E(I18N.limit(sw.state.limitLabel) || tr('weekly limit')), pct: sw.threshold })))}>${tr('Sonnet mode')}</span>`);
    }
    return parts.length ? `<div class="v12-strip">${parts.join('')}</div>` : '';
  }


  const origCard = window.card;
  window.card = function cardV12(a) {
    const html = origCard(a);
    if (!xs) return html;
    const strip = cardStrip(a);
    return strip ? html.replace('<div class="card-foot">', (foot) => strip + foot) : html; // a function: "$" is special in a text
  };

  // ---------- account page panel ----------
  const WEEKLY = '#A9BAB0'; // chalk: the account's colour is for the session

  function historyChart(a, points) {
    if (!points || !points.some((p) => p.s != null || p.w != null)) {
      return `<div class="hint" style="margin:0">${tr('No readings yet. Tally records each limit check from now on.')}</div>`;
    }
    const W = 840;
    const H = 150;
    const n = points.length;
    const x = (i) => ((i + 0.5) / n) * W;
    const y = (v) => H - 8 - 2 * Math.round(((Math.min(100, v) / 100) * (H - 16)) / 2); // on the 2 px grid
    // Each reading is a level step: it holds for its two hours and then jumps to the next one.
    const line = (key) => {
      let d = '';
      let pen = false;
      points.forEach((p, i) => {
        if (p[key] == null) { pen = false; return; }
        d += (pen ? 'V' : `M${((i / n) * W).toFixed(1)} `) + y(p[key]) + 'H' + (((i + 1) / n) * W).toFixed(1);
        pen = true;
      });
      return d;
    };
    const grid = [25, 50, 75].map((v) => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="v12-grid"/>`).join('');
    const step = (points[1] ? points[1].t - points[0].t : 0) || 1;
    const hits = points.map((p, i) => {
      const tip = tipHtml(`${E(dayClock(p.t))} – ${E(clock(p.t + step))}`, [
        [a.color, tr('Session (max)'), p.s == null ? '–' : Fmt.pct(p.s) + '%'],
        [WEEKLY, tr('Weekly (max)'), p.w == null ? '–' : Fmt.pct(p.w) + '%'],
      ]);
      const top = p.s != null ? y(p.s) : p.w != null ? y(p.w) : null;
      return `<div ${tipAttr(tip)} style="--y:${top == null ? -99 : (top / H) * 100}%"><i></i></div>`;
    }).join('');
    const days = [];
    for (let i = 0; i < n; i += 12) days.push(`<span style="left:${(x(i) / W) * 100}%">${E(I18N.date(points[i].t, { weekday: 'short' }))}</span>`);
    return `<div class="v12-chart" style="--c:${a.color}">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" shape-rendering="crispEdges">${grid}
        <path d="${line('w')}" class="v12-line weekly"/>
        <path d="${line('s')}" class="v12-line session" stroke="${a.color}"/>
      </svg><div class="v12-hits">${hits}</div><div class="v12-days">${days.join('')}</div></div>
      <div class="legend"><span><i style="background:${a.color}"></i>${tr('Session')}</span><span><i style="background:${WEEKLY}"></i>${tr('Weekly')}</span><span>${tr('Highest reading every 2 hours · last 7 days')}</span></div>`;
  }

  function detailPanel(a) {
    const d = data(a.id);
    const sw = (xs.modelSwitch && xs.modelSwitch[a.id]) || { enabled: false, threshold: 85 };
    const pace = ['session', 'weekly'].map((kind) => {
      const f = d.forecast && d.forecast[kind];
      const name = kind === 'session' ? tr('Current session') : tr('Weekly');
      let text = tr('Not enough readings yet');
      if (f && f.already) text = tr('Already past {pct}%', { pct: f.target });
      else if (f && !f.beforeReset) text = tr("Won't reach {pct}% before it resets", { pct: f.target });
      else if (f) text = `${tr('Reaches {pct}% around {time} · {pace}%/h', { pct: f.target, time: `<b>${E(dayClock(f.eta))}</b>`, pace: I18N.number(f.perHour, 1) })}`;
      return `<div class="v12-row"><span>${name}</span><span>${text}</span></div>`;
    }).join('');
    const c = d.cost;
    const cost = c ? `<div class="v12-costs">
        <div><small>${tr('This session')}</small><b class="num">${money(c.session)}</b></div>
        <div><small>${tr('Today')}</small><b class="num">${money(c.today)}</b></div>
        <div><small>${tr('This week')}</small><b class="num">${money(c.week)}</b></div>
      </div><div class="hint" style="margin:8px 0 0">${tr('What these tokens would cost on the Anthropic API, at prices of {date}. Your subscription is not billed per token.', { date: pricesOf() })}${c.shared ? ` ${tr('Shared history: tokens of all linked accounts.')}` : ''}</div>`
      : `<div class="hint" style="margin:0">${tr('Reading local activity…')}</div>`;
    const st = sw.state;
    const switchStatus = st && st.active
      ? `<div class="v12-note on">${tr('On Sonnet since {time}: {limit} passed {pct}%. Back to {model} after the weekly reset.', { time: E(dayClock(st.since)), limit: E(I18N.limit(st.limitLabel) || tr('weekly limit')), pct: sw.threshold, model: E(st.previousModel || tr('the default model')) })}</div>`
      : '';
    const err = d.switchError ? `<div class="v12-note err">${E(d.switchError)}</div>` : '';
    const folders = xs.projects.filter((p) => p.accountId === a.id);
    return `
      <div class="panel"><h3>${tr('Pace forecast <span>at the current pace, to your {pct}% alert level</span>', { pct: Number(state.settings.warnAt) || 80 })}</h3>${pace}</div>
      <div class="panel"><h3>${tr('API-equivalent cost')}</h3>${cost}</div>
      <div class="panel"><h3>${tr('Limits history')}</h3>${historyChart(a, d.history)}</div>
      <div class="panel"><h3>${tr('Model switch <span>this account only</span>')}</h3>
        <div class="set-row"><div class="l"><b>${tr('Use Sonnet when the top model runs low')}</b><span>${tr("When this account's weekly limit for Opus (or all models, if there is no Opus limit) passes the threshold, new sessions of this account default to Sonnet until the weekly reset. Only this account's settings.json is changed, and it is backed up first.")}</span></div>
          ${switchHtml(sw.enabled, `data-v12="switch-toggle" data-id="${a.id}" aria-label="${tr('Use Sonnet when the top model runs low')}"`)}</div>
        <div class="set-row"><div class="l"><b>${tr('Threshold')}</b></div><div class="seg">${[75, 85, 95].map((v) => `<button class="${sw.threshold === v ? 'on' : ''}" data-v12="switch-threshold" data-id="${a.id}" data-val="${v}">${v}%</button>`).join('')}</div></div>
        ${switchStatus}${err}
      </div>
      <div class="panel"><h3>${tr('Project folders <span>open with this account by default</span>')}</h3>
        ${folders.map((p) => `<div class="v12-proj"><span class="path">${E(p.path)}</span><button class="btn" data-v12="project-open" data-path="${E(p.path)}">${ICONS.terminal}${tr('Open')}</button><button class="icon-btn" title="${tr('Remove')}" aria-label="${tr('Remove this folder')}" data-v12="project-remove" data-path="${E(p.path)}">${ICONS.x}</button></div>`).join('') || `<div class="hint" style="margin:0 0 10px">${tr('No folders yet.')}</div>`}
        <button class="btn" data-v12="project-add" data-id="${a.id}">${ICONS.folder}${tr('Assign a folder…')}</button>
      </div>`;
  }

  const origDetail = window.renderDetail;
  window.renderDetail = function renderDetailV12(full) {
    origDetail(full);
    if (!xs || state.view !== 'detail') return;
    const a = acc(state.detailId);
    const stats = document.getElementById('detailStats');
    if (!a || !stats) return;
    // Kept inside #detailStats (left column). app.js only replaces that container when its
    // own markup changes; the panel is then simply added again.
    let panel = document.getElementById('v12Detail');
    if (!panel || !stats.contains(panel)) {
      panel = document.createElement('div');
      panel.id = 'v12Detail';
      stats.appendChild(panel);
    }
    setHTML(panel, detailPanel(a));
  };

  // ---------- settings ----------
  function updateStatus() {
    const u = xs.update;
    const map = {
      idle: '', checking: tr('Checking…'), current: tr('You have the latest version ({version}).', { version: E(xs.version) }),
      available: tr('Tally {version} is available.', { version: E(u.version) }), downloading: tr('Downloading…'), installing: tr('Starting the installer…'),
      ready: tr('Saved next to your Tally.exe: {path}', { path: E(u.path || '') }), error: E(u.error || tr('Could not check for updates.')),
    };
    return map[u.status] || '';
  }

  function projectRows() {
    if (!xs.projects.length) return `<div class="hint" style="margin:0 0 10px">${tr('No project folders yet.')}</div>`;
    return xs.projects.map((p) => {
      const owner = acc(p.accountId);
      return `<div class="v12-proj"><span class="path">${E(p.path)}</span>
        <select class="input v12-select" data-v12="project-account" data-path="${E(p.path)}">${state.accounts.map((a) => `<option value="${a.id}" ${owner && owner.id === a.id ? 'selected' : ''}>${E(a.label)}</option>`).join('')}</select>
        <button class="icon-btn" title="${tr('Remove')}" aria-label="${tr('Remove this folder')}" data-v12="project-remove" data-path="${E(p.path)}">${ICONS.x}</button></div>`;
    }).join('');
  }

  function settingsPanels() {
    const s = xs.settings;
    const toggle = (key) => switchHtml(s[key], `data-v12="setting-toggle" data-key="${key}"`);
    return `
      <div class="panel settings" id="v12Settings">
        <h3>${tr('Updates')}</h3>
        <div class="set-row"><div class="l"><b>${tr('Check for updates')}</b><span>${tr('Looks for a new Tally release on GitHub at start and every 6 hours. Nothing is installed without your click, and every download is checked against its published SHA-256.')}</span></div>${toggle('autoUpdate')}</div>
        <div class="set-row"><div class="l"><b>${tr('Version {version}', { version: E(xs.version) })}</b><span id="v12UpdStatus">${updateStatus()}</span></div><button class="btn" data-v12="update-check">${tr('Check now')}</button></div>
      </div>
      <div class="panel settings">
        <h3>${tr('Phone alerts')}</h3>
        <div class="set-row"><div class="l"><b>${tr('Pace warnings')}</b><span>${tr('Warn before a limit reaches your alert level at the current pace (45 min ahead for the session, a day ahead for the week).')}</span></div>${toggle('forecastAlerts')}</div>
        <div class="field"><label>${tr('Telegram bot token')} ${s.telegramConfigured ? `· ${tr('saved##key')}` : ''}</label><div class="row-inline"><input class="input" id="v12TgToken" type="password" autocomplete="off" placeholder="${s.telegramConfigured ? tr('••••••••  (saved, encrypted)') : '123456:ABC…'}"/><button class="btn" data-v12="secret-save" data-name="telegramToken" data-input="v12TgToken">${tr('Save')}</button>${s.telegramConfigured ? `<button class="btn" data-v12="secret-clear" data-name="telegramToken">${tr('Remove')}</button>` : ''}</div></div>
        <div class="field"><label>${tr('Telegram chat id')}</label><div class="row-inline"><input class="input" id="v12TgChat" value="${E(s.telegramChatId)}" placeholder="${tr('e.g. 123456789')}"/><button class="btn" data-v12="chat-save">${tr('Save')}</button></div></div>
        <div class="field"><label>${tr('Discord webhook URL')} ${s.discordConfigured ? `· ${tr('saved##key')}` : ''}</label><div class="row-inline"><input class="input" id="v12Discord" type="password" autocomplete="off" placeholder="${s.discordConfigured ? tr('••••••••  (saved, encrypted)') : 'https://discord.com/api/webhooks/…'}"/><button class="btn" data-v12="secret-save" data-name="discordWebhook" data-input="v12Discord">${tr('Save')}</button>${s.discordConfigured ? `<button class="btn" data-v12="secret-clear" data-name="discordWebhook">${tr('Remove')}</button>` : ''}</div></div>
        <div class="set-row"><div class="l"><b>${tr('Send a test')}</b><span>${s.encryption ? tr('Tokens are stored encrypted with Windows (DPAPI) and only used to send alerts.') : tr('Secure storage is not available, so tokens cannot be saved on this computer.')}</span></div><button class="btn" data-v12="phone-test">${tr('Send test')}</button></div>
      </div>
      <div class="panel settings">
        <h3>${tr('Quick switch')}</h3>
        <div class="set-row"><div class="l"><b>${tr('Global shortcut')}</b><span>${tr('Opens a quick list of your projects and accounts from anywhere. The tray menu also has "Open Claude Code with…". You always pick the account.')}</span><span class="v12-err" id="v12ShortcutErr">${E(xs.shortcutError || '')}</span></div>
          <div class="seg">${[['', tr('Off##shortcut')], ['CommandOrControl+Alt+T', 'Ctrl+Alt+T'], ['CommandOrControl+Shift+Space', tr('Ctrl+Shift+Space')]].map(([v, l]) => `<button class="${s.quickShortcut === v ? 'on' : ''}" data-v12="shortcut" data-val="${v}">${l}</button>`).join('')}</div></div>
        <h3 style="margin-top:14px">${tr('Project accounts <span>a folder opens with its account by default</span>')}</h3>
        <div id="v12Projects">${projectRows()}</div>
        <button class="btn" data-v12="project-add">${ICONS.folder}${tr('Add a folder…')}</button>
      </div>`;
  }

  const origSettings = window.renderSettings;
  window.renderSettings = function renderSettingsV12(box = document.getElementById('main')) {
    origSettings(box);
    if (!xs) return;
    box.insertAdjacentHTML('beforeend', settingsPanels());
    nameSwitches(box);
  };

  // Settings inputs are not redrawn on updates (so typing is never lost); only status parts are.
  function refreshSettingsStatus() {
    const st = document.getElementById('v12UpdStatus');
    if (st) st.innerHTML = updateStatus();
    const se = document.getElementById('v12ShortcutErr');
    if (se) se.textContent = xs.shortcutError || '';
    const pr = document.getElementById('v12Projects');
    if (pr) setHTML(pr, projectRows());
  }

  // ---------- update banner ----------
  const banner = document.createElement('div');
  banner.className = 'v12-banner';
  banner.hidden = true;
  document.body.appendChild(banner);

  // What the X puts away: the news of a version, or the note that it is ready. Never a download under way.
  function noticeKey(u) {
    return u.status === 'available' ? u.version : u.status === 'ready' ? `${u.version} ready` : '';
  }

  function drawBanner() {
    const u = xs && xs.update;
    const show = u && ['available', 'downloading', 'installing', 'ready'].includes(u.status) && localStorage.getItem('tally.updateDismissed') !== noticeKey(u);
    banner.hidden = !show;
    if (!show) return;
    const closeBtn = (label) => `<button class="icon-btn v12-x" title="${label}" aria-label="${label}" data-v12="update-dismiss">${ICONS.x}</button>`;
    let body = '';
    if (u.status === 'available') {
      body = `<b>${tr('Tally {version} is available', { version: E(u.version) })}</b><span>${u.portable ? tr('Downloads the new Tally.exe next to the current one.') : tr('Downloads the installer, checks it and installs it.')}</span>
        <div class="v12-actions"><button class="btn primary" data-v12="update-install">${u.portable ? tr('Download {version}', { version: E(u.version) }) : tr('Update to {version}', { version: E(u.version) })}</button><button class="btn" data-v12="update-notes">${tr("What's new")}</button></div>${closeBtn(tr('Later'))}`;
    } else if (u.status === 'downloading') {
      const pct = u.size ? Math.min(100, (u.progress / u.size) * 100) : 0;
      body = `<b>${tr('Downloading Tally {version}…', { version: E(u.version) })}</b>${bar(pct, 'var(--accent)')}<span>${u.size ? tr('{done} of {total} MB', { done: mb(u.progress), total: mb(u.size) }) : mb(u.progress) + ' MB'}</span>`;
    } else if (u.status === 'installing') {
      body = `<b>${tr('Starting the installer…')}</b><span>${tr('Tally closes now and the installer opens.')}</span>`;
    } else if (u.status === 'ready') {
      body = `<b>${tr('Tally {version} is ready', { version: E(u.version) })}</b><span>${tr('Saved and verified as {file}. Quit Tally and open the new file.', { file: E(base(u.path || '')) })}</span>${closeBtn(tr('Close'))}`;
    }
    setHTML(banner, `<tally-pet pose="peek" state="${u.status === 'downloading' ? 'pack' : u.status === 'ready' ? 'done' : 'wave'}"></tally-pet>${body}`);
  }

  // ---------- launch + session dialogs: pre-select the project's account / folder ----------
  const origLaunch = window.openLaunchModal;
  window.openLaunchModal = async function openLaunchModalV12(id) {
    await origLaunch(id);
    const a = acc(id);
    if (!xs || !a || a.workDir) return; // an explicit default folder wins
    const mine = xs.projects.filter((p) => p.accountId === id).map((p) => norm(p.path));
    if (!mine.length) return;
    const row = [...document.querySelectorAll('#flist .folder-row')].find((r) => mine.includes(norm(r.dataset.path)));
    if (row && !row.classList.contains('on')) row.click();
  };

  const origByHeadroom = Fmt.byHeadroom.bind(Fmt);
  Fmt.byHeadroom = function byHeadroomV12(accounts) {
    const sorted = origByHeadroom(accounts);
    const p = projectFor(sessionFolder);
    if (!p) return sorted;
    const i = sorted.findIndex((a) => a.id === p.accountId && a.status !== 'signed_out');
    if (i > 0) sorted.unshift(sorted.splice(i, 1)[0]);
    return sorted;
  };

  const origSessionModal = window.openSessionModal;
  window.openSessionModal = function openSessionModalV12(id) {
    const s = (sess.list || []).find((x) => x.id === id);
    sessionFolder = s ? s.folder : null;
    try { return origSessionModal(id); } finally { sessionFolder = null; }
  };

  // ---------- quick switch palette ----------
  function openQuick() {
    const m = document.getElementById('modal');
    if (!m.hidden || document.querySelector('.ask-backdrop')) return; // the shortcut never takes the place of an open dialog
    const projects = (xs ? xs.projects : []).filter((p) => acc(p.accountId));
    m.innerHTML = `<div class="modal"><h2>${tr('Quick switch')}</h2><p>${tr('Open Claude Code with the account you choose.')}</p>
      ${projects.length ? `<div class="side-label">${tr('Projects')}</div>` : ''}
      ${projects.length ? '<div class="folder-list">' : ''}${projects.map((p) => {
        const a = acc(p.accountId);
        return `<div class="v12-quick-row">${avatar(a, 28)}<span class="fm"><b>${E(base(p.path))}</b><span class="path">${E(p.path)} · ${E(a.label)}</span></span>
          <button class="btn" data-v12="quick-project" data-path="${E(p.path)}" data-mode="new">${tr('New##chat')}</button><button class="btn" data-v12="quick-project" data-path="${E(p.path)}" data-mode="continue">${tr('Continue')}</button></div>`;
      }).join('')}${projects.length ? '</div>' : ''}
      <div class="side-label">${tr('Accounts')}</div>
      <div class="folder-list">${state.accounts.map((a) => `<button class="folder-row" data-v12="quick-account" data-id="${a.id}">${avatar(a, 28)}<span class="fm"><b>${E(a.label)}</b><span>${E(a.profile && a.profile.plan ? a.profile.plan.name : '')}</span></span></button>`).join('')}</div>
      <div class="modal-actions"><button class="btn" data-v12="quick-close">${tr('Close')}</button></div></div>`;
    m.hidden = false;
    m.onclick = (e) => { if (e.target === m) closeModal(); };
  }

  function closeModal() {
    const m = document.getElementById('modal');
    m.hidden = true;
    m.innerHTML = '';
    m.onclick = null;
  }

  // ---------- events ----------
  async function apply(res, okMsg) {
    if (res && res.ok === false) { toast(res.error || tr('Something went wrong'), 5000); return false; }
    if (okMsg) toast(okMsg);
    return true;
  }

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-v12]');
    if (!el) return;
    e.stopPropagation();
    const { v12: what, id, key, val, name } = el.dataset;
    const pathOf = el.dataset.path;
    switch (what) {
      case 'setting-toggle': xs = await X.invoke('settings', { [key]: !xs.settings[key] }); flip(el, xs.settings[key]); break;
      case 'shortcut': xs = await X.invoke('settings', { quickShortcut: val }); pick(el); refreshSettingsStatus(); break;
      case 'chat-save': xs = await X.invoke('settings', { telegramChatId: document.getElementById('v12TgChat').value }); toast(tr('Chat id saved')); break;
      case 'secret-save': {
        const input = document.getElementById(el.dataset.input);
        if (!input.value.trim()) { input.focus(); break; }
        const r = await X.invoke('secret', { name, value: input.value });
        if (await apply(r, tr('Saved, encrypted'))) { xs = r.state; render(true); }
        break;
      }
      case 'secret-clear': { const r = await X.invoke('secret', { name, value: '' }); if (await apply(r, tr('Removed'))) { xs = r.state; render(true); } break; }
      case 'phone-test': {
        const res = await X.invoke('test-phone');
        toast(res.map((r) => (r.ok ? tr('{channel}: sent', { channel: r.channel }) : r.error)).join(' · '), 6000);
        break;
      }
      case 'update-check': xs = await X.invoke('update-check'); refreshSettingsStatus(); drawBanner(); break;
      case 'update-install': await apply(await X.invoke('update-install')); break;
      case 'update-notes': X.invoke('update-notes'); break;
      case 'update-dismiss': localStorage.setItem('tally.updateDismissed', noticeKey(xs.update)); banner.hidden = true; break;
      case 'switch-toggle': {
        const cur = xs.modelSwitch[id] || {};
        const r = await X.invoke('switch-config', { accountId: id, enabled: !cur.enabled, threshold: cur.threshold || 85 });
        if (r.ok) { xs = r.state; render(false); toast(!cur.enabled ? tr('Model switch on for this account') : tr('Model switch off')); }
        break;
      }
      case 'switch-threshold': {
        const cur = xs.modelSwitch[id] || {};
        const r = await X.invoke('switch-config', { accountId: id, enabled: !!cur.enabled, threshold: Number(val) });
        if (r.ok) { xs = r.state; render(false); }
        break;
      }
      case 'project-add': {
        const folder = await X.invoke('project-pick');
        if (!folder) break;
        const accountId = id || (state.accounts[0] && state.accounts[0].id);
        const r = await X.invoke('project-set', { folder, accountId });
        if (await apply(r, tr('{folder} opens with {account}', { folder: base(folder), account: acc(accountId) ? acc(accountId).label : tr('that account') }))) { xs = r.state; render(false); refreshSettingsStatus(); }
        break;
      }
      case 'project-remove': { const r = await X.invoke('project-set', { folder: pathOf, accountId: null }); if (r.ok) { xs = r.state; render(false); refreshSettingsStatus(); } break; }
      case 'project-open': await apply(await X.invoke('open-project', { folder: pathOf, mode: 'new' }), tr('Opening Claude Code…')); break;
      case 'quick-project': { const r = await X.invoke('open-project', { folder: pathOf, mode: el.dataset.mode }); if (await apply(r, tr('Opening Claude Code…'))) closeModal(); break; }
      case 'quick-account': closeModal(); window.openLaunchModal(id); break;
      case 'quick-close': closeModal(); break;
    }
  }, true);

  document.addEventListener('change', async (e) => {
    const el = e.target.closest('[data-v12="project-account"]');
    if (!el) return;
    const r = await X.invoke('project-set', { folder: el.dataset.path, accountId: el.value });
    if (r.ok) { xs = r.state; toast(tr('Saved')); }
  });

  // ---------- wiring ----------
  function onState(s) {
    xs = s;
    drawBanner();
    if (document.hidden) return;
    if (state.view === 'settings') refreshSettingsStatus();
    else render(false);
  }

  X.on('state', onState);
  X.on('open-launch', (id) => window.openLaunchModal(id));
  X.on('quick', () => openQuick());
  X.invoke('get').then((s) => {
    onState(s);
    if (state.view === 'settings') render(true);
  });
})();
