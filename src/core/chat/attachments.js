'use strict';
// Files attached to a chat message. What a file is comes from its content, not only from its
// name, and it is checked against what the chosen model can really read before anything is
// sent. Small text files travel inside the message; a big one is handed to Claude Code by
// path, so it reads only the parts it needs.

const crypto = require('crypto');
const path = require('path');
const I18N = require('../i18n');

const { tr, mark } = I18N;

const MB = 1024 * 1024;
const MAX_TOTAL = 20 * MB; // the API takes 32 MB per request, and base64 adds a third
const MAX_IMAGE = 3.75 * MB; // 5 MB once encoded; the window shrinks bigger ones first
const MAX_INLINE_CHARS = 100000; // about 25K tokens
const MAX_TEXT_CHARS = 400000; // all the text files of one message
const MAX_FILES = 20;
const MAX_KEPT = 200 * MB; // files waiting to be sent, or for their answer
const MAX_SHOWN_IMAGE = 400000; // characters of base64 still worth sending to the window

// Every Claude model that Claude Code offers reads these. API models report their own.
const CLAUDE_ACCEPTS = Object.freeze({ image: true, pdf: true, text: true });

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const BY_EXTENSION = {
  audio: 'mp3 wav ogg oga opus flac m4a aac wma aiff mid midi',
  video: 'mp4 mov mkv avi webm wmv m4v mpg mpeg flv',
  office: 'doc docx xls xlsx ppt pptx odt ods odp pages numbers',
  archive: 'zip rar 7z gz tar tgz bz2 xz',
  imageOther: 'heic heif tif tiff bmp avif ico psd raw cr2 nef',
};
const KIND_OF = new Map(Object.entries(BY_EXTENSION).flatMap(([kind, list]) => list.split(' ').map((e) => [e, kind])));
const KIND_NAME = { audio: mark('audio'), video: mark('video'), office: mark('Office documents'), archive: mark('compressed files'), imageOther: mark('images in this format'), image: mark('images'), pdf: mark('PDFs'), text: mark('text files'), other: mark('this type of file') };
const HINT = { office: mark('Export it as PDF or text first.'), imageOther: mark('Save it as PNG or JPG first.'), archive: mark('Extract it and attach the files you need.') };

const extOf = (name) => (/\.([a-z0-9]{1,10})$/i.exec(String(name || '')) || ['', ''])[1].toLowerCase();

