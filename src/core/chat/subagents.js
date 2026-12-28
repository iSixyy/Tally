'use strict';
// Subagents: the agents Claude Code starts inside a chat with its Agent tool. Each one works in
// its own context and its messages never reach the chat, so Tally adds them up here: what each
// one spent, what it did step by step, and its final answer. The numbers come from the live
// stream while it runs, and from the files Claude Code keeps next to a chat when it is opened
// again: <session>/subagents/agent-<id>.jsonl, with agent-<id>.meta.json beside it.

const fs = require('fs');
const path = require('path');
const { linesWith } = require('../lines');
const { recordCost } = require('../pricing');
const { usageOf } = require('./transcript');

const AGENT_TOOLS = new Set(['Agent', 'Task']); // "Task" is the name in older Claude Code versions
const MAX_STEPS = 300; // kept per subagent in memory; the view shows the last few
const SHOWN_STEPS = 40;
const ANSWER_CUT = 4000;
const PROMPT_CUT = 600;

function cut(text, max) {
  const t = String(text == null ? '' : text);
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// What a tool call worked on: a file, a command, a pattern, a query or a short description.
function targetOf(input) {
  if (!input || typeof input !== 'object') return '';
  const v = input.file_path || input.path || input.pattern || input.command || input.url || input.query || input.description || '';
  return cut(String(v).split('\n')[0], 160);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
  return '';
}

class Subagents {
  constructor() {
    this.byId = new Map();
  }

  entry(id, now = Date.now()) {
    let e = this.byId.get(id);
    if (!e) {
      e = { id, type: '', description: '', prompt: '', status: 'running', startedAt: now, endedAt: 0, msgs: new Map(), steps: [], stepCount: 0, stepIds: new Set(), answer: '', seenUser: false };
      this.byId.set(id, e);
    }
    return e;
  }

  // The Agent call in the main conversation: the kind of agent and what it was asked. It comes
  // before the subagent's own messages.
  register(id, { type, description, prompt } = {}, now = Date.now()) {
    if (!id) return false;
    const e = this.entry(id, now);
    if (type) e.type = String(type);
    if (description) e.description = cut(String(description), 200);
    if (prompt && !e.prompt) e.prompt = cut(String(prompt), PROMPT_CUT);
    return true;
  }

  // A tool call of the main conversation that failed. The subagent may still run in the
  // background, so only an Agent call that errored marks it as failed.
  fail(id) {
    const e = this.byId.get(id);
    if (!e) return false;
    if (e.status === 'running') e.status = 'failed';
    return true;
  }

  // It works on by itself, also after the answer that started it.
  background(id) {
    const e = this.byId.get(id);
    if (e) Object.assign(e, { background: true, status: 'running' }); // also when it had ended and is started again
    return !!e;
  }

  end(id, status) {
    const e = this.byId.get(id);
    if (!e) return false;
    e.background = false;
    e.status = { completed: 'done', failed: 'failed' }[status] || 'stopped';
    return true;
  }

  // Claude Code closed, and whatever still ran closed with it.
  halt() {
    const running = [...this.byId.values()].filter((e) => e.background);
    for (const e of running) e.background = false;
    return running.length > 0;
  }

  // One record of a subagent: its messages (assistant) and the results of its tools (user).
  // Returns false for anything else.
  feed(id, o, now = Date.now()) {
    if (!id || !o || !o.message || (o.type !== 'assistant' && o.type !== 'user')) return false;
    const e = this.entry(id, now);
    const at = Date.parse(o.timestamp) || now;
    if (at < e.startedAt) e.startedAt = at;
    if (at > e.endedAt) e.endedAt = at;
    const m = o.message;
    const content = Array.isArray(m.content) ? m.content : [];
    if (o.type === 'user') {
      // The first user record is the task the subagent was given.
      if (!e.seenUser) {
        e.seenUser = true;
        const t = textOf(m.content).trim();
        if (!e.prompt && t) e.prompt = cut(t, PROMPT_CUT);
      }
      for (const c of content) {
        if (c && c.type === 'tool_result' && c.is_error) {
          const step = e.steps.find((s) => s.id === c.tool_use_id);
          if (step) step.error = true;
        }
      }
      return true;
    }
    if (m.model === '<synthetic>') return true;
    // Stream records repeat a message once per content block, each with the count so far:
    // keep the last count per message, so nothing is counted twice.
    const key = m.id || o.uuid || `a${e.msgs.size}`;
    const prev = e.msgs.get(key) || {};
    const usage = m.usage ? usageOf(m.usage) : null;
    e.msgs.set(key, { model: m.model || prev.model || null, usage: usage || prev.usage || null });
    for (const c of content) {
      if (c && c.type === 'tool_use' && c.id && !e.stepIds.has(c.id)) {
        e.stepIds.add(c.id);
        e.stepCount++;
        if (e.steps.length < MAX_STEPS) e.steps.push({ id: c.id, tool: String(c.name || 'tool'), target: targetOf(c.input), error: false });
      }
      if (c && c.type === 'text' && c.text && String(c.text).trim()) e.answer = cut(String(c.text).trim(), ANSWER_CUT);
    }
    // A message that ends its turn (not a tool call) means the subagent is done.
    if (m.stop_reason && m.stop_reason !== 'tool_use') { e.status = 'done'; e.endedAt = Math.max(e.endedAt, at); }
    return true;
  }

  // What the header and its panel show, oldest first.
  list() {
    return [...this.byId.values()].map(view).sort((a, b) => a.startedAt - b.startedAt);
  }
}

function view(e) {
  const t = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let cost = 0;
  let model = null;
  for (const { model: m, usage: u } of e.msgs.values()) {
    if (!u) continue;
    t.input += u.input;
    t.cacheRead += u.cacheRead;
    t.cacheWrite += u.cacheWrite;
    t.output += u.output;
    cost += recordCost({ model: m, input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite });
    if (m) model = m;
  }
  const total = t.input + t.cacheRead + t.cacheWrite + t.output;
  return {
    id: e.id,
    type: e.type || 'agent',
    description: e.description,
    prompt: e.prompt,
    status: e.status,
    ...(e.background ? { background: true } : {}),
    model,
    startedAt: e.startedAt,
    durationMs: Math.max(0, e.endedAt - e.startedAt),
    tokens: { ...t, total },
    cost: Math.round(cost * 1e6) / 1e6, // API list prices: an estimate, not billed
    toolCount: e.stepCount,
    steps: e.steps.slice(-SHOWN_STEPS),
    answer: e.answer,
  };
}

// Feeds one subagent file into the ledger, line by line. Only message records are parsed.
async function feedFile(ledger, id, file) {
  try {
    for await (const line of linesWith(file, ['"type":"assistant"', '"type":"user"'])) {
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      ledger.feed(id, o);
    }
  } catch { /* unreadable: keep what was read */ }
}

async function readMeta(file) {
  try { return JSON.parse(await fs.promises.readFile(file, 'utf8')) || {}; } catch { return {}; }
}

// The subagents Claude Code kept for the sessions in these transcript files. A session's
// subagents live in a folder named after it, next to its transcript.
async function readSubagents(mainFiles) {
  const ledger = new Subagents();
  for (const main of mainFiles || []) {
    if (!main) continue;
    const dir = path.join(path.dirname(main), path.basename(main, '.jsonl'), 'subagents');
    let names;
    try { names = (await fs.promises.readdir(dir)).filter((n) => /^agent-.+\.jsonl$/.test(n)).sort(); } catch { continue; }
    for (const name of names) {
      const meta = await readMeta(path.join(dir, name.replace(/\.jsonl$/, '.meta.json')));
      const id = meta.toolUseId || `file:${name}`;
      ledger.register(id, { type: meta.agentType, description: meta.description });
      await feedFile(ledger, id, path.join(dir, name));
    }
  }
  return ledger.list();
}

// Subagents of a chat: what is on disk, with what this run has seen live taking precedence.
function mergeSubagents(saved, live) {
  const byId = new Map((saved || []).map((s) => [s.id, s]));
  for (const s of live || []) byId.set(s.id, s);
  return [...byId.values()].sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = { Subagents, readSubagents, mergeSubagents, AGENT_TOOLS, SHOWN_STEPS };
