'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newestClaude } = require('../src/core/chat/cli');
const { fromCli, fromApi, findModel, prettyModel } = require('../src/core/chat/models');

test('the list has one entry per real model, with its full id and supported efforts', () => {
  const list = fromCli([
    { value: 'default', resolvedModel: 'claude-sonnet-5-5', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: ['low'] },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', supportsEffort: true, supportedEffortLevels: ['max', 'low', 'odd'] },
    { value: 'claude-sonnet-5-5', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
    { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', supportsEffort: false },
    { value: '--evil flag', displayName: 'x' }, null,
  ]);
  assert.deepEqual(list.map((m) => [m.id, m.label, m.efforts, m.isDefault]), [
    ['claude-sonnet-5-5', 'Sonnet 5.5', ['low', 'max'], true],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5', [], false],
  ]);
  assert.equal(findModel(list, 'sonnet').id, 'claude-sonnet-5-5');
  assert.equal(findModel(list, 'opus'), null);
  assert.deepEqual(fromCli(undefined), []);
});

test('a default that is not listed by name still shows as its real model', () => {
  const [m] = fromCli([{ value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default' }]);
  assert.deepEqual([m.id, m.label, m.isDefault], ['claude-opus-5-5', 'Opus 5.5', true]);
});

test('API models take names, efforts and output limits from the Models API', () => {
  const yes = { supported: true };
  const no = { supported: false };
  const list = fromApi([
    { id: 'claude-opus-4-6', display_name: 'Claude Opus 4.6', max_tokens: 128000, lifecycle: 'active', capabilities: { effort: { supported: true, low: yes, medium: yes, high: yes, xhigh: null, max: yes } } },
    { id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5', max_tokens: 64000, lifecycle: 'active', capabilities: { effort: { supported: false, low: no, medium: no, high: no, xhigh: no, max: no } } },
    { id: 'claude-old', display_name: 'Old', lifecycle: 'retired', capabilities: null },
  ]);
  assert.deepEqual(list.map((m) => [m.label, m.efforts, m.maxOutput]), [['Opus 4.6', ['low', 'medium', 'high', 'max'], 128000], ['Haiku 4.5', [], 64000]]);
});

test('model ids read as names', () => {
  assert.equal(prettyModel('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.equal(prettyModel('claude-opus-5'), 'Opus 5');
  assert.equal(prettyModel('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(prettyModel('something-else'), 'something-else');
});

test('with several installs the newest Claude Code is used', async () => {
  const v = { a: [2, 1, 330], b: null, c: [2, 1, 358], d: [2, 1, 358] };
  assert.equal(await newestClaude(['a', 'b', 'c', 'd'], async (f) => v[f]), 'c');
  assert.equal(await newestClaude(['b', 'b2'], async () => null), 'b');
  assert.equal(await newestClaude([]), null);
});
