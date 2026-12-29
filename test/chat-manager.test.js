'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir, write } = require('./helpers');
const { ChatManager } = require('../src/core/chat/manager');
const I18N = require('../src/core/i18n');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const spawnFake = (_cmd, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, shell: false });
const SID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const rec = (o) => JSON.stringify(o) + '\n';

// awayMs: how long after an answer a chat over its budget is compacted.
function setup(t, { sessions = [], awayMs = 0 } = {}) {
  const root = tmpDir('mgr');
  const cfg = path.join(root, 'cfg');
  const folder = path.join(root, 'project');
  fs.mkdirSync(path.join(cfg, 'projects', 'p'), { recursive: true });
  fs.mkdirSync(folder);
  const log = path.join(root, 'args.log');
  process.env.FAKE_LOG = log;
  delete process.env.FAKE_CONTEXT;
  delete process.env.FAKE_NEW_SESSION;
  delete process.env.FAKE_PROJECTS;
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
    isOpen: async (id) => list.some((s) => s.id === id && !!s.open),
    findTranscript: (roots, id) => { const f = path.join(cfg, 'projects', 'p', `${id}.jsonl`); return fs.existsSync(f) ? f : null; },
    realProjects: (acc) => path.join(acc.configDir, 'projects'),
    secrets: { get: () => null },
    claudePath: 'claude.exe',
    spawnImpl: spawnFake,
    awayMs,
  });
  t.after(() => { m.closeAll(); delete process.env.FAKE_PROJECTS; delete process.env.FAKE_LOG; delete process.env.FAKE_CONTEXT; delete process.env.FAKE_NEW_SESSION; });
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
  // The fake saves its sessions like the real one from here on.
  const saveSessions = () => { process.env.FAKE_PROJECTS = path.join(cfg, 'projects', 'p'); };
  // Sends (or edits) and waits for the end of that answer.
  const ask = async (chatId, text, messageId) => {
    const n = events.length;
    const r = messageId ? await m.edit({ chatId, messageId, text }) : await m.send({ chatId, text });
    await until((e) => events.indexOf(e) >= n && (e.type === 'done' || e.type === 'error'));
    return r;
  };
  const texts = async (chatId) => (await m.open(chatId)).messages.map((x) => (x.role === 'summary' ? 'SUMMARY' : x.text));
  const idOf = async (chatId, text) => (await m.open(chatId)).messages.find((x) => x.role === 'user' && x.text === text).id;
  const lastArgs = () => args().filter((a) => a.includes('--permission-prompt-tool')).pop();
  const promptOf = (a) => fs.readFileSync(a[a.indexOf('--append-system-prompt-file') + 1], 'utf8');
  return { m, events, folder, cfg, transcript, args, until, root, list, saveSessions, ask, texts, idOf, lastArgs, promptOf };
}

test('"/" offers the project commands before a session and the ones of the session after', async (t) => {
  const { m, folder, ask } = setup(t);
  write(path.join(folder, '.claude', 'commands', 'deploy.md'), '---\ndescription: Deploy it\n---\n');
  const names = async (chatId) => (await m.commands({ chatId, accountId: 'a1', folder })).map((c) => `${c.name}:${c.from}`);
  assert.deepEqual(await names(null), ['deploy:project', 'ship:user', 'context:claude']);
  const c = await m.create({ accountId: 'a1', folder, engine: 'cli' });
  await ask(c.id, 'hello');
  assert.deepEqual(await names(c.id), ['live:project', 'ship:user', 'context:claude']);
  assert.deepEqual(await m.files({ folder, query: 'depl' }), ['.claude/commands/deploy.md']);
  assert.deepEqual(await m.files({}), []);
});

test('what Claude Code answers to one of its own commands is shown', async (t) => {
  const { m, folder, ask, events } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, engine: 'cli' });
  await ask(c.id, '/context');
  const said = events.filter((e) => e.type === 'message').map((e) => e.message);
  assert.deepEqual(said.map((x) => [x.role, x.text]), [['user', '/context'], ['assistant', '## Context Usage']]);
  await ask(c.id, 'NOLOGIN');
  assert.equal(events.filter((e) => e.type === 'message').pop().message.role, 'user', 'why a request failed is not an answer');
});

test('a permission answered anywhere is told to the page', async (t) => {
  const { m, folder, until, events } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, engine: 'cli' });
  await m.send({ chatId: c.id, text: 'NEEDPERM' });
  const { requestId } = await until((e) => e.type === 'permission');
  assert.equal(m.permission({ chatId: c.id, requestId, allow: true }), true);
  await until((e) => e.type === 'done');
  assert.deepEqual(events.filter((e) => e.type === 'permission-answered'), [{ chatId: c.id, type: 'permission-answered', requestId, allow: true }]);
  assert.equal(m.permission({ chatId: c.id, requestId, allow: false }), false, 'only once');
});

test('a chat says which files Claude changed, with commands and subagents too, also when it is opened again', async (t) => {
  const { m, folder, ask, until, saveSessions } = setup(t);
  saveSessions();
  write(path.join(folder, 'ping.js'), "// ping\nsay('Pong!');\n");
  write(path.join(folder, 'index.js'), 'one\ntwo\n');
  const c = await m.create({ accountId: 'a1', folder, engine: 'cli' });
  await ask(c.id, 'write CODE');
  const show = (tools) => tools.map((x) => [x.id, ...(x.changes || []).map((f) => `${path.basename(f.path)} ${f.kind || 'edited'} +${f.added} -${f.removed} @${f.hunks[0].b}`)]);
  const all = [['e1', 'ping.js edited +1 -1 @1'], ['b1', 'index.js edited +1 -1 @1', 'new.txt new +1 -0 @1'], ['a1', 'ping.js edited +1 -1 @1']];
  // What the command and the subagent did comes a moment after their results.
  const last = {};
  for (const [id, , more] of all) last[id] = await until((e) => e.type === 'tool' && e.id === id && (id === 'e1' || (e.changes && (!more || e.changes.length === 2))));
  assert.deepEqual(show(Object.values(last)), all);
  assert.deepEqual(show((await m.open(c.id)).messages.flatMap((x) => x.tools)), all);
  const kept = m.chats.changesFile(c.id);
  assert.equal(fs.existsSync(kept), true);
  m.remove(c.id);
  assert.equal(fs.existsSync(kept), false);
});

