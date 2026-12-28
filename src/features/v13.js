'use strict';
// Tally v1.3 "Claude Code in depth": registers its IPC handlers and keeps the integration
// snapshot up to date. Loaded from main.js with a single call so the core stays small.

const fs = require('fs');
const path = require('path');
const integration = require('../core/integration');
const configSync = require('../core/configSync');
const { Library, preview, applyTemplate } = require('../core/library');
const { findTranscript, buildHandoff } = require('../core/handoff');
const { real } = require('../core/sharing');
const { tr } = require('../core/i18n');

// deps: { ipcMain, app, store, isDefaultDir, getAccounts, listNamedSessions, clipboard, dialog, getWin }
function registerV13(deps) {
  const { ipcMain, app, store, isDefaultDir, getAccounts, listNamedSessions, clipboard, dialog, getWin } = deps;
  const userData = app.getPath('userData');
  const snapshotFile = path.join(userData, integration.SNAPSHOT_FILE);
  const paths = () => integration.scriptPaths({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
  });

  // Integration choices kept in Tally's own data file.
  const data = () => {
    store.data.integration = store.data.integration || { mcp: {}, statusLine: {} };
    return store.data.integration;
  };
  const account = (id) => store.find(id);
  const wanted = () => {
    const d = data();
    return Object.keys(d.mcp).length > 0 || Object.keys(d.statusLine).length > 0;
  };
  const fail = (e) => ({ ok: false, error: e.message, code: e.code || null });

  // ---------- snapshot ----------
  let sessionsCache = [];
  let sessionsAt = 0;
  let lastAccounts = null;
  let writeTimer = null;

  async function refreshSessions(force) {
    if (!force && Date.now() - sessionsAt < 2 * 60 * 1000) return;
    sessionsAt = Date.now();
    try { sessionsCache = await listNamedSessions(); } catch { /* keep the last list */ }
  }

  function writeSnapshot(accounts = lastAccounts || getAccounts()) {
    try {
      integration.writeJsonAtomic(snapshotFile, integration.buildSnapshot(accounts, sessionsCache, { isDefaultDir }));
    } catch (e) {
      console.error('integration snapshot failed', e);
    }
  }

  // Called with every state broadcast; writes at most every few seconds and only when an
  // integration is turned on.
  function onState(accounts) {
    lastAccounts = accounts;
    if (!wanted() || writeTimer) return;
    writeTimer = setTimeout(() => { writeTimer = null; writeSnapshot(); }, 3000);
  }

  const timer = setInterval(async () => {
    if (!wanted()) return;
    await refreshSessions(false);
    writeSnapshot();
  }, 60 * 1000);
  timer.unref();

  async function primeSnapshot() {
    await refreshSessions(true);
    writeSnapshot();
  }
  // Integrations turned on in an earlier run get fresh data soon after start.
  setTimeout(() => { if (wanted()) primeSnapshot(); }, 5000).unref();

  // ---------- IPC ----------
  ipcMain.handle('v13:integration:list', () => store.accounts.map((a) => ({
    id: a.id,
    label: a.label,
    color: a.color,
    mcp: integration.mcpStatus(a.configDir, isDefaultDir(a.configDir)),
    statusLine: { ...integration.statusLineStatus(a.configDir), chained: !!(data().statusLine[a.id] && data().statusLine[a.id].mode === 'chain') },
  })));

  ipcMain.handle('v13:mcp:add', async (_e, id) => {
    const a = account(id);
    if (!a) return { ok: false, error: tr('Account not found') };
    try {
      const r = integration.installMcp(a.configDir, isDefaultDir(a.configDir), integration.mcpEntry(paths(), snapshotFile));
      data().mcp[id] = true;
      store.save();
      await primeSnapshot();
      return { ok: true, backup: r.backup };
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('v13:mcp:remove', (_e, id) => {
    const a = account(id);
    if (!a) return { ok: false, error: tr('Account not found') };
    try {
      const r = integration.removeMcp(a.configDir, isDefaultDir(a.configDir));
      delete data().mcp[id];
      store.save();
      return { ok: true, backup: r.backup };
    } catch (e) { return fail(e); }
  });

  // mode: undefined (only when the account has no status line of its own), "replace" or
  // "chain" (its own status line keeps running and Tally's info is added after it).
  ipcMain.handle('v13:statusline:enable', async (_e, { id, mode } = {}) => {
    const a = account(id);
    if (!a) return { ok: false, error: tr('Account not found') };
    try {
      const st = integration.statusLineStatus(a.configDir);
      if (st.state === 'error') throw new Error(st.error);
      if (st.state === 'other' && mode !== 'replace' && mode !== 'chain') {
        return { ok: false, code: 'HAS_STATUS_LINE', current: String(st.current.command || '') };
      }
      const chain = mode === 'chain' && st.state === 'other' ? st.current : null;
      const command = integration.writeStatusLineLauncher(path.join(userData, 'statusline', id), paths(), snapshotFile, { chain });
      const r = integration.enableStatusLine(a.configDir, command, { mode });
      const before = data().statusLine[id];
      data().statusLine[id] = {
        previous: r.previous || (before && before.previous) || null, // restored when turned off
        mode: chain ? 'chain' : r.previous ? 'replace' : (before && before.mode) || 'new',
      };
      store.save();
      await primeSnapshot();
      return { ok: true, backup: r.backup };
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('v13:statusline:disable', (_e, id) => {
    const a = account(id);
    if (!a) return { ok: false, error: tr('Account not found') };
    try {
      const saved = data().statusLine[id];
      const r = integration.disableStatusLine(a.configDir, saved && saved.previous);
      delete data().statusLine[id];
      store.save();
      return { ok: true, backup: r.backup, restored: !!(saved && saved.previous) };
    } catch (e) { return fail(e); }
  });

  // ---------- config sync between accounts ----------
  const syncAcc = (id) => {
    const a = account(id);
    if (!a) throw new Error(tr('Account not found'));
    return { configDir: a.configDir, isDefault: isDefaultDir(a.configDir), label: a.label };
  };
  const cleanSelection = (s = {}) => ({
    settingsKeys: (s.settingsKeys || []).map(String),
    mcpServers: (s.mcpServers || []).map(String),
    dirs: (s.dirs || []).filter((d) => configSync.DIRS.includes(d)),
  });

  ipcMain.handle('v13:sync:options', (_e, sourceId) => {
    try { return { ok: true, ...configSync.options(syncAcc(sourceId)) }; } catch (e) { return fail(e); }
  });

  ipcMain.handle('v13:sync:preview', (_e, { sourceId, targetIds, selection }) => {
    try {
      const source = syncAcc(sourceId);
      return {
        ok: true,
        targets: (targetIds || []).map((id) => {
          try { return { id, label: account(id).label, ...configSync.plan(source, syncAcc(id), cleanSelection(selection)) }; } catch (e) { return { id, error: e.message }; }
        }),
      };
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('v13:sync:apply', (_e, { sourceId, targetIds, selection }) => {
    try {
      const source = syncAcc(sourceId);
      return {
        ok: true,
        results: (targetIds || []).map((id) => {
          try { return { id, label: account(id).label, ...configSync.apply(source, syncAcc(id), cleanSelection(selection), { label: source.label }) }; } catch (e) { return { id, error: e.message }; }
        }),
      };
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('v13:sync:history', () => store.accounts.map((a) => ({
    id: a.id, label: a.label, backups: configSync.backups({ configDir: a.configDir }).slice(0, 5),
  })).filter((x) => x.backups.length));

  ipcMain.handle('v13:sync:undo', (_e, { id, stamp }) => {
    try { return { ok: true, ...configSync.undo(syncAcc(id), stamp) }; } catch (e) { return fail(e); }
  });

  // ---------- prompt library & CLAUDE.md templates ----------
  const lib = new Library(path.join(userData, 'library.json'));

  ipcMain.handle('v13:library:list', () => {
    try { return { ok: true, items: lib.list() }; } catch (e) { return fail(e); }
  });
  ipcMain.handle('v13:library:save', (_e, item) => {
    try { return { ok: true, item: lib.save(item || {}) }; } catch (e) { return fail(e); }
  });
  ipcMain.handle('v13:library:remove', (_e, id) => {
    try { return { ok: lib.remove(id) }; } catch (e) { return fail(e); }
  });
  ipcMain.handle('v13:library:copy', (_e, id) => {
    const item = lib.get(id);
    if (!item) return { ok: false, error: tr('Not found') };
    clipboard.writeText(item.body);
    return { ok: true };
  });
  ipcMain.handle('v13:library:pick-folder', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: tr('Project folder for CLAUDE.md'), properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('v13:library:preview', (_e, folder) => {
    try { return { ok: true, ...preview(String(folder)) }; } catch (e) { return fail(e); }
  });
  ipcMain.handle('v13:library:apply', (_e, { id, folder, mode }) => {
    const item = lib.get(id);
    if (!item || item.kind !== 'claudemd') return { ok: false, error: tr('Template not found') };
    try { return { ok: true, ...applyTemplate(String(folder), item.body, mode) }; } catch (e) { return fail(e); }
  });

  // ---------- hand-off: a chat as Markdown for another AI ----------
  let lastHandoff = null; // { id, md, title } of the last preview, reused by copy and save

  async function handoffFor(id) {
    if (lastHandoff && lastHandoff.id === id && Date.now() - lastHandoff.at < 60000) return lastHandoff;
    const list = await listNamedSessions();
    const s = list.find((x) => x.id === id);
    if (!s) throw new Error(tr('That chat no longer exists.'));
    const roots = [...new Set(store.accounts.map((a) => real(path.join(a.configDir, 'projects'))).filter(Boolean))];
    const file = findTranscript(roots, id);
    if (!file) throw new Error(tr('The chat file was not found.'));
    const title = s.name || s.title || path.basename(s.folder);
    const md = await buildHandoff(file, { id, title, folder: s.folder, account: s.owner });
    lastHandoff = { id, md, title, at: Date.now() };
    return lastHandoff;
  }

  // action: preview | copy | save
  ipcMain.handle('v13:handoff', async (_e, { id, action }) => {
    try {
      const h = await handoffFor(String(id));
      if (action === 'copy') { clipboard.writeText(h.md); return { ok: true }; }
      if (action === 'save') {
        const safe = h.title.replace(/[^\w .-]+/g, '').trim().slice(0, 60) || 'chat';
        const r = await dialog.showSaveDialog(getWin(), {
          title: tr('Save hand-off'),
          defaultPath: path.join(app.getPath('documents'), `${safe} - hand-off.md`),
          filters: [{ name: 'Markdown', extensions: ['md'] }],
        });
        if (r.canceled || !r.filePath) return { ok: false };
        fs.writeFileSync(r.filePath, h.md);
        return { ok: true, file: r.filePath };
      }
      return { ok: true, markdown: h.md.slice(0, 12000), length: h.md.length };
    } catch (e) { return fail(e); }
  });

  return { onState, writeSnapshot, snapshotFile, paths, data, primeSnapshot };
}

module.exports = { registerV13 };
