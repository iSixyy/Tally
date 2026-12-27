'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// chatRender.js is a plain browser script, so it is evaluated instead of required.
const file = path.join(__dirname, '..', 'src', 'renderer', 'chatRender.js');
const page = {};
const R = vm.runInNewContext(fs.readFileSync(file, 'utf8') + ';ChatRender;', { window: page, Pixel: require('../src/renderer/pixel') });

test('the page can reach the renderer through window', () => { assert.equal(page.ChatRender, R); });

// No markup survives from the input: every real tag in the output is one of ours, with only
// our attributes. Text from the input can contain "<img onerror=…>" only in escaped form.
const TAGS = new Set(['div', 'span', 'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
  'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'button', 'b', 'i', 'svg', 'path', 'rect', 'circle']);
const ATTRS = /^(class|title|type|disabled|aria-hidden|data-cr|data-id|data-req|data-lang|data-img|data-img-path|start|viewBox|x|y|width|height|rx|r|cx|cy|d|style)$/;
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
  assert.match(a, /cr-tool--read/);
  assert.match(R.message({ role: 'tool', tools: [{ name: 'Bash', input: { command: 'ls' } }] }), /cr-tool--bash cr-tool--running/);
  assert.match(R.message({ role: 'summary', text: 'Context compacted: 152K → 6K', summary: 'kept' }), /cr-summary/);
  assert.match(R.message({ id: 'e1', role: 'error', text: "You've hit your 5-hour limit" }), /data-cr="retry" data-id="e1"/);
});

test('tool cards: kind, key argument, status, trimmed badge, diff for edits', () => {
  const bash = R.tool({ name: 'Bash', input: { command: 'npm test' }, output: 'ok\n2 passed', truncated: true });
  assert.match(bash, /cr-tool--bash cr-tool--done/);
  assert.match(bash, /cr-tool-arg">npm test</);
  assert.match(bash, /cr-badge">trimmed</);
  assert.equal((bash.match(/class="cr-ln"/g) || []).length, 2);
  const edit = R.tool({ name: 'Edit', input: { file_path: 'a.js', old_string: 'let x = 1;', new_string: 'const x = 1;' }, output: 'ok' });
  assert.match(edit, /cr-t-del">- let x = 1;/);
  assert.match(edit, /cr-t-add">\+ const x = 1;/);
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

test('summary divider and streaming caret', () => {
  assert.match(R.summary({ from: 152000, to: 6000, summary: 'Goal: **fix**' }), /Context compacted · 152K → 6K/);
  assert.match(R.summary({ text: 'Context compacted: 152K → 6K' }), /Context compacted · 152K → 6K/);
  assertSafe(R.streaming());
  // Just enough of an element for streamInto: finished blocks, then the unfinished one.
  const tail = { innerHTML: '', insertAdjacentHTML: (_, html) => { md.done.push(html); } };
  const md = { done: [], lastElementChild: tail, set innerHTML(_) { this.done = []; tail.innerHTML = ''; } };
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
  assert.match(R.tool({ name: 'Write', input: { file_path: 'chart.svg', content: 'x' }, output: 'ok' }), /data-img-path="chart\.svg"/);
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
  assert.match(R.tool({ name: 'Write', input: { file_path: 'a.webm' }, output: 'ok' }), /cr-thumb" data-cr="image" data-img-path="a\.webm"/);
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
});
