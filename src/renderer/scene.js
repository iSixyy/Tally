'use strict';
/* exported Scene */
// The savannah at the top of the Overview: a sky that follows the clock, baobabs and grass.
// <tally-scene> draws it as wide as its box. Clouds drift and stars twinkle a pixel at a time.
const Scene = (() => {
  // sky: four tones from the top down to the horizon
  const LIGHT = {
    night: { sky: ['#101c20', '#152528', '#1b3032', '#24403f'], far: '#1a2e2f', near: '#14262a', tree: '#0c1719', ground: '#0f1c1c', grass: '#1d3431', orb: '#eef2e6', rim: '#bcc7c5', stars: 1 },
    dawn: { sky: ['#1f3338', '#35505a', '#7a6a72', '#d99a72'], far: '#4a4f5a', near: '#2f3f45', tree: '#15242a', ground: '#1a2a2a', grass: '#33504a', orb: '#ffd9a0', rim: '#f5b93d', cloud: '#a9868a', stars: 0.3 },
    day: { sky: ['#24575c', '#2f6c70', '#4a8a88', '#86b3a2'], far: '#4b8580', near: '#2f6561', tree: '#173a39', ground: '#1c3d38', grass: '#4a8a62', orb: '#ffe9a8', rim: '#ffd95a', cloud: '#a5cbbd', stars: 0 },
    dusk: { sky: ['#262b40', '#50405a', '#a85c58', '#f0a45a'], far: '#5a4152', near: '#38303f', tree: '#171c26', ground: '#1b2226', grass: '#3a3a3c', orb: '#ffcf7a', rim: '#f5893d', cloud: '#c9736a', stars: 0.35 },
  };
  const period = (h) => (h < 6 || h >= 21 ? 'night' : h < 9 ? 'dawn' : h < 18 ? 'day' : 'dusk');
  // Ordered dithering: where one tone turns into the next.
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

  const BAOBAB = [
    '.......##....###...##.......',
    '..###.####..#####.####.###..',
    '.######.###.####.####.#####.',
    '#######..##########..#######',
    '.###..##..########..##..###.',
    '...##..###.######.###..##...',
    '....###..########..#####....',
    '......##..######..###.......',
    '.......############.........',
    '........##########..........',
    '.........########...........',
    '.........########...........',
    '.........########...........',
    '........#########...........',
    '........##########..........',
    '........##########..........',
    '........##########..........',
    '........##########..........',
    '.......###########..........',
    '.......###########..........',
    '.......############.........',
    '.......############.........',
    '.......############.........',
    '.......############.........',
    '......#############.........',
    '......##############........',
    '.....###############........',
    '....#################.......',
  ];
  const YOUNG = [
    '....##..###..##....',
    '.#####.#####.#####.',
    '####.#######.#####.',
    '.##.##.#####.##.##.',
    '...##.######.###...',
    '.....#########.....',
    '......#######......',
    '......######.......',
    '......######.......',
    '......######.......',
    '......#######......',
    '.....########......',
    '.....########......',
    '.....########......',
    '.....########......',
    '.....#########.....',
    '....##########.....',
    '....###########....',
  ];
  const DISTANT = ['..##.##..', '####.####', '.##.###..', '..####...', '...###...', '...###...', '...###...', '..####...', '..#####..'];
  const CLOUDS = [
    ['....####......', '..########.##.', '.#############'],
    ['..###....', '.######..', '#########'],
  ];

  const hash = (n) => { const v = Math.sin(n * 127.1 + 3.7) * 43758.5453; return v - Math.floor(v); };

  /** Everything that stays still, on a 2d context of w x h art pixels. */
  function paint(ctx, w, h, hour) {
    const name = period(hour);
    const p = LIGHT[name];
    const horizon = h - 9;
    const dot = (x, y, c, dx = 1, dy = 1) => { ctx.fillStyle = c; ctx.fillRect(x, y, dx, dy); };
    for (let y = 0; y < h; y++) {
      const t = Math.min(2.999, (y / horizon) * 3);
      const i = Math.floor(t);
      const mix = (t - i) * 16;
      for (let x = 0; x < w; x++) dot(x, y, p.sky[mix > BAYER[(y % 4) * 4 + (x % 4)] + 0.5 ? i + 1 : i]);
    }
    // The sun or the moon moves from one side to the other, low when it rises and sets.
    const gone = { night: ((hour + 3) % 24) / 9, dawn: (hour - 6) / 3, day: (hour - 9) / 9, dusk: (hour - 18) / 3 }[name];
    const cy = Math.round({ night: 9, dawn: horizon - 6 - gone * 8, day: 11 - Math.sin(gone * Math.PI) * 4, dusk: 13 + gone * (horizon - 15) }[name]);
    const cx = Math.round(w * (0.4 + 0.16 * gone));
    for (let y = -5; y <= 5; y++) {
      for (let x = -5; x <= 5; x++) {
        const d = x * x + y * y;
        if (d > 26 || (name === 'night' && (x - 3) ** 2 + (y + 1) ** 2 < 20)) continue;
        dot(cx + x, cy + y, d > 15 ? p.rim : p.orb);
      }
    }
    for (let x = 0; x < w; x++) {
      const far = Math.round(horizon - 3 - Math.sin(x / 19) * 2 - Math.sin(x / 7.3 + 2) * 1.2);
      dot(x, far, p.far, 1, h - far);
      const near = Math.round(horizon + 0.5 - Math.sin(x / 11 + 4) * 1.6);
      dot(x, near, p.near, 1, h - near);
    }
    const plant = (grid, x0, base, c) => grid.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === '#') dot(x0 + x, base - grid.length + y, c); });
    plant(DISTANT, Math.round(w * 0.36), horizon + 1, p.near);
    plant(DISTANT, Math.round(w * 0.5), horizon, p.near);
    plant(YOUNG, Math.round(w * 0.6), h - 5, p.tree);
    plant(BAOBAB, w - 27, h - 3, p.tree);
    dot(0, h - 5, p.ground, w, 5);
    for (let x = 0; x < w; x++) {
      const v = hash(x + 40);
      if (v > 0.55) dot(x, h - 5, p.grass);
      if (v > 0.86) dot(x, h - 6, p.grass);
      if (hash(x + 400) > 0.9) dot(x, h - 3, p.grass, 2);
    }
  }

  /** What moves, one step at a time. */
  function paintMoving(ctx, w, h, hour, step) {
    const p = LIGHT[period(hour)];
    const horizon = h - 9;
    for (let n = 0; n < w * 0.35 * p.stars; n++) {
      if ((n + step) % 11 === 0) continue; // this one blinks
      ctx.fillStyle = hash(n + 7) > 0.7 ? '#eef2e6' : '#6f8a86';
      ctx.fillRect(Math.floor(hash(n) * w), Math.floor(hash(n + 99) * horizon * 0.62), 1, 1);
    }
    if (!p.cloud) return;
    ctx.fillStyle = p.cloud;
    [[0, 0.3, 5], [1, 0.72, 3], [1, 0.02, 13]].forEach(([shape, at, y], i) => {
      const x0 = Math.floor((at * w + step * (i === 1 ? 0.5 : 0.34)) % (w + 16)) - 15;
      CLOUDS[shape].forEach((row, dy) => { for (let x = 0; x < row.length; x++) if (row[x] === '#') ctx.fillRect(x0 + x, y + dy, 1, 1); });
    });
  }

  if (typeof HTMLElement !== 'undefined') {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const ART = 2; // art pixels of the scene per pixel of the interface

    class TallyScene extends HTMLElement {
      connectedCallback() {
        if (!this.canvas) {
          this.canvas = document.createElement('canvas');
          this.still = document.createElement('canvas');
          this.replaceChildren(this.canvas);
        }
        this.time = 0;
        this.sizes = new ResizeObserver(() => this.fit());
        this.sizes.observe(this);
        this.timer = setInterval(() => { if (!document.hidden) this.tick(); }, 1600);
      }

      disconnectedCallback() {
        this.sizes.disconnect();
        clearInterval(this.timer);
      }

      get hour() {
        const fixed = this.getAttribute('hour');
        if (fixed) return Number(fixed);
        const now = new Date();
        return now.getHours() + now.getMinutes() / 60;
      }

      fit() {
        const unit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--px')) * ART || 4;
        const w = Math.ceil(this.clientWidth / unit);
        const h = Math.round(this.clientHeight / unit);
        if (!w || !h || (w === this.canvas.width && h === this.canvas.height)) return;
        for (const c of [this.canvas, this.still]) { c.width = w; c.height = h; }
        this.canvas.style.width = w * unit + 'px';
        this.canvas.style.height = h * unit + 'px';
        this.painted = null;
        this.draw();
      }

      tick() {
        if (!calm.matches) this.time++;
        this.draw();
      }

      draw() {
        const { width, height } = this.canvas;
        if (!width) return;
        const hour = this.hour;
        const key = Math.floor(hour * 6); // the sky changes every ten minutes
        if (this.painted !== key) {
          this.painted = key;
          paint(this.still.getContext('2d'), width, height, hour);
          this.shown = null;
        }
        if (this.shown === this.time) return;
        this.shown = this.time;
        const ctx = this.canvas.getContext('2d');
        ctx.drawImage(this.still, 0, 0);
        paintMoving(ctx, width, height, hour, this.time);
      }
    }
    customElements.define('tally-scene', TallyScene);
  }

  return { paint, paintMoving, period };
})();

if (typeof module !== 'undefined') module.exports = Scene;
