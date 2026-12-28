'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, write } = require('./helpers');
const { FolderWatch, pathsIn, allowed } = require('../src/core/chat/folderWatch');

const lines = (n, change = {}) => Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

// A folder with a project in it, and what the watch says about it.
function project(t, files = {}, opts = {}) {
  const dir = path.join(fs.realpathSync.native(tmpDir('watch')), 'bot');
  const at = (f) => path.join(dir, f);
  for (const [f, text] of Object.entries({ 'discord/commands/ping.js': lines(9), 'discord/index.js': 'a\nb\n', '.gitignore': 'data/\n', ...files })) write(at(f), text);
  const told = [];
  const moved = [];
  const watch = new FolderWatch({ folder: dir, found: (id, changes) => told.push([id, changes]), moved: (p) => moved.push(p), ...opts });
  t.after(() => watch.close());
  let n = 0;
  // Runs a tool: what it does happens between its start and its result.
  const tool = async (name, input, work = () => {}, more = {}) => {
    const id = more.id || `t${++n}`;
    watch.begin({ id, name, input, owner: more.owner });
    await watch.tail;
    await work();
    watch.end(id, more);
    await watch.tail;
    return told.splice(0).map(([who, changes]) => [who, ...changes.map((c) => (c.path ? `${path.relative(dir, c.path).replace(/\\/g, '/')} ${c.kind || 'edited'} ${c.added == null ? '?' : `+${c.added} -${c.removed}`}` : `${c.more} more`))]);
  };
  const run = (command, work, more) => tool('Bash', { command }, work, more);
  return { dir, at, watch, told, moved, tool, run };
}

test('a command that changes files says which ones and which lines', async (t) => {
  const p = project(t);
  await p.watch.turn();
  p.watch.begin({ id: 'b1', name: 'Bash', input: { command: "sed -i 's/line 5/five/' discord/commands/ping.js" } });
  await p.watch.tail;
  write(p.at('discord/commands/ping.js'), lines(9, { 5: 'five' }));
  p.watch.end('b1');
  await p.watch.tail;
  assert.deepEqual(p.told, [['b1', [{ path: p.at('discord/commands/ping.js'), added: 1, removed: 1, hunks: [{ a: 2, b: 2, lines: [' line 2', ' line 3', ' line 4', '-line 5', '+five', ' line 6', ' line 7', ' line 8'] }] }]]]);
  p.told.length = 0;
  // A command that changes nothing says nothing, and the next one is compared with what is there now.
  assert.deepEqual(await p.run('npm test'), []);
  assert.deepEqual(await p.run('node fix.js', () => write(p.at('discord/commands/ping.js'), lines(9, { 5: 'five', 9: '9' }))), [['t2', 'discord/commands/ping.js edited +1 -1']]);
});

test('new, deleted and moved files, by commands of any shell and also when they fail', async (t) => {
  const p = project(t, { 'old/a.js': 'x\ny\n', 'old/b.js': 'only here\n' });
  await p.watch.turn();
  const work = () => {
    write(p.at('src/new.js'), 'one\ntwo\n');
    fs.unlinkSync(p.at('discord/index.js'));
    fs.renameSync(p.at('old'), p.at('src/lib')); // the files in it keep all their times
    write(p.at('logo.png'), Buffer.from([0x89, 0x50, 0, 1]));
  };
  assert.deepEqual(await p.tool('PowerShell', { command: 'python make.py; exit 3' }, work, { failed: true }), [['t1',
    'discord/index.js deleted +0 -2', 'logo.png new ?', 'src/lib/a.js moved +0 -0', 'src/lib/b.js moved +0 -0', 'src/new.js new +2 -0']]);
});

test('what does not belong to a command is not shown with it', async (t) => {
  const p = project(t, { 'src/a.js': 'a\n', 'src/b.js': 'b\n', 'data/users.json': '{}', '.env': 'TOKEN=1' });
  await p.watch.turn();
  // Files git ignores, private files, lock files and files with the same lines as before.
  assert.deepEqual(await p.run('npm install', () => {
    write(p.at('data/users.json'), '{"a":1}');
    write(p.at('.env'), 'TOKEN=2');
    write(p.at('package-lock.json'), '{}');
    write(p.at('node_modules/x/index.js'), 'x');
    write(p.at('src/a.js'), 'a\r\n');
  }), []);
  // The user saved a file while Claude was thinking.
  p.watch.begin({ id: 'late', name: 'Bash', input: { command: 'npm test' } });
  await p.watch.tail;
  write(p.at('src/b.js'), 'mine\n');
  p.watch.running.get('late').at += 1000;
  p.watch.end('late');
  await p.watch.tail;
  assert.deepEqual(p.told, []);
  // Other versions of the files, not work on them. A new branch leaves them as they are.
  const change = (text) => () => write(p.at('src/a.js'), text);
  assert.deepEqual(await p.run('cd src && git -c a.b=c checkout main -- a.js', change('main\n')), []);
  assert.deepEqual(await p.run('git stash pop', change('stash\n')), []);
  assert.deepEqual((await p.run("git checkout -b feat && cat > src/a.js <<'EOF'\ngit pull\nEOF", change('git pull\n'))).length, 1);
  // A rule that hides files does not delete them.
  assert.deepEqual(await p.run('echo src/ >> .gitignore', () => write(p.at('.gitignore'), 'data/\nsrc/\n')), [['t5', '.gitignore edited +1 -0']]);
});

