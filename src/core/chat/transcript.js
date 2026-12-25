'use strict';
// Reads a Claude Code chat (one JSONL file per session) into the messages Tally's chat view
// shows, and into a bounded plain-text digest used to write compaction summaries.
// Files can be hundreds of MB, so they are streamed and only the last messages are kept.

const fs = require('fs');
const readline = require('readline');
const { isLabel, fromContent, attachedBlocks } = require('./attachments');

const MAX_MESSAGES = 400;
const TOOL_OUTPUT_SHOWN = 4000;

function cut(text, max) {
  const t = String(text == null ? '' : text);
  return t.length > max ? { text: t.slice(0, max), truncated: true } : { text: t, truncated: false };
}

// Text a person typed, without tool results, command echoes or injected reminders.
function userText(content) {
  const parts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.filter((c) => c && c.type === 'text' && !isLabel(String(c.text))).map((c) => c.text) : [];
  const text = parts.join('\n').trim();
  if (!text) return '';
  if (/^(<command-|<local-command|<bash-|Caveat:|\[Request interrupted by user)/.test(text)) return '';
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && c.type === 'text' ? c.text : c && c.type === 'image' ? '[image]' : '')).join('\n');
  return '';
}

// Usage of one assistant message, as Tally reports it everywhere.
function usageOf(u) {
  if (!u) return null;
  const input = Number(u.input_tokens) || 0;
  const cacheRead = Number(u.cache_read_input_tokens) || 0;
  const cacheWrite = Number(u.cache_creation_input_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  return { input, cacheRead, cacheWrite, output, contextTokens: input + cacheRead + cacheWrite + output };
}

// The files of a message for showing it: pictures by id when there is a store for them, the
// rest as named files.
function shownFiles(content, store) {
  const all = fromContent(content);
  const images = store ? store.fromBlocks(content) : [];
  const attachments = images.length ? all.filter((a) => a.kind !== 'image') : all;
  return { ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}) };
}

// Applies one JSONL record (Claude Code transcript or stream-json output) to a message list.
// state: { messages, byMsgId: Map, byToolId: Map, images: ImageStore | null }
function applyRecord(state, o, { keepTools = true } = {}) {
  if (!o || o.isSidechain || o.isMeta || !o.message) return;
  const at = o.timestamp || null;
  if (o.type === 'user') {
    const content = o.message.content;
    if (Array.isArray(content)) {
      for (const c of content) {
        if (c && c.type === 'tool_result' && state.byToolId.has(c.tool_use_id)) {
          const tool = state.byToolId.get(c.tool_use_id);
          const out = cut(toolResultText(c.content), TOOL_OUTPUT_SHOWN);
          tool.output = out.text;
          tool.truncated = out.truncated;
          if (c.is_error) tool.error = true;
          const pics = state.images ? state.images.fromBlocks(c.content) : [];
          if (pics.length) { tool.images = pics; tool.output = tool.output.split('[image]').join('').trim(); }
        }
      }
    }
    const text = userText(content);
    const files = shownFiles(content, state.images);
    if (text || files.images || files.attachments) state.messages.push({ id: o.uuid || `u${state.messages.length}`, role: 'user', text, tools: [], usage: null, at, ...files });
    return;
  }
  if (o.type !== 'assistant') return;
  const m = o.message;
  // Placeholders the CLI writes after a stopped turn; its error texts are kept.
  const synthetic = m.model === '<synthetic>';
  if (synthetic && JSON.stringify(m.content).includes('No response requested.')) return;
  const key = m.id || o.uuid;
  let msg = key && state.byMsgId.get(key);
  if (!msg) {
    msg = { id: key || `a${state.messages.length}`, role: 'assistant', text: '', tools: [], usage: null, at, model: synthetic ? null : m.model || null };
    state.messages.push(msg);
    if (key) state.byMsgId.set(key, msg);
  }
  for (const c of Array.isArray(m.content) ? m.content : []) {
    if (c.type === 'text' && c.text) msg.text = msg.text ? msg.text + '\n' + c.text : c.text;
    if (c.type === 'tool_use' && keepTools) {
      const tool = { id: c.id, name: c.name, input: c.input, output: null, truncated: false };
      msg.tools.push(tool);
      state.byToolId.set(c.id, tool);
    }
  }
  if (m.usage && !synthetic) msg.usage = usageOf(m.usage);
}

