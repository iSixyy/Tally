'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Library, applyTemplate, preview } = require('../src/core/library');
const { tmpDir, write } = require('./helpers');

test('a new library starts with a sample prompt and template, then saves, edits and deletes', () => {
  const dir = tmpDir('lib');
  const file = path.join(dir, 'library.json');
  const lib = new Library(file);
  const kinds = lib.list().map((i) => i.kind).sort();
  assert.deepEqual(kinds, ['claudemd', 'prompt']);

  const p = lib.save({ kind: 'prompt', title: '  Explain  ', tags: 'Backend, review,review', body: 'Explain this code' });
  assert.equal(p.title, 'Explain');
  assert.deepEqual(p.tags, ['backend', 'review']);
  lib.save({ id: p.id, kind: 'prompt', title: 'Explain simply', tags: [], body: 'Explain like I am new' });

  const again = new Library(file);
  assert.equal(again.get(p.id).title, 'Explain simply');
  assert.equal(again.list()[0].id, p.id, 'most recently changed first');
  assert.equal(again.remove(p.id), true);
  assert.equal(new Library(file).get(p.id), null);
  assert.throws(() => again.save({ body: 'x'.repeat(300 * 1024) }), /too long/);
});

test('a damaged library file is reported, not replaced', () => {
  const dir = tmpDir('lib-bad');
  const file = path.join(dir, 'library.json');
  fs.writeFileSync(file, '{ nope');
  assert.throws(() => new Library(file).list(), /could not be read/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ nope');
});

test('applying a template creates CLAUDE.md, and never overwrites one without a choice', () => {
  const dir = tmpDir('lib-apply');
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const created = applyTemplate(project, '# Rules\n- test first', 'create');
  assert.equal(created.backup, null);
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), '# Rules\n- test first\n');

  assert.throws(() => applyTemplate(project, '# Other', 'create'), /already has a CLAUDE\.md/);
  const appended = applyTemplate(project, '## More\n- lint', 'append');
  assert.ok(fs.existsSync(appended.backup));
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), '# Rules\n- test first\n\n## More\n- lint\n');

  const replaced = applyTemplate(project, '# New', 'replace');
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), '# New\n');
  assert.match(fs.readFileSync(replaced.backup, 'utf8'), /## More/);
  assert.throws(() => applyTemplate(project, '# x', 'delete-everything'), /Choose how/);
});

test('appending keeps the whole existing file even when it is longer than the preview', () => {
  const dir = tmpDir('lib-long');
  const project = path.join(dir, 'p');
  const long = 'x'.repeat(30000);
  write(path.join(project, 'CLAUDE.md'), long);
  assert.equal(preview(project).current.length, 20000);
  applyTemplate(project, 'tail', 'append');
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), long + '\n\ntail\n');
});
