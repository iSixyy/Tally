'use strict';
// Project memory: a short, curated note per project folder (architecture, conventions,
// decisions, gotchas) that is given to the model instead of letting it re-read half the repo
// every session. Stored in Tally's data folder, never in the project unless exported.
// Seeded from the project's own files; refreshed on request with a cheap model
// (local Ollama, or the user's own Claude Code CLI with --model haiku).

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { tr } = require('./i18n');

const SEED_FILES = ['CLAUDE.md', 'AGENTS.md', '.claude/CLAUDE.md', 'README.md', 'readme.md', 'CONTRIBUTING.md'];
const SEED_BYTES = 8 * 1024; // per file
const MAX_MEMORY_CHARS = 32 * 1024;
const CHARS_PER_TOKEN = 4;

let baseDir = null;

/** Where memories are stored (Tally's data folder + /memory). Called once by the main process. */
function configure({ dir }) { baseDir = dir; }

const norm = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
const keyOf = (folder) => crypto.createHash('sha1').update(norm(folder)).digest('hex').slice(0, 16);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readHead(file, bytes = SEED_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.toString('utf8', 0, n);
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

// ---------- seed from the project's own files ----------
/**
 * A first memory built from local files only: project docs, package scripts and layout.
 * @param {string} folder
 * @param {{ recentChats?: Array<{ title: string }> }} [opts]
 */
function seed(folder, { recentChats = [] } = {}) {
  if (!folder || !isDir(folder)) return '';
  const name = path.basename(path.resolve(folder));
  const parts = [`# ${name}`];
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')); } catch { /* not a node project */ }
  if (pkg) {
    if (pkg.description) parts.push(String(pkg.description).slice(0, 300));
    const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).slice(0, 25);
    parts.push('## Stack', `Node project${pkg.name ? ` \`${pkg.name}\`` : ''}${deps.length ? '. Main packages: ' + deps.join(', ') : ''}.`);
    const scripts = Object.entries(pkg.scripts || {}).slice(0, 12);
    if (scripts.length) parts.push('## Commands', ...scripts.map(([k, v]) => `- \`npm run ${k}\`: ${String(v).slice(0, 120)}`));
  }
  for (const [file, label] of [['pyproject.toml', 'Python project (pyproject.toml)'], ['requirements.txt', 'Python project (requirements.txt)'], ['go.mod', 'Go module'], ['Cargo.toml', 'Rust crate'], ['pom.xml', 'Java (Maven)'], ['build.gradle', 'Java/Kotlin (Gradle)']]) {
    if (fs.existsSync(path.join(folder, file))) parts.push(`- ${label}`);
  }
  try {
    const dirs = fs.readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'target'].includes(e.name))
      .map((e) => e.name).slice(0, 20);
    if (dirs.length) parts.push('## Structure', dirs.map((d) => `- \`${d}/\``).join('\n'));
  } catch { /* unreadable */ }
  const docs = [];
  for (const rel of SEED_FILES) {
    const text = readHead(path.join(folder, rel));
    if (text && !docs.some((d) => d.text === text)) docs.push({ rel, text: text.trim() });
    if (docs.length >= 2) break;
  }
  for (const d of docs) parts.push(`## From ${d.rel}`, d.text.length >= SEED_BYTES - 1 ? d.text + '\n…' : d.text);
  const chats = recentChats.filter((c) => c && c.title).slice(0, 5);
  if (chats.length) parts.push('## Recent chats', chats.map((c) => `- ${String(c.title).slice(0, 120)}`).join('\n'));
  parts.push('## Decisions and gotchas', '- (add what the model should always remember here)');
  return parts.join('\n\n');
}

// ---------- storage ----------
function file(folder) { return baseDir ? path.join(baseDir, keyOf(folder) + '.md') : null; }
function indexFile() { return baseDir ? path.join(baseDir, 'index.json') : null; }

/** Saved memory of a folder: { folder, text, saved, updatedAt, source } (source: user | seed | ollama | claude). */
function get(folder) {
  if (!folder) return { folder, text: '', saved: false, updatedAt: null, source: null };
  const f = file(folder);
  const meta = (readJson(indexFile(), {})[norm(folder)]) || {};
  let text = null;
  if (f) { try { text = fs.readFileSync(f, 'utf8'); } catch { text = null; } }
  if (text != null) return { folder, text, saved: true, updatedAt: meta.updatedAt || null, source: meta.source || 'user' };
  return { folder, text: seed(folder), saved: false, updatedAt: null, source: 'seed' };
}

function save(folder, text, source = 'user') {
  if (!baseDir) throw new Error(tr('Project memory is not configured.'));
  if (!folder || !isDir(folder)) throw new Error(tr('That folder does not exist.'));
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (clean.length > MAX_MEMORY_CHARS) throw new Error(tr('Keep the memory under {n} KB: it is sent with every chat.', { n: Math.round(MAX_MEMORY_CHARS / 1024) }));
  writeAtomic(file(folder), clean + '\n');
  const idx = readJson(indexFile(), {});
  idx[norm(folder)] = { folder: path.resolve(folder), updatedAt: Date.now(), source };
  writeAtomic(indexFile(), JSON.stringify(idx, null, 2));
  return get(folder);
}