test('what a subagent asks outlives the answer, for as long as Claude Code runs', async (t) => {
  const { m, folder, ask, until, events } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, engine: 'cli' });
  await ask(c.id, 'AGENTASKS');
  const [p] = (await m.open(c.id)).pending;
  assert.deepEqual([p.requestId, p.tool, p.agent, p.changes.map((f) => [path.basename(f.path), f.kind, f.added])], ['perm2', 'Write', 'agent7', [['agent.txt', 'new', 1]]]);
  assert.equal(m.permission({ chatId: c.id, requestId: 'perm2', allow: true }), true);
  const done = await until((e) => e.type === 'tool' && e.id === 'late1' && e.changes);
  assert.deepEqual(done.changes.map((f) => [path.basename(f.path), f.kind, f.added]), [['agent.txt', 'new', 1]], 'and what it writes then is shown with it');
  const agent = () => events.filter((e) => e.type === 'tool' && e.id === 'late1').map((e) => [e.status, e.output]);
  const panel = () => events.filter((e) => e.type === 'subagents').map((e) => e.subagents.map((x) => x.status + (x.background ? ' in the background' : '')).join());
  await until((e) => e.type === 'tool' && e.id === 'late1' && e.output === 'Written.');
  assert.deepEqual([agent()[0], agent().pop()], [['background', ''], [null, 'Written.']], 'its answer takes the place of the note that it started');
  await until((e) => e.type === 'subagents' && e.subagents[0].status === 'done');
  assert.ok(panel().includes('running in the background'));
  await ask(c.id, 'AGENTASKS');
  assert.equal(events.some((e) => e.type === 'permission-cancel'), false);
  assert.equal(panel().pop(), 'running in the background');
  m.closeLive(c.id);
  await until((e) => e.type === 'permission-cancel' && e.requestId === 'perm2');
  assert.equal(panel().pop(), 'running', 'nothing runs once Claude Code is closed');
  assert.equal(agent().pop()[0], 'stopped');
});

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
  assert.equal(m.workingModel(), null);
  const r = await m.send({ chatId: c.id, text: 'hello there' });
  assert.equal(r.chatId, c.id);
  assert.match(m.workingModel(), /^opus.* \(high\)$/i, 'the model and effort while it answers');
  await until((e) => e.type === 'done');
  assert.equal(m.workingModel(), null);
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

// ---------- editing a sent message ----------
test('editing goes back to before that message, twice in a row and down to the first one', async (t) => {
  const { m, events, folder, list, saveSessions, ask, texts, idOf, lastArgs } = setup(t);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  for (const q of ['one', 'two', 'three']) await ask(c.id, q);
  const first = m.chats.get(c.id).sessions[0];
  const two = await idOf(c.id, 'two');
  await ask(c.id, 'two b', two);
  assert.deepEqual(await texts(c.id), ['one', 'Echo: one', 'two b', 'Echo: two b']);
  assert.ok(lastArgs().includes('--fork-session') && lastArgs().includes('--resume-session-at'));
  assert.ok(events.findIndex((e) => e.type === 'rewound' && e.messageId === two) < events.findIndex((e) => e.type === 'message' && e.message.text === 'two b'));
  let chat = m.chats.get(c.id);
  assert.equal(chat.resumeAt, null, 'nothing is left over for the next start');
  assert.deepEqual([chat.sessions.length, chat.cuts, chat.replaced], [1, {}, [first]]);

  await ask(c.id, 'two c', await idOf(c.id, 'two b'));
  assert.deepEqual(await texts(c.id), ['one', 'Echo: one', 'two c', 'Echo: two c']);
  m.closeLive(c.id);
  await ask(c.id, 'four');
  assert.ok(!lastArgs().includes('--resume-session-at'));
  assert.deepEqual(await texts(c.id), ['one', 'Echo: one', 'two c', 'Echo: two c', 'four', 'Echo: four']);

  process.env.FAKE_NEW_SESSION = '77777777-0000-4000-8000-000000000001';
  await ask(c.id, 'uno', await idOf(c.id, 'one'));
  assert.ok(!lastArgs().includes('--resume'), 'nothing came before it: a fresh session');
  assert.deepEqual(await texts(c.id), ['uno', 'Echo: uno']);
  chat = m.chats.get(c.id);
  assert.deepEqual(chat.sessions, [process.env.FAKE_NEW_SESSION]);
  for (const id of chat.replaced) list.push({ id, accountIds: ['a1'], folder, title: 'old version', open: null });
  assert.equal((await m.projects('a1'))[0].chats.length, 1, 'old versions are not listed');
});

test('editing in an adopted chat keeps the original Claude Code chat in the list', async (t) => {
  const { m, transcript, saveSessions, ask, texts } = setup(t, { sessions: [{ id: SID, title: 'Mine', lastUsed: 5 }] });
  saveSessions();
  transcript(SID, 3);
  const r = await ask(`cc:${SID}`, 'new here');
  await ask(r.chatId, 'changed', (await m.open(r.chatId)).messages.find((x) => x.text === 'new here').id);
  assert.deepEqual((await texts(r.chatId)).slice(-3), ['answer 2', 'changed', 'Echo: changed']);
  assert.deepEqual(m.chats.get(r.chatId).replaced, [SID]);
  assert.deepEqual((await m.projects('a1'))[0].chats.map((x) => x.id).sort(), [r.chatId, `cc:${SID}`].sort());
});

