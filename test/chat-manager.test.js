'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir, write } = require('./helpers');
const { ChatManager } = require('../src/core/chat/manager');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const spawnFake = (_cmd, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, shell: false });
const SID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const rec = (o) => JSON.stringify(o) + '\n';

function setup(t, { sessions = [] } = {}) {
  const root = tmpDir('mgr');
  const cfg = path.join(root, 'cfg');
  const folder = path.join(root, 'project');
  fs.mkdirSync(path.join(cfg, 'projects', 'p'), { recursive: true });
  fs.mkdirSync(folder);
  const log = path.join(root, 'args.log');
  process.env.FAKE_LOG = log;
  delete process.env.FAKE_CONTEXT;
  delete process.env.FAKE_NEW_SESSION;
  const account = { id: 'a1', label: 'Work', color: '#fff', configDir: cfg };
  const store = { accounts: [account], find: (id) => (id === 'a1' ? account : null) };
  const events = [];
  const list = sessions.map((s) => ({ accountIds: ['a1'], ownerId: 'a1', open: null, folder, ...s }));
  const m = new ChatManager({
    userData: path.join(root, 'ud'),
    store,
    snapshot: () => ({ status: 'ok', profile: { plan: { name: 'Pro' } } }),
    isDefaultDir: () => false,
    emit: (e) => events.push(e),
    listSessions: async () => list,
    findTranscript: (roots, id) => { const f = path.join(cfg, 'projects', 'p', `${id}.jsonl`); return fs.existsSync(f) ? f : null; },
    realProjects: (acc) => path.join(acc.configDir, 'projects'),
    secrets: { get: () => null },
    claudePath: 'claude.exe',
    spawnImpl: spawnFake,
  });
  t.after(() => { m.closeAll(); delete process.env.FAKE_LOG; delete process.env.FAKE_CONTEXT; delete process.env.FAKE_NEW_SESSION; });
  const transcript = (id, n = 2) => {
    let body = '';
    for (let i = 0; i < n; i++) {
      body += rec({ type: 'user', uuid: `u${i}`, message: { role: 'user', content: `question ${i}` } });
      body += rec({ type: 'assistant', message: { id: `m${i}`, content: [{ type: 'text', text: `answer ${i}` }], usage: { input_tokens: 1, cache_read_input_tokens: 10, output_tokens: 1 } } });
    }
    write(path.join(cfg, 'projects', 'p', `${id}.jsonl`), body);
  };
  const args = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const until = (pred, ms = 8000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => { const e = events.find(pred); if (e) resolve(e); else if (Date.now() - t0 > ms) reject(new Error('timed out')); else setTimeout(tick, 20); };
    tick();
  });
  return { m, events, folder, cfg, transcript, args, until, root };
}

test('lists accounts, models and folders with Tally chats and Claude Code chats', async (t) => {
  const { m, folder } = setup(t, { sessions: [{ id: SID, title: 'Old chat', lastUsed: 5 }] });
  assert.deepEqual(m.accounts(), [{ id: 'a1', label: 'Work', plan: 'Pro', color: '#fff', status: 'ok' }]);
  assert.deepEqual(m.models('a1').map((x) => x.id), ['opus', 'sonnet', 'haiku']);
  const c = m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  const projects = await m.projects('a1');
  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, 'project');
  assert.deepEqual(projects[0].chats.map((x) => x.source), ['tally', 'claude-code']);
  assert.equal(projects[0].chats[1].id, `cc:${SID}`);
  assert.throws(() => m.create({ accountId: 'a1', folder, engine: 'api' }), /API key/);
  assert.throws(() => m.create({ accountId: 'nope', folder }), /Account not found/);
  assert.equal(c.title, 'New chat');
});

test('sending runs Claude Code headless and records the session, usage and title', async (t) => {
  const { m, events, folder, args, until } = setup(t);
  const c = m.create({ accountId: 'a1', folder, model: 'opus', engine: 'cli' });
  const r = await m.send({ chatId: c.id, text: 'hello there' });
  assert.equal(r.chatId, c.id);
  await until((e) => e.type === 'done');
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'message');
  assert.ok(types.includes('delta') && types.includes('usage'));
  const usage = events.find((e) => e.type === 'usage');
  assert.equal(usage.budget, c.budget);
  const saved = m.chats.get(c.id);
  assert.deepEqual(saved.sessions, ['11111111-2222-3333-4444-555555555555']);
  assert.equal(saved.title, 'hello there');
  assert.equal(saved.contextTokens, 1065);
  const a = args()[0];
  assert.equal(a[a.indexOf('--model') + 1], 'opus');
  assert.equal(a[a.indexOf('--permission-prompts') + 1], 'host');
});

