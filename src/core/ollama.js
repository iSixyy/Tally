'use strict';
// Local models through Ollama's HTTP API. Only addresses on this computer are allowed,
// so search and summaries that use Ollama never send anything elsewhere.

const { tr } = require('./i18n');

const DEFAULT_URL = 'http://127.0.0.1:11434';

function localUrl(url) {
  let u;
  try { u = new URL(url || DEFAULT_URL); } catch { throw new Error(tr('That is not a valid address')); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(tr('Use an http address'));
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)) throw new Error(tr('Ollama must run on this computer (localhost)'));
  return u.origin;
}

async function call(base, pathname, { method = 'GET', body, timeout = 3000, signal, fetch = globalThis.fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(localUrl(base) + pathname, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([ctrl.signal, signal]) : ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      const err = new Error((data && data.error) || tr('{name} answered {status}', { name: 'Ollama', status: res.status }));
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

const isEmbedding = (m) => /embed|bge|minilm|e5-/i.test(m.name || '') || (m.details && /bert/i.test(m.details.family || ''));

// Whether Ollama runs, its installed models and the ones loaded in memory.
async function status(base = DEFAULT_URL, { fetch } = {}) {
  try {
    const [tags, ps, version] = await Promise.all([
      call(base, '/api/tags', { fetch }),
      call(base, '/api/ps', { fetch }).catch(() => ({ models: [] })),
      call(base, '/api/version', { fetch }).catch(() => null),
    ]);
    const models = ((tags && tags.models) || []).map((m) => ({
      name: m.name,
      size: Number(m.size) || 0,
      family: (m.details && m.details.family) || null,
      parameters: (m.details && m.details.parameter_size) || null,
      quantization: (m.details && m.details.quantization_level) || null,
      modifiedAt: Date.parse(m.modified_at) || null,
      embedding: isEmbedding(m),
    }));
    const loaded = ((ps && ps.models) || []).map((m) => ({
      name: m.name,
      size: Number(m.size) || 0,
      vram: Number(m.size_vram) || 0,
      expiresAt: Date.parse(m.expires_at) || null,
    }));
    return { running: true, url: localUrl(base), version: (version && version.version) || null, models, loaded };
  } catch (e) {
    return { running: false, url: (() => { try { return localUrl(base); } catch { return base; } })(), error: e.name === 'AbortError' ? tr('Not running') : e.message };
  }
}

// Embeddings for a batch of texts (POST /api/embed).
async function embed(base, model, inputs, { fetch, timeout = 120000 } = {}) {
  const data = await call(base, '/api/embed', { method: 'POST', body: { model, input: inputs }, timeout, fetch });
  const out = data && data.embeddings;
  if (!Array.isArray(out) || out.length !== inputs.length) throw new Error(tr('Ollama returned no embeddings'));
  return out;
}

// One chat completion, without streaming (POST /api/chat).
async function chat(base, model, messages, { fetch, timeout = 300000, signal } = {}) {
  const data = await call(base, '/api/chat', { method: 'POST', body: { model, messages, stream: false }, timeout, signal, fetch });
  const text = data && data.message && data.message.content;
  if (typeof text !== 'string') throw new Error(tr('Ollama returned no answer'));
  return text;
}

module.exports = { DEFAULT_URL, localUrl, status, embed, chat };