// A name that is safe inside the labels Tally writes in the message.
function cleanName(name) {
  // eslint-disable-next-line no-control-regex -- control characters are what is being removed
  return path.win32.basename(String(name || '')).replace(/[\u0000-\u001f<>"[\]]/g, '_').slice(0, 160) || 'file';
}

function imageType(b) {
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  const head = b.toString('latin1', 0, 12);
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

// The text of a file, or null when it is not text.
function textOf(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  if (b.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* not UTF-8 */ }
  let control = 0;
  const n = Math.min(b.length, 65536);
  for (let i = 0; i < n; i++) if (b[i] < 32 && b[i] !== 9 && b[i] !== 10 && b[i] !== 13) control++;
  return control ? null : new TextDecoder('windows-1252').decode(b);
}

function classify(name, bytes) {
  const mime = imageType(bytes);
  if (mime) return { kind: 'image', mime };
  if (bytes.subarray(0, 1024).includes('%PDF-')) return { kind: 'pdf', mime: 'application/pdf' };
  const kind = KIND_OF.get(extOf(name));
  // Some of these can pass for text when they are tiny, so the name decides first.
  if (kind) return { kind, mime: null };
  const text = textOf(bytes);
  return text == null ? { kind: 'other', mime: null } : { kind: 'text', mime: 'text/plain', text };
}

function acceptsText(accepts) {
  const list = [accepts.image && tr('images (PNG, JPG, GIF, WebP)'), accepts.pdf && tr('PDFs'), accepts.text && tr('text and code files')].filter(Boolean);
  return list.length ? I18N.list(list) : tr('text messages only');
}

// Why this model cannot read the file, or null when it can.
function refusal(file, { label, accepts } = {}) {
  const can = accepts || CLAUDE_ACCEPTS;
  if (can[file.kind]) return null;
  const ext = extOf(file.name);
  const kind = tr(KIND_NAME[file.kind] || KIND_NAME.other) + (ext ? ` (.${ext})` : '');
  return tr("{model} can't read {kind}. It accepts {list}.", { model: label || tr('This model'), kind, list: acceptsText(can) }) + (HINT[file.kind] ? ` ${tr(HINT[file.kind])}` : '');
}

const sizeText = (n) => (n >= MB ? I18N.number(n / MB, 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const validThumb = (t) => (typeof t === 'string' && t.length < 80000 && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(t) ? t : null);

// Files waiting to be sent, kept here so the window only handles their ids.
class Tray {
  constructor() { this.files = new Map(); }

  // `size` is the real size when `data` is only the start of a very big file.
  add({ name, data, size, path: file, thumb, width, height }, { engine = 'cli', label, accepts } = {}) {
    const bytes = Buffer.from(data || []);
    const clean = cleanName(name);
    if (!bytes.length) throw new Error(tr('{name} is empty.', { name: clean }));
    const { kind, mime, text } = classify(clean, bytes);
    const f = { id: crypto.randomUUID(), name: clean, kind, mime, size: Math.max(bytes.length, Number(size) || 0), thumb: kind === 'image' ? validThumb(thumb) : null, tokens: null, byPath: null };
    const no = refusal(f, { label, accepts });
    if (no) throw new Error(no);
    if (kind === 'image' && bytes.length > MAX_IMAGE) throw new Error(tr('{name} is too big for an image ({size}, the limit is {max}).', { name: clean, size: sizeText(bytes.length), max: sizeText(MAX_IMAGE) }));
    if (f.size > MAX_TOTAL && kind !== 'text') throw new Error(tr('{name} is too big ({size}, the limit is {max}).', { name: clean, size: sizeText(f.size), max: sizeText(MAX_TOTAL) }));
    if (kind === 'text') {
      f.tokens = Math.ceil(Math.max(text.length, f.size > bytes.length ? f.size : 0) / 4);
      if (f.tokens * 4 <= MAX_INLINE_CHARS) f.text = text;
      else if (engine === 'cli' && file && path.isAbsolute(String(file))) { f.byPath = String(file); f.tokens = 50; } else throw new Error(tr("{name} is too long to send whole (about {n}K tokens). Put it in the chat's folder and ask about it, so only the parts needed are read.", { name: clean, n: Math.round(f.tokens / 1000) }));
    } else f.data = bytes.toString('base64');
    if (kind === 'image' && width > 0 && height > 0) f.tokens = imageTokens(width, height);
    this.files.set(f.id, f);
    this.trim();
    return Tray.meta(f);
  }

  // Forgets the oldest files when too much is kept.
  trim() {
    const weight = (f) => (f.data || f.text || '').length;
    let kept = [...this.files.values()].reduce((s, f) => s + weight(f), 0);
    for (const [id, f] of this.files) {
      if ((kept <= MAX_KEPT && this.files.size <= 200) || this.files.size === 1) return;
      this.files.delete(id);
      kept -= weight(f);
    }
  }

  static meta(f) { return { id: f.id, name: f.name, kind: f.kind, size: f.size, tokens: f.tokens, thumb: f.thumb, byPath: !!f.byPath }; }

  // The files for these ids, checked against the model that will read them.
  take(ids, model = {}) {
    const list = (Array.isArray(ids) ? ids : []).map((id) => {
      const f = this.files.get(String(id));
      if (!f) throw new Error(tr('An attached file is no longer available. Attach it again.'));
      return f;
    });
    if (list.length > MAX_FILES) throw new Error(tr('Attach at most {n} files per message.', { n: MAX_FILES }));
    for (const f of list) {
      const no = refusal(f, model);
      if (no) throw new Error(`${f.name}: ${no}`);
      if (f.byPath && model.engine === 'api') throw new Error(tr('{name} is too long to send with the API engine.', { name: f.name }));
    }
    const total = list.reduce((s, f) => s + (f.byPath ? 0 : f.size), 0);
    if (total > MAX_TOTAL) throw new Error(tr('The attached files add up to {size}; the limit is {max} per message.', { size: sizeText(total), max: sizeText(MAX_TOTAL) }));
    const chars = list.reduce((s, f) => s + (f.text ? f.text.length : 0), 0);
    if (chars > MAX_TEXT_CHARS) throw new Error(tr('The attached text files add up to about {n}K tokens; the limit is {max}K per message. Send them in parts.', { n: Math.round(chars / 4000), max: MAX_TEXT_CHARS / 4000 }));
    return list;
  }

  drop(ids) { for (const id of Array.isArray(ids) ? ids : [ids]) this.files.delete(String(id)); }
}

// Message content for the files and the text: files first, each with a label that names it.
function toContent(files, text) {
  if (!files.length) return String(text);
  const out = [];
  for (const f of files) {
    if (f.byPath) out.push({ type: 'text', text: `[Attached file: ${f.name}]\nIt is long. Read only the parts you need from: ${f.byPath}` });
    else if (f.kind === 'text') out.push({ type: 'text', text: `<attached-file name="${f.name}">\n${f.text}\n</attached-file>` });
    else {
      out.push({ type: 'text', text: `[Attached ${f.kind}: ${f.name}]` });
      out.push({ type: f.kind === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: f.mime, data: f.data } });
    }
  }
  if (String(text || '').trim()) out.push({ type: 'text', text: String(text) });
  return out;
}

const LABEL = /^\[Attached (image|pdf|file): ([^\]\n]+)\](?:\nIt is long\. Read only|$)/;
const INLINE = /^<attached-file name="([^"\n]*)">\n/;
const isLabel = (text) => LABEL.test(text) || INLINE.test(text);

// The files of a saved message, for showing it again. Also reads images pasted in Claude Code.
function fromContent(content) {
  const out = [];
  let label = null;
  for (const c of Array.isArray(content) ? content : []) {
    if (!c) continue;
    if (c.type === 'text') {
      const text = String(c.text || '');
      const inline = INLINE.exec(text);
      const m = LABEL.exec(text);
      if (inline) out.push({ name: inline[1], kind: 'text', thumb: null });
      else if (m && m[1] === 'file') out.push({ name: m[2], kind: 'text', thumb: null });
      label = m && m[1] !== 'file' ? m[2] : null;
    } else if (c.type === 'image' || c.type === 'document') {
      const s = c.source || {};
      const show = c.type === 'image' && s.type === 'base64' && IMAGE_TYPES.includes(s.media_type) && typeof s.data === 'string' && s.data.length <= MAX_SHOWN_IMAGE;
      out.push({ name: label || (c.type === 'image' ? tr('Image') : tr('Document')), kind: c.type === 'image' ? 'image' : 'pdf', thumb: show ? `data:${s.media_type};base64,${s.data}` : null });
      label = null;
    }
  }
  return out;
}

// The blocks of a message that are its files, without what the user typed: an edited
// message is sent with the same files.
function attachedBlocks(content) {
  if (!Array.isArray(content)) return [];
  return content.filter((c) => c && (c.type === 'image' || c.type === 'document' || (c.type === 'text' && isLabel(String(c.text)))));
}

// What an image costs, as Claude counts it: one token per 28 x 28 patch. Standard models stop at
// 1568 tokens; the high-resolution models (Claude 4.7 and later) at 4784, so this is the upper
// bound. Attached pictures are sent at most 1568 px on the long edge (renderer/attach.js).
function imageTokens(width, height) {
  return Math.min(4784, Math.ceil(width / 28) * Math.ceil(height / 28));
}

module.exports = { attachedBlocks, imageTokens, Tray, classify, refusal, toContent, fromContent, isLabel, cleanName, CLAUDE_ACCEPTS, MAX_INLINE_CHARS, MAX_FILES };
