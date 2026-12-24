'use strict';
// Main-process side of the AI Hub page: other AI tools, API spend, local models,
// smart chat search and the weekly summary. Kept apart from main.js on purpose.

const { AiTools, DASHBOARDS } = require('./core/aitools');

// Links the hub may open in the browser: the dashboards it points to.
const OPENABLE = [
  ...Object.values(DASHBOARDS),
];

// ctx: { ipcMain, shell, app, getStore }
function register({ ipcMain, shell }) {
  const tools = new AiTools();

  ipcMain.handle('hub:tools', () => tools.list());

  ipcMain.handle('hub:open', (_e, url) => {
    if (OPENABLE.includes(url)) shell.openExternal(url);
    return OPENABLE.includes(url);
  });
}

module.exports = { register, OPENABLE };