test('an edit is not counted again by the next command', async (t) => {
  const p = project(t);
  await p.watch.turn();
  const file = p.at('discord/index.js');
  assert.deepEqual(await p.tool('Edit', { file_path: file, old_string: 'a', new_string: 'A' }, () => write(file, 'A\nb\n')), [], 'Claude Code says what it did');
  assert.deepEqual(await p.run('node discord'), []);
  // Nor what Claude Code already said about a command.
  assert.deepEqual(await p.run('sed', () => write(file, 'A\nB\n'), { known: [{ path: file, added: 1, removed: 1, hunks: [] }] }), []);
});

test('the work of a subagent is shown with the call that started it', async (t) => {
  const p = project(t);
  await p.watch.turn();
  const file = p.at('discord/commands/ping.js');
  p.watch.begin({ id: 'e1', name: 'Edit', input: { file_path: file, old_string: 'line 8', new_string: 'eight' }, owner: 'agent' });
  await p.watch.tail;
  write(file, lines(9, { 8: 'eight' }));
  p.watch.end('e1');
  await p.watch.tail;
  assert.deepEqual(p.told.splice(0), [['agent', [{ path: file, added: 1, removed: 1, hunks: [{ a: 5, b: 5, lines: [' line 5', ' line 6', ' line 7', '-line 8', '+eight', ' line 9'] }] }]]]);
  assert.deepEqual(await p.tool('Write', { file_path: p.at('discord/hi.js'), content: 'hi\n' }, () => write(p.at('discord/hi.js'), 'hi\n'), { owner: 'agent' }), [['agent', 'discord/hi.js new +1 -0']]);
  assert.deepEqual(await p.run('printf x > discord/x.js', () => write(p.at('discord/x.js'), 'x'), { owner: 'agent' }), [['agent', 'discord/x.js new +1 -0']]);
  // A file outside of the folders Tally follows: the lines it asked for.
  assert.deepEqual(await p.tool('Edit', { file_path: p.at('../loose.js'), old_string: 'a', new_string: 'b\nc' }, () => write(p.at('../loose.js'), 'b\nc'), { owner: 'agent' }), [['agent', '../loose.js edited +2 -1']]);
  assert.deepEqual(await p.tool('Edit', { file_path: file, old_string: 'nope', new_string: 'x' }, () => {}, { owner: 'agent', failed: true }), []);
});

test('commands in another project are followed there, and it is remembered', async (t) => {
  const p = project(t);
  write(p.at('../web/.git/HEAD'), 'ref');
  write(p.at('../web/src/app.js'), 'one\ntwo\n');
  write(p.at('../plain/notes.md'), 'n\n');
  await p.watch.turn();
  const web = p.at('../web').replace(/\\/g, '/');
  await new Promise((r) => { setTimeout(r, 50); }); // that project was there before
  // The folder is read when the command starts, and it can be faster than that.
  p.watch.begin({ id: 'c1', name: 'Bash', input: { command: `cd "${web}" && node build.js > src/out.js` } });
  write(p.at('../web/src/out.js'), 'built\n');
  p.watch.running.get('c1').at += 8; // the clock that dates files can be a little behind
  await p.watch.tail;
  write(p.at('../web/src/app.js'), 'one\n2\n');
  p.watch.end('c1');
  await p.watch.tail;
  assert.deepEqual(p.told.splice(0).map(([id, list]) => [id, ...list.map((c) => [path.basename(c.path), c.kind, c.added, c.removed])]), [['c1', ['app.js', undefined, 1, 1], ['out.js', 'new', 1, 0]]]);
  assert.deepEqual(p.moved, [[path.resolve(web)]]);
  // A folder without git counts when the command goes there.
  assert.deepEqual(await p.run('cd ../plain; echo x >> notes.md', () => write(p.at('../plain/notes.md'), 'n\nx\n')), [['t1', '../plain/notes.md edited +1 -0']]);
  assert.deepEqual(p.moved.length, 2);
  // Reading a file is enough to know the project before anything changes in it.
  const q = project(t, {}, { places: [path.resolve(web)] });
  await q.watch.turn();
  assert.deepEqual((await q.run(`sed -i s/2/3/ ${web}/src/app.js`, () => write(p.at('../web/src/app.js'), 'one\n3\n')))[0].length, 2);
  assert.deepEqual(q.moved, []);
});

