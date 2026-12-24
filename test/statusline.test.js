'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const integration = require('../src/core/integration');
const { render } = require('../resources/tally-statusline');
const { tmpDir, write } = require('./helpers');

const SCRIPT = path.join(__dirname, '..', 'resources', 'tally-statusline.js');
const at = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

function snap(dir) {
  return {
    generatedAt: Date.now(),
    accounts: [
      { id: 'a', label: 'Main', configDir: path.join(dir, '.claude'), isDefault: true, plan: 'Pro', status: 'ok', session: { percent: 23.4, resetsAt: at(2.2) }, weekly: { percent: 91, resetsAt: at(40) } },
      { id: 'b', label: 'Client', configDir: path.join(dir, 'client'), isDefault: false, plan: 'Max 5x', status: 'ok', session: { percent: 5, resetsAt: at(-1) }, weekly: { percent: 10, resetsAt: at(80) } },
      { id: 'c', label: 'Old', configDir: path.join(dir, 'old'), isDefault: false, plan: 'Pro', status: 'signed_out' },
    ],
  };
}

test('shows the plan and limits of the account of the running session', () => {
  const dir = tmpDir('sl');
  const s = snap(dir);
  const plain = { useColor: false };
  assert.equal(render(s, { model: { display_name: 'Opus' } }, { ...plain, env: {} }), 'Opus · Main (Pro) · session 23% (2h 12m) · week 91%');
  assert.equal(render(s, {}, { ...plain, env: { CLAUDE_CONFIG_DIR: path.join(dir, 'client') } }), 'Client (Max 5x) · week 10%', 'a session window that already reset is left out');
  assert.equal(render(s, {}, { ...plain, env: { CLAUDE_CONFIG_DIR: path.join(dir, 'old') } }), 'Old (Pro) · sign in needed');
  assert.equal(render(s, {}, { ...plain, env: { CLAUDE_CONFIG_DIR: path.join(dir, 'unknown') } }), 'Tally: account not tracked');
  assert.ok(render(s, {}, { env: {} }).includes('\u001b[31mweek 91%'), 'a limit near the end is red');
  const old = { ...s, generatedAt: Date.now() - 3 * 3600 * 1000 };
  assert.match(render(old, {}, { ...plain, env: {} }), /as of 3h 0m ago$/);
});

test('the script reads stdin, the snapshot and runs a chained status line first', () => {
  const dir = tmpDir('sl-run');
  const file = path.join(dir, 'claude-code.json');
  fs.writeFileSync(file, JSON.stringify(snap(dir)));
  const chain = Buffer.from(`"${process.execPath}" -e "console.log('MINE')"`).toString('base64');
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ model: { display_name: 'Sonnet' } }),
    encoding: 'utf8',
    env: { ...process.env, TALLY_INTEGRATION: file, TALLY_STATUSLINE_CHAIN: chain, CLAUDE_CONFIG_DIR: '' },
  });
  assert.match(r.stdout, /^MINE {2}│ {2}Sonnet · Main \(Pro\)/);
  const missing = spawnSync(process.execPath, [SCRIPT], { input: '', encoding: 'utf8', env: { ...process.env, TALLY_INTEGRATION: path.join(dir, 'none.json'), TALLY_STATUSLINE_CHAIN: '' } });
  assert.match(missing.stdout, /no data yet/);
});

test('turning it on never replaces a status line of your own without asking, and restores it', () => {
  const dir = tmpDir('sl-config');
  const cfg = path.join(dir, 'acc');
  const file = path.join(cfg, 'settings.json');
  const mine = { type: 'command', command: 'my-line.sh' };
  write(file, JSON.stringify({ model: 'opus', statusLine: mine }));
  assert.equal(integration.statusLineStatus(cfg).state, 'other');
  assert.throws(() => integration.enableStatusLine(cfg, '"tally-statusline.cmd"'), (e) => e.code === 'HAS_STATUS_LINE');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).statusLine, mine, 'untouched without a choice');

  const r = integration.enableStatusLine(cfg, '"C:/T/tally-statusline.cmd"', { mode: 'chain' });
  assert.deepEqual(r.previous, mine);
  assert.ok(fs.existsSync(r.backup));
  let data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.statusLine.command, '"C:/T/tally-statusline.cmd"');
  assert.equal(data.model, 'opus', 'other settings are kept');
  assert.equal(integration.statusLineStatus(cfg).state, 'ours');

  integration.disableStatusLine(cfg, r.previous);
  data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(data.statusLine, mine);
});

test('without a previous status line, turning it off removes the key', () => {
  const dir = tmpDir('sl-fresh');
  const cfg = path.join(dir, 'acc');
  integration.enableStatusLine(cfg, '"tally-statusline.sh"');
  assert.equal(integration.statusLineStatus(cfg).state, 'ours');
  integration.disableStatusLine(cfg, null);
  assert.equal(integration.statusLineStatus(cfg).state, 'none');
});

test('the launcher sets Node mode and the data file for both shells', () => {
  const dir = tmpDir('sl-launch');
  const paths = { exe: 'C:\\Program Files\\Tally\\Tally.exe', statusline: 'C:\\T\\tally-statusline.js' };
  const win = integration.writeStatusLineLauncher(path.join(dir, 'w'), paths, 'C:\\data\\claude-code.json', { platform: 'win32', chain: { command: 'mine.cmd' } });
  assert.match(win, /^".*tally-statusline\.cmd"$/);
  assert.doesNotMatch(win, /\\/, 'forward slashes work in cmd and Git Bash');
  const cmd = fs.readFileSync(path.join(dir, 'w', 'tally-statusline.cmd'), 'utf8');
  assert.match(cmd, /set ELECTRON_RUN_AS_NODE=1/);
  assert.match(cmd, /"C:\\Program Files\\Tally\\Tally\.exe" "C:\\T\\tally-statusline\.js"/);
  assert.match(cmd, new RegExp('TALLY_STATUSLINE_CHAIN=' + Buffer.from('mine.cmd').toString('base64')));
  const sh = integration.writeStatusLineLauncher(path.join(dir, 's'), paths, '/data/it\'s.json', { platform: 'linux' });
  const body = fs.readFileSync(sh.slice(1, -1), 'utf8');
  assert.match(body, /export TALLY_INTEGRATION='\/data\/it'\\''s\.json'/);
});