test('editing while the chat is open in a terminal works in a copy', async (t) => {
  const { m, folder, list, saveSessions, ask, texts, idOf } = setup(t);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  await ask(c.id, 'one');
  await ask(c.id, 'two');
  const sid = m.chats.get(c.id).sessions[0];
  list.push({ id: sid, accountIds: ['a1'], ownerId: 'a1', folder, title: 'T', open: { accountId: 'a1' } });
  await ask(c.id, 'two b', await idOf(c.id, 'two'));
  assert.deepEqual(await texts(c.id), ['one', 'Echo: one', 'two b', 'Echo: two b']);
  assert.ok((await m.projects('a1'))[0].chats.some((x) => x.id === `cc:${sid}`), 'it is still in use there');
});

test('an edit that cannot be sent leaves the chat as it was', async (t) => {
  const { m, events, folder, saveSessions, ask, texts, idOf, until } = setup(t);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  await ask(c.id, 'one');
  await ask(c.id, 'two');
  const all = ['one', 'Echo: one', 'two', 'Echo: two'];
  const saved = JSON.stringify(m.chats.get(c.id).sessions);
  const two = await idOf(c.id, 'two');
  await assert.rejects(m.edit({ chatId: c.id, messageId: 'no-such-id', text: 'x' }), /no longer be edited/);
  await assert.rejects(m.edit({ chatId: c.id, messageId: two, text: '  ' }), /Empty/);

  // The process cannot be started.
  const real = m.deps.spawnImpl;
  m.deps.spawnImpl = () => { throw new Error('no spawn'); };
  const n = events.length;
  await assert.rejects(m.edit({ chatId: c.id, messageId: two, text: 'x' }), /no spawn/);
  assert.ok(!events.slice(n).some((e) => e.type === 'rewound' || e.type === 'message'));
  m.deps.spawnImpl = real;
  assert.deepEqual(await texts(c.id), all);

  process.env.FAKE_NEW_SESSION = '77777777-0000-4000-8000-000000000002';
  // It starts and ends before the copy is written, for the second message and the first.
  for (const id of [two, await idOf(c.id, 'one')]) {
    const from = events.length;
    await ask(c.id, 'EARLYEND', id);
    assert.ok(await until((e) => events.indexOf(e) >= from && e.type === 'restored'));
    assert.match(events.slice(from).find((e) => e.type === 'error').message, /died early/);
    assert.deepEqual(await texts(c.id), all);
    assert.equal(JSON.stringify(m.chats.get(c.id).sessions), saved);
  }
  await ask(c.id, 'three');
  assert.deepEqual(await texts(c.id), [...all, 'three', 'Echo: three'], 'and it goes on with its whole history');
});

test('editing before a compaction drops the summaries made after it', async (t) => {
  const { m, folder, saveSessions, ask, texts, idOf, lastArgs, promptOf } = setup(t);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  m.chats.update(c.id, { seed: 'BRANCH NOTES' }); // as a branch has
  await ask(c.id, 'one');
  await ask(c.id, 'two');
  // Right after a compaction, before the next session exists.
  await m.compact(c.id);
  await m.compact(c.id);
  assert.equal(m.chats.get(c.id).compactions.length, 1, 'an unused summary is replaced');
  assert.deepEqual(await texts(c.id), ['SUMMARY', 'one', 'Echo: one', 'two', 'Echo: two', 'SUMMARY']);
  await ask(c.id, 'two b', await idOf(c.id, 'two'));
  assert.deepEqual(await texts(c.id), ['SUMMARY', 'one', 'Echo: one', 'two b', 'Echo: two b']);
  assert.ok(promptOf(lastArgs()).includes('BRANCH NOTES') && !promptOf(lastArgs()).includes('Goal: summary'), 'seeded as that session was');

  // Two compactions, then back to the middle session and to its first message.
  for (const [n, q] of [[1, 'three'], [2, 'five']]) {
    await m.compact(c.id);
    process.env.FAKE_NEW_SESSION = `88888888-0000-4000-8000-00000000000${n}`;
    await ask(c.id, q);
    if (n === 1) await ask(c.id, 'four');
  }
  const [s1, s2] = m.chats.get(c.id).compactions.map((x) => x.summary);
  assert.equal(m.chats.get(c.id).sessions.length, 3);
  await ask(c.id, 'four b', await idOf(c.id, 'four'));
  assert.deepEqual((await texts(c.id)).slice(-5), ['SUMMARY', 'three', 'Echo: three', 'four b', 'Echo: four b']);
  assert.ok(promptOf(lastArgs()).includes(s1) && !promptOf(lastArgs()).includes(s2));
  process.env.FAKE_NEW_SESSION = '88888888-0000-4000-8000-000000000003';
  await ask(c.id, 'three b', await idOf(c.id, 'three'));
  assert.ok(!lastArgs().includes('--resume') && promptOf(lastArgs()).includes(s1));
  assert.deepEqual(await texts(c.id), ['SUMMARY', 'one', 'Echo: one', 'two b', 'Echo: two b', 'SUMMARY', 'three b', 'Echo: three b']);
});

