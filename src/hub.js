'use strict';
// Main-process side of the AI Hub page: other AI tools, API spend, local models,
// smart chat search and the weekly summary. Kept apart from main.js on purpose.

const path = require('path');
const { AiTools, DASHBOARDS } = require('./core/aitools');
const { Secrets } = require('./core/secrets');
const { Spend, PROVIDERS } = require('./core/apispend');
const ollama = require('./core/ollama');

const HUB_DEFAULTS = {
  ollamaUrl: ollama.DEFAULT_URL,
  embedModel: 'nomic-embed-text',
  summaryProvider: 'ollama', // ollama | anthropic
  summaryModel: '', // Ollama model for summaries; empty picks the first chat model
};

// Hub settings live in tally.json under `hub`, next to the app settings.
function hubSettings(store) {
  return { ...HUB_DEFAULTS, ...((store && store.data.hub) || {}) };
}

function saveHubSettings(store, patch) {
  const next = hubSettings(store);
  if ('ollamaUrl' in patch) next.ollamaUrl = ollama.localUrl(patch.ollamaUrl);
  for (const k of ['embedModel', 'summaryModel']) if (k in patch) next[k] = String(patch[k] || '').trim().slice(0, 120);
  if ('summaryProvider' in patch) next.summaryProvider = patch.summaryProvider === 'anthropic' ? 'anthropic' : 'ollama';
  store.data.hub = next;
  store.save();
  return next;
}

// Links the hub may open in the browser: the dashboards it points to.
const OPENABLE = [
  ...Object.values(DASHBOARDS),
  ...Object.values(PROVIDERS).map((p) => p.dashboard),
];

// ctx: { ipcMain, shell, app, getStore }
function register({ ipcMain, shell, app, getStore }) {
  const { safeStorage } = require('electron');
  const userData = app.getPath('userData');
  const tools = new AiTools();
  const secrets = new Secrets(path.join(userData, 'hub-secrets.json'), safeStorage);
  const spend = new Spend(secrets);

  ipcMain.handle('hub:tools', () => tools.list());

  ipcMain.handle('hub:open', (_e, url) => {
    if (OPENABLE.includes(url)) shell.openExternal(url);
    return OPENABLE.includes(url);
  });

  // Keys: the renderer can save, remove and see which exist, never read them back.
  ipcMain.handle('hub:keys', () => ({ saved: secrets.status(), secure: secrets.available() }));
  ipcMain.handle('hub:key-set', (_e, { name, value }) => {
    try { secrets.set(name, value); spend.clear(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('hub:key-delete', (_e, name) => { secrets.delete(name); spend.clear(); return true; });

  ipcMain.handle('hub:spend', (_e, force) => spend.get(!!force));

  ipcMain.handle('hub:settings', () => hubSettings(getStore()));
  ipcMain.handle('hub:settings-set', (_e, patch) => {
    try { return { ok: true, settings: saveHubSettings(getStore(), patch || {}) }; } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('hub:ollama', () => ollama.status(hubSettings(getStore()).ollamaUrl));
}

module.exports = { register, OPENABLE, hubSettings, saveHubSettings, HUB_DEFAULTS };
