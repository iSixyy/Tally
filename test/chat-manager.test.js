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
      body += rec({ type: 'assistant', message: { id: `m${i}`, model: 'claude-haiku-5-5', content: [{ type: 'text', text: `answer ${i}` }], usage: { input_tokens: 1, cache_read_input_tokens: 10, output_tokens: 1 } } });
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
  const models = await m.models('a1');
  assert.deepEqual(models.map((x) => x.label), ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Opus 4.6', 'Haiku 4.5']);
  assert.deepEqual(models.filter((x) => x.isDefault).map((x) => x.id), ['claude-opus-5-5']);
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  const projects = await m.projects('a1');
  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, 'project');
  assert.deepEqual(projects[0].chats.map((x) => x.source), ['tally', 'claude-code']);
  assert.equal(projects[0].chats[1].id, `cc:${SID}`);
  await assert.rejects(m.create({ accountId: 'a1', folder, engine: 'api' }), /API key/);
  await assert.rejects(m.create({ accountId: 'nope', folder }), /Account not found/);
  assert.equal(c.title, 'New chat');
});

test('sending runs Claude Code headless and records the session, usage and title', async (t) => {
  const { m, events, folder, args, until } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, model: 'opus', effort: 'high', engine: 'cli' });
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
  const a = args().find((x) => x.includes('--model'));
  assert.equal(a[a.indexOf('--model') + 1], 'claude-opus-5-5', 'the exact model, not an alias');
  assert.equal(a[a.indexOf('--effort') + 1], 'high');
  const applied = await until((e) => e.type === 'model');
  assert.deepEqual(applied.applied, { model: 'claude-opus-5-5', effort: 'high' });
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
  const a = args().find((x) => x.includes('--resume'));
  assert.equal(a[a.indexOf('--resume') + 1], SID);
  assert.equal(m.chats.get(r.chatId).model, 'claude-haiku-5-5', 'it keeps the model it was using');
  assert.equal(m.chats.bySession(SID).id, r.chatId);
  assert.equal((await m.open(`cc:${SID}`)).chat.id, r.chatId, 'the old id now opens the Tally chat');
});

test('a chat that is open in Claude Code continues in a copy, leaving the original alone', async (t) => {
  const { m, events, transcript, args, until } = setup(t, { sessions: [{ id: SID, title: 'Busy', open: { accountId: 'a1' } }] });
  transcript(SID);
  const copy = 'ffffffff-0000-4000-8000-000000000001';
  const r = await m.send({ chatId: `cc:${SID}`, text: 'x' });
  await until((e) => e.type === 'done');
  const a = args().find((x) => x.includes('--resume'));
  assert.equal(a[a.indexOf('--resume') + 1], SID);
  assert.ok(a.includes('--fork-session'));
  assert.deepEqual(m.chats.get(r.chatId).sessions, [copy], 'the copy replaces it: the history is not shown twice');
  assert.equal(events.filter((e) => e.type === 'notice').length, 1);
  assert.ok(!events.some((e) => e.type === 'error'));
  assert.equal((await m.open(`cc:${SID}`)).chat.source, 'claude-code', 'the original is still its own chat');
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
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  await m.send({ chatId: c.id, text: 'NEEDPERM' });
  const p = await until((e) => e.type === 'permission');
  const back = await m.open(c.id);
  assert.deepEqual([back.busy, back.pending.map((x) => x.requestId)], [true, ['perm1']], 'coming back to the chat still shows the request');
  assert.equal(m.permission({ chatId: c.id, requestId: 'nope', allow: true }), false);
  assert.equal(m.permission({ chatId: c.id, requestId: p.requestId, allow: true }), true);
  await until((e) => e.type === 'message' && e.message.text === 'PERM:allow');
  assert.equal((await m.setModel({ chatId: c.id, model: 'haiku' })).model, 'claude-haiku-5-5');
  await assert.rejects(m.setModel({ chatId: c.id, model: 'x; rm' }), /not available/);
  assert.equal((await m.rename({ chatId: c.id, title: '  New   name ' })).title, 'New name');
  assert.equal(m.stop(c.id), true);
  assert.equal(m.remove(c.id), true);
  assert.equal(m.chats.get(c.id), null);
  assert.ok(events.length > 0);
  const s = await m.routeSuggest({ text: 'rename a variable', accountId: 'a1' });
  assert.deepEqual([s.model, s.label], ['claude-haiku-5-5', 'Haiku 5.5'], 'suggestions are models the account has');
});

