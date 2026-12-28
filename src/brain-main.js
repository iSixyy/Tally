'use strict';
// Main-process side of Tally's token-saving brain: project memory, the local code index
// (also served to Claude Code through the Tally MCP server), the model router and the waste
// report. Registered from main.js with one call; talks to the window on "brain:" channels.

const fs = require('fs');
const path = require('path');
const memory = require('./core/memory');
const codeIndex = require('./core/codeIndex');
const router = require('./core/router');
const waste = require('./core/waste');
const ollama = require('./core/ollama');
const sessions = require('./core/sessions');
const { real } = require('./core/sharing');
const { isDefaultDir } = require('./core/store');
const { tr } = require('./core/i18n');

function settingsOf(store) {
  const b = (store && store.data.brain) || {};
  return { router: router.cleanSettings({}, b.router || {}), budget: Number(b.budget) || waste.DEFAULT_BUDGET };
}

function isFolder(p) {
  try { return !!p && path.isAbsolute(String(p)) && fs.statSync(p).isDirectory(); } catch { return false; }
}

// The local chat model to use for refreshes and the optional classifier, if Ollama runs.
async function localModel(store) {
  const hub = (store && store.data.hub) || {};
  const url = hub.ollamaUrl || ollama.DEFAULT_URL;
  const st = await ollama.status(url);
  if (!st.running) return null;
  const chatModels = st.models.filter((m) => !m.embedding).map((m) => m.name);
  const model = hub.summaryModel && chatModels.includes(hub.summaryModel) ? hub.summaryModel : chatModels[0];
  return model ? { url: st.url, model, chat: ollama.chat } : null;
}

/**
 * @param {{ ipcMain, app, dialog?, getStore: () => object, getWin?: () => object }} ctx
 */
function register({ ipcMain, app, dialog, getStore, getWin = () => null }) {
  const userData = app.getPath('userData');
  memory.configure({ dir: path.join(userData, 'memory') });
  codeIndex.configure({ dir: path.join(userData, 'code-index') });
  router.setSettings(settingsOf(getStore()).router);

  const send = (channel, payload) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(channel, payload); };
  const accounts = () => (getStore() ? getStore().accounts : []);
  const recentChats = async (folder) => {
    try {
      const list = await sessions.listSessions(accounts());
      const n = path.resolve(folder).toLowerCase();
      return list.filter((s) => s.folder && path.resolve(s.folder).toLowerCase() === n).slice(0, 5).map((s) => ({ title: s.title }));
    } catch { return []; }
  };
  const need = (folder) => { if (!isFolder(folder)) throw new Error(tr('That folder does not exist.')); return path.resolve(folder); };
  const safe = (fn) => async (_e, arg) => { try { return { ok: true, ...(await fn(arg)) }; } catch (e) { return { ok: false, error: e.message }; } };

  // ---------- project memory ----------
  ipcMain.handle('brain:memory', safe(async (folder) => ({ memory: memory.get(need(folder)) })));
  ipcMain.handle('brain:memory-save', safe(async ({ folder, text }) => ({ memory: memory.save(need(folder), text, 'user') })));
  ipcMain.handle('brain:memory-reset', safe(async (folder) => { memory.remove(need(folder)); return { memory: memory.get(folder) }; }));
  ipcMain.handle('brain:memory-list', () => memory.list());
  ipcMain.handle('brain:memory-refresh', safe(async ({ folder, provider, accountId }) => {
    const dir = need(folder);
    const chats = await recentChats(dir);
    if (provider === 'claude') {
      const acc = accounts().find((a) => a.id === accountId) || accounts()[0];
      if (!acc) throw new Error(tr('Add a Claude Code account first.'));
      return { memory: await memory.refresh(dir, { provider: 'claude', recentChats: chats, claude: { configDir: acc.configDir, isDefault: isDefaultDir(acc.configDir), cwd: userData } }) };
    }
    const local = await localModel(getStore());
    if (!local) throw new Error(tr('Ollama is not running or has no chat model. Start it, or refresh with Claude Code (Haiku).'));
    return { memory: await memory.refresh(dir, { provider: 'ollama', ollama: local, recentChats: chats }) };
  }));
  ipcMain.handle('brain:memory-export', safe(async (folder) => {
    const dir = need(folder);
    const target = path.join(dir, 'TALLY_MEMORY.md');
    if (fs.existsSync(target)) throw new Error(tr('TALLY_MEMORY.md already exists in that folder.'));
    fs.writeFileSync(target, memory.get(dir).text + '\n');
    return { file: target };
  }));

  // ---------- code index ----------
  let building = null;
  ipcMain.handle('brain:index-list', () => codeIndex.list());
  ipcMain.handle('brain:index-status', safe(async (folder) => ({ status: codeIndex.status(need(folder)), building: building ? building.folder : null })));
  ipcMain.handle('brain:index-build', safe(async (folder) => {
    const dir = need(folder);
    if (building) throw new Error(tr('Already indexing {folder}.', { folder: path.basename(building.folder) }));
    building = { folder: dir, signal: { cancelled: false } };
    try {
      const r = await codeIndex.build(dir, { signal: building.signal, onProgress: (p) => send('brain:index-progress', { folder: dir, ...p }) });
      return { result: r };
    } finally { building = null; }
  }));
  ipcMain.handle('brain:index-cancel', () => { if (building) building.signal.cancelled = true; return true; });
  ipcMain.handle('brain:index-remove', safe(async (folder) => ({ removed: codeIndex.remove(path.resolve(String(folder))) })));
  ipcMain.handle('brain:index-search', safe(async ({ folder, query, k }) => ({ results: codeIndex.search(need(folder), String(query || ''), Math.min(20, Number(k) || 8)) })));
  ipcMain.handle('brain:pick-folder', async () => {
    if (!dialog) return null;
    const r = await dialog.showOpenDialog(getWin() || undefined, { title: tr('Project folder'), properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  // ---------- router ----------
  ipcMain.handle('brain:router-settings', () => settingsOf(getStore()).router);
  ipcMain.handle('brain:router-save', (_e, patch) => {
    const store = getStore();
    const b = store.data.brain || {};
    b.router = router.cleanSettings(patch || {}, b.router || {});
    store.data.brain = b;
    store.save();
    router.setSettings(b.router);
    return b.router;
  });
  ipcMain.handle('brain:route', async (_e, input) => {
    const s = settingsOf(getStore()).router;
    const local = s.useLocalClassifier ? await localModel(getStore()).catch(() => null) : null;
    return router.suggestWithLocal(input || {}, s, { ollama: local });
  });

  // ---------- waste report ----------
  ipcMain.handle('brain:waste', safe(async () => {
    const roots = [...new Set(accounts().map((a) => real(path.join(a.configDir, 'projects'))).filter(Boolean))];
    return { report: await waste.report(roots, { budget: settingsOf(getStore()).budget }) };
  }));

  return { memory, codeIndex, router };
}

module.exports = { register, settingsOf };
