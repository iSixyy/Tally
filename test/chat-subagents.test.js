'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpDir } = require('./helpers');
const { Subagents, readSubagents, mergeSubagents } = require('../src/core/chat/subagents');
const { ClaudeCodeSession } = require('../src/core/chat/claudeCodeEngine');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const spawnFake = (_cmd, args, opts) => spawn(process.execPath, [FAKE, ...args], { ...opts, shell: false });

// An assistant record of a subagent, as stream-json and the subagent files write it.
const assistant = (id, content, usage, extra = {}) => ({ type: 'assistant', message: { id, model: 'claude-sonnet-5', role: 'assistant', content, usage, ...extra } });
const tokens = (input, cacheRead = 0, output = 0) => ({ input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0, output_tokens: output });

test('a subagent counts each message once, however many records it was written in', () => {
  const l = new Subagents();
  l.register('toolu_1', { type: 'Explore', description: 'Find the bug', prompt: 'Find it' });
  // Two records of the same message: the count so far, then the final one. Counted once.
  l.feed('toolu_1', assistant('m1', [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'src/app.js' } }], tokens(10, 100, 1)));
  l.feed('toolu_1', assistant('m1', [{ type: 'text', text: 'It is here.' }], tokens(10, 100, 9)));
  l.feed('toolu_1', assistant('m2', [{ type: 'text', text: 'Done.' }], tokens(20, 300, 5), { stop_reason: 'end_turn' }));
  const [s] = l.list();
  assert.equal(s.tokens.input, 30);
  assert.equal(s.tokens.cacheRead, 400);
  assert.equal(s.tokens.output, 14);
  assert.equal(s.tokens.total, 444);
  assert.equal(s.toolCount, 1);
  assert.deepEqual(s.steps, [{ id: 'r1', tool: 'Read', target: 'src/app.js', error: false }]);
  assert.equal(s.answer, 'Done.');
  assert.equal(s.status, 'done');
  assert.equal(s.type, 'Explore');
  assert.equal(s.model, 'claude-sonnet-5');
  assert.ok(s.cost > 0, 'API-equivalent cost is estimated from the prices table');
});

test('a failed tool result marks its step, and an errored Agent call marks the subagent failed', () => {
  const l = new Subagents();
  l.register('toolu_2', { type: 'general-purpose', description: 'Run tests' });
  l.feed('toolu_2', assistant('m1', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } }], tokens(5), { stop_reason: 'tool_use' }));
  l.feed('toolu_2', { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'boom', is_error: true }] } });
  const [s] = l.list();
  assert.equal(s.steps[0].error, true);
  assert.equal(s.status, 'running', 'a tool call is not the end of the subagent');
  assert.equal(l.fail('toolu_2'), true);
  assert.equal(l.list()[0].status, 'failed');
  assert.equal(l.fail('no-such-agent'), false);
});

