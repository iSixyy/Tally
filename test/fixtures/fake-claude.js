'use strict';
// A stand-in for the claude CLI used by the chat engine tests. It speaks the same
// stream-json protocol as `claude -p --input-format stream-json --output-format stream-json`
// and the one-shot `--output-format json` mode. It never calls any service.
//
// env: FAKE_LOG (file to append the argv to), FAKE_CONTEXT (cache-read tokens to report),
//      FAKE_NEW_SESSION (session id for a fresh session), FAKE_NO_MODELS (an old CLI),
//      FAKE_PROJECTS (folder where sessions are saved and resumed from, as <id>.jsonl),
//      FAKE_REFUSE (a permission mode it refuses to switch to)
// The shapes and answers copy what Claude Code 2.1.330 really sends.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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
    if (input.includes('ENDLESS_SUMMARY')) { setInterval(() => {}, 1000); return; } // until it is stopped
    if (input.includes('FAIL_SUMMARY')) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'summary failed' }); return; }
    out({ type: 'result', subtype: 'success', is_error: false, result: `Goal: summary of ${input.length} chars`, usage: { input_tokens: 100, output_tokens: 20 } });
  });
  return;
}

const DIR = process.env.FAKE_PROJECTS;
const fileOf = (id) => path.join(DIR, id + '.jsonl');
// Every copy gets its own id.
function forkId() {
  let n = 1;
  while (DIR && fs.existsSync(fileOf('ffffffff-0000-4000-8000-00000000000' + n))) n++;
  return 'ffffffff-0000-4000-8000-00000000000' + n;
}
const sessionId = (args.includes('--fork-session') ? forkId() : flag('--resume')) || flag('--session-id') || process.env.FAKE_NEW_SESSION || '11111111-2222-3333-4444-555555555555';
const context = Number(process.env.FAKE_CONTEXT || 1000);
let initSent = false;
let pendingPerm = null;
let msgN = 0;
let initialized = false;
let slow = false;
// The history a resumed session starts with, cut after --resume-session-at.
let history = [];
if (DIR && flag('--resume')) {
  history = fs.readFileSync(fileOf(flag('--resume')), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const at = flag('--resume-session-at');
  if (at) {
    const i = history.findIndex((r) => r.uuid === at);
    if (i < 0) { process.stderr.write('No message found with message.uuid of: ' + at + '\n'); process.exit(1); }
    history = history.slice(0, i + 1);
  }
}
let parentUuid = history.length ? history[history.length - 1].uuid : null;
let copied = !args.includes('--fork-session');
// Like the real one: a copy is written whole with its first new record, and an attachment
// record can sit between two messages.
function save(type, message, uuid = crypto.randomUUID(), extra = {}) {
  if (!DIR) return;
  if (!copied) { fs.writeFileSync(fileOf(sessionId), history.map((r) => JSON.stringify({ ...r, sessionId }) + '\n').join('')); copied = true; }
  fs.appendFileSync(fileOf(sessionId), JSON.stringify({ type, uuid, parentUuid, sessionId, ...(message ? { message } : {}), ...extra }) + '\n');
  parentUuid = uuid;
}
let mode = flag('--permission-mode') || 'default';
const PNG = 'iVBORw0KGgo=';
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const model = (value, resolvedModel, displayName, levels = LEVELS) => ({ value, resolvedModel, displayName, description: `About ${displayName}`, supportsEffort: levels.length > 0, supportedEffortLevels: levels, supportsAutoMode: value !== 'claude-haiku-4-5-20251001' });
const MODELS = [
  model('default', 'claude-opus-5-5', 'Default (recommended)'),
  model('opus', 'claude-opus-5-5', 'Opus 5.5'),
  model('sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5'),
  model('haiku', 'claude-haiku-5-5', 'Haiku 5.5'),
  model('claude-opus-4-6', 'claude-opus-4-6', 'Opus 4.6', ['low', 'medium', 'high', 'max']),
  model('claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 'Haiku 4.5', []),
];
// Its own commands, and what it finds in the folder it runs in.
const COMMANDS = [
  { name: 'context', description: 'Show what fills the context', argumentHint: '', builtin: true },
  { name: 'compact', description: 'Compact', argumentHint: '', builtin: true },
  { name: '__internal', description: 'Not for people', builtin: true },
  { name: 'ship', description: 'Ship it (user)', argumentHint: '[version]', source: 'user', descriptionEnding: ' (user)' },
  ...(args.includes('--permission-prompt-tool') ? [{ name: 'live', description: 'Only this session has it (project)', source: 'project', descriptionEnding: ' (project)' }] : []),
];
const known = (id) => MODELS.find((m) => m.value === id || m.resolvedModel === id);
const current = { model: (known(flag('--model') || 'default') || {}).resolvedModel || flag('--model'), effort: flag('--effort') };

function init() {
  if (initSent) return;
  initSent = true;
  out({ type: 'system', subtype: 'init', session_id: sessionId, model: current.model, permissionMode: mode });
}

function finish() {
  out({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, total_cost_usd: 0 });
}

function reply(text) {
  const id = `msg_${++msgN}`;
  const usage = { input_tokens: 10, cache_read_input_tokens: context, cache_creation_input_tokens: 50, output_tokens: 1 };
  out({ type: 'system', subtype: 'status', status: 'requesting' });
  out({ type: 'stream_event', event: { type: 'message_start', message: { id, usage } } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
  out({ type: 'assistant', message: { id, model: current.model, role: 'assistant', content: [{ type: 'thinking', thinking: '' }], usage } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 2) } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(2) } } });
  out({ type: 'assistant', message: { id, model: current.model, role: 'assistant', content: [{ type: 'text', text }], usage } });
  save('assistant', { id: `${sessionId}-${id}-${process.pid}`, model: current.model, role: 'assistant', content: [{ type: 'text', text }], usage });
  out({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5, input_tokens: null } } });
}

