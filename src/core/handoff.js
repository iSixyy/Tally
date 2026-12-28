'use strict';
// Turns a Claude Code chat into a clean Markdown hand-off that another AI (Cursor, Codex,
// ChatGPT…) can continue from: what was asked, files touched, commands run, where it ended
// and the last messages. Built from the transcript only, no model calls. Chats can be
// hundreds of MB, so the file is streamed and only small summaries are kept.

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_TOTAL = 40000;

// roots: real chat folders (projects/) of the accounts.
function findTranscript(roots, id) {
  if (!SESSION_ID.test(String(id))) return null;
  for (const root of roots) {
    let dirs;
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { continue; }
    for (const d of dirs) {
      const file = path.join(root, d.name, id + '.jsonl');
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

function cut(text, max) {
  const t = String(text).trim();
  return t.length > max ? t.slice(0, max).trimEnd() + ' […]' : t;
}

// Text a person typed, without tool results, command echoes or injected reminders.
function userText(content) {
  const parts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text) : [];
  const text = parts.join('\n').trim();
  if (!text) return '';
  if (/^(<command-|<local-command|<system-reminder|<task-notification|<bash-|Caveat:)/.test(text)) return '';
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

async function summarize(file) {
  const s = { asks: [], files: new Map(), commands: [], tail: [], lastClaude: '', first: null, last: null, messages: 0, model: null };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.indexOf('"type":"user"') < 0 && line.indexOf('"type":"assistant"') < 0) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain || o.isMeta || !o.message) continue;
    if (o.timestamp) { s.first = s.first || o.timestamp; s.last = o.timestamp; }
    if (o.type === 'user') {
      const text = userText(o.message.content);
      if (!text) continue;
      s.messages++;
      if (s.asks[s.asks.length - 1] !== text) s.asks.push(text);
      s.tail.push({ who: 'User', text });
    } else if (o.type === 'assistant') {
      if (o.message.model && o.message.model !== '<synthetic>') s.model = o.message.model;
      for (const c of Array.isArray(o.message.content) ? o.message.content : []) {
        if (c.type === 'text' && c.text && c.text.trim()) {
          s.messages++;
          s.lastClaude = c.text.trim();
          s.tail.push({ who: 'Claude', text: c.text.trim() });
        } else if (c.type === 'tool_use' && c.input) {
          if (EDIT_TOOLS.has(c.name) && (c.input.file_path || c.input.notebook_path)) {
            const f = c.input.file_path || c.input.notebook_path;
            s.files.set(f, (s.files.get(f) || 0) + 1);
          } else if (c.name === 'Bash' && c.input.command) {
            s.commands.push(String(c.input.command).split('\n')[0]);
            if (s.commands.length > 40) s.commands.shift();
          }
        }
      }
    }
    if (s.tail.length > 24) s.tail.splice(0, s.tail.length - 24);
    if (s.asks.length > 400) s.asks.splice(3, 1); // keep the first few and the latest
  }
  return s;
}

const day = (iso) => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '?');

// meta: { id, title, folder, account }
async function buildHandoff(file, meta = {}) {
  const s = await summarize(file);
  const out = [];
  out.push(`# Hand-off: ${meta.title || 'Claude Code chat'}`, '');
  out.push(`- **Folder:** \`${meta.folder || '?'}\``);
  if (meta.account) out.push(`- **Account:** ${meta.account}`);
  out.push(`- **Chat:** ${s.messages} messages, ${day(s.first)} → ${day(s.last)}${s.model ? ` · last model ${s.model}` : ''}`);
  if (meta.id) out.push(`- **Continue in Claude Code:** \`claude --resume ${meta.id}\` (from that folder)`);
  out.push('', '> This is a summary of a Claude Code conversation, prepared to continue the work with another assistant.', '');

  out.push('## What was asked', '');
  const asks = s.asks.length > 15 ? [...s.asks.slice(0, 3), null, ...s.asks.slice(-12)] : s.asks;
  if (!asks.length) out.push('_No messages from the user were found._');
  let n = 0;
  for (const a of asks) {
    if (a === null) { out.push(`… ${s.asks.length - 15} more requests in between …`); n = s.asks.length - 12; continue; }
    out.push(`${++n}. ${cut(a, 600).replace(/\n+/g, ' ')}`);
  }
  out.push('');

  if (s.files.size) {
    out.push('## Files changed', '');
    const files = [...s.files.entries()].sort((a, b) => b[1] - a[1]);
    for (const [f, c] of files.slice(0, 60)) out.push(`- \`${f}\`${c > 1 ? ` (${c} edits)` : ''}`);
    if (files.length > 60) out.push(`- …and ${files.length - 60} more`);
    out.push('');
  }
  if (s.commands.length) {
    out.push('## Latest commands run', '');
    for (const c of s.commands.slice(-10)) out.push(`- \`${cut(c, 200).replace(/`/g, "'")}\``);
    out.push('');
  }

  out.push('## Where it ended', '', s.lastClaude ? cut(s.lastClaude, 4000) : '_No reply from Claude was found._', '');

  out.push('## Last messages', '');
  for (const m of s.tail.slice(-8)) out.push(`**${m.who}:** ${cut(m.text, 1500)}`, '');

  let md = out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  if (md.length > MAX_TOTAL) md = md.slice(0, MAX_TOTAL).trimEnd() + '\n\n_[Truncated to keep the hand-off short.]_\n';
  return md;
}

module.exports = { findTranscript, buildHandoff, summarize };