test('effort follows what each model supports', async (t) => {
  const { m, events, folder, until } = setup(t);
  await assert.rejects(m.create({ accountId: 'a1', folder, model: 'claude-opus-4-6', effort: 'xhigh' }), /low, medium, high, max/);
  await assert.rejects(m.create({ accountId: 'a1', folder, model: 'claude-haiku-4-5-20251001', effort: 'low' }), /no effort setting/);
  await assert.rejects(m.create({ accountId: 'a1', folder, model: 'claude-sonnet-9' }), /Sonnet 9 is not available/);
  const c = await m.create({ accountId: 'a1', folder, model: 'claude-sonnet-5-5', effort: 'xhigh' });
  await m.send({ chatId: c.id, text: 'hi' });
  await until((e) => e.type === 'done');
  await m.setEffort({ chatId: c.id, effort: 'max' });
  assert.deepEqual(events.filter((e) => e.type === 'model').pop().applied, { model: 'claude-sonnet-5-5', effort: 'max' });
  await assert.rejects(m.setEffort({ chatId: c.id, effort: 'ultra' }), /supports these effort levels/);
  const moved = await m.setModel({ chatId: c.id, model: 'claude-haiku-4-5-20251001' });
  assert.deepEqual([moved.model, moved.effort], ['claude-haiku-4-5-20251001', null]);
  assert.deepEqual(events.filter((e) => e.type === 'model').pop().applied, { model: 'claude-haiku-4-5-20251001', effort: null });
});

test('an existing Claude Code chat can change model, effort and title before writing in it', async (t) => {
  const { m, events, transcript } = setup(t, { sessions: [{ id: SID, title: 'Old chat', lastUsed: 5 }] });
  transcript(SID);
  assert.equal((await m.open(`cc:${SID}`)).chat.model, 'claude-haiku-5-5');
  const c = await m.setModel({ chatId: `cc:${SID}`, model: 'claude-opus-5-5' });
  assert.equal(c.model, 'claude-opus-5-5');
  assert.ok(events.some((e) => e.type === 'adopted' && e.newChatId === c.id));
  assert.equal((await m.setEffort({ chatId: `cc:${SID}`, effort: 'low' })).effort, 'low');
  assert.equal((await m.rename({ chatId: `cc:${SID}`, title: 'Mine' })).id, c.id);
});

test('without a model list there is a clear error, never a made-up list', async (t) => {
  process.env.FAKE_NO_MODELS = '1';
  t.after(() => { delete process.env.FAKE_NO_MODELS; });
  const { m } = setup(t);
  await assert.rejects(m.models('a1'), /did not list its models/);
  delete process.env.FAKE_NO_MODELS;
  assert.equal((await m.models('a1')).length, 5, 'a failed list is asked for again');
});

test('a turn that fails is reported once, and stopping is not an error', async (t) => {
  const { m, events, folder, until } = setup(t);
  const c = await m.create({ accountId: 'a1', folder });
  await m.send({ chatId: c.id, text: 'CRASH' });
  await until((e) => e.type === 'error');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(events.filter((e) => e.type === 'error').map((e) => e.message), ['it broke']);
  await m.send({ chatId: c.id, text: 'SLOW' });
  m.stop(c.id);
  const done = await until((e) => e.type === 'done');
  assert.equal(done.stopped, true);
  assert.equal(events.filter((e) => e.type === 'error').length, 1);
});

test('attached files go with the message, and stay when it fails so it can be sent again', async (t) => {
  const { m, events, folder, root, until } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, model: 'opus', engine: 'cli' });
  const at = { accountId: 'a1', model: 'claude-opus-5-5', engine: 'cli' };
  await assert.rejects(m.attach({ ...at, file: { name: 'a.mp3', data: Buffer.from('ID3') } }), /Opus 5\.5 can't read audio/);
  const f = await m.attach({ ...at, file: { name: 'a.txt', data: Buffer.from('file body') } });
  const gone = await m.attach({ ...at, file: { name: 'b.txt', data: Buffer.from('b') } });
  m.detach([gone.id]);
  await assert.rejects(m.send({ chatId: c.id, text: 'x', files: [gone.id] }), /no longer available/);
  await assert.rejects(m.send({ chatId: c.id, text: ' ', files: [] }), /Empty message/);

  await m.send({ chatId: c.id, text: 'NOLOGIN', files: [f.id] });
  await until((e) => e.type === 'error');
  assert.ok(m.tray.files.has(f.id), 'kept after a failure');
  events.length = 0;
  await m.send({ chatId: c.id, text: '', files: [f.id] });
  await until((e) => e.type === 'done');
  assert.ok(!m.tray.files.has(f.id), 'forgotten once answered');
  const user = events.find((e) => e.type === 'message' && e.message.role === 'user').message;
  assert.deepEqual(user.attachments.map((a) => a.name), ['a.txt']);
  const sent = fs.readFileSync(path.join(root, 'args.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.content).pop();
  assert.deepEqual(sent.content, [{ type: 'text', text: '<attached-file name="a.txt">\nfile body\n</attached-file>' }]);
});

test('requests after a compaction are counted as savings', async (t) => {
  const { m, folder, events, until } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, model: 'opus', engine: 'cli' });
  m.chats.update(c.id, { saving: { compact: 0, branch: 0, wait: { kind: 'compact', before: 51060 } } });
  await m.send({ chatId: c.id, text: 'hi' });
  await until((e) => e.type === 'done');
  assert.equal(m.chats.get(c.id).saving.compact, 50000); // the fake context is 1060
  assert.equal(m.savings.summary().days[6].compact, 50000, 'once per request');
  assert.ok(events.length);
});
