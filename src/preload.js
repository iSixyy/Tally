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
  // v1.3 features talk to their own handlers; only "v13:" channels are reachable.
  v13: (channel, ...args) => (/^v13:[a-z:-]+$/.test(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error('Unknown channel'))),
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onWindowState: (fn) => ipcRenderer.on('window:state', (_e, s) => fn(s)),
  // v1.2 features: channels are prefixed with "x:" in the main process (src/v12.js).
  x: {
    invoke: (ch, payload) => (/^[a-z-]+$/.test(ch) ? ipcRenderer.invoke('x:' + ch, payload) : Promise.reject(new Error('bad channel'))),
    on: (ch, fn) => { if (/^[a-z-]+$/.test(ch)) ipcRenderer.on('x:' + ch, (_e, d) => fn(d)); },
  },
  // AI Hub page (src/hub.js)
  hub: {
    tools: invoke('hub:tools'),
    guides: invoke('hub:guides'),
    download: invoke('hub:download'),
    runGuideStep: (id, index) => ipcRenderer.invoke('hub:guide-run', { id, index }),
    open: invoke('hub:open'),
    keys: invoke('hub:keys'),
    setKey: (name, value) => ipcRenderer.invoke('hub:key-set', { name, value }),
    deleteKey: invoke('hub:key-delete'),
    spend: invoke('hub:spend'),
    settings: invoke('hub:settings'),
    setSettings: invoke('hub:settings-set'),
    ollama: invoke('hub:ollama'),
    searchStatus: invoke('hub:search-status'),
    buildSearch: invoke('hub:search-build'),
    cancelSearch: invoke('hub:search-cancel'),
    search: invoke('hub:search'),
    weekly: invoke('hub:weekly'),
    generateWeekly: invoke('hub:weekly-generate'),
    onSearchProgress: (fn) => ipcRenderer.on('hub:search-progress', (_e, p) => fn(p)),
  },
});
