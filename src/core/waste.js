'use strict';
// Waste report: where tokens go to re-reading. For each recent Claude Code chat it measures
// how much of every message was the old context read again (cache reads), how big the context
// got, how much a context budget would have avoided, and which tool outputs bloated it.
// Reads local transcripts only, incrementally (unchanged files are not read again).

const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { isLabel } = require('./chat/attachments');
const I18N = require('./i18n');

const { tr } = I18N;

const DAY = 24 * 3600 * 1000;
const SLICE = 4 * 1024 * 1024;
const CHARS_PER_TOKEN = 4;
const DEFAULT_BUDGET = 60000;

const cache = new Map(); // file -> { key, info }

function listTranscripts(root, cutoff) {
  const out = [];
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    let names;
    try { names = fs.readdirSync(path.join(root, d.name)).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const n of names) {
      const p = path.join(root, d.name, n);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs >= cutoff && st.size > 0) out.push({ p, size: st.size, mtime: st.mtimeMs });
      } catch { /* vanished */ }
    }
  }
  return out;
}

function toolResultChars(content) {
  if (typeof content === 'string') return content.length;
  if (Array.isArray(content)) return content.reduce((s, c) => s + (c && typeof c.text === 'string' ? c.text.length : 0), 0);
  return 0;
}

// Reads one transcript and measures it. Bounded memory: only per-message numbers are kept.
async function analyze(file, { budget = DEFAULT_BUDGET } = {}) {
  const usage = new Map(); // message id -> usage (streamed lines repeat the same message)
  const toolNames = new Map(); // tool_use id -> name
  const tools = [];
  let cwd = null;
  let title = null;
  let firstPrompt = null;
  let fh;
  try {
    fh = await fs.promises.open(file, 'r');
    const { size } = await fh.stat();
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.alloc(Math.min(SLICE, size || 1));
    let partial = '';
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - offset), offset);
      if (!bytesRead) break;
      offset += bytesRead;
      const lines = (partial + decoder.write(buf.subarray(0, bytesRead))).split('\n');
      partial = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const interesting = line.includes('"usage"') || line.includes('"tool_result"') || line.includes('"tool_use"') || line.includes('title"') || (!cwd && line.includes('"cwd"')) || (!firstPrompt && line.includes('"user"'));
        if (!interesting) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        if (!o || typeof o !== 'object') continue;
        if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
        if (o.type === 'custom-title' && o.customTitle) title = o.customTitle;
        if (o.type === 'ai-title' && o.aiTitle && !title) title = o.aiTitle;
        const m = o.message;
        if (!m) continue;
        if (o.type === 'assistant') {
          if (m.usage) usage.set(m.id || o.uuid || String(usage.size), m.usage);
          for (const c of Array.isArray(m.content) ? m.content : []) if (c && c.type === 'tool_use' && c.id) toolNames.set(c.id, c.name || 'tool');
        } else if (o.type === 'user') {
          if (!firstPrompt && typeof m.content === 'string' && !o.isMeta) firstPrompt = m.content.slice(0, 120);
          for (const c of Array.isArray(m.content) ? m.content : []) {
            if (!c || c.type !== 'tool_result') continue;
            const chars = toolResultChars(c.content);
            if (chars > 2000) tools.push({ tool: toolNames.get(c.tool_use_id) || 'tool', chars });
          }
          if (!firstPrompt && Array.isArray(m.content)) {
            const t = m.content.find((c) => c && c.type === 'text' && typeof c.text === 'string' && !isLabel(c.text));
            if (t && !o.isMeta) firstPrompt = t.text.slice(0, 120);
          }
        }
      }
      await new Promise((r) => setImmediate(r));
    }
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
  let input = 0; let cacheRead = 0; let cacheWrite = 0; let output = 0; let maxContext = 0; let lastContext = 0; let avoidable = 0;
  for (const u of usage.values()) {
    const i = u.input_tokens || 0; const r = u.cache_read_input_tokens || 0; const w = u.cache_creation_input_tokens || 0;
    input += i; cacheRead += r; cacheWrite += w; output += u.output_tokens || 0;
    const ctx = i + r + w;
    lastContext = ctx;
    if (ctx > maxContext) maxContext = ctx;
    if (ctx > budget) avoidable += ctx - budget;
  }
  tools.sort((a, b) => b.chars - a.chars);
  const sent = input + cacheRead + cacheWrite;
  return {
    turns: usage.size, input, cacheRead, cacheWrite, output, maxContext, lastContext, avoidable,
    rereadRatio: sent ? cacheRead / sent : 0,
    topTools: tools.slice(0, 3).map((t) => ({ tool: t.tool, tokens: Math.round(t.chars / CHARS_PER_TOKEN) })),
    cwd, title: title || firstPrompt || null,
  };
}

