'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageScript } = require('./helpers');

const Pick = pageScript('pick.js', 'Pick');
const Complete = pageScript('complete.js', 'Complete', { Pick });
const plain = (x) => JSON.parse(JSON.stringify(x)); // objects of the page script come from another realm
const at = (marked) => { const caret = marked.indexOf('|'); return plain(Complete.at(marked.replace('|', ''), caret)); };

test('"/" opens the commands only as the first word of the message', () => {
  assert.deepEqual(at('/|'), { kind: '/', typed: '', start: 0, end: 1 });
  assert.deepEqual(at('/re|view the diff'), { kind: '/', typed: 're', start: 0, end: 7 }, 'the whole word is replaced');
  assert.equal(at('/review |'), null, 'now come the arguments');
  assert.equal(at('look at /re|'), null);
  assert.equal(at('/usr/lo|cal'), null, 'a path, not a command');
  assert.equal(at('/us|r/local'), null);
});

test('"@" opens the files at the start of any word', () => {
  assert.deepEqual(at('@|'), { kind: '@', typed: '', start: 0, end: 1 });
  assert.deepEqual(at('read @src/ch| please'), { kind: '@', typed: 'src/ch', start: 5, end: 12 });
  assert.deepEqual(at('read @"my docs/a| b.txt" now'), { kind: '@', typed: 'my docs/a', start: 5, end: 23 }, 'quotes for paths with spaces');
  assert.equal(at('me@example.com|'), null, 'an address');
  assert.equal(at('@src/chat.js |'), null, 'finished');
});

test('a cited file ends the name; a folder stays open to go on inside it', () => {
  assert.equal(Complete.cite('src/chat.js'), '@src/chat.js ');
  assert.equal(Complete.cite('src/'), '@src/');
  assert.equal(Complete.cite('my docs/a b.txt'), '@"my docs/a b.txt" ');
  assert.equal(Complete.cite('my docs/'), '@"my docs/');
  // What it writes for a folder is understood again as a name being written.
  assert.equal(Complete.at('@"my docs/', 10).typed, 'my docs/');
});

test("the user's own commands come first, and the name counts more than the description", () => {
  const items = [
    { name: 'init', description: 'Create a CLAUDE.md', from: 'claude' },
    { name: 'compact', description: 'Summarise this chat', from: 'tally' },
    { name: 'Careful code review', description: 'Review the changes', from: 'library', body: 'Review…' },
    { name: 'security-review', description: 'Look for holes', from: 'claude' },
    { name: 'deploy', description: 'Ship it after a review', from: 'project' },
  ];
  const names = (typed) => plain(Complete.commands(items, typed)).map((x) => x.name);
  assert.deepEqual(names(''), ['deploy', 'Careful code review', 'compact', 'init', 'security-review']);
  assert.deepEqual(names('review'), ['Careful code review', 'security-review', 'deploy']);
  assert.deepEqual(names('careful-co'), ['Careful code review'], 'a title is typed with dashes');
  assert.deepEqual(names('security-r'), ['security-review']);
  assert.deepEqual(names('zzz'), []);
});

test('what a command takes shows while it is written', () => {
  const items = [{ name: 'review', hint: '[pr number]' }, { name: 'init', hint: '' }];
  assert.equal(Complete.hint('/review 12', items), '/review [pr number]');
  assert.equal(Complete.hint('/review 12\nand look at the tests', items), '', 'already on something else');
  assert.equal(Complete.hint('/review', items), '');
  assert.equal(Complete.hint('/init now', items), '');
  assert.equal(Complete.hint('about /review 12', items), '');
});

test('files the chat worked on are offered first, as paths inside the project', () => {
  const tool = (file_path) => ({ role: 'tool', tools: [{ name: 'Read', input: { file_path } }] });
  const messages = [tool('D:\\Work\\app\\src\\a.js'), { role: 'user', text: 'hi' }, tool('D:\\Work\\other\\b.js'), tool('d:/work/app/README.md'), tool('D:\\Work\\app\\src\\a.js'), { role: 'tool', tools: [{ name: 'Bash', input: { command: 'ls' } }] }];
  assert.deepEqual(plain(Complete.recentFiles(messages, 'D:\\Work\\app\\')), ['src/a.js', 'README.md']);
  assert.deepEqual(plain(Complete.recentFiles([], 'D:\\Work\\app')), []);
});

test('typing part of a name finds it, without minding case or accents', () => {
  const found = (typed) => plain(Pick.rank(['Revisión de código', 'Settings', 'Set up sharing', 'Chat settings'], typed, { name: (x) => x }));
  assert.deepEqual(found('revision'), ['Revisión de código']);
  assert.deepEqual(found('SET'), ['Settings', 'Set up sharing', 'Chat settings']);
  assert.deepEqual(found('settings'), ['Settings', 'Chat settings'], 'the exact name first');
  assert.deepEqual(found('codigo rev'), ['Revisión de código'], 'words in any order');
  assert.equal(Pick.score('Compact', 'summary', 'Makes a summary') > 0, true, 'also by its description');
  assert.equal(Pick.score('Compact', 'zebra', 'Makes a summary'), 0);
});
