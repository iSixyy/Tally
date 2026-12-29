'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { listSessions, isOpen, nameSessions, processStarts, exportText } = require('../src/core/sessions');
const { Store } = require('../src/core/store');
const { tmpDir, write, line } = require('./helpers');

const encode = (p) => path.resolve(p).replace(/[^a-zA-Z0-9]/g, '-');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (o) => JSON.stringify(o) + '\n';

function setup() {
  const root = tmpDir('sess');
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const main = { id: 'main', configDir: path.join(root, 'main') };
  const second = { id: 'second', configDir: path.join(root, 'second') };
  fs.mkdirSync(second.configDir);
  const chat = (n, text, { folder = work, age = 0, acc = main } = {}) => {
    const file = path.join(acc.configDir, 'projects', encode(folder), uuid(n) + '.jsonl');
    write(file, text);
    const at = new Date(Date.now() - age);
    fs.utimesSync(file, at, at);
    return file;
  };
  return { root, work, main, second, chat };
}

test('lists chats newest first with their folder and title', async () => {
  const { work, main, chat } = setup();
  chat(1, line({ id: 'a', cwd: work }) + row({ type: 'ai-title', aiTitle: 'Old title' }) + row({ type: 'ai-title', aiTitle: 'Fix the login' }), { age: 60000 });
  chat(2, line({ id: 'b', cwd: work }) + row({ type: 'custom-title', customTitle: 'Launcher' }) + row({ type: 'ai-title', aiTitle: 'Something else' }));
  const list = await listSessions([main]);
  assert.deepEqual(list.map((s) => [s.id, s.title]), [[uuid(2), 'Launcher'], [uuid(1), 'Fix the login']]);
  assert.equal(list[0].folder, work);
  assert.equal(list[0].folderExists, true);
  assert.ok(list[0].size > 0);
  assert.equal(list[0].open, null);
});

test('uses the folder the chat belongs to, even if it moved to another one', async () => {
  const { root, work, main, chat } = setup();
  chat(1, line({ id: 'a', cwd: path.join(root, 'elsewhere') }) + line({ id: 'b', cwd: work }));
  assert.equal((await listSessions([main]))[0].folder, work);
});

test('leaves out automated runs, subagent files and empty chats', async () => {
  const { work, main, chat } = setup();
  chat(1, row({ type: 'user', entrypoint: 'sdk-cli', cwd: work }));
  chat(2, '');
  write(path.join(main.configDir, 'projects', encode(work), 'agent-abc.jsonl'), line({ id: 'c', cwd: work }));
  assert.deepEqual(await listSessions([main]), []);
});

test('reads only the ends of a large chat', async () => {
  const { work, main, chat } = setup();
  const filler = row({ type: 'progress', text: 'x'.repeat(1000) }).repeat(3000);
  chat(1, line({ id: 'a', cwd: work }) + filler + row({ type: 'custom-title', customTitle: 'Big one' }));
  const [s] = await listSessions([main]);
  assert.equal(s.title, 'Big one');
  assert.equal(s.folder, work);
});

test('accounts with shared history can all continue a chat, and it is listed once', async () => {
  const { work, main, second, chat } = setup();
  chat(1, line({ id: 'a', cwd: work }));
  fs.symlinkSync(path.join(main.configDir, 'projects'), path.join(second.configDir, 'projects'), 'junction');
  const list = await listSessions([main, second]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].accountIds, ['main', 'second']);
});

test('separate histories keep their chats to their own account', async () => {
  const { work, main, second, chat } = setup();
  chat(1, line({ id: 'a', cwd: work }));
  chat(2, line({ id: 'b', cwd: work }), { acc: second });
  assert.deepEqual((await listSessions([main, second])).map((s) => s.accountIds.join()).sort(), ['main', 'second']);
});

test('says which chats are open and in which account', async () => {
  const { work, main, second, chat } = setup();
  chat(1, line({ id: 'a', cwd: work }));
  chat(2, line({ id: 'b', cwd: work }), { age: 1000 });
  fs.symlinkSync(path.join(main.configDir, 'projects'), path.join(second.configDir, 'projects'), 'junction');
  write(path.join(second.configDir, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: uuid(1), status: 'busy' }));
  write(path.join(main.configDir, 'sessions', '2.json'), JSON.stringify({ pid: 2 ** 30, sessionId: uuid(2), status: 'idle' })); // closed long ago
  write(path.join(main.configDir, 'sessions', '3.json'), 'broken');
  const [a, b] = await listSessions([main, second]);
  assert.deepEqual(a.open, { accountId: 'second', status: 'busy' });
  assert.equal(b.open, null);
});

test('a chat can be given a name, which is kept, and cleared again', (t) => {
  const dir = tmpDir('names');
  const s1 = new Store(dir);
  t.after(() => clearTimeout(s1.saveTimer));
  s1.renameSession(uuid(1), '  Oracle  ');
  s1.renameSession('__proto__', 'x');
  s1.flush();
  const s2 = new Store(dir);
  assert.deepEqual(s2.sessionNames, { [uuid(1)]: 'Oracle' });
  s2.renameSession(uuid(1), '');
  t.after(() => clearTimeout(s2.saveTimer));
  assert.deepEqual(s2.sessionNames, {});
});

