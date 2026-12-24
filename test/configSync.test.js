'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sync = require('../src/core/configSync');
const { tmpDir, write } = require('./helpers');

function setup() {
  const root = tmpDir('sync');
  const src = { configDir: path.join(root, 'src'), isDefault: false, label: 'Main' };
  const dst = { configDir: path.join(root, 'dst'), isDefault: false, label: 'Client' };
  write(path.join(src.configDir, 'settings.json'), JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(npm test)'] }, env: { A: '1' } }));
  write(path.join(src.configDir, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' }, linear: { command: 'lin' } }, oauthAccount: { emailAddress: 'x@y.z' } }));
  write(path.join(src.configDir, 'agents', 'reviewer.md'), 'review');
  write(path.join(src.configDir, 'commands', 'ship.md'), 'ship v2');
  write(path.join(src.configDir, 'skills', 'pdf', 'SKILL.md'), 'skill');
  write(path.join(src.configDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"secret"}}');
  write(path.join(src.configDir, 'projects', 'p', 's.jsonl'), 'chat');

  write(path.join(dst.configDir, 'settings.json'), JSON.stringify({ model: 'sonnet', theme: 'dark' }));
  write(path.join(dst.configDir, '.claude.json'), JSON.stringify({ projects: { x: {} }, mcpServers: { github: { command: 'old' } } }));
  write(path.join(dst.configDir, 'commands', 'ship.md'), 'ship v1');
  write(path.join(dst.configDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"mine"}}');
  return { src, dst };
}

const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const ALL = { settingsKeys: ['model', 'permissions'], mcpServers: ['github', 'linear'], dirs: ['agents', 'commands', 'skills'] };

test('lists what the source account can share, never its sign-in', () => {
  const { src } = setup();
  const o = sync.options(src);
  assert.deepEqual(o.settingsKeys, ['env', 'model', 'permissions']);
  assert.deepEqual(o.mcpServers, ['github', 'linear']);
  assert.deepEqual(o.dirs, { agents: 1, commands: 1, skills: 1 });
});

test('the preview tells what would be added, updated or is already the same', () => {
  const { src, dst } = setup();
  const p = sync.plan(src, dst, ALL);
  const by = Object.fromEntries(p.changes.map((c) => [c.kind + ':' + c.name.replace(/\\/g, '/'), c.action]));
  assert.equal(by['setting:model'], 'update');
  assert.equal(by['setting:permissions'], 'add');
  assert.equal(by['mcp:github'], 'update');
  assert.equal(by['mcp:linear'], 'add');
  assert.equal(by['file:commands/ship.md'], 'update');
  assert.equal(by['file:skills/pdf/SKILL.md'], 'add');
  assert.throws(() => sync.plan(src, src, ALL), /same account/);
});

test('applying copies only what was chosen and keeps sign-ins, chats and other settings', () => {
  const { src, dst } = setup();
  const r = sync.apply(src, dst, ALL, { label: 'Main' });
  assert.equal(r.changed, 7);
  const s = json(path.join(dst.configDir, 'settings.json'));
  assert.equal(s.model, 'opus');
  assert.equal(s.theme, 'dark', 'keys not chosen are kept');
  assert.equal(s.env, undefined, 'env was not chosen');
  const c = json(path.join(dst.configDir, '.claude.json'));
  assert.deepEqual(Object.keys(c.mcpServers).sort(), ['github', 'linear']);
  assert.ok(c.projects.x, 'the rest of .claude.json is kept');
  assert.equal(c.oauthAccount, undefined, 'the source account identity is not copied');
  assert.equal(fs.readFileSync(path.join(dst.configDir, 'commands', 'ship.md'), 'utf8'), 'ship v2');
  assert.match(fs.readFileSync(path.join(dst.configDir, '.credentials.json'), 'utf8'), /mine/);
  assert.equal(fs.existsSync(path.join(dst.configDir, 'projects')), false);
  assert.equal(sync.apply(src, dst, ALL).changed, 0, 'a second sync has nothing to do');
});

test('undo puts back every value and file, and removes what was added', () => {
  const { src, dst } = setup();
  const r = sync.apply(src, dst, ALL, { label: 'Main' });
  const list = sync.backups(dst);
  assert.equal(list.length, 1);
  assert.equal(list[0].from, 'Main');
  sync.undo(dst, r.stamp);
  const s = json(path.join(dst.configDir, 'settings.json'));
  assert.equal(s.model, 'sonnet');
  assert.equal(s.permissions, undefined);
  const c = json(path.join(dst.configDir, '.claude.json'));
  assert.deepEqual(c.mcpServers, { github: { command: 'old' } });
  assert.equal(fs.readFileSync(path.join(dst.configDir, 'commands', 'ship.md'), 'utf8'), 'ship v1');
  assert.equal(fs.existsSync(path.join(dst.configDir, 'agents', 'reviewer.md')), false);
  assert.equal(sync.backups(dst)[0].undone, true);
  assert.throws(() => sync.undo(dst, r.stamp), /already undone/);
  assert.throws(() => sync.undo(dst, '../../x'), /Invalid/);
});
