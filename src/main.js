'use strict';

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, dialog, shell, clipboard, globalShortcut, safeStorage, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const logo = require('./core/logo');
const { Presence } = require('./core/discord');
const { Online } = require('./core/online');
const { duration } = require('./core/duration');
const I18N = require('./core/i18n');
const { spawn } = require('child_process');
const { Store, motionSwitch, clampInterval, isDefaultDir, newManagedDir, DEFAULT_DIR } = require('./core/store');
const sharing = require('./core/sharing');
const sessions = require('./core/sessions');
const { LocalUsage } = require('./core/localUsage');
const { AccountMonitor } = require('./core/monitor');
const { watchAlerts } = require('./core/alerts');
const { INSTALLED, DEVELOPMENT, shortcutTarget, developmentShortcut } = require('./core/shortcut');
const api = require('./core/api');
const projects = require('./core/projects');
const aiHub = require('./hub');
const { loginItem, needsRegistering } = require('./core/loginItem');
const { createV12 } = require('./v12');
const { registerV13 } = require('./features/v13');
const { registerChat } = require('./chat-main');

const { tr } = I18N;
I18N.add('es', require('./i18n/es'));

const captureArg = process.argv.find((a) => a.startsWith('--capture='));
const CAPTURE = captureArg ? captureArg.slice('--capture='.length) : null;

const gotLock = !!CAPTURE || app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', () => showWindow());

// A development run is another app for Windows, so it never takes the logo, the notifications or the
// "launch at sign-in" entry of the installed one (core/shortcut.js).
const { appUserModelId, toastActivatorClsid } = app.isPackaged ? INSTALLED : DEVELOPMENT;
app.setAppUserModelId(appUserModelId);
app.setToastActivatorCLSID(toastActivatorClsid); // else Windows gets a new one on every start
// Isolated profile for testing; never set in normal use.
if (process.env.TALLY_USER_DATA) app.setPath('userData', process.env.TALLY_USER_DATA);
const motion = motionSwitch(app.getPath('userData'));
if (motion) app.commandLine.appendSwitch(motion);
app.commandLine.appendSwitch('disable-lcd-text'); // ClearType leaves coloured edges on the pixel fonts

// Lets the chat page play video files (served in chat-main.js).
protocol.registerSchemesAsPrivileged([{ scheme: 'tally-media', privileges: { standard: true, secure: true, stream: true } }]);

let win = null;
let tray = null;
let store = null;
let quitting = false;
let v12 = null;
let discord = null;
let online = null; // how many people have Tally open
let chatEngine = null; // chats inside Tally (src/chat-main.js) // v1.2 features (src/v12.js)
let v13 = null; // v1.3 features: Claude Code integration, sync, library, hand-off
const monitors = new Map();
const notified = new Map(); // limitKey -> highest level notified

// ---------- icons (drawn procedurally so the app ships without binary assets) ----------
function logoIcon(size, meter) {
  const px = logo.render(size, meter);
  // Electron takes BGRA; every pixel of the logo is either solid or empty
  for (let i = 0; i < px.length; i += 4) [px[i], px[i + 2]] = [px[i + 2], px[i]];
  return nativeImage.createFromBitmap(px, { width: size, height: size });
}

// The tray and the limit alerts use the logo as a meter: one stroke for every 20%.
const meterIcon = (size, pct) => logoIcon(size, pct == null ? null : { pct, color: levelColor(pct) });

function levelColor(pct) {
  if (pct >= 90) return '#F2605A';
  if (pct >= 75) return '#F59A3D';
  return '#7FD18B';
}

