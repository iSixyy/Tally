'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../src/core/router');

test('suggests the cheapest model that fits, with a reason', () => {
  const s = (text, history) => router.suggest({ text, folder: 'D:/x', history }, router.DEFAULTS);
  assert.equal(s('fix the typo in the README').model, 'haiku');
  assert.equal(s('write a commit message for these changes').model, 'haiku');
  assert.equal(s('Design the architecture for a plugin system with sandboxing').model, 'opus');
  assert.equal(s('There is a race condition when two tabs save at once').model, 'opus');
  assert.equal(s('implement the login form validation and its tests').model, 'sonnet');
  assert.equal(s('x'.repeat(4000)).model, 'opus');
  assert.equal(s('still the same error after your change', 50).model, 'opus');
  assert.ok(s('hello').reason.length > 5);
});

test('is safe with no input and respects the settings', () => {
  assert.deepEqual(Object.keys(router.suggest()).sort(), ['effort', 'model', 'reason']);
  assert.deepEqual([router.suggest({ text: 'fix typo' }).model, router.suggest({ text: 'fix typo' }).effort], ['haiku', null], 'Haiku has no effort setting');
  assert.equal(router.suggest({ text: 'design the architecture of the billing service' }).effort, 'high', 'a hard task gets a higher effort with Opus');
  assert.equal(router.suggest({ text: 'fix typo' }, { ...router.DEFAULTS, enabled: false, defaultModel: 'opus' }).model, 'opus');
  router.setSettings({ defaultModel: 'haiku' });
  assert.equal(router.suggest({ text: 'implement feature X with tests please' }).model, 'sonnet', 'a coding task never drops to Haiku just because it is the default');
  router.setSettings({});
  const clean = router.cleanSettings({ haikuMaxChars: 'abc', opusMinChars: 999999, defaultModel: 'gpt', enabled: 0 });
  assert.equal(clean.haikuMaxChars, router.DEFAULTS.haikuMaxChars);
  assert.equal(clean.opusMinChars, 50000);
  assert.equal(clean.defaultModel, 'sonnet');
  assert.equal(clean.enabled, false);
});

test('asks a local model only when enabled and the rules are unsure', async () => {
  const ollama = { url: 'u', model: 'm', chat: async () => 'hard' };
  const base = { ...router.DEFAULTS, useLocalClassifier: true };
  assert.equal((await router.suggestWithLocal({ text: 'implement caching for the API client' }, base, { ollama })).model, 'opus');
  assert.equal((await router.suggestWithLocal({ text: 'fix typo' }, base, { ollama })).model, 'haiku', 'clear cases skip the local model');
  const broken = { url: 'u', model: 'm', chat: async () => { throw new Error('down'); } };
  assert.equal((await router.suggestWithLocal({ text: 'implement caching for the API client' }, base, { ollama: broken })).model, 'sonnet');
});
