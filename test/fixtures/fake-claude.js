'use strict';
// A stand-in for the claude CLI used by the chat engine tests. It speaks the same
// stream-json protocol as `claude -p --input-format stream-json --output-format stream-json`
// and the one-shot `--output-format json` mode. It never calls any service.
//
// env: FAKE_LOG (file to append the argv to), FAKE_CONTEXT (cache-read tokens to report),
//      FAKE_NEW_SESSION (session id for a fresh session)

const fs = require('fs');
const readline = require('readline');

const args = process.argv.slice(2);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };

if (flag('--output-format') === 'json') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { input += d; });
  process.stdin.on('end', () => {
    if (input.includes('FAIL_SUMMARY')) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'summary failed' }); return; }
    out({ type: 'result', subtype: 'success', is_error: false, result: `Goal: summary of ${input.length} chars`, usage: { input_tokens: 100, output_tokens: 20 } });
  });
  return;
}

const sessionId = flag('--resume') || flag('--session-id') || process.env.FAKE_NEW_SESSION || '11111111-2222-3333-4444-555555555555';
const context = Number(process.env.FAKE_CONTEXT || 1000);
let initSent = false;
let pendingPerm = null;
let msgN = 0;

function init() {
  if (initSent) return;
  initSent = true;
  out({ type: 'system', subtype: 'init', session_id: sessionId, model: flag('--model') || 'default' });
}

function finish() {
  out({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, total_cost_usd: 0 });
}

function reply(text) {
  const id = `msg_${++msgN}`;
  const usage = { input_tokens: 10, cache_read_input_tokens: context, cache_creation_input_tokens: 50, output_tokens: 5 };
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 2) } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(2) } } });
  out({ type: 'assistant', message: { id, model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text }], usage } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.type === 'control_request') {
    const sub = m.request && m.request.subtype;
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { handled: sub } } });
    return;
  }
  if (m.type === 'control_response' && pendingPerm && m.response && m.response.request_id === pendingPerm) {
    pendingPerm = null;
    reply(`PERM:${m.response.response.behavior}`);
    finish();
    return;
  }
  if (m.type !== 'user') return;
  init();
  const text = String(m.message && m.message.content);
  if (text.includes('NEEDPERM')) {
    pendingPerm = 'perm1';
    out({ type: 'control_request', request_id: 'perm1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
    return;
  }
  if (text.includes('TOOL')) {
    const id = `msg_${++msgN}`;
    out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.js' } }], usage: { input_tokens: 5, cache_read_input_tokens: context, cache_creation_input_tokens: 0, output_tokens: 3 } } });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'file body' }] } });
  }
  reply(`Echo: ${text}`);
  finish();
});
rl.on('close', () => process.exit(0));
