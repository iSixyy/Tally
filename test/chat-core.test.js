'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, write } = require('./helpers');
const cli = require('../src/core/chat/cli');
const budget = require('../src/core/chat/budget');
const { readMessages, stopAgents, lastContext, digest, usageOf } = require('../src/core/chat/transcript');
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

test('the notes Claude Code writes to itself are not messages, and the answer of an agent is with its call', async () => {
  const f = path.join(tmpDir('notes'), 's.jsonl');
  const rec = (o) => JSON.stringify(o) + '\n';
  const agent = (id) => rec({ type: 'assistant', message: { id: 'm' + id, content: [{ type: 'tool_use', id, name: 'Agent', input: { description: 'Look' } }] } })
    + rec({ type: 'user', toolUseResult: { isAsync: true, status: 'async_launched' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Async agent launched. Never quote this.' }] }] } });
  const note = (id, status, more) => rec({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>x</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n<summary>Agent "Look" finished</summary>\n${more}</task-notification>` } });
  write(f, rec({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Look' } }) + agent('a1') + agent('a2') + agent('a3') + agent('a4')
    + note('a1', 'completed', '<result>Found it.\nLine 2</result>\n') + note('a2', 'failed', '') + note('a3', 'killed', '') + note('unknown', 'completed', '')
    // Claude was still working when these came; a person can write meanwhile too.
    + agent('a5') + rec({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification>\n<tool-use-id>a5</tool-use-id>\n<status>completed</status>\n<result>Also here</result>\n</task-notification>' } })
    + rec({ type: 'attachment', attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'and hurry' }] } }));
  const msgs = await readMessages([f]);
  assert.equal(msgs.filter((m) => m.role === 'user').length, 1);
  const tools = msgs.flatMap((m) => m.tools);
  assert.deepEqual(tools.map((t) => [t.output, t.status, !!t.error]), [['Found it.\nLine 2', null, false], ['Agent "Look" finished', 'stopped', true], ['Agent "Look" finished', 'stopped', false], ['', 'background', false], ['Also here', null, false]]);
  assert.equal(stopAgents(msgs, (id) => id === 'a4').flatMap((m) => m.tools)[3].status, 'background', 'it still works');
  assert.deepEqual(stopAgents(msgs).flatMap((m) => m.tools).map((t) => t.status), [null, 'stopped', 'stopped', 'stopped', null], 'Claude Code was closed before it ended');
  assert.match(digest(msgs), /TOOL Agent\nAGENT ANSWERED: Found it\.\nLine 2\n/);
  assert.doesNotMatch(digest(msgs), /Never quote|task-notification/);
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
  // How long the cache lasts comes with what was written to it.
  assert.equal(usageOf({ cache_creation: { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 } }).cacheMinutes, 60);
  assert.equal(usageOf({ cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 40 } }).cacheMinutes, 5);
  assert.equal('cacheMinutes' in usageOf({ cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 } }), false);
});

test('commands show as they were typed, with what they printed when it is worth reading', async () => {
  const f = path.join(tmpDir('commands'), 's.jsonl');
  const user = (uuid, content, more) => JSON.stringify({ type: 'user', uuid, timestamp: '2026-12-25T10:00:00Z', message: { role: 'user', content }, ...more }) + '\n';
  const own = (uuid, name) => user(uuid, `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args></command-args>`);
  const said = (text) => JSON.stringify({ type: 'system', subtype: 'local_command', uuid: 'o' + text.length, content: `<local-command-stdout>${text}</local-command-stdout>` }) + '\n';
  write(f,
    user('p1', '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>12</command-args>')
    + user('p2', 'Look at the pull request…', { isMeta: true })
    + own('c1', 'context') + said('## Context Usage\n\n| Category | Tokens |')
    + own('c2', 'model') + said('Set model to Opus')
    + own('c3', 'cost') + user('s1', '<local-command-stdout>\u001b[2mTotal cost:      $0.10\nTotal time:      2s\u001b[22m</local-command-stdout>')
    + user('u1', 'Thanks'));
  const msgs = await readMessages([f]);
  assert.deepEqual(msgs.map((m) => m.text), ['/review 12', '/context', '## Context Usage\n\n| Category | Tokens |', '/cost', '```\nTotal cost:      $0.10\nTotal time:      2s\n```', 'Thanks']);
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(msgs[0].id, 'p1', 'the id it has in the transcript, to edit it');
  assert.equal(digest(msgs), 'USER: /review 12\nUSER: Thanks', 'Claude did not take part in the others');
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
