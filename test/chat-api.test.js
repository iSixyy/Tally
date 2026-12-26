'use strict';
const { CURRENT_MODELS } = require('../src/core/pricing');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, write } = require('./helpers');
const { ApiChat, apiModel, validInput } = require('../src/core/chat/apiEngine');

// A stand-in for the Anthropic client: each stream() call returns the next scripted reply.
function fakeClient(replies) {
  const calls = [];
  const client = {
    beta: {
      messages: {
        stream(params) {
          calls.push(JSON.parse(JSON.stringify(params)));
          const msg = replies.shift();
          const listeners = [];
          return {
            on(ev, fn) { if (ev === 'text') listeners.push(fn); return this; },
            async finalMessage() {
              if (msg instanceof Error) throw msg;
              for (const b of msg.content) if (b.type === 'text') for (const fn of listeners) fn(b.text);
              return msg;
            },
            abort() {},
          };
        },
      },
    },
  };
  return { client, calls };
}
const reply = (content, stop, id = 'msg') => ({ id, content, stop_reason: stop, usage: { input_tokens: 20, cache_read_input_tokens: 3000, cache_creation_input_tokens: 400, output_tokens: 30 } });

test('runs the read-only tool loop with a cached prefix and reports usage', async () => {
  const folder = tmpDir('api');
  write(path.join(folder, 'src', 'a.js'), 'const a = 1;\n');
  const { client, calls } = fakeClient([
    reply([{ type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'src/a.js' } }], 'tool_use', 'm1'),
    reply([{ type: 'text', text: 'a is 1' }], 'end_turn', 'm2'),
  ]);
  const chat = new ApiChat({ folder, model: 'opus', prefix: 'MEMORY', createClient: () => client, codeSearch: async () => [] });
  const events = [];
  const usage = await chat.send('what is a?', (type, p) => events.push({ type, p }));
  assert.equal(calls.length, 2);
  const first = calls[0];
  assert.equal(first.model, CURRENT_MODELS.opus);
  assert.deepEqual(first.cache_control, { type: 'ephemeral' });
  assert.equal(first.system[1].cache_control.type, 'ephemeral');
  assert.match(first.system[1].text, /MEMORY/);
  assert.deepEqual(first.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(first.fallbacks, 'default');
  assert.ok(first.tools.every((t) => t.strict && t.eager_input_streaming));
  const toolResult = calls[1].messages[2].content[0];
  assert.equal(toolResult.type, 'tool_result');
  assert.equal(toolResult.content, 'const a = 1;\n');
  assert.equal(events.filter((e) => e.type === 'delta').map((e) => e.p.text).join(''), 'a is 1');
  assert.ok(events.some((e) => e.type === 'tool' && e.p.output));
  assert.equal(usage.contextTokens, 20 + 3000 + 400 + 30);
});

test('a file read twice in the same chat is not sent again; haiku gets no fallback', async () => {
  const folder = tmpDir('api2');
  write(path.join(folder, 'a.js'), 'x');
  const { client, calls } = fakeClient([
    reply([{ type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.js' } }], 'tool_use'),
    reply([{ type: 'tool_use', id: 't2', name: 'read_file', input: { path: 'a.js' } }], 'tool_use'),
    reply([{ type: 'text', text: 'done' }], 'end_turn'),
  ]);
  const chat = new ApiChat({ folder, model: 'haiku', createClient: () => client, codeSearch: async () => [] });
  await chat.send('read it twice', () => {});
  assert.equal(calls[0].fallbacks, undefined);
  assert.match(calls[2].messages[4].content[0].content, /unchanged since you last read it/);
});

test('invalid tool input and paths outside the folder are refused as tool errors', async () => {
  const folder = tmpDir('api3');
  const { client, calls } = fakeClient([
    reply([{ type: 'tool_use', id: 't1', name: 'read_file', input: { path: '../../etc/passwd' } }, { type: 'tool_use', id: 't2', name: 'read_file', input: {} }], 'tool_use'),
    reply([{ type: 'text', text: 'ok' }], 'end_turn'),
  ]);
  const chat = new ApiChat({ folder, model: 'sonnet', createClient: () => client, codeSearch: async () => [] });
  await chat.send('try', () => {});
  const results = calls[1].messages[2].content;
  assert.equal(results.length, 2);
  assert.ok(results.every((r) => r.is_error));
  assert.equal(validInput('search_code', { query: 'x', limit: 3 }), true);
  assert.equal(validInput('nope', {}), false);
  assert.equal(apiModel('opus'), CURRENT_MODELS.opus);
  assert.equal(apiModel('rm -rf'), CURRENT_MODELS.sonnet);
});

test('a stopped tool round is closed before the next message; compaction replaces history', async () => {
  const folder = tmpDir('api4');
  const { client, calls } = fakeClient([
    reply([{ type: 'text', text: 'hi' }], 'end_turn'),
  ]);
  const chat = new ApiChat({ folder, model: 'sonnet', createClient: () => client, codeSearch: async () => [] });
  chat.messages = [{ role: 'user', content: 'q' }, { role: 'assistant', content: [{ type: 'tool_use', id: 'tx', name: 'read_file', input: { path: 'a' } }] }];
  await chat.send('next', () => {});
  const sent = calls[0].messages[2].content;
  assert.equal(sent[0].type, 'tool_result');
  assert.equal(sent[0].tool_use_id, 'tx');
  assert.equal(sent[1].text, 'next');
  chat.files.seen.set('a', { hash: 'h', text: 't' });
  chat.compactTo('SEED');
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[0].content[0].text, 'SEED');
  assert.equal(chat.files.seen.size, 0);
  assert.ok(JSON.parse(JSON.stringify(chat.toJSON())).messages);
});

test('a refusal ends the turn with an error', async () => {
  const { client } = fakeClient([{ id: 'r', content: [], stop_reason: 'refusal', usage: { input_tokens: 1, output_tokens: 0 } }]);
  const chat = new ApiChat({ folder: tmpDir('api5'), model: 'sonnet', createClient: () => client, codeSearch: async () => [] });
  await assert.rejects(chat.send('x', () => {}), /declined/);
  assert.ok(fs.existsSync(chat.folder));
});

test('sending a failed message again does not send its files twice', async () => {
  const { client, calls } = fakeClient([new Error('overloaded'), reply([{ type: 'text', text: 'ok' }], 'end_turn')]);
  const chat = new ApiChat({ folder: tmpDir('api'), model: 'opus', prefix: '', createClient: () => client, codeSearch: async () => [] });
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'see' }];
  await assert.rejects(chat.send(content, () => {}), /overloaded/);
  await chat.send(content, () => {});
  assert.equal(calls[1].messages.length, 1);
  assert.deepEqual(calls[1].messages[0].content, content);
});
