'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GUIDES, guideLinks, runnableCommand, SAFE_CMD } = require('../src/core/setupGuides');
const { DASHBOARDS } = require('../src/core/aitools');
const { PROVIDERS } = require('../src/core/apispend');

test('every AI Hub tool and provider has a setup guide', () => {
  for (const id of [...Object.keys(DASHBOARDS), ...Object.keys(PROVIDERS), 'ollama', 'claudeapi']) {
    const g = GUIDES[id];
    assert.ok(g, `guide for ${id}`);
    assert.ok(g.title && g.steps.length, `title and steps for ${id}`);
    for (const s of g.steps) assert.ok(s.text, `every step of ${id} explains itself`);
  }
});

test('guide links are https only, and runnable commands are plain fixed text', () => {
  for (const url of guideLinks()) assert.match(url, /^https:\/\/[a-z0-9.-]+(\/|$)/i);
  for (const [id, g] of Object.entries(GUIDES)) {
    g.steps.forEach((s, i) => {
      if (s.run) {
        assert.match(s.cmd, SAFE_CMD, `${id} step ${i} has no shell metacharacters`);
        assert.equal(runnableCommand(id, i), s.cmd);
      } else {
        assert.equal(runnableCommand(id, i), null, `${id} step ${i} is not runnable`);
      }
    });
  }
});

test('only known guide steps can be run', () => {
  assert.equal(runnableCommand('gemini', 1), 'npm install -g @google/gemini-cli');
  assert.equal(runnableCommand('gemini', 3), null, 'the API key step is copy-only');
  assert.equal(runnableCommand('cursor', 0), null, 'a step without a command');
  assert.equal(runnableCommand('codex', 99), null);
  assert.equal(runnableCommand('codex', 1.5), null);
  assert.equal(runnableCommand('nope', 0), null);
  assert.equal(runnableCommand('__proto__', 0), null);
  assert.equal(runnableCommand('constructor', 0), null);
  assert.doesNotMatch('npm i x & del /q C:\\', SAFE_CMD);
  assert.doesNotMatch('codex | more', SAFE_CMD);
});

test('Download opens an official page for apps and runs the install step for CLIs', () => {
  const { downloadAction } = require('../src/core/setupGuides');
  assert.deepEqual(downloadAction('cursor'), { type: 'url', url: 'https://cursor.com/download' });
  assert.deepEqual(downloadAction('windsurf'), { type: 'url', url: 'https://windsurf.com/download/editor' });
  assert.deepEqual(downloadAction('ollama'), { type: 'url', url: 'https://ollama.com/download' });
  assert.deepEqual(downloadAction('codex'), { type: 'run', index: 1, cmd: 'npm i -g @openai/codex' });
  assert.deepEqual(downloadAction('gemini'), { type: 'run', index: 1, cmd: 'npm install -g @google/gemini-cli' });
  assert.equal(downloadAction('openai'), null, 'providers have no download');
  assert.equal(downloadAction('__proto__'), null);
  for (const id of ['cursor', 'windsurf', 'ollama']) assert.ok(guideLinks().includes(downloadAction(id).url), `${id} download page is an allowed link`);
});
