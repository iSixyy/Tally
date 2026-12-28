'use strict';
// Reads a Claude Code chat (one JSONL file per session) into the messages Tally's chat view
// shows, and into a bounded plain-text digest used to write compaction summaries.
// Files can be hundreds of MB, so they are streamed and only the last messages are kept.

const fs = require('fs');
const readline = require('readline');
const { isLabel, fromContent, attachedBlocks } = require('./attachments');
const { changesOf } = require('./changes');
const { linesWith } = require('../lines');

const MAX_MESSAGES = 400;
const TOOL_OUTPUT_SHOWN = 4000;

function cut(text, max) {
  const t = String(text == null ? '' : text);
  return t.length > max ? { text: t.slice(0, max), truncated: true } : { text: t, truncated: false };
}

const typed = (content) => (typeof content === 'string' ? [content]
  : Array.isArray(content) ? content.filter((c) => c && c.type === 'text' && !isLabel(String(c.text))).map((c) => c.text) : []).join('\n').trim();

// Text a person typed, without tool results, command echoes or injected reminders.
function userText(content) {
  const text = typed(content);
  if (!text) return '';
  if (/^(<command-|<local-command|<bash-|Caveat:|\[Request interrupted by user)/.test(text)) return '';
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

// A message that was a command is saved as tags. The ones that are a prompt for Claude start
// with <command-message>; the rest run inside Claude Code, and what they print comes next.
const tag = (text, name) => ((new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text) || [])[1] || '').trim();
function commandOf(text) {
  const name = tag(text, 'command-name');
  if (!/^\/\S+$/.test(name)) return null;
  return { text: `${name} ${tag(text, 'command-args')}`.trim(), prompt: text.startsWith('<command-message>') };
}

// What a command printed, as Markdown: without the colours of the terminal, and as code when
// it is laid out in columns.
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[\\d;?]*[A-Za-z]`, 'g');
function printed(text) {
  const raw = String(text || '').trim();
  const out = raw.replace(COLOURS, '');
  const columns = out !== raw || /\S {3,}\S/.test(out);
  return columns && !/^(#{1,3} |\|)/m.test(out) ? '```\n' + out + '\n```' : out;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && c.type === 'text' ? c.text : c && c.type === 'image' ? '[image]' : '')).join('\n');
  return '';
}

// Usage of one assistant message, as Tally reports it everywhere. sentAt: when its request
// went out (ms). cacheMinutes: how long Claude keeps what it wrote to the cache then, 60 on a
// subscription and 5 on the API; missing when the answer does not say.
function usageOf(u, sentAt) {
  if (!u) return null;
  const input = Number(u.input_tokens) || 0;
  const cacheRead = Number(u.cache_read_input_tokens) || 0;
  const cacheWrite = Number(u.cache_creation_input_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  const wrote = u.cache_creation || {};
  const hour = Number(wrote.ephemeral_1h_input_tokens) || 0;
  const short = Number(wrote.ephemeral_5m_input_tokens) || 0;
  return {
    input, cacheRead, cacheWrite, output, contextTokens: input + cacheRead + cacheWrite + output,
    ...(hour || short ? { cacheMinutes: hour >= short ? 60 : 5 } : {}),
    ...(sentAt ? { sentAt } : {}),
  };
}

// The files of a message for showing it: pictures by id when there is a store for them, the
// rest as named files.
function shownFiles(content, store) {
  const all = fromContent(content);
  const images = store ? store.fromBlocks(content) : [];
  const attachments = images.length ? all.filter((a) => a.kind !== 'image') : all;
  return { ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}) };
}

// The end of a command that ran inside Claude Code. It is shown when it printed something to
// read, like /context; "Set model to Opus" is not. local: Claude did not write it.
function ranCommand(state, o, text) {
  const asked = state.command;
  state.command = null;
  const out = printed(tag(text, 'local-command-stdout'));
  if (!asked || !out.includes('\n')) return;
  const row = { tools: [], usage: null, local: true };
  state.messages.push({ ...row, id: asked.id, role: 'user', text: asked.text, at: asked.at },
    { ...row, id: o.uuid || `c${state.messages.length}`, role: 'assistant', text: out, at: o.timestamp || null, model: null });
}

// What an edit was asked to do, once what it did is known: the texts are in the changes.
function withoutTexts(input) {
  return Object.fromEntries(Object.entries(input).filter(([k]) => !['old_string', 'new_string', 'content', 'edits', 'new_source'].includes(k)));
}

// An agent that worked in the background ended: what it answered goes to the call that started
// it, which only said so. Returns that call, or null.
function agentEnded(state, { id, status, text }) {
  const tool = state.byToolId.get(id);
  if (!tool || !/^(Agent|Task)$/.test(tool.name)) return null;
  const out = cut(text, TOOL_OUTPUT_SHOWN);
  return Object.assign(tool, { output: out.text, truncated: out.truncated, error: status === 'failed', status: status === 'completed' ? null : 'stopped' });
}

// The notes Claude Code writes to itself when something that ran in the background is over.
const NOTE = '<task-notification>';
function readNotes(state, text) {
  for (const n of text.split(NOTE).slice(1)) agentEnded(state, { id: tag(n, 'tool-use-id'), status: tag(n, 'status'), text: tag(n, 'result') || tag(n, 'summary') });
}

// Agents that never said they ended, because Claude Code was closed before: works(id) tells
// which ones still do.
function stopAgents(messages, works = () => false) {
  for (const m of messages) for (const t of m.tools || []) if (t.status === 'background' && !works(t.id)) t.status = 'stopped';
  return messages;
}

// Applies one JSONL record (Claude Code transcript or stream-json output) to a message list.
// state: { messages, byMsgId: Map, byToolId: Map, images: ImageStore | null, sentAt: when the
//          last request went out, which in a transcript is when its message or tool result was
//          saved, command: the one that is running inside Claude Code }
function applyRecord(state, o, { keepTools = true } = {}) {
  if (!o || o.isSidechain || o.isMeta) return;
  if (o.type === 'system' && o.subtype === 'local_command') { ranCommand(state, o, String(o.content || '')); return; }
  // Claude was still working when the note came.
  if (o.type === 'attachment' && o.attachment && o.attachment.type === 'queued_command') { readNotes(state, String(o.attachment.prompt || '')); return; }
  if (!o.message) return;
  const at = o.timestamp || null;
  if (o.type === 'user') {
    const content = o.message.content;
    const said = typed(content);
    const command = commandOf(said);
    const id = o.uuid || `u${state.messages.length}`;
    if (command && !command.prompt) { state.command = { id, text: command.text, at }; return; }
    if (said.startsWith('<local-command-stdout>')) { ranCommand(state, o, said); return; }
    if (at) state.sentAt = Date.parse(at) || state.sentAt;
    if (said.startsWith(NOTE)) { readNotes(state, said); return; }
    if (Array.isArray(content)) {
      // The details of a result say nothing about which one they are of.
      const details = content.filter((c) => c && c.type === 'tool_result').length === 1 ? o.toolUseResult || o.tool_use_result : null;
      for (const c of content) {
        if (c && c.type === 'tool_result' && state.byToolId.has(c.tool_use_id)) {
          const tool = state.byToolId.get(c.tool_use_id);
          const out = cut(toolResultText(c.content), TOOL_OUTPUT_SHOWN);
          tool.output = out.text;
          tool.truncated = out.truncated;
          if (c.is_error) tool.error = true;
          if (details && details.isAsync) Object.assign(tool, { output: '', status: 'background' }); // it only says that it started
          const changes = changesOf(tool, details, { failed: !!c.is_error });
          if (changes) Object.assign(tool, { changes, input: withoutTexts(tool.input || {}) });
          const pics = state.images ? state.images.fromBlocks(c.content) : [];
          if (pics.length) { tool.images = pics; tool.output = tool.output.split('[image]').join('').trim(); }
        }
      }
    }
    const text = command ? command.text : userText(content);
    const files = shownFiles(content, state.images);
    if (text || files.images || files.attachments) state.messages.push({ id, role: 'user', text, tools: [], usage: null, at, ...files });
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
  if (m.usage && !synthetic) msg.usage = usageOf(m.usage, state.sentAt);
}

function newState(images = null) {
  return { messages: [], byMsgId: new Map(), byToolId: new Map(), images, sentAt: 0, command: null };
}

// Messages of one or more session files (a chat that was compacted spans several).
// until: id of a user message; it and everything after it are left out.
async function readMessages(files, { max = MAX_MESSAGES, images = null, until = null } = {}) {
  const state = newState(images);
  for (const file of files) {
    if (!file) continue;
    try {
      for await (const line of linesWith(file, ['"type":"user"', '"type":"assistant"', '"subtype":"local_command"', '"type":"queued_command"'])) {
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        if (until && o.uuid === until && o.type === 'user') break;
        applyRecord(state, o);
        if (state.messages.length > max * 2) {
          const drop = state.messages.splice(0, state.messages.length - max);
          for (const d of drop) state.byMsgId.delete(d.id);
        }
      }
    } catch { /* unreadable: keep what was read */ }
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
    if (m.local) continue;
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
        if (/^(Agent|Task)$/.test(t.name) && t.output) lines.push(`AGENT ANSWERED: ${cut(t.output, 2500).text}`);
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

module.exports = { findParent, shownFiles, readMessages, applyRecord, agentEnded, stopAgents, newState, usageOf, lastContext, digest, userText, printed, TOOL_OUTPUT_SHOWN };
