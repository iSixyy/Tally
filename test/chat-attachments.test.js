'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Tray, classify, toContent, fromContent, isLabel, cleanName, MAX_INLINE_CHARS } = require('../src/core/chat/attachments');
const { applyRecord, newState, digest } = require('../src/core/chat/transcript');
const { fromApi } = require('../src/core/chat/models');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const PDF = Buffer.from('%PDF-1.7 hello');

test('what a file is comes from its content, not only its name', () => {
  assert.equal(classify('x.txt', PNG).mime, 'image/png');
  assert.equal(classify('x.bin', PDF).kind, 'pdf');
  assert.equal(classify('song.mp3', Buffer.from('ID3')).kind, 'audio');
  assert.equal(classify('app.ts', Buffer.from('const a = 1;')).kind, 'text');
  assert.equal(classify('server.key', Buffer.from('-----BEGIN KEY-----')).kind, 'text');
  assert.equal(classify('x.dat', Buffer.from([1, 0, 2])).kind, 'other');
  assert.equal(classify('a.txt', Buffer.from([0xff, 0xfe, 0x48, 0, 0x69, 0])).text, 'Hi', 'UTF-16');
  assert.equal(classify('a.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9])).text, 'caf\u00e9', 'old Windows text');
  assert.equal(cleanName('C:\\x\\a"]<b>.txt'), 'a___b_.txt');
});

test('a file the model cannot read is refused with what it does accept', () => {
  const tray = new Tray();
  assert.throws(() => tray.add({ name: 'song.mp3', data: Buffer.from('ID3') }, { label: 'Opus 5.5' }), /Opus 5\.5 can't read audio \(\.mp3\)\. It accepts images \(PNG, JPG, GIF, WebP\), PDFs and text and code files\./);
  const textOnly = { label: 'Mini', accepts: { image: false, pdf: false, text: true } };
  assert.throws(() => tray.add({ name: 'a.png', data: PNG }, textOnly), /Mini can't read images/);
  const f = tray.add({ name: 'a.png', data: PNG });
  assert.throws(() => tray.take([f.id], textOnly), /a\.png: Mini can't read images/, 'checked again for the model that will read it');
  assert.throws(() => tray.add({ name: 'e.txt', data: Buffer.alloc(0) }), /is empty/);
  assert.throws(() => tray.add({ name: 'b.png', data: Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]) }), /too big for an image/);
  assert.throws(() => tray.add({ name: 'b.pdf', data: PDF, size: 30 * 1024 * 1024 }), /too big/);
  assert.equal(tray.files.size, 1, 'a refused file is not kept');
});

test('a long text file is given by path to Claude Code and refused where that is impossible', () => {
  const tray = new Tray();
  const file = require('path').resolve('logs', 'big.log'); // absolute on every system
  const data = Buffer.from('x'.repeat(MAX_INLINE_CHARS + 1));
  const f = tray.add({ name: 'big.log', data, path: file });
  assert.equal(f.byPath, true);
  assert.ok(f.tokens < 100);
  const content = toContent(tray.take([f.id]), 'why?');
  assert.ok(content[0].text.endsWith('Read only the parts you need from: ' + file));
  assert.ok(JSON.stringify(content).length < 500);
  assert.throws(() => tray.add({ name: 'big.log', data }), /too long to send whole/, 'pasted, so without a path');
  assert.throws(() => tray.add({ name: 'big.log', data, path: file }, { engine: 'api' }), /too long/);
  assert.throws(() => tray.take([f.id], { engine: 'api' }), /too long to send with the API/);
});

test('limits per message, and the oldest files go when too much is kept', () => {
  const tray = new Tray();
  const add = (n) => tray.add({ name: n + '.txt', data: Buffer.from('x'.repeat(MAX_INLINE_CHARS)) }).id;
  const ids = ['a', 'b', 'c', 'd', 'e'].map(add);
  assert.equal(tray.take(ids.slice(0, 4)).length, 4);
  assert.throws(() => tray.take(ids), /about 125K tokens; the limit is 100K/);
  assert.throws(() => tray.take(['nope']), /no longer available/);
  for (let i = 0; i < 205; i++) tray.add({ name: 's.txt', data: Buffer.from('s') });
  assert.equal(tray.files.size, 200);
  assert.ok(!tray.files.has(ids[0]));
});

test('a saved message shows its text and files again, without the labels', () => {
  const tray = new Tray();
  const ids = [tray.add({ name: 'shot.png', data: PNG }).id, tray.add({ name: 'inv.pdf', data: PDF }).id, tray.add({ name: 'a.js', data: Buffer.from('let a;') }).id];
  const content = toContent(tray.take(ids), 'look');
  assert.deepEqual(content.map((c) => c.type), ['text', 'image', 'text', 'document', 'text', 'text']);
  const state = newState();
  applyRecord(state, { type: 'user', uuid: 'u1', message: { role: 'user', content } });
  assert.equal(state.messages[0].text, 'look');
  assert.deepEqual(state.messages[0].attachments.map((a) => [a.name, a.kind]), [['shot.png', 'image'], ['inv.pdf', 'pdf'], ['a.js', 'text']]);
  assert.match(state.messages[0].attachments[0].thumb, /^data:image\/png;base64,/);
  assert.match(digest(state.messages), /\[attached: shot\.png, inv\.pdf, a\.js\] look/);
  applyRecord(state, { type: 'user', uuid: 'u2', message: { role: 'user', content: toContent(tray.take(ids), '') } });
  assert.equal(state.messages.length, 2, 'a message with only files is shown too');
  assert.deepEqual(fromContent('plain'), []);
  assert.ok(!isLabel('[Attached image] is what I typed'));
});

test('API models say what they read', () => {
  const [a, b] = fromApi([{ id: 'claude-x-1', capabilities: { image_input: { supported: false }, pdf_input: { supported: true } } }, { id: 'claude-y-1' }]);
  assert.deepEqual(a.accepts, { image: false, pdf: true, text: true });
  assert.deepEqual(b.accepts, { image: true, pdf: true, text: true });
});

test('the page warns when the chosen model changes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'attach.js'), 'utf8');
  const A = vm.runInNewContext(src + '\nAttach;');
  const model = { label: 'Mini', engine: 'api', accepts: { image: false, pdf: true, text: true } };
  assert.equal(A.problem({ kind: 'image' }, model), "Mini can't read images");
  assert.equal(A.problem({ kind: 'pdf' }, model), null);
  assert.match(A.problem({ kind: 'text', byPath: true }, model), /Too long/);
  assert.equal(A.problem({ loading: true }, model), null);
  assert.equal(A.problem({ kind: 'image' }, null), null, 'the engine checks when the model is not known');
  assert.deepEqual({ ...A.fit(4000, 1000) }, { width: 1568, height: 392, scale: 0.392 }, 'the long edge is at most 1568 px');
  assert.deepEqual({ ...A.fit(300, 200) }, { width: 300, height: 200, scale: 1 });
  assert.equal(A.detail({ size: 2 * 1048576 }), '2.0 MB');
  assert.equal(A.detail({ size: 5, byPath: true }), 'Long file: Claude reads it in parts');
});

test('an image costs one token per 28 x 28 patch, up to the high-resolution cap', () => {
  const { imageTokens } = require('../src/core/chat/attachments');
  assert.equal(imageTokens(1568, 1176), 56 * 42);
  assert.equal(imageTokens(1920, 1080), 2691, 'the same figure Anthropic gives for a 1920x1080 screenshot');
  assert.equal(imageTokens(10000, 10000), 4784);
});
