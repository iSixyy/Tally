'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, write } = require('./helpers');
const { diff, changesOf, preview, join } = require('../src/core/chat/changes');

const text = (n, change = {}) => Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

// The new text, from the old one and a diff that has all its lines.
function apply(before, d) {
  const lines = before.split('\n').slice(0, -1);
  let shift = 0;
  for (const h of d.hunks) {
    const old = h.lines.filter((l) => l[0] !== '+').map((l) => l.slice(1));
    const next = h.lines.filter((l) => l[0] !== '-').map((l) => l.slice(1));
    assert.deepEqual(lines.slice(h.b - 1, h.b - 1 + old.length), old, 'the lines of a hunk are where it says');
    assert.equal(h.b - h.a, shift);
    lines.splice(h.b - 1, old.length, ...next);
    shift += next.length - old.length;
  }
  return lines.map((l) => l + '\n').join('');
}

test('a diff has the lines that changed, their numbers and three lines around them', () => {
  const d = diff(text(20), text(20, { 5: 'five', 6: 'line 6\nnew' }));
  assert.deepEqual([d.added, d.removed, d.cut], [2, 1, undefined]);
  assert.deepEqual(d.hunks, [{ a: 2, b: 2, lines: [' line 2', ' line 3', ' line 4', '-line 5', '+five', ' line 6', '+new', ' line 7', ' line 8', ' line 9'] }]);
  // Changes that are close share a hunk; the others get their own.
  assert.deepEqual(diff(text(30), text(30, { 5: 'x', 12: 'y', 25: 'z' })).hunks.map((h) => [h.a, h.b, h.lines.length]), [[2, 2, 16], [22, 22, 8]]);
});

test('the diff is the shortest one, and it leads to the new text', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  // Length of the longest common subsequence, the slow way.
  const common = (a, b) => {
    let row = new Array(b.length + 1).fill(0);
    for (const x of a) { const next = [0]; b.forEach((y, j) => next.push(x === y ? row[j] + 1 : Math.max(row[j + 1], next[j]))); row = next; }
    return row[b.length];
  };
  for (let i = 0; i < 300; i++) {
    const make = () => Array.from({ length: random(14) }, () => 'abcd'[random(4)]);
    const a = make();
    const b = random(3) ? a.flatMap((l) => (random(4) ? [l] : random(2) ? [] : [l, 'n' + random(3)])) : make();
    const [before, after] = [a, b].map((l) => l.map((x) => x + '\n').join(''));
    const d = diff(before, after);
    const same = common(a, b);
    assert.deepEqual([d.removed, d.added], [a.length - same, b.length - same], JSON.stringify([a, b]));
    assert.equal(apply(before, d), after);
  }
});

test('line ends and the mark at the start of a file are not changes', () => {
  assert.deepEqual(diff('a\r\nb\r\n', '\uFEFFa\nb'), { added: 0, removed: 0, hunks: [] });
  assert.deepEqual(diff('a\r\nb\r\n', 'a\nB\n').hunks, [{ a: 1, b: 1, lines: [' a', '-b', '+B'] }]);
});

test('a long diff is cut, and says how much of it is missing', () => {
  const d = diff('', text(1000));
  assert.deepEqual([d.added, d.removed, d.cut, d.hunks[0].lines.length], [1000, 0, 600, 400]);
  assert.equal(diff('', 'x'.repeat(5000)).hunks[0].lines[0], '+' + 'x'.repeat(399) + '…');
  // Two files with nothing in common, and too long to look for it.
  const other = diff(text(3000), Array.from({ length: 3000 }, (_, i) => `other ${i}`).join('\n'));
  assert.deepEqual([other.added, other.removed], [3000, 3000]);
});

