'use strict';
// Pictures shown in chats: the ones in messages, the ones tools return and image files
// Claude points to. The page gets a small id with each message and asks for the picture only when
// it shows it, so opening a chat never sends megabytes to the window.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.avif': 'image/avif' };
const MAX_FILE = 25 * 1024 * 1024;
const MAX_CACHE = 200 * 1024 * 1024;

class ImageStore {
  constructor(maxBytes = MAX_CACHE) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.items = new Map(); // id -> { mime, data (base64) }, least recently used first
  }

  put(mime, data) {
    const id = crypto.createHash('sha256').update(data).digest('hex').slice(0, 24);
    if (this.items.has(id)) return id;
    this.items.set(id, { mime, data });
    this.bytes += data.length;
    for (const [old, it] of this.items) {
      if (this.bytes <= this.maxBytes || old === id) break;
      this.items.delete(old);
      this.bytes -= it.data.length;
    }
    return id;
  }

  get(id) {
    const it = this.items.get(id);
    if (!it) return null;
    this.items.delete(id);
    this.items.set(id, it);
    return it;
  }

  url(id) {
    const it = this.get(id);
    return it ? `data:${it.mime};base64,${it.data}` : null;
  }

  // Ids for the image blocks of a message or tool result: [{ id, mime }].
  fromBlocks(content) {
    const out = [];
    for (const c of Array.isArray(content) ? content : []) {
      const s = c && c.type === 'image' && c.source;
      if (s && s.type === 'base64' && typeof s.data === 'string' && Object.values(TYPES).includes(s.media_type)) out.push({ id: this.put(s.media_type, s.data), mime: s.media_type });
    }
    return out;
  }
}

// An image file on this computer, from a path Claude wrote. Relative paths start at the
// chat's folder. Network paths are refused: just opening one can leak a Windows sign-in.
function resolveImage(folder, file) {
  let p = String(file || '').trim();
  if (/^file:/i.test(p)) { try { p = decodeURIComponent(p.replace(/^file:[/]*/i, '')); } catch { return null; } }
  const slash = (c) => c === '/' || c === String.fromCharCode(92);
  const remote = (x) => slash(x[0]) && slash(x[1]);
  if (!p || p.length > 1000 || p.includes(String.fromCharCode(0)) || remote(p) || /^[a-z][a-z0-9+.-]+:/i.test(p)) return null;
  if (!TYPES[path.extname(p).toLowerCase()]) return null;
  const full = path.resolve(folder, p);
  if (remote(full)) return null;
  try {
    const real = fs.realpathSync.native(full);
    if (remote(real) || !TYPES[path.extname(real).toLowerCase()]) return null;
    const st = fs.statSync(real);
    return st.isFile() && st.size > 0 && st.size <= MAX_FILE ? { path: real, mime: TYPES[path.extname(real).toLowerCase()], size: st.size } : null;
  } catch { return null; }
}

module.exports = { ImageStore, resolveImage, TYPES };
