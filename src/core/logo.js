'use strict';
// The Tally logo: four counted strokes in chalk and the fifth, in yellow, that closes the group.
// It is pixel art, so it has a drawing per grid instead of being resized: 16x16 for most sizes,
// and 20x20 and 24x24 for the Windows sizes that are not a multiple of 16.

const TILE = '#1C2A27';
const EDGE = '#55736A';
const STROKE = '#EEF2E6';
const SLASH = '#FFD95A';
const UNLIT = '#3F5A53'; // a stroke not reached yet, when the logo is used as a meter

// x, w and gap place the strokes; the slash starts at column `from`, row `low`, and climbs one
// row every two columns.
const DRAWINGS = [
  { n: 16, x: 2, w: 2, gap: 1, top: 3, bottom: 12, from: 1, cols: 14, low: 11, thick: 2, corner: 1 },
  { n: 20, x: 3, w: 2, gap: 2, top: 3, bottom: 16, from: 1, cols: 18, low: 14, thick: 2, corner: 1 },
  { n: 24, x: 3, w: 3, gap: 2, top: 4, bottom: 19, from: 1, cols: 22, low: 18, thick: 3, corner: 2 },
];
const drawingFor = (size) => DRAWINGS.find((d) => size % d.n === 0) || DRAWINGS[0];

// Colour of a cell of the mark, or null. As a meter ({ pct, color }) each stroke is 20%: the
// upright ones fill from the bottom, the slash from the left.
function mark(d, x, y, meter) {
  const lit = (stroke, at, length) => at < Math.round(Math.min(1, Math.max(0, meter.pct / 20 - stroke)) * length);
  const paint = (normal, ...where) => (!meter ? normal : lit(...where) ? meter.color : UNLIT);
  const col = x - d.from;
  if (col >= 0 && col < d.cols) {
    const low = d.low - Math.floor(col / 2);
    if (y <= low && y > low - d.thick) return paint(SLASH, 4, col, d.cols);
    if (y === low + 1 || y === low - d.thick) return null; // keeps the slash apart from the strokes
  }
  const k = x - d.x;
  const inStroke = k >= 0 && k < d.w * 4 + d.gap * 3 && k % (d.w + d.gap) < d.w;
  if (!inStroke || y < d.top || y > d.bottom) return null;
  return paint(STROKE, Math.floor(k / (d.w + d.gap)), d.bottom - y, d.bottom - d.top + 1);
}

// Colour of a cell of the tile, or null outside its cut corners.
function tileAt({ n, corner }, x, y) {
  const dx = Math.min(x, n - 1 - x), dy = Math.min(y, n - 1 - y);
  if (dx < corner && dy < corner) return null;
  return dx === 0 || dy === 0 || (dx <= corner && dy <= corner) ? EDGE : TILE;
}

const cell = (d, x, y, tile, meter) => mark(d, x, y, meter) || (tile ? tileAt(d, x, y) : null);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Straight-alpha RGBA pixels of the logo on its tile. With a meter, it counts a percentage. */
function render(size, meter = null) {
  const d = drawingFor(size);
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const color = cell(d, Math.floor((px * d.n) / size), Math.floor((py * d.n) / size), true, meter);
      if (color) out.set([...rgb(color), 255], (py * size + px) * 4);
    }
  }
  return out;
}

/** The logo as SVG. Without the tile it is the bare mark, cropped, for dark surfaces. */
function svg({ tile = true } = {}) {
  const [d] = DRAWINGS;
  const paths = new Map();
  for (let y = 0; y < d.n; y++) {
    for (let x = 0; x < d.n; x++) {
      const color = cell(d, x, y, tile);
      if (!color) continue;
      let run = 1;
      while (x + run < d.n && cell(d, x + run, y, tile) === color) run++;
      paths.set(color, (paths.get(color) || '') + `M${x} ${y}h${run}v1h-${run}z`);
      x += run - 1;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${tile ? '0 0 16 16' : '1 1 14 14'}" shape-rendering="crispEdges">`
    + [...paths].map(([color, path]) => `<path fill="${color}" d="${path}"/>`).join('') + '</svg>';
}

module.exports = { render, svg };
