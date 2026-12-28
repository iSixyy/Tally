'use strict';
// Engine A: the Anthropic API with the user's own API key (billed per token, separate from
// any subscription). Tally owns the whole context here: a stable cached prefix (idea 9),
// files sent once and then as diffs (idea 6), trimmed tool output (idea 7) and summaries
// that replace history when the budget is reached (ideas 1-2). Tools are read-only and run
// by Tally inside the chat folder.

const fs = require('fs');
const path = require('path');
const { FileTracker } = require('./fileTracker');
const { trimOutput } = require('./trim');
const { usageOf } = require('./transcript');
const { attachedBlocks } = require('./attachments');
const { walk } = require('./intel');
const { CURRENT_MODELS } = require('../pricing');

const API_MODELS = { ...CURRENT_MODELS };
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5']);
const MAX_TOOL_ROUNDS = 12;
const TOOL_OUTPUT_MAX = 12000;

const SYSTEM = [
  'You are a coding assistant working inside Tally, a desktop app, on the project in the folder below.',
  'You can read files and search the code with your tools; you cannot change files or run commands.',
  'Read only what you need: search first, then read the specific files. A file you already read stays in this conversation; reading it again returns only what changed.',
  'When you propose changes, show them as focused diffs or short code blocks the user can apply.',
].join('\n');

const TOOLS = [
  {
    name: 'read_file',
    description: 'Read a text file in the project folder. Path is relative to the project folder. Returns the file, or only the changed lines if you read it before in this conversation.',
    input_schema: { type: 'object', properties: { path: { type: 'string', description: 'Relative path, e.g. src/main.js' } }, required: ['path'], additionalProperties: false },
    strict: true,
    eager_input_streaming: true,
  },
  {
    name: 'search_code',
    description: 'Search the project code for a concept, symbol or text. Returns the most relevant snippets with file and line numbers.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', description: 'How many snippets, 1-20' } }, required: ['query', 'limit'], additionalProperties: false },
    strict: true,
    eager_input_streaming: true,
  },
  {
    name: 'list_files',
    description: 'List files under a directory of the project (relative path, "" for the root).',
    input_schema: { type: 'object', properties: { dir: { type: 'string' } }, required: ['dir'], additionalProperties: false },
    strict: true,
    eager_input_streaming: true,
  },
];

function apiModel(model) {
  return API_MODELS[model] || (typeof model === 'string' && /^claude-[a-z0-9.-]+$/.test(model) ? model : API_MODELS.sonnet);
}

// Validates a tool input before running it (streamed inputs are not validated by the API).
function validInput(name, input) {
  if (!input || typeof input !== 'object') return false;
  if (name === 'read_file') return typeof input.path === 'string' && input.path.length > 0 && input.path.length < 1000;
  if (name === 'search_code') return typeof input.query === 'string' && input.query.trim().length > 0 && input.query.length < 500;
  if (name === 'list_files') return typeof input.dir === 'string' && input.dir.length < 1000;
  return false;
}

class ApiChat {
  // opts: { folder, model, effort, maxOutput, state: { messages, files }, createClient: () => Anthropic, codeSearch, prefix }
  constructor(opts) {
    this.opts = opts;
    this.folder = opts.folder;
    this.model = opts.model;
    this.effort = opts.effort || null;
    this.maxOutput = opts.maxOutput || null;
    this.messages = (opts.state && Array.isArray(opts.state.messages)) ? opts.state.messages : [];
    this.files = new FileTracker(opts.state && opts.state.files);
    this.prefix = opts.prefix || '';
    this.abort = null;
  }

  toJSON() {
    return { messages: this.messages, files: this.files.toJSON() };
  }

  // Stable system prefix: instructions, then the project memory and repo map, cached.
  system() {
    const blocks = [{ type: 'text', text: SYSTEM }];
    const ctx = [`Project folder: ${path.basename(this.folder)}`, this.prefix].filter(Boolean).join('\n\n');
    blocks.push({ type: 'text', text: ctx, cache_control: { type: 'ephemeral' } });
    return blocks;
  }

  async runTool(name, input) {
    if (!validInput(name, input)) return { text: 'Invalid input for this tool.', error: true };
    try {
      if (name === 'read_file') {
        const r = this.files.read(this.folder, input.path);
        const t = trimOutput(r.text, TOOL_OUTPUT_MAX);
        return { text: t.text, truncated: t.trimmed, kind: r.kind };
      }
      if (name === 'search_code') {
        const k = Math.min(20, Math.max(1, Math.round(Number(input.limit) || 8)));
        const hits = await this.opts.codeSearch(this.folder, input.query, k);
        const text = hits.length ? hits.map((h) => `${h.file}:${h.start}-${h.end}\n${h.text}`).join('\n\n') : 'No matches.';
        const t = trimOutput(text, TOOL_OUTPUT_MAX);
        return { text: t.text, truncated: t.trimmed };
      }
      if (name === 'list_files') {
        const base = fs.realpathSync.native(this.folder);
        const dir = path.resolve(base, input.dir || '.');
        const rel = path.relative(base, dir);
        if (rel.startsWith('..') || path.isAbsolute(rel)) return { text: 'That path is outside the chat folder.', error: true };
        const list = walk(dir, { maxFiles: 300, maxDepth: 3 }).map((f) => path.relative(base, f).replace(/\\/g, '/'));
        const t = trimOutput(list.join('\n') || 'No files.', TOOL_OUTPUT_MAX);
        return { text: t.text, truncated: t.trimmed };
      }
    } catch (e) {
      return { text: e.message, error: true };
    }
    return { text: 'Unknown tool.', error: true };
  }

