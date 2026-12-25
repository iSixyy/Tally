'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const codeIndex = require('../src/core/codeIndex');
const reader = require('../resources/code-index-reader');
const mcp = require('../resources/tally-mcp');
const { tmpDir, write } = require('./helpers');

function repo() {
  const dir = tmpDir('idx-repo');
  write(path.join(dir, '.gitignore'), 'logs/\n*.tmp\n!keep.tmp\n/secret-notes.md\n');
  write(path.join(dir, 'src', 'auth.js'), [
    "'use strict';",
    'function parseToken(header) {',
    '  return header.replace(/^Bearer /, "");',
    '}',
    'class SessionStore {',
    '  refreshSession(id) { return id; }',
    '}',
    'module.exports = { parseToken, SessionStore };',
  ].join('\n'));
  write(path.join(dir, 'src', 'billing.py'), 'def charge_customer(amount):\n    return amount * 2\n');
  write(path.join(dir, 'logs', 'today.log'), 'parseToken parseToken');
  write(path.join(dir, 'build.tmp'), 'parseToken');
  write(path.join(dir, 'keep.tmp'), 'kept file');
  write(path.join(dir, 'secret-notes.md'), 'parseToken');
  write(path.join(dir, '.env'), 'API_KEY=parseToken');
  write(path.join(dir, 'node_modules', 'x', 'index.js'), 'parseToken');
  fs.writeFileSync(path.join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
  write(path.join(dir, 'data.bin.txt'), 'abc\u0000def');
  return dir;
}

test('walks files git would keep: honours .gitignore and skips private, binary and vendored files', () => {
  const dir = repo();
  const { files } = codeIndex.walk(dir);
  assert.deepEqual(files.sort(), ['.gitignore', 'data.bin.txt', 'keep.tmp', 'src/auth.js', 'src/billing.py'].sort());
});

test('builds an index with symbols, searches it and reuses unchanged files', async () => {
  const store = tmpDir('idx-store');
  codeIndex.configure({ dir: store });
  const dir = repo();
  const r1 = await codeIndex.build(dir);
  assert.equal(r1.files, 4, 'the binary-content file is skipped');
  const idx = reader.loadIndex(store, dir);
  const auth = idx.files.find((f) => f.path === 'src/auth.js');
  assert.deepEqual(auth.symbols.map((s) => s.name), ['parseToken', 'SessionStore', 'refreshSession']);
  const hits = codeIndex.search(dir, 'parse token header', 3);
  assert.equal(hits[0].file, 'src/auth.js');
  assert.match(hits[0].text, /function parseToken/);
  assert.deepEqual(Object.keys(hits[0]).sort(), ['end', 'file', 'score', 'start', 'text']);
  assert.equal(codeIndex.search(dir, 'charge customer')[0].file, 'src/billing.py');
  const r2 = await codeIndex.build(dir);
  assert.equal(r2.reused, 4);
  assert.equal(codeIndex.status(dir).indexed, true);
  assert.equal(codeIndex.remove(dir), true);
  assert.deepEqual(codeIndex.search(dir, 'parseToken'), []);
});

test('search is safe without data, and building refuses drives and missing folders', async () => {
  codeIndex.configure({ dir: tmpDir('idx-empty') });
  assert.deepEqual(codeIndex.search(tmpDir('not-indexed'), 'anything'), []);
  assert.deepEqual(codeIndex.search('', 'anything'), []);
  await assert.rejects(codeIndex.build(path.parse(process.cwd()).root, { dir: tmpDir('s') }), /not a whole drive/);
  await assert.rejects(codeIndex.build(path.join(tmpDir('s2'), 'missing'), { dir: tmpDir('s3') }), /does not exist/);
});

test('the MCP serves search_code and read_snippet only inside indexed folders and listed files', async () => {
  const userData = tmpDir('mcp-ud');
  const store = path.join(userData, 'code-index');
  codeIndex.configure({ dir: store });
  const dir = repo();
  await codeIndex.build(dir);
  const ctx = { dir: store, cwd: path.join(dir, 'src') };
  const s = mcp.searchCode({ query: 'SessionStore refresh' }, ctx);
  assert.equal(s.results[0].file, 'src/auth.js');
  const snip = mcp.readSnippetTool({ file: 'src/auth.js', start: 2, end: 4 }, ctx);
  assert.equal(snip.text.split('\n').length, 3);
  assert.throws(() => mcp.readSnippetTool({ file: '../outside.txt' }, ctx), /inside the indexed folder/);
  assert.throws(() => mcp.readSnippetTool({ file: '.env' }, ctx), /not in the index/);
  assert.throws(() => mcp.readSnippetTool({ file: 'logs/today.log' }, ctx), /not in the index/);
  assert.throws(() => mcp.searchCode({ query: 'x' }, { dir: store, cwd: tmpDir('elsewhere') }), /not indexed/);
  const big = mcp.readSnippetTool({ file: 'src/auth.js', start: 1, end: 100000 }, ctx);
  assert.ok(big.end - big.start < reader.MAX_SNIPPET_LINES);

  const listed = mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).result.tools.map((t) => t.name);
  assert.ok(listed.includes('search_code') && listed.includes('read_snippet'));
  process.env.TALLY_INTEGRATION = path.join(userData, 'integration.json');
  const call = mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_snippet', arguments: { file: 'src/auth.js', folder: dir } } });
  delete process.env.TALLY_INTEGRATION;
  assert.equal(call.result.isError, undefined);
  assert.match(call.result.content[0].text, /parseToken/);
});
