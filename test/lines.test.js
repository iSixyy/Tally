'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { linesWith } = require('../src/core/lines');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-lines-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const save = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
const read = async (file, marks) => { const out = []; for await (const line of linesWith(file, marks)) out.push(line); return out; };

test('only the lines with a mark, whole, whatever size they have', async () => {
  // Longer than what is read at once, with letters of two and four bytes across the cuts.
  const all = Array.from({ length: 400 }, (_, i) => `${i % 3 ? '{"type":"user"' : '{"type":"other"'},"n":${i},"text":"${'año 🐒 '.repeat(i % 7 === 0 ? 9000 : 40)}"}`);
  const wanted = all.filter((l) => l.includes('"type":"user"'));
  const file = save('big.jsonl', all.join('\n') + '\n');
  assert.ok(fs.statSync(file).size > 5e6);
  assert.deepEqual(await read(file, ['"type":"user"', '"type":"assistant"']), wanted);
});

test('line ends of Windows, a last line without one, and nothing to read', async () => {
  assert.deepEqual(await read(save('crlf.txt', 'a x\r\nb\r\n\r\nc x'), ['x']), ['a x', 'c x']);
  assert.deepEqual(await read(save('none.txt', ''), ['x']), []);
  await assert.rejects(read(path.join(dir, 'gone.txt'), ['x']), /ENOENT/);
});

test('a reader that stops early closes the file', async () => {
  const file = save('stop.txt', 'x 1\nx 2\nx 3\n');
  for await (const line of linesWith(file, ['x'])) { assert.equal(line, 'x 1'); break; }
  fs.rmSync(file); // Windows refuses while it is open
  assert.equal(fs.existsSync(file), false);
});
