'use strict';
// Writes the logo files from src/core/logo.js: build/icon.ico (the Windows app and installer),
// build/icon.png (512x512) and build/logo.svg. Run with `node scripts/make-icon.js`.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const logo = require('../src/core/logo');

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

// Minimal PNG encoder (RGBA, no interlace).
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
};
function png(size) {
  const px = logo.render(size);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = size * 4;
  const raw = Buffer.alloc((row + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (row + 1) + 1, y * row, (y + 1) * row);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// An .ico is a directory of images; Windows reads PNG entries since Vista.
function ico(sizes) {
  const images = sizes.map(png);
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  images.forEach((img, i) => {
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = sizes[i] % 256; // 0 means 256
    head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(img.length, at + 8); head.writeUInt32LE(offset, at + 12);
    offset += img.length;
  });
  return Buffer.concat([head, ...images]);
}

const dir = path.join(__dirname, '..', 'build');
fs.mkdirSync(dir, { recursive: true });
for (const [name, data] of [['icon.ico', ico(ICO_SIZES)], ['icon.png', png(512)], ['logo.svg', logo.svg() + '\n']]) {
  fs.writeFileSync(path.join(dir, name), data);
  console.log('wrote', path.join('build', name), data.length, 'bytes');
}
