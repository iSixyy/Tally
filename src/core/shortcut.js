'use strict';
// Electron needs a Start menu shortcut to show notifications and writes it itself, pointing at
// the running program. Tally.exe runs from a temporary folder that is removed on exit, so that
// shortcut would stop working.
//
// Windows also takes the name and the logo it shows on the taskbar and in notifications from the
// shortcut with the identity of the app. Development runs write Electron.lnk, so they need an identity
// of their own: with the one of the installed app, Tally showed up as "Electron" and with its logo.

const fs = require('fs');
const path = require('path');
const sharing = require('./sharing');

// The second one is what a click on a notification opens when the app is closed.
const INSTALLED = { appUserModelId: 'local.tally.monitor', toastActivatorClsid: '{37245E5C-3760-419D-B4A4-2B79EFE8F63E}' };
const DEVELOPMENT = { appUserModelId: INSTALLED.appUserModelId + '.dev', toastActivatorClsid: '{0C345D9C-35FA-4BEA-B601-05DACEEDB24B}' };

// Each run unpacks to its own folder, next to those of other runs. Windows can give the same
// place with short names (C:\Users\JOHNDO~1), so it is the real one that is compared.
function unpackedIn(exe, real) {
  const dir = path.win32.dirname(path.win32.dirname(exe));
  return (real(dir) || dir).toLowerCase();
}

// The exe the shortcut should open, or null if it is fine as it is.
function shortcutTarget(current, { env = process.env, running = process.execPath, exists = fs.existsSync, real = sharing.real } = {}) {
  const kept = env.PORTABLE_EXECUTABLE_FILE;
  if (!kept) return null;
  const temporary = unpackedIn(current, real) === unpackedIn(running, real);
  return temporary || !exists(current) ? kept : null;
}

// What to change in Electron.lnk, or null to leave it alone. Every Electron app in development uses
// that same file, so it is only ours if it has one of our identities. logo: the icon to give it.
function developmentShortcut({ target, appUserModelId, toastActivatorClsid, icon }, logo) {
  const ours = [INSTALLED, DEVELOPMENT].some((identity) => identity.appUserModelId === appUserModelId);
  const done = appUserModelId === DEVELOPMENT.appUserModelId && toastActivatorClsid === DEVELOPMENT.toastActivatorClsid && (!logo || icon === logo);
  return !ours || done ? null : { target, ...DEVELOPMENT, ...(logo ? { icon: logo, iconIndex: 0 } : {}) };
}

module.exports = { INSTALLED, DEVELOPMENT, shortcutTarget, developmentShortcut };
