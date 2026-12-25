'use strict';
// Engine B: the user's own Claude Code CLI in headless mode. One process per open chat,
// stream-json in both directions: user messages and control requests (interrupt, model,
// permission answers) go in on stdin; assistant output, tool activity, usage and permission
// requests come out on stdout. Tally decides when a chat starts fresh and what it is seeded
// with, which is where re-reading is saved.

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { spawnTarget } = require('./cli');
const { applyRecord, newState, usageOf, TOOL_OUTPUT_SHOWN } = require('./transcript');

const PERMISSION_MODES = ['default', 'acceptEdits', 'plan'];

class ClaudeCodeSession extends EventEmitter {
  // opts: { claudePath, cwd, env, model, resumeId, appendPromptFile, permissionMode, spawnImpl }
  constructor(opts) {
    super();
    this.opts = opts;
    this.sessionId = opts.resumeId || null;
    this.busy = false;
    this.closed = false;
    this.state = newState();
    this.seenUsage = new Map(); // message id -> contextTokens reported
    this.pending = new Map(); // control request id -> resolver
    this.seq = 0;
    this.stderr = '';
  }

  args() {
    const o = this.opts;
    const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-prompts', 'host'];
    if (o.model) a.push('--model', o.model);
    if (o.resumeId) a.push('--resume', o.resumeId);
    if (o.appendPromptFile) a.push('--append-system-prompt-file', o.appendPromptFile);
    if (o.permissionMode && o.permissionMode !== 'default' && PERMISSION_MODES.includes(o.permissionMode)) a.push('--permission-mode', o.permissionMode);
    return a;
  }

  start() {
    const t = spawnTarget(this.opts.claudePath, this.args());
    const spawnImpl = this.opts.spawnImpl || spawn;
    this.child = spawnImpl(t.command, t.args, { cwd: this.opts.cwd, env: this.opts.env, shell: t.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) this.onLine(line);
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    this.child.stdin.on('error', () => {});
    this.child.on('error', (e) => this.finish(null, e.message));
    this.child.on('close', (code) => { if (buffer) this.onLine(buffer); this.finish(code); });
    return this;
  }

  finish(code, message) {
    if (this.closed) return;
    this.closed = true;
    this.busy = false;
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
    this.emit('exit', { code, message: message || (code ? this.stderr.trim().split('\n').slice(-3).join(' ') : '') });
  }

  write(obj) {
    if (this.closed || !this.child) return false;
    try { this.child.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; }
  }

  onLine(line) {
    if (!line || line[0] !== '{') return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init' && o.session_id) {
          this.sessionId = o.session_id;
          this.emit('session', { sessionId: o.session_id, model: o.model || null });
        }
        break;
      case 'stream_event': {
        const ev = o.event;
        if (ev && ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta' && ev.delta.text) this.emit('delta', ev.delta.text);
        break;
      }
      case 'assistant': {
        applyRecord(this.state, o);
        const m = o.message || {};
        for (const c of Array.isArray(m.content) ? m.content : []) {
          if (c.type === 'tool_use') this.emit('tool', { id: c.id, name: c.name, input: c.input });
        }
        const usage = usageOf(m.usage);
        if (usage && m.id && this.seenUsage.get(m.id) !== usage.contextTokens) {
          this.seenUsage.set(m.id, usage.contextTokens);
          this.emit('usage', usage);
        }
        // The merged message so far (stream-json may send one record per content block);
        // the UI upserts it by id.
        const merged = m.id && this.state.byMsgId.get(m.id);
        if (merged) this.emit('message', merged);
        break;
      }
      case 'user': {
        applyRecord(this.state, o);
        const content = o.message && Array.isArray(o.message.content) ? o.message.content : [];
        for (const c of content) {
          if (c && c.type === 'tool_result' && this.state.byToolId.has(c.tool_use_id)) {
            const t = this.state.byToolId.get(c.tool_use_id);
            this.emit('tool', { id: t.id, name: t.name, input: t.input, output: t.output, truncated: t.truncated, error: !!t.error });
          }
        }
        break;
      }
      case 'result':
        this.busy = false;
        if (o.session_id) this.sessionId = o.session_id;
        this.emit('done', { ok: !o.is_error && o.subtype === 'success', subtype: o.subtype, error: o.is_error ? (o.result || o.subtype) : null, sessionId: this.sessionId, cost: o.total_cost_usd || null });
        break;
      case 'control_request': {
        const r = o.request || {};
        if (r.subtype === 'can_use_tool') {
          this.emit('permission', { requestId: o.request_id, tool: r.tool_name || r.toolName || 'tool', input: r.input || r.tool_input || {}, title: r.title || null });
        } else {
          // Requests Tally doesn't handle are answered so the CLI never waits on them.
          this.write({ type: 'control_response', response: { subtype: 'error', request_id: o.request_id, error: 'Not supported by Tally' } });
        }
        break;
      }
      case 'control_response': {
        const r = o.response || {};
        const resolve = this.pending.get(r.request_id);
        if (resolve) { this.pending.delete(r.request_id); resolve(r); }
        break;
      }
      default:
        break;
    }
  }

  control(request, timeoutMs = 15000) {
    const id = `tally-${Date.now()}-${++this.seq}`;
    return new Promise((resolve) => {
      if (!this.write({ type: 'control_request', request_id: id, request })) { resolve(null); return; }
      const timer = setTimeout(() => { this.pending.delete(id); resolve(null); }, timeoutMs);
      this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
    });
  }

  send(text) {
    if (this.closed) return false;
    this.busy = true;
    return this.write({ type: 'user', message: { role: 'user', content: String(text) } });
  }

  interrupt() { return this.control({ subtype: 'interrupt' }); }

  setModel(model) { return this.control({ subtype: 'set_model', model }); }

  // Answers a can_use_tool request (Agent SDK permission result shape).
  answerPermission(requestId, allow, input) {
    const response = allow ? { behavior: 'allow', updatedInput: input || {} } : { behavior: 'deny', message: 'The user declined this in Tally.' };
    return this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
  }

  close() {
    if (this.closed || !this.child) return;
    try { this.child.stdin.end(); } catch { /* already closed */ }
    const child = this.child;
    const killer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 3000);
    child.once('close', () => clearTimeout(killer));
  }
}

// One-shot run of the CLI for a summary: prompt on stdin, JSON result on stdout, nothing
// saved as a session and no tool can run (anything that would prompt is denied).
function runOneShot({ claudePath, cwd, env, model = 'haiku', prompt, timeoutMs = 180000, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'local', '--permission-prompts', 'none', '--model', model];
    let t;
    try { t = spawnTarget(claudePath, args); } catch (e) { reject(e); return; }
    const child = spawnImpl(t.command, t.args, { cwd, env, shell: t.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } reject(new Error('The summary took too long')); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let o = null;
      try { o = JSON.parse(out.trim().split('\n').filter(Boolean).pop() || ''); } catch { /* not JSON */ }
      if (o && !o.is_error && typeof o.result === 'string' && o.result.trim()) resolve({ text: o.result.trim(), usage: usageOf(o.usage) });
      else reject(new Error((o && (o.result || o.subtype)) || err.trim().split('\n').pop() || `claude exited with code ${code}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(String(prompt));
  });
}

module.exports = { ClaudeCodeSession, runOneShot, PERMISSION_MODES, TOOL_OUTPUT_SHOWN };
