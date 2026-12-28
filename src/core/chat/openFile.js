'use strict';
// Opening a file Claude changed, at the line it changed. A code editor is asked to do it, with
// the link it registers in Windows. A file is never started: opening a script would run it.

const fs = require('fs');
const path = require('path');
const { isRemote } = require('./changes');

// Editors that open <name>://file/<path>:<line>, in the order they are looked for.
const EDITORS = [['vscode', 'VS Code'], ['cursor', 'Cursor'], ['windsurf', 'Windsurf'], ['vscode-insiders', 'VS Code Insiders'], ['vscodium', 'VSCodium']];

// appFor(link): the program that opens a kind of link, '' without one. Gives { scheme, name } or null.
function findEditor(appFor) {
  for (const [scheme, name] of EDITORS) {
    try { if (appFor(`${scheme}://`)) return { scheme, name }; } catch { /* not there */ }
  }
  return null;
}

function linkTo(scheme, file, line) {
  const p = file.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([a-z])%3A/i, '$1:');
  return `${scheme}://file/${p.replace(/^\/+/, '')}${line > 0 ? `:${Math.floor(line)}` : ''}`;
}

// A file of this computer, or null. Network paths are refused: just looking at one can send a
// Windows sign-in to another computer.
function localFile(file) {
  const p = String(file || '');
  if (!path.isAbsolute(p) || p.includes('\0') || isRemote(p)) return null;
  try {
    const real = fs.realpathSync.native(p);
    return !isRemote(real) && fs.statSync(real).isFile() ? real : null;
  } catch { return null; }
}

module.exports = { findEditor, linkTo, localFile };
