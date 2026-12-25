'use strict';
// How much re-reading Tally's own chats avoid. When a chat is compacted or branched, every
// later request sends a small context instead of the old one; the difference is counted per
// request, from the sizes Claude reports. It is an estimate, kept on the low side: the first
// request after the change sets the difference (so instructions and tools, which are sent
// either way, are not counted), and the context a chat "would have had" never goes over 200K,
// where Claude Code compacts by itself. What the summaries cost is subtracted.

const fs = require('fs');
const path = require('path');
const { priceFor, recordCost } = require('../pricing');

const CEILING = 200000;
const KEEP_DAYS = 90;
const KINDS = ['compact', 'branch'];

function localDate(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

const requestContext = (u) => (Number(u.input) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0);

// Marks a chat whose context was just replaced: `before` is the size it had.
function startSaving(saving, kind, before) {
  return { compact: 0, branch: 0, ...saving, wait: { kind, before: Number(before) || 0 } };
}

// One request of the chat: the tokens it did not have to read again, by reason.
function countRequest(saving, context) {
  const s = { compact: 0, branch: 0, ...saving };
  if (s.wait) {
    s[s.wait.kind] += Math.max(0, s.wait.before - context);
    delete s.wait;
  }
  const offset = s.compact + s.branch;
  const total = Math.min(offset, Math.max(0, CEILING - context));
  const avoided = {};
  for (const k of KINDS) avoided[k] = offset ? Math.round((total * s[k]) / offset) : 0;
  return { saving: s, avoided };
}

class Savings {
  constructor(userData) {
    this.file = path.join(userData, 'savings.json');
    this.data = { version: 1, since: null, days: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && raw.days && typeof raw.days === 'object') this.data = { ...this.data, ...raw };
    } catch { /* nothing counted yet, or unreadable: start again */ }
  }

  day() {
    const d = localDate();
    if (!this.data.since) this.data.since = Date.now();
    if (!this.data.days[d]) this.data.days[d] = { compact: 0, branch: 0, usd: 0, spentTokens: 0, spentUsd: 0 };
    return this.data.days[d];
  }

  save() {
    const keep = Object.keys(this.data.days).sort().slice(-KEEP_DAYS);
    this.data.days = Object.fromEntries(keep.map((k) => [k, this.data.days[k]]));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch { /* counting never gets in the way of a chat */ }
  }

  // Counts one request and returns the chat's new `saving`, or null when it has none.
  request(saving, usage, model) {
    if (!saving) return null;
    const r = countRequest(saving, requestContext(usage));
    const tokens = r.avoided.compact + r.avoided.branch;
    if (tokens) {
      const d = this.day();
      d.compact += r.avoided.compact;
      d.branch += r.avoided.branch;
      const p = priceFor(model);
      d.usd += p ? (tokens * p.cacheRead) / 1e6 : 0; // it would have been read from the cache
      this.save();
    }
    return r.saving;
  }

  // What writing a summary used.
  spent(usage, model) {
    if (!usage) return;
    const d = this.day();
    d.spentTokens += requestContext(usage) + (Number(usage.output) || 0);
    d.spentUsd += recordCost({ ...usage, model });
    this.save();
  }

  summary(days = 7, now = new Date()) {
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
      out.push({ date, compact: 0, branch: 0, usd: 0, spentTokens: 0, spentUsd: 0, ...this.data.days[date] });
    }
    return { since: this.data.since, days: out };
  }
}

module.exports = { Savings, startSaving, countRequest, CEILING };
