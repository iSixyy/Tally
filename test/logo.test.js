'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const logo = require('../src/core/logo');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const pixel = (px, size, x, y) => [...px.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

test('render draws the mark on a tile with transparent corners', () => {
  for (const size of [16, 32, 256]) {
    const px = logo.render(size);
    assert.equal(px.length, size * size * 4);
    assert.equal(pixel(px, size, 0, 0)[3], 0, `corner at ${size}`);
    const [r, , , alpha] = pixel(px, size, size / 2, size / 2);
    assert.ok(r > 200 && alpha === 255, `slash at ${size}`);
  }
});

test('strokes land on whole pixels at 16 px', () => {
  const px = logo.render(16);
  const row = Array.from({ length: 16 }, (_, x) => pixel(px, 16, x, 3)[0]);
  // 2 px strokes, 1 px apart
  assert.deepEqual(row.slice(2, 13).map((v) => v > 100), [1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1].map(Boolean));
});

test('the title bar and build/logo.svg match the shared geometry', () => {
  assert.ok(read('src', 'renderer', 'index.html').includes(logo.svg({ tile: false })), 'copy logo.svg({ tile: false }) into index.html');
  assert.equal(read('build', 'logo.svg').trim(), logo.svg(), 'run node scripts/make-icon.js');
});
