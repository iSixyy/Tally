'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const waste = require('../src/core/waste');
const { tmpDir, write } = require('./helpers');

const j = (o) => JSON.stringify(o) + '\n';
const assistant = (id, ctx, extra = {}) => j({ type: 'assistant', cwd: 'D:\\Work', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 100, cache_read_input_tokens: ctx - 1100, cache_creation_input_tokens: 1000, output_tokens: 50 }, content: extra.content || [] } });

test('measures re-reading per chat and suggests what to do', async () => {
  const root = tmpDir('waste');
  let body = j({ type: 'ai-title', aiTitle: 'Refactor auth' }) + j({ type: 'user', cwd: 'D:\\Work', message: { role: 'user', content: 'refactor auth' } });
  for (let i = 0; i < 20; i++) body += assistant('m' + i, 50000 + i * 10000);
  body += assistant('m19', 240000); // streamed again: counted once
  body += j({ type: 'assistant', message: { id: 't1', usage: { input_tokens: 10, output_tokens: 1 }, content: [{ type: 'tool_use', id: 'tu1', name: 'Bash' }] } });
  body += j({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'x'.repeat(60000) }] } });
  write(path.join(root, 'D--Work', '11111111-1111-1111-1111-111111111111.jsonl'), body);
  write(path.join(root, 'D--Small', '22222222-2222-2222-2222-222222222222.jsonl'), assistant('a', 5000));

  const r = await waste.report([root], { budget: 60000 });
  assert.equal(r.totals.chats, 2);
  const big = r.chats[0];
  assert.equal(big.title, 'Refactor auth');
  assert.equal(big.turns, 21);
  assert.equal(big.maxContext, 240000);
  assert.ok(big.avoidable > 1e6);
  assert.ok(big.rereadRatio > 0.9);
  assert.deepEqual(big.topTools[0], { tool: 'Bash', tokens: 15000 });
  assert.deepEqual(big.suggestions.map((s) => s.kind).sort(), ['compact', 'memory', 'trim']);
  assert.equal(r.chats[1].avoidable, 0);
  assert.equal(r.projects[0].folder, path.resolve('D:\\Work'));
});

test('empty or missing folders give an empty report', async () => {
  const r = await waste.report([path.join(tmpDir('none'), 'missing')]);
  assert.equal(r.totals.chats, 0);
  assert.deepEqual(r.chats, []);
});
