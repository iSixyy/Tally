'use strict';
// The Tally logo: four counted strokes, steel to white, and the fifth that closes the group.
// One geometry (on a 64x64 grid) draws the window icon, build/icon.* and build/logo.svg.

const GRID = 64;
const TILE = '#0C0C0E';
const SLASH = '#FFFFFF';

const REGULAR = {
  tile: { inset: 2, radius: 14 },
  xs: [17.5, 27.2, 36.8, 46.5], top: 17, bottom: 47, width: 5.4,
  slash: [12.5, 42, 51.5, 22], gap: 2,
  shades: ['#85858E', '#A4A4AC', '#C6C6CC', '#E8E8EB'],
};
// Up to 24 px: a bigger mark on a full tile, with strokes that land on whole pixels at 16 px.
const SMALL = {
  tile: { inset: 0, radius: 13 },
  xs: [12, 24, 36, 48], top: 12, bottom: 52, width: 8,
  slash: [7, 44, 57, 20], gap: 3,
  shades: ['#85858E', '#A4A4AC', '#C6C6CC', '#E8E8EB'],
};
const shapeFor = (size) => (size <= 24 ? SMALL : REGULAR);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function toSegment(x, y, [x1, y1, x2, y2]) {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
}

function toTile(x, y, { inset, radius }) {
  const half = GRID / 2 - inset - radius;
  const qx = Math.abs(x - GRID / 2) - half, qy = Math.abs(y - GRID / 2) - half;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/** Straight-alpha RGBA pixels of the logo on its tile. */
function render(size) {
  const s = shapeFor(size);
  const unit = size / GRID;
  const cover = (distance) => Math.min(1, Math.max(0, 0.5 - distance * unit)); // smooth 1 px edge
  const bars = s.xs.map((x, i) => ({ line: [x, s.top, x, s.bottom], color: rgb(s.shades[i]) }));
  const tile = rgb(TILE), slash = rgb(SLASH);
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / unit, y = (py + 0.5) / unit;
      const alpha = cover(toTile(x, y, s.tile));
      if (!alpha) continue;
      let color = tile;
      const paint = (c, a) => { if (a) color = color.map((v, k) => v + (c[k] - v) * a); };
      const fromSlash = toSegment(x, y, s.slash) - s.width / 2;
      const outsideGap = 1 - cover(fromSlash - s.gap);
      for (const bar of bars) paint(bar.color, cover(toSegment(x, y, bar.line) - s.width / 2) * outsideGap);
      paint(slash, cover(fromSlash));
      out.set([...color.map(Math.round), Math.round(alpha * 255)], (py * size + px) * 4);
    }
  }
  return out;
}

/** The logo as SVG. Without the tile it is the bare mark, cropped, for dark surfaces. */
function svg({ tile = true } = {}) {
  const s = REGULAR;
  const line = ([x1, y1, x2, y2], width, color) =>
    `<path d="M${x1} ${y1}L${x2} ${y2}" stroke="${color}" stroke-width="${width}"/>`;
  const { inset, radius } = s.tile;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${tile ? `0 0 ${GRID} ${GRID}` : '8 8 48 48'}" fill="none" stroke-linecap="round">`
    + `<mask id="tally-gap" maskUnits="userSpaceOnUse" x="0" y="0" width="${GRID}" height="${GRID}">`
    + `<path d="M0 0H${GRID}V${GRID}H0z" fill="#fff"/>${line(s.slash, s.width + s.gap * 2, '#000')}</mask>`
    + (tile ? `<rect x="${inset}" y="${inset}" width="${GRID - inset * 2}" height="${GRID - inset * 2}" rx="${radius}" fill="${TILE}"/>` : '')
    + `<g mask="url(#tally-gap)">${s.xs.map((x, i) => line([x, s.top, x, s.bottom], s.width, s.shades[i])).join('')}</g>`
    + `${line(s.slash, s.width, SLASH)}</svg>`;
}

module.exports = { render, svg };