test('the task given is the first user record, unless the Agent call already named it', () => {
  const l = new Subagents();
  l.feed('toolu_3', { type: 'user', message: { role: 'user', content: 'From the file' } });
  l.feed('toolu_3', { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Later text' }] } });
  assert.equal(l.list()[0].prompt, 'From the file');
  const named = new Subagents();
  named.register('toolu_4', { prompt: 'From the call' });
  named.feed('toolu_4', { type: 'user', message: { role: 'user', content: 'From the file' } });
  assert.equal(named.list()[0].prompt, 'From the call');
});

test('records that are not messages, and synthetic ones, are ignored', () => {
  const l = new Subagents();
  assert.equal(l.feed('toolu_5', { type: 'system', message: {} }), false);
  assert.equal(l.feed('toolu_5', null), false);
  assert.equal(l.feed('', assistant('m', [], tokens(1))), false);
  l.feed('toolu_5', assistant('x', [], tokens(7), { model: '<synthetic>' }));
  assert.equal(l.list()[0].tokens.total, 0, 'a synthetic placeholder spends nothing');
});

test('the subagents of a chat are read back from the files Claude Code keeps', async () => {
  const dir = tmpDir('subagents');
  const main = path.join(dir, 'session-1.jsonl');
  fs.writeFileSync(main, '');
  const sub = path.join(dir, 'session-1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const lines = [
    { type: 'user', timestamp: '2026-01-01T10:00:00.000Z', message: { role: 'user', content: 'Look at the repo' } },
    { type: 'assistant', timestamp: '2026-01-01T10:00:05.000Z', message: { id: 'a1', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id: 'x1', name: 'Grep', input: { pattern: 'TODO' } }], usage: tokens(50, 500, 4) } },
    { type: 'assistant', timestamp: '2026-01-01T10:01:00.000Z', message: { id: 'a2', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: 'Three TODOs.' }], usage: tokens(60, 600, 8), stop_reason: 'end_turn' } },
  ];
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find TODOs', toolUseId: 'toolu_9' }));
  fs.writeFileSync(path.join(sub, 'agent-zzz.jsonl'), JSON.stringify(lines[1]) + '\n');
  fs.writeFileSync(path.join(sub, 'notes.txt'), 'not a subagent');

  const list = await readSubagents([main, null, path.join(dir, 'missing.jsonl')]);
  assert.equal(list.length, 2);
  const [known, unknown] = list;
  assert.equal(known.id, 'toolu_9', 'matched to the Agent call by its tool id');
  assert.equal(known.type, 'Explore');
  assert.equal(known.description, 'Find TODOs');
  assert.equal(known.prompt, 'Look at the repo');
  assert.equal(known.status, 'done');
  assert.equal(known.durationMs, 60000);
  assert.equal(known.tokens.total, 50 + 500 + 4 + 60 + 600 + 8);
  assert.equal(known.toolCount, 1);
  assert.equal(known.answer, 'Three TODOs.');
  assert.equal(unknown.id, 'file:agent-zzz.jsonl', 'a subagent without its meta file is still counted');
  assert.equal(unknown.status, 'running');
  assert.deepEqual(await readSubagents([]), []);
});

test('the live subagents take precedence over the saved ones of the same id', () => {
  const saved = [{ id: 'a', startedAt: 20, tokens: { total: 1 } }];
  const live = [{ id: 'a', startedAt: 20, tokens: { total: 9 } }, { id: 'b', startedAt: 10, tokens: { total: 4 } }];
  const merged = mergeSubagents(saved, live);
  assert.deepEqual(merged.map((s) => [s.id, s.tokens.total]), [['b', 4], ['a', 9]]);
  assert.deepEqual(mergeSubagents(undefined, undefined), []);
});

// A chat that calls an Agent: the engine shows the call, counts the subagent, and keeps its
// messages out of the chat.
test('a live Agent call is counted for the subagents panel and kept out of the messages', async (t) => {
  const log = path.join(tmpDir('fake-log'), 'args.log');
  const s = new ClaudeCodeSession({ claudePath: 'claude.exe', cwd: tmpDir('cwd'), env: { ...process.env, FAKE_LOG: log }, model: 'sonnet', spawnImpl: spawnFake });
  t.after(() => s.close());
  const events = [];
  for (const type of ['message', 'subagents', 'done', 'tool']) s.on(type, (p) => events.push({ type, p }));
  s.start();
  s.send('SPAWN a helper');
  await new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => (events.some((e) => e.type === 'done') ? resolve() : Date.now() - t0 > 8000 ? reject(new Error('timed out')) : setTimeout(tick, 20));
    tick();
  });

  const last = events.filter((e) => e.type === 'subagents').pop().p;
  assert.equal(last.length, 1);
  const [sub] = last;
  assert.equal(sub.id, 'agent1');
  assert.equal(sub.type, 'Explore');
  assert.equal(sub.description, 'Find configs');
  assert.equal(sub.prompt, 'List the config files');
  assert.equal(sub.status, 'done');
  assert.equal(sub.model, 'claude-haiku-5-5');
  assert.equal(sub.toolCount, 1);
  assert.deepEqual(sub.steps, [{ id: 'sub_t1', tool: 'Glob', target: '**/*.json', error: true }]);
  assert.equal(sub.answer, 'Found nothing');
  assert.equal(sub.tokens.total, 100 + 4000 + 20 + 150 + 4100 + 12);

  const texts = events.filter((e) => e.type === 'message').map((e) => e.p.text || '');
  assert.ok(texts.every((x) => !x.includes('Found nothing')), 'the subagent\'s answer is not a message of the chat');
  assert.ok(events.some((e) => e.type === 'tool' && e.p.name === 'Agent'), 'the Agent call itself is still a tool row');
});