// Claude works on files, which really change: an edit, a command and a subagent that edits.
async function code() {
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const use = (id, name, input, parent) => {
    const message = { id: `${sessionId}-msg_${++msgN}`, model: current.model, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] };
    out({ type: 'assistant', message, parent_tool_use_id: parent || null });
    if (!parent) save('assistant', message);
  };
  // Like the real one, it says nothing about what a tool of a subagent did.
  const result = (id, details, parent) => {
    const message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] };
    out({ type: 'user', message, parent_tool_use_id: parent || null, ...(parent ? {} : { tool_use_result: details }) });
    if (!parent) save('user', message, crypto.randomUUID(), { toolUseResult: details });
  };
  const change = (file, from, to) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));
  const ping = path.resolve('ping.js');
  const input = { file_path: ping, old_string: 'Pong!', new_string: 'Pong 2' };
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'e1', name: 'Edit', input: {} } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(0, -9) } } });
  use('e1', 'Edit', input);
  change(ping, 'Pong!', 'Pong 2');
  result('e1', { filePath: ping, structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' // ping', "-say('Pong!');", "+say('Pong 2');"] }] });
  use('b1', 'Bash', { command: "sed -i 's/one/1/' index.js && echo x > new.txt" });
  await wait(200); // a shell takes a moment to start
  change('index.js', 'one', '1');
  fs.writeFileSync('new.txt', 'x\n');
  result('b1', { stdout: '', stderr: '' });
  use('a1', 'Agent', { description: 'Finish the ping', prompt: 'Finish it' });
  result('a1', { isAsync: true, status: 'async_launched' });
  use('s1', 'Edit', { file_path: ping, old_string: 'Pong 2', new_string: 'Pong 3' }, 'a1');
  await wait(50);
  change(ping, 'Pong 2', 'Pong 3');
  result('s1', null, 'a1');
  reply('Coded');
  finish();
}

