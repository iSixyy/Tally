#!/usr/bin/env node
'use strict';
// Tally MCP server (stdio, JSON-RPC 2.0, one message per line). Read-only tools that let
// Claude Code see your plan limits, saved sessions and token activity from Tally.
// Run by Claude Code with Tally.exe in Node mode (ELECTRON_RUN_AS_NODE=1).

const { readSnapshot, currentAccount, duration, live } = require('./integration-data');

const VERSION = '1.3.0';
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

const accountArg = {
  type: 'string',
  description: 'Account name as shown in Tally. Leave empty for all accounts.',
};

const TOOLS = [
  {
    name: 'get_usage',
    description: 'Plan limits of the Claude Code accounts tracked by Tally: plan, current 5-hour session and weekly usage in percent, and when each resets. The account of this session is marked as current.',
    inputSchema: { type: 'object', properties: { account: accountArg }, additionalProperties: false },
  },
  {
    name: 'list_sessions',
    description: 'Saved Claude Code chats found by Tally, newest first: name, folder, last use, size, whether it is open now, and its account. Use `claude --resume <id>` in its folder to continue one.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Only chats whose name or folder contains this text.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'How many to return (default 20).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_activity',
    description: 'Local token activity from Claude Code logs on this computer: tokens today, this week and in the current session, by model, and per day for the last 7 days.',
    inputSchema: { type: 'object', properties: { account: accountArg }, additionalProperties: false },
  },
];

function pickAccounts(snap, name) {
  const all = snap.accounts || [];
  if (!name) return all;
  const q = String(name).toLowerCase();
  return all.filter((a) => String(a.label).toLowerCase() === q || String(a.label).toLowerCase().includes(q));
}

function ageNote(snap, now = Date.now()) {
  const age = now - (snap.generatedAt || 0);
  return age > 10 * 60 * 1000 ? `Data from ${duration(age)} ago (Tally may be closed).` : null;
}

function getUsage(snap, args, now = Date.now()) {
  const me = currentAccount(snap);
  const list = pickAccounts(snap, args.account);
  if (!list.length) throw new Error(`No account matches "${args.account}".`);
  const fmt = (l) => {
    const cur = live(l, now);
    return cur ? { percent: Math.round(cur.percent * 10) / 10, resetsIn: cur.resetsAt ? duration(Date.parse(cur.resetsAt) - now) : null, resetsAt: cur.resetsAt } : null;
  };
  return {
    note: ageNote(snap, now),
    accounts: list.map((a) => ({
      account: a.label,
      current: !!me && me.id === a.id,
      plan: a.plan,
      status: a.status,
      session: fmt(a.session),
      weekly: fmt(a.weekly),
      otherLimits: (a.limits || []).filter((l) => l && l.label && !/session|all models/i.test(l.label)).map((l) => ({ label: l.label, ...fmt(l) })).filter((l) => l.percent != null),
      updated: a.fetchedAt ? duration(now - a.fetchedAt) + ' ago' : null,
    })),
  };
}

function listSessions(snap, args) {
  const q = args.query ? String(args.query).toLowerCase() : '';
  const limit = Math.min(100, Math.max(1, Number(args.limit) || 20));
  const now = Date.now();
  const rows = (snap.sessions || [])
    .filter((s) => !q || [s.name, s.folder].some((t) => t && String(t).toLowerCase().includes(q)))
    .slice(0, limit)
    .map((s) => ({
      id: s.id,
      name: s.name || '(untitled)',
      folder: s.folder,
      lastUsed: duration(now - s.lastUsed) + ' ago',
      sizeMB: Math.round((s.size || 0) / 1048576 * 10) / 10,
      open: s.open,
      account: s.owner,
      resume: `claude --resume ${s.id}`,
    }));
  return { note: ageNote(snap), total: (snap.sessions || []).length, sessions: rows };
}

function getActivity(snap, args) {
  const list = pickAccounts(snap, args.account);
  if (!list.length) throw new Error(`No account matches "${args.account}".`);
  // Accounts that share chat history read the same logs: report each history once.
  const seen = new Set();
  return {
    note: ageNote(snap),
    accounts: list.map((a) => {
      const key = a.tokens ? JSON.stringify(a.tokens.days) : a.id;
      const shared = seen.has(key);
      seen.add(key);
      return { account: a.label, sharedWithAbove: shared && !!a.tokens, tokens: a.tokens };
    }),
  };
}

const HANDLERS = { get_usage: getUsage, list_sessions: listSessions, get_activity: getActivity };

function callTool(name, args) {
  const fn = HANDLERS[name];
  if (!fn) return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  try {
    const result = fn(readSnapshot(), args || {});
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (e) {
    return { content: [{ type: 'text', text: 'Tally: ' + e.message }], isError: true };
  }
}

function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'tally', version: VERSION },
        instructions: 'Read-only data from Tally: Claude Code plan limits, saved sessions and token activity.',
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': return reply(callTool(params && params.name, params && params.arguments));
    default:
      if (id === undefined || id === null) return null; // notifications need no answer
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

function main() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
        continue;
      }
      const out = handle(msg);
      if (out) process.stdout.write(JSON.stringify(out) + '\n');
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (require.main === module) main();

module.exports = { handle, getUsage, listSessions, getActivity, TOOLS };
