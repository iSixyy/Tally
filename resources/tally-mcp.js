#!/usr/bin/env node
'use strict';
// Tally MCP server (stdio, JSON-RPC 2.0, one message per line). Read-only tools that let
// Claude Code see your plan limits, saved sessions and token activity from Tally.
// Run by Claude Code with Tally.exe in Node mode (ELECTRON_RUN_AS_NODE=1).

const path = require('path');
const { readSnapshot, currentAccount, duration, live } = require('./integration-data');
const codeIndex = require('./code-index-reader');

const VERSION = '1.5.0';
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
    name: 'search_code',
    description: 'Search the local code index that Tally keeps for this project and get the few most relevant snippets (file, line range, text). Use it before opening whole files: it saves tokens. Only folders indexed in Tally are searchable.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What you are looking for: symbol names, words, or a short description.' },
        folder: { type: 'string', description: 'Project folder. Defaults to the folder this session runs in.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'How many snippets (default 6).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_snippet',
    description: 'Read a line range of a file from the Tally code index (at most 200 lines). Use it to look around a search_code result instead of reading the whole file.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'File path relative to the project folder, as search_code returns it.' },
        start: { type: 'integer', minimum: 1, description: 'First line (default 1).' },
        end: { type: 'integer', minimum: 1, description: 'Last line (default start + 79, at most start + 199).' },
        folder: { type: 'string', description: 'Project folder. Defaults to the folder this session runs in.' },
      },
      required: ['file'],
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

// The code index lives next to the snapshot, in Tally's data folder.
function indexDir(env = process.env) {
  if (!env.TALLY_INTEGRATION) throw new Error('TALLY_INTEGRATION is not set');
  return path.join(path.dirname(env.TALLY_INTEGRATION), 'code-index');
}

function projectFolder(dir, args, cwd = process.cwd()) {
  const folder = codeIndex.indexedFolderFor(dir, args.folder || cwd);
  if (!folder) throw new Error('This folder is not indexed in Tally. Open Tally → Settings → Token saving and build its code index.');
  return folder;
}

function searchCode(args, { dir = indexDir(), cwd } = {}) {
  if (!args.query || !String(args.query).trim()) throw new Error('query is required');
  const folder = projectFolder(dir, args, cwd);
  const limit = Math.min(20, Math.max(1, Number(args.limit) || 6));
  const results = codeIndex.search(dir, folder, String(args.query).slice(0, 500), limit);
  return { folder, results: results.map((r) => ({ file: r.file, lines: `${r.start}-${r.end}`, score: r.score, text: r.text })), hint: results.length ? 'Use read_snippet to see more around a result.' : 'No matches: try symbol names or fewer words.' };
}

function readSnippetTool(args, { dir = indexDir(), cwd } = {}) {
  const folder = projectFolder(dir, args, cwd);
  return codeIndex.readSnippet(dir, folder, String(args.file || ''), args.start, args.end);
}

const HANDLERS = { get_usage: getUsage, list_sessions: listSessions, get_activity: getActivity };
const CODE_HANDLERS = { search_code: searchCode, read_snippet: readSnippetTool };

function callTool(name, args) {
  if (CODE_HANDLERS[name]) {
    try {
      return { content: [{ type: 'text', text: JSON.stringify(CODE_HANDLERS[name](args || {}), null, 2) }] };
    } catch (e) {
      return { content: [{ type: 'text', text: 'Tally: ' + e.message }], isError: true };
    }
  }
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
        instructions: 'Read-only data from Tally: Claude Code plan limits, saved sessions and token activity. For code questions in an indexed project, call search_code and read_snippet before opening whole files: it saves tokens.',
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

module.exports = { handle, getUsage, listSessions, getActivity, searchCode, readSnippetTool, TOOLS };