// A subagent that asks for a permission and works on after the answer has ended.
let asked = null; // answers it
async function agentThatAsks() {
  const file = path.resolve('agent.txt');
  const input = { file_path: file, content: 'from the agent\n' };
  out({ type: 'assistant', message: { id: `msg_${++msgN}`, model: current.model, role: 'assistant', content: [{ type: 'tool_use', id: 'late1', name: 'Agent', input: { description: 'Write it', prompt: 'Write it' } }] } });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'late1', content: 'launched' }] }, tool_use_result: { isAsync: true, status: 'async_launched' } });
  out({ type: 'assistant', parent_tool_use_id: 'late1', message: { id: 'sub_l1', role: 'assistant', content: [{ type: 'tool_use', id: 'late2', name: 'Write', input }] } });
  const allowed = new Promise((r) => { asked = r; });
  out({ type: 'control_request', request_id: 'perm2', request: { subtype: 'can_use_tool', tool_name: 'Write', input, tool_use_id: 'late2', agent_id: 'agent7' } });
  reply('An agent is on it');
  finish();
  if (await allowed !== 'allow') return;
  fs.writeFileSync(file, input.content);
  out({ type: 'user', parent_tool_use_id: 'late1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'late2', content: 'ok' }] } });
  out({ type: 'system', subtype: 'task_notification', task_id: 'agent7', tool_use_id: 'late1', status: 'completed', summary: 'Written.' });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.type === 'control_request') {
    const sub = m.request && m.request.subtype;
    const ok = (response) => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, ...(response ? { response } : {}) } });
    if (sub === 'initialize') { initialized = true; ok(process.env.FAKE_NO_MODELS ? {} : { models: MODELS, commands: COMMANDS }); return; }
    if (sub === 'set_model') {
      const found = known(m.request.model);
      if (!found) { out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: `Model '${m.request.model}' not found` } }); return; }
      current.model = found.resolvedModel;
      ok({ model: current.model });
      return;
    }
    if (sub === 'set_permission_mode') {
      if (m.request.mode === process.env.FAKE_REFUSE) { out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Cannot set permission mode to ' + m.request.mode } }); return; }
      mode = m.request.mode === 'manual' ? 'default' : m.request.mode;
      ok({ mode });
      return;
    }
    if (sub === 'apply_flag_settings') { current.effort = m.request.settings.effortLevel; ok(); return; }
    if (sub === 'get_settings') { ok({ applied: { model: current.model, effort: known(current.model).supportsEffort ? current.effort || 'medium' : null } }); return; }
    if (sub === 'interrupt') {
      ok({ still_queued: [] });
      if (pendingPerm) { out({ type: 'control_cancel_request', request_id: pendingPerm }); pendingPerm = null; slow = true; }
      if (slow) {
        slow = false;
        out({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sessionId });
      }
      return;
    }
    ok({ handled: sub });
    return;
  }
  if (m.type === 'control_response' && pendingPerm && m.response && m.response.request_id === pendingPerm) {
    pendingPerm = null;
    reply(`PERM:${m.response.response.behavior}`);
    finish();
    return;
  }
  if (m.type === 'control_response' && asked && m.response && m.response.request_id === 'perm2') { asked(m.response.response.behavior); asked = null; return; }
  if (m.type !== 'user') return;
  init();
  const content = m.message && m.message.content;
  if (process.env.FAKE_LOG && Array.isArray(content)) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ content }) + '\n');
  const pictures = Array.isArray(content) ? content.filter((c) => c.type === 'image').length : 0;
  const text = (Array.isArray(content) ? content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') : String(content)) + (pictures ? ` +${pictures} picture` : '');
  if (text.includes('EARLYEND')) { process.stderr.write('died early\n'); process.exitCode = 1; rl.close(); return; }
  // A command Claude Code answers itself: nothing goes to a model.
  if (text === '/context') {
    out({ type: 'assistant', message: { id: 'aside1', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: '## Context Usage' }], usage: { input_tokens: 0, output_tokens: 0 } } });
    out({ type: 'result', subtype: 'success', is_error: false, result: '## Context Usage', session_id: sessionId });
    return;
  }
  save('attachment');
  save('user', m.message, m.uuid);
  if (text.includes('PLANOK')) { mode = 'acceptEdits'; out({ type: 'system', subtype: 'status', status: 'requesting', permissionMode: mode }); }
  if (text.includes('SLOW')) { slow = true; return; }
  if (text.includes('CRASH')) { process.stderr.write('it broke\n'); process.exit(1); }
  if (text.includes('QUIT')) process.exit(0);
  if (text.includes('NOLOGIN')) {
    out({ type: 'assistant', message: { id: 'syn', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Not logged in' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in', session_id: sessionId });
    return;
  }
  // Without the stdio prompt tool and an initialize request, Claude Code denies by itself.
  if (text.includes('NEEDPERM') && !(initialized && flag('--permission-prompt-tool') === 'stdio')) { reply('PERM:never asked'); finish(); return; }
  if (text.includes('NEEDPERM')) {
    pendingPerm = 'perm1';
    out({ type: 'control_request', request_id: 'perm1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu9' } });
    return;
  }
  // An Agent call. Its subagent's records carry parent_tool_use_id: they count for the subagents
  // panel and must never reach the chat as messages.
  if (text.includes('SPAWN')) {
    const id = `msg_${++msgN}`;
    out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: 'agent1', name: 'Agent', input: { description: 'Find configs', subagent_type: 'Explore', prompt: 'List the config files' } }], usage: { input_tokens: 5, cache_read_input_tokens: context, cache_creation_input_tokens: 0, output_tokens: 3 } } });
    out({ type: 'user', parent_tool_use_id: 'agent1', message: { role: 'user', content: 'List the config files' } });
    out({ type: 'assistant', parent_tool_use_id: 'agent1', message: { id: 'sub_m1', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id: 'sub_t1', name: 'Glob', input: { pattern: '**/*.json' } }], usage: { input_tokens: 100, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, output_tokens: 20 }, stop_reason: 'tool_use' } });
    out({ type: 'user', parent_tool_use_id: 'agent1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sub_t1', content: 'no match', is_error: true }] } });
    out({ type: 'assistant', parent_tool_use_id: 'agent1', message: { id: 'sub_m2', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: 'Found nothing' }], usage: { input_tokens: 150, cache_read_input_tokens: 4100, cache_creation_input_tokens: 0, output_tokens: 12 }, stop_reason: 'end_turn' } });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'agent1', content: 'Found nothing' }] } });
    reply(`Spawned: ${text}`);
    finish();
    return;
  }
  if (text.includes('CODE')) { code(); return; }
  if (text.includes('AGENTASKS')) { agentThatAsks(); return; }
  if (text.includes('TOOL')) {
    const id = `msg_${++msgN}`;
    out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.js' } }], usage: { input_tokens: 5, cache_read_input_tokens: context, cache_creation_input_tokens: 0, output_tokens: 3 } } });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: text.includes('PICTURE') ? [{ type: 'text', text: 'file body' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] : 'file body' }] } });
    // A subagent's own message must not reach the chat.
    out({ type: 'assistant', parent_tool_use_id: 'tu1', message: { id: 'sub1', role: 'assistant', content: [{ type: 'text', text: 'SUBAGENT' }], usage: { input_tokens: 999999 } } });
  }
  reply(`Echo: ${text}`);
  finish();
});
rl.on('close', () => process.exit(process.exitCode || 0));
