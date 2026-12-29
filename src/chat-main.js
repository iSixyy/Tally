'use strict';
// Main-process side of chats inside Tally: IPC handlers for the chat page and the event
// stream (channel "chat:event"). Kept apart from main.js; registered with one call.

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { shell, protocol, dialog, BrowserWindow } = require('electron');
const { partOf } = require('./core/chat/images');
const { ChatManager } = require('./core/chat/manager');
const { ChatNotices } = require('./core/chat/notices');
const { Secrets } = require('./core/secrets');
const sessions = require('./core/sessions');
const { findTranscript } = require('./core/handoff');
const { real } = require('./core/sharing');
const ollama = require('./core/ollama');
const { CURRENT_MODELS } = require('./core/pricing');
const { STYLES: ANSWER_STYLES } = require('./core/chat/answers');
const { findEditor, linkTo, localFile } = require('./core/chat/openFile');
const I18N = require('./core/i18n');

const { tr } = I18N;

// A chat title as a file name: no characters Windows refuses, short enough for the dialog.
const fileName = (title) => String(title || tr('Chat')).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || tr('Chat');

// deps: { ipcMain, app, store, monitors, send, isDefaultDir, safeStorage, showWindow,
//         showToast(options), inFront() -> the user is in Tally's window }
function registerChat({ ipcMain, app, store, monitors, send, isDefaultDir, safeStorage, showWindow, showToast, inFront }) {
  const userData = app.getPath('userData');
  let onScreen = null; // the chat the page shows, as it says
  const notices = new ChatNotices({
    wanted: () => store.settings.notifyChats,
    sees: (chatId) => chatId === onScreen && inFront(),
    chat: (chatId) => manager.chats.get(chatId),
    open: (chatId) => { showWindow(); send('chat:show', chatId); },
    answer: (a) => manager.permission(a),
    show: showToast,
  });
  // What was said about a chat goes once the user is looking at it.
  const looked = () => { if (onScreen && inFront()) notices.seen(onScreen); };
  const manager = new ChatManager({
    userData,
    store,
    isDefaultDir,
    snapshot: (id) => { const m = monitors.get(id); return m ? m.snapshot() : null; },
    emit: (event) => { send('chat:event', event); notices.onEvent(event); },
    listSessions: (accounts) => sessions.listSessions(accounts),
    isOpen: (sessionId) => sessions.isOpen(store.accounts, sessionId),
    findTranscript,
    realProjects: (acc) => real(path.join(acc.configDir, 'projects')),
    secrets: new Secrets(path.join(userData, 'hub-secrets.json'), safeStorage),
    ollama,
    ollamaUrl: () => (store.data.hub && store.data.hub.ollamaUrl) || ollama.DEFAULT_URL,
  });

  // Videos in a chat: tally-media://file/<token>, only for files the engine approved.
  if (protocol) protocol.handle('tally-media', (req) => {
    const f = manager.media.get(new URL(req.url).pathname.slice(1));
    if (!f) return new Response(null, { status: 404 });
    let size;
    try { size = fs.statSync(f.path).size; } catch { return new Response(null, { status: 404 }); }
    const part = partOf(size, req.headers.get('range'));
    if (part.status === 416) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const headers = { 'Content-Type': f.mime, 'Accept-Ranges': 'bytes', 'Content-Length': String(part.end - part.start + 1), 'X-Content-Type-Options': 'nosniff' };
    if (part.status === 206) headers['Content-Range'] = `bytes ${part.start}-${part.end}/${size}`;
    return new Response(Readable.toWeb(fs.createReadStream(f.path, { start: part.start, end: part.end })), { status: part.status, headers });
  });

  const handle = (channel, fn) => ipcMain.handle(channel, (_e, arg) => fn(arg || {}));
  // A sandboxed preload cannot require app files, so it asks once, when a page loads.
  ipcMain.on('app:shared', (e) => { e.returnValue = { currentModels: CURRENT_MODELS, answerStyles: ANSWER_STYLES, language: I18N.language }; });
  ipcMain.on('chat:on-screen', (_e, chatId) => { onScreen = chatId ? String(chatId) : null; looked(); });
  handle('chat:accounts', () => manager.accounts());
  ipcMain.handle('chat:models', (_e, accountId) => manager.models(accountId));
  ipcMain.handle('chat:projects', (_e, accountId) => manager.projects(accountId));
  handle('chat:create', (a) => manager.create(a));
  ipcMain.handle('chat:open', (_e, chatId) => manager.open(chatId));
  handle('chat:send', (a) => manager.send(a));
  ipcMain.handle('chat:stop', (_e, chatId) => manager.stop(chatId));
  ipcMain.handle('chat:compact', (_e, chatId) => manager.compact(chatId));
  handle('chat:branch', (a) => manager.branch(a));
  handle('chat:set-model', (a) => manager.setModel(a));
  handle('chat:set-effort', (a) => manager.setEffort(a));
  handle('chat:use-account', (a) => manager.useAccount(a));
  handle('chat:set-mode', (a) => manager.setMode(a));
  handle('chat:edit', (a) => manager.edit(a));
  ipcMain.handle('chat:image', (_e, id) => manager.image(id));
  handle('chat:file-image', (a) => manager.fileImage(a));
  handle('chat:show-image', async (a) => { const f = await manager.fileImage(a); if (f) shell.showItemInFolder(f.path); return !!f; });
  // A file Claude changed: in the code editor, at its line, or in its folder. The name of the
  // editor is for the button.
  const editor = () => findEditor((link) => app.getApplicationNameForProtocol(link));
  handle('chat:editor', () => (editor() || {}).name || null);
  handle('chat:open-file', async ({ file, line, folder }) => {
    const p = localFile(file);
    const ed = folder ? null : editor();
    if (!p) return false;
    if (ed) await shell.openExternal(linkTo(ed.scheme, p, Number(line) || 0)); else shell.showItemInFolder(p);
    return true;
  });
  handle('chat:rename', (a) => manager.rename(a));
  ipcMain.handle('chat:remove', (_e, chatId) => manager.remove(chatId));
  handle('chat:route-suggest', (a) => manager.routeSuggest(a));
  handle('chat:permission', (a) => manager.permission(a));
  handle('chat:forget-tools', (a) => manager.forgetTools(a));
  handle('chat:set-answers', (a) => manager.setAnswers(a));
  handle('chat:edit-summary', (a) => manager.editSummary(a));
  // The chat as a Markdown file, saved where the user picks.
  handle('chat:export', async (a) => {
    const r = await manager.exportMarkdown(a);
    const pick = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow() || undefined, {
      title: tr('Export chat'),
      defaultPath: path.join(app.getPath('documents'), `${fileName(r.title)}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(pick.filePath, r.markdown, 'utf8');
    return { ok: true, file: pick.filePath };
  });
  handle('chat:commands', (a) => manager.commands(a));
  handle('chat:files', (a) => manager.files(a));
  handle('chat:attach', (a) => manager.attach(a));
  ipcMain.handle('chat:detach', (_e, ids) => manager.detach(ids));
  handle('chat:savings', () => manager.savings.summary());
  handle('chat:settings', () => manager.chats.settings());
  handle('chat:settings-set', (a) => manager.chats.updateSettings(a));

  return { manager, looked, stop: () => { notices.stop(); manager.closeAll(); } };
}

module.exports = { registerChat };
