'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir } = require('./helpers');
const { ClaudeCodeSession, runOneShot } = require('../src/core/chat/claudeCodeEngine');

const { ImageStore } = require('../src/core/chat/images');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
// Runs the fake CLI with node, whatever "claude" path the engine was given.
const spawnFake = (_cmd, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, shell: false });

function collect(session) {
  const events = [];
  for (const type of ['session', 'delta', 'tool', 'message', 'usage', 'permission', 'done', 'exit', 'status', 'permission-cancel', 'mode']) session.on(type, (p) => events.push({ type, p }));
  return events;
}
const until = (events, pred, ms = 8000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => { const e = events.find(pred); if (e) resolve(e); else if (Date.now() - t0 > ms) reject(new Error('timed out')); else setTimeout(tick, 20); };
  tick();
});

function start(extra = {}) {
  const log = path.join(tmpDir('fake-log'), 'args.log');
  const s = new ClaudeCodeSession({ claudePath: 'claude.exe', cwd: tmpDir('cwd'), env: { ...process.env, FAKE_LOG: log, ...extra.env }, model: 'sonnet', spawnImpl: spawnFake, ...extra.opts });
  const events = collect(s);
  s.start();
  return { s, events, log };
}

test('streams a reply: session id, text deltas, merged message, usage once, done', async (t) => {
  const { s, events, log } = start({ opts: { appendPromptFile: path.join(tmpDir('p'), 'p.md'), permissionMode: 'acceptEdits' } });
  t.after(() => s.close());
  assert.equal(s.send('hello'), true);
  await until(events, (e) => e.type === 'done');
  assert.equal(events.find((e) => e.type === 'session').p.sessionId, '11111111-2222-3333-4444-555555555555');
  assert.equal(events.filter((e) => e.type === 'delta').map((e) => e.p).join(''), 'Echo: hello');
  const messages = events.filter((e) => e.type === 'message');
  assert.ok(messages.length >= 1 && messages.every((e) => e.p.id === messages[0].p.id && e.p.text === 'Echo: hello'), 'thinking alone is never a message');
  assert.deepEqual(events.filter((e) => e.type === 'status').map((e) => e.p.state), ['requesting', 'thinking']);
  // The count so far, then the final one.
  const { sentAt, ...usage } = events.filter((e) => e.type === 'usage').pop().p;
  assert.deepEqual(usage, { input: 10, cacheRead: 1000, cacheWrite: 50, output: 5, contextTokens: 1065 });
  assert.ok(Math.abs(Date.now() - sentAt) < 10000, 'the cache is counted from the request');
  assert.equal(events.find((e) => e.type === 'done').p.ok, true);
  assert.equal(s.busy, false);
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  for (const a of ['-p', '--input-format', 'stream-json', '--output-format', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--model', 'sonnet', '--append-system-prompt-file', '--permission-mode', 'acceptEdits']) assert.ok(args.includes(a), a);
  assert.ok(!args.includes('--resume') && !args.includes('--effort'));
});

test('resumes a session and reports tool calls with their results', async (t) => {
  const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const { s, events, log } = start({ opts: { resumeId: sid } });
  t.after(() => s.close());
  s.send('use a TOOL');
  await until(events, (e) => e.type === 'done');
  assert.equal(s.sessionId, sid);
  const tools = events.filter((e) => e.type === 'tool').map((e) => e.p);
  assert.deepEqual([tools[0].id, tools[0].name, tools[0].input], ['tu1', 'Read', { file_path: 'a.js' }]);
  assert.equal(tools[0].output, 'file body');
  const withTool = events.find((e) => e.type === 'message' && e.p.tools.length);
  assert.ok(withTool && events.indexOf(withTool) < events.findIndex((e) => e.type === 'tool'), 'the message comes with its tool call');
  assert.ok(!events.some((e) => e.type === 'message' && e.p.text.includes('SUBAGENT')));
  assert.ok(!events.some((e) => e.type === 'usage' && e.p.contextTokens > 99999));
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  assert.equal(args[args.indexOf('--resume') + 1], sid);
});

test('a picture a tool returns comes with it, and is kept out of the text', async (t) => {
  const images = new ImageStore();
  const { s, events } = start({ opts: { images } });
  t.after(() => s.close());
  s.send('TOOL PICTURE');
  await until(events, (e) => e.type === 'done');
  const tool = events.find((e) => e.type === 'tool').p;
  assert.equal(tool.output, 'file body');
  assert.equal(images.url(tool.images[0].id), 'data:image/png;base64,iVBORw0KGgo=');
});

test('permission modes: set, refused, changed by Claude Code itself', async (t) => {
  const { s, events, log } = start({ opts: { permissionMode: 'auto', resumeId: 'x', fork: true, resumeAt: 'rec-9' }, env: { FAKE_REFUSE: 'plan' } });
  t.after(() => s.close());
  s.send('hello');
  await until(events, (e) => e.type === 'done');
  assert.equal(events.filter((e) => e.type === 'mode').length, 0, 'nothing to report when it is the mode it was started with');
  await assert.rejects(s.setMode('plan'), /Cannot set/);
  assert.equal(s.mode, 'auto');
  s.send('PLANOK');
  await until(events, (e) => e.type === 'mode' && e.p === 'acceptEdits');
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  assert.deepEqual(['--permission-mode', '--resume-session-at', '--resume'].map((f) => args[args.indexOf(f) + 1]), ['auto', 'rec-9', 'x']);
  assert.ok(args.includes('--fork-session'));
});

test('a mode picked before the first message is not set back by it', async (t) => {
  const { s, events } = start();
  t.after(() => s.close());
  const set = s.setMode('acceptEdits');
  s.send('hello');
  await set;
  await until(events, (e) => e.type === 'done');
  assert.equal(s.mode, 'acceptEdits');
  assert.ok(!events.some((e) => e.type === 'mode' && e.p === 'default'));
});

test('what an edit changed comes with its result, and its file is known while it is written', async (t) => {
  const { s, events } = start();
  t.after(() => s.close());
  const dir = s.opts.cwd;
  fs.writeFileSync(path.join(dir, 'ping.js'), "// ping\nsay('Pong!');\n");
  fs.writeFileSync(path.join(dir, 'index.js'), 'one\n');
  const steps = [];
  s.on('tool-start', ({ id, name, owner }) => steps.push(`start ${id} ${name} ${owner}`));
  s.on('tool-end', ({ id, known }) => steps.push(`end ${id}${known ? ' known' : ''}`));
  s.send('write CODE');
  await until(events, (e) => e.type === 'done');
  assert.deepEqual(steps, ['start e1 Edit e1', 'end e1 known', 'start b1 Bash b1', 'end b1', 'start a1 Agent a1', 'end a1', 'start s1 Edit a1', 'end s1']);
  const file = fs.realpathSync.native(path.join(dir, 'ping.js'));
  const [edit] = events.filter((e) => e.type === 'tool').map((e) => e.p);
  assert.deepEqual(edit.input, { file_path: edit.changes[0].path }, 'the texts are not sent twice');
  assert.deepEqual([fs.realpathSync.native(edit.changes[0].path), edit.changes[0].added, edit.changes[0].removed], [file, 1, 1]);
  const status = events.filter((e) => e.type === 'status').map((e) => e.p).find((p) => p.file);
  assert.deepEqual([status.state, status.tool, path.basename(status.file), status.lines], ['tool', 'Edit', 'ping.js', undefined]);
  s.addChanges('b1', [{ path: file, added: 1, removed: 0, hunks: [] }]);
  assert.deepEqual(events.pop().p.changes.length, 1);
});

test('permission requests go to the host and the answer reaches the CLI', async (t) => {
  for (const allow of [true, false]) {
    const { s, events } = start();
    t.after(() => s.close());
    s.send('NEEDPERM');
    const perm = await until(events, (e) => e.type === 'permission');
    assert.deepEqual(perm.p, { requestId: 'perm1', tool: 'Bash', input: { command: 'ls' }, title: null, toolId: 'tu9' });
    s.answerPermission('perm1', allow, perm.p.input);
    await until(events, (e) => e.type === 'done');
    assert.equal(events.find((e) => e.type === 'message').p.text, allow ? 'PERM:allow' : 'PERM:deny');
  }
});

test('model and effort changes report what the CLI really applied, and its refusals', async (t) => {
  const { s, log } = start({ opts: { effort: 'low' } });
  t.after(() => s.close());
  assert.deepEqual(await s.applied(), { model: 'claude-sonnet-5-5', effort: 'low' });
  await s.setModel('opus');
  await s.setEffort('max');
  assert.deepEqual(await s.applied(), { model: 'claude-opus-5-5', effort: 'max' });
  await s.setEffort(null);
  assert.equal((await s.applied()).effort, 'medium');
  await assert.rejects(s.setModel('claude-nope-9'), /not found/);
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  assert.equal(args[args.indexOf('--effort') + 1], 'low');
});

test('stopping ends the turn without an error and withdraws open permission requests', async (t) => {
  for (const text of ['SLOW', 'NEEDPERM']) {
    const { s, events } = start();
    t.after(() => s.close());
    s.send(text);
    if (text === 'NEEDPERM') await until(events, (e) => e.type === 'permission');
    await s.interrupt();
    const done = await until(events, (e) => e.type === 'done');
    assert.deepEqual([done.p.ok, done.p.stopped, done.p.error], [true, true, null]);
    if (text === 'NEEDPERM') assert.ok(events.some((e) => e.type === 'permission-cancel' && e.p.requestId === 'perm1'));
  }
});

test('a process that ends in the middle of an answer always says so', async () => {
  for (const [text, re] of [['CRASH', /it broke/], ['QUIT', /closed before it finished/]]) {
    const { s, events } = start();
    s.send(text);
    const exit = await until(events, (e) => e.type === 'exit');
    assert.match(exit.p.message, re);
    assert.equal(s.busy, false);
  }
});

test('a failed request is one error, not also a message', async (t) => {
  const { s, events } = start();
  t.after(() => s.close());
  s.send('NOLOGIN');
  const done = await until(events, (e) => e.type === 'done');
  assert.deepEqual([done.p.ok, done.p.error], [false, 'Not logged in']);
  assert.ok(!events.some((e) => e.type === 'message'));
});

test('a closed session reports its exit and refuses new messages', async () => {
  const { s, events } = start();
  s.close();
  await until(events, (e) => e.type === 'exit');
  assert.equal(s.send('late'), false);
});

test('one-shot summaries run with no session and no tool prompts', async () => {
  const log = path.join(tmpDir('oneshot'), 'args.log');
  const r = await runOneShot({ claudePath: 'claude.exe', cwd: tmpDir('c'), env: { ...process.env, FAKE_LOG: log }, prompt: 'abcdef', spawnImpl: spawnFake });
  assert.equal(r.text, 'Goal: summary of 6 chars');
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  for (const a of ['--no-session-persistence', '--permission-prompts', 'none', '--model', 'haiku', '--strict-mcp-config']) assert.ok(args.includes(a), a);
  await assert.rejects(runOneShot({ claudePath: 'claude.exe', cwd: tmpDir('c'), env: process.env, prompt: 'FAIL_SUMMARY', spawnImpl: spawnFake }), /summary failed/);
});

test('a one-shot summary can be stopped, and its process ends', async () => {
  const stop = new AbortController();
  let child;
  const run = runOneShot({ claudePath: 'claude.exe', cwd: tmpDir('c'), env: process.env, prompt: 'ENDLESS_SUMMARY', signal: stop.signal, spawnImpl: (...a) => { child = spawnFake(...a); return child; } });
  const ended = new Promise((r) => { child.once('exit', r); });
  stop.abort();
  await assert.rejects(run, /Stopped/);
  await ended;
  await assert.rejects(runOneShot({ claudePath: 'claude.exe', prompt: 'x', signal: stop.signal, spawnImpl: () => assert.fail('it must not start') }), /Stopped/);
});
