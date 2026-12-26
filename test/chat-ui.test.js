'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// chat.js is a plain browser script; without `document` only its pure helpers load.
const file = path.join(__dirname, '..', 'src', 'renderer', 'chat.js');
const ChatUI = vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nChatUI;');
// Values made inside the vm context have its own prototypes; compare them as plain data.
const plain = (v) => JSON.parse(JSON.stringify(v));

test('markdown never lets raw HTML or scripts through', () => {
  const out = ChatUI.md('<img src=x onerror=alert(1)> **bold** <script>alert(1)</script>');
  assert.doesNotMatch(out, /<img|<script|onerror=alert\(1\)>/);
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(out, /<b>bold<\/b>/);
  assert.match(ChatUI.md('[x](javascript:alert(1))'), /\[x\]\(javascript:alert\(1\)\)/, 'links stay plain text');
  assert.doesNotMatch(ChatUI.md('`<b>`'), /<code><b><\/code>/);
  assert.match(ChatUI.md('"quote" & \'x\''), /&quot;quote&quot; &amp; &#39;x&#39;/);
});

test('markdown renders code blocks, lists, headings and inline code', () => {
  const out = ChatUI.md('# Title\n\nSome `code` and *it*.\n\n- one\n- two\n\n1. a\n2. b\n\n```js\nconst a = "<x>";\n```');
  assert.match(out, /<h3 class="cm-h">Title<\/h3>/);
  assert.match(out, /<code>code<\/code>/);
  assert.match(out, /<i>it<\/i>/);
  assert.match(out, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(out, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.match(out, /<pre class="cm-code" data-lang="js"><code>const a = &quot;&lt;x&gt;&quot;;<\/code><\/pre>/);
  assert.equal(ChatUI.md(''), '');
  assert.match(ChatUI.md('```\nunclosed'), /<pre class="cm-code"><code>unclosed<\/code><\/pre>/, 'a block still streaming renders as code');
});

test('the meter splits the last message and warns when the context is nearly full', () => {
  const m = ChatUI.meter({ input: 2000, cacheRead: 150000, cacheWrite: 8000, output: 1000, contextTokens: 160000, budget: 200000 });
  assert.equal(m.context, 160000);
  assert.equal(m.pct, 80);
  assert.equal(m.warn, true);
  assert.equal(m.full, false);
  assert.ok(Math.abs(m.rereadShare - 150000 / 160000) < 1e-9);
  assert.deepEqual(plain(m.segments.map((s) => s.key)), ['new', 'reread', 'write', 'output']);
  assert.ok(Math.abs(m.segments.reduce((a, s) => a + s.pct, 0) - 100) < 1e-9);
  const low = ChatUI.meter({ input: 100, output: 50 }, 200000);
  assert.equal(low.context, 100, 'context falls back to input + cache');
  assert.equal(low.warn, false);
  assert.equal(ChatUI.meter(null).pct, 0);
  assert.equal(ChatUI.meter({ contextTokens: 999999, budget: 1000 }).pct, 100);
});

test('history groups chats by folder, newest first, and searches titles and folders', () => {
  const projects = [
    { folder: 'D:\\Work\\api', chats: [{ id: 'a', title: 'Fix login', updatedAt: 10 }, { id: 'b', title: 'Add tests', updatedAt: 30 }] },
    { folder: 'D:\\Work\\web', name: 'Website', chats: [{ id: 'c', title: 'Navbar', updatedAt: 20 }] },
    { folder: 'D:\\Empty', chats: [] },
  ];
  const all = ChatUI.groupProjects(projects, '');
  assert.deepEqual(plain(all.map((g) => g.name)), ['api', 'Website', 'Empty']);
  assert.deepEqual(plain(all[0].chats.map((c) => c.id)), ['b', 'a']);
  assert.deepEqual(plain(ChatUI.groupProjects(projects, 'login').map((g) => [g.name, g.chats.map((c) => c.id)])), [['api', ['a']]]);
  assert.deepEqual(plain(ChatUI.groupProjects(projects, 'website')[0].chats.map((c) => c.id)), ['c'], 'a folder match keeps all its chats');
  assert.deepEqual(plain(ChatUI.groupProjects(null, '')), []);
});

test('tool events complete a pending call or add a new one', () => {
  const msgs = [{ role: 'user', text: 'hi' }];
  assert.deepEqual(plain(ChatUI.applyTool(msgs, { name: 'Read', input: { file: 'a.js' } })), { index: 1, added: true });
  assert.equal(msgs[1].tools[0].output, null);
  assert.deepEqual(plain(ChatUI.applyTool(msgs, { name: 'Read', output: 'contents', truncated: true })), { index: 1, added: false });
  assert.equal(msgs[1].tools[0].output, 'contents');
  assert.equal(msgs[1].tools[0].truncated, true);
  assert.equal(ChatUI.applyTool(msgs, { name: 'Bash', input: 'ls', output: 'x' }).added, true);
  assert.equal(msgs.length, 3);
});

test('chat ids are read from any of the shapes the engine may return', () => {
  assert.equal(ChatUI.chatIdOf({ id: 'a' }), 'a');
  assert.equal(ChatUI.chatIdOf({ chatId: 'b' }), 'b');
  assert.equal(ChatUI.chatIdOf({ chat: { id: 'c' } }), 'c');
  assert.equal(ChatUI.chatIdOf(null), null);
  assert.equal(ChatUI.tokens(152340), '152K');
  assert.equal(ChatUI.tokens(1500000), '1.5M');
});

test('the header meter copes with no usage, no budget and an over-budget context', () => {
  const none = ChatUI.meterView(null, null);
  assert.deepEqual(plain([none.ctx, none.budget, none.pct, none.warn, none.over, none.hasUsage, none.label]), [0, 0, 0, false, false, false, '0']);
  const fresh = ChatUI.meterView(null, { tokens: 4000, budget: 200000 });
  assert.equal(fresh.label, '4.0K / 200K');
  assert.equal(fresh.segments.length, 0, 'no split until a reply reports usage');
  const warm = ChatUI.meterView({ input: 1800, cacheRead: 148000, cacheWrite: 9000, output: 900, contextTokens: 158800 }, { budget: 200000 });
  assert.equal(warm.label, '159K / 200K');
  assert.equal(warm.warn, false);
  assert.equal(warm.segments.length, 4);
  const over = ChatUI.meterView({ contextTokens: 250000, budget: 200000 }, null);
  assert.equal(over.pct, 100, 'the bar stops at 100%');
  assert.equal(over.over, true);
  assert.equal(over.warn, true);
  assert.equal(over.label, '250K / 200K', 'the numbers stay true');
});

test('draft token estimate and typed titles', () => {
  assert.equal(ChatUI.estimateTokens(''), 0);
  assert.equal(ChatUI.estimateTokens('   '), 0);
  assert.equal(ChatUI.estimateTokens('abcd'), 1);
  assert.equal(ChatUI.estimateTokens('a'.repeat(4001)), 1001);
  assert.equal(ChatUI.cleanTitle('  Fix   the\nlogin  '), 'Fix the login');
  assert.equal(ChatUI.cleanTitle('   '), null, 'an empty title restores the old one');
  assert.equal(ChatUI.cleanTitle(null), null);
  assert.equal(ChatUI.cleanTitle('x'.repeat(200)).length, 120);
});

test('a confirmed message takes over the row drawn when it was sent, once', () => {
  const local = { id: 'local-1', role: 'user', text: 'hi' };
  const msgs = [{ id: 'u0', role: 'user', text: 'before' }, local, { id: 'note', role: 'notice', text: 'x' }];
  assert.equal(ChatUI.localRow(msgs, { id: 'u1', role: 'user', text: 'hi' }), local);
  local.id = 'u1';
  assert.equal(ChatUI.localRow(msgs, { id: 'u1', role: 'user', text: 'hi' }), null, 'the same event again adds nothing');
  assert.equal(ChatUI.localRow(msgs, { id: 'u2', role: 'user', text: 'other' }), null);
});

test('a message that grows stays one message and takes in its tool rows', () => {
  const msgs = [{ id: 'u', role: 'user', text: 'hi', tools: [] }];
  const text = { id: 'm1', role: 'assistant', text: 'Reading', tools: [] };
  assert.deepEqual(plain(ChatUI.upsertMessage(msgs, text)), { index: 1, added: true, gone: [] });
  const grown = { ...text, tools: [{ id: 't1', name: 'Read', output: null }] };
  assert.deepEqual(plain(ChatUI.upsertMessage(msgs, grown)), { index: 1, added: false, gone: [] });
  assert.deepEqual(plain(ChatUI.applyTool(msgs, { id: 't1', name: 'Read', output: 'body', error: true })), { index: 1, added: false });
  assert.deepEqual([msgs.length, msgs[1].tools[0].output, msgs[1].tools[0].error], [2, 'body', true]);
  ChatUI.applyTool(msgs, { id: 't2', name: 'Bash', input: {} });
  assert.equal(msgs.length, 3);
  const r = ChatUI.upsertMessage(msgs, { id: 'm2', role: 'assistant', text: '', tools: [{ id: 't2', name: 'Bash' }] });
  assert.deepEqual([plain(r.gone), msgs.length, msgs[2].id], [[2], 3, 'm2'], 'the page learns which row to take away');
  ChatUI.applyTool(msgs, { id: 't2', name: 'Bash', output: 'ok', images: [{ id: 'pic' }] });
  assert.deepEqual(plain(msgs[2].tools[0].images), [{ id: 'pic' }], 'pictures a tool returns are kept');
});

test('a chat that has been idle over five minutes is flagged, a small one is not', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const messages = [{ role: 'user', at: '2026-12-26T11:30:00Z' }, { role: 'assistant', text: 'ok' }];
  assert.equal(ChatUI.lastActivity(messages), Date.parse('2026-12-26T11:30:00Z'));
  assert.deepEqual(plain(ChatUI.coldCache(ChatUI.lastActivity(messages), 150000, now)), { idleMinutes: 30, tokens: 150000 });
  assert.equal(ChatUI.coldCache(now - 4 * 60 * 1000, 150000, now), null, 'four minutes: the cache is still warm');
  assert.equal(ChatUI.coldCache(now - 30 * 60 * 1000, 5000, now), null, 'a small context is not worth a warning');
  assert.equal(ChatUI.coldCache(0, 150000, now), null, 'a chat with no messages yet');
  assert.equal(ChatUI.lastActivity([{ role: 'user', at: 1700000000000 }, { role: 'local', at: 'not a date' }]), 1700000000000);
});

test('find lists the messages that contain the text, ignoring case, summaries included', () => {
  const messages = [
    { role: 'user', text: 'Fix the LOGIN redirect' },
    { role: 'assistant', text: 'Done.' },
    { role: 'summary', text: 'Context compacted', summary: 'Goal: login' },
    { role: 'tool', text: '' },
    { role: 'assistant', text: 'The login now works' },
  ];
  assert.deepEqual(plain(ChatUI.findHits(messages, 'login')), [0, 2, 4]);
  assert.deepEqual(plain(ChatUI.findHits(messages, '  ')), [], 'an empty search finds nothing');
  assert.deepEqual(plain(ChatUI.findHits(messages, 'nothing here')), []);
  assert.deepEqual(plain(ChatUI.findHits(null, 'x')), []);
});

test('the answers chip names the style, and says when a rule is set', () => {
  assert.equal(ChatUI.answersLabel('brief', ''), 'Brief');
  assert.equal(ChatUI.answersLabel('thorough', ' do not touch the API '), 'Thorough + rule');
  assert.equal(ChatUI.answersLabel(undefined, undefined), 'Normal', 'chats saved before the option');
  assert.equal(ChatUI.answersLabel('something else', ''), 'Normal');
});

test('the subagents chip adds up tokens, re-read share, tool calls and cost; the durations and prices read well', () => {
  const list = [
    { status: 'done', tokens: { total: 1000, cacheRead: 800 }, toolCount: 3, cost: 0.25 },
    { status: 'running', tokens: { total: 3000, cacheRead: 1000 }, toolCount: 1, cost: 0.5 },
  ];
  const s = plain(ChatUI.subagentsSummary(list));
  assert.deepEqual(s, { count: 2, running: 1, tokens: 4000, rereadShare: 0.45, toolCount: 4, cost: 0.75 });
  assert.deepEqual(plain(ChatUI.subagentsSummary([])), { count: 0, running: 0, tokens: 0, rereadShare: 0, toolCount: 0, cost: 0 });
  assert.equal(ChatUI.durationText(42000), '42s');
  assert.equal(ChatUI.durationText(65000), '1m 05s');
  assert.equal(ChatUI.durationText(0), '');
  assert.equal(ChatUI.usdText(0.004), '< $0.01');
  assert.equal(ChatUI.usdText(0.42), '$0.42');
  assert.equal(ChatUI.usdText(12.6), '$13');
  assert.equal(ChatUI.usdText(0), '$0.00');
});
