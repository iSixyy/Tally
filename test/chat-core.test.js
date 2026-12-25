'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, write } = require('./helpers');
const cli = require('../src/core/chat/cli');
const budget = require('../src/core/chat/budget');
const { readMessages, lastContext, digest, usageOf } = require('../src/core/chat/transcript');
const { FileTracker, lineDiff } = require('../src/core/chat/fileTracker');
const { trimOutput } = require('../src/core/chat/trim');
const { ChatStore } = require('../src/core/chat/store');

test('the CLI runs with the account folder, no API keys and no parent-session leftovers', () => {
  const base = { PATH: 'x', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: '/other', KEEP: 'y' };
  const env = cli.cliEnv({ configDir: '/acc', isDefault: false, base });
  assert.equal(env.CLAUDE_CONFIG_DIR, '/acc');
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) assert.equal(env[k], undefined, k);
  assert.equal(env.KEEP, 'y');
  assert.equal(cli.cliEnv({ configDir: '/main', isDefault: true, base }).CLAUDE_CONFIG_DIR, undefined);
});

test('output limits are opt-in, clamped, and only the documented variables', () => {
  assert.deepEqual(cli.outputLimitEnv({ enabled: false, bashChars: 30000 }), {});
  assert.deepEqual(cli.outputLimitEnv({ enabled: true, bashChars: 30000, mcpTokens: 25000 }), { BASH_MAX_OUTPUT_LENGTH: '30000', MAX_MCP_OUTPUT_TOKENS: '25000' });
  assert.deepEqual(cli.outputLimitEnv({ enabled: true, bashChars: 5, mcpTokens: 10 ** 9 }), {});
});

test('a .cmd shim gets quoted plain arguments and refuses shell metacharacters', () => {
  assert.deepEqual(cli.spawnTarget('C:\\bin\\claude.exe', ['-p', 'a b']), { command: 'C:\\bin\\claude.exe', args: ['-p', 'a b'], shell: false });
  const t = cli.spawnTarget('C:\\npm\\claude.cmd', ['--append-system-prompt-file', 'C:\\Users\\A B\\p.md']);
  assert.equal(t.shell, true);
  assert.deepEqual(t.args, ['--append-system-prompt-file', '"C:\\Users\\A B\\p.md"']);
  assert.throws(() => cli.spawnTarget('x.cmd', ['a & del c:\\']), /Unsafe/);
  assert.throws(() => cli.spawnTarget('x.cmd', ['"quoted"']), /Unsafe/);
});

test('finds the claude command in PATH', () => {
  const dir = tmpDir('claude-path');
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  assert.equal(cli.findClaude({ Path: dir }, dir), null);
  write(path.join(dir, name), '');
  assert.equal(cli.findClaude({ Path: dir }, dir), path.join(dir, name));
});

test('budget, re-read share and seeds', () => {
  assert.equal(budget.clampBudget(5), budget.MIN_BUDGET);
  assert.equal(budget.clampBudget('nope'), budget.DEFAULT_BUDGET);
  assert.equal(budget.shouldCompact(130000, 120000), true);
  assert.equal(budget.shouldCompact(1000, 120000), false);
  assert.equal(budget.rereadShare({ input: 100, cacheRead: 800, cacheWrite: 100, output: 5 }), 0.9);
  assert.equal(budget.rereadShare(null), 0);
  assert.match(budget.seedText('Notes', { previousSessionId: 'abc' }), /compacted[\s\S]*abc[\s\S]*Notes/);
  const b = budget.branchSeed({ summary: 'S', message: 'M', question: 'Q' });
  assert.ok(b.includes('S') && b.includes('M') && b.includes('Q'));
  assert.match(budget.summaryPrompt('USER: hi'), /<conversation>\nUSER: hi\n<\/conversation>/);
});

