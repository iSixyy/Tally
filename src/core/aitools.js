'use strict';
// Other AI coding tools on this computer, read from their own local files only:
// - Codex CLI and Gemini CLI write session logs with token counts, read incrementally.
// - Cursor and Windsurf keep usage on their servers, so only the install and the last
//   activity (folder dates, never file contents) are shown.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { StringDecoder } = require('string_decoder');
const { tr } = require('./i18n');

const KEEP_MS = 8 * 24 * 3600 * 1000;
const READ_SLICE = 4 * 1024 * 1024;
const YIELD_EVERY = 256 * 1024;

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const pause = () => new Promise((r) => setImmediate(r));

function emptyTotals() {
  return { input: 0, cached: 0, output: 0, reasoning: 0, total: 0, turns: 0 };
}

function addTotals(acc, e) {
  acc.input += e.input;
  acc.cached += e.cached;
  acc.output += e.output;
  acc.reasoning += e.reasoning;
  acc.total += e.total;
  acc.turns += 1;
}

function localDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Today, the last 7 days (by local day), and a per-model split of the week.
function summarize(events, now = Date.now()) {
  const today = emptyTotals();
  const week = emptyTotals();
  const models = {};
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(start); d.setDate(d.getDate() - i);
    days.push({ date: localDate(d), start: d.getTime(), ...emptyTotals() });
  }
  let last = 0;
  for (const e of events) {
    if (e.t > last) last = e.t;
    if (e.t < days[0].start) continue;
    addTotals(week, e);
    const m = e.model || 'unknown';
    models[m] = models[m] || emptyTotals();
    addTotals(models[m], e);
    if (e.t >= start.getTime()) addTotals(today, e);
    for (let i = days.length - 1; i >= 0; i--) if (e.t >= days[i].start) { addTotals(days[i], e); break; }
  }
  return { today, week, models, days: days.map(({ start: _s, ...rest }) => rest), lastActivity: last || null };
}

function listFiles(dir, out, test, cutoff, depth = 0) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6) listFiles(p, out, test, cutoff, depth + 1); continue; }
    if (!test(e.name)) continue;
    try {
      const st = fs.statSync(p);
      if (st.mtimeMs >= cutoff) out.push({ p, size: st.size, mtime: st.mtimeMs });
    } catch { /* vanished */ }
  }
}

// ---------- Codex CLI ----------
// ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. Each `event_msg` of type `token_count`
// carries the session's running total (`info.total_token_usage`), so a turn's usage is
// the difference from the previous total. The same records carry the plan's limits.
class CodexUsage {
  constructor(home = os.homedir()) {
    this.base = path.join(home, '.codex');
    this.root = path.join(this.base, 'sessions');
    this.files = new Map(); // path -> { offset, partial, decoder, lastTotal, model, cwd }
    this.events = [];
    this.limits = null;
  }

  installed() { return isDir(this.base); }

  async scan() {
    const cutoff = Date.now() - KEEP_MS;
    const files = [];
    listFiles(this.root, files, (n) => n.endsWith('.jsonl'), cutoff);
    let changed = false;
    for (const { p, size } of files) {
      let st = this.files.get(p);
      if (!st || size < st.offset) st = { offset: 0, partial: '', decoder: new StringDecoder('utf8'), lastTotal: null, model: null, cwd: null };
      this.files.set(p, st);
      if (size > st.offset && await this.read(p, st, size)) changed = true;
    }
    this.events = this.events.filter((e) => e.t >= cutoff);
    return changed;
  }

