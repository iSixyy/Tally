'use strict';
// A chat as Markdown: what was asked and answered, in order, with the tools Claude used
// named but not their output (that can be thousands of lines). Permission prompts and
// empty rows are left out.

function stamp(at) {
  const d = at ? new Date(at) : null; // a timestamp in ms, or an ISO string
  if (!d || Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return ` · ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// One tool, with what it worked on: the command, the file or the pattern.
function toolLine(t) {
  const input = t && t.input && typeof t.input === 'object' ? t.input : {};
  const what = input.command || input.file_path || input.path || input.pattern || input.url || input.query || '';
  const short = String(what).replace(/\s+/g, ' ').trim().slice(0, 160);
  return `- ${(t && t.name) || 'tool'}${short ? `: \`${short.replace(/`/g, "'")}\`` : ''}`;
}

const quote = (text) => String(text).trim().split('\n').map((l) => `> ${l}`).join('\n');

// chat: { title, folder, model, engine, createdAt }; messages: as the chat page shows them.
function chatToMarkdown(chat, messages) {
  const c = chat || {};
  const out = [`# ${String(c.title || 'Chat').replace(/\s+/g, ' ').trim()}`, ''];
  const meta = [c.folder && `Folder: ${c.folder}`, c.model && `Model: ${c.model}`, c.engine === 'api' ? 'Engine: Anthropic API' : c.engine ? 'Engine: Claude Code' : null].filter(Boolean);
  if (meta.length) out.push(meta.join('  \n'), ''); // two spaces: a line break inside the paragraph
  for (const m of messages || []) {
    if (!m) continue;
    const text = String(m.text || '').trim();
    if (m.role === 'user') {
      out.push(`## You${stamp(m.at)}`, '');
      if (text) out.push(text, '');
      if (m.attachments && m.attachments.length) out.push(`Attached: ${m.attachments.map((a) => a.name || 'file').join(', ')}`, '');
    } else if (m.role === 'assistant') {
      out.push(`## Claude${m.model ? ` (${m.model})` : ''}${stamp(m.at)}`, '');
      if (text) out.push(text, '');
    } else if (m.role === 'summary') {
      const summary = String(m.summary || m.text || '').trim();
      out.push('> Context compacted. Summary:', summary ? quote(summary) : '> (empty)', '');
    } else if (m.role === 'error') {
      if (text) out.push(`> Error: ${text}`, '');
    } else if (m.role === 'notice') {
      if (text) out.push(`> ${text}`, '');
    }
    const tools = (m.tools || []).filter(Boolean);
    if (tools.length && m.role !== 'user') out.push('Tools:', ...tools.map(toolLine), '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

module.exports = { chatToMarkdown, toolLine };
