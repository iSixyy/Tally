'use strict';
// Keeps every plan-limit reading per account (session %, weekly %, model weekly %), so the
// app can chart their evolution and estimate the pace. Stored compactly in userData and
// bounded by age.

const fs = require('fs');
const path = require('path');

const KEEP_MS = 60 * 24 * 3600 * 1000;
const MIN_GAP = 4 * 60 * 1000; // readings closer than this replace the previous one

const round = (v) => Math.round(v * 10) / 10;

// The parts of a usage reading worth keeping: { s, w, m: { label: pct }, sr, wr }.
function compact(usage) {
  if (!usage || !usage.limits) return null;
  const point = {};
  if (usage.session) { point.s = round(usage.session.percent); point.sr = usage.session.resetsAt || null; }
  if (usage.weekly) { point.w = round(usage.weekly.percent); point.wr = usage.weekly.resetsAt || null; }
  const models = {};
  for (const l of usage.limits) {
    if (l === usage.session || l === usage.weekly || l.group !== 'weekly') continue;
    models[l.label] = round(l.percent);
  }
  if (Object.keys(models).length) point.m = models;
  return point.s == null && point.w == null && !point.m ? null : point;
}

class LimitsHistory {
  constructor(userData) {
    this.file = path.join(userData, 'limits-history.json');
    this.data = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') this.data = raw;
    } catch { /* first run or unreadable: start empty */ }
    this.saveTimer = null;
  }

  // Adds a reading taken at `t`. Returns true if the history changed.
  add(accountId, usage, t = Date.now()) {
    const point = compact(usage);
    if (!point) return false;
    point.t = t;
    const list = this.data[accountId] || (this.data[accountId] = []);
    const last = list[list.length - 1];
    if (last && t - last.t < MIN_GAP) list[list.length - 1] = point;
    else list.push(point);
    const cutoff = t - KEEP_MS;
    while (list.length && list[0].t < cutoff) list.shift();
    this.save();
    return true;
  }

  points(accountId, since = 0) {
    return (this.data[accountId] || []).filter((p) => p.t >= since);
  }

  // [{ t, v }] for one limit: 's' (session), 'w' (weekly) or a model label.
  series(accountId, key, since = 0) {
    const out = [];
    for (const p of this.points(accountId, since)) {
      const v = key === 's' || key === 'w' ? p[key] : p.m && p.m[key];
      if (v != null) out.push({ t: p.t, v });
    }
    return out;
  }

  // Averages readings into `buckets` slots between since and until, for charts.
  buckets(accountId, since, until, count) {
    const size = (until - since) / count;
    const slots = Array.from({ length: count }, (_, i) => ({ t: since + i * size, s: [], w: [] }));
    for (const p of this.points(accountId, since)) {
      const i = Math.min(count - 1, Math.floor((p.t - since) / size));
      if (i < 0) continue;
      if (p.s != null) slots[i].s.push(p.s);
      if (p.w != null) slots[i].w.push(p.w);
    }
    const max = (a) => (a.length ? Math.max(...a) : null);
    return slots.map((x) => ({ t: Math.round(x.t), s: max(x.s), w: max(x.w) }));
  }

  remove(accountId) {
    delete this.data[accountId];
    this.save();
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 1000);
  }

  flush() {
    clearTimeout(this.saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('limits history save failed', e);
    }
  }
}

module.exports = { LimitsHistory, compact, KEEP_MS };
