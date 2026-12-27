'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { tmpDir, write } = require('./helpers');
const { ImageStore, resolveMedia } = require('../src/core/chat/images');

test('pictures are kept once and the oldest leave when there are too many', () => {
  const s = new ImageStore(10);
  const a = s.put('image/png', 'AAAA');
  assert.equal(s.put('image/png', 'AAAA'), a);
  const b = s.put('image/jpeg', 'BBBB');
  assert.equal(s.url(a), 'data:image/png;base64,AAAA');
  const c = s.put('image/png', 'CCCC');
  assert.deepEqual([s.url(b), !!s.url(a), !!s.url(c)], [null, true, true], 'the one not used for longest goes first');
  assert.deepEqual(s.fromBlocks([{ type: 'text' }, { type: 'image', source: { type: 'base64', media_type: 'text/html', data: 'x' } }, { type: 'image', source: { type: 'url', url: 'x' } }]), []);
});

test('only picture files on this computer are opened', () => {
  const dir = tmpDir('img');
  write(path.join(dir, 'shots', 'a b.png'), 'x');
  write(path.join(dir, 'notes.txt'), 'x');
  write(path.join(dir, 'empty.png'), '');
  const real = fs.realpathSync.native(path.join(dir, 'shots', 'a b.png'));
  assert.equal(resolveMedia(dir, 'shots/a b.png').path, real);
  assert.equal(resolveMedia(dir, real).mime, 'image/png');
  const slash = String.fromCharCode(92);
  for (const bad of ['notes.txt', 'empty.png', 'missing.png', '', '//server/share/a.png', slash + slash + 'server' + slash + 'a.png', '/' + slash + 'server/a.png', 'https://x.com/a.png', 'file://server/a.png', 'data:image/png;base64,AA']) {
    assert.equal(resolveMedia(dir, bad), null, bad);
  }
});

test('zoom keeps the point under the pointer and never goes below full size', () => {
  const file = path.join(__dirname, '..', 'src', 'renderer', 'viewer.js');
  const V = vm.runInNewContext(fs.readFileSync(file, 'utf8') + ';ImageViewer;', { Pixel: require('../src/renderer/pixel') });
  const v = V.zoomAt({ z: 1, x: 0, y: 0 }, 2, 100, 50);
  assert.deepEqual([v.z, (100 - v.x) / v.z, (50 - v.y) / v.z], [2, 100, 50]);
  assert.deepEqual({ ...V.zoomAt(v, 0.1, 0, 0) }, { z: 1, x: 0, y: 0 });
  assert.equal(V.zoomAt(v, 100, 0, 0).z, 8);
  assert.deepEqual([V.clock(0), V.clock(65.9), V.clock(Infinity), V.clock(NaN)], ['0:00', '1:05', '', '']);
});

test('videos are served in parts, so seeking works', () => {
  const { partOf } = require('../src/core/chat/images');
  assert.deepEqual(partOf(100, null), { status: 200, start: 0, end: 99 });
  assert.deepEqual(partOf(100, 'bytes=10-'), { status: 206, start: 10, end: 99 });
  assert.deepEqual(partOf(100, 'bytes=10-500'), { status: 206, start: 10, end: 99 });
  assert.deepEqual(partOf(100, 'bytes=-20'), { status: 206, start: 80, end: 99 });
  assert.deepEqual(partOf(100, 'bytes=100-'), { status: 416 });
  const dir = tmpDir('vid');
  write(path.join(dir, 'a.MP4'), 'x');
  assert.deepEqual([resolveMedia(dir, 'a.MP4').kind, resolveMedia(dir, 'a.MP4').mime], ['video', 'video/mp4']);
});
