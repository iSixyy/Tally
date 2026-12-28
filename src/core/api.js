'use strict';
// Talks to the same OAuth endpoints Claude Code uses for /usage and profile info.
// Tokens never leave the main process.

const fs = require('fs');
const path = require('path');
const { tr, mark } = require('./i18n');

const API = 'https://api.anthropic.com';
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const UA = 'tally-monitor/1.0';

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function credentialsPath(configDir) {
  return path.join(configDir, '.credentials.json');
}

function readCredentials(configDir) {
  const p = credentialsPath(configDir);
  if (!fs.existsSync(p)) return null;
  try {
    const json = JSON.parse(fs.readFileSync(p, 'utf8'));
    return json.claudeAiOauth && json.claudeAiOauth.accessToken ? json.claudeAiOauth : null;
  } catch {
    return null;
  }
}

// Writes refreshed tokens back so Claude Code keeps working with the rotated refresh token.
// Returns false, writing nothing, if the stored sign-in is no longer the one that was renewed.
function writeTokens(configDir, tokens, renewedFrom) {
  const p = credentialsPath(configDir);
  const json = JSON.parse(fs.readFileSync(p, 'utf8')); // re-read right before writing
  if (!json.claudeAiOauth || json.claudeAiOauth.refreshToken !== renewedFrom) return false;
  json.claudeAiOauth = Object.assign({}, json.claudeAiOauth, tokens);
  const tmp = p + '.tally-' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, p);
  return true;
}

async function request(url, opts = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
    if (!res.ok) {
      const msg = (body && (body.error_description || (body.error && body.error.message) || body.error)) || res.statusText;
      const err = new ApiError(typeof msg === 'string' ? msg : JSON.stringify(msg), res.status, body && body.error);
      const ra = Number(res.headers.get('retry-after'));
      if (Number.isFinite(ra) && ra > 0) err.retryAfter = ra * 1000;
      throw err;
    }
    return body;
  } catch (e) {
    if (e.name === 'AbortError') throw new ApiError(tr('Request timed out'), 0, 'timeout');
    if (e instanceof ApiError) throw e;
    throw new ApiError(e.message || tr('Network error'), 0, 'network');
  } finally {
    clearTimeout(timer);
  }
}

function authHeaders(token) {
  return {
    Authorization: 'Bearer ' + token,
    'anthropic-beta': 'oauth-2025-04-20',
    'Content-Type': 'application/json',
    'User-Agent': UA,
  };
}

async function refreshTokens(configDir, creds) {
  const body = await request(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: creds.refreshToken, client_id: CLIENT_ID }),
  });
  if (!body || !body.access_token) throw new ApiError(tr('Refresh returned no token'), 0, 'refresh');
  const tokens = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token || creds.refreshToken,
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
  };
  if (body.scope) tokens.scopes = String(body.scope).split(' ').filter(Boolean);
  if (writeTokens(configDir, tokens, creds.refreshToken)) return Object.assign({}, creds, tokens);
  // Signed in again or out while renewing: what is stored now wins.
  const current = readCredentials(configDir);
  if (!current) throw new ApiError(tr('Not signed in'), 401, 'no_credentials');
  return current;
}

async function renew(configDir, creds) {
  try {
    return await refreshTokens(configDir, creds);
  } catch (e) {
    // Another process (Claude Code) may have refreshed in the meantime.
    const again = readCredentials(configDir);
    if (again && again.accessToken !== creds.accessToken && again.expiresAt > Date.now() + 30000) return again;
    if (e.code === 'invalid_grant') throw new ApiError(tr('Sign-in expired — log in again'), 401, 'invalid_grant');
    throw e;
  }
}

// Returns a usable access token, refreshing only when the stored one has expired.
async function getToken(configDir, { allowRefresh }) {
  let creds = readCredentials(configDir);
  if (!creds) throw new ApiError(tr('Not signed in'), 401, 'no_credentials');
  const expired = creds.expiresAt && creds.expiresAt < Date.now() + 30000;
  if (expired) {
    if (!allowRefresh || !creds.refreshToken) throw new ApiError(tr('Session expired — open Claude Code to renew'), 401, 'expired');
    creds = await renew(configDir, creds);
  }
  return creds;
}

async function authed(configDir, urlPath, opts) {
  let creds = await getToken(configDir, opts);
  try {
    return { creds, body: await request(API + urlPath, { headers: authHeaders(creds.accessToken) }) };
  } catch (e) {
    if (e.status !== 401 || !opts.allowRefresh || !creds.refreshToken) throw e;
    // Token revoked or rotated elsewhere: re-read file, then try one refresh.
    const fresh = readCredentials(configDir);
    if (fresh && fresh.accessToken !== creds.accessToken) creds = fresh;
    else creds = await renew(configDir, creds);
    return { creds, body: await request(API + urlPath, { headers: authHeaders(creds.accessToken) }) };
  }
}

const PLAN_NAMES = {
  claude_pro: 'Pro',
  claude_max: 'Max',
  claude_team: 'Team',
  claude_enterprise: 'Enterprise',
  claude_free: 'Free',
};