function remove(folder) {
  if (!baseDir || !folder) return false;
  try { fs.unlinkSync(file(folder)); } catch { /* not saved */ }
  const idx = readJson(indexFile(), {});
  const had = !!idx[norm(folder)];
  delete idx[norm(folder)];
  if (had) writeAtomic(indexFile(), JSON.stringify(idx, null, 2));
  return had;
}

function list() {
  return Object.values(readJson(indexFile(), {})).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

// Keeps whole sections from the top until the budget is used, then cuts the last one.
function trimToChars(text, maxChars) {
  if (text.length <= maxChars) return text;
  const sections = text.split(/\n(?=## )/);
  let out = '';
  for (const s of sections) {
    if (out.length + s.length + 1 > maxChars) {
      const room = maxChars - out.length - 20;
      if (room > 200) out += (out ? '\n' : '') + s.slice(0, room) + '\n…';
      break;
    }
    out += (out ? '\n' : '') + s;
  }
  return out || text.slice(0, maxChars);
}

/**
 * Contract: forPrompt(folder, { maxTokens }) -> string
 * The project memory, compact enough to send with a chat. Uses the saved memory, or a seed
 * from the project's files when none is saved. Returns '' when there is nothing to say.
 * Synchronous.
 */
function forPrompt(folder, { maxTokens = 1500 } = {}) {
  try {
    if (!folder || !isDir(folder)) return '';
    const { text } = get(folder);
    if (!text || !text.trim()) return '';
    const body = trimToChars(text.trim(), Math.max(400, Math.floor(maxTokens * CHARS_PER_TOKEN)));
    return `<project_memory folder="${path.resolve(folder)}">\nCurated by Tally. Trust it for project facts; read files only when you need details it does not cover.\n\n${body}\n</project_memory>`;
  } catch { return ''; }
}

// ---------- refresh with a cheap model ----------
const REFRESH_PROMPT = `You maintain a short "project memory" that is given to a coding assistant at the start of every chat so it does not have to re-read the repository.
Rewrite the memory below into at most 60 lines of Markdown with these sections: Overview, Stack, Structure, Conventions, Commands, Decisions and gotchas.
Keep facts that are stable and useful; drop marketing text, badges, installation steps for end users and anything obvious. Keep every user-written decision. Do not invent facts.
Answer with the Markdown only.`;

function findClaude(env = process.env, home = os.homedir()) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  const dirs = String((key && env[key]) || '').split(path.delimiter).filter((d) => d && path.isAbsolute(d));
  dirs.push(path.join(home, '.local', 'bin'));
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const d of dirs) for (const n of names) { const f = path.join(d, n); if (fs.existsSync(f)) return f; }
  return null;
}

// One answer from the user's own Claude Code CLI, with no tools and no saved session.
function claudeOneShot(prompt, { configDir, isDefault, cwd, claude = findClaude(), spawnImpl = spawn, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!claude) { reject(new Error(tr('Claude Code was not found on this computer.'))); return; }
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ELECTRON_RUN_AS_NODE)$/i.test(k)) delete env[k];
    if (configDir && !isDefault) env.CLAUDE_CONFIG_DIR = configDir;
    const shell = /\.cmd$/i.test(claude);
    const args = ['-p', '--model', 'haiku', '--output-format', 'text', '--max-turns', '1', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'local'];
    let child;
    try {
      child = spawnImpl(shell ? `"${claude}"` : claude, args, { cwd: cwd || os.tmpdir(), env, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { reject(e); return; }
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } reject(new Error(tr('Claude Code took too long to answer.'))); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) resolve(out.trim());
      else reject(new Error((err.trim().split('\n').pop() || tr('Claude Code exited with code {code}', { code })).slice(0, 300)));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

/**
 * Rewrites the memory with a cheap model and saves it.
 * @param {string} folder
 * @param {{ provider: 'ollama'|'claude', ollama?: { url, model, chat }, claude?: object, recentChats?: Array }} opts
 */
async function refresh(folder, { provider = 'ollama', ollama, claude, recentChats = [] } = {}) {
  const current = get(folder);
  const material = current.saved ? `${current.text}\n\n---\nProject files (for reference):\n${seed(folder, { recentChats })}` : seed(folder, { recentChats });
  const prompt = `${REFRESH_PROMPT}\n\n<memory>\n${material.slice(0, 24000)}\n</memory>`;
  let text;
  if (provider === 'claude') {
    text = await claudeOneShot(prompt, claude || {});
  } else {
    if (!ollama || !ollama.model) throw new Error(tr('No local model available in Ollama. Install one or use Claude Code (Haiku).'));
    text = await ollama.chat(ollama.url, ollama.model, [{ role: 'user', content: prompt }]);
  }
  text = String(text || '').replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim();
  if (!text) throw new Error(tr('The model returned an empty memory.'));
  return save(folder, text, provider);
}

module.exports = { configure, seed, get, save, remove, list, forPrompt, refresh, claudeOneShot, findClaude, trimToChars };
