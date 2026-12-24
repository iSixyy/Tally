'use strict';
// Tally v1.3 "Claude Code in depth": registers its IPC handlers and keeps the integration
// snapshot up to date. Loaded from main.js with a single call so the core stays small.

const path = require('path');
const integration = require('../core/integration');

// deps: { ipcMain, app, store, isDefaultDir, getAccounts, listNamedSessions }
function registerV13(deps) {
  const { ipcMain, app, store, isDefaultDir, getAccounts, listNamedSessions } = deps;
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
    if (!a) return { ok: false, error: 'Account not found' };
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
    if (!a) return { ok: false, error: 'Account not found' };
    try {
      const r = integration.removeMcp(a.configDir, isDefaultDir(a.configDir));
      delete data().mcp[id];
      store.save();
      return { ok: true, backup: r.backup };
    } catch (e) { return fail(e); }
  });

  return { onState, writeSnapshot, snapshotFile, paths, data, primeSnapshot };
}

module.exports = { registerV13 };
