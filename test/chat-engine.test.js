'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir } = require('./helpers');
const { ClaudeCodeSession, runOneShot } = require('../src/core/chat/claudeCodeEngine');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
// Runs the fake CLI with node, whatever "claude" path the engine was given.
const spawnFake = (_cmd, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, shell: false });

function collect(session) {
  const events = [];
  for (const type of ['session', 'delta', 'tool', 'message', 'usage', 'permission', 'done', 'exit']) session.on(type, (p) => events.push({ type, p }));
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
  assert.equal(events.find((e) => e.type === 'message').p.text, 'Echo: hello');
  const usage = events.filter((e) => e.type === 'usage');
  assert.equal(usage.length, 1);
  assert.deepEqual(usage[0].p, { input: 10, cacheRead: 1000, cacheWrite: 50, output: 5, contextTokens: 1065 });
  assert.equal(events.find((e) => e.type === 'done').p.ok, true);
  assert.equal(s.busy, false);
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  for (const a of ['-p', '--input-format', 'stream-json', '--output-format', '--verbose', '--include-partial-messages', '--permission-prompts', 'host', '--model', 'sonnet', '--append-system-prompt-file', '--permission-mode', 'acceptEdits']) assert.ok(args.includes(a), a);
  assert.ok(!args.includes('--resume'));
});

test('resumes a session and reports tool calls with their results', async (t) => {
  const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const { s, events, log } = start({ opts: { resumeId: sid } });
  t.after(() => s.close());
  s.send('use a TOOL');
  await until(events, (e) => e.type === 'done');
  assert.equal(s.sessionId, sid);
  const tools = events.filter((e) => e.type === 'tool').map((e) => e.p);
  assert.deepEqual(tools[0], { id: 'tu1', name: 'Read', input: { file_path: 'a.js' } });
  assert.equal(tools[1].output, 'file body');
  const args = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  assert.equal(args[args.indexOf('--resume') + 1], sid);
});

test('permission requests go to the host and the answer reaches the CLI', async (t) => {
  for (const allow of [true, false]) {
    const { s, events } = start();
    t.after(() => s.close());
    s.send('NEEDPERM');
    const perm = await until(events, (e) => e.type === 'permission');
    assert.deepEqual(perm.p, { requestId: 'perm1', tool: 'Bash', input: { command: 'ls' }, title: null });
    s.answerPermission('perm1', allow, perm.p.input);
    await until(events, (e) => e.type === 'done');
    assert.equal(events.find((e) => e.type === 'message').p.text, allow ? 'PERM:allow' : 'PERM:deny');
  }
});

test('interrupt and model changes are control requests answered by the CLI', async (t) => {
  const { s } = start();
  t.after(() => s.close());
  assert.equal((await s.interrupt()).response.handled, 'interrupt');
  assert.equal((await s.setModel('opus')).response.handled, 'set_model');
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