  // Sends one user message and runs the tool loop. emit(type, payload) reports progress.
  // After a stop in the middle of a tool round, the last assistant message can hold tool
  // calls without results, which the API rejects. Answer them as stopped.
  repairDangling() {
    const last = this.messages[this.messages.length - 1];
    if (!last || last.role !== 'assistant' || !Array.isArray(last.content)) return [];
    const open = last.content.filter((b) => b.type === 'tool_use');
    return open.map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: 'Stopped by the user before this ran.', is_error: true }));
  }

  // Goes back to just before one of the user's messages; fromEnd 0 is the last one. Returns
  // the files that were attached to it, or null when that message is no longer in the
  // context (it was compacted).
  rewind(fromEnd) {
    let left = fromEnd;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role !== 'user' || !Array.isArray(m.content) || !m.content.some((b) => b.type !== 'tool_result')) continue;
      if (left-- > 0) continue;
      this.messages = this.messages.slice(0, i);
      this.files.reset(); // files read after that point are no longer in context
      return attachedBlocks(m.content);
    }
    return null;
  }

  async send(content, emit) {
    const stopped = this.repairDangling();
    const turn = { role: 'user', content: [...stopped, ...(Array.isArray(content) ? content : [{ type: 'text', text: String(content) }])] };
    // Sending a failed message again replaces it, so its files are not sent twice.
    this.resent = JSON.stringify(this.messages[this.messages.length - 1]) === JSON.stringify(turn);
    if (this.resent) this.messages.pop();
    // Kept even when the request cannot start, so rewind() counts what the page shows.
    this.messages.push(turn);
    const client = this.opts.createClient();
    let last = null;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const model = apiModel(this.model);
      const params = {
        model,
        max_tokens: Math.min(64000, this.maxOutput || 64000),
        system: this.system(),
        tools: TOOLS,
        messages: this.messages,
        cache_control: { type: 'ephemeral' }, // auto-caches the growing conversation
      };
      if (this.effort) params.output_config = { effort: this.effort };
      if (FALLBACK_MODELS.has(model)) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
      const stream = client.beta.messages.stream(params);
      this.abort = () => stream.abort();
      stream.on('text', (delta) => emit('delta', { text: delta }));
      const sentAt = Date.now();
      let msg;
      try { msg = await stream.finalMessage(); } finally { this.abort = null; }
      this.messages.push({ role: 'assistant', content: msg.content }); // full content, thinking blocks included
      const usage = usageOf(msg.usage, sentAt);
      last = usage;
      const display = { id: msg.id, role: 'assistant', text: msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), tools: [], usage, at: new Date().toISOString(), model };
      if (msg.stop_reason === 'refusal') {
        emit('message', { message: display });
        if (usage) emit('usage', usage);
        throw new Error('The model declined this request.');
      }
      const calls = msg.content.filter((b) => b.type === 'tool_use');
      const results = [];
      for (const c of calls) {
        emit('tool', { id: c.id, name: c.name, input: c.input });
        const r = await this.runTool(c.name, c.input);
        display.tools.push({ id: c.id, name: c.name, input: c.input, output: r.text.slice(0, 4000), truncated: !!r.truncated || r.text.length > 4000, error: !!r.error });
        emit('tool', { id: c.id, name: c.name, input: c.input, output: r.text.slice(0, 4000), truncated: !!r.truncated, error: !!r.error });
        results.push({ type: 'tool_result', tool_use_id: c.id, content: r.text, ...(r.error ? { is_error: true } : {}) });
      }
      emit('message', { message: display });
      if (usage) emit('usage', usage);
      if (msg.stop_reason === 'tool_use' && results.length) { this.messages.push({ role: 'user', content: results }); continue; }
      if (msg.stop_reason === 'pause_turn') continue;
      break;
    }
    return last;
  }

  stop() { if (this.abort) this.abort(); }

  // Replaces the history with a summary; the file cache resets because the model no longer
  // has those files in context.
  compactTo(seed) {
    this.messages = [{ role: 'user', content: [{ type: 'text', text: seed }] }, { role: 'assistant', content: [{ type: 'text', text: 'Understood. I have the notes and will continue from here.' }] }];
    this.files.reset();
  }
}

module.exports = { ApiChat, API_MODELS, apiModel, validInput, TOOLS, SYSTEM };
