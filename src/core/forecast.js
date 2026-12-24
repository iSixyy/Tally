'use strict';
// Estimates when a limit would reach a target % if usage keeps its recent pace.

const HOUR = 3600 * 1000;

// How far back the pace is measured, and the shortest span that gives a usable pace.
const WINDOWS = {
  session: { lookback: 90 * 60 * 1000, minSpan: 10 * 60 * 1000, length: 5 * HOUR },
  weekly: { lookback: 24 * HOUR, minSpan: HOUR, length: 7 * 24 * HOUR },
};

// Least-squares slope of points [{ t, v }], in % per ms.
function slope(points) {
  const n = points.length;
  const mt = points.reduce((s, p) => s + p.t, 0) / n;
  const mv = points.reduce((s, p) => s + p.v, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.t - mt) * (p.v - mv);
    den += (p.t - mt) * (p.t - mt);
  }
  return den ? num / den : 0;
}

// points: readings of this limit [{ t, v }]; current: live %; resetsAt: ISO or ms.
// Returns null when there is not enough data or usage is not rising, otherwise
// { eta, target, perHour, beforeReset, already }.
function forecast(points, { kind, current, resetsAt, target, now = Date.now() }) {
  const w = WINDOWS[kind];
  if (!w || current == null) return null;
  if (current >= target) return { eta: now, target, perHour: 0, beforeReset: true, already: true };
  const reset = typeof resetsAt === 'number' ? resetsAt : Date.parse(resetsAt || '');
  const windowStart = reset ? reset - w.length : now - w.length;
  const recent = points.filter((p) => p.t >= Math.max(windowStart, now - w.lookback) && p.t <= now);
  if (recent.length < 2 || recent[recent.length - 1].t - recent[0].t < w.minSpan) return null;
  const rate = slope(recent);
  if (!(rate > 0)) return null;
  const eta = now + (target - current) / rate;
  return { eta: Math.round(eta), target, perHour: rate * HOUR, beforeReset: !reset || eta < reset, already: false };
}

// Forecasts for an account's session and weekly limits from its history.
function accountForecasts(history, accountId, usage, target, now = Date.now()) {
  const out = {};
  if (!usage) return out;
  for (const [kind, key, limit] of [['session', 's', usage.session], ['weekly', 'w', usage.weekly]]) {
    if (!limit) continue;
    const f = forecast(history.series(accountId, key, now - WINDOWS[kind].lookback), {
      kind, current: limit.percent, resetsAt: limit.resetsAt, target, now,
    });
    if (f) out[kind] = f;
  }
  return out;
}

// Lead time before the estimated time at which an early warning is sent.
const LEAD = { session: 45 * 60 * 1000, weekly: 24 * HOUR };

// True when a forecast deserves an early warning now.
function shouldWarn(f, kind, now = Date.now()) {
  return !!f && !f.already && f.beforeReset && f.eta - now <= LEAD[kind];
}

module.exports = { forecast, accountForecasts, shouldWarn, slope, WINDOWS, LEAD };