function detectPlan(profile, creds) {
  const org = (profile && profile.organization) || {};
  const acct = (profile && profile.account) || {};
  const tier = String(org.rate_limit_tier || (creds && creds.rateLimitTier) || '');
  let type = org.organization_type || '';
  if (!type && creds && creds.subscriptionType) type = 'claude_' + creds.subscriptionType;
  if (!type) type = acct.has_claude_max ? 'claude_max' : acct.has_claude_pro ? 'claude_pro' : 'claude_free';

  let name = PLAN_NAMES[type] || type.replace(/^claude_/, '').replace(/_/g, ' ');
  name = name.charAt(0).toUpperCase() + name.slice(1);
  let multiplier = null;
  const m = tier.match(/(\d+)x/);
  if (m) multiplier = Number(m[1]);
  if (type === 'claude_max') name = 'Max ' + (multiplier || 5) + 'x';
  if ((type === 'claude_team' || type === 'claude_enterprise') && org.seat_tier) {
    name += ' · ' + String(org.seat_tier).replace(/_/g, ' ');
  }
  return {
    key: type.replace(/^claude_/, '') || 'unknown',
    name,
    tier,
    multiplier,
    status: org.subscription_status || null,
    billing: org.billing_type || null,
    extraUsage: !!org.has_extra_usage_enabled,
  };
}

async function fetchProfile(configDir, opts) {
  const { creds, body } = await authed(configDir, '/api/oauth/profile', opts);
  const acct = body.account || {};
  const org = body.organization || {};
  return {
    accountUuid: acct.uuid || creds.accountUuid || null,
    email: acct.email_address || acct.email || null,
    name: acct.display_name || acct.full_name || null,
    orgName: org.name || null,
    plan: detectPlan(body, creds),
    fetchedAt: Date.now(),
  };
}

// Saved with the readings, so they stay in English; I18N.limit() translates them when shown.
const KIND_LABELS = {
  session: mark('Current session'),
  five_hour: 'Current session',
  weekly_all: mark('Weekly · All models'),
  seven_day: 'Weekly · All models',
  weekly_opus: 'Weekly · Opus',
  seven_day_opus: 'Weekly · Opus',
  weekly_sonnet: 'Weekly · Sonnet',
  seven_day_sonnet: 'Weekly · Sonnet',
  seven_day_oauth_apps: mark('Weekly · Connected apps'),
  seven_day_cowork: 'Weekly · Cowork',
};

// A scope says which model or surface a limit is for: plain text or nested objects.
function scopeLabel(scope) {
  if (typeof scope === 'string') return scope;
  if (!scope || typeof scope !== 'object') return '';
  const own = [scope.display_name, scope.name, scope.label].find((v) => v && typeof v === 'string');
  return own || scopeLabel(scope.model) || scopeLabel(scope.surface);
}

function prettyKind(kind, scope) {
  if (KIND_LABELS[kind]) return KIND_LABELS[kind];
  const label = scopeLabel(scope);
  if (kind === 'weekly_scoped' && label) return 'Weekly · ' + label;
  let s = String(kind).replace(/_/g, ' ');
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if (label) s += ' · ' + label;
  return s;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeUsage(body) {
  const limits = [];
  const seen = new Set();
  const push = (kind, group, pct, resetsAt, scope, active) => {
    if (pct == null) return;
    const key = kind + '|' + (scope ? JSON.stringify(scope) : '');
    if (seen.has(key)) return;
    seen.add(key);
    limits.push({
      kind,
      group: group || (/session|five_hour/.test(kind) ? 'session' : 'weekly'),
      label: prettyKind(kind, scope),
      percent: Math.max(0, pct),
      resetsAt: resetsAt || null,
      active: !!active,
    });
  };

  if (Array.isArray(body.limits) && body.limits.length) {
    for (const l of body.limits) {
      push(l.kind, l.group, num(l.percent_precise) ?? num(l.percent), l.resets_at, l.scope, l.is_active);
    }
  }
  // Fallback / supplement from the classic fields.
  const classic = [
    ['five_hour', 'session', 'session'],
    ['seven_day', 'weekly', 'weekly_all'],
    ['seven_day_opus', 'weekly', 'weekly_opus'],
    ['seven_day_sonnet', 'weekly', 'weekly_sonnet'],
    ['seven_day_oauth_apps', 'weekly', 'seven_day_oauth_apps'],
  ];
  for (const [field, group, kind] of classic) {
    const w = body[field];
    if (!w) continue;
    if (seen.has(kind + '|') || (kind === 'session' && seen.has('five_hour|'))) continue;
    push(kind, group, num(w.utilization_precise) ?? num(w.utilization), w.resets_at, null, false);
  }

  const session = limits.find((l) => l.group === 'session') || null;
  const weekly = limits.find((l) => l.kind === 'weekly_all' || l.kind === 'seven_day') || limits.find((l) => l.group === 'weekly') || null;

  let extra = null;
  const eu = body.extra_usage;
  if (eu && eu.is_enabled) {
    const dp = num(eu.decimal_places) ?? 2;
    extra = {
      used: eu.used_credits != null ? Number(eu.used_credits) / Math.pow(10, dp) : null,
      limit: eu.monthly_limit != null ? Number(eu.monthly_limit) / Math.pow(10, dp) : null,
      percent: num(eu.utilization),
      currency: eu.currency || 'USD',
    };
  }

  const meter = body.meter || { warning: 75, critical: 90 };
  return { session, weekly, limits, extra, meter, fetchedAt: Date.now() };
}

async function fetchUsage(configDir, opts) {
  const { body } = await authed(configDir, '/api/oauth/usage', opts);
  return normalizeUsage(body || {});
}

module.exports = { readCredentials, fetchProfile, fetchUsage, ApiError, credentialsPath, detectPlan, normalizeUsage };
