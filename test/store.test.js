'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { tmpDir, write } = require('./helpers');

// The store reads the home folder at load time, so point it at a sandbox first.
const home = tmpDir('home');
process.env.TALLY_HOME = home;
delete process.env.CLAUDE_CONFIG_DIR; // the runner may itself be inside a Claude Code session
const { Store, DEFAULT_DIR, newManagedDir } = require('../src/core/store');

test('discovers signed-in Claude Code folders and remembers removals', () => {
  write(path.join(home, '.claude', '.credentials.json'), '{}');
  write(path.join(home, '.claude-work', '.credentials.json'), '{}');
  write(path.join(home, '.claude-accounts', 'client', '.credentials.json'), '{}');
  write(path.join(home, '.claude-empty', 'settings.json'), '{}');
  const store = new Store(tmpDir('userdata'));
  const added = store.discover();
  assert.deepEqual(added.map((a) => a.label).sort(), ['Client', 'Main', 'Work']);
  assert.equal(store.findByDir(DEFAULT_DIR).label, 'Main');

  const work = store.accounts.find((a) => a.label === 'Work');
  store.remove(work.id);
  assert.equal(store.discover().length, 0, 'removed folders are not re-added');
  assert.equal(new Set(store.accounts.map((a) => a.color)).size, store.accounts.length, 'colors are unique');
});

test('persists settings and creates unique managed folders', () => {
  const ud = tmpDir('userdata2');
  const s1 = new Store(ud);
  s1.updateSettings({ interval: 120 });
  s1.flush();
  assert.equal(new Store(ud).settings.interval, 120);
  assert.equal(new Store(ud).settings.shareHistory, true);
  const a = newManagedDir('My Client');
  const b = newManagedDir('My Client');
  assert.notEqual(a, b);
  assert.match(path.basename(a), /^my-client/);
});

test('an isolated profile ignores the CLAUDE_CONFIG_DIR of the running session', () => {
  const outside = tmpDir('outside');
  write(path.join(outside, '.credentials.json'), '{}');
  process.env.CLAUDE_CONFIG_DIR = outside;
  try {
    const store = new Store(tmpDir('userdata3'));
    store.discover();
    assert.equal(store.findByDir(outside), undefined);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test('moves first-theme default colors to the onyx palette once, keeping custom ones', () => {
  const fs = require('fs');
  const ud = tmpDir('theme');
  fs.writeFileSync(path.join(ud, 'tally.json'), JSON.stringify({
    accounts: [
      { id: 'a', configDir: 'x', label: 'A', color: '#FF8A5B' },
      { id: 'b', configDir: 'y', label: 'B', color: '#8b7cff' },
      { id: 'c', configDir: 'z', label: 'C', color: '#123456' },
    ],
  }));
  const s = new Store(ud);
  assert.deepEqual(s.accounts.map((a) => a.color), ['#F4F4F5', '#BDBDC4', '#123456']);
  s.accounts[0].color = '#FF8A5B'; // picked again after the migration
  s.flush();
  assert.equal(new Store(ud).accounts[0].color, '#FF8A5B', 'runs only once');
});
