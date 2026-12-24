'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { AiTools, CodexUsage, GeminiUsage, parseGemini, detectEditor, summarize } = require('../src/core/aitools');
const { tmpDir, write } = require('./helpers');

const iso = (t) => new Date(t).toISOString();
const total = (input, cached, output, reasoning = 0) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output });
const codexLine = (t, type, payload) => JSON.stringify({ timestamp: iso(t), type, payload }) + '\n';
const tokenCount = (t, tot, rl) => codexLine(t, 'event_msg', { type: 'token_count', info: { total_token_usage: tot, last_token_usage: tot }, rate_limits: rl });

function codexHome() {
  const home = tmpDir('codex');
  const file = path.join(home, '.codex', 'sessions', '2026', '12', '24', 'rollout-a.jsonl');
  return { home, file };
}

test('Codex: turns are the difference between running totals, cached input kept apart', async () => {
  const { home, file } = codexHome();
  const now = Date.now();
  const rl = { plan_type: 'go', primary: { used_percent: 42, window_minutes: 300, resets_at: Math.floor((now + 3600e3) / 1000) }, secondary: null };
  write(file,
    codexLine(now - 5000, 'session_meta', { cwd: 'D:\\Work', base_instructions: 'x'.repeat(2000) })
    + codexLine(now - 4000, 'turn_context', { model: 'gpt-x' })
    + codexLine(now - 3500, 'response_item', { type: 'message', content: 'token_count is mentioned in text only' })
    + tokenCount(now - 3000, total(1000, 800, 50, 10), rl)
    + tokenCount(now - 2000, total(1000, 800, 50, 10), rl) // repeated total: not a new turn
    + tokenCount(now - 1000, total(2500, 2000, 120, 30), rl));
  const c = new CodexUsage(home);
  assert.equal(c.installed(), true);
  assert.equal(await c.scan(), true);
  const s = c.stats(now);
  assert.equal(s.today.turns, 2);
  assert.equal(s.today.input, 200 + 300); // fresh input only
  assert.equal(s.today.cached, 2000);
  assert.equal(s.today.output, 120);
  assert.equal(s.models['gpt-x'].turns, 2);
  assert.equal(s.sessions, 1);
  assert.equal(s.limits.plan, 'go');
  assert.equal(s.limits.primary.usedPercent, 42);
  assert.equal(s.limits.primary.resetsAt, rl.primary.resets_at * 1000);

  // Appended data is read incrementally; a lower total starts a new base.
  fs.appendFileSync(file, tokenCount(now - 500, total(300, 100, 20), rl));
  assert.equal(await c.scan(), true);
  const s2 = c.stats(now);
  assert.equal(s2.today.turns, 3);
  assert.equal(s2.today.output, 140);
  assert.equal(await c.scan(), false, 'nothing new');
});

test('Gemini: reads JSON and JSON-lines chat recordings and counts cached inside input', async () => {
  const now = Date.now();
  const doc = { sessionId: 's', startTime: iso(now - 9000), messages: [
    { type: 'user', content: 'hi', timestamp: iso(now - 8000) },
    { type: 'gemini', model: 'gemini-x', timestamp: iso(now - 7000), tokens: { input: 1000, output: 100, cached: 600, thoughts: 40, tool: 0, total: 1140 } },
  ] };
  const events = parseGemini(JSON.stringify(doc));
  assert.equal(events.length, 1);
  assert.deepEqual({ input: events[0].input, cached: events[0].cached, reasoning: events[0].reasoning, total: events[0].total }, { input: 400, cached: 600, reasoning: 40, total: 1140 });
  const jsonl = JSON.stringify(doc.messages[0]) + '\n' + JSON.stringify(doc.messages[1]) + '\n{"partial":';
  assert.equal(parseGemini(jsonl).length, 1);

  const home = tmpDir('gemini');
  write(path.join(home, '.gemini', 'tmp', 'abc', 'chats', 'session-1.json'), JSON.stringify(doc));
  write(path.join(home, '.gemini', 'tmp', 'abc', 'logs.json'), JSON.stringify([{ tokens: { input: 5 } }])); // not a chat
  const g = new GeminiUsage(home);
  assert.equal(await g.scan(), true);
  assert.equal(g.stats(now).today.total, 1140);
  assert.equal(await g.scan(), false, 'unchanged files are not read again');
});

test('Cursor and Windsurf: install and last activity from folder dates only', () => {
  const home = tmpDir('editors');
  const env = { APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local') };
  assert.deepEqual(detectEditor('Cursor', { home, env }), { installed: false, lastActivity: null });
  write(path.join(env.APPDATA, 'Cursor', 'User', 'workspaceStorage', 'w1', 'state.vscdb'), 'x');
  const d = detectEditor('Cursor', { home, env });
  assert.equal(d.installed, true);
  assert.ok(d.lastActivity > Date.now() - 60000);
});

test('the tool list covers every tool, with a note instead of guesses when usage is not local', async () => {
  const home = tmpDir('none');
  const list = await new AiTools({ home, env: { APPDATA: home, LOCALAPPDATA: home } }).list();
  assert.deepEqual(list.map((t) => t.id), ['codex', 'gemini', 'cursor', 'windsurf']);
  assert.ok(list.every((t) => t.installed === false && t.dashboard.startsWith('https://')));
  assert.match(list.find((t) => t.id === 'cursor').note, /servers/);
});

test('summaries put each turn in its local day', () => {
  const now = Date.now();
  const s = summarize([{ t: now, model: 'm', input: 1, cached: 0, output: 2, reasoning: 0, total: 3 }, { t: now - 10 * 864e5, model: 'm', input: 9, cached: 0, output: 9, reasoning: 0, total: 18 }], now);
  assert.equal(s.days.length, 7);
  assert.equal(s.days[6].total, 3);
  assert.equal(s.week.total, 3, 'older than a week is left out');
});
