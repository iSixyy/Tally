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
const { Subagents, AGENT_TOOLS } = require('./subagents');

const PERMISSION_MODES = ['default', 'acceptEdits', 'auto', 'plan'];
const RESULT_TEXT = {
  error_max_turns: 'Claude reached the turn limit.',
  error_during_execution: 'Claude Code stopped before it finished.',
};

class ClaudeCodeSession extends EventEmitter {
  // opts: { claudePath, cwd, env, model, effort, resumeId, resumeAt, fork, images, appendPromptFile, permissionMode,
  //         probe (only ask what Claude Code offers, never chat), spawnImpl }
  constructor(opts) {
    super();
    this.opts = opts;
    this.sessionId = opts.resumeId || null;
    this.busy = false;
    this.closed = false;
    this.state = newState(opts.images || null);
    this.lastUsage = ''; // last usage reported, to skip repeats
    this.turnUsage = null; // { id, usage } of the message being streamed
    this.status = '';
    this.mode = opts.permissionMode || 'default';
    this.stopping = false;
    this.pending = new Map(); // control request id -> resolver
    this.seq = 0;
    this.stderr = '';
    this.subagents = new Subagents(); // counted for the header; never shown as messages
  }

  args() {
    const o = this.opts;
    const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages'];
    if (o.probe) return [...a, '--no-session-persistence', '--strict-mcp-config'];
    // Permission requests come to Tally as can_use_tool control requests. Questions with
    // options need a terminal, so Claude asks them as plain text instead.
    a.push('--permission-prompt-tool', 'stdio', '--disallowedTools', 'AskUserQuestion');
    if (o.model) a.push('--model', o.model);
    if (o.effort) a.push('--effort', o.effort);
    if (o.resumeId) a.push('--resume', o.resumeId);
    // Continue in a copy with the same history; the original session is left alone.
    if (o.resumeId && o.fork) a.push('--fork-session');
    // Drop everything after this record: how an earlier message is edited.
    if (o.resumeId && o.resumeAt) a.push('--resume-session-at', o.resumeAt);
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
    const wasBusy = this.busy;
    this.busy = false;
    const text = message || (code ? this.stderr.trim().split('\n').slice(-3).join(' ') : '');
    this.emit('exit', { code, wasBusy, message: text || (wasBusy ? 'Claude Code closed before it finished answering.' : '') });
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
  }

  write(obj) {
    if (this.closed || !this.child) return false;
    try { this.child.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; }
  }

  // What Claude is doing right now: requesting, thinking, writing, tool, retrying, compacting.
  setStatus(state, extra = {}) {
    const key = state + JSON.stringify(extra);
    if (key === this.status) return;
    this.status = key;
    this.emit('status', { state, ...extra });
  }

  // Claude Code changes the mode by itself too, for example when a plan is approved.
  reportMode(mode) {
    const m = mode === 'manual' ? 'default' : mode;
    if (!PERMISSION_MODES.includes(m) || m === this.mode) return;
    this.mode = m;
    this.emit('mode', m);
  }

  reportUsage(usage) {
    const key = JSON.stringify(usage);
    if (!usage || !usage.contextTokens || key === this.lastUsage) return;
    this.lastUsage = key;
    this.emit('usage', usage);
  }

  onSystem(o) {
    if (o.subtype === 'init' && o.session_id) {
      this.sessionId = o.session_id;
      this.emit('session', { sessionId: o.session_id, model: o.model || null });
      this.reportMode(o.permissionMode);
    } else if (o.subtype === 'status') {
      if (o.permissionMode) this.reportMode(o.permissionMode);
      if (o.status) this.setStatus(o.status === 'compacting' ? 'compacting' : 'requesting');
    } else if (o.subtype === 'api_retry') this.setStatus('retrying', { attempt: Number(o.attempt) || null, max: Number(o.max_retries) || null });
    else if (o.subtype === 'compact_boundary') {
      this.emit('own-compact');
      this.emit('notice', { text: 'Claude Code compacted its own context.' });
    }
  }

  onStream(ev) {
    if (!ev) return;
    if (ev.type === 'message_start' && ev.message) this.turnUsage = { id: ev.message.id, usage: ev.message.usage || {} };
    else if (ev.type === 'content_block_start' && ev.content_block) {
      const b = ev.content_block;
      if (/thinking/.test(b.type)) this.setStatus('thinking');
      else if (b.type === 'text') this.setStatus('writing');
      else if (b.type === 'tool_use') this.setStatus('tool', { tool: b.name });
    } else if (ev.type === 'content_block_delta') {
      if (ev.delta && ev.delta.type === 'text_delta' && ev.delta.text) this.emit('delta', ev.delta.text);
    } else if (ev.type === 'message_delta' && ev.usage && this.turnUsage) {
      // The final numbers of the message: assistant records carry the count so far.
      const known = Object.fromEntries(Object.entries(ev.usage).filter(([, v]) => v != null));
      const usage = usageOf({ ...this.turnUsage.usage, ...known });
      const merged = this.state.byMsgId.get(this.turnUsage.id);
      if (merged) { merged.usage = usage; this.emitMessage(merged); }
      this.reportUsage(usage);
      this.emit('request', usage); // once per request, with its final numbers
    }
  }

  // The merged message so far: stream-json sends one record per content block and tool
  // results come later, so the page replaces the message with the same id.
  emitMessage(m) {
    if (m && (m.text || m.tools.length)) this.emit('message', m);
  }