// ---------- window ----------
function createWindow() {
  const s = store.settings;
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: '#0E1614',
    title: 'Tally',
    icon: logoIcon(256),
    alwaysOnTop: !!s.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (CAPTURE) win.showInactive();
    else if (!process.argv.includes('--hidden')) win.show();
  });
  win.on('close', (e) => {
    if (!quitting && store.settings.closeToTray && !CAPTURE) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('maximize', () => send('window:state', { maximized: true }));
  win.on('unmaximize', () => send('window:state', { maximized: false }));
  win.on('focus', () => { if (chatEngine) chatEngine.looked(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  if (CAPTURE) {
    win.webContents.once('did-finish-load', () => {
      if (process.env.TALLY_CAPTURE_JS) setTimeout(() => win.webContents.executeJavaScript(process.env.TALLY_CAPTURE_JS).catch(() => {}), Number(process.env.TALLY_CAPTURE_DELAY || 9000) - 1500);
      if (process.env.TALLY_CAPTURE_HOVER) {
        setTimeout(async () => {
          const sel = JSON.stringify(process.env.TALLY_CAPTURE_HOVER);
          const pt = await win.webContents.executeJavaScript(`(() => { const el = document.querySelector(${sel}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height * 0.7)]; })()`).catch(() => null);
          if (!pt) return;
          await new Promise((r) => setTimeout(r, 400)); // let the scroll settle before hit-testing
          const p2 = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector(${sel}).getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height * 0.7)]; })()`).catch(() => pt);
          for (const dx of [-3, 0]) win.webContents.sendInputEvent({ type: 'mouseMove', x: p2[0] + dx, y: p2[1] });
        }, Number(process.env.TALLY_CAPTURE_DELAY || 9000) - 1100);
      }
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(CAPTURE, img.toPNG());
        quitting = true;
        app.exit(0);
      }, Number(process.env.TALLY_CAPTURE_DELAY || 9000));
    });
  }
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- state broadcast ----------
let broadcastTimer = null;
function snapshotAll() {
  return store.accounts.map((a) => monitors.get(a.id)).filter(Boolean).map((m) => m.snapshot());
}

// Coalesces bursts of changes and skips sending when nothing changed, so the window
// only re-renders for real updates.
let lastSent = '';
function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const accounts = snapshotAll();
    const json = JSON.stringify(accounts);
    if (json === lastSent) return;
    lastSent = json;
    send('state', { accounts });
    updateTray(accounts);
    if (v13) v13.onState(accounts);
  }, 250);
}

function fullState() {
  return {
    accounts: snapshotAll(),
    settings: store.settings,
    version: app.getVersion(),
    platform: process.platform,
    hub: DEFAULT_DIR,
    discord: discord.available,
    online: online.available,
    onlineCount: online.count,
  };
}

// ---------- language ----------
// What is made here and stays on screen (the tray) is written again in the new one.
function useLanguage() {
  I18N.use(I18N.pick(store.settings.language, app.getPreferredSystemLanguages()));
  updateTray(snapshotAll());
  for (const m of monitors.values()) if (m.error) m.poll(); // to write its error in the new language
}

// ---------- tray ----------
function updateTray(accounts) {
  if (!tray) return;
  let max = null;
  const lines = ['Tally'];
  for (const a of accounts) {
    const s = a.usage && a.usage.session ? Math.round(a.usage.session.percent) : null;
    const w = a.usage && a.usage.weekly ? Math.round(a.usage.weekly.percent) : null;
    const old = a.status === 'signed_out' || a.status === 'expired'; // its data says nothing about now
    if (s != null && !old) max = Math.max(max || 0, s);
    if (w != null && !old) max = Math.max(max || 0, w);
    const other = { loading: tr('loading'), signed_out: tr('signed out'), expired: tr('expired'), error: tr('error') };
    lines.push(`${a.label}: ${other[a.status] || tr('S {session}% · W {week}%', { session: s ?? '–', week: w ?? '–' })}`);
  }
  const tip = lines.join('\n').slice(0, 127);
  if (tip !== trayState.tip) { trayState.tip = tip; tray.setToolTip(tip); }
  if (max !== trayState.icon) { trayState.icon = max; tray.setImage(meterIcon(32, max)); }
  if (v12 && v12.trayKey() !== trayState.menu) { trayState.menu = v12.trayKey(); tray.setContextMenu(buildTrayMenu()); }
}
const trayState = { tip: '', icon: '', menu: '' }; // only touch the shell when the tray really changes

function createTray() {
  tray = new Tray(meterIcon(32, null));
  tray.setToolTip('Tally');
  tray.on('click', () => (win.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  tray.setContextMenu(buildTrayMenu());
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: tr('Open Tally'), click: showWindow },
    ...(v12 ? v12.trayItems() : []),
    { label: tr('Refresh all'), click: () => refreshAll() },
    { type: 'separator' },
    { label: tr('Quit'), click: () => { quitting = true; app.quit(); } },
  ]);
}

// ---------- notifications ----------
// buttons: their labels. stay: on screen until it is answered.
const toasts = new Set(); // one that is not kept is collected, and a click on it does nothing
function showToast({ title, body, icon = logoIcon(256), buttons = [], stay = false, onClick = showWindow, onButton }) {
  if (!Notification.isSupported()) return null;
  const n = new Notification({ title, body, icon, timeoutType: stay ? 'never' : 'default', actions: buttons.map((text) => ({ type: 'button', text })) });
  const close = () => { toasts.delete(n); n.close(); };
  toasts.add(n);
  if (toasts.size > 30) toasts.delete(toasts.values().next().value);
  n.on('click', () => { toasts.delete(n); onClick(); });
  n.on('action', (e) => { toasts.delete(n); if (onButton) onButton(e.actionIndex); });
  n.show();
  setTimeout(fixShortcuts, 5000); // Electron writes its own a moment later, in the background
  return { close };
}

function fixShortcuts() {
  if (process.platform !== 'win32') return;
  const fix = (name, change) => {
    try {
      const file = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', name);
      const details = fs.existsSync(file) && change(shell.readShortcutLink(file));
      if (details) shell.writeShortcutLink(file, 'update', details);
    } catch (e) {
      console.error('shortcut not updated', name, e);
    }
  };
  if (app.isPackaged) {
    fix('Tally.lnk', (link) => {
      const target = shortcutTarget(link.target);
      return target && { target, cwd: path.dirname(target), icon: target, iconIndex: 0, appUserModelId };
    });
  }
  // The logo is not inside the built app, which only takes its identity back.
  fix('Electron.lnk', (link) => developmentShortcut(link, app.isPackaged ? null : path.join(__dirname, '..', 'build', 'icon.ico')));
}

function notifyLimit(acc, l, level) {
  if (v12) v12.onLimitAlert(acc, l, level); // phone alerts have their own switch
  if (!store.settings.notify) return;
  const used = level >= 100 ? tr('Limit reached.') : tr('{pct}% used.', { pct: Math.round(l.percent) });
  showToast({ title: `${acc.label} · ${I18N.limit(l.label)}`, body: `${used} ${resetText(l.resetsAt)}`, icon: meterIcon(64, l.percent) });
}

function resetText(iso) {
  if (!iso) return tr('Resets soon.');
  const ms = Date.parse(iso) - Date.now();
  return ms <= 0 ? tr('Resets now.') : tr('Resets in {time}.', { time: duration(ms) });
}

// ---------- monitors ----------
// ---------- shared chat history ----------
// Accounts whose chat folders resolve to the same place share one transcript reader,
// so tokens are counted once.
const localPool = new Map();
function localFor(acc) {
  const projects = path.join(acc.configDir, 'projects');
  const key = (sharing.real(projects) || projects).toLowerCase();
  if (!localPool.has(key)) localPool.set(key, new LocalUsage(acc.configDir));
  return { key, local: localPool.get(key) };
}

// Automatic linking (startup, discovery, new sign-ins) only touches folders inside the same
// user folder as the hub. Folders elsewhere are linked only on an explicit user action.
function isUnderHome(dir) {
  const r = path.relative(path.dirname(DEFAULT_DIR), path.resolve(dir));
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
}

function linkHistory(acc, explicit) {
  if (!store.settings.shareHistory || isDefaultDir(acc.configDir)) return null;
  if (!explicit && !isUnderHome(acc.configDir)) return null;
  try {
    const st = sharing.enable(acc.configDir, DEFAULT_DIR);
    return { error: null, stats: st };
  } catch (e) {
    return { error: e.message };
  }
}

function recountShared() {
  const counts = {};
  for (const m of monitors.values()) counts[m.localKey] = (counts[m.localKey] || 0) + 1;
  for (const m of monitors.values()) m.sharedWith = counts[m.localKey];
}

function startMonitor(acc) {
  if (monitors.has(acc.id)) return monitors.get(acc.id);
  const linked = linkHistory(acc);
  const { key, local } = localFor(acc);
  const mon = new AccountMonitor(acc, store, {
    local,
    localKey: key,
    sharing: sharing.status(acc.configDir, DEFAULT_DIR),
    shareError: linked && linked.error,
  });
  mon.on('change', broadcast);
  watchAlerts(mon, {
    warnAt: () => Number(store.settings.warnAt) || 80,
    seen: notified,
    notify: (limit, level) => notifyLimit(acc, limit, level),
  });
  monitors.set(acc.id, mon);
  if (v12) v12.onMonitor(acc, mon);
  recountShared();
  // stagger first polls so several accounts don't hit the API at once
  setTimeout(() => { if (monitors.get(acc.id) === mon) mon.start(); }, monitors.size * 400);
  return mon;
}

function stopMonitor(id) {
  const m = monitors.get(id);
  if (m) { m.stop(); monitors.delete(id); recountShared(); }
}

function restartMonitors() {
  for (const id of [...monitors.keys()]) stopMonitor(id);
  localPool.clear();
  for (const acc of store.accounts) startMonitor(acc);
  broadcast();
}

function refreshAll() {
  let i = 0;
  for (const m of monitors.values()) setTimeout(() => m.poll(true), i++ * 300);
}

// ---------- terminal ----------
function sanitize(s) {
  return String(s).replace(/["&|<>^%!]/g, '').slice(0, 60);
}

function openTerminal(acc, command, folder) {
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  // Don't leak a parent Claude Code session's variables into the new one.
  for (const k of Object.keys(env)) if (/^CLAUDECODE$|^CLAUDE_CODE_/i.test(k)) delete env[k];
  if (isDefaultDir(acc.configDir)) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = acc.configDir;
  let cwd = os.homedir();
  if (folder && projects.isDir(folder)) cwd = folder;
  else if (acc.workDir && projects.isDir(acc.workDir)) cwd = acc.workDir;
  const title = sanitize(`Claude Code - ${acc.label}`);
  const shellCmd = store.settings.terminal === 'powershell'
    ? `start "${title}" powershell.exe -NoExit -Command ${command}`
    : `start "${title}" cmd.exe /k ${command}`;
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${shellCmd}"`], {
    cwd,
    env,
    detached: true,
    stdio: 'ignore',
    windowsVerbatimArguments: true,
    windowsHide: true,
  });
  child.on('error', (e) => dialog.showErrorBox(tr('Could not open terminal'), e.message));
  child.unref();
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('state:get', () => fullState());

  ipcMain.handle('settings:update', (_e, patch) => {
    const allowed = ['interval', 'autoRefreshTokens', 'notify', 'notifyChats', 'warnAt', 'closeToTray', 'launchAtLogin', 'terminal', 'alwaysOnTop', 'animations', 'mascot', 'discordPresence', 'showOnline'];
    const clean = {};
    for (const k of allowed) if (k in patch) clean[k] = patch[k];
    if ('interval' in clean) clean.interval = clampInterval(clean.interval);
    if ('warnAt' in clean) clean.warnAt = Math.min(99, Math.max(10, Number(clean.warnAt) || 80));
    if ('animations' in clean && !['system', 'on', 'off'].includes(clean.animations)) delete clean.animations;
    const s = store.updateSettings(clean);
    if ('launchAtLogin' in clean) {
      app.setLoginItemSettings(loginItem(s.launchAtLogin));
    }
    if ('alwaysOnTop' in clean && win) win.setAlwaysOnTop(!!s.alwaysOnTop);
    if ('discordPresence' in clean) discord.setEnabled(!!s.discordPresence);
    if ('showOnline' in clean) online.setEnabled(!!s.showOnline);
    if ('interval' in clean) for (const m of monitors.values()) m.schedule();
    return s;
  });

  // Answers with the language in use too: for "system" the window can't tell which one it is.
  ipcMain.handle('settings:language', (_e, choice) => {
    store.updateSettings({ language: Object.hasOwn(I18N.LANGUAGES, choice) ? choice : 'system' });
    useLanguage();
    return { settings: store.settings, language: I18N.language };
  });

  ipcMain.handle('history:set-shared', (_e, on) => {
    store.updateSettings({ shareHistory: !!on });
    const results = [];
    let backup = null;
    for (const acc of store.accounts) {
      if (isDefaultDir(acc.configDir)) continue;
      try {
        if (on) {
          const st = sharing.enable(acc.configDir, DEFAULT_DIR);
          if (st.backup) backup = st.backup;
          results.push({ label: acc.label, ok: true, moved: st.moved, conflicts: st.conflicts });
        } else {
          sharing.disable(acc.configDir, DEFAULT_DIR);
          results.push({ label: acc.label, ok: true });
        }
      } catch (e) {
        results.push({ label: acc.label, ok: false, error: e.message });
      }
    }
    restartMonitors();
    return { on: !!on, results, backup, hub: DEFAULT_DIR, settings: store.settings };
  });

  ipcMain.handle('account:discover', () => {
    const added = store.discover();
    added.forEach(startMonitor);
    broadcast();
    return added.length;
  });

  ipcMain.handle('account:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: tr('Select a Claude Code config folder'),
      defaultPath: os.homedir(),
      properties: ['openDirectory', 'showHiddenFiles'],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const dir = r.filePaths[0];
    if (!fs.existsSync(api.credentialsPath(dir))) {
      return { ok: false, error: tr('That folder has no .credentials.json. Pick a folder Claude Code has signed in to (e.g. C:\\Users\\you\\.claude).') };
    }
    if (store.findByDir(dir)) return { ok: false, error: tr('This folder is already in Tally.') };
    const acc = store.add({ configDir: dir });
    linkHistory(acc, true); // importing is an explicit choice, so folders outside the user folder link too
    startMonitor(acc);
    broadcast();
    return { ok: true, id: acc.id };
  });

  ipcMain.handle('account:create', (_e, { label, workDir }) => {
    const name = String(label || '').trim() || tr('New account');
    const dir = newManagedDir(name);
    const acc = store.add({ configDir: dir, label: name, workDir: workDir || '' });
    startMonitor(acc);
    openTerminal(acc, 'claude auth login');
    broadcast();
    return { ok: true, id: acc.id, configDir: dir };
  });

  ipcMain.handle('account:update', (_e, { id, patch }) => {
    const acc = store.update(id, patch || {});
    broadcast();
    return !!acc;
  });

  ipcMain.handle('account:remove', (_e, id) => {
    if (v12) v12.onAccountRemoved(id);
    stopMonitor(id);
    store.remove(id);
    broadcast();
    return true;
  });

  ipcMain.handle('account:reorder', (_e, ids) => { store.reorder(ids); broadcast(); return true; });
  ipcMain.handle('account:refresh', (_e, id) => { const m = monitors.get(id); if (m) m.poll(true); return true; });
  ipcMain.handle('account:refresh-all', () => { refreshAll(); return true; });

  ipcMain.handle('account:projects', (_e, id) => {
    const acc = store.find(id);
    if (!acc) return [];
    return projects.listProjects(acc.configDir, isDefaultDir(acc.configDir));
  });

  ipcMain.handle('account:folder-info', (_e, { id, folder }) => {
    const acc = store.find(id);
    return acc && folder ? projects.folderInfo(acc.configDir, folder) : null;
  });

  // mode: new | continue | resume  — chats are stored per folder, so the folder decides the history.
  ipcMain.handle('account:terminal', (_e, { id, folder, mode, remember }) => {
    const acc = store.find(id);
    if (!acc) return { ok: false, error: tr('Account not found') };
    if (!folder || !projects.isDir(folder)) return { ok: false, error: tr('That folder does not exist.') };
    const flag = mode === 'continue' ? ' --continue' : mode === 'resume' ? ' --resume' : '';
    if (remember) { store.update(id, { workDir: folder }); broadcast(); }
    openTerminal(acc, 'claude' + flag, folder);
    return { ok: true };
  });
  const namedSessions = async () => sessions.nameSessions(await sessions.listSessions(store.accounts), store.sessionNames)
    .map((s) => ({ ...s, owner: (store.find(s.ownerId) || {}).label || null }));

  v13 = registerV13({ ipcMain, app, store, isDefaultDir, getAccounts: snapshotAll, listNamedSessions: namedSessions, clipboard, dialog, getWin: () => win });

  // configDir: only for chats that the default account can't open, where the command alone is not enough.
  const configDirFor = (s) => {
    const dirs = s.accountIds.map((id) => store.find(id)).filter(Boolean).map((a) => a.configDir);
    return dirs.some(isDefaultDir) ? null : dirs[0] || null;
  };

  ipcMain.handle('sessions:list', async () => (await namedSessions())
    .map((s) => ({ ...s, command: sessions.resumeCommand(s.id), configDir: configDirFor(s) })));

  // what: command | folder
  ipcMain.handle('sessions:copy', async (_e, { id, what }) => {
    const s = (await namedSessions()).find((x) => x.id === id);
    if (!s) return false;
    clipboard.writeText(what === 'folder' ? s.folder : sessions.resumeCommand(s.id));
    return true;
  });

  ipcMain.handle('sessions:export', async (_e, ids) => {
    const wanted = new Set(ids);
    const list = (await namedSessions()).filter((s) => wanted.has(s.id));
    if (!list.length) return { ok: false, error: tr('There is nothing to export.') };
    const r = await dialog.showSaveDialog(win, {
      title: tr('Export sessions'),
      defaultPath: path.join(app.getPath('documents'), 'claude-sessions.txt'),
      filters: [{ name: tr('Text file'), extensions: ['txt'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false };
    try {
      fs.writeFileSync(r.filePath, sessions.exportText(list));
      return { ok: true, count: list.length };
    } catch (e) {
      return { ok: false, error: tr('Could not save the file: {error}', { error: e.message }) };
    }
  });

  ipcMain.handle('sessions:open', async (_e, { id, accountId }) => {
    // Looked up again, so only a real chat id ever reaches the command line.
    const s = (await sessions.listSessions(store.accounts, { fresh: true })).find((x) => x.id === id);
    const acc = store.find(accountId);
    if (!s) return { ok: false, error: tr('That chat no longer exists.') };
    if (!acc || !s.accountIds.includes(accountId)) return { ok: false, error: tr('That account does not share this chat.') };
    if (s.open) return { ok: false, error: tr('That chat is already open. Close it first to continue it here.') };
    if (!s.folderExists) return { ok: false, error: tr('The folder of that chat does not exist.') };
    openTerminal(acc, sessions.resumeCommand(s.id), s.folder);
    return { ok: true };
  });

  ipcMain.handle('sessions:rename', (_e, { id, name }) => { store.renameSession(id, name); return true; });

  ipcMain.handle('account:login', (_e, id) => {
    const acc = store.find(id);
    if (acc) openTerminal(acc, 'claude auth login');
    return !!acc;
  });
  ipcMain.handle('account:folder', (_e, id) => {
    const acc = store.find(id);
    if (acc) shell.openPath(acc.configDir);
    return !!acc;
  });
  ipcMain.handle('account:pick-workdir', async () => {
    const r = await dialog.showOpenDialog(win, { title: tr('Default working folder'), properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('open:url', (_e, url) => {
    if (/^https:\/\/(claude\.ai|support\.claude\.com|www\.anthropic\.com)\//.test(url)) shell.openExternal(url);
  });

  ipcMain.on('window:minimize', () => win && win.minimize());
  ipcMain.on('window:maximize', () => win && (win.isMaximized() ? win.unmaximize() : win.maximize()));
  ipcMain.on('window:close', () => win && win.close());
}

// ---------- lifecycle ----------
app.whenReady().then(() => {
  if (!gotLock) return;
  store = new Store(app.getPath('userData'));
  useLanguage(); // before anything has a name or a text
  store.discover();
  // Tally.exe may have been moved since it was registered.
  if (app.isPackaged && store.settings.launchAtLogin && needsRegistering(app.getLoginItemSettings(loginItem(true)))) {
    app.setLoginItemSettings(loginItem(true));
  }
  registerIpc();
  v12 = createV12({
    app, ipcMain, dialog, shell, globalShortcut, safeStorage, store, monitors, send, showWindow, openTerminal,
    notify: (title, body) => { if (store.settings.notify) showToast({ title, body }); },
  });
  v12.start();
  aiHub.register({ ipcMain, shell, app, getStore: () => store });
  require('./brain-main').register({ ipcMain, app, dialog, getStore: () => store, getWin: () => win });
  chatEngine = registerChat({
    ipcMain, app, store, monitors, send, isDefaultDir, safeStorage, showWindow, showToast,
    inFront: () => !!win && !win.isDestroyed() && win.isVisible() && win.isFocused(),
  });
  discord = new Presence({ getState: () => ({ working: chatEngine.manager.workingModel(), visible: !!win && !win.isDestroyed() && win.isVisible() }) });
  // Another counter for testing; never set in normal use.
  online = new Online({ url: process.env.TALLY_ONLINE_URL, onChange: (count) => send('online', count) });
  createWindow();
  if (!CAPTURE) discord.setEnabled(store.settings.discordPresence);
  if (!CAPTURE) online.setEnabled(store.settings.showOnline);
  if (!CAPTURE) createTray();
  fixShortcuts(); // an earlier version or run may have left them wrong
  for (const acc of store.accounts) startMonitor(acc);
});

app.on('before-quit', () => {
  quitting = true;
  fixShortcuts(); // the last notification may be too recent
  if (v12) v12.stop();
  if (discord) discord.stop();
  if (online) online.stop();
  if (chatEngine) chatEngine.stop();
  for (const m of monitors.values()) m.stop();
  if (store) store.flush();
});

app.on('window-all-closed', () => {
  if (!store || !store.settings.closeToTray || CAPTURE) app.quit();
});