test('exports name, folder and command, the chats named in Tally first', () => {
  const text = exportText([
    { id: uuid(1), name: null, title: 'Fix the\nlogin', folder: 'D:\\Shop', folderExists: true },
    { id: uuid(2), name: 'Launcher', title: 'Other', folder: 'D:\\Launcher', folderExists: true },
    { id: uuid(3), name: null, title: null, folder: 'D:\\Old', folderExists: false },
  ]);
  assert.equal(text, [
    'Launcher', 'D:\\Launcher', `claude --resume ${uuid(2)}`, '',
    'Fix the login', 'D:\\Shop', `claude --resume ${uuid(1)}`, '',
    'Untitled', 'D:\\Old (folder not found)', `claude --resume ${uuid(3)}`, '',
  ].join('\r\n'));
});

test('a leftover file whose pid now belongs to another program does not block the chat', async () => {
  const { work, main, chat } = setup();
  chat(1, line({ id: 'a', cwd: work }));
  const started = 1798074549186;
  const procStart = String((BigInt(started) + 11644473600000n) * 10000n); // as Claude Code writes it on Windows
  write(path.join(main.configDir, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: uuid(1), status: 'idle', procStart }));
  const openWith = async (startsOf) => (await listSessions([main], { startsOf, fresh: true }))[0].open;
  assert.deepEqual(await openWith(async () => new Map([[process.pid, started]])), { accountId: 'main', status: 'idle' });
  assert.equal(await openWith(async () => new Map([[process.pid, started + 60000]])), null);
  assert.ok(await openWith(async () => new Map()), 'stays open when the start time is unknown');
});

test('one chat is looked up without asking when other processes started', async () => {
  const { main } = setup();
  const started = 1798074549186;
  const procStart = String((BigInt(started) + 11644473600000n) * 10000n);
  write(path.join(main.configDir, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: uuid(1), procStart }));
  let asked = 0;
  const options = { fresh: true, startsOf: async () => { asked++; return new Map([[process.pid, started]]); } };
  assert.deepEqual([await isOpen([main], uuid(2), options), asked], [false, 0], 'asking takes about a second');
  assert.deepEqual([await isOpen([main], uuid(1), options), asked], [true, 1]);
});

// A cold PowerShell start on a CI machine can take more than the app's 8 s, so the test waits longer.
test('reads when a process started', { skip: process.platform !== 'win32', timeout: 60000 }, async () => {
  const at = (await processStarts([process.pid], { timeout: 45000 })).get(process.pid);
  assert.ok(at, 'PowerShell returned the start time');
  assert.ok(Math.abs(at - (Date.now() - process.uptime() * 1000)) < 5000);
});

test('says which account a chat belongs to and which chat it was copied from', async () => {
  const { work, main, second, chat } = setup();
  const owner = (n) => row({ type: 'session-owner', accountUuid: uuid(n) });
  write(path.join(main.configDir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid(91) } }));
  write(path.join(second.configDir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid(92) } }));
  fs.mkdirSync(path.join(main.configDir, 'projects'), { recursive: true });
  fs.symlinkSync(path.join(main.configDir, 'projects'), path.join(second.configDir, 'projects'), 'junction');
  chat(1, owner(91) + line({ id: 'a', cwd: work }), { age: 2000 });
  chat(2, owner(92) + row({ ...JSON.parse(line({ id: 'a', cwd: work })), forkedFrom: { sessionId: uuid(1), messageUuid: 'm' } }), { age: 1000 });
  chat(3, owner(99) + line({ id: 'c', cwd: work }));
  const list = await listSessions([main, second]);
  assert.deepEqual(list.map((s) => [s.id, s.ownerId, s.copyOf]), [[uuid(3), null, null], [uuid(2), 'second', uuid(1)], [uuid(1), 'main', null]]);
  assert.ok(!JSON.stringify(list).includes(uuid(92)), 'the account identifier stays in the core');
  assert.deepEqual(list.map((x) => x.ownerGone), [true, false, false]);

  fs.rmSync(path.join(second.configDir, '.claude.json')); // signed out: whose chats are missing is unknown
  write(path.join(second.configDir, '.claude.json'), '{}');
  assert.deepEqual((await listSessions([main, second])).map((x) => x.ownerGone), [false, false, false]);
});

test('a copy takes the name of its original unless it has its own', () => {
  const s = (n, extra) => ({ id: uuid(n), title: null, copyOf: null, ...extra });
  const list = [s(1, { title: 'Auto' }), s(2, { copyOf: uuid(1), title: 'Long text (Branch)' }), s(3, { copyOf: uuid(2) }), s(4, { copyOf: uuid(1) }), s(5, { copyOf: uuid(8), title: 'Lost original' })];
  const names = nameSessions(list, { [uuid(1)]: 'Shop', [uuid(4)]: 'Mine' }).map((x) => [x.name, x.inherited]);
  assert.deepEqual(names, [['Shop', false], ['Shop', true], ['Shop', true], ['Mine', false], [null, false]]);
  assert.equal(nameSessions(list, {})[1].name, 'Auto');
});

test('the export marks copies with their account', () => {
  assert.match(exportText([{ id: uuid(1), name: 'Shop', ownerGone: true, folder: 'D:\\Shop', folderExists: true }]), /^Shop \(account not in Tally\)\r\n/);
  assert.match(exportText([{ id: uuid(2), name: 'Shop', copyOf: uuid(1), owner: 'Work', folder: 'D:\\Shop', folderExists: true }]), /^Shop \(copy, Work\)\r\n/);
});
