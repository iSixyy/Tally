'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { findTranscript, buildHandoff } = require('../src/core/handoff');
const { tmpDir, write } = require('./helpers');

const ID = '22222222-2222-2222-2222-222222222222';
const rec = (o) => JSON.stringify({ timestamp: '2026-12-20T10:00:00Z', cwd: 'D:/Work', ...o }) + '\n';
const user = (content, extra = {}) => rec({ type: 'user', message: { role: 'user', content }, ...extra });
const claude = (content, extra = {}) => rec({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content }, ...extra });

function chat() {
  return [
    user('Fix the login bug on the settings page'),
    user('<system-reminder>internal</system-reminder>'),
    user('<command-name>/clear</command-name>'),
    user('<task-notification>\n<status>completed</status>\n</task-notification>'),
    user('meta note', { isMeta: true }),
    claude([{ type: 'text', text: 'Looking at it.' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'D:/Work/src/login.js' } }]),
    claude([{ type: 'tool_use', name: 'Edit', input: { file_path: 'D:/Work/src/login.js' } }, { type: 'tool_use', name: 'Bash', input: { command: 'npm test\necho done' } }]),
    user([{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }]),
    claude([{ type: 'text', text: 'subagent noise' }], { isSidechain: true }),
    user([{ type: 'text', text: 'Now add a test for it' }]),
    claude([{ type: 'tool_use', name: 'Write', input: { file_path: 'D:/Work/test/login.test.js' } }, { type: 'text', text: 'Done: the bug is fixed and covered by a test.' }], { timestamp: '2026-12-21T09:30:00Z' }),
    'not json at all\n',
  ].join('');
}

test('finds a chat file by id in any account chat folder, and only real ids', () => {
  const root = tmpDir('ho-find');
  const projects = path.join(root, 'projects');
  write(path.join(projects, 'D--Work', ID + '.jsonl'), chat());
  assert.equal(findTranscript([path.join(root, 'nope'), projects], ID), path.join(projects, 'D--Work', ID + '.jsonl'));
  assert.equal(findTranscript([projects], '../../secret'), null);
  assert.equal(findTranscript([projects], '33333333-3333-3333-3333-333333333333'), null);
});

test('builds a clean Markdown hand-off from the transcript', async () => {
  const root = tmpDir('ho');
  const file = path.join(root, ID + '.jsonl');
  write(file, chat());
  const md = await buildHandoff(file, { id: ID, title: 'Login fix', folder: 'D:/Work', account: 'Main' });
  assert.match(md, /^# Hand-off: Login fix/);
  assert.match(md, /\*\*Account:\*\* Main/);
  assert.ok(md.includes(`claude --resume ${ID}`));
  assert.ok(md.includes('1. Fix the login bug on the settings page\n2. Now add a test for it'));
  assert.ok(md.includes('`D:/Work/src/login.js` (2 edits)'));
  assert.ok(md.includes('`D:/Work/test/login.test.js`'));
  assert.ok(md.includes('- `npm test`'));
  assert.ok(md.includes('## Where it ended\n\nDone: the bug is fixed and covered by a test.'));
  assert.ok(md.includes('last model claude-opus-5-5'));
  for (const hidden of ['internal', '/clear', 'meta note', 'subagent noise', 'tool_result']) assert.ok(!md.includes(hidden), `${hidden} is left out`);
});

test('long chats keep the first and latest requests and stay short', async () => {
  const root = tmpDir('ho-long');
  const file = path.join(root, ID + '.jsonl');
  let text = '';
  for (let i = 1; i <= 40; i++) text += user(`Request number ${i} ` + 'x'.repeat(2000)) + claude([{ type: 'text', text: 'Reply ' + i + ' ' + 'y'.repeat(3000) }]);
  write(file, text);
  const md = await buildHandoff(file, { id: ID, title: 'Long' });
  assert.ok(md.includes('Request number 1 '));
  assert.ok(md.includes('… 25 more requests in between …'));
  assert.ok(md.includes('Request number 40 '));
  assert.ok(!md.includes('Request number 10 '));
  assert.ok(md.length <= 41000);
});
