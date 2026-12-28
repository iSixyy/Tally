'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, write } = require('./helpers');
const { fromCli, fromFolder, merge, frontmatter } = require('../src/core/chat/commands');
const files = require('../src/core/chat/files');

test('commands of Claude Code: the user\'s own first, without the ones Tally does its own way', () => {
  const list = fromCli([
    { name: 'context', description: 'Show context', builtin: true },
    { name: 'compact', builtin: true }, { name: 'model', builtin: true }, { name: '__remote-workflow', builtin: true },
    { name: 'global', description: 'Global one (user)', descriptionEnding: ' (user)', source: 'user' },
    { name: 'tools:lint', description: 'From a plugin' },
    { name: 'review', description: 'Review the\n code (project)', descriptionEnding: ' (project)', argumentHint: '[file]', source: 'project' },
    { name: 'bad name' }, null,
  ]);
  assert.deepEqual(list.map((c) => [c.name, c.from]), [['review', 'project'], ['global', 'user'], ['tools:lint', 'plugin'], ['context', 'claude']]);
  assert.deepEqual(list[0], { name: 'review', description: 'Review the code', hint: '[file]', from: 'project' });
  assert.deepEqual(fromCli(undefined), []);
});

test('commands and skills of a project are read from its files, up to the root of the repository', () => {
  const root = tmpDir('cmds');
  const repo = path.join(root, 'repo');
  write(path.join(root, '.claude', 'commands', 'outside.md'), 'Not in the repository');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  write(path.join(repo, '.claude', 'commands', 'ship.md'), '---\ndescription: "Ship it"\nargument-hint: [version]\n---\nDo it');
  write(path.join(repo, '.claude', 'commands', 'db', 'reset.md'), '# Reset the database\n\nSteps');
  write(path.join(repo, '.claude', 'skills', 'audit', 'SKILL.md'), '---\nname: audit\ndescription: >\n  Checks\n  everything\n---\n');
  write(path.join(repo, '.claude', 'skills', 'inner', 'SKILL.md'), '---\nuser-invocable: false\n---\n');
  const deep = path.join(repo, 'packages', 'web');
  write(path.join(deep, '.claude', 'commands', 'ship.md'), 'The closest one');
  const found = Object.fromEntries(fromFolder(deep).map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(found).sort(), ['audit', 'db:reset', 'ship']);
  assert.equal(found.ship.description, 'The closest one');
  assert.equal(found['db:reset'].description, 'Reset the database');
  assert.equal(found.audit.description, 'Checks everything');
  assert.deepEqual(fromFolder(path.join(root, 'nowhere')), []);
  const all = merge(fromFolder(repo), [{ name: 'ship', from: 'user' }, { name: 'context', from: 'claude' }]);
  assert.deepEqual(all.map((c) => [c.name, c.from]), [['audit', 'project'], ['db:reset', 'project'], ['ship', 'project'], ['context', 'claude']]);
  assert.deepEqual(frontmatter('no header').data, {});
});

test('files for "@": what git ignores and private files stay out, the closest name comes first', async () => {
  const dir = tmpDir('files');
  for (const f of ['src/chat.js', 'src/chat/engine.js', 'src/chatty-old.js', 'docs/chat-notes.md', 'logo.png', '.env', 'node_modules/x/chat.js', 'tmp/chat.js', 'build.zip', 'my notes.txt']) write(path.join(dir, f), 'x');
  write(path.join(dir, '.gitignore'), 'tmp/\n');
  const list = await files.list(dir);
  assert.deepEqual([...list].sort(), ['.gitignore', 'docs/chat-notes.md', 'logo.png', 'my notes.txt', 'src/chat.js', 'src/chat/engine.js', 'src/chatty-old.js']);
  assert.deepEqual(files.find(list, 'chat').slice(0, 2), ['src/chat/', 'src/chat.js']);
  assert.equal(files.find(list, 'chjs')[0], 'src/chat.js');
  assert.equal(files.find(list, 'SRC\\cha')[0], 'src/chat/');
  assert.ok(files.find(list, 'src/chat/').includes('src/chat/engine.js') && !files.find(list, 'src/chat/').includes('src/chat/'), 'inside a folder, not the folder again');
  assert.equal(files.find(list, 'src/chat.js')[0], 'src/chat.js', 'a finished name stays first, so Enter sends it');
  assert.deepEqual(files.find(list, 'zzz'), []);
  const start = files.find(list, '', { recent: ['src/chat/engine.js', 'gone.js'] });
  assert.equal(start[0], 'src/chat/engine.js', 'files of the chat first');
  assert.ok(start.includes('src/') && !start.includes('src/chat.js'), 'then what is at the top');
});