  async read(p, st, size) {
    let fh;
    let changed = false;
    try {
      fh = await fs.promises.open(p, 'r');
      const buf = Buffer.alloc(Math.min(READ_SLICE, size - st.offset));
      let sinceYield = 0;
      while (st.offset < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - st.offset), st.offset);
        if (!bytesRead) break;
        st.offset += bytesRead;
        const lines = (st.partial + st.decoder.write(buf.subarray(0, bytesRead))).split('\n');
        st.partial = lines.pop();
        for (const line of lines) {
          if (this.ingest(line, st)) changed = true;
          sinceYield += line.length;
          if (sinceYield > YIELD_EVERY) { sinceYield = 0; await pause(); }
        }
      }
    } catch { /* the rest is read in the next scan */ } finally {
      if (fh) await fh.close().catch(() => {});
    }
    return changed;
  }

  ingest(line, st) {
    // Message and tool records can be huge; only these three kinds matter here.
    if (!line || !/"(token_count|turn_context|session_meta)"/.test(line)) return false;
    let o;
    try { o = JSON.parse(line); } catch { return false; }
    const p = o && o.payload;
    if (!p) return false;
    if (o.type === 'session_meta') { if (typeof p.cwd === 'string') st.cwd = p.cwd; return false; }
    if (o.type === 'turn_context') { if (typeof p.model === 'string') st.model = p.model; return false; }
    if (p.type !== 'token_count') return false;
    const t = Date.parse(o.timestamp) || Date.now();
    if (p.rate_limits && p.rate_limits.primary && (!this.limits || t >= this.limits.at)) this.limits = codexLimits(p.rate_limits, t);
    const tot = p.info && p.info.total_token_usage;
    if (!tot) return false;
    const prev = st.lastTotal;
    st.lastTotal = tot;
    const d = (k) => (Number(tot[k]) || 0) - (prev ? Number(prev[k]) || 0 : 0);
    let delta = { input: d('input_tokens'), cached: d('cached_input_tokens'), output: d('output_tokens'), reasoning: d('reasoning_output_tokens'), total: d('total_tokens') };
    if (Object.values(delta).some((v) => v < 0)) {
      // The running total went down (a new base, e.g. after compaction): count it as is.
      delta = { input: Number(tot.input_tokens) || 0, cached: Number(tot.cached_input_tokens) || 0, output: Number(tot.output_tokens) || 0, reasoning: Number(tot.reasoning_output_tokens) || 0, total: Number(tot.total_tokens) || 0 };
    }
    if (!delta.total && !delta.output && !delta.input) return false; // a repeated total
    if (t < Date.now() - KEEP_MS) return false;
    // Codex counts cached input inside input_tokens; keep them apart like Claude Code does.
    this.events.push({ t, model: st.model, input: Math.max(0, delta.input - delta.cached), cached: delta.cached, output: delta.output, reasoning: delta.reasoning, total: delta.total });
    return true;
  }

  stats(now = Date.now()) {
    const s = summarize(this.events, now);
    const sessions = [...this.files.values()].filter((f) => f.lastTotal).length;
    return { ...s, sessions, limits: this.limits };
  }
}

function codexLimits(rl, at) {
  const win = (w) => (w && typeof w.used_percent === 'number'
    ? { usedPercent: w.used_percent, windowMinutes: Number(w.window_minutes) || null, resetsAt: w.resets_at ? Number(w.resets_at) * 1000 : null }
    : null);
  return { plan: typeof rl.plan_type === 'string' ? rl.plan_type : null, primary: win(rl.primary), secondary: win(rl.secondary), at };
}

// ---------- Gemini CLI ----------
// ~/.gemini/tmp/<project hash>/chats/session-*.json (one JSON document, or JSON lines in
// some versions). Gemini messages carry `tokens: { input, output, cached, thoughts, tool, total }`.
// Files are rewritten as the chat grows, so a changed file is read again in full.
class GeminiUsage {
  constructor(home = os.homedir()) {
    this.base = path.join(home, '.gemini');
    this.root = path.join(this.base, 'tmp');
    this.files = new Map(); // path -> { stamp, events }
  }

  installed() { return isDir(this.base); }

  async scan() {
    const cutoff = Date.now() - KEEP_MS;
    const files = [];
    listFiles(this.root, files, (n) => /\.jsonl?$/.test(n), cutoff);
    const seen = new Set();
    let changed = false;
    for (const f of files) {
      if (!/[\\/]chats[\\/]/.test(f.p)) continue;
      seen.add(f.p);
      const stamp = f.size + '|' + f.mtime;
      const prev = this.files.get(f.p);
      if (prev && prev.stamp === stamp) continue;
      let text;
      try { text = await fs.promises.readFile(f.p, 'utf8'); } catch { continue; }
      this.files.set(f.p, { stamp, events: parseGemini(text) });
      changed = true;
      await pause();
    }
    for (const p of this.files.keys()) if (!seen.has(p)) { this.files.delete(p); changed = true; }
    return changed;
  }

  stats(now = Date.now()) {
    const events = [...this.files.values()].flatMap((f) => f.events);
    return { ...summarize(events, now), sessions: [...this.files.values()].filter((f) => f.events.length).length, limits: null };
  }
}

