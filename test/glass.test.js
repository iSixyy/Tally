'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'glass.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');

// Rules as [selector list, body], comments stripped.
function rules(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) out.push([m[1].trim(), m[2]]);
  return out;
}

test('every class of the design contract is defined', () => {
  const names = ['lg-surface', 'lg-panel', 'lg-card', 'lg-chip', 'lg-btn', 'lg-btn--primary', 'lg-btn--ghost', 'lg-btn--danger',
    'lg-input', 'lg-menu', 'lg-divider', 'lg-scroll', 'lg-glow', 'lg-sheen', 'is-active', 'is-disabled'];
  for (const n of names) assert.match(css, new RegExp(`\\.${n}(?![\\w-])`), `.${n} is defined`);
});

test('backdrop-filter is only used by the few large glass layers', () => {
  const allowed = /^(\.lg-surface|\.lg-panel|\.lg-menu|\.lg-refract)$/;
  for (const [selectors, body] of rules(css)) {
    if (!/backdrop-filter/.test(body)) continue;
    for (const sel of selectors.split(',').map((s) => s.trim())) {
      assert.match(sel, allowed, `${sel} must not use backdrop-filter (it is repeated or small)`);
    }
  }
});

test('blur is never animated and the background respects reduced motion', () => {
  for (const [, body] of rules(css)) {
    const t = body.match(/transition\s*:([^;]+)/);
    if (t) assert.doesNotMatch(t[1], /backdrop-filter|filter|all/, 'no transition on filters or "all"');
  }
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /html\.lg-hidden[^{]*\{[^}]*animation-play-state:\s*paused/);
});

test('the page loads the design system and the refraction filter it references', () => {
  assert.ok(html.indexOf('href="glass.css"') > html.indexOf('href="styles.css"'), 'glass.css after styles.css');
  assert.match(html, /<script src="glass\.js"><\/script>/);
  assert.match(html, /<filter id="lg-refract-filter"/);
  assert.match(css, /url\(#lg-refract-filter\)/);
});