test('reads a Claude Code transcript: merges streamed blocks, attaches tool results, skips reminders', async () => {
  const dir = tmpDir('transcript');
  const f = path.join(dir, 's.jsonl');
  const rec = (o) => JSON.stringify(o) + '\n';
  write(f,
    rec({ type: 'user', uuid: 'u1', timestamp: '2026-12-25T10:00:00Z', message: { role: 'user', content: 'Fix the bug <system-reminder>ignore</system-reminder>' } })
    + rec({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Looking' }] } })
    + rec({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.js' } }], usage: { input_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 100, output_tokens: 7 } } })
    + rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(5000) }] } })
    + rec({ type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } })
    + rec({ type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } }));
  const msgs = await readMessages([f]);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, 'Fix the bug');
  assert.equal(msgs[1].text, 'Looking');
  assert.equal(msgs[1].tools[0].name, 'Read');
  assert.equal(msgs[1].tools[0].truncated, true);
  assert.equal(lastContext(msgs), 5 + 900 + 100 + 7);
  const d = digest(msgs);
  assert.match(d, /USER: Fix the bug/);
  assert.match(d, /TOOL Read a\.js/);
  assert.ok(digest(msgs, 20).startsWith('[…earlier'));
  assert.deepEqual(usageOf({ input_tokens: 1, output_tokens: 2 }), { input: 1, cacheRead: 0, cacheWrite: 0, output: 2, contextTokens: 3 });
});

test('files are sent once: unchanged reads are a note, changes are a diff, paths stay inside', () => {
  const dir = tmpDir('files');
  write(path.join(dir, 'src', 'a.js'), 'one\ntwo\nthree\nfour\n');
  write(path.join(path.dirname(dir), 'outside-' + path.basename(dir) + '.txt'), 'secret');
  const t = new FileTracker();
  assert.equal(t.read(dir, 'src/a.js').kind, 'full');
  const again = t.read(dir, 'src/a.js');
  assert.equal(again.kind, 'unchanged');
  assert.doesNotMatch(again.text, /two/);
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'one\nTWO\nthree\nfour\n');
  const diff = t.read(dir, 'src/a.js');
  assert.equal(diff.kind, 'diff');
  assert.match(diff.text, /- two\n\+ TWO/);
  assert.throws(() => t.read(dir, `../outside-${path.basename(dir)}.txt`), /outside the chat folder/);
  assert.throws(() => t.read(dir, 'missing.js'), /not found/);
  const restored = new FileTracker(t.toJSON());
  assert.equal(restored.read(dir, 'src/a.js').kind, 'unchanged');
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nc'), { start: 2, removed: ['b'], added: [] });
});

test('long tool output keeps its start and end', () => {
  const r = trimOutput('A'.repeat(100) + 'B'.repeat(100), 50);
  assert.equal(r.trimmed, true);
  assert.ok(r.text.startsWith('AAA') && r.text.endsWith('BBB'));
  assert.match(r.text, /150 characters trimmed/);
  assert.equal(trimOutput('short', 50).trimmed, false);
});

test('chat store keeps chats, settings and per-chat state, and sets aside a damaged file', () => {
  const ud = tmpDir('chatstore');
  const s = new ChatStore(ud);
  const folder = tmpDir('chatfolder');
  const c = s.create({ accountId: 'a1', folder, model: 'opus', engine: 'cli', sessions: ['s1'] });
  assert.equal(new ChatStore(ud).get(c.id).model, 'opus');
  assert.equal(s.bySession('s1').id, c.id);
  assert.equal(s.get('../etc'), null);
  s.update(c.id, { title: 'T', budget: 1, notAllowed: 1 });
  assert.equal(s.get(c.id).budget, budget.MIN_BUDGET);
  assert.equal(s.get(c.id).notAllowed, undefined);
  assert.equal(s.updateSettings({ summarizer: 'ollama', permissionMode: 'bypassPermissions' }).permissionMode, 'default');
  s.writeState(c.id, { messages: [1] });
  assert.deepEqual(s.readState(c.id), { messages: [1] });
  assert.equal(s.remove(c.id), true);
  assert.equal(s.readState(c.id), null);
  fs.writeFileSync(path.join(ud, 'chats.json'), '{ broken');
  assert.deepEqual(new ChatStore(ud).list(), []);
  assert.ok(fs.existsSync(path.join(ud, 'chats.json.damaged')));
});