test('over the budget an edit compacts what is left first, once', async (t) => {
  const { m, events, folder, saveSessions, ask, texts, idOf, lastArgs, args } = setup(t);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  await ask(c.id, 'one');
  process.env.FAKE_CONTEXT = '50000';
  m.closeLive(c.id);
  await ask(c.id, 'two');
  await ask(c.id, 'three');
  m.closeLive(c.id);
  m.chats.update(c.id, { budget: 20000 });
  const three = await idOf(c.id, 'three');
  await m.setMode({ chatId: c.id, mode: 'plan' });
  process.env.FAKE_NEW_SESSION = '88888888-0000-4000-8000-000000000009';
  await ask(c.id, 'three b', three);
  assert.ok(!lastArgs().includes('--resume'), 'a fresh session');
  assert.equal(lastArgs()[lastArgs().indexOf('--permission-mode') + 1], 'plan');
  assert.deepEqual(await texts(c.id), ['one', 'Echo: one', 'two', 'Echo: two', 'SUMMARY', 'three b', 'Echo: three b']);
  // The fresh session is over this small budget by itself: a summary cannot help.
  await ask(c.id, 'four');
  assert.equal(events.filter((e) => e.type === 'compacted').length, 1);
  assert.equal(args().filter((a) => a.includes('json')).length, 1, 'one summary was paid for');
  // It does compact again when the chat itself has grown.
  process.env.FAKE_CONTEXT = '90000';
  m.closeLive(c.id);
  await m.send({ chatId: c.id, text: 'five' });
  for (let i = 0; i < 200 && events.filter((e) => e.type === 'compacted').length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(events.filter((e) => e.type === 'compacted').length, 2);
});

// A chat that continues a session of 50K tokens with a budget of 20K.
function overBudget(t, options) {
  const x = setup(t, options);
  x.transcript(SID, 3);
  x.saveSessions();
  process.env.FAKE_CONTEXT = '50000';
  const { id } = x.m.chats.create({ accountId: 'a1', folder: x.folder, model: 'opus', engine: 'cli', sessions: [SID] });
  x.m.chats.update(id, { budget: 20000 });
  const all = (type) => x.events.filter((e) => e.type === type);
  return { ...x, id, all, summaries: () => x.args().filter((a) => a.includes('json')).length, starts: () => x.args().filter((a) => a.includes('--permission-prompt-tool')).length };
}

test('over the budget, what is written soon after an answer goes at once, with the whole chat', async (t) => {
  const { m, id, ask, all, until, idOf, summaries, starts } = overBudget(t, { awayMs: 60000 });
  await ask(id, 'one');
  await ask(id, 'two');
  assert.deepEqual([summaries(), starts()], [0, 1], 'no summary in between, and Claude Code stays open');
  await ask(id, 'two b', await idOf(id, 'two'));
  await m.send({ chatId: id, text: 'SLOW' });
  m.stop(id);
  await until((e) => e.type === 'done' && e.stopped);
  await ask(id, 'after a stop');
  assert.deepEqual([summaries(), all('compacting').length], [0, 0], 'the same for an edit and after a stop');
  // Another model would have to read all of it again, so a summary first costs less.
  await m.setModel({ chatId: id, model: 'sonnet' });
  await ask(id, 'three');
  assert.equal(summaries(), 1);
  assert.deepEqual(all('compacting').map((e) => [e.on, !!e.auto, !!e.failed]), [[true, false, false], [false, false, false]], 'and the page is told why it waits');
});

test('over the budget, other instructions for Claude also mean a summary first', async (t) => {
  const { m, id, ask, summaries } = overBudget(t, { awayMs: 60000 });
  await ask(id, 'one');
  await m.setAnswers({ chatId: id, answers: 'brief', rule: '' });
  await ask(id, 'two');
  assert.equal(summaries(), 1, 'they come before the chat, so none of it is in the cache any more');
});

test('a compaction that Tally begins by itself stops for a message', async (t) => {
  const { m, id, ask, all, until, texts } = overBudget(t);
  await ask(id, 'ENDLESS_SUMMARY'); // a summary of this chat never ends
  await until((e) => e.type === 'compacting' && e.on);
  assert.equal((await m.open(id)).compacting, 'auto', 'a page that opens the chat now knows it too');
  assert.equal((await ask(id, 'two')).ok, true);
  assert.deepEqual((await texts(id)).slice(-2), ['two', 'Echo: two']);
  assert.deepEqual([all('compacted').length, all('error').length], [0, 0]);
  await until(() => all('compacting').length === 3);
  assert.deepEqual(all('compacting').map((e) => e.on), [true, false, true], 'and begins again after the answer');
});

test('a message waits for a compaction the user asked for, and is told so in any language', async (t) => {
  const { m, id, ask, all, until } = overBudget(t, { awayMs: 60000 });
  await ask(id, 'ENDLESS_SUMMARY');
  const asked = m.compact(id);
  await until((e) => e.type === 'compacting' && e.on);
  I18N.add('es', require('../src/i18n/es'));
  I18N.use('es');
  let r;
  try { r = await m.send({ chatId: id, text: 'two' }); } finally { I18N.use('en'); }
  assert.deepEqual([r.ok, r.notYet], [false, true]);
  assert.match(r.message, /compactando/);
  m.remove(id);
  assert.equal(await asked, null, 'a chat that is removed does not wait for its summary');
  assert.deepEqual(all('compacting').map((e) => e.on), [true, false]);
});

test('a chat is not compacted while a subagent works on', async (t) => {
  const { m, id, ask, until, summaries } = overBudget(t, { awayMs: 30 });
  await ask(id, 'AGENTASKS');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(summaries(), 0, 'it would close Claude Code, and the subagent with it');
  m.permission({ chatId: id, requestId: 'perm2', allow: true });
  await until((e) => e.type === 'compacted');
});

test('a failed compaction does not lose the edited message', async (t) => {
  const { m, folder, saveSessions, ask, texts, idOf } = setup(t);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  process.env.FAKE_CONTEXT = '50000';
  await ask(c.id, 'FAIL_SUMMARY');
  await ask(c.id, 'two');
  m.chats.update(c.id, { budget: 20000 });
  await assert.rejects(ask(c.id, 'x', await idOf(c.id, 'two')), /summary failed/);
  assert.deepEqual(await texts(c.id), ['FAIL_SUMMARY', 'Echo: FAIL_SUMMARY', 'two', 'Echo: two']);
});

test('the pictures of an edited message are sent again with it', async (t) => {
  const { m, events, folder, cfg, saveSessions, ask } = setup(t);
  saveSessions();
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'look' }];
  write(path.join(cfg, 'projects', 'p', `${SID}.jsonl`), rec({ type: 'user', uuid: 'pic-1', parentUuid: null, message: { role: 'user', content } }));
  const c = m.chats.create({ accountId: 'a1', folder, sessions: [SID] });
  await ask(c.id, 'look again', 'pic-1');
  assert.ok(events.some((e) => e.type === 'message' && e.message.text === 'Echo: look again +1 picture'));
  const [msg] = (await m.open(c.id)).messages;
  assert.deepEqual([msg.text, m.image(msg.images[0].id)], ['look again', 'data:image/png;base64,AAAA']);
});

