'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const memory = require('../src/core/memory');
const { tmpDir, write } = require('./helpers');

function project() {
  const dir = tmpDir('mem-proj');
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', description: 'A demo app', scripts: { test: 'node --test', start: 'electron .' }, dependencies: { electron: '1' } }));
  write(path.join(dir, 'CLAUDE.md'), '# Rules\n- Use tabs\n- Never touch prod');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'node_modules'));
  return dir;
}

test('seeds a memory from the project files and serves it for prompts', () => {
  memory.configure({ dir: tmpDir('mem-store') });
  const dir = project();
  const seed = memory.seed(dir, { recentChats: [{ title: 'Fix login' }] });
  assert.match(seed, /A demo app/);
  assert.match(seed, /npm run test/);
  assert.match(seed, /`src\/`/);
  assert.doesNotMatch(seed, /node_modules/);
  assert.match(seed, /Never touch prod/);
  assert.match(seed, /Fix login/);
  const p = memory.forPrompt(dir, { maxTokens: 2000 });
  assert.match(p, /^<project_memory folder=/);
  assert.match(p, /Never touch prod/);
  assert.equal(memory.get(dir).saved, false);
});

test('saves, trims to the token budget and resets', () => {
  memory.configure({ dir: tmpDir('mem-store2') });
  const dir = project();
  const long = '# App\n\n## Overview\nShort.\n\n## Decisions\n' + 'x'.repeat(20000);
  const saved = memory.save(dir, long);
  assert.equal(saved.saved, true);
  assert.equal(memory.list().length, 1);
  const p = memory.forPrompt(dir, { maxTokens: 500 });
  assert.ok(p.length < 2400, 'trimmed to about 500 tokens');
  assert.match(p, /## Overview/);
  assert.throws(() => memory.save(dir, 'y'.repeat(40 * 1024)), /under 32 KB/);
  assert.equal(memory.remove(dir), true);
  assert.equal(memory.get(dir).saved, false);
});

test('is safe without data: unknown folders give an empty string', () => {
  memory.configure({ dir: tmpDir('mem-store3') });
  assert.equal(memory.forPrompt(path.join(tmpDir('x'), 'missing')), '');
  assert.equal(memory.forPrompt(''), '');
  assert.equal(memory.forPrompt(tmpDir('empty-proj')).includes('<project_memory'), true, 'an empty folder still gets its name and a placeholder');
});

test('refreshes with a local model, or with the user\'s Claude Code CLI on Haiku without tools', async () => {
  memory.configure({ dir: tmpDir('mem-store4') });
  const dir = project();
  const calls = [];
  const fakeOllama = { url: 'http://127.0.0.1:11434', model: 'llama3.2', chat: async (url, model, msgs) => { calls.push({ url, model, prompt: msgs[0].content }); return '```markdown\n# demo\n## Overview\nRefreshed\n```'; } };
  const r = await memory.refresh(dir, { provider: 'ollama', ollama: fakeOllama });
  assert.equal(r.text, '# demo\n## Overview\nRefreshed\n');
  assert.equal(r.source, 'ollama');
  assert.match(calls[0].prompt, /Never touch prod/);

  let seen;
  const spawnImpl = (cmd, args, opts) => {
    seen = { cmd, args, opts };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end: () => setImmediate(() => { child.stdout.emit('data', '# demo\nFrom Haiku'); child.emit('close', 0); }) });
    child.kill = () => {};
    return child;
  };
  const r2 = await memory.refresh(dir, { provider: 'claude', claude: { claude: 'C:/fake/claude.exe', configDir: 'D:/acc', isDefault: false, cwd: tmpDir('cwd'), spawnImpl } });
  assert.equal(r2.text, '# demo\nFrom Haiku\n');
  assert.deepEqual(seen.args.slice(0, 3), ['-p', '--model', 'haiku']);
  assert.ok(seen.args.includes('--max-turns') && seen.args.includes('--no-session-persistence'));
  assert.equal(seen.opts.env.CLAUDE_CONFIG_DIR, 'D:/acc');
  assert.equal(seen.opts.env.ANTHROPIC_API_KEY, undefined);
});
