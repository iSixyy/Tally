'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { shortcutTarget } = require('../src/core/shortcut');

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

test('a shortcut that works is left alone', () => {
  assert.equal(on(kept), null);
  assert.equal(on(installed), null, 'it belongs to the installed version');
  assert.equal(on(running, { env: {} }), null, 'not started from the single exe');
});