// ---------- permission modes ----------
test('permission modes follow the model, before, during and after the start', async (t) => {
  const { m, events, folder, ask, lastArgs } = setup(t);
  const haiku = 'claude-haiku-4-5-20251001';
  await assert.rejects(m.create({ accountId: 'a1', folder, model: haiku, mode: 'auto' }), /does not support auto/);
  await assert.rejects(m.create({ accountId: 'a1', folder, model: 'opus', mode: 'bypassPermissions' }), /Unknown/);
  m.chats.updateSettings({ permissionMode: 'auto' });
  assert.equal((await m.create({ accountId: 'a1', folder, model: haiku })).mode, 'default', 'the default mode is only used where it works');
  const c = await m.create({ accountId: 'a1', folder, model: 'opus', mode: 'default' });

  // Changed while the process is starting.
  const sending = ask(c.id, 'hi');
  await m.setMode({ chatId: c.id, mode: 'auto' });
  await sending;
  assert.equal(m.chats.get(c.id).mode, 'auto');
  assert.equal(m.live.get(c.id).session.mode, 'auto');

  process.env.FAKE_REFUSE = 'plan';
  t.after(() => { delete process.env.FAKE_REFUSE; });
  m.closeLive(c.id);
  await ask(c.id, 'again');
  assert.equal(lastArgs()[lastArgs().indexOf('--permission-mode') + 1], 'auto');
  await assert.rejects(m.setMode({ chatId: c.id, mode: 'plan' }), /Cannot set/);
  assert.equal(m.chats.get(c.id).mode, 'auto');

  const moved = await m.setModel({ chatId: c.id, model: haiku });
  assert.deepEqual([moved.model, moved.mode], [haiku, 'default']);
  assert.ok(events.some((e) => e.type === 'mode' && e.mode === 'default'));
  await assert.rejects(m.setMode({ chatId: c.id, mode: 'auto' }), /does not support auto/);
  await ask(c.id, 'PLANOK');
  assert.equal(m.chats.get(c.id).mode, 'acceptEdits', 'a change Claude Code makes is recorded');
});

test('two messages at once never start two processes', async (t) => {
  const { m, folder, args, until } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  const r = await Promise.allSettled([m.send({ chatId: c.id, text: 'a' }), m.send({ chatId: c.id, text: 'b' })]);
  assert.deepEqual(r.map((x) => !!x.value.notYet), [false, true], 'the second one is told to wait');
  await until((e) => e.type === 'done');
  assert.equal(args().filter((a) => a.includes('--permission-prompt-tool')).length, 1);
});

// ---------- page and disk traffic ----------
test('streamed text is joined, in order, and token counts do not write the file each time', async (t) => {
  const { m, events, folder } = setup(t);
  const c = await m.create({ accountId: 'a1', folder });
  for (const x of ['a', 'b', 'c']) m.emit(c.id, 'delta', { text: x });
  m.emit('other', 'status', {});
  assert.deepEqual(events.map((e) => e.type), ['status'], 'another chat does not send it early');
  m.emit(c.id, 'message', { message: {} });
  assert.deepEqual(events.slice(1).map((e) => e.text || e.type), ['abc', 'message']);
  m.emit(c.id, 'delta', { text: 'd' });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(events.pop().text, 'd');

  const onDisk = () => JSON.parse(fs.readFileSync(m.chats.file, 'utf8')).chats[c.id].contextTokens;
  m.chats.update(c.id, { contextTokens: 5 }, { later: true });
  assert.deepEqual([m.chats.get(c.id).contextTokens, onDisk()], [5, 0]);
  // A write that fails outside a user action must not take the app down.
  const save = m.chats.save;
  m.chats.save = () => { throw new Error('locked'); };
  m.chats.flush();
  m.chats.save = save;
  m.closeAll();
  assert.equal(onDisk(), 5);
});

