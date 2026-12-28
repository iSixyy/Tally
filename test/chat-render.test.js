'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageScript } = require('./helpers');
const { changesOf, diff, preview } = require('../src/core/chat/changes');

const page = {};
const R = pageScript('chatRender.js', 'ChatRender', { window: page, Pixel: require('../src/renderer/pixel') });

test('the page can reach the renderer through window', () => { assert.equal(page.ChatRender, R); });

// No markup survives from the input: every real tag in the output is one of ours, with only
// our attributes. Text from the input can contain "<img onerror=…>" only in escaped form.
const TAGS = new Set(['div', 'span', 'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
  'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'button', 'b', 'i', 'svg', 'path', 'rect', 'circle']);
const ATTRS = /^(class|title|type|disabled|aria-hidden|data-cr|data-id|data-req|data-lang|data-img|data-img-path|data-block|data-k|data-lazy|data-n|data-path|data-line|aria-expanded|start|viewBox|x|y|width|height|rx|r|cx|cy|d|style)$/;
const STYLES = { svg: /^--w:\d+;--h:\d+$/, path: /^--i:\d$/ }; // the size and place of our own drawings
function assertSafe(html) {
  for (const m of html.matchAll(/<([a-zA-Z][\w-]*)([^>]*)>/g)) {
    assert.ok(TAGS.has(m[1].toLowerCase()), `unexpected tag <${m[1]}>`);
    for (const at of m[2].matchAll(/([^\s=/]+)(?:="([^"]*)")?/g)) {
      assert.match(at[1], ATTRS, `unexpected attribute ${at[1]}`);
      if (at[1] === 'style') assert.match(at[2], STYLES[m[1]] || /^text-align:(left|right|center)$/, 'only table alignment styles');
    }
  }
  assert.doesNotMatch(html, /<(script|img|iframe|a|object|embed|link|meta|style)\b/i);
}

test('markdown escapes raw HTML and never creates links, images or handlers', () => {
  const attacks = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[click](javascript:alert(1))',
    '![x](https://evil.example/x.png)',
    '<a href="https://evil.example">x</a>',
    '**<b onmouseover=alert(1)>bold</b>**',
    '`<script>`',
    '| a | b |\n|---|---|\n| <img src=x onerror=1> | x |',
    '> <iframe src=x></iframe>',
    '- [ ] <svg onload=alert(1)>',
    '```html\n<script>alert(1)</script>\n```',
    '0 `x`',
  ];
  for (const a of attacks) {
    const html = R.markdown(a);
    assertSafe(html);
    assert.doesNotMatch(html, /<script>|<img |<iframe /, a);
  }
  assert.match(R.markdown('<b>hi</b>'), /&lt;b&gt;hi&lt;\/b&gt;/);
  assert.match(R.markdown('[docs](javascript:alert(1))'), /<span class="cr-link">docs<\/span> <span class="cr-url">javascript:alert\(1\)<\/span>/);
});

test('markdown renders the usual blocks', () => {
  const html = R.markdown([
    '# Title', '', 'Some **bold**, *italic*, ~~old~~ and `code`.', '',
    '- one', '  - nested', '- two', '', '1. first', '2. second', '',
    '- [x] done', '- [ ] todo', '', '> quoted', '', '---', '',
    '| Name | Size |', '|:-----|-----:|', '| a | 1 |', '',
    'See https://example.com/path for more.',
  ].join('\n'));
  for (const re of [/<h2 class="cr-h">Title<\/h2>/, /<strong>bold<\/strong>/, /<em>italic<\/em>/, /<del>old<\/del>/, /<code class="cr-ic">code<\/code>/,
    /<ul class="cr-list"><li>one<ul class="cr-list"><li>nested<\/li><\/ul><\/li><li>two/, /<ol class="cr-list"><li>first/, /cr-task done/,
    /<blockquote class="cr-quote">/, /<hr class="cr-hr"\/>/, /<th style="text-align:right">Size<\/th>/, /<span class="cr-url">https:\/\/example.com\/path<\/span>/]) {
    assert.match(html, re);
  }
});

test('fenced code is highlighted safely, has a copy button and survives an unclosed fence', () => {
  const html = R.markdown('```js\nconst a = "<b>" + 1; // note\nfunction f() { return null; }\n```');
  assert.match(html, /cr-code-lang">js</);
  assert.match(html, /data-cr="copy"/);
  assert.match(html, /<span class="cr-t-k">const<\/span>/);
  assert.match(html, /<span class="cr-t-s">&quot;&lt;b&gt;&quot;<\/span>/);
  assert.match(html, /<span class="cr-t-c">\/\/ note<\/span>/);
  assert.match(html, /<span class="cr-t-f">f<\/span>/);
  const open = R.markdown('```py\nprint("x")\n\nstill code');
  assert.match(open, /cr-code-lang">py</);
  assert.match(open, /still code/);
  assert.doesNotMatch(open, /<p>still code/);
  const diff = R.markdown('```diff\n- old\n+ new\n```');
  assert.match(diff, /cr-t-del">- old/);
  assert.match(diff, /cr-t-add">\+ new/);
  const long = R.markdown('```\n' + Array.from({ length: 40 }, (_, i) => 'line ' + i).join('\n') + '\n```');
  assert.match(long, /cr-code--long/);
  assert.match(long, /data-cr="toggle">Show all 40 lines/);
});

test('multi-line tokens keep each line balanced', () => {
  const html = R.highlight('/* one\ntwo */ x', 'js');
  assert.match(html, /<span class="cr-t-c">\/\* one\ntwo \*\/<\/span>/);
  const block = R.codeBlock('/* one\ntwo */ x', 'js');
  const lines = block.match(/<span class="cr-ln">.*?<\/span>(?=<span class="cr-ln">|<\/code>)/g);
  assert.equal(lines.length, 2);
  for (const l of lines) assert.equal((l.match(/<span/g) || []).length, (l.match(/<\/span>/g) || []).length);
});

test('huge input stays fast and is not lost', () => {
  const big = ('word '.repeat(2000) + '\n\n').repeat(60); // ~600K characters
  const t0 = Date.now();
  const html = R.markdown(big);
  assert.ok(Date.now() - t0 < 3000, 'renders in reasonable time');
  assert.match(html, /cr-rest/, 'text beyond the limit is kept as plain text');
  assertSafe(R.markdown('<'.repeat(50000) + 'x'));
});

test('messages: user bubble, assistant with usage, actions, tools inside', () => {
  const u = R.message({ id: 'u1', role: 'user', text: 'Hi <there>', at: '2026-12-26T10:00:00Z' });
  assert.match(u, /cr-msg--user/);
  assert.match(u, /cr-bubble/);
  assert.match(u, /Hi &lt;there&gt;/);
  assert.match(u, /data-cr="copy"/);
  assert.doesNotMatch(u, /data-cr="branch"/, 'no branch from a user message');
  const a = R.message({ id: 'a1', role: 'assistant', text: 'Done.', usage: { input: 1800, cacheRead: 148000, cacheWrite: 9000, output: 900 }, tools: [{ name: 'Read', input: { file_path: 'a.js' }, output: 'x' }] });
  assert.match(a, /cr-msg--assistant/);
  assert.match(a, /159K in · 900 out/);
  assert.match(a, /data-cr="branch" data-id="a1"/);
  assert.match(a, /cr-tool-name">Read<\/span><span class="cr-tool-arg">a\.js</);
  assert.doesNotMatch(R.message({ id: 'local-1', role: 'assistant', text: 'Hi' }, { canBranch: false }), /data-cr="branch"/, 'Claude Code does not know this message yet');
  assert.match(R.message({ role: 'summary', text: 'Context compacted: 152K → 6K', summary: 'kept' }), /cr-summary/);
  assert.match(R.message({ id: 'e1', role: 'error', text: "You've hit your 5-hour limit" }), /data-cr="retry" data-id="e1"/);
});

test('tool cards: kind, key argument, status, trimmed badge', () => {
  const bash = R.tool({ name: 'Bash', input: { command: 'npm test' }, output: 'ok\n2 passed', truncated: true });
  assert.match(bash, /cr-tool--bash cr-tool--done/);
  assert.match(bash, /cr-tool-arg">npm test</);
  assert.match(bash, /cr-badge">trimmed</);
  assert.equal((bash.match(/class="cr-ln"/g) || []).length, 2);
  assert.match(R.tool({ name: 'Grep', input: { pattern: 'TODO' } }), /cr-tool--search cr-tool--running/);
  assert.match(R.tool({ name: 'mcp__tally__search_code', input: { query: 'auth' }, output: '' }), /tally · search_code/);
  assert.match(R.tool({ name: 'WebFetch', input: { url: 'https://x.dev' }, error: true, output: 'fail' }), /cr-tool--error cr-open/);
  assertSafe(R.tool({ name: '<img src=x onerror=1>', input: { command: '<script>x</script>' }, output: '<iframe>' }));
});

test('permission card asks clearly, then shows the decision', () => {
  const p = R.permission({ requestId: 'r1', tool: 'Bash', input: { command: 'rm -rf build' } });
  assert.match(p, /Claude wants to run a command/);
  assert.match(p, /rm -rf build/);
  assert.match(p, /data-cr="allow" data-req="r1"/);
  assert.match(p, /data-cr="deny" data-req="r1"/);
  const done = R.permission({ requestId: 'r1', tool: 'Bash', input: { command: 'x' }, decision: 'deny' });
  assert.match(done, /Denied/);
  assert.doesNotMatch(done, /data-cr="allow"/);
  assertSafe(R.permission({ requestId: '"><script>', tool: '<b>', input: { command: '"><img src=x onerror=1>' } }));
});

test('a question about a file shows the lines it would change', () => {
  const p = R.permission({ requestId: 'r', tool: 'Write', input: { file_path: 'D:\\bot\\ping.js' }, changes: [{ path: 'D:\\bot\\src\\ping.js', kind: 'new', ...diff('', 'const a = 1;\nconst <b> = 2;\n') }] }, { folder: 'D:\\bot' });
  assertSafe(p);
  assert.match(p, /<span>src\/<\/span><b>ping\.js<\/b>/);
  assert.match(p, /cr-badge--new">New</);
  assert.match(p, /cr-plus">\+2</);
  assert.deepEqual(lines(p), [['+', '1', 'const a = 1;'], ['+', '2', 'const &lt;b&gt; = 2;']]);
  assert.doesNotMatch(p, /cr-perm-preview/, 'the path is not said twice');
  const done = R.permission({ requestId: 'r', tool: 'Write', input: { file_path: 'a.js' }, changes: [{ path: 'a.js', ...diff('', 'x') }], decision: 'deny' });
  assert.match(done, /cr-perm--done/);
  assert.doesNotMatch(done, /cr-diff/, 'an answered question is one line');
});

// ---------- what Claude did: commands in one line, and a row for each file ----------
let made = 0;
const call = (name, input = {}, more = {}) => ({ id: 'c' + (++made), name, input, output: null, ...more });
const ran = (command, more) => call('Bash', { command }, { output: 'ok', ...more });
const edited = (file, before, after, more) => call('Edit', { file_path: file }, { output: 'ok', changes: [{ path: file, ...diff(before, after) }], ...more });
const work = (tools, opts = {}) => {
  const html = R.message({ id: 'm', role: 'assistant', text: '', tools }, opts);
  assertSafe(html);
  return html;
};
const all = { isOpen: () => true };
const only = (...keys) => ({ isOpen: (k) => (keys.includes(k) ? true : undefined) });
// The rows of files: [path, badge, added, removed].
const rows = (html) => [...html.matchAll(/data-k="f:[^"]*"[\s\S]*?<span class="cr-path"><span>([^<]*)<\/span><b>([^<]*)<\/b><\/span>(?:<span class="cr-badge[^>]*>([^<]*)<\/span>)?<span class="cr-count">(?:<span class="cr-plus">([^<]*)<\/span>)?(?:<span class="cr-minus">([^<]*)<\/span>)?<\/span>/g)]
  .map(([, dir, name, badge, plus, minus]) => [dir + name, badge || '', plus || '', minus || '']);
// The lines of a diff: [sign, number, text without colours].
const lines = (html) => [...html.matchAll(/<span class="cr-ln( cr-add| cr-del)?" data-n="(\d*)">([\s\S]*?)<\/span>(?=<span class="cr-(?:ln|gap)|<\/code>)/g)]
  .map(([, kind, n, text]) => [kind === ' cr-add' ? '+' : kind === ' cr-del' ? '-' : ' ', n, text.replace(/<[^>]+>/g, '')]);

test('files say where they are from the folder of the chat', () => {
  const short = (file, folder) => { const p = R.shortPath(file, folder); return p.dir + p.name; };
  assert.equal(short('D:\\bots\\mine\\discord\\commands\\ping.js', 'D:\\bots\\mine'), 'discord/commands/ping.js');
  assert.equal(short('d:/bots/MINE/index.js', 'D:\\bots\\mine\\'), 'index.js', 'Windows does not tell letters apart');
  assert.equal(short('D:\\bots\\other\\a.js', 'D:\\bots\\mine'), '../other/a.js');
  assert.equal(short('C:\\Users\\someone\\very\\far\\away\\notes.md', 'D:\\bots\\mine'), '…/far/away/notes.md');
  assert.equal(short('/home/me/bot/src/a.py', '/home/me/bot'), 'src/a.py');
  assert.equal(short('ping.js', 'D:\\bots\\mine'), 'ping.js');
  assert.equal(short('ping.js'), 'ping.js');
});

test('each file Claude changed is a row with its lines, and commands are one quiet line', () => {
  const folder = 'D:\\bots\\mine';
  const ping = folder + '\\discord\\commands\\ping.js';
  const html = work([
    ran('npm ls'),
    call('Read', { file_path: ping }, { output: 'x' }),
    call('Write', { file_path: ping }, { output: 'ok', changes: [{ path: ping, kind: 'new', ...diff('', 'a\nb\nc\n') }] }),
    edited(ping, 'a\nb\nc', 'a\nB\nc'),
    edited(folder + '\\index.js', 'one\ntwo', 'one'),
    ran('npm test', { error: true, output: 'boom' }),
  ], { folder });
  assert.deepEqual(rows(html), [['discord/commands/ping.js', 'New', '+4', '−1'], ['index.js', '', '', '−1']], 'one row for each file, in order, with all its edits');
  assert.match(html, /cr-steps-n">2 commands · 1 file read · <em>1 failed<\/em></);
  assert.doesNotMatch(html, /npm ls|npm test|boom/, 'no command is written out until the line is opened');
  assert.doesNotMatch(html, /cr-diff|cr-tool-body/, 'nothing is drawn for what is closed');
  assert.match(work([ran('npm ls'), ran('npm test')], all), /npm ls[\s\S]*npm test/);
  assert.match(work([ran('npm ls')]), /is-one cr-tool--done[\s\S]*cr-tool-name">Bash<\/span><span class="cr-tool-arg">npm ls</, 'one step alone says what it was');
});

test('a file row opens the lines that changed, with their numbers', () => {
  const file = 'D:\\bot\\ping.js';
  const before = Array.from({ length: 30 }, (_, i) => `const n${i + 1} = ${i + 1};`).join('\n');
  const after = before.replace('const n10 = 10;', 'const n10 = "<b>";\n// new').replace('const n28 = 28;\n', '');
  const html = work([edited(file, before, after)], { folder: 'D:\\bot', editor: 'Code <i>', ...all });
  assert.deepEqual(lines(html), [
    [' ', '7', 'const n7 = 7;'], [' ', '8', 'const n8 = 8;'], [' ', '9', 'const n9 = 9;'],
    ['-', '10', 'const n10 = 10;'], ['+', '10', 'const n10 = &quot;&lt;b&gt;&quot;;'], ['+', '11', '// new'],
    [' ', '12', 'const n11 = 11;'], [' ', '13', 'const n12 = 12;'], [' ', '14', 'const n13 = 13;'],
    [' ', '26', 'const n25 = 25;'], [' ', '27', 'const n26 = 26;'], [' ', '28', 'const n27 = 27;'],
    ['-', '28', 'const n28 = 28;'],
    [' ', '29', 'const n29 = 29;'], [' ', '30', 'const n30 = 30;'],
  ]);
  assert.equal(html.match(/cr-gap/g).length, 1, 'a gap where lines are left out');
  assert.match(html, /cr-t-k">const</, 'coloured as its language');
  assert.match(html, /data-cr="openfile" data-path="D:\\bot\\ping\.js" data-line="10"/, 'the editor opens where the last edit starts');
  assert.match(html, /Open in Code &lt;i&gt;/);
  assert.match(html, /data-cr="showfile"/);
  assert.match(html, /data-cr="copypath" data-path="D:\\bot\\ping\.js"/);
  assert.doesNotMatch(work([edited(file, 'a', 'b')], all), /openfile/, 'no editor, no button');
});

test('a comment that starts lines before keeps its colour in each version of the text', () => {
  const html = work([edited('a.js', '/* one\n two\n three */\nlet a;', '/* one\n 2\n three */\nlet a;')], all);
  assert.match(html, /cr-del" data-n="2"><span class="cr-t-c"> two<\/span>/);
  assert.match(html, /cr-add" data-n="2"><span class="cr-t-c"> 2<\/span>/);
  assert.match(html, /cr-ln" data-n="4"><span class="cr-t-k">let<\/span>/);
});

test('files that were made, moved or deleted say so', () => {
  const file = (path, more) => ran('x', { changes: [{ path, added: 0, removed: 0, hunks: [], ...more }] });
  const kinds = (...tools) => rows(work(tools)).map((r) => [r[0], r[1]]);
  assert.deepEqual(kinds(file('a.js', { kind: 'new', added: 3 })), [['a.js', 'New']]);
  assert.deepEqual(kinds(file('a.js', { kind: 'deleted', removed: 3 })), [['a.js', 'Deleted']]);
  assert.deepEqual(kinds(file('b.js', { kind: 'moved', from: 'a.js' })), [['b.js', 'Moved']]);
  assert.deepEqual(kinds(file('a.js', { kind: 'new', added: 3 }), file('a.js', { kind: 'deleted', removed: 3 })), [], 'made and thrown away');
  assert.deepEqual(kinds(file('a.js', { kind: 'deleted' }), file('a.js', { kind: 'new' })), [['a.js', '']], 'written again');
  assert.deepEqual(kinds(file('a.js', { kind: 'new', added: 1 }), file('b.js', { kind: 'moved', from: 'a.js' })), [['b.js', 'New']], 'made with another name first');
  assert.deepEqual(kinds(file('a.js', { added: 1 }), file('b.js', { kind: 'moved', from: 'a.js' })), [['b.js', 'Moved']]);
  const moved = work([file('b.js', { kind: 'moved', from: 'old/a.js' })], all);
  assert.match(moved, /It was old\/a\.js/);
  assert.doesNotMatch(moved, /No line changed/);
  assert.doesNotMatch(work([file('a.js', { kind: 'deleted' })], { ...all, editor: 'Code' }), /openfile|showfile/, 'a file that is gone cannot be opened');
  assert.match(work([file('a.js', { added: null, removed: null })], all), /Its lines are not known\./);
  assert.match(work([file('a.js', { kind: 'new' })], all), /An empty file\./);
  assert.match(work([file('a.js', {})], all), /No line changed\./);
});

test('a file that is being written shows at once, and an edit that failed is only a step', () => {
  const running = call('Edit', { file_path: 'D:\\bot\\ping.js' });
  const html = work([running], { folder: 'D:\\bot', live: true });
  assert.deepEqual(rows(html), [['ping.js', '', '', '']]);
  assert.match(html, /Editing</);
  assert.doesNotMatch(html, /cr-steps/);
  assert.doesNotMatch(work([running], { idle: true }), /data-k="f:/, 'one that was stopped changed nothing');
  assert.match(work([running], { idle: true }), /is-one cr-tool--stopped/);
  const failed = work([call('Edit', { file_path: 'ping.js' }, { output: 'String not found', error: true })]);
  assert.deepEqual(rows(failed), []);
  assert.match(failed, /is-one cr-tool--error[\s\S]*cr-tool-arg">ping\.js</);
});

test('while it works, the line of steps says what is running', () => {
  const now = (html) => (/cr-steps-n">[\s\S]*?cr-tool-arg">([^<]*)</.exec(html) || [])[1];
  const two = [ran('npm ls'), call('Bash', { command: 'npm test' })];
  assert.equal(now(work(two, { live: true })), 'npm test');
  assert.match(work(two, { live: true }), /cr-status--running/);
  assert.equal(now(work([ran('npm ls'), ran('npm test')], { live: true })), 'npm test', 'between two of them the last one stays');
  assert.equal(now(work([ran('npm ls'), ran('npm test')])), '');
  assert.doesNotMatch(work(two, { idle: true }), /cr-status--running/, 'nothing runs once the answer is over');
});

test('agents keep a card of their own, with the files they changed below', () => {
  const html = work([ran('a'), ran('b'), call('Agent', { description: 'Fix the bot' }, { output: 'Done', changes: [{ path: 'ping.js', ...diff('a', 'b') }] })]);
  assert.match(html, /cr-tool-name">Agent<\/span><span class="cr-tool-arg">Fix the bot</);
  assert.match(work([call('Agent', {}, { output: '', status: 'background' })], { idle: true }), /cr-tool--background[\s\S]*In the background</);
  assert.deepEqual(rows(html), [['ping.js', '', '+1', '−1']]);
  assert.match(html, /2 commands</);
});

test('many files show the first ones, and say how many are left', () => {
  const list = Array.from({ length: 50 }, (_, i) => ({ path: `src/f${i}.js`, ...diff('a', 'b') }));
  const tools = [ran('npx prettier -w .', { changes: [...list, { more: 1200 }] })];
  assert.equal(rows(work(tools)).length, 15);
  assert.match(work(tools), /data-k="files" data-cr="expand">1,235 more files</);
  assert.doesNotMatch(work(tools), /not listed/);
  assert.equal(rows(work(tools, only('files'))).length, 50);
  assert.match(work(tools, only('files')), /And 1,200 more files that are not listed/);
});

test('a long diff stops somewhere and says so', () => {
  const text = (n, c) => Array.from({ length: n }, (_, i) => `${c}${i}`).join('\n');
  const c = { path: 'a.txt', ...diff('', text(1000, 'x')) };
  const html = work([call('Write', { file_path: 'a.txt' }, { output: 'ok', changes: [c] })], all);
  assert.equal(lines(html).length, 400);
  assert.match(html, /cr-plus">\+1,000</, 'the count is of all of them');
  assert.match(html, /600 more lines not shown/);
  const many = Array.from({ length: 6 }, (_, k) => edited('a.txt', '', text(390, 'v' + k)));
  assert.equal(lines(work(many, all)).length, 1500);
});

test('nothing a tool or a file says becomes markup', () => {
  const bad = '"><img src=x onerror=1>';
  const html = work([
    ran(bad + '\n' + bad, { output: bad }), call(bad, { [bad]: bad }, { output: bad }), call('Agent', { description: bad }, { output: bad }),
    call('Edit', { file_path: bad }, { output: 'ok', changes: [{ path: bad + '.js', from: bad, kind: 'moved', ...diff(bad, bad + bad) }] }),
  ], { ...all, folder: bad, editor: bad, live: true });
  assert.equal(html.match(/data-k="f:/g).length, 1);
  assertSafe(R.permission({ requestId: bad, tool: 'Edit', input: { file_path: bad }, changes: [{ path: bad, ...diff(bad, bad + bad) }] }, { folder: bad }));
  assertSafe(R.permission({ requestId: bad, tool: bad, input: { command: bad }, decision: 'deny' }));
});

test('what Claude Code says about an edit ends up as the lines of its row', () => {
  const tool = { name: 'Edit', input: { file_path: 'D:\\bot\\a.js', old_string: 'b', new_string: 'B' } };
  const changes = changesOf(tool, { filePath: 'D:\\bot\\a.js', structuredPatch: [{ oldStart: 41, oldLines: 3, newStart: 41, newLines: 3, lines: [' a', '-b', '+B', ' c'] }] });
  const html = work([{ ...tool, id: 'x', output: 'ok', changes }], { folder: 'D:\\bot', ...all });
  assert.deepEqual(rows(html), [['a.js', '', '+1', '−1']]);
  assert.deepEqual(lines(html), [[' ', '41', 'a'], ['-', '42', 'b'], ['+', '42', 'B'], [' ', '43', 'c']]);
  const asked = work([{ ...tool, id: 'x', output: 'ok', changes: changesOf(tool, null) }], all);
  assert.deepEqual(lines(asked), [['-', '', 'b'], ['+', '', 'B']], 'without the patch the lines have no number');
  assert.equal(preview('Read', { file_path: 'a.js' }), null);
});

// Just enough of an element for streamInto: finished blocks, then the unfinished one, and the
// lines of its code when it is an open fence.
function answerBox() {
  const code = {
    lines: [],
    get childElementCount() { return this.lines.length; },
    get lastElementChild() { return { remove: () => { this.lines.pop(); } }; },
    insertAdjacentHTML(_, html) { this.added = html.split(/(?=<span class="cr-ln">)/).filter(Boolean); this.lines.push(...this.added); },
  };
  const parts = { '.cr-code-meta': {}, '.cr-code-more': {} };
  const box = { classList: { contains: () => false }, querySelector: (s) => parts[s] };
  let shown = '';
  const tail = {
    code,
    parts,
    firstElementChild: box,
    querySelector: () => code,
    get innerHTML() { return shown; },
    set innerHTML(html) { shown = html; code.lines = []; },
    insertAdjacentHTML: (_, html) => { md.done.push(html); },
  };
  const md = { done: [], lastElementChild: tail, set innerHTML(_) { this.done = []; tail.innerHTML = ''; } };
  return md;
}

test('code being written looks the same as code drawn at once, and only its last lines are redrawn', () => {
  const sample = {
    js: ['/* a comment', '   of three lines', '*/', 'const total = (items) => items', '  .map((i) => i.price * 1.21) // each one', '  .reduce((a, b) => a + b, 0);', '', 'const text = `one', 'two ${total([])}', 'three`;', 'export default total;', '', ''],
    diff: ['@@ -1 +1 @@', '-const a = 1;', '+const a = 2;', ' same'],
    text: ['plain <b>words</b>', '', 'and & more'],
  };
  for (const [lang, some] of Object.entries(sample)) {
    const all = [...some, ...some, ...some].join('\n');
    const md = answerBox();
    const { code, parts } = md.lastElementChild;
    for (let i = 1; i <= all.length; i++) {
      R.streamInto(md, `Here it is:\n\`\`\`${lang}\n${all.slice(0, i)}`);
      const whole = /<code>([\s\S]*)<\/code>/.exec(R.codeBlock(all.slice(0, i), lang))[1];
      assert.equal(code.lines.join(''), whole, `${lang}, ${i} letters`);
    }
    assert.deepEqual(md.done, ['<p>Here it is:</p>'], 'what comes before the code is finished');
    if (lang === 'text') assert.ok(code.added.length <= 3, 'finished lines are not redrawn');
    if (lang === 'js') assert.match(parts['.cr-code-more'].textContent, /Show all 3\d lines/, 'the button counts the lines');
    R.streamInto(md, `Here it is:\n\`\`\`${lang}\n${all}\n\`\`\`\nDone`);
    assert.equal(md.done[1], R.codeBlock(all, lang), 'the closed block is drawn once, whole');
    assert.equal(md.lastElementChild.innerHTML, '<p>Done</p>');
  }
});

test('a line that is still being written does not split its paragraph', () => {
  const md = answerBox();
  const text = 'one\ntwo\n- a\n- b\n\nend';
  for (let i = 1; i <= text.length; i++) R.streamInto(md, text.slice(0, i));
  assert.deepEqual([md.done.join(''), md.lastElementChild.innerHTML], [R.markdown('one\ntwo\n- a\n- b').replace(/^<div class="cr-md">|<\/div>$/g, ''), '<p>end</p>']);
});

test('summary divider and streaming caret', () => {
  assert.match(R.summary({ from: 152000, to: 6000, summary: 'Goal: **fix**' }), /Context compacted · 152K → 6K/);
  assert.match(R.summary({ text: 'Context compacted: 152K → 6K' }), /Context compacted · 152K → 6K/);
  assertSafe(R.streaming());
  const md = answerBox();
  const tail = md.lastElementChild;
  const nl = String.fromCharCode(10);
  const text = ['First paragraph.', '', 'Second, in progress', '', '```js', 'const a = 1;', '', 'const b'].join(nl);
  for (let i = 1; i <= text.length; i++) R.streamInto(md, text.slice(0, i));
  assert.deepEqual(md.done, ['<p>First paragraph.</p>', '<p>Second, in progress</p>'], 'each finished block is added once');
  assert.match(tail.innerHTML, /cr-code/, 'an open fence keeps streaming as code');
  R.streamInto(md, 'Another reply');
  assert.deepEqual([md.done, tail.innerHTML], [[], '<p>Another reply</p>']);
  R.streamInto(md, ['<script>x</script>', '', '<img src=x onerror=1>'].join(nl));
  assertSafe(md.done.join('') + tail.innerHTML);
});

test('only copy and toggle are handled by the renderer', () => {
  assert.deepEqual([...R.HANDLED_ACTIONS], ['copy', 'toggle']);
});

test('pictures become places the page fills in, never image tags with an address', () => {
  const nl = String.fromCharCode(10);
  const html = R.message({ id: 'a', role: 'assistant', text: ['See ![the _new_ logo](out/my_logo_v2.png) and `shots/a_b.PNG`, not `a.js`.', '', '![x](https://example.com/t.png)', '', '![e](a" onload="x.png)'].join(nl) });
  assertSafe(html);
  assert.match(html, /data-cr="image" data-img-path="out\/my_logo_v2\.png" title="the _new_ logo"/);
  assert.match(html, /<code class="cr-ic" data-img-path="shots\/a_b\.PNG">/);
  assert.match(html, /<code class="cr-ic">a\.js</);
  assert.doesNotMatch(html, /data-img-path="https/, 'nothing is loaded from the web');
  assert.match(R.message({ id: 'u', role: 'user', text: '', images: [{ id: 'abc' }] }), /data-img="abc"/);
  assert.match(work([call('Write', { file_path: 'chart.svg' }, { output: 'ok' })]), /data-img-path="chart\.svg"/);
  assert.match(R.message({ id: 'u', role: 'user', text: 'hi' }, { canEdit: true }), /data-cr="edit"/);
  assert.doesNotMatch(R.message({ id: 'u', role: 'user', text: 'hi' }), /data-cr="edit"/);
});

test('a plan shows as a document to approve, and lists keep their numbers', () => {
  const nl = String.fromCharCode(10);
  const html = R.permission({ tool: 'ExitPlanMode', requestId: 'r', input: { plan: ['# Plan', '', '1. one', '', '2. two'].join(nl) } });
  assertSafe(html);
  assert.match(html, /Approve and start/);
  assert.match(html, /<ol class="cr-list" start="2"><li>two/);
});

test('videos get a place like pictures do', () => {
  const html = R.message({ id: 'a', role: 'assistant', text: 'Saved `out/demo.mp4` and `out/clip.MOV`, not `demo.mp3`.' });
  assertSafe(html);
  assert.deepEqual([...html.matchAll(/data-img-path="([^"]+)"/g)].map((m) => m[1]), ['out/demo.mp4', 'out/clip.MOV']);
  assert.match(work([call('Write', { file_path: 'a.webm' }, { output: 'ok' })]), /cr-thumb" data-cr="image" data-img-path="a\.webm"/);
});

test('files of a sent message show as a picture or a named chip', () => {
  const thumb = 'data:image/png;base64,AAAA';
  const h = R.message({ id: 'u', role: 'user', text: '', attachments: [{ name: 'a.png', kind: 'image', thumb }, { name: '<b>.pdf', kind: 'pdf' }] });
  assert.match(h, /cr-file-img/);
  assert.match(h, /&lt;b&gt;\.pdf/);
  assert.doesNotMatch(h, /cr-bubble/, 'no empty bubble');
  assertSafe(R.message({ id: 'u', role: 'user', text: 'x', attachments: [{ name: 'a', kind: 'image', thumb: '"><script>x</script>' }] }));
});

test('steps without a word of their own are marked, so the page shows them as one list', () => {
  const steps = { id: 'a', role: 'assistant', text: '', tools: [{ id: 't', name: 'Read', input: { file_path: 'a.js' }, output: 'x' }] };
  assert.match(R.message(steps), /class="cr-msg cr-msg--assistant cr-msg--steps"/);
  assert.doesNotMatch(R.message({ ...steps, text: 'Reading it' }), /cr-msg--steps/);
  assert.doesNotMatch(R.message({ id: 'b', role: 'assistant', text: 'Hi' }), /cr-msg--steps/);
  const more = R.message({ ...steps, usage: { input: 10 } }, { tools: [...steps.tools, { id: 'u', name: 'Bash', input: { command: 'ls' }, output: 'x' }], last: { id: 'last', role: 'assistant', model: 'claude-opus-5-6', usage: { input: 2000 } } });
  assert.match(more, /1 command · 1 file read/, 'the steps of the messages after it too');
  assert.match(more, /Opus 5\.6[\s\S]*2K in[\s\S]*data-cr="branch" data-id="last"/, 'its footer is about the last of them');
});
