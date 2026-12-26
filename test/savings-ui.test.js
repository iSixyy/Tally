'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// savings.js is a plain browser script; its markup helpers need no DOM.
const file = path.join(__dirname, '..', 'src', 'renderer', 'savings.js');
const SavingsUI = vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nSavingsUI;');

test('the methods list has six ways, and the local summaries switch offers the other state', () => {
  const off = SavingsUI.methodsHtml({ summarizer: 'claude' });
  assert.equal((off.match(/<li>/g) || []).length, 6);
  assert.match(off, /Ways to save tokens/);
  assert.match(off, /data-sv="local"[^>]*>Use Ollama</);
  assert.match(off, /Claude writes them with Haiku/);

  const on = SavingsUI.methodsHtml({ summarizer: 'ollama' });
  assert.match(on, /data-sv="local"[^>]*>Use Claude</);
  assert.match(on, /If Ollama does not answer, Claude does/);

  // Before the settings arrive the switch is shown as off, never as broken.
  assert.match(SavingsUI.methodsHtml(null), /Use Ollama/);
});

test('each method names what Tally does for it, and none shows an undefined value', () => {
  const html = SavingsUI.methodsHtml({ summarizer: 'claude' });
  assert.doesNotMatch(html, /undefined|NaN/);
  for (const m of SavingsUI.METHODS.filter((x) => x.tally)) {
    assert.ok(html.includes(m.title), m.title);
  }
  assert.match(html, /In Tally: Mode menu → Plan/);
  assert.match(html, /1568 px/);
});