// ---------- the API engine ----------
test('the API engine goes back too, also after a failed request, and restores on failure', async (t) => {
  const { m, folder, ask, texts, idOf } = setup(t);
  let fail = false;
  const seen = [];
  let n = 0;
  m.deps.secrets = { get: () => 'key' };
  m.deps.createApiClient = () => {
    if (fail) throw new Error('offline');
    return {
      models: { async *list() { yield { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }; } },
      messages: { create: async () => { throw new Error('no summary'); } },
      beta: { messages: { stream: (p) => {
        seen.push(p.messages.filter((x) => x.role === 'user').map((x) => x.content[0].text));
        return { on() { return this; }, abort() {}, finalMessage: async () => ({ id: `r${++n}`, content: [{ type: 'text', text: `answer ${n}` }], stop_reason: 'end_turn', usage: { input_tokens: 30000 } }) };
      } } },
    };
  };
  const c = await m.create({ accountId: 'a1', folder, model: 'claude-opus-5-5', engine: 'api' });
  await assert.rejects(m.setMode({ chatId: c.id, mode: 'plan' }), /no permission modes/);
  await ask(c.id, 'one');
  fail = true;
  await ask(c.id, 'two');
  fail = false;
  await ask(c.id, 'three');
  await ask(c.id, 'two b', await idOf(c.id, 'two'));
  assert.deepEqual(seen.pop(), ['one', 'two b']);
  assert.deepEqual(await texts(c.id), ['one', 'answer 1', 'two b', 'answer 3']);
  m.chats.update(c.id, { budget: 20000 });
  await assert.rejects(ask(c.id, 'x', await idOf(c.id, 'two b')), /no summary/);
  assert.deepEqual(await texts(c.id), ['one', 'answer 1', 'two b', 'answer 3']);
  m.chats.update(c.id, { budget: 100000 });
  await ask(c.id, 'uno', await idOf(c.id, 'one'));
  assert.deepEqual([seen.pop(), await texts(c.id)], [['uno'], ['uno', 'answer 4']]);
});