  // An Agent call of the main conversation names the subagent before its own messages arrive.
  noteAgents(content) {
    let named = false;
    for (const c of Array.isArray(content) ? content : []) {
      if (!c || c.type !== 'tool_use' || !AGENT_TOOLS.has(c.name) || !c.id) continue;
      const input = c.input || {};
      this.subagents.register(c.id, { type: input.subagent_type, description: input.description, prompt: input.prompt });
      named = true;
    }
    if (named) this.emit('subagents', this.subagents.list());
  }

  onLine(line) {
    if (!line || line[0] !== '{') return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    // Subagents report their own messages. They are not shown in the chat or measured as its
    // context, only added up for the subagents panel.
    if (o.parent_tool_use_id) {
      if (this.subagents.feed(o.parent_tool_use_id, o)) this.emit('subagents', this.subagents.list());
      return;
    }
    switch (o.type) {
      case 'system':
        this.onSystem(o);
        break;
      case 'stream_event':
        this.onStream(o.event);
        break;
      case 'assistant': {
        const m = o.message || {};
        // Messages the CLI writes itself for a failed request; the result carries the error.
        if (m.model === '<synthetic>') break;
        applyRecord(this.state, o);
        this.emitMessage(m.id && this.state.byMsgId.get(m.id));
        this.reportUsage(usageOf(m.usage));
        this.noteAgents(m.content);
        break;
      }
      case 'user': {
        applyRecord(this.state, o);
        const content = o.message && Array.isArray(o.message.content) ? o.message.content : [];
        for (const c of content) {
          if (c && c.type === 'tool_result' && this.state.byToolId.has(c.tool_use_id)) {
            const t = this.state.byToolId.get(c.tool_use_id);
            this.emit('tool', { id: t.id, name: t.name, input: t.input, output: t.output, truncated: t.truncated, error: !!t.error, ...(t.images ? { images: t.images } : {}) });
          }
        }
        // An Agent call that errored: its subagent failed.
        if (content.some((c) => c && c.type === 'tool_result' && c.is_error && this.subagents.fail(c.tool_use_id))) this.emit('subagents', this.subagents.list());
        break;
      }
      case 'rate_limit_event': {
        const i = o.rate_limit_info || {};
        if (i.status === 'allowed_warning') this.emit('limit', { window: i.rateLimitType || null, resetsAt: i.resetsAt ? i.resetsAt * 1000 : null });
        break;
      }
      case 'result': {
        const stopped = this.stopping;
        this.busy = false;
        this.stopping = false;
        this.status = '';
        const ok = !o.is_error && o.subtype === 'success';
        const why = o.result || (Array.isArray(o.errors) && o.errors.filter(Boolean).join('\n')) || this.stderr.trim().split('\n').pop() || RESULT_TEXT[o.subtype] || 'Claude Code stopped with an error.';
        this.emit('done', { ok: ok || stopped, stopped, subtype: o.subtype, error: ok || stopped ? null : String(why), sessionId: o.session_id || this.sessionId, cost: o.total_cost_usd || null });
        break;
      }
      case 'control_request': {
        const r = o.request || {};
        if (r.subtype === 'can_use_tool') {
          this.emit('permission', { requestId: o.request_id, tool: r.tool_name || r.toolName || 'tool', input: r.input || r.tool_input || {}, title: r.title || r.description || null });
        } else {
          // Requests Tally doesn't handle are answered so the CLI never waits on them.
          this.write({ type: 'control_response', response: { subtype: 'error', request_id: o.request_id, error: 'Not supported by Tally' } });
        }
        break;
      }
      case 'control_cancel_request':
        this.emit('permission-cancel', { requestId: o.request_id });
        break;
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

  // Opens the control channel. Without it Claude Code never asks for permission. Answers
  // with what this account can use (models, effort levels, commands).
  initialize(timeoutMs) {
    if (!this.ready) {
      this.ready = this.control({ subtype: 'initialize' }, timeoutMs);
      // "Ask" must win over a default mode in the user's own Claude Code settings.
      if (!this.opts.probe && this.mode === 'default') this.control({ subtype: 'set_permission_mode', mode: 'default' });
    }
    return this.ready;
  }

  // content: text, or content blocks when files are attached. uuid names the message in
  // Claude Code's own history, so it can be found again to edit it.
  send(content, uuid) {
    if (this.closed) return false;
    this.initialize();
    this.busy = true;
    this.stopping = false;
    return this.write({ type: 'user', ...(uuid ? { uuid } : {}), message: { role: 'user', content: Array.isArray(content) ? content : String(content) }, parent_tool_use_id: null });
  }

  interrupt() {
    if (this.busy) this.stopping = true;
    return this.control({ subtype: 'interrupt' });
  }

  // These throw with Claude Code's own reason when it refuses the change.
  async setModel(model) { return this.must(await this.control({ subtype: 'set_model', model })); }

  async setEffort(effort) { return this.must(await this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort || null } })); }

  async setMode(mode) {
    const before = this.mode;
    this.mode = mode; // already now: the first message must not set the old mode again
    try { this.must(await this.control({ subtype: 'set_permission_mode', mode })); } catch (e) {
      if (this.mode === mode) this.mode = before;
      throw e;
    }
    this.mode = mode;
  }

  must(r) {
    if (!r) throw new Error('Claude Code did not answer.');
    if (r.subtype !== 'success') throw new Error(r.error || 'Claude Code refused the change.');
    return r;
  }

  // The model and effort Claude Code is really using: { model, effort } or null.
  async applied() {
    const r = await this.control({ subtype: 'get_settings' });
    const a = r && r.subtype === 'success' && r.response && r.response.applied;
    return a ? { model: a.model || null, effort: a.effort || null } : null;
  }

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
