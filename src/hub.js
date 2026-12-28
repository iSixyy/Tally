'use strict';
// Main-process side of the AI Hub page: other AI tools, API spend, local models,
// smart chat search and the weekly summary. Kept apart from main.js on purpose.

const path = require('path');
const { AiTools, DASHBOARDS } = require('./core/aitools');
const { Secrets } = require('./core/secrets');
const { Spend, PROVIDERS } = require('./core/apispend');
const ollama = require('./core/ollama');
const sessions = require('./core/sessions');
const { real } = require('./core/sharing');
const { SemanticIndex, sessionFiles } = require('./core/semantic');
const { Weekly } = require('./core/weekly');
const { spawn } = require('child_process');
const guides = require('./core/setupGuides');
const { tr } = require('./core/i18n');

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

// Links the hub may open in the browser: the dashboards it points to and the setup guides' links.
const OPENABLE = [
  ...Object.values(DASHBOARDS),
  ...Object.values(PROVIDERS).map((p) => p.dashboard),
  ...guides.guideLinks(),
];

// Opens a new terminal window running one fixed command from a setup guide.
function runInTerminal(cmd) {
  if (process.platform !== 'win32') return false;
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"start "Tally setup" cmd.exe /k ${cmd}"`], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: true,
  });
  child.on('error', () => {});
  child.unref();
  return true;
}

// ctx: { ipcMain, shell, app, getStore }
function register({ ipcMain, shell, app, getStore }) {
  const { safeStorage } = require('electron');
  const userData = app.getPath('userData');
  const tools = new AiTools();
  const secrets = new Secrets(path.join(userData, 'hub-secrets.json'), safeStorage);
  const spend = new Spend(secrets);
  const settings = () => hubSettings(getStore());
  const index = new SemanticIndex(path.join(userData, 'hub-search-index.json'), {
    embed: (model, texts) => ollama.embed(settings().ollamaUrl, model, texts),
  });
  let buildSignal = null;
  const weekly = new Weekly(path.join(userData, 'hub-weekly.json'));
  let generating = null;

  // Saved chats with their names and transcript files (for the search index).
  async function chatList() {
    const store = getStore();
    const list = sessions.nameSessions(await sessions.listSessions(store.accounts), store.sessionNames);
    const roots = [...new Set(store.accounts.map((a) => real(path.join(a.configDir, 'projects'))).filter(Boolean))];
    const files = sessionFiles(roots);
    return list.map((x) => ({ id: x.id, file: files.get(x.id) || null, name: x.name, title: x.title, folder: x.folder, size: x.size, lastUsed: x.lastUsed, open: !!x.open }));
  }

  ipcMain.handle('hub:tools', () => tools.list());

  // Setup guides; only a guide's own fixed commands can be run, looked up here by position.
  ipcMain.handle('hub:guides', () => guides.list());
  // Download button: opens the tool's official download page or runs its install command.
  ipcMain.handle('hub:download', (_e, id) => {
    const a = guides.downloadAction(String(id));
    if (!a) return { ok: false, error: tr('No download for this one.') };
    if (a.type === 'url') { shell.openExternal(a.url); return { ok: true, type: 'url' }; }
    return runInTerminal(a.cmd) ? { ok: true, type: 'run', cmd: a.cmd } : { ok: false, error: tr('Running commands is only supported on Windows.') };
  });
  ipcMain.handle('hub:guide-run', (_e, { id, index }) => {
    const cmd = guides.runnableCommand(String(id), Number(index));
    if (!cmd) return { ok: false, error: tr('That step cannot be run from Tally.') };
    return runInTerminal(cmd) ? { ok: true, cmd } : { ok: false, error: tr('Running commands is only supported on Windows.') };
  });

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

  // Smart chat search (local embeddings through Ollama).
  ipcMain.handle('hub:search-status', () => ({ ...index.status(), embedModel: settings().embedModel }));
  ipcMain.handle('hub:search-build', async (e) => {
    if (index.building) return { ok: true, already: true };
    const model = settings().embedModel;
    const o = await ollama.status(settings().ollamaUrl);
    if (!o.running) return { ok: false, error: tr('Ollama is not running.') };
    if (!o.models.some((m) => m.name === model || m.name === model + ':latest')) return { ok: false, error: tr('The model {model} is not installed. Run: ollama pull {model}', { model }) };
    buildSignal = { cancelled: false };
    const send = (p) => { if (!e.sender.isDestroyed()) e.sender.send('hub:search-progress', p); };
    index.build(await chatList(), { model, signal: buildSignal, onProgress: send })
      .then((r) => send({ ...r, finished: true }))
      .catch((err) => send({ finished: true, error: err.message }));
    return { ok: true };
  });
  ipcMain.handle('hub:search-cancel', () => { if (buildSignal) buildSignal.cancelled = true; return true; });
  // Weekly summary, only when asked.
  ipcMain.handle('hub:weekly', () => weekly.latest());
  ipcMain.handle('hub:weekly-generate', async () => {
    if (generating) return { ok: false, error: tr('A summary is already being written.') };
    const cfg = settings();
    generating = (async () => {
      const opts = { provider: cfg.summaryProvider };
      if (cfg.summaryProvider === 'anthropic') {
        opts.anthropic = { key: secrets.get('anthropic-api') };
      } else {
        const o = await ollama.status(cfg.ollamaUrl);
        if (!o.running) throw new Error(tr('Ollama is not running.'));
        const chatModels = o.models.filter((m) => !m.embedding).map((m) => m.name);
        const model = cfg.summaryModel && chatModels.includes(cfg.summaryModel) ? cfg.summaryModel : chatModels[0];
        opts.ollama = { url: cfg.ollamaUrl, model, chat: ollama.chat };
      }
      return weekly.generate(await chatList(), opts);
    })();
    try { return { ok: true, result: await generating }; } catch (err) { return { ok: false, error: err.message }; } finally { generating = null; }
  });

  ipcMain.handle('hub:search', async (_e, query) => {
    try { return { ok: true, results: await index.search(query, { model: settings().embedModel }) }; } catch (err) { return { ok: false, error: err.message }; }
  });
}

module.exports = { register, OPENABLE, hubSettings, saveHubSettings, HUB_DEFAULTS };