test('an edit is read from the details Claude Code keeps with its result', () => {
  const tool = (name, input) => ({ name, input: { file_path: 'D:\\bot\\ping.js', ...input } });
  const patch = [{ oldStart: 4, oldLines: 3, newStart: 4, newLines: 4, lines: [' a', '-b', '+B', '+c', ' d', '\\ No newline at end of file'] }];
  assert.deepEqual(changesOf(tool('Edit'), { filePath: 'D:\\bot\\ping.js', structuredPatch: patch }), [{ path: 'D:\\bot\\ping.js', added: 2, removed: 1, hunks: [{ a: 4, b: 4, lines: [' a', '-b', '+B', '+c', ' d'] }] }]);
  assert.deepEqual(changesOf(tool('Write'), { type: 'create', filePath: 'D:\\bot\\new.js', content: 'x\ny\n', structuredPatch: [] }), [{ path: 'D:\\bot\\new.js', kind: 'new', added: 2, removed: 0, hunks: [{ a: 1, b: 1, lines: ['+x', '+y'] }] }]);
  assert.deepEqual(changesOf(tool('Write'), { type: 'create', filePath: 'D:\\bot\\empty', content: '' }), [{ path: 'D:\\bot\\empty', kind: 'new', added: 0, removed: 0, hunks: [] }]);
  assert.equal(changesOf(tool('Write', { content: 'x' }), { type: 'update', filePath: 'D:\\bot\\new.js', content: 'x', structuredPatch: [] }), null, 'the same content again');
  assert.equal(changesOf(tool('Edit', { old_string: 'a', new_string: 'b' }), 'Error: String to replace not found', { failed: true }), null);
  // A cell of a notebook, and a subagent or an old chat that only left what was asked.
  assert.deepEqual(changesOf({ name: 'NotebookEdit', input: {} }, { notebook_path: 'n.ipynb', old_source: 'x = 1\nprint(x)', new_source: 'x = 2\nprint(x)', edit_mode: 'replace', error: '' }), [{ path: 'n.ipynb', added: 1, removed: 1, hunks: [{ a: 0, b: 0, lines: ['-x = 1', '+x = 2', ' print(x)'] }] }]);
  assert.deepEqual(changesOf(tool('Edit', { old_string: 'a\nb', new_string: 'a\nc' }), null), [{ path: 'D:\\bot\\ping.js', added: 1, removed: 1, hunks: [{ a: 0, b: 0, lines: [' a', '-b', '+c'] }] }]);
  assert.deepEqual(changesOf(tool('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: '' }] }), null).map((c) => [c.added, c.removed, c.hunks.length]), [[1, 2, 2]]);
  for (const name of ['Read', 'Bash', 'Agent']) assert.equal(changesOf(tool(name, { command: 'ls' }), { stdout: '' }), null);
});

test('the changes of a command that Claude Code gives itself', () => {
  const hunks = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }];
  const result = { stdout: '', bashEditDiff: { files: [{ filePath: '/p/a.js', hunks }, { filePath: '/p/n.js', hunks: [{ oldStart: 0, newStart: 1, lines: ['+x'] }], created: true }], moreFiles: 1, changedFiles: ['/p/a.js', '/p/n.js', '/p/z.js'], changedLines: [{ added: 9, removed: 1 }, { added: 1, removed: 0 }, { added: 5, removed: 4 }], deletedFiles: ['/p/z.js'] } };
  assert.deepEqual(changesOf({ name: 'Bash', input: {} }, result), [
    { path: '/p/a.js', added: 9, removed: 1, hunks: [{ a: 1, b: 1, lines: ['-a', '+b'] }], cut: 8 },
    { path: '/p/n.js', kind: 'new', added: 1, removed: 0, hunks: [{ a: 0, b: 1, lines: ['+x'] }] },
    { path: '/p/z.js', kind: 'deleted', added: 5, removed: 4, hunks: [], cut: 9 },
  ]);
  // Its lines may be somebody else's: only the names are shown.
  assert.deepEqual(changesOf({ name: 'Bash', input: {} }, { bashEditDiff: { ...result.bashEditDiff, screened: true } }).map((c) => [c.added, c.hunks.length]), [[null, 0], [null, 0], [null, 0]]);
  assert.equal(changesOf({ name: 'Bash', input: {} }, { bashEditDiff: { files: [], moreFiles: 0, unavailable: true } }), null);
});

test('a permission request shows what the edit would do to the file as it is now', () => {
  const dir = tmpDir('preview');
  const file = path.join(dir, 'src', 'a.js');
  write(file, 'one\r\ntwo\r\nthree\r\ntwo\r\n');
  const ask = (name, input) => preview(name, { file_path: 'src/a.js', ...input }, dir);
  assert.deepEqual(ask('Edit', { old_string: 'two\nthree', new_string: '2\nthree' }), [{ path: file, added: 1, removed: 1, hunks: [{ a: 1, b: 1, lines: [' one', '-two', '+2', ' three', ' two'] }] }]);
  assert.deepEqual(ask('Edit', { old_string: 'two', new_string: '$&', replace_all: true })[0].hunks[0].lines, [' one', '-two', '+$&', ' three', '-two', '+$&']);
  assert.deepEqual(ask('Write', { content: 'one\ntwo\n' }).map((c) => [c.kind, c.added, c.removed]), [[undefined, 0, 2]]);
  assert.deepEqual(preview('Write', { file_path: 'src/b.js', content: 'x\n' }, dir), [{ path: path.join(dir, 'src', 'b.js'), kind: 'new', added: 1, removed: 0, hunks: [{ a: 1, b: 1, lines: ['+x'] }] }]);
  // Not found as it is written: the texts themselves, without line numbers.
  assert.deepEqual(ask('Edit', { old_string: 'nope', new_string: 'yes' })[0].hunks, [{ a: 0, b: 0, lines: ['-nope', '+yes'] }]);
  assert.equal(ask('Bash', { command: 'rm -rf x' }), null);
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\r\ntwo\r\nthree\r\ntwo\r\n', 'nothing is written');
});

test('changes found later are added to the ones a tool has', () => {
  const name = { path: '/p/a.js', added: null, removed: null, hunks: [] };
  const lines = { path: '/p/a.js', added: 1, removed: 0, hunks: [{ a: 0, b: 1, lines: ['+x'] }] };
  assert.deepEqual(join(null, [lines]), [lines]);
  assert.deepEqual(join([name], [lines]), [lines]);
  assert.deepEqual(join([lines, { more: 2 }], [lines, { more: 3 }]), [lines, lines, { more: 5 }]);
});

test('a file opens in the code editor at its line, and only when it is a file of this computer', () => {
  const dir = tmpDir('open');
  const file = path.join(dir, 'a b#1.js');
  write(file, 'x');
  const { findEditor, linkTo, localFile } = require('../src/core/chat/openFile');
  assert.equal(localFile(file), fs.realpathSync.native(file));
  for (const bad of [null, '', 'a.js', dir, path.join(dir, 'gone.js'), '\\\\server\\share\\a.js', '//server/share/a.js', file + '\0']) assert.equal(localFile(bad), null, String(bad));
  assert.equal(linkTo('vscode', 'D:\\My bots\\ping#1.js', 12), 'vscode://file/D:/My%20bots/ping%231.js:12');
  assert.equal(linkTo('cursor', '/home/me/a.js', 0), 'cursor://file/home/me/a.js');
  assert.deepEqual(findEditor((link) => (link === 'cursor://' ? 'Cursor' : '')), { scheme: 'cursor', name: 'Cursor' });
  assert.equal(findEditor(() => { throw new Error('no'); }), null);
});