test('with the API engine too, a compaction Tally begins by itself stops for a message', async (t) => {
  const { m, folder, ask, until, events } = setup(t);
  m.deps.secrets = { get: () => 'key' };
  const stopped = [];
  m.deps.createApiClient = () => ({
    models: { async *list() { yield { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }; } },
    messages: { create: (_p, { signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { stopped.push(1); reject(new Error('aborted')); }); }) },
    beta: { messages: { stream: () => ({ on() { return this; }, abort() {}, finalMessage: async () => ({ id: 'r', content: [{ type: 'text', text: 'answer' }], stop_reason: 'end_turn', usage: { input_tokens: 30000 } }) }) } },
  });
  const c = await m.create({ accountId: 'a1', folder, model: 'claude-opus-5-5', engine: 'api' });
  m.chats.update(c.id, { budget: 20000 });
  await ask(c.id, 'one');
  await until((e) => e.type === 'compacting' && e.on);
  await ask(c.id, 'two');
  assert.equal(stopped.length, 1);
  assert.equal(events.some((e) => e.type === 'compacted' || e.type === 'error'), false);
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

test('an edited message keeps all its files, not only the pictures', async (t) => {
  const { m, events, folder, until, saveSessions } = setup(t);
  saveSessions();
  const at = { accountId: 'a1', model: 'claude-opus-5-5', engine: 'cli' };
  const c = await m.create({ accountId: 'a1', folder, model: 'opus', engine: 'cli' });
  const files = [];
  for (const file of [{ name: 'a.txt', data: Buffer.from('file body') }, { name: 'b.pdf', data: Buffer.from('%PDF-1.4 x') }]) files.push((await m.attach({ ...at, file })).id);
  await m.send({ chatId: c.id, text: 'read them', files });
  await until((e) => e.type === 'done');
  const sent = (await m.open(c.id)).messages.find((x) => x.role === 'user');
  assert.deepEqual(sent.attachments.map((a) => a.name), ['a.txt', 'b.pdf']);
  const event = events.find((e) => e.type === 'message' && e.message.role === 'user').message;
  assert.deepEqual(event.sent.map((f) => f.id), files, 'Retry can name the files again');
  events.length = 0;
  await m.edit({ chatId: c.id, messageId: sent.id, text: 'read them again' });
  const again = await until((e) => e.type === 'message' && e.message.role === 'user');
  assert.deepEqual([again.message.text, again.message.attachments.map((a) => a.name)], ['read them again', ['a.txt', 'b.pdf']]);
  await until((e) => e.type === 'done');
});

// Two accounts; `shared` says whether they read the same history.
function twoAccounts(t, shared) {
  const x = setup(t);
  const work = x.m.deps.store.accounts[0];
  const cfg = shared ? work.configDir : path.join(x.root, 'cfg2');
  fs.mkdirSync(path.join(cfg, 'projects', 'p'), { recursive: true });
  const other = { id: 'a2', label: 'Home', color: '#fff', configDir: path.join(x.root, 'home2') };
  x.m.deps.store.accounts.push(other);
  x.m.deps.store.find = (id) => x.m.deps.store.accounts.find((a) => a.id === id) || null;
  x.m.deps.realProjects = (a) => path.join(a.id === 'a2' ? cfg : a.configDir, 'projects');
  x.m.deps.findTranscript = (roots, id) => roots.map((r) => path.join(r, 'p', `${id}.jsonl`)).find((f) => fs.existsSync(f)) || null;
  const envs = [];
  const real = x.m.deps.spawnImpl;
  x.m.deps.spawnImpl = (cmd, args, opts) => { if (args.includes('--permission-prompt-tool')) envs.push(path.basename(opts.env.CLAUDE_CONFIG_DIR)); return real(cmd, args, opts); };
  return { ...x, envs };
}

test('a chat continues with whichever account is picked, with the same history', async (t) => {
  const { m, events, folder, saveSessions, ask, texts, envs, lastArgs } = twoAccounts(t, true);
  saveSessions();
  m.useAccount({ accountId: 'a1' });
  const c = await m.create({ accountId: 'a1', folder, model: 'opus', effort: 'high' });
  await ask(c.id, 'one');
  const [sid] = m.chats.get(c.id).sessions;
  const shown = async (id) => (await m.projects(id)).flatMap((p) => p.chats).map((x) => x.id);
  assert.deepEqual([await shown('a1'), await shown('a2')], [[c.id], [c.id]], 'listed once in both');
  m.useAccount({ accountId: 'a2' });
  await ask(c.id, 'two');
  assert.deepEqual(envs, ['cfg', 'home2'], 'the second message runs on the picked account');
  const a = lastArgs();
  assert.equal(a[a.indexOf('--resume') + 1], sid);
  assert.deepEqual((await texts(c.id)).filter((x) => /^(one|two)$/.test(x)), ['one', 'two']);
  assert.deepEqual([m.chats.get(c.id).accountId, m.chats.get(c.id).effort], ['a2', 'high']);
  assert.equal(events.filter((e) => e.type === 'account').length, 1);
  assert.ok(!events.some((e) => e.type === 'error'));
  await assert.rejects(async () => m.useAccount({ accountId: 'nope' }), /Account not found/);
});

test('switching while Claude answers does not cut the answer', async (t) => {
  const { m, folder, until, envs } = twoAccounts(t, true);
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  await m.send({ chatId: c.id, text: 'SLOW' });
  m.useAccount({ accountId: 'a2' });
  assert.match((await m.send({ chatId: c.id, text: 'x' })).message, /still answering/);
  assert.equal(m.chats.get(c.id).accountId, 'a1');
  m.stop(c.id);
  await until((e) => e.type === 'done');
  await m.send({ chatId: c.id, text: 'y' });
  assert.deepEqual(envs, ['cfg', 'home2']);
});

test('an account with its own history does not take over the chats of another', async (t) => {
  const { m, folder, saveSessions, ask } = twoAccounts(t, false);
  saveSessions();
  const c = await m.create({ accountId: 'a1', folder, model: 'opus' });
  await ask(c.id, 'one');
  m.useAccount({ accountId: 'a2' });
  assert.deepEqual(await m.projects('a2'), []);
  await assert.rejects(m.send({ chatId: c.id, text: 'two' }), /does not share its history/);
  assert.equal((await m.rename({ chatId: c.id, title: 'T' })).accountId, 'a1');
});

test('a Claude Code chat is adopted by the picked account', async (t) => {
  const { m, list, folder, transcript, ask, envs } = twoAccounts(t, true);
  transcript(SID);
  list.push({ id: SID, title: 'Old', folder, accountIds: ['a1', 'a2'], ownerId: 'a1', open: null });
  m.useAccount({ accountId: 'a2' });
  const r = await ask(`cc:${SID}`, 'go on');
  assert.deepEqual([m.chats.get(r.chatId).accountId, envs], ['a2', ['home2']]);
});

// ---------- allowing a tool for one chat, the budget notice, answers, summaries, export ----------
test('a tool allowed for one chat runs without asking again there, and only there', async (t) => {
  const { m, events, folder, until, ask } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  const other = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  await m.send({ chatId: c.id, text: 'NEEDPERM' });
  const p = await until((e) => e.type === 'permission' && e.requestId === 'perm1');
  assert.equal(m.permission({ chatId: c.id, requestId: p.requestId, allow: true, always: true }), true);
  await until((e) => e.type === 'message' && e.message.text === 'PERM:allow');
  assert.deepEqual(m.chats.get(c.id).allowed, ['Bash']);

  const n = events.length;
  await ask(c.id, 'NEEDPERM again');
  assert.equal(events.slice(n).some((e) => e.type === 'permission'), false, 'no question the second time in this chat');
  assert.ok(events.slice(n).some((e) => e.type === 'message' && e.message.text === 'PERM:allow'), 'the tool still ran');

  await m.send({ chatId: other.id, text: 'NEEDPERM' });
  await until((e) => e.type === 'permission' && e.chatId === other.id);
  assert.equal(m.permission({ chatId: other.id, requestId: 'perm1', allow: false }), true);
  assert.deepEqual(m.chats.get(other.id).allowed || [], [], 'another chat is not affected');

  m.permission({ chatId: c.id, requestId: 'x', allow: true });
  m.forgetTools({ chatId: c.id });
  assert.deepEqual(m.chats.get(c.id).allowed, []);
  m.allowTool(c.id, 'ExitPlanMode');
  assert.deepEqual(m.chats.get(c.id).allowed, [], 'approving a plan is never allowed for a whole chat');
});

test('near the budget a chat is told once, before it compacts', async (t) => {
  const { m, events, folder, transcript, ask } = setup(t);
  transcript(SID, 2);
  const c = m.chats.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli', sessions: [SID] });
  m.chats.update(c.id, { budget: 20000 });
  process.env.FAKE_CONTEXT = '17000'; // 85% of 20K, not over it
  await ask(c.id, 'go on');
  await ask(c.id, 'and on');
  const notices = events.filter((e) => e.type === 'notice' && /context budget/.test(e.text));
  assert.equal(notices.length, 1, 'one notice, not one per answer');
  assert.match(notices[0].text, /85% of its context budget \(17K of 20K\)/);
  assert.equal(events.some((e) => e.type === 'compacted'), false, 'it is not compacted yet');
});

test('how Claude answers is part of the start of the chat, and a change applies from the next message', async (t) => {
  const { m, ask, folder } = setup(t);
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli', answers: 'brief' });
  assert.equal(c.answers, 'brief');
  await ask(c.id, 'hello');
  const first = fs.readFileSync(path.join(m.promptDir, `${c.id}.md`), 'utf8');
  assert.match(first, /Answer briefly/);
  assert.match(first, /subagent/);

  const same = await m.setAnswers({ chatId: c.id, answers: 'brief', rule: '' });
  assert.equal(same.answers, 'brief');
  const changed = await m.setAnswers({ chatId: c.id, answers: 'thorough', rule: 'Add a test for every change, but do not touch the API layer' });
  assert.deepEqual([changed.answers, changed.rule], ['thorough', 'Add a test for every change, but do not touch the API layer']);
  assert.equal(m.live.has(c.id), false, 'the running session is closed; the next message starts with the new instructions');

  await ask(c.id, 'hello again');
  const second = fs.readFileSync(path.join(m.promptDir, `${c.id}.md`), 'utf8');
  assert.match(second, /Answer in full/);
  assert.match(second, /do not touch the API layer/);
  assert.doesNotMatch(second, /Answer briefly/);
});

test('a compaction summary can be corrected until the next message uses it', async (t) => {
  const { m, events, folder, transcript, until, promptOf, args, ask } = setup(t);
  transcript(SID, 3);
  const c = m.chats.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli', sessions: [SID] });
  process.env.FAKE_CONTEXT = '50000';
  m.chats.update(c.id, { budget: 20000 });
  await m.send({ chatId: c.id, text: 'go on' });
  await until((e) => e.type === 'compacted');
  const before = (await m.open(c.id)).messages.find((x) => x.role === 'summary');
  assert.equal(before.editable, true, 'the page can offer to review it');

  const fixed = await m.editSummary({ chatId: c.id, summary: 'Goal: fix the login redirect\nDecisions: keep the cookie' });
  assert.equal(fixed.summary, 'Goal: fix the login redirect\nDecisions: keep the cookie');
  assert.equal((await m.open(c.id)).messages.find((x) => x.role === 'summary').text, fixed.summary);
  assert.ok(m.chats.get(c.id).seed.includes('keep the cookie'));

  process.env.FAKE_CONTEXT = '1000';
  process.env.FAKE_NEW_SESSION = '99999999-8888-7777-6666-555555555555';
  await ask(c.id, 'after compaction');
  const start = args().filter((a) => a.includes('stream-json')).pop();
  assert.ok(promptOf(start).includes('keep the cookie'), 'the corrected summary is what Claude starts from');
  await assert.rejects(m.editSummary({ chatId: c.id, summary: 'too late' }), /already in use/);
  assert.equal((await m.open(c.id)).messages.find((x) => x.role === 'summary').editable, undefined);
  assert.ok(events.length > 0);
});

test('a chat exports as Markdown, and a local model writes its title when the summarizer is local', async (t) => {
  const { m, until, ask, folder, saveSessions } = setup(t);
  saveSessions(); // the fake keeps its transcripts, as Claude Code does
  const asked = [];
  m.deps.ollama = {
    status: async () => ({ models: [{ name: 'llama3' }] }),
    chat: async (_url, model) => { asked.push(model); return '"Fix the login redirect."\nand more'; },
  };
  m.chats.updateSettings({ summarizer: 'ollama' });
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  await ask(c.id, 'the login redirect loops after sign in');
  const titled = await until((e) => e.type === 'title');
  assert.equal(titled.title, 'Fix the login redirect');
  assert.deepEqual(asked, ['llama3']);
  assert.equal((await m.open(c.id)).chat.title, 'Fix the login redirect');

  const ex = await m.exportMarkdown({ chatId: c.id });
  assert.equal(ex.title, 'Fix the login redirect');
  assert.match(ex.markdown, /## You[^\n]*\n\nthe login redirect loops after sign in/);
  assert.match(ex.markdown, /## Claude \(claude-sonnet-5-5\)/, 'the model that wrote the answer is named');
});

test('with the Claude summarizer a new chat keeps its first words as the title', async (t) => {
  const { m, ask, folder } = setup(t);
  m.deps.ollama = { status: async () => ({ models: [{ name: 'llama3' }] }), chat: async () => { throw new Error('not called'); } };
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  await ask(c.id, 'the login redirect loops after sign in');
  assert.equal((await m.open(c.id)).chat.title, 'the login redirect loops after sign in');
});

test('when Ollama does not answer, Claude writes the summary and the chat says so', async (t) => {
  const { m, ask, folder, until } = setup(t);
  m.deps.ollama = { status: async () => ({ models: [{ name: 'llama3' }] }), chat: async () => { throw new Error('connect ECONNREFUSED'); } };
  m.chats.updateSettings({ summarizer: 'ollama' });
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  await ask(c.id, 'the login redirect loops after sign in');
  const text = await m.summarize(m.chats.get(c.id), 'the user asked about a login redirect loop');
  const n = await until((e) => e.type === 'notice');
  assert.match(n.text, /Ollama did not answer \(connect ECONNREFUSED\)\. Claude writes this summary\./);
  assert.equal(typeof text, 'string');
});

test('a chat shows the subagents it started, read back from the files Claude Code keeps', async (t) => {
  const { m, cfg, folder, transcript } = setup(t, { sessions: [{ id: SID, title: 'Old chat', lastUsed: 5 }] });
  transcript(SID);
  const dir = path.join(cfg, 'projects', 'p', SID, 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent-x1.jsonl'), rec({ type: 'assistant', timestamp: '2026-01-01T10:00:00.000Z', message: { id: 's1', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: 'Checked.' }], usage: { input_tokens: 2, cache_read_input_tokens: 30, output_tokens: 4 }, stop_reason: 'end_turn' } }));
  fs.writeFileSync(path.join(dir, 'agent-x1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Check it', toolUseId: 'toolu_x1' }));
  const opened = await m.open(`cc:${SID}`);
  assert.equal(opened.subagents.length, 1);
  assert.equal(opened.subagents[0].description, 'Check it');
  assert.equal(opened.subagents[0].answer, 'Checked.');
  assert.equal(opened.subagents[0].tokens.total, 36);
  assert.equal(opened.messages.length, 4, 'the subagent adds no messages to the chat');
  const c = await m.create({ accountId: 'a1', folder, model: 'sonnet', engine: 'cli' });
  assert.deepEqual((await m.open(c.id)).subagents, []);
});
