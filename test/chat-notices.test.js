'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ChatNotices, describe, plain } = require('../src/core/chat/notices');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function setup({ wanted = true, onScreen = null } = {}) {
  const shown = [];
  const calls = [];
  const now = { onScreen };
  const n = new ChatNotices({
    wanted: () => wanted,
    sees: (id) => id === now.onScreen,
    chat: (id) => ({ title: `Chat ${id}`, folder: 'D:\\work\\shop' }),
    open: (id) => calls.push(['open', id]),
    answer: (a) => calls.push(['answer', a]),
    show: (o) => { const t = { ...o, closed: false, close() { t.closed = true; } }; shown.push(t); return t; },
  }, { wait: 5 });
  const ask = (chatId, requestId, tool, input) => n.onEvent({ chatId, type: 'permission', requestId, tool, input });
  return { n, shown, calls, now, ask };
}

test('an answer that ends out of sight is announced with its first words', async () => {
  const { n, shown, calls } = setup();
  n.onEvent({ chatId: 'a', type: 'message', message: { role: 'assistant', text: 'Working on it' } });
  n.onEvent({ chatId: 'a', type: 'message', message: { role: 'assistant', text: '**Done.** All 14 tests pass.' } });
  n.onEvent({ chatId: 'a', type: 'done' });
  await sleep(20);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Claude has finished');
  assert.equal(shown[0].body, 'Chat a\nDone. All 14 tests pass.');
  assert.equal(shown[0].stay, false);
  shown[0].onClick();
  assert.deepEqual(calls, [['open', 'a']]);
});

test('nothing is said about the chat on screen, a stopped answer or when it is turned off', async () => {
  const seen = setup({ onScreen: 'a' });
  seen.ask('a', 'r1', 'Bash', { command: 'ls' });
  seen.n.onEvent({ chatId: 'a', type: 'done' });
  const stopped = setup();
  stopped.n.onEvent({ chatId: 'a', type: 'done', stopped: true });
  stopped.n.onEvent({ chatId: 'a', type: 'error', message: 'Stopped.', stopped: true });
  const off = setup({ wanted: false });
  off.ask('a', 'r1', 'Bash', { command: 'ls' });
  off.n.onEvent({ chatId: 'a', type: 'error', message: 'It broke' });
  await sleep(20);
  assert.deepEqual([seen.shown, stopped.shown, off.shown], [[], [], []]);
});

test('a queued message that goes out right after an answer is not the end', async () => {
  const { n, shown } = setup();
  n.onEvent({ chatId: 'a', type: 'done' });
  n.onEvent({ chatId: 'a', type: 'message', message: { role: 'user', text: 'and now this' } });
  await sleep(20);
  assert.equal(shown.length, 0);
  n.onEvent({ chatId: 'a', type: 'error', message: 'API Error: 529' });
  await sleep(20);
  assert.equal(shown[0].title, 'Claude stopped with an error');
  assert.match(shown[0].body, /529/);
});

test('a permission stays on screen and is answered from its buttons', () => {
  const { shown, calls, ask } = setup();
  ask('a', 'r1', 'Bash', { command: 'npm test', description: 'Run the tests' });
  assert.equal(shown[0].stay, true);
  assert.deepEqual(shown[0].buttons, ['Allow', 'Deny']);
  assert.equal(shown[0].body, 'Chat a\nnpm test');
  shown[0].onButton(0);
  ask('b', 'r2', 'Bash', { command: 'rm -r dist' });
  shown[1].onButton(1);
  assert.deepEqual(calls, [['answer', { chatId: 'a', requestId: 'r1', allow: true }], ['answer', { chatId: 'b', requestId: 'r2', allow: false }]]);
});

test('Allow is only offered when the whole request can be read', () => {
  const { shown, calls, ask } = setup();
  ask('a', 'r1', 'Bash', { command: 'x'.repeat(300) });
  ask('a', 'r2', 'Bash', { command: 'npm test', dangerouslyDisableSandbox: true });
  ask('a', 'r3', 'Edit', { file_path: 'D:\\work\\shop\\src\\a.js', old_string: 'a', new_string: 'b' });
  ask('a', 'r4', 'Bash', { command: 'a\nb\nc\nd' });
  for (const t of shown) assert.deepEqual(t.buttons, ['Review', 'Deny']);
  assert.match(shown[2].body, /src.a\.js$/, 'the path is shown from the project folder');
  assert.match(shown[3].body, /c …$/);
  shown[0].onButton(0);
  assert.deepEqual(calls, [['open', 'a']]);
  ask('a', 'r5', 'ExitPlanMode', { plan: '## Plan\n\n1. First.' });
  assert.deepEqual(shown[4].buttons, ['Read the plan']);
});

test('a notification goes when its request is answered, the turn ends or the chat is on screen', async () => {
  const { n, shown, ask, now } = setup();
  ask('a', 'r1', 'Bash', { command: 'ls' });
  n.onEvent({ chatId: 'a', type: 'permission-answered', requestId: 'r1', allow: true });
  ask('a', 'r2', 'Bash', { command: 'ls' });
  n.onEvent({ chatId: 'a', type: 'permission-cancel', requestId: 'r2' });
  ask('a', 'r3', 'Bash', { command: 'ls' });
  n.onEvent({ chatId: 'a', type: 'done' });
  assert.deepEqual(shown.map((t) => t.closed), [true, true, true]);
  n.onEvent({ chatId: 'b', type: 'permission', requestId: 'r4', tool: 'Bash', input: { command: 'ls' }, agent: 'x' });
  n.onEvent({ chatId: 'b', type: 'done', stopped: true });
  assert.equal(shown.pop().closed, false, 'a subagent still waits for its answer');
  now.onScreen = 'a';
  n.seen('a');
  await sleep(20);
  assert.equal(shown.length, 3, 'the user came back before it was announced');
});

test('describes requests in plain words', () => {
  assert.deepEqual(describe({ tool: 'mcp__github__create_issue', input: { title: 'Bug' } }), { title: 'Claude wants to use github · create_issue', text: '{"title":"Bug"}', whole: true });
  assert.equal(describe({ tool: 'WebFetch', input: { url: 'https://example.com', prompt: 'x' } }).whole, true);
  assert.equal(describe({ tool: 'Write', input: { file_path: 'E:\\other\\b.js', content: 'x' } }, 'D:\\work').text, 'E:\\other\\b.js');
  assert.equal(plain('# Title\n\n- one\n- `two`\n\n```js\nhidden\n```\n[link](https://x.y)'), 'Title one two link');
  assert.equal(plain('word '.repeat(100)).length <= 180, true);
});
