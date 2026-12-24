'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('tally', {
  getState: invoke('state:get'),
  updateSettings: invoke('settings:update'),
  setSharedHistory: invoke('history:set-shared'),
  discover: invoke('account:discover'),
  importAccount: invoke('account:import'),
  createAccount: invoke('account:create'),
  updateAccount: (id, patch) => ipcRenderer.invoke('account:update', { id, patch }),
  removeAccount: invoke('account:remove'),
  reorder: invoke('account:reorder'),
  refresh: invoke('account:refresh'),
  refreshAll: invoke('account:refresh-all'),
  openTerminal: (id, folder, mode, remember) => ipcRenderer.invoke('account:terminal', { id, folder, mode, remember }),
  listProjects: invoke('account:projects'),
  folderInfo: (id, folder) => ipcRenderer.invoke('account:folder-info', { id, folder }),
  listSessions: invoke('sessions:list'),
  openSession: (id, accountId) => ipcRenderer.invoke('sessions:open', { id, accountId }),
  copySession: (id, what) => ipcRenderer.invoke('sessions:copy', { id, what }),
  exportSessions: invoke('sessions:export'),
  renameSession: (id, name) => ipcRenderer.invoke('sessions:rename', { id, name }),
  login: invoke('account:login'),
  openFolder: invoke('account:folder'),
  pickWorkDir: invoke('account:pick-workdir'),
  openUrl: invoke('open:url'),
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onWindowState: (fn) => ipcRenderer.on('window:state', (_e, s) => fn(s)),
  // AI Hub page (src/hub.js)
  hub: {
    tools: invoke('hub:tools'),
    open: invoke('hub:open'),
    keys: invoke('hub:keys'),
    setKey: (name, value) => ipcRenderer.invoke('hub:key-set', { name, value }),
    deleteKey: invoke('hub:key-delete'),
    spend: invoke('hub:spend'),
    settings: invoke('hub:settings'),
    setSettings: invoke('hub:settings-set'),
    ollama: invoke('hub:ollama'),
  },
});
