'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageScript } = require('./helpers');

const ChatUI = pageScript('chat.js', 'ChatUI');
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

test('the files a call changed arrive with its result, or a moment later', () => {
  const msgs = [{ id: 'm', role: 'assistant', text: '', tools: [{ id: 't', name: 'Bash', input: {}, output: null }] }];
  ChatUI.applyTool(msgs, { id: 't', name: 'Bash', output: 'ok' });
  assert.equal(msgs[0].tools[0].changes, undefined);
  ChatUI.applyTool(msgs, { id: 't', name: 'Bash', output: 'ok', changes: [{ path: 'src/ping.js' }] });
  assert.deepEqual(plain(msgs[0].tools[0].changes), [{ path: 'src/ping.js' }]);
  ChatUI.applyTool(msgs, { id: 't', name: 'Agent', output: '', status: 'background' });
  ChatUI.applyTool(msgs, { id: 't', name: 'Agent', output: 'Found it', status: null });
  assert.deepEqual([msgs[0].tools[0].status, msgs[0].tools[0].output], [null, 'Found it'], 'an agent that worked in the background ends later');
  ChatUI.applyTool(msgs, { id: 'u', name: 'Bash', output: 'ok', changes: [{ path: 'D:\\bot\\index.js' }] });
  assert.deepEqual(plain(ChatUI.findHits(msgs, 'PING.js')), [0], 'a chat can be searched by file');
  assert.deepEqual(plain(ChatUI.findHits(msgs, 'bot/index')), [1]);
});

test('the status names the file being written', () => {
  const short = (f) => f.split('/').pop();
  assert.equal(ChatUI.statusText({ state: 'tool', tool: 'Edit', file: 'src/ping.js' }, short), 'Editing ping.js…');
  assert.equal(ChatUI.statusText({ state: 'tool', tool: 'Write', file: 'src/ping.js', lines: 1 }, short), 'Writing ping.js · 1 line…');
  assert.equal(ChatUI.statusText({ state: 'tool', tool: 'Write', file: 'src/ping.js', lines: 1240 }, short), 'Writing ping.js · 1,240 lines…');
  assert.equal(ChatUI.statusText({ state: 'tool', tool: 'Write' }), 'Using Write…');
});

// ---------- which message is drawn where ----------
const says = (id) => ({ id, role: 'assistant', text: 'Hi', tools: [] });
const step = (id, role = 'assistant') => ({ id, role, text: '', tools: [{ id: 't' + id }] });
const asks = (id, decision, tool = 'Bash') => ({ id, role: 'permission', tool, decision });
const rowsOf = (messages, from = 0) => plain(ChatUI.hosts(messages, from, messages.length));

test('the steps between two texts are one row, in the message before them', () => {
  const list = [{ id: 'u', role: 'user', text: 'x' }, step('a'), step('b', 'tool'), says('c'), step('d'), asks('p', 'allow'), step('e'), says('f')];
  assert.deepEqual(rowsOf(list), [0, 1, 3, 7]);
  assert.deepEqual(list.map((_, i) => ChatUI.hostOf(list, i)), [0, 1, 1, 3, 3, -1, 3, 7]);
  assert.deepEqual([plain(ChatUI.blockOf(list, 1).tools.map((t) => t.id)), ChatUI.blockOf(list, 1).last], [['ta', 'tb'], 2]);
  assert.deepEqual([plain(ChatUI.blockOf(list, 3).tools.map((t) => t.id)), ChatUI.blockOf(list, 3).last], [['td', 'te'], 6]);
  for (const p of [asks('p'), asks('p', 'deny'), asks('p', 'allow', 'ExitPlanMode')]) assert.deepEqual(rowsOf([says('a'), p, step('b')]), [0, 1, 2], 'a question that is still there parts them');
  assert.deepEqual(rowsOf([asks('p', 'allow'), step('a')]), [1]);
  assert.deepEqual(plain(ChatUI.rowsAround([], -1)), [], 'a chat with nothing in it');
});

test('redrawing only the rows around a change leaves the page as if it was all drawn again', () => {
  let seed = 7;
  const any = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const look = (messages, i) => (/assistant|tool/.test(messages[i].role) ? JSON.stringify(ChatUI.blockOf(messages, i)) : '') + JSON.stringify(messages[i]);
  const drawn = (messages, from) => new Map(ChatUI.hosts(messages, from, messages.length).map((i) => [i, look(messages, i)]));
  let n = 0;
  const fresh = () => [says, step, step, step, (id) => step(id, 'tool'), asks, asks, (id) => ({ id, role: 'user', text: 'x' }), (id) => ({ id, role: 'notice', text: 'x' })][any(9)]('m' + (++n));
  for (let round = 0; round < 60; round++) {
    const messages = Array.from({ length: any(30) }, fresh);
    messages.forEach((m) => { if (m.role === 'permission') m.decision = any(3) ? 'allow' : 'deny'; });
    const from = ChatUI.pageStart(messages, messages.length, 1 + any(6));
    const page = drawn(messages, from);
    for (let k = 0; k < 40; k++) {
      let i = messages.length - 1 - any(Math.min(4, messages.length - from || 1));
      const m = messages[i];
      const what = any(3);
      if (what === 0 && m && m.role === 'permission') m.decision = any(2) ? 'allow' : 'deny';
      else if (what === 1 && m && m.role === 'assistant') messages[i] = { ...m, text: any(4) ? m.text : 'Hi', tools: [...m.tools, { id: 'more' + (++n) }] };
      else { messages.push(fresh()); i = messages.length - 1; }
      for (const r of ChatUI.rowsAround(messages, i)) {
        if (r.i < from) continue;
        if (r.shown) page.set(r.i, look(messages, r.i)); else page.delete(r.i);
      }
      assert.deepEqual([...page].sort((a, b) => a[0] - b[0]), [...drawn(messages, from)], `round ${round}, change ${k}`);
    }
    // Going back page by page draws each row once.
    let rows = [];
    for (let end = messages.length; end > 0;) { const start = ChatUI.pageStart(messages, end, 4); rows = [...plain(ChatUI.hosts(messages, start, end)), ...rows]; end = start; }
    assert.deepEqual(rows, rowsOf(messages));
    assert.deepEqual(rows, messages.map((_, i) => i).filter((i) => ChatUI.hostOf(messages, i) === i));
  }
});

