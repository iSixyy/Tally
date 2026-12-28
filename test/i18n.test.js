'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Linter } = require('eslint');
const I18N = require('../src/core/i18n');
const es = require('../src/i18n/es');
const { pageScript } = require('./helpers');

I18N.add('es', es);
const ROOT = path.join(__dirname, '..', 'src');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const files = fs.readdirSync(ROOT, { recursive: true }).map((f) => f.replace(/\\/g, '/')).filter((f) => f.endsWith('.js') && !f.startsWith('i18n/'));
const inEnglish = (fn) => { try { return fn(); } finally { I18N.use('en'); } };

// Words that are the same in every language, and the files whose sentences are for Claude.
const NAMES = /^(Tally|AI Hub|Claude Code|CLI|Haiku|Opus|Ollama|embeddings|\W)+$/;
const FOR_CLAUDE = /^core\/(chat\/(answers|apiEngine|attachments|budget|claudeCodeEngine|fileTracker|manager|transcript)|handoff|memory|router|weekly)\.js$/;
const DEVELOPERS = /chatMock\.js$/;

// What the code gives to tr(), trn() and mark(): the texts, and what breaks a rule.
const found = (() => {
  const texts = new Map(); // text -> where
  const early = [];
  const hidden = [];
  const bare = [];
  const dollars = [];
  let file = '';
  const text = (n) => (n && n.type === 'Literal' && typeof n.value === 'string' ? n.value : null);
  const nameOf = (node) => (node.callee.type === 'MemberExpression' && node.callee.object.name === 'I18N' ? node.callee.property.name : node.callee.name);
  // A piece of HTML or a sentence that is not inside tr(). values: "${…}" as a control character.
  const look = (sourceCode, node, html) => {
    if (DEVELOPERS.test(file) || sourceCode.getAncestors(node).some((a) => a.type === 'CallExpression' && ['tr', 'trn', 'mark'].includes(nameOf(a)))) return;
    const words = [...html.matchAll(/ (?:title|aria-label|placeholder|alt)="([^"]*)"/g)].map((m) => m[1]);
    if (/[<>]/.test(html)) words.push(...html.replace(/<[^>]*>/g, '\n').replace(/^[^<\n]*>|<[^>]*$/g, '\n').replace(/&\w+;/g, ' ').split('\n'));
    if (file.startsWith('renderer/')) bare.push(...words.filter((w) => /[a-z]{2}/i.test(w) && !/[{.=[]/.test(w) && !NAMES.test(w)).map((w) => `${file}:${node.loc.start.line} ${w.trim()}`));
    if (!FOR_CLAUDE.test(file) && /^[A-Z][\w']* (\S+ ){3,}\S+[.!?]$/.test(html)) bare.push(`${file}:${node.loc.start.line} ${html}`);
  };
  const rule = {
    create: ({ sourceCode }) => ({
      Literal(node) { if (typeof node.value === 'string') look(sourceCode, node, node.value); },
      TemplateLiteral(node) { look(sourceCode, node, node.quasis.map((q) => q.value.cooked).join('\u0001')); },
      CallExpression(node) {
        const name = nameOf(node);
        const by = node.arguments[1];
        if (/^replace(All)?$/.test((node.callee.property || {}).name) && by && !/Function/.test(by.type) && text(by) == null && !(by.type === 'TemplateLiteral' && !by.expressions.length)) dollars.push(`${file}:${node.loc.start.line}`);
        const at = { tr: [0], mark: [0], trn: [1, 2] }[name];
        if (!at) return;
        const where = `${file}:${node.loc.start.line}`;
        for (const i of at) {
          const arg = node.arguments[i];
          if (text(arg) != null) texts.set(text(arg), where);
          // tr(on ? 'a' : 'b') works, but nobody would notice that 'b' has no translation.
          else if (arg && name !== 'mark' && sourceCode.getTokens(arg).some((t) => t.type === 'String' || t.type === 'Template')) hidden.push(where);
        }
        const inside = sourceCode.getAncestors(node).some((a) => /Function/.test(a.type) && !(a.parent.type === 'CallExpression' && a.parent.callee === a));
        if (name !== 'mark' && !inside) early.push(where);
      },
    }),
  };
  const config = [{ languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs' }, plugins: { i18n: { rules: { texts: rule } } }, rules: { 'i18n/texts': 'error' } }];
  for (file of files) {
    const failed = new Linter().verify(read(file), config).find((m) => m.fatal);
    assert.equal(failed, undefined, file);
  }
  return { texts, early, hidden, bare, dollars };
})();

// The elements of index.html with data-tr: their text, title and aria-label.
const PAGE = read('renderer/index.html');
const pageTexts = [...PAGE.matchAll(/<\w+([^>]*\sdata-tr\b[^>]*)>([^<]*)/g)]
  .flatMap(([, tag, text]) => [text.trim(), ...[...tag.matchAll(/ (?:title|aria-label)="([^"]*)"/g)].map((m) => m[1])]).filter(Boolean);
for (const t of pageTexts) found.texts.set(t, 'renderer/index.html');

test('every text has its Spanish, and the dictionary has nothing else', () => {
  assert.ok(found.texts.size > 1000, 'the texts were found');
  assert.deepEqual([...found.texts].filter(([t]) => !es[t]).map(([t, where]) => `${where} ${t}`), []);
  assert.deepEqual(Object.keys(es).filter((t) => !found.texts.has(t)), []);
});

test('a translation keeps the values, the tags and the spaces of its text', () => {
  const values = (t) => [...new Set(t.match(/\{\w+\}/g))].sort().join();
  const tags = (t) => (t.match(/<\/?\w+/g) || []).sort().join();
  const ends = (t) => [/^\s/.test(t), /\s$/.test(t)].join();
  for (const [key, text] of Object.entries(es)) {
    const english = key.replace(/##.*$/, '');
    assert.equal(values(text), values(english), key);
    assert.equal(tags(text), tags(english), key);
    assert.equal(ends(text), ends(english), key);
    // Many of these texts go inside title="…".
    if (!english.includes('"')) assert.ok(!text.includes('"'), `a quote in: ${key}`);
  }
});

test('texts are translated when they are shown, not once while a file loads', () => {
  assert.deepEqual(found.early, []);
  assert.deepEqual(found.hidden, []);
});

test('nothing that people read is left out of tr()', () => {
  assert.deepEqual(found.bare, []);
});

// "$&" and "$1" are special in the new value of replace(), and a Spanish price ends in "$".
test('replace() gets a function when its new value is not a fixed text', () => {
  assert.deepEqual(found.dollars, []);
});

test('numbers, dates and times are written only by core/i18n.js', () => {
  const allowed = /^core\/(i18n|weekly)\.js$|chatMock\.js$/; // the digest of weekly.js is for the model, in English
  const own = files.filter((f) => !allowed.test(f)).flatMap((f) => read(f).split('\n')
    .map((l, i) => (/toLocale\w*String\(|Intl\.|toFixed\([^\n]*\+ ?['"`] ?[KMB%]/.test(l) ? `${f}:${i + 1}` : '')).filter(Boolean));
  assert.deepEqual(own, []);
});

test('the page has no text of its own without data-tr', () => {
  const body = PAGE.slice(PAGE.indexOf('<body>')).replace(/<!--[\s\S]*?-->/g, '').replace(/<svg[\s\S]*?<\/svg>/g, '');
  const left = [...body.matchAll(/<\w+([^>]*)>([^<]*)/g)].filter(([, tag, text]) => !/\sdata-tr\b/.test(tag)
    && ((/[a-z]{2}/i.test(text) && !NAMES.test(text.trim())) || / (title|aria-label|placeholder)=/.test(tag)));
  assert.deepEqual(left.map((m) => m[0]), []);
});

test('a text without a translation shows in English, without its note', () => inEnglish(() => {
  I18N.use('es');
  assert.equal(I18N.tr('Not a text of Tally {n}', { n: 3 }), 'Not a text of Tally 3');
  assert.equal(I18N.tr('Open##of a door'), 'Open');
  assert.equal(I18N.tr('Settings'), 'Ajustes');
  I18N.use('en');
  assert.equal(I18N.tr('Settings'), 'Settings');
  assert.equal(I18N.tr('{a} and {a}, {b}', { a: '$1', b: '{a}' }), '$1 and $1, {a}', 'values go in as they are');
}));

test('numbers, money and dates follow the language', () => inEnglish(() => {
  const at = new Date(2026, 11, 28, 15, 5).getTime();
  const all = () => [I18N.number(1234567), I18N.number(5.25, 1), I18N.compact(88500), I18N.compact(1.23e9), I18N.about(17100), I18N.money(1234567.5), I18N.money(-0.55),
    I18N.money(1.2, 1, 'K'), I18N.time(at), I18N.hour(at), I18N.dayTime(at), I18N.day('2026-12-28'), I18N.list(['a', 'b'])].map((s) => s.replace(/[\u00a0\u202f]/g, ' '));
  assert.deepEqual(all(), ['1,234,567', '5.3', '88.5K', '1.23B', '17K', '$1,234,567.50', '-$0.55', '$1.2K', '3:05 PM', '3 PM', 'Mon 3:05 PM', 'Monday, Dec 28', 'a and b']);
  I18N.use('es');
  assert.deepEqual(all(), ['1.234.567', '5,3', '88,5K', '1230M', '17K', '1.234.567,50 $', '-0,55 $', '1,2K $', '15:05', '15:05', 'lun, 15:05', 'lunes, 28 dic', 'a y b']);
}));

test('one and several, and the names of the limits', () => inEnglish(() => {
  const all = () => [I18N.trn(1, '{n} reply', '{n} replies'), I18N.trn(1200000, '{n} reply', '{n} replies'), I18N.limit('Current session'), I18N.limit('Weekly · All models'), I18N.limit('Weekly · Opus'), I18N.limit('Something new'), I18N.limit(null)];
  assert.deepEqual(all(), ['1 reply', '1,200,000 replies', 'Current session', 'Weekly · All models', 'Weekly · Opus', 'Something new', '']);
  I18N.use('es');
  assert.deepEqual(all(), ['1 respuesta', '1.200.000 respuestas', 'Sesión actual', 'Semanal · Todos los modelos', 'Semanal · Opus', 'Something new', '']);
}));

test('the language follows Windows until the user picks one', () => {
  assert.equal(I18N.pick('system', ['es-MX', 'en-US']), 'es');
  assert.equal(I18N.pick('system', ['en-GB', 'es-ES']), 'en');
  assert.equal(I18N.pick('system', ['fr-FR', 'es-ES']), 'es', 'the first one of the list that Tally has');
  assert.equal(I18N.pick('system', ['fr-FR']), 'en');
  assert.equal(I18N.pick('system', []), 'en');
  assert.equal(I18N.pick('en', ['es-ES']), 'en');
  assert.equal(I18N.pick('es', ['en-US']), 'es');
  assert.equal(I18N.pick('constructor', ['es-ES']), 'es', 'a choice that is not a language is like "system"');
});

test('the page speaks Spanish with the same file', () => {
  const page = pageScript('format.js', '({ I18N, Fmt })');
  page.I18N.add('es', es);
  page.I18N.use('es');
  assert.equal(page.Fmt.ago(Date.now() - 5 * 60000), 'hace 5\u00a0min');
  assert.equal(page.Fmt.ago(0), 'nunca');
  assert.equal(page.Fmt.status({ status: 'signed_out' }), 'sesión cerrada');
  assert.equal(page.Fmt.chatTitle({ title: 'New chat' }), 'Chat nuevo');
  assert.equal(page.Fmt.chatTitle({ title: 'Settings' }), 'Settings', 'the names the user gives are left alone');
  assert.equal(page.Fmt.bytes(1.5e9), '1,5 GB');
});