test('writing in a Claude Code chat adopts it and resumes that session', async (t) => {
  const { m, events, transcript, args, until } = setup(t, { sessions: [{ id: SID, title: 'Old chat', lastUsed: 5 }] });
  transcript(SID);
  const opened = await m.open(`cc:${SID}`);
  assert.equal(opened.chat.source, 'claude-code');
  assert.equal(opened.messages.length, 4);
  const r = await m.send({ chatId: `cc:${SID}`, text: 'continue' });
  assert.notEqual(r.chatId, `cc:${SID}`);
  await until((e) => e.type === 'done');
  // The window still listens on the cc: id: it is told the new id before any reply event.
  const adopted = events.findIndex((e) => e.type === 'adopted');
  assert.ok(adopted >= 0, 'an adopted event is sent');
  assert.deepEqual([events[adopted].chatId, events[adopted].newChatId], [`cc:${SID}`, r.chatId]);
  assert.ok(events.slice(0, adopted).every((e) => e.chatId !== r.chatId), 'nothing about the new id comes before it');
  const a = args()[0];
  assert.equal(a[a.indexOf('--resume') + 1], SID);
  assert.equal(m.chats.bySession(SID).id, r.chatId);
  assert.equal((await m.open(`cc:${SID}`)).chat.id, r.chatId, 'the old id now opens the Tally chat');
});

test('a chat that is open in Claude Code is not taken over', async (t) => {
  const { m } = setup(t, { sessions: [{ id: SID, title: 'Busy', open: { accountId: 'a1' } }] });
  await assert.rejects(m.send({ chatId: `cc:${SID}`, text: 'x' }), /open in Claude Code/);
});

test('over the budget a chat compacts into a fresh session seeded with a cheap summary', async (t) => {
  const { m, events, folder, transcript, args, until } = setup(t);
  transcript(SID, 3);
  const c = m.chats.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli', sessions: [SID] });
  process.env.FAKE_CONTEXT = '50000';
  m.chats.update(c.id, { budget: 20000 });
  await m.send({ chatId: c.id, text: 'go on' });
  await until((e) => e.type === 'compacted');
  const compacted = events.find((e) => e.type === 'compacted');
  assert.match(compacted.summary, /^Goal: summary of \d+ chars$/);
  let chat = m.chats.get(c.id);
  assert.ok(chat.seed.includes(compacted.summary));
  assert.equal(chat.pendingFresh, true);
  assert.ok(chat.contextTokens < 20000);
  const summaryArgs = args().find((a) => a.includes('--output-format') && a[a.indexOf('--output-format') + 1] === 'json');
  assert.equal(summaryArgs[summaryArgs.indexOf('--model') + 1], 'haiku');

  process.env.FAKE_CONTEXT = '1000';
  process.env.FAKE_NEW_SESSION = '99999999-8888-7777-6666-555555555555';
  await m.send({ chatId: c.id, text: 'after compaction' });
  await until((e) => e.type === 'done' && events.indexOf(e) > events.indexOf(compacted) + 1);
  const fresh = args().filter((a) => a.includes('stream-json')).pop();
  assert.ok(!fresh.includes('--resume'), 'a fresh session, not a resume');
  const promptFile = fresh[fresh.indexOf('--append-system-prompt-file') + 1];
  assert.ok(fs.readFileSync(promptFile, 'utf8').includes(compacted.summary));
  chat = m.chats.get(c.id);
  assert.deepEqual(chat.sessions, [SID, '99999999-8888-7777-6666-555555555555']);
  assert.equal(chat.compactions[0].toSession, '99999999-8888-7777-6666-555555555555');
  const opened = await m.open(c.id);
  assert.ok(opened.messages.some((x) => x.role === 'summary' && x.text === compacted.summary));
});

test('a branch starts a side chat with only a short summary and the picked message', async (t) => {
  const { m, folder, transcript } = setup(t);
  transcript(SID, 5);
  const c = m.chats.create({ accountId: 'a1', folder, model: 'opus', engine: 'cli', sessions: [SID] });
  const b = await m.branch({ chatId: c.id, messageId: 'm3' });
  assert.deepEqual(b.parent, { chatId: c.id, messageId: 'm3' });
  assert.equal(b.sessions.length, 0);
  assert.match(b.seed, /side question/);
  assert.match(b.seed, /answer 3/);
  assert.match(b.seed, /Goal: summary of/);
  assert.match(b.title, /^Branch: answer 3/);
});

test('permission answers, model, rename and remove', async (t) => {
  const { m, events, folder, until } = setup(t);
  const c = m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  await m.send({ chatId: c.id, text: 'NEEDPERM' });
  const p = await until((e) => e.type === 'permission');
  assert.equal(m.permission({ chatId: c.id, requestId: 'nope', allow: true }), false);
  assert.equal(m.permission({ chatId: c.id, requestId: p.requestId, allow: true }), true);
  await until((e) => e.type === 'message' && e.message.text === 'PERM:allow');
  assert.equal((await m.setModel({ chatId: c.id, model: 'haiku' })).model, 'haiku');
  await assert.rejects(m.setModel({ chatId: c.id, model: 'x; rm' }), /Unknown model/);
  assert.equal(m.rename({ chatId: c.id, title: '  New   name ' }).title, 'New name');
  assert.equal(m.stop(c.id), true);
  assert.equal(m.remove(c.id), true);
  assert.equal(m.chats.get(c.id), null);
  assert.ok(events.length > 0);
  const s = await m.routeSuggest({ text: 'rename a variable' });
  assert.ok(['haiku', 'sonnet', 'opus'].includes(s.model));
});