function suggestionsFor(c, budget) {
  const out = [];
  if (c.maxContext > 2 * budget && c.turns >= 15) {
    out.push({ kind: 'compact', text: tr('Each message re-read up to {n} tokens. Compact it or start a fresh chat from a summary; a {budget} budget would have avoided about {avoidable}.', { n: I18N.about(c.maxContext), budget: I18N.about(budget), avoidable: I18N.about(c.avoidable) }) });
  }
  const big = c.topTools.find((t) => t.tokens >= 8000);
  if (big) out.push({ kind: 'trim', text: tr("A {tool} output of about {n} tokens stayed in the context and was re-read every message after it. Trim long outputs, or let the model fetch snippets with Tally's search_code.", { tool: big.tool, n: I18N.about(big.tokens) }) });
  if (c.turns >= 80) out.push({ kind: 'split', text: tr('{n} replies in one chat. Split work into shorter chats that start from the project memory.', { n: I18N.number(c.turns) }) });
  if (c.rereadRatio >= 0.9 && c.cacheRead >= 2e6) out.push({ kind: 'memory', text: tr('Almost everything sent was old context. A curated project memory lets new chats start small.') });
  return out;
}


/**
 * Builds the report for the chat folders given (real `projects` folders, deduplicated).
 * @param {string[]} roots
 * @param {{ days?: number, budget?: number, limit?: number }} [opts]
 */
async function report(roots, { days = 14, budget = DEFAULT_BUDGET, limit = 15 } = {}) {
  const cutoff = Date.now() - days * DAY;
  const seen = new Set();
  const chats = [];
  for (const root of [...new Set(roots.filter(Boolean))]) {
    for (const t of listTranscripts(root, cutoff)) {
      const key = t.size + '|' + t.mtime + '|' + budget;
      let hit = cache.get(t.p);
      if (!hit || hit.key !== key) {
        try { hit = { key, info: await analyze(t.p, { budget }) }; } catch { continue; }
        cache.set(t.p, hit);
      }
      seen.add(t.p);
      if (!hit.info.turns) continue;
      const id = path.basename(t.p, '.jsonl');
      chats.push({ id, file: t.p, folder: hit.info.cwd ? path.resolve(hit.info.cwd) : null, lastUsed: t.mtime, ...hit.info, suggestions: suggestionsFor(hit.info, budget) });
    }
  }
  for (const f of cache.keys()) if (!seen.has(f)) cache.delete(f);
  const projects = new Map();
  for (const c of chats) {
    const k = c.folder || '(unknown folder)';
    const p = projects.get(k) || { folder: c.folder, chats: 0, cacheRead: 0, input: 0, avoidable: 0, maxContext: 0 };
    p.chats++; p.cacheRead += c.cacheRead; p.input += c.input + c.cacheWrite; p.avoidable += c.avoidable; p.maxContext = Math.max(p.maxContext, c.maxContext);
    projects.set(k, p);
  }
  const totals = chats.reduce((s, c) => ({
    chats: s.chats + 1, cacheRead: s.cacheRead + c.cacheRead, fresh: s.fresh + c.input + c.cacheWrite, output: s.output + c.output, avoidable: s.avoidable + c.avoidable,
  }), { chats: 0, cacheRead: 0, fresh: 0, output: 0, avoidable: 0 });
  totals.rereadRatio = totals.cacheRead + totals.fresh ? totals.cacheRead / (totals.cacheRead + totals.fresh) : 0;
  return {
    generatedAt: Date.now(), days, budget, totals,
    projects: [...projects.values()].sort((a, b) => b.avoidable - a.avoidable).slice(0, 10),
    chats: chats.sort((a, b) => b.avoidable - a.avoidable || b.maxContext - a.maxContext).slice(0, limit).map(({ file, ...c }) => c),
  };
}

module.exports = { report, analyze, suggestionsFor, DEFAULT_BUDGET };