test('chats that work in the same folder are not told about the edits of each other', async (t) => {
  const edits = new Map();
  const p = project(t, {}, { edits });
  const other = new FolderWatch({ folder: p.dir, found: () => {}, edits });
  t.after(() => other.close());
  await Promise.all([p.watch.turn(), other.turn()]);
  const file = p.at('discord/index.js');
  assert.deepEqual(await p.run('npm test', async () => {
    other.begin({ id: 'o1', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'A' } });
    write(file, 'A\nb\n');
    other.end('o1');
    write(p.at('report.txt'), 'ok\n');
  }), [['t1', 'report.txt new +1 -0']]);
});

test('a file that keeps changing by itself is left out', async (t) => {
  const p = project(t, { 'state.json': '0' });
  await p.watch.turn();
  for (let i = 1; i < 4; i++) {
    p.watch.begin({ id: `s${i}`, name: 'Bash', input: { command: 'npm test' } });
    await p.watch.tail;
    write(p.at('state.json'), String(i).repeat(i));
    p.watch.running.get(`s${i}`).at += 1000; // it changed before the command began
    p.watch.end(`s${i}`);
    await p.watch.tail;
  }
  assert.deepEqual(await p.run('npm test', () => write(p.at('state.json'), 'more')), []);
  assert.deepEqual(p.told, []);
});

test('a command that changes many files lists some and counts the rest', async (t) => {
  const p = project(t);
  await p.watch.turn();
  p.watch.begin({ id: 'many', name: 'Bash', input: { command: 'node scaffold.js' } });
  await p.watch.tail;
  for (let i = 0; i < 50; i++) write(p.at(`gen/f${String(i).padStart(2, '0')}.js`), 'x\ny\n');
  write(p.at('gen/huge.txt'), 'x'.repeat(600 * 1024));
  p.watch.end('many');
  await p.watch.tail;
  const [[, list]] = p.told;
  assert.deepEqual([list.length, list[40]], [41, { more: 11 }]);
  assert.deepEqual([list.filter((c) => c.hunks && c.hunks.length).length, list[11].cut, list[12].cut, list[12].added], [12, undefined, 2, 2]);
});

test('what a stopped command did is shown too, and the contents are let go of', async (t) => {
  const p = project(t);
  await p.watch.turn();
  assert.ok(p.watch.room.used > 0);
  p.watch.begin({ id: 'w', name: 'Bash', input: { command: 'node watch.js' } });
  await p.watch.tail;
  write(p.at('discord/index.js'), 'a\n');
  p.watch.idle({ stopped: true });
  await p.watch.tail;
  assert.deepEqual(p.told.map(([id, c]) => [id, c[0].removed]), [['w', 1]]);
  p.watch.close();
  assert.equal(p.watch.room.used, 0);
});

test('the folders in a command are found, and never a whole drive or the folder of the user', () => {
  const win = process.platform === 'win32';
  const base = win ? 'D:\\work\\bot' : '/work/bot';
  const of = (command) => pathsIn({ command }, base).map((p) => (p.goes ? '> ' : '') + p.file);
  const abs = (p) => path.resolve(base, p);
  assert.deepEqual(of('cd ../web && npm test'), ['> ' + abs('../web')]);
  assert.deepEqual(of('npm test'), []);
  assert.deepEqual(of('cd "$DIR" && cat <<EOF > a.txt\ncd /somewhere\nEOF'), []);
  if (win) {
    assert.deepEqual(of('cd /d/GitHub/tally-pixel && git status'), ['> D:\\GitHub\\tally-pixel', 'D:\\GitHub\\tally-pixel']);
    assert.deepEqual(of('cd /d E:\\x'), ['> E:\\x', 'E:\\x']);
    assert.deepEqual(of('Set-Location -LiteralPath "D:\\My Bots\\one"; node .'), ['> D:\\My Bots\\one', 'D:\\My Bots\\one']);
    assert.deepEqual(of("sed -i 's/a/b/' C:/p/x.js"), ['C:\\p\\x.js']);
    assert.deepEqual(of('type \\\\server\\share\\x'), []);
  }
  const home = require('os').homedir();
  for (const dir of [path.parse(base).root, home, path.dirname(home)]) assert.equal(allowed(dir), false, dir);
  assert.equal(allowed(path.join(home, 'project')), true);
});
