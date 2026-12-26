'use strict';
// What local Claude Code usage would cost on the Anthropic API ("API-equivalent").
// Subscriptions are not billed per token: this only shows the value you get from a plan.
//
// Prices in USD per million tokens, from Anthropic's model table (checked 2026-12-25).
// Cache writes use the 5-minute rate (1.25x input). Cache reads use the published rate where
// the model lists one, otherwise the standard 0.1x input.
const PRICES_AS_OF = '2026-12-25';

const TABLE = [
  // id prefix,           input, output, cacheRead
  ['claude-fable-5-2',        8,  40, 0.20],
  ['claude-mythos-5-2',       8,  40, 0.20],
  ['claude-fable-5-1',       10,  50, 0.25],
  ['claude-mythos-5-1',      10,  50, 0.25],
  ['claude-fable-5',         10,  50, null],
  ['claude-opus-5-6',         4,  20, 0.20],
  ['claude-opus-5-5',         4,  20, 0.20],
  ['claude-opus-5',           5,  25, null],
  ['claude-opus-4-8',         5,  25, null],
  ['claude-opus-4-7',         5,  25, null],
  ['claude-opus-4-6',         5,  25, null],
  ['claude-sonnet-5-6',       2,  10, 0.10],
  ['claude-sonnet-5-5',       2,  10, 0.10],
  ['claude-sonnet-5',         2,  10, null],
  ['claude-sonnet-4-6',       3,  15, null],
  ['claude-haiku-5-5',      0.10, 0.50, null],
  ['claude-haiku-4-5',        1,   5, null],
].map(([prefix, input, output, cacheRead]) => ({
  prefix,
  input,
  output,
  cacheWrite: input * 1.25,
  cacheRead: cacheRead == null ? input * 0.1 : cacheRead,
}));

// Longest prefix first, so "claude-opus-5-5" wins over "claude-opus-5".
const BY_PREFIX = [...TABLE].sort((a, b) => b.prefix.length - a.prefix.length);

// The one place that names the current model of each family. The API engine, the weekly
// summary, the hub's labels and the price lookups all read it, so a new model is one edit.
const CURRENT_MODELS = Object.freeze({
  opus: 'claude-opus-5-6',
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
});

// Unknown versions of a family are priced like its newest model.
const FAMILY_DEFAULT = {
  fable: 'claude-fable-5-2',
  mythos: 'claude-mythos-5-2',
  ...CURRENT_MODELS,
};

const known = new Map(); // model -> price: this runs for every request of the week
function priceFor(model) {
  if (!known.has(model)) known.set(model, lookUp(model));
  return known.get(model);
}

function lookUp(model) {
  const id = String(model || '').toLowerCase();
  const exact = BY_PREFIX.find((p) => id === p.prefix || id.startsWith(p.prefix + '-') || id.startsWith(p.prefix + '['));
  if (exact) return exact;
  const family = Object.keys(FAMILY_DEFAULT).find((f) => id.includes(f));
  return family ? TABLE.find((p) => p.prefix === FAMILY_DEFAULT[family]) : null;
}

// Writing to the cache for an hour costs twice the input price instead of 1.25 times.
const longWrite = (r, p) => (r.cacheWrite1h || 0) * (p.input * 2 - p.cacheWrite);

// Cost in USD of one usage record { model, input, output, cacheWrite, cacheRead, cacheWrite1h? }.
function recordCost(r) {
  const p = priceFor(r.model);
  if (!p) return 0;
  return ((r.input || 0) * p.input + (r.output || 0) * p.output
    + (r.cacheWrite || 0) * p.cacheWrite + (r.cacheRead || 0) * p.cacheRead + longWrite(r, p)) / 1e6;
}

// What the prompt cache saved on one record: cached tokens cost less than new input, minus
// what writing them to the cache cost on top. Can be negative for a short chat.
function cacheSaving(r) {
  const p = priceFor(r.model);
  if (!p) return 0;
  return ((r.cacheRead || 0) * (p.input - p.cacheRead) - (r.cacheWrite || 0) * (p.cacheWrite - p.input) - longWrite(r, p)) / 1e6;
}

// Sums cost of records (an iterable) per window start: { key: startMs } -> { key: usd }.
function costsSince(records, starts) {
  const out = {};
  for (const k of Object.keys(starts)) out[k] = 0;
  for (const r of records) {
    const c = recordCost(r);
    if (!c) continue;
    for (const [k, start] of Object.entries(starts)) if (r.t >= start) out[k] += c;
  }
  return out;
}

module.exports = { PRICES_AS_OF, TABLE, CURRENT_MODELS, priceFor, recordCost, cacheSaving, costsSince };
