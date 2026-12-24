'use strict';
// Draws build/icon.png (512x512): the Tally ring logo (onyx theme) on a dark rounded tile.
// Run with `node scripts/make-icon.js`; electron-builder turns it into the .ico.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 512;
const px = Buffer.alloc(S * S * 4);
const lerp = (a, b, t) => a + (b - a) * t;
const LIGHT = [255, 255, 255];
const SHADE = [118, 118, 126];
const BG = [12, 12, 14];

function cover(x, y, inside) {
  // 4x4 supersampling for smooth edges
  let n = 0;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (inside(x + (i + 0.5) / 4, y + (j + 0.5) / 4)) n++;
  return n / 16;
}

function roundedRect(x, y) {
  const r = 112, m = 16;
  const cx = Math.min(Math.max(x, m + r), S - m - r);
  const cy = Math.min(Math.max(y, m + r), S - m - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= m && x <= S - m && y >= m && y <= S - m;
}

const c = S / 2;
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const tile = cover(x, y, roundedRect);
    if (!tile) continue;
    let col = BG.slice();
    const ring = cover(x, y, (a, b) => { const d = Math.hypot(a - c, b - c); return d <= 176 && d >= 104; });
    if (ring) {
      let ang = Math.atan2(x - c, -(y - c)) / (2 * Math.PI);
      if (ang < 0) ang += 1;
      const t = 0.5 - 0.5 * Math.cos(ang * 2 * Math.PI); // white → steel → white
      const rc = [0, 1, 2].map((k) => lerp(LIGHT[k], SHADE[k], t));
      col = col.map((v, k) => lerp(v, rc[k], ring));
    }
    const dot = cover(x, y, (a, b) => Math.hypot(a - c, b - c) <= 34);
    if (dot) col = col.map((v, k) => lerp(v, LIGHT[k], dot));
    px[i] = Math.round(col[0]); px[i + 1] = Math.round(col[1]); px[i + 2] = Math.round(col[2]);
    px[i + 3] = Math.round(255 * tile);
  }
}

// Minimal PNG encoder (RGBA, no interlace).
const crcTable = Array.from({ length: 256 }, (_, n) => { let k = n; for (let j = 0; j < 8; j++) k = k & 1 ? 0xedb88320 ^ (k >>> 1) : k >>> 1; return k >>> 0; });
const crc = (buf) => { let r = 0xffffffff; for (const b of buf) r = crcTable[(r ^ b) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c32 = Buffer.alloc(4); c32.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c32]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('wrote', out, png.length, 'bytes');
