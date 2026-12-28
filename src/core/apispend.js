'use strict';
// API spend per provider, today and this month (UTC), with the user's own keys:
// - Anthropic: Usage and Cost Analytics API (beta), Admin API key, through the official SDK.
//   Data lands within ~4 hours and can take up to 24, so "today" can be incomplete.
// - OpenAI: GET /v1/organization/costs with an admin key (daily buckets).
// - OpenRouter: GET /api/v1/key (usage of that key, today and this month).

const I18N = require('./i18n');

const { tr, mark } = I18N;

const DAY = 24 * 3600 * 1000;

const utcMidnight = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const utcMonthStart = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const round = (n) => Math.round(n * 100) / 100;

class SpendError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function friendly(provider, status, fallback) {
  if (status === 401 || status === 403) {
    return provider === 'openrouter' ? tr('The key was rejected.') : tr('The key was rejected. This needs an admin key.');
  }
  if (status === 404) return tr('This account has no access to the usage report.');
  if (status === 429) return tr('Too many requests. Try again in a minute.');
  return fallback || tr('Could not reach the service.');
}

// ---------- Anthropic ----------
function anthropicClient(key) {
  const Anthropic = require('@anthropic-ai/sdk');
  return new Anthropic({ apiKey: key, maxRetries: 1, timeout: 20000 });
}

async function anthropicTotal(client, startingAt) {
  // No bucket width: one row aggregates the range (from startingAt until now).
  const page = await client.beta.organization.analytics.cost.list({ starting_at: new Date(startingAt).toISOString(), limit: 1000 });
  let cents = 0;
  for (const row of page.data || []) cents += Number(row.cost && row.cost.amount) || 0;
  return { usd: round(cents / 100), refreshedAt: page.data_refreshed_at || null };
}

async function anthropicSpend(key, { now = Date.now(), makeClient = anthropicClient } = {}) {
  const client = makeClient(key);
  try {
    const month = await anthropicTotal(client, utcMonthStart(now));
    const today = await anthropicTotal(client, utcMidnight(now));
    return {
      provider: 'anthropic', currency: 'USD', today: today.usd, month: month.usd,
      dataUntil: month.refreshedAt, note: tr('Anthropic reports cost with a delay of 4 to 24 hours.'),
    };
  } catch (e) {
    throw new SpendError(friendly('anthropic', e.status, e.message), e.status);
  }
}

// ---------- OpenAI ----------
async function openaiSpend(key, { now = Date.now(), fetch = globalThis.fetch } = {}) {
  const start = Math.floor(utcMonthStart(now) / 1000);
  const todayStart = Math.floor(utcMidnight(now) / 1000);
  let month = 0;
  let today = 0;
  let page = null;
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({ start_time: String(start), bucket_width: '1d', limit: '31' });
    if (page) q.set('page', page);
    const res = await fetch('https://api.openai.com/v1/organization/costs?' + q, { headers: { Authorization: 'Bearer ' + key } });
    if (!res.ok) throw new SpendError(friendly('openai', res.status), res.status);
    const body = await res.json();
    for (const b of body.data || []) {
      let sum = 0;
      for (const r of b.results || []) sum += Number(r.amount && r.amount.value) || 0;
      month += sum;
      if (Number(b.start_time) >= todayStart) today += sum;
    }
    if (!body.has_more || !body.next_page) break;
    page = body.next_page;
  }
  return { provider: 'openai', currency: 'USD', today: round(today), month: round(month), note: tr('Daily buckets in UTC.') };
}

// ---------- OpenRouter ----------
async function openrouterSpend(key, { fetch = globalThis.fetch } = {}) {
  const res = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + key } });
  if (!res.ok) throw new SpendError(friendly('openrouter', res.status), res.status);
  const d = ((await res.json()) || {}).data || {};
  const num = (v) => (typeof v === 'number' ? v : v == null ? null : Number(v));
  return {
    provider: 'openrouter', currency: 'USD',
    today: round(num(d.usage_daily) || 0), month: round(num(d.usage_monthly) || 0),
    limitRemaining: num(d.limit_remaining),
    note: tr('Usage of this key. Days and months in UTC.'),
  };
}

const PROVIDERS = {
  anthropic: { name: mark('Anthropic API'), secret: 'anthropic-admin', run: anthropicSpend, dashboard: 'https://platform.claude.com/usage' },
  openai: { name: mark('OpenAI API'), secret: 'openai-admin', run: openaiSpend, dashboard: 'https://platform.openai.com/usage' },
  openrouter: { name: 'OpenRouter', secret: 'openrouter', run: openrouterSpend, dashboard: 'https://openrouter.ai/activity' },
};

// Spend for every provider that has a key. A failing provider reports its error and
// does not stop the others. Results are cached for `ttl` ms unless forced.
class Spend {
  constructor(secrets, { ttl = 10 * 60 * 1000, deps = {} } = {}) {
    this.secrets = secrets;
    this.ttl = ttl;
    this.deps = deps;
    this.cache = null;
  }

  async get(force = false) {
    if (!force && this.cache && this.cache.language === I18N.language && Date.now() - this.cache.at < this.ttl) return this.cache.list;
    const list = await Promise.all(Object.entries(PROVIDERS).map(async ([id, p]) => {
      const base = { id, name: tr(p.name), dashboard: p.dashboard, connected: this.secrets.has(p.secret) };
      if (!base.connected) return base;
      const key = this.secrets.get(p.secret);
      if (!key) return { ...base, error: tr('The saved key could not be read. Add it again.') };
      try {
        return { ...base, ...(await p.run(key, this.deps)), at: Date.now() };
      } catch (e) {
        return { ...base, error: e instanceof SpendError ? e.message : tr('Could not reach the service.') };
      }
    }));
    this.cache = { at: Date.now(), language: I18N.language, list };
    return list;
  }

  clear() { this.cache = null; }
}

module.exports = { Spend, anthropicSpend, openaiSpend, openrouterSpend, PROVIDERS, utcMidnight, utcMonthStart, DAY };
