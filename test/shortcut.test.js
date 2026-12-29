'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { INSTALLED, DEVELOPMENT, shortcutTarget, developmentShortcut } = require('../src/core/shortcut');

const kept = 'D:\\Apps\\Tally.exe';
const running = 'C:\\Temp\\abc\\Tally.exe';
const installed = 'C:\\Programs\\Tally\\Tally.exe';
const on = (current, { env = { PORTABLE_EXECUTABLE_FILE: kept }, files = [kept, running, installed] } = {}) => shortcutTarget(current, { env, running, exists: (p) => files.includes(p) });

test('a shortcut to the temporary copy is pointed at the exe the user keeps', () => {
  assert.equal(on(running), kept);
  assert.equal(on(running.toUpperCase()), kept);
  assert.equal(on('C:\\Temp\\old\\Tally.exe'), kept, 'left by an earlier run');
  assert.equal(on('C:\\Temp\\old\\Tally.exe', { files: [kept, running, 'C:\\Temp\\old\\Tally.exe'] }), kept, 'the earlier run was killed, so its folder is still there');
});

test('the temporary folder is the same one with its short name', () => {
  const real = (dir) => dir.replace('JOHNDO~1', 'John Doe');
  const env = { PORTABLE_EXECUTABLE_FILE: kept };
  assert.equal(shortcutTarget('C:\\Users\\John Doe\\Temp\\abc\\Tally.exe', { env, running: 'C:\\Users\\JOHNDO~1\\Temp\\abc\\Tally.exe', exists: () => true, real }), kept);
});

test('a shortcut that works is left alone', () => {
  assert.equal(on(kept), null);
  assert.equal(on(installed), null, 'it belongs to the installed version');
  assert.equal(on(running, { env: {} }), null, 'not started from the single exe');
});

const electron = 'D:\\tally\\node_modules\\electron\\dist\\electron.exe';
const logo = 'D:\\tally\\build\\icon.ico';

test('the shortcut of a development run gives the identity back to the installed app', () => {
  assert.notEqual(DEVELOPMENT.appUserModelId, INSTALLED.appUserModelId);
  assert.notEqual(DEVELOPMENT.toastActivatorClsid, INSTALLED.toastActivatorClsid);
  assert.deepEqual(developmentShortcut({ target: electron, ...INSTALLED, icon: '' }, null), { target: electron, ...DEVELOPMENT });
  assert.deepEqual(developmentShortcut({ target: electron, ...DEVELOPMENT, toastActivatorClsid: INSTALLED.toastActivatorClsid, icon: '' }, null), { target: electron, ...DEVELOPMENT }, 'the click on a notification is not its own yet');
  assert.equal(developmentShortcut({ target: electron, ...DEVELOPMENT, icon: '' }, null), null, 'already done');
});

test('a development run shows the logo of Tally instead of the one of Electron', () => {
  const wanted = { target: electron, ...DEVELOPMENT, icon: logo, iconIndex: 0 };
  assert.deepEqual(developmentShortcut({ target: electron, ...INSTALLED, icon: '' }, logo), wanted);
  assert.deepEqual(developmentShortcut({ target: electron, ...DEVELOPMENT, icon: '' }, logo), wanted);
  assert.equal(developmentShortcut({ target: electron, ...DEVELOPMENT, icon: logo }, logo), null, 'already done');
});

test('the shortcut of another Electron app in development is left alone', () => {
  assert.equal(developmentShortcut({ target: electron, appUserModelId: 'com.example.other', icon: '' }, logo), null);
  assert.equal(developmentShortcut({ target: electron, icon: '' }, logo), null, 'without an identity');
});