function geminiEvent(m, fallbackTime) {
  const tk = m && m.tokens;
  if (!tk || typeof tk !== 'object') return null;
  const n = (k) => Number(tk[k]) || 0;
  const t = Date.parse(m.timestamp) || fallbackTime;
  if (!t) return null;
  const cached = n('cached');
  // Gemini reports cached tokens inside the prompt count.
  return { t, model: typeof m.model === 'string' ? m.model : null, input: Math.max(0, n('input') - cached), cached, output: n('output'), reasoning: n('thoughts'), total: n('total') || n('input') + n('output') + n('thoughts') + n('tool') };
}

function parseGemini(text) {
  let messages = [];
  let start = null;
  try {
    const doc = JSON.parse(text);
    messages = Array.isArray(doc) ? doc : Array.isArray(doc.messages) ? doc.messages : [];
    start = Date.parse(doc.startTime || doc.lastUpdated) || null;
  } catch {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (Array.isArray(o.messages)) messages.push(...o.messages);
        else messages.push(o);
      } catch { /* a partial line */ }
    }
  }
  return messages.map((m) => geminiEvent(m, start)).filter(Boolean);
}

// ---------- Cursor / Windsurf ----------
// Detection and last activity only: their usage lives on their servers. Only folder
// dates are read; nothing inside their databases (which can hold sign-in tokens).
function editorPaths(name, env = process.env, home = os.homedir()) {
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const lower = name.toLowerCase();
  return {
    installs: [
      path.join(local, 'Programs', lower),
      path.join(local, 'Programs', name),
      path.join(home, 'Applications', name + '.app'),
      '/Applications/' + name + '.app',
      path.join(home, '.' + lower),
    ],
    data: [
      path.join(appData, name, 'User'),
      path.join(home, 'Library', 'Application Support', name, 'User'),
      path.join(home, '.config', name, 'User'),
    ],
  };
}

function lastActivity(dataDir) {
  let last = 0;
  for (const sub of ['workspaceStorage', 'globalStorage', 'History']) {
    const dir = path.join(dataDir, sub);
    let entries;
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const e of entries) {
      try { last = Math.max(last, fs.statSync(path.join(dir, e)).mtimeMs); } catch { /* vanished */ }
    }
  }
  return last || null;
}

function detectEditor(name, opts = {}) {
  const p = editorPaths(name, opts.env, opts.home);
  const install = p.installs.find((x) => isDir(x) || isFile(x)) || null;
  const data = p.data.find(isDir) || null;
  return { installed: !!(install || data), lastActivity: data ? lastActivity(data) : null };
}

// ---------- all tools ----------
const DASHBOARDS = {
  codex: 'https://chatgpt.com/codex/settings/usage',
  gemini: 'https://aistudio.google.com',
  cursor: 'https://cursor.com/dashboard',
  windsurf: 'https://windsurf.com/subscription/usage',
};

class AiTools {
  constructor({ home = process.env.TALLY_HOME || os.homedir(), env = process.env } = {}) {
    this.home = home;
    this.env = env;
    this.codex = new CodexUsage(home);
    this.gemini = new GeminiUsage(home);
    this.running = null;
  }

  // Concurrent calls share one scan.
  scan() {
    if (!this.running) {
      this.running = Promise.all([
        this.codex.installed() ? this.codex.scan() : false,
        this.gemini.installed() ? this.gemini.scan() : false,
      ]).finally(() => { this.running = null; });
    }
    return this.running;
  }

  async list(now = Date.now()) {
    await this.scan();
    const tools = [];
    const local = (id, name, src, note) => {
      const installed = src.installed();
      tools.push({ id, name, kind: 'usage', installed, dashboard: DASHBOARDS[id], note, ...(installed ? src.stats(now) : {}) });
    };
    local('codex', 'Codex CLI', this.codex, tr('Tokens and plan limits from local session logs.'));
    local('gemini', 'Gemini CLI', this.gemini, tr('Tokens from local chat recordings.'));
    for (const [id, name] of [['cursor', 'Cursor'], ['windsurf', 'Windsurf']]) {
      const d = detectEditor(name, { home: this.home, env: this.env });
      tools.push({ id, name, kind: 'presence', installed: d.installed, lastActivity: d.lastActivity, dashboard: DASHBOARDS[id], note: tr('Usage is kept on its servers, not on this computer. See its dashboard.') });
    }
    return tools;
  }
}

module.exports = { AiTools, CodexUsage, GeminiUsage, parseGemini, detectEditor, summarize, DASHBOARDS };