function newState(images = null) {
  return { messages: [], byMsgId: new Map(), byToolId: new Map(), images };
}

// Messages of one or more session files (a chat that was compacted spans several).
// until: id of a user message; it and everything after it are left out.
async function readMessages(files, { max = MAX_MESSAGES, images = null, until = null } = {}) {
  const state = newState(images);
  for (const file of files) {
    if (!file) continue;
    let stream;
    try { stream = fs.createReadStream(file, { encoding: 'utf8' }); } catch { continue; }
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        if (line.indexOf('"type":"user"') < 0 && line.indexOf('"type":"assistant"') < 0) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        if (until && o.uuid === until && o.type === 'user') break;
        applyRecord(state, o);
        if (state.messages.length > max * 2) {
          const drop = state.messages.splice(0, state.messages.length - max);
          for (const d of drop) state.byMsgId.delete(d.id);
        }
      }
    } catch { /* unreadable: keep what was read */ } finally { stream.destroy(); }
  }
  // A message that only held (hidden) thinking has nothing to show.
  return state.messages.filter((m) => m.role !== 'assistant' || m.text || m.tools.length).slice(-max);
}

// The current context size: the last assistant message that reported usage. A summary
// replaced everything before it, so nothing older counts.
function lastContext(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].usage) return messages[i].usage.contextTokens;
    if (messages[i].role === 'summary') return Math.ceil(String(messages[i].text || '').length / 4);
  }
  return 0;
}

// A bounded plain-text digest of a conversation for the summarizer: user requests in full
// (capped), assistant text, and tool calls as one line each. Older parts are dropped first.
function digest(messages, maxChars = 60000) {
  const lines = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const names = [...(m.images && m.images.length ? ['pictures'] : []), ...(m.attachments || []).map((a) => a.name)];
      lines.push(`USER: ${names.length ? `[attached: ${names.join(', ')}] ` : ''}${cut(m.text, 3000).text}`);
    }
    else if (m.role === 'summary') lines.push(`EARLIER SUMMARY: ${cut(m.text, 8000).text}`);
    else if (m.role === 'assistant') {
      if (m.text) lines.push(`ASSISTANT: ${cut(m.text, 2500).text}`);
      for (const t of m.tools || []) {
        const target = t.input && (t.input.file_path || t.input.path || t.input.command || t.input.pattern || t.input.query);
        lines.push(`TOOL ${t.name}${target ? ' ' + cut(String(target), 200).text : ''}${t.error ? ' (failed)' : ''}`);
      }
    }
  }
  let text = lines.join('\n');
  if (text.length > maxChars) text = '[…earlier messages omitted…]\n' + text.slice(text.length - maxChars);
  return text;
}

// The record just before a user message in its session file, which is where the session is
// cut to edit that message. null when the message is not in the file.
async function findParent(file, uuid) {
  let stream;
  try { stream = fs.createReadStream(file, { encoding: 'utf8' }); } catch { return null; }
  let before = ''; // the last line with a record, for the rare message without a parent
  const uuidOf = (line) => { try { return JSON.parse(line).uuid || null; } catch { return null; } };
  try {
    for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
      if (line.includes(uuid)) {
        let o = null;
        try { o = JSON.parse(line); } catch { /* damaged line */ }
        if (o && o.uuid === uuid && o.type === 'user') return { parent: o.parentUuid || uuidOf(before), files: attachedBlocks(o.message && o.message.content) };
      }
      if (line.includes('"uuid":"') && !line.includes('"isSidechain":true')) before = line;
    }
  } catch { /* unreadable */ } finally { stream.destroy(); }
  return null;
}

module.exports = { findParent, shownFiles, readMessages, applyRecord, newState, usageOf, lastContext, digest, userText, TOOL_OUTPUT_SHOWN };
