'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Pixel = require('../src/renderer/pixel');
const Scene = require('../src/renderer/scene');

const DIR = path.join(__dirname, '..', 'src', 'renderer');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const files = (ext) => fs.readdirSync(DIR).filter((f) => f.endsWith(ext) && f !== 'chatMock.js');
const css = read('pixel.css');
const html = read('index.html');

// Rules as [selector list, body], comments stripped.
function rules(text) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text.replace(/\/\*[\s\S]*?\*\//g, '')))) out.push([m[1].trim(), m[2]]);
  return out;
}

test('every class of the design contract is defined', () => {
  const names = ['px-surface', 'px-panel', 'px-card', 'px-chip', 'px-btn', 'px-btn--primary', 'px-btn--ghost', 'px-btn--danger',
    'px-input', 'px-menu', 'px-divider', 'px-scroll', 'is-active', 'is-disabled'];
  for (const n of names) assert.match(css, new RegExp(`\\.${n}(?![\\w-])`), `.${n} is defined`);
});

test('nothing blurs: no filters, no soft shadows', () => {
  for (const f of files('.css')) {
    for (const [selector, body] of rules(read(f))) {
      assert.doesNotMatch(body, /blur\(|backdrop-filter/, `${f}: ${selector}`);
      for (const [, shadow] of body.matchAll(/box-shadow\s*:([^;]+)/g)) {
        // Offsets and blur, in order: the third length has to be 0.
        const flat = shadow.replace(/calc\([^()]*(\([^()]*\)[^()]*)*\)|var\([^)]*\)/g, 'L').replace(/#\w+|rgba?\([^)]*\)|inset|none/g, '');
        for (const part of flat.split(',')) assert.ok(/^\s*$|^\s*\S+\s+\S+(\s+0(\s+\S+)?)?(\s+L)*\s*$/.test(part), `${f}: ${selector} has a soft shadow: ${shadow}`);
      }
    }
  }
});

test('motion goes in steps and respects the system and a hidden window', () => {
  for (const f of files('.css')) {
    for (const [selector, body] of rules(read(f))) {
      for (const [, value] of body.matchAll(/(?:^|[;\s])transition\s*:([^;]+)/g)) {
        for (const part of value.split(/,(?![^(]*\))/)) {
          if (/none|visibility/.test(part)) continue;
          assert.match(part, /steps\(/, `${f}: ${selector} moves smoothly: ${part.trim()}`);
        }
      }
    }
  }
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /html\.px-hidden[^{]*\{[^}]*animation-play-state:\s*paused/);
});

test('the page loads the kit before what is built with it', () => {
  assert.ok(html.indexOf('href="pixel.css"') > html.indexOf('href="styles.css"'), 'pixel.css after the tokens');
  const order = ['pixel.js', 'mascot.js', 'scene.js', 'app.js', 'chat.js'].map((f) => html.indexOf(`<script src="${f}">`));
  assert.ok(order.every((at, i) => at > (i ? order[i - 1] : 0)), 'pixel, mascot, scene, app, chat');
  for (const [, file] of html.matchAll(/(?:src|href)="([^":]+\.(?:js|css))"/g)) assert.ok(fs.existsSync(path.join(DIR, file)), file);
});

test('the fonts travel with the app, with their licences', () => {
  const urls = [...read('styles.css').matchAll(/url\(["']?(fonts\/[^"')]+)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 2);
  for (const u of urls) assert.ok(fs.existsSync(path.join(DIR, u)), u);
  assert.deepEqual(fs.readdirSync(path.join(DIR, 'fonts')).filter((f) => f.startsWith('OFL')).length, 2);
});

test('icons are drawn from clean grids', () => {
  for (const [name, grid] of Object.entries(Pixel.GRIDS)) {
    assert.ok(grid.length <= 9, `${name} is at most 9 rows`);
    for (const row of grid) {
      assert.match(row, /^[.#]+$/, `${name} only has . and #`);
      assert.equal(row.length, grid[0].length, `${name} has rows of the same width`);
    }
  }
  assert.match(Pixel.icon('plus'), /^<svg class="pi" viewBox="0 0 7 7" style="--w:7;--h:7" aria-hidden="true"><path d="M3 0h1v1h-1z/);
  assert.throws(() => Pixel.icon('nope'), /No pixel icon/);
});

test('every icon the pages ask for exists', () => {
  const asked = new Set([...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/data-icon="([^"]+)"/g)].map((m) => m[1]));
  for (const f of files('.js')) for (const [, name] of read(f).matchAll(/\bICONS\.(\w+)/g)) asked.add(name);
  for (const f of files('.js')) for (const [, name] of read(f).matchAll(/Pixel\.icon\('(\w+)'\)/g)) asked.add(name);
  assert.ok(asked.size > 25);
  for (const name of asked) assert.ok(Pixel.GRIDS[name], `there is an icon called ${name}`);
});

// How much of the meter is lit, by area.
function lit(p, groups) {
  const svg = Pixel.tally(p, { groups });
  const area = (d) => [...d.matchAll(/h(\d+)v(\d+)/g)].reduce((s, m) => s + m[1] * m[2], 0);
  const paths = (cls) => [...svg.matchAll(new RegExp(`class="${cls}" d="([^"]*)"`, 'g'))].reduce((s, m) => s + area(m[1]), 0);
  return paths('tm-on') / paths('tm-off');
}

test('the tally meter lights what the number says, and never goes out of its frame', () => {
  for (const groups of [1, 4]) {
    assert.equal(lit(0, groups), 0);
    assert.equal(lit(null, groups), 0);
    assert.equal(lit(100, groups), 1);
    assert.equal(lit(140, groups), 1);
    let last = 0;
    for (let p = 0; p <= 100; p += 5) {
      const now = lit(p, groups);
      assert.ok(now >= last && Math.abs(now - p / 100) < 0.06, `${p}% in ${groups} groups lights ${now}`);
      last = now;
    }
  }
  assert.ok(lit(1, 1) > 0, 'one percent already shows');
  assert.match(Pixel.tally(42, { label: 'Session: 42% used' }), /role="img" aria-label="Session: 42% used"/);
  assert.match(Pixel.tally(42), /aria-hidden="true"/);
});

test('an art pixel always covers whole pixels of the screen', () => {
  for (const ratio of [1, 1.25, 1.5, 1.75, 2, 2.25, 3]) {
    for (const size of [1, 2]) {
      const px = Pixel.pixelSize(ratio, size) * ratio;
      assert.ok(Math.abs(px - Math.round(px)) < 1e-9 && px >= 1, `${size} at ${ratio}`);
    }
  }
  assert.equal(Pixel.pixelSize(1), 2);
  assert.equal(Pixel.pixelSize(0), 2, 'copes with an unknown screen');
});

test('each zoom step has its grid ready, also in whole pixels', () => {
  const range = /min-resolution: ([\d.]+)dppx\) and \(max-resolution: ([\d.]+)dppx\) { :root { --px: ([\d.]+)px; --px-s: ([\d.]+)px/g;
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 3]) {
    const steps = [...Pixel.gridRules(scale).css.matchAll(range)].map((m) => m.slice(1).map(Number));
    for (let level = -3; level <= 5; level += 0.5) {
      const ratio = Math.fround(scale * 1.2 ** level); // what the page reads after Ctrl and + or -
      const on = steps.filter(([from, to]) => ratio >= from && ratio <= to);
      assert.equal(on.length, 1, `one grid for ${scale} at level ${level}`);
      for (const px of on[0].slice(2)) {
        const real = px * ratio;
        assert.ok(real >= Math.round(real) && real - Math.round(real) < 0.001, `${real} at ${ratio}`);
      }
    }
  }
});

test('a letter that Claude writes does not make the page check :has()', () => {
  // A broad :has() (`*`, `:not()`, a bare `:focus-visible`) is checked for every element that
  // comes or goes, and one on the rows lays them all out again.
  for (const f of files('.css')) {
    for (const [selectors] of rules(read(f))) {
      assert.doesNotMatch(selectors, /\.(?:cp-msgs|cm-row|cr-msg|cr-tool|cr-gallery)[\w.-]*:has\(/, `${f}: a class set by the page instead`);
      for (const [, inside] of selectors.matchAll(/:has\(((?:[^()]|\([^()]*\))*)\)/g)) {
        for (const part of inside.split(',')) assert.match(part.trim(), /^[>+~]?\s*(?:\.[\w-]+|[a-z]+)(?::[\w-]+)?$/, `${f}: ${selectors}`);
      }
    }
  }
});

test('the account colours are the same in the app and in the page, and readable', () => {
  const list = (text) => /const PALETTE = \[([^\]]+)\]/.exec(text)[1].match(/#\w{6}/g);
  const page = list(read('app.js'));
  assert.deepEqual(list(fs.readFileSync(path.join(DIR, '..', 'core', 'store.js'), 'utf8')), page);
  assert.equal(new Set(page).size, 8);
  const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const token = (name) => new RegExp(`--${name}: (#\\w{6})`).exec(read('styles.css'))[1];
  for (const c of page) assert.ok(contrast(c, token('panel')) >= 3, `${c} stands out from the panels`);
  // Text that has to be read, on every surface it is written on.
  for (const surface of ['ink', 'bg', 'well', 'panel', 'raise']) {
    for (const text of ['text', 'text-2']) assert.ok(contrast(token(text), token(surface)) >= 4.5, `${text} on ${surface}`);
  }
  for (const surface of ['ink', 'bg', 'well', 'panel']) assert.ok(contrast(token('text-3'), token(surface)) >= 4.5, `text-3 on ${surface}`);
});

test('the savannah follows the clock and draws inside its frame', () => {
  assert.deepEqual([3, 7, 12, 19, 22].map(Scene.period), ['night', 'dawn', 'day', 'dusk', 'night']);
  for (const hour of [0, 6, 8.9, 12, 18, 20.9, 23]) {
    let count = 0;
    const ctx = { set fillStyle(c) { assert.match(c, /^#[0-9a-f]{6}$/i); }, fillRect(x, y, w, h) { count++; assert.ok([x, y, w, h].every(Number.isFinite), `at ${hour}`); } };
    Scene.paint(ctx, 200, 37, hour);
    Scene.paintMoving(ctx, 200, 37, hour, 5);
    assert.ok(count > 200 * 37, 'the whole sky is painted');
  }
});