test('the cache is counted down from the last request, for as long as its answers say it lasts', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const MIN = 60000;
  const chat = (minutesAgo, cacheMinutes) => [
    { role: 'assistant', at: '2026-12-26T08:00:00Z', usage: { sentAt: now - 200 * MIN, cacheMinutes: 5 } },
    { role: 'user', text: 'more' },
    { role: 'assistant', at: '2026-12-26T12:00:00Z', usage: { sentAt: now - minutesAgo * MIN, cacheMinutes } },
  ];
  const hour = ChatUI.cacheState(chat(30, 60), 150000, now);
  assert.deepEqual(plain(hour), { tokens: 150000, minutes: 60, left: 30 * MIN, idle: 30 * MIN, soon: false, cold: false });
  assert.equal(ChatUI.cacheState(chat(51, 60), 150000, now).soon, true, 'the last ten minutes of an hour');
  assert.equal(ChatUI.cacheState(chat(61, 60), 150000, now).cold, true);
  // An answer that only read from the cache says nothing about it: the one before does.
  assert.deepEqual([ChatUI.cacheState(chat(4, undefined), 150000, now).minutes, ChatUI.cacheState(chat(4, undefined), 150000, now).soon], [5, true]);
  assert.equal(ChatUI.cacheState(chat(6, undefined), 150000, now).cold, true);
  assert.equal(ChatUI.cacheState(chat(30, 60), 5000, now), null, 'a small context is not worth a warning');
  assert.equal(ChatUI.cacheState([{ role: 'user', text: 'hi' }], 150000, now), null, 'a chat with no answers yet');
  assert.equal(ChatUI.cacheState([...chat(1, 60), { role: 'summary' }], 150000, now), null, 'a compacted chat starts a new cache');
  // Answers without the time of their request: when they were written.
  assert.equal(ChatUI.cacheState([{ role: 'assistant', at: '2026-12-26T11:58:00Z', usage: {} }], 30000, now).left, 3 * MIN);
});

test('times about the cache read naturally', () => {
  assert.deepEqual([3540000, 120000, 119000, 61000, 900].map(ChatUI.leftText), ['59m', '2m', '1:59', '1:01', '0:01']);
  assert.deepEqual([60000, 25 * 60000, 150 * 60000, 50 * 3600000].map(ChatUI.idleText), ['1 minute', '25 minutes', '2 hours', '2 days']);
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

test('what Claude Code says about a model is shown in the language of the app', () => {
  // As version 2.1.358 sends them.
  const says = {
    'Opus 5.6 · For complex work and everyday tasks': 'Opus 5.6 · Para trabajo complejo y el día a día',
    'Fable 5.2 · For your toughest challenges': 'Fable 5.2 · Para tus retos más difíciles',
    'Sonnet 5.6 · Most efficient for simpler tasks': 'Sonnet 5.6 · El más eficiente para tareas sencillas',
    'Haiku 5.5 · Fastest for quick answers': 'Haiku 5.5 · El más rápido para respuestas cortas',
    'Newer version available · select Opus for Opus 5.6': 'Hay una versión más nueva · elige Opus para usar Opus 5.6',
    'Sonnet 4.6 with 1M context · Draws from usage credits · $3/$15 per Mtok': 'Sonnet 4.6 con 1M de contexto · Gasta créditos de uso · 3 $/15 $ por millón de tokens',
    'For complex work and everyday tasks (claude-opus-4-6[1m])': 'Para trabajo complejo y el día a día (claude-opus-4-6[1m])',
    'Use the default model (currently Opus 5.6) · $0.10/$0.50 per Mtok': 'Usa el modelo por defecto (ahora Opus 5.6) · 0,10 $/0,50 $ por millón de tokens',
    'Billed to your API key': 'Se cobra en tu clave API',
    'Something new · For your toughest challenges': 'Something new · Para tus retos más difíciles',
    'two\nlines (claude-x) {name}': 'two\nlines (claude-x) {name}',
  };
  const page = pageScript('chat.js', '({ I18N, ChatUI })');
  page.I18N.add('es', require('../src/i18n/es'));
  for (const text of Object.keys(says)) assert.equal(page.ChatUI.modelAbout(text), text);
  page.I18N.use('es');
  for (const [text, spanish] of Object.entries(says)) assert.equal(page.ChatUI.modelAbout(text).replaceAll('\u00a0', ' '), spanish);
  assert.equal(page.ChatUI.modelAbout(undefined), '', 'the page shows the id instead');
});
