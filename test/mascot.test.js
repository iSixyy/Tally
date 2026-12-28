'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pageScript } = require('./helpers');
globalThis.tr = require('../src/core/i18n').tr; // in the page, i18n.js comes first
const Mascots = require('../src/renderer/mascot');

const { petState } = pageScript('chat.js', 'ChatUI');
const { tally } = Mascots.pets;

test('Tally has a drawing for everything it does, sitting and peeking', () => {
  for (const [name, state] of Object.entries(tally.states)) {
    assert.ok(state.ms >= 100, `${name} has a pace`);
    assert.ok(state.says, `${name} is described for people who can't see it`);
    if (state.once) assert.ok(tally.states[state.once], `${name} goes back to a state that exists`);
    if (state.frames) assert.ok(state.frames[state.still || 0], `${name} has a frame to show without animations`);
    for (const look of state.frames || [tally.idleLook({})]) {
      for (const [pose, height] of [['sit', 36], ['peek', 26]]) {
        const { width, height: h, pixels } = tally.paint(look, pose);
        assert.deepEqual([width, h, pixels.length], [46, height, 46 * height]);
        for (const c of pixels) assert.ok(c === null || /^#[0-9a-f]{6}$/.test(c), `${name}/${pose} has a colour that is not one: ${c}`);
        assert.ok(pixels.filter(Boolean).length > 400, `${name}/${pose} is not empty`);
      }
    }
  }
});

test('the tail counts: one ring for every 20%, and it changes colour near the limit', () => {
  assert.deepEqual([0, 9, 10, 42, 55, 70, 90, 100, 150].map((p) => Mascots.rings(p).rings), [0, 0, 1, 2, 3, 4, 5, 5, 5]);
  for (const none of [null, undefined, '', 'x']) assert.equal(Mascots.rings(none).rings, 0);
  const color = (p, meter) => Mascots.rings(p, meter).ringColor;
  assert.equal(new Set([color(10), color(80), color(95)]).size, 3);
  assert.equal(color(60, { warning: 50, critical: 80 }), color(80));
  const lit = (rings) => tally.paint({ rings, ringColor: '#f2605a' }, 'sit').pixels.filter((c) => c === '#f2605a').length;
  const counts = [0, 1, 2, 3, 4, 5].map(lit);
  assert.ok(counts.every((n, i) => (i ? n > counts[i - 1] : n === 0)), `each ring adds to the tail: ${counts}`);
});

test('another mascot can join without touching the first', () => {
  Mascots.add('test', { name: 'Test', paint: tally.paint, states: tally.states, idleLook: tally.idleLook });
  assert.equal(Mascots.pets.test.name, 'Test');
  assert.equal(Mascots.pets.tally, tally);
  delete Mascots.pets.test;
});

test('in the chat it acts out what Claude is doing', () => {
  const does = (o) => petState({ status: null, kind: '', ...o });
  assert.equal(does({}), 'idle');
  assert.equal(does({ compacting: true, streaming: true, waiting: true }), 'pack');
  assert.equal(does({ streaming: true, waiting: true, status: { state: 'tool' } }), 'wait', 'your answer comes first');
  assert.equal(does({ streaming: true }), 'idle');
  for (const [state, pose] of [['thinking', 'think'], ['writing', 'write'], ['compacting', 'pack'], ['retrying', 'retry']]) {
    assert.equal(does({ streaming: true, status: { state } }), pose);
  }
  const using = (kind) => does({ streaming: true, status: { state: 'tool' }, kind });
  assert.deepEqual(['read', 'search', 'web', 'edit', 'bash', 'mcp'].map(using), ['look', 'look', 'look', 'write', 'tool', 'tool']);
  assert.equal(does({ failed: true, tight: true, cold: true }), 'error');
  assert.equal(does({ tight: true, cold: true }), 'worry');
  assert.equal(does({ cold: true }), 'sleep');
});

test('every state the pages ask for exists', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer');
  const asked = new Set();
  for (const f of ['app.js', 'chat.js', 'v12.js', 'v13.js', 'hub.js', 'brain.js']) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const [, s] of text.matchAll(/<tally-pet[^>]*?state="(\w+)"/g)) asked.add(s);
    for (const [, s] of text.matchAll(/(?:petPlays|\.play)\('(\w+)'\)/g)) asked.add(s);
  }
  assert.ok(asked.size >= 5);
  for (const s of asked) assert.ok(tally.states[s], `Tally knows how to "${s}"`);
});
