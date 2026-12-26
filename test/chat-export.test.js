'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chatToMarkdown, toolLine } = require('../src/core/chat/exportMd');

const chat = { title: '  Fix the  login\nredirect ', folder: 'D:\\Work\\api', model: 'claude-sonnet-5-6', engine: 'cli' };

test('a chat exports as Markdown: title, details, then each turn in order', () => {
  const md = chatToMarkdown(chat, [
    { id: '1', role: 'user', text: 'Why does login loop?', at: '2026-12-26T10:00:00Z' },
    { id: '2', role: 'assistant', text: 'The redirect runs twice.\n\n- fixed in `auth.js`', model: 'claude-sonnet-5-6' },
  ]);
  assert.match(md, /^# Fix the login redirect\n/);
  assert.match(md, /Folder: D:\\Work\\api/);
  assert.match(md, /Model: claude-sonnet-5-6/);
  assert.match(md, /## You · \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n\nWhy does login loop\?/);
  assert.match(md, /## Claude \(claude-sonnet-5-6\)\n\nThe redirect runs twice\./);
  assert.ok(md.indexOf('## You') < md.indexOf('## Claude'));
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
});

test('tools are named with what they worked on, never their output', () => {
  const md = chatToMarkdown(chat, [
    { id: '2', role: 'assistant', text: 'Done.', tools: [
      { name: 'Bash', input: { command: 'npm test' }, output: 'x'.repeat(5000) },
      { name: 'Edit', input: { file_path: 'src/auth.js', old_string: 'a', new_string: 'b' } },
    ] },
  ]);
  assert.match(md, /Tools:\n- Bash: `npm test`\n- Edit: `src\/auth\.js`/);
  assert.doesNotMatch(md, /xxxx/);
  assert.equal(toolLine({ name: 'Grep', input: { pattern: 'to`do' } }), "- Grep: `to'do`");
  assert.equal(toolLine({}), '- tool');
});

test('summaries are quoted, errors and notices shown, permission rows left out', () => {
  const md = chatToMarkdown(chat, [
    { id: 's', role: 'summary', text: 'Goal: fix login\nDecisions: keep the cookie' },
    { id: 'e', role: 'error', text: 'Claude is busy' },
    { id: 'n', role: 'notice', text: 'Context at 80%' },
    { id: 'p', role: 'permission', text: 'Bash', tool: 'Bash' },
    { id: 'empty', role: 'user', text: '' },
  ]);
  assert.match(md, /> Context compacted\. Summary:\n> Goal: fix login\n> Decisions: keep the cookie/);
  assert.match(md, /> Error: Claude is busy/);
  assert.match(md, /> Context at 80%/);
  assert.doesNotMatch(md, /Bash\n/, 'a permission prompt is not part of the conversation');
  assert.doesNotMatch(md, /\n{3,}/, 'no runs of blank lines');
});

test('a chat with no messages still exports its title; an API chat says so', () => {
  const md = chatToMarkdown({ title: '', engine: 'api' }, []);
  assert.equal(md, '# Chat\n\nEngine: Anthropic API\n');
});
