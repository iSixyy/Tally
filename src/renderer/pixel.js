'use strict';
/* exported Pixel */
// The pixel grid of the interface: how big one "art pixel" is on this display, the icons and
// the meters. Everything is drawn from text grids, so there are no image files to keep.
// Loaded first; in Node (tests, main process) it only offers the drawing functions.
const Pixel = (() => {
  // ---------------------------------------------------------------- icons
  // One character is one art pixel. '#' is drawn, anything else is empty.
  const GRIDS = {
    chat: ['.#######.', '#.......#', '#.......#', '#.#.#.#.#', '#.......#', '#.......#', '.#######.', '..##.....', '..#......'],
    overview: ['####.####', '#..#.#..#', '#..#.#..#', '####.####', '.........', '####.####', '#..#.#..#', '#..#.#..#', '####.####'],
    sessions: ['########.', '#.#..#.##', '#.#..#..#', '#.####..#', '#.......#', '#.#####.#', '#.#...#.#', '#.#...#.#', '#########'],
    library: ['.########', '#.......#', '#.#####.#', '#.......#', '#.####..#', '#.......#', '#########', '#.......#', '.########'],
    robot: ['....#....', '.#######.', '.#.....#.', '##.#.#.##', '##.....##', '.#.###.#.', '.#.....#.', '.#######.', '..#...#..'],
    activity: ['......##.', '......##.', '...##.##.', '...##.##.', '##.##.##.', '##.##.##.', '##.##.##.', '.........', '#########'],
    settings: ['...###...', '.#.###.#.', '..#####..', '###...###', '###...###', '###...###', '..#####..', '.#.###.#.', '...###...'],
    terminal: ['#########', '#.......#', '#.#.....#', '#..#....#', '#.#.....#', '#...###.#', '#.......#', '#########'],
    refresh: ['..####..#', '.#....#.#', '#......##', '#....####', '.........', '####....#', '##......#', '#.#....#.', '#..####..'],
    folder: ['.###.....', '#...####.', '#.......#', '#########', '#.......#', '#.......#', '#.......#', '#########'],
    key: ['.###.....', '#...#....', '#...#####', '#...#.#.#', '.###..#.#'],
    alert: ['....#....', '...###...', '...#.#...', '..##.##..', '..##.##..', '.###.###.', '.#######.', '####.####', '#########'],
    back: ['...#', '..#.', '.#..', '#...', '.#..', '..#.', '...#'],
    next: ['#...', '.#..', '..#.', '...#', '..#.', '.#..', '#...'],
    down: ['#.....#', '.#...#.', '..#.#..', '...#...'],
    up: ['...#...', '..#.#..', '.#...#.', '#.....#'],
    user: ['..###..', '.#...#.', '.#...#.', '.#...#.', '..###..', '.......', '.#####.', '#.....#', '#.....#'],
    bolt: ['....##.', '...##..', '..##...', '.#####.', '...##..', '..##...', '.##....', '.#.....'],
    gauge: ['..#####..', '.#.....#.', '#.....#.#', '#....#..#', '#...#...#', '#.......#', '.##...##.'],
    cal: ['.#.....#.', '#########', '#.......#', '#########', '#.#.#.#.#', '#.......#', '#.#.#.#.#', '#.......#', '#########'],
    plus: ['...#...', '...#...', '...#...', '#######', '...#...', '...#...', '...#...'],
    minus: ['#######'],
    x: ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'],
    maximize: ['#######', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '#######'],
    pin: ['..#####..', '...###...', '...###...', '..#####..', '.#######.', '....#....', '....#....', '....#....'],
    import: ['....#....', '....#....', '....#....', '.#..#..#.', '..#.#.#..', '...###...', '#...#...#', '#.......#', '#########'],
    export: ['....#....', '...###...', '..#.#.#..', '.#..#..#.', '....#....', '....#....', '#...#...#', '#.......#', '#########'],
    edit: ['......##.', '.....#..#', '....#..#.', '...#..#..', '..#..#...', '.#..#....', '#..#.....', '#.#......', '##.......'],
    copy: ['######...', '#....#...', '#..######', '#..#....#', '#..#....#', '####....#', '...#....#', '...######'],
    search: ['..###....', '.#...#...', '#.....#..', '#.....#..', '#.....#..', '.#...##..', '..###.##.', '.......##', '........#'],
    send: ['...##...', '..####..', '.######.', '###..###', '...##...', '...##...', '...##...', '...##...'],
    stop: ['#######', '#######', '#######', '#######', '#######', '#######', '#######'],
    agents: ['...###...', '...###...', '...###...', '....#....', '.#######.', '.#.....#.', '###...###', '###...###', '###...###'],
    fold: ['#########', '#..#....#', '#..#..#.#', '#..#.#..#', '#..#..#.#', '#..#....#', '#########'],
    arrowdown: ['....#....', '....#....', '....#....', '....#....', '.#..#..#.', '..#.#.#..', '...###...', '....#....'],
    memory: ['.#.#.#.#.', '#########', '.#.....#.', '##.###.##', '.#.###.#.', '##.###.##', '.#.....#.', '#########', '.#.#.#.#.'],
    compact: ['#.......#', '##.....##', '###...###', '####.####', '###...###', '##.....##', '#.......#'],
    shield: ['#########', '#...#####', '#...#####', '#...#####', '#...#####', '#...#####', '.#..####.', '..#.###..', '...###...'],
    bulb: ['..#####..', '.#.....#.', '.#.....#.', '.#..#..#.', '..#.#.#..', '...###...', '.........', '...###...', '....#....'],
    branch: ['##....##.', '##....##.', '.#....#..', '.#....#..', '.#...#...', '.####....', '.#.......', '##.......', '##.......'],
    answers: ['#########', '.........', '######...', '.........', '########.', '.........', '#####....'],
    file: ['######...', '#....##..', '#....###.', '#......#.', '#.####.#.', '#......#.', '#.####.#.', '#......#.', '########.'],
    eye: ['..#####..', '.#.....#.', '#..###..#', '#..#.#..#', '#..###..#', '.#.....#.', '..#####..'],
    prompt: ['##.......', '.##......', '..##.....', '.##......', '##.......', '.........', '....#####'],
    globe: ['..#####..', '.#.#.#.#.', '#..#.#..#', '#########', '#..#.#..#', '#########', '#..#.#..#', '.#.#.#.#.', '..#####..'],
    check: ['.......##', '......##.', '#....##..', '##..##...', '.####....', '..##.....'],
    list: ['##.######', '##.######', '.........', '##.######', '##.######', '.........', '##.######', '##.######'],
    clip: ['..#####..', '.#.....#.', '.#.###.#.', '.#.#.#.#.', '.#.#.#.#.', '.#.#.#.#.', '.#.#.#...', '.#...#...', '..###....'],
    image: ['#########', '#.......#', '#.##....#', '#.##..#.#', '#....####', '#...#####', '#########'],
    external: ['....#####', '.......##', '####..#.#', '#....#..#', '#...#....', '#......#.', '#......#.', '########.'],
    trash: ['...###...', '#########', '.#.....#.', '.#.#.#.#.', '.#.#.#.#.', '.#.#.#.#.', '.#.....#.', '.#######.'],
    clock: ['..#####..', '.#..#..#.', '#...#...#', '#...#...#', '#...###.#', '#.......#', '.#.....#.', '..#####..'],
    play: ['##.....', '####...', '######.', '#######', '######.', '####...', '##.....'],
    hammer: ['.#######.', '#########', '#########', '.#######.', '....#....', '....#....', '....#....', '....#....', '....#....'],
    plug: ['..#...#..', '..#...#..', '.#######.', '.#.....#.', '.#.....#.', '..#...#..', '...###...', '....#....', '....#....'],
    heart: ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'],
    cursor: ['#...', '##..', '###.', '####', '###.', '##..', '#...'],
    phone: ['.#####.', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '.#####.', '.##.##.', '.#####.'],
    swap: ['..#......', '.##......', '#######..', '.##......', '..#...#..', '......##.', '..#######', '......##.', '......#..'],
    zoom: ['..###....', '.#...#...', '#..#..#..', '#.###.#..', '#..#..#..', '.#...##..', '..###.##.', '.......##', '........#'],
    unzoom: ['..###....', '.#...#...', '#.....#..', '#.###.#..', '#.....#..', '.#...##..', '..###.##.', '.......##', '........#'],
  };

  // Runs of drawn pixels as one SVG path, so an icon is a single element.
  function path(grid, dx = 0, dy = 0) {
    let d = '';
    grid.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] !== '#') continue;
        let n = 1;
        while (row[x + n] === '#') n++;
        d += `M${x + dx} ${y + dy}h${n}v1h-${n}z`;
        x += n - 1;
      }
    });
    return d;
  }

  const made = new Map();
  /** An icon as inline SVG, sized in art pixels (see .pi in pixel.css). */
  function icon(name) {
    if (!made.has(name)) {
      const grid = GRIDS[name];
      if (!grid) throw new Error('No pixel icon called ' + name);
      const w = Math.max(...grid.map((r) => r.length));
      made.set(name, `<svg class="pi" viewBox="0 0 ${w} ${grid.length}" style="--w:${w};--h:${grid.length}" aria-hidden="true"><path d="${path(grid)}"/></svg>`);
    }
    return made.get(name);
  }

  // ---------------------------------------------------------------- tally meter
  // A percentage counted in strokes: groups of five, four upright and one across. With four
  // groups each stroke is 5%; with one group, 20%. The last stroke is drawn only as far as
  // the value goes, and the number always sits next to the meter.
  const UP = 13; // height of a group
  const WIDE = 16;
  const GAP = 3;
  const slashAt = (x) => Math.round(9 - (x * 6) / (WIDE - 1)); // top edge of the slash at column x

  function strokes(groups) {
    const list = [];
    for (let g = 0; g < groups; g++) {
      const left = g * (WIDE + GAP);
      for (let i = 0; i < 4; i++) list.push({ x: left + 1 + i * 4 });
      list.push({ slash: true, x: left });
    }
    return list;
  }
  const bar = (x, y, w, h) => `M${x} ${y}h${w}v${h}h-${w}z`;
  function slash(left, cols, grow = 0) {
    let d = '';
    for (let x = 0; x < cols; x++) d += bar(left + x, slashAt(x) - grow, 1, 2 + grow * 2);
    return d;
  }

  /** p: 0 to 100 or null. The colour comes from CSS (--c on the element or above it). */
  function tally(p, { groups = 4, label = '' } = {}) {
    const v = p == null ? 0 : Math.min(100, Math.max(0, p));
    const all = strokes(groups);
    const on = (v / 100) * all.length;
    let base = '', lit = '', gaps = '', crossBase = '', crossLit = '';
    all.forEach((s, i) => {
      const part = Math.min(1, Math.max(0, on - i));
      if (s.slash) {
        gaps += slash(s.x, WIDE, 1);
        crossBase += slash(s.x, WIDE);
        const cols = Math.round(part * WIDE);
        if (cols) crossLit += slash(s.x, cols);
        return;
      }
      base += bar(s.x, 0, 2, UP);
      const h = part ? Math.max(1, Math.round(part * UP)) : 0;
      if (h) lit += bar(s.x, UP - h, 2, h);
    });
    const w = groups * WIDE + (groups - 1) * GAP;
    return `<svg class="tm" viewBox="0 0 ${w} ${UP}" style="--w:${w};--h:${UP};--v:${v}%" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>`
      + `<path class="tm-off" d="${base}"/><path class="tm-on" d="${lit}"/><path class="tm-gap" d="${gaps}"/>`
      + `<path class="tm-off" d="${crossBase}"/><path class="tm-on" d="${crossLit}"/></svg>`;
  }

  /** A group of five that counts itself again and again: Tally's "working" sign. */
  function counting() {
    const [a, b, c, d] = [0, 1, 2, 3].map((i) => `<path style="--i:${i}" d="${bar(i * 2, 0, 1, 7)}"/>`);
    let cross = '';
    for (let x = 0; x < 9; x++) cross += bar(x - 1, Math.round(5 - x * 0.5), 1, 1);
    return `<svg class="tc" viewBox="-1 0 9 7" style="--w:9;--h:7" aria-hidden="true">${a}${b}${c}${d}<path class="tc-x" style="--i:4" d="${cross}"/></svg>`;
  }

  // ---------------------------------------------------------------- display
  // An art pixel is 2 CSS pixels, corrected so it always covers whole pixels of the screen
  // (Windows at 125% or 175% would blur it otherwise).
  function pixelSize(ratio, size = 2) {
    const d = ratio > 0 ? ratio : 1;
    return Math.max(1, Math.round(size * d)) / d;
  }

  // The grid as styles: the one of this screen now, and the ones its zoom steps will need. The
  // browser then changes the zoom and the grid together. Set from a script, the grid came after
  // the zoom, and the whole page was worked out twice for each step.
  const ZOOM = Math.sqrt(1.2); // from one step of Ctrl and + to the next
  const near = (a, b) => Math.abs(a / b - 1) < 1e-4;
  function gridRules(ratio) {
    // A hair over: a size a hair under a whole pixel would lose that pixel.
    const grid = (d) => `:root { --px: ${pixelSize(d) * (1 + 1e-6)}px; --px-s: ${pixelSize(d, 1) * (1 + 1e-6)}px; }`;
    const steps = Array.from({ length: 41 }, (_, i) => ratio * ZOOM ** (i - 20)).filter((d) => d > 0.2 && d < 12);
    return { steps, css: [grid(ratio), ...steps.map((d) => `@media (min-resolution: ${d * (1 - 1e-4)}dppx) and (max-resolution: ${d * (1 + 1e-4)}dppx) { ${grid(d)} }`)].join('\n') };
  }

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    const sheet = document.head.appendChild(document.createElement('style'));
    let steps = [];
    const fit = () => {
      const ratio = window.devicePixelRatio;
      if (!steps.some((d) => near(d, ratio))) {
        const g = gridRules(ratio);
        steps = g.steps;
        sheet.textContent = g.css;
      }
      // Asks again when the zoom changes or the window moves to a screen with another scale.
      window.matchMedia(`(resolution: ${ratio}dppx)`).addEventListener('change', fit, { once: true });
    };
    fit();
    // Nothing moves while the window is hidden (tray or minimized).
    const sync = () => root.classList.toggle('px-hidden', document.hidden);
    document.addEventListener('visibilitychange', sync);
    sync();
    // Icons written in index.html as <i data-icon="name"></i>.
    document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
  }

  return { icon, tally, counting, pixelSize, gridRules, GRIDS };
})();

if (typeof module !== 'undefined') module.exports = Pixel;
