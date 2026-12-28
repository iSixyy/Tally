'use strict';
/* exported Mascots */
// Tally, the first mascot: a ring-tailed lemur that keeps count. The five dark rings of the
// tail are a meter: each one lights up for every 20% used of the limit it is watching.
//
// Drawn from text grids (one character = one art pixel) and shown by <tally-pet>:
//   <tally-pet pose="sit" state="idle" level="42" zoom="2"></tally-pet>
//   pose   sit (whole body) | peek (looks over the edge of what is below it)
//   state  one of STATES
//   level  0 to 100, how full the tail is (empty: no meter)
//   zoom   art pixels per pixel of the interface, 1 by default
//   who    another mascot, added with Mascots.add(id, { name, paint, states, idleLook })
const Mascots = (() => {
  // ---------------------------------------------------------------- Tally: the drawing
  const COLORS = {
    k: '#0f1816', // outline
    g: '#94a2a4', h: '#bcc7c5', // fur and its light
    w: '#f3f5ec', s: '#cad3ca', // face and belly
    b: '#2a3533', r: '#43534f', // eye patches, rings that are off
    a: '#f5b93d', // eyes
    p: '#e9a3a0', // ears, mouth, heart
    c: '#ffe08a', m: '#8a6a4a', i: '#aab6b6', // chalk, wood, iron
    u: '#7fc4e0', y: '#ffd95a', // water and glass, signs
  };
  const RINGS = { calm: '#f5b93d', warn: '#f59a3d', crit: '#f2605a' };

  const HEAD = [
    '..kkk............kkk..',
    '.kwwwk..........kwwwk.',
    '.kwswwkkkkkkkkkkwwswk.',
    '.kwpswggggggggggwspwk.',
    '..kwwgghhhhhhhhggwwk..',
    '..kggggggggggggggggk..',
    '..kggwwwggggggwwwggk..',
    '..kgwbbbwwggwwbbbwgk..',
    '..kwbbbbbbwwbbbbbbwk..',
    '..kwbbbbbbwwbbbbbbwk..',
    '..kwbbbbbbwwbbbbbbwk..',
    '..kwwbbbbwwwwbbbbwwk..',
    '...kwwbbwwkkwwbbwwk...',
    '...kwwwwwkkkkwwwwwk...',
    '....kwwwwwkkwwwwwk....',
    '.....kkwwwwwwwwkk.....',
    '.......kkkkkkkk.......',
  ];
  const EARS_DOWN = [
    '......................',
    '......................',
    '.....kkkkkkkkkkkk.....',
    '.kkkkggggggggggggkkkk.',
    'kwwswgghhhhhhhhggwswwk',
    '.kpwwggggggggggggwwpk.',
    '..kkgwwwggggggwwwgkk..',
  ];
  // Both eyes share a drawing, 6 x 4.
  const EYES = {
    open: ['bbaabb', 'bawkab', 'bakkab', '.baab.'],
    left: ['bbaabb', 'bwkaab', 'bkkaab', '.baab.'],
    right: ['bbaabb', 'baawkb', 'baakkb', '.baab.'],
    up: ['bbwkbb', 'bakkab', 'baaaab', '.baab.'],
    down: ['bbbbbb', 'baaaab', 'bawkab', '.bkkb.'],
    half: ['bbbbbb', 'bbbbbb', 'bakkab', '.baab.'],
    wide: ['baaaab', 'aaaaaa', 'aawkaa', '.aaaa.'],
    shut: ['bbbbbb', 'bbbbbb', 'bhhhhb', '.bbbb.'],
    rest: ['bbbbbb', 'bhbbhb', 'bbhhbb', '.bbbb.'],
    glad: ['bbbbbb', 'bbhhbb', 'bhbbhb', '.bbbb.'],
    dizzy: ['bhbbhb', 'bbhhbb', 'bbhhbb', '.hbbh.'],
  };
  const GRIN = ['kkkk', 'kppk', '.kk.'];
  const BODY = [
    '....kggggggk....',
    '...kggwwwwggk...',
    '..kgggwwwwgggk..',
    '..kggwwwwwwggk..',
    '.kgggwwwwwwgggk.',
    '.kggkwwwwwwkggk.',
    '.kggkwwwwwwkggk.',
    '.kggkwwwwwwkggk.',
    'kgkwwkwwwwkwwkgk',
    'kggkkgwwwwgkkggk',
    'kwwwwkkkkkkwwwwk',
    '.kkkk......kkkk.',
  ];
  // The same body without the arm that is up.
  const BODY_ARM_UP = BODY.map((row, y) => (y === 4 ? '..kgg' + row.slice(5)
    : y > 4 && y < 9 ? '..kgw' + row.slice(5)
    : y === 9 ? '.kggkg' + row.slice(6) : row));
  const ARM_UP = [
    '.kkk........',
    'kwwwk.......',
    'kwwwk.......',
    'kgwgk.......',
    '.kggk.......',
    '.kggk.......',
    '.kgggk......',
    '..kggk......',
    '..kgggk.....',
    '...kgggk....',
    '....kgggkk..',
    '.....kgggggg',
    '......kkgggg',
    '........kggg',
  ];
  const CHEST = ['kggwwwwwwggk', 'kgwwwwwwwwgk', 'kgwwwwwwwwgk', 'kgwwwwwwwwgk'];
  const PAW = ['.kkkk.', 'kggggk', 'kwwwwk', 'kwkwwk'];
  const POST = ['.kkk.', 'kwwwk', 'kwwwk', 'kgwgk', '.kggk', '.kggk', '.kggk', '.kggk', '.kggk', '.kggk', '.kggk', '.kggk', '.kggk', '.kggk'];
  const THINGS = {
    chalk: ['...cc', '..ccc', '.ccc.', 'ccc..', 'cc...'],
    hammer: ['kkkkkkkk', 'kiiiiiik', 'kiiiiiik', 'kkkmmkkk', '..kmmk..', '..kmmk..', '..kmmk..'],
    hit: ['kkkkk...', 'kiiik...', 'kiiikkkk', 'kiiimmmm', 'kiiikkkk', 'kkkkk...'],
    bang: ['kkkk', 'kyyk', 'kyyk', 'kyyk', 'kyyk', 'kkkk', 'kyyk', 'kkkk'],
    drop: ['.u.', 'uwu', 'uuu', '.u.'],
    zed: ['wwww', '..w.', '.w..', 'wwww'],
    dot: ['ww', 'ww'],
    heart: ['pp.pp', 'ppppp', 'ppppp', '.ppp.', '..p..'],
    sandup: ['mmmmmmm', '.uyyyu.', '.uyyyu.', '..uyu..', '..uuu..', '.uuuuu.', '.uuyuu.', 'mmmmmmm'],
    sanddown: ['mmmmmmm', '.uuuuu.', '.uuyuu.', '..uyu..', '..uyu..', '.uuyuu.', '.uyyyu.', 'mmmmmmm'],
  };

  // The tail is a curve with a fixed thickness; the rings are laid along it, so it can sway
  // and still count.
  const THICK = 2.5;
  function curve(points) {
    const out = [];
    const at = (i) => points[Math.max(0, Math.min(points.length - 1, i))];
    let length = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      for (let t = 0; t < 1; t += 0.04) {
        const f = (k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t
          + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
        const p = [f(0), f(1)];
        const last = out[out.length - 1];
        if (last) length += Math.hypot(p[0] - last[0], p[1] - last[1]);
        out.push([p[0], p[1], length]);
      }
    }
    return { points: out, length };
  }
  const SWAY = [0, 1, 2, 1];
  const TAILS = {
    sit: (d) => [[24, 32], [31, 32.4], [36, 28.5], [37, 21], [37 + d * 0.3, 14], [37.4 + d * 0.8, 9.5], [40 + d * 0.5, 7.5 - d * 0.2]],
    peek: (d) => [[35, 31], [35, 22], [35 + d * 0.2, 16], [35.3 + d * 0.7, 10], [38.2 + d * 0.5, 7]],
  };

  const WIDTH = 46;
  const HEIGHT = { sit: 36, peek: 26 };

  /**
   * One picture of Tally: { width, height, pixels }, with a colour or null for each pixel.
   * look: { eyes, grin, earsDown, bob, tail, arm, paws, things, rings, ringColor }
   */
  function paint(look = {}, pose = 'sit') {
    const height = HEIGHT[pose];
    const pixels = new Array(WIDTH * height).fill(null);
    const put = (x, y, c) => {
      if (c !== '.' && x >= 0 && y >= 0 && x < WIDTH && y < height) pixels[y * WIDTH + x] = COLORS[c] || c;
    };
    const grid = (rows, x0, y0) => rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) put(x0 + x, y0 + y, row[x]); });
    const reaching = (rows, x0, y0, bend) => rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) put(x0 + x - (look.arm === 2 && y < bend ? 1 : 0), y0 + y, row[x]);
    });

    const { points, length } = curve(TAILS[pose](SWAY[(look.tail || 0) % 4]));
    for (let y = 0; y < height; y++) {
      for (let x = 20; x < WIDTH; x++) {
        let near = 1e9, along = 0;
        for (const p of points) {
          const d = Math.hypot(p[0] - x - 0.5, p[1] - y - 0.5);
          if (d < near) { near = d; along = p[2] / length; }
        }
        const r = along > 0.95 ? THICK - 0.6 : THICK;
        if (near > r + 1) continue;
        if (near > r) { put(x, y, 'k'); continue; }
        const part = Math.min(10, Math.floor(along * 11)); // light, ring, light, ring... light
        put(x, y, part % 2 === 0 ? 'w' : (part - 1) / 2 < (look.rings || 0) ? look.ringColor || RINGS.calm : 'r');
      }
    }

    const hx = 9, hy = 6 + (look.bob || 0);
    if (pose === 'sit') grid(look.arm ? BODY_ARM_UP : BODY, 12, 22);
    else grid(CHEST, hx + 5, 22);
    grid(look.earsDown ? [...EARS_DOWN, ...HEAD.slice(7)] : HEAD, hx, hy);
    const eyes = EYES[look.eyes || 'open'];
    grid(eyes, hx + 4, hy + 8);
    grid(eyes, hx + 12, hy + 8);
    if (look.grin) grid(GRIN, hx + 9, hy + 13);
    if (pose === 'sit') {
      if (look.arm) reaching(ARM_UP, 4, 13, 7);
    } else {
      const [left, right] = look.paws || [0, 0];
      if (look.arm) reaching(POST, 4, 12, 6);
      else grid(PAW, 6, 22 - left);
      grid(PAW, 27, 22 - right);
    }
    for (const [name, x, y] of look.things || []) grid(THINGS[name], x, y);
    return { width: WIDTH, height, pixels };
  }

  // ---------------------------------------------------------------- Tally: what it does
  // ms: time per frame. still: the frame shown when animations are off. once: state it goes
  // back to by itself. says: for people who can't see the drawing.
  const STATES = {
    idle: { ms: 260, get says() { return tr('resting'); } }, // frames are improvised, see idleLook()
    sleep: { ms: 900, still: 1, get says() { return tr('asleep'); }, frames: [
      { eyes: 'rest', earsDown: true, bob: 3 },
      { eyes: 'rest', earsDown: true, bob: 3, things: [['zed', 30, 5]] },
      { eyes: 'rest', earsDown: true, bob: 2, things: [['zed', 31, 2]] },
      { eyes: 'rest', earsDown: true, bob: 2 }] },
    think: { ms: 420, still: 2, get says() { return tr('thinking'); }, frames: [
      { eyes: 'up', things: [['dot', 5, 9]] },
      { eyes: 'up', things: [['dot', 5, 9], ['dot', 3, 5]] },
      { eyes: 'up', things: [['dot', 5, 9], ['dot', 3, 5], ['dot', 5, 1]] },
      { eyes: 'up' }] },
    write: { ms: 200, still: 0, get says() { return tr('writing'); }, frames: [
      { eyes: 'down', paws: [1, 0], things: [['chalk', 4, 17]] },
      { eyes: 'down', things: [['chalk', 3, 19]] },
      { eyes: 'down', paws: [1, 0], things: [['chalk', 5, 18]] },
      { eyes: 'down', things: [['chalk', 4, 19]] }] },
    look: { ms: 480, still: 0, get says() { return tr('reading'); }, frames: [{ eyes: 'left' }, { eyes: 'left' }, { eyes: 'down' }, { eyes: 'right' }, { eyes: 'right' }, { eyes: 'down' }] },
    tool: { ms: 280, still: 0, get says() { return tr('working'); }, frames: [
      { eyes: 'left', arm: 1, things: [['hammer', 2, 6]] },
      { eyes: 'left', bob: 1, things: [['hit', 0, 20]] }] },
    wait: { ms: 420, still: 0, get says() { return tr('waiting for your answer'); }, frames: [
      { arm: 1, things: [['bang', 18, -1]] },
      { arm: 2, things: [['bang', 18, -2]] }] },
    retry: { ms: 900, still: 0, get says() { return tr('waiting to try again'); }, frames: [
      { eyes: 'half', things: [['sandup', 0, 18]] },
      { eyes: 'half', things: [['sanddown', 0, 18]] }] },
    pack: { ms: 260, still: 1, get says() { return tr('summarizing'); }, frames: [{ eyes: 'shut' }, { eyes: 'shut', bob: 1, paws: [1, 1] }, { eyes: 'shut', bob: 2, paws: [1, 1] }, { eyes: 'shut', bob: 1 }] },
    error: { ms: 700, still: 0, get says() { return tr('dizzy: something failed'); }, frames: [{ eyes: 'dizzy', earsDown: true }, { eyes: 'dizzy', earsDown: true, bob: 1 }] },
    worry: { ms: 380, still: 1, get says() { return tr('worried: a limit is almost reached'); }, frames: [
      { eyes: 'wide', earsDown: true, things: [['drop', 30, 7]] },
      { eyes: 'wide', earsDown: true, things: [['drop', 30, 9]] },
      { eyes: 'wide', earsDown: true, things: [['drop', 30, 11]] },
      { eyes: 'wide', earsDown: true }] },
    done: { ms: 130, still: 0, once: 'idle', get says() { return tr('happy'); }, frames: [
      { eyes: 'glad', grin: true, bob: 1 }, { eyes: 'glad', grin: true, bob: -2 }, { eyes: 'glad', grin: true, bob: -3 }, { eyes: 'glad', grin: true, bob: -1 },
      { eyes: 'glad', grin: true }, { eyes: 'glad', grin: true, bob: -1 }, { eyes: 'glad', grin: true }, { eyes: 'glad', grin: true }, { eyes: 'glad', grin: true }] },
    wave: { ms: 260, still: 0, once: 'idle', get says() { return tr('saying hello'); }, frames: [
      { eyes: 'glad', grin: true, arm: 1 }, { eyes: 'glad', grin: true, arm: 2 }, { eyes: 'glad', grin: true, arm: 1 }, { eyes: 'glad', grin: true, arm: 2 },
      { eyes: 'open', grin: true, arm: 1 }, { eyes: 'open', grin: true, arm: 2 }] },
    pet: { ms: 170, still: 2, once: 'idle', get says() { return tr('happy'); }, frames: [
      { eyes: 'glad', bob: 1 }, { eyes: 'glad', grin: true, things: [['heart', 30, 7]] }, { eyes: 'glad', grin: true, things: [['heart', 31, 4]] },
      { eyes: 'glad', grin: true, things: [['heart', 31, 1]] }, { eyes: 'glad', grin: true }, { eyes: 'glad' }] },
  };

  // Resting: the tail sways, and now and then it blinks or looks around.
  function idleLook(mem) {
    if (!(mem.left > 0)) {
      const dice = Math.random();
      mem.eyes = mem.eyes && mem.eyes !== 'open' ? 'open' : dice < 0.5 ? 'shut' : dice < 0.72 ? 'left' : dice < 0.94 ? 'right' : 'up';
      mem.left = mem.eyes === 'open' ? 6 + Math.floor(Math.random() * 12) : mem.eyes === 'shut' ? 1 : 4;
    }
    mem.left--;
    return { eyes: mem.eyes };
  }

  const pets = {};
  const add = (id, pet) => { pets[id] = pet; };
  add('tally', { name: 'Tally', paint, states: STATES, idleLook });

  /** Lit rings and their colour for a percentage. */
  function rings(level, meter) {
    if (level == null || level === '' || Number.isNaN(Number(level))) return { rings: 0, ringColor: RINGS.calm };
    const p = Math.max(0, Math.min(100, Number(level)));
    const { warning = 75, critical = 90 } = meter || {};
    return { rings: Math.round(p / 20), ringColor: p >= critical ? RINGS.crit : p >= warning ? RINGS.warn : RINGS.calm };
  }

  // ---------------------------------------------------------------- <tally-pet>
  if (typeof HTMLElement !== 'undefined') {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const alive = new Set();
    const drawn = new Map(); // finished frames, shared by every pet on the page
    const rgba = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

    function image(pet, look, pose) {
      const key = pose + JSON.stringify(look);
      if (!drawn.has(key)) {
        if (drawn.size > 400) drawn.clear();
        const { width, height, pixels } = pet.paint(look, pose);
        const data = new ImageData(width, height);
        pixels.forEach((c, i) => { if (c) data.data.set([...rgba(c), 255], i * 4); });
        drawn.set(key, data);
      }
      return drawn.get(key);
    }

    class TallyPet extends HTMLElement {
      static observedAttributes = ['state', 'pose', 'level', 'zoom'];

      connectedCallback() {
        if (!this.canvas) {
          this.canvas = document.createElement('canvas');
          this.replaceChildren(this.canvas);
        }
        this.mem = {};
        alive.add(this);
        this.begin();
      }

      disconnectedCallback() {
        clearTimeout(this.timer);
        alive.delete(this);
      }

      attributeChangedCallback(name, before, now) {
        if (!this.isConnected || !this.canvas || before === now) return;
        if (name === 'state' || name === 'pose') this.begin();
        else this.draw();
      }

      /** Does something once and goes back to what it was doing. */
      play(state) {
        this.extra = state;
        this.begin();
      }

      begin() {
        clearTimeout(this.timer);
        this.frame = 0;
        this.step();
      }

      get pet() { return pets[this.getAttribute('who')] || pets.tally; }

      get doing() {
        const { states } = this.pet;
        const name = this.extra || this.getAttribute('state') || 'idle';
        return states[name] ? name : 'idle';
      }

      step() {
        this.draw();
        if (calm.matches || document.hidden) return;
        const state = this.pet.states[this.doing];
        this.timer = setTimeout(() => {
          this.frame++;
          if (state.frames && this.frame >= state.frames.length) {
            this.frame = 0;
            if (state.once) {
              if (this.extra) this.extra = null;
              else if (this.getAttribute('state') === this.doing) { this.setAttribute('state', state.once); return; }
            }
          }
          this.step();
        }, state.ms);
      }

      draw() {
        const { pet } = this;
        const state = pet.states[this.doing];
        const pose = this.getAttribute('pose') === 'peek' ? 'peek' : 'sit';
        const move = !calm.matches;
        const own = state.frames ? state.frames[move ? this.frame : state.still || 0] : move ? pet.idleLook(this.mem) : {};
        this.sway = move ? (this.sway || 0) + (state.ms > 600 ? 1 : 0.5) : 0;
        const data = image(pet, { ...own, tail: Math.floor(this.sway) % 4, ...rings(this.getAttribute('level')) }, pose);
        const zoom = Number(this.getAttribute('zoom')) || 1;
        if (this.canvas.width !== data.width || this.canvas.height !== data.height || this.zoomed !== zoom) {
          this.canvas.width = data.width;
          this.canvas.height = data.height;
          this.zoomed = zoom;
          this.style.setProperty('--w', data.width * zoom);
          this.style.setProperty('--h', data.height * zoom);
        }
        this.canvas.getContext('2d').putImageData(data, 0, 0);
      }
    }
    customElements.define('tally-pet', TallyPet);

    // Everybody stops while the window is hidden, and goes on when it is back.
    const wake = () => alive.forEach((pet) => { clearTimeout(pet.timer); if (!document.hidden) pet.step(); });
    document.addEventListener('visibilitychange', wake);
    calm.addEventListener('change', wake);
  }

  return { add, pets, rings, paint };
})();

if (typeof module !== 'undefined') module.exports = Mascots;
