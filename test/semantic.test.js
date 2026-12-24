'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { SemanticIndex, userPrompts, summaryText, normalize, sessionFiles } = require('../src/core/semantic');
const { tmpDir, write } = require('./helpers');

const userLine = (content, extra = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra }) + '\n';

test('summaries use names, folder and what the person typed, not tool output or commands', () => {
  const text = userLine('<command-name>/clear</command-name>')
    + userLine('Fix the login page   when the token expires')
    + userLine([{ type: 'tool_result', content: 'big output' }])
    + userLine('hidden', { isMeta: true })
    + userLine([{ type: 'text', text: 'Add a dark theme' }])
    + JSON.stringify({ type: 'assistant', message: { content: 'ok' } }) + '\n'
    + userLine('third') + userLine('fourth');
  assert.deepEqual(userPrompts(text), ['Fix the login page when the token expires', 'Add a dark theme', 'third']);
  const s = summaryText({ name: 'Auth work', title: 'Login fixes', folder: 'D:\\Work\\shop' }, ['Fix login']);
  assert.equal(s, 'Auth work\nLogin fixes\nshop\nFix login');
});

// Embeddings of a toy "model": one dimension per keyword.
const WORDS = ['login', 'theme', 'invoice'];
const fakeEmbed = (calls) => async (model, texts) => {
  calls.push({ model, texts });
  return texts.map((t) => WORDS.map((w) => (t.toLowerCase().includes(w) ? 1 : 0.01)));
};

function chats(root) {
  const mk = (id, prompt, extra = {}) => {
    const file = path.join(root, 'D--Work', id + '.jsonl');
    write(file, userLine(prompt));
    return { id, file, name: null, title: null, folder: 'D:\\Work', size: prompt.length, lastUsed: 1, ...extra };
  };
  return [mk('a', 'Fix the login page'), mk('b', 'Make a dark theme'), mk('c', 'Send the invoice email')];
}

test('the index embeds only new or changed chats, drops removed ones, and ranks by meaning', async () => {
  const dir = tmpDir('semantic');
  const list = chats(path.join(dir, 'projects'));
  const calls = [];
  const index = new SemanticIndex(path.join(dir, 'index.json'), { embed: fakeEmbed(calls) });
  const progress = [];
  const r = await index.build(list, { model: 'toy', onProgress: (p) => progress.push(p.done) });
  assert.equal(r.embedded, 3);
  assert.deepEqual(progress, [0, 3]);

  const hits = await index.search('problems signing in to login', { model: 'toy' });
  assert.equal(hits[0].id, 'a');
  assert.ok(hits[0].score > hits[1].score);

  // Unchanged: nothing is embedded again, also after reopening from disk.
  const again = new SemanticIndex(path.join(dir, 'index.json'), { embed: fakeEmbed(calls) });
  assert.equal((await again.build(list, { model: 'toy' })).embedded, 0);
  // Renamed chat: embedded again. Removed chat: dropped.
  const changed = [{ ...list[0], name: 'Invoice login', size: 99 }, list[1]];
  const r2 = await again.build(changed, { model: 'toy' });
  assert.equal(r2.embedded, 1);
  assert.equal(again.status().indexed, 2);
  // Another model starts over.
  assert.equal((await again.build(changed, { model: 'other' })).embedded, 2);
  await assert.rejects(again.search('x', { model: 'toy' }), /index/);
});

test('building can be stopped between batches', async () => {
  const dir = tmpDir('cancel');
  const list = Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, file: null, name: 'chat ' + i, title: null, folder: 'D:\\W', size: i, lastUsed: i }));
  const signal = { cancelled: false };
  const embed = async (model, texts) => { signal.cancelled = true; return texts.map(() => [1, 0]); };
  const r = await new SemanticIndex(path.join(dir, 'i.json'), { embed }).build(list, { model: 'm', signal });
  assert.equal(r.cancelled, true);
  assert.equal(r.embedded, 16);
});

test('vectors are normalized and chat files are found by id', () => {
  const v = normalize([3, 4]);
  assert.deepEqual(v, [0.6, 0.8]);
  const root = tmpDir('roots');
  write(path.join(root, 'D--A', 'x1.jsonl'), '');
  write(path.join(root, 'D--B', 'y2.jsonl'), '');
  const m = sessionFiles([root, path.join(root, 'missing')]);
  assert.equal(m.get('x1'), path.join(root, 'D--A', 'x1.jsonl'));
  assert.equal(m.size, 2);
});
