'use strict';
// Electron needs a Start menu shortcut to show notifications and writes it itself, pointing at
// the running program. Tally.exe runs from a temporary folder that is removed on exit, so that
// shortcut would stop working.

const fs = require('fs');
const path = require('path');

// Each run unpacks to its own folder, next to those of other runs.
const unpackedIn = (exe) => path.win32.dirname(path.win32.dirname(exe)).toLowerCase();

// The exe the shortcut should open, or null if it is fine as it is.
function shortcutTarget(current, { env = process.env, running = process.execPath, exists = fs.existsSync } = {}) {
  const kept = env.PORTABLE_EXECUTABLE_FILE;
  if (!kept) return null;
  const temporary = unpackedIn(current) === unpackedIn(running);
  return temporary || !exists(current) ? kept : null;
}

module.exports = { shortcutTarget };
