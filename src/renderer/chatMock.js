'use strict';
// DEV ONLY: a fake chat engine for screenshots and UI work without the real engine.
// Not loaded by index.html. Load it by hand, before opening the Chat page:
//   const s = document.createElement('script'); s.src = 'chatMock.js'; document.head.appendChild(s);
(() => {
  const H = 3600 * 1000;
  const now = Date.now();
  let listener = null;
  const emit = (ev) => setTimeout(() => listener && listener(ev), 0);
  const chats = {
    c1: {
      chat: { id: 'c1', title: 'Fix the login redirect', folder: 'D:\\Work\\api', model: 'claude-sonnet-5-5', engine: 'cli' },
      context: { tokens: 164000, budget: 200000 },
      messages: [
        { id: 'm1', role: 'user', text: 'After login the app redirects to /undefined. Can you find why?' },
        { id: 'm2', role: 'assistant', text: 'The redirect target comes from `next` in the query string. When it is missing, **`router.push(next)`** gets `undefined`.\n\n- Default `next` to `/`\n- Validate it is a relative path\n\n```js\nconst next = safePath(query.next) || \'/\';\n```', usage: { input: 1800, cacheRead: 148000, cacheWrite: 9000, output: 900, contextTokens: 158800 } },
        { id: 't1', role: 'tool', tools: [{ name: 'Read', input: { file_path: 'src/auth/login.js' }, output: 'export async function login(req) {\n  // …\n}', truncated: true }] },
        { id: 's1', role: 'summary', text: 'Context compacted: 152K → 6K', summary: 'Goal: fix redirect after login. Cause: missing `next`. Plan: default to `/` and validate.' },
        { id: 'm3', role: 'user', text: 'Great, apply it and add a test.' },
      ],
    },
  };
  window.__chatMock = {
    accounts: async () => [
      { id: 'a1', label: 'Personal', plan: 'Pro', color: '#F4F4F5', status: 'ok' },
      { id: 'a2', label: 'Work', plan: 'Pro', color: '#A9B9CB', status: 'ok' },
      { id: 'a3', label: 'Old', plan: 'Pro', color: '#8A8A94', status: 'signed_out' },
    ],
    models: async () => [
      { key: 'cli:claude-opus-5-5', id: 'claude-opus-5-5', alias: 'opus', label: 'Opus 5.5', description: 'For complex work and everyday tasks', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], engine: 'cli', isDefault: true },
      { key: 'cli:claude-sonnet-5-5', id: 'claude-sonnet-5-5', alias: 'sonnet', label: 'Sonnet 5.5', description: 'Most efficient for simpler tasks', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], engine: 'cli' },
      { key: 'cli:claude-haiku-4-5-20251001', id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', description: 'No effort setting', efforts: [], engine: 'cli' },
    ],
    projects: async () => [
      { folder: 'D:\\Work\\api', chats: [
        { id: 'c1', title: 'Fix the login redirect', updatedAt: now - 0.2 * H, source: 'tally', contextTokens: 164000 },
        { id: 'c2', title: 'Rate limiter for /search', updatedAt: now - 26 * H, source: 'claude-code', contextTokens: 41000 },
      ] },
      { folder: 'D:\\Work\\web', chats: [{ id: 'c3', title: 'Navbar on mobile', updatedAt: now - 3 * H, source: 'tally', contextTokens: 12000 }] },
      { folder: 'D:\\GitHub\\Tally', chats: [{ id: 'c4', title: 'Release notes', updatedAt: now - 50 * H, source: 'claude-code' }] },
    ],
    create: async ({ folder, model }) => { const id = 'n' + Date.now(); chats[id] = { chat: { id, title: 'New chat', folder, model }, messages: [], context: { tokens: 0, budget: 200000 } }; return chats[id].chat; },
    open: async (id) => chats[id] || { chat: { id, title: 'Chat', folder: 'D:\\Work', model: 'claude-sonnet-5-5' }, messages: [], context: { tokens: 0, budget: 200000 } },
    send: async ({ chatId }) => {
      const words = 'Done. I set a safe default for `next` and added a test that logs in without it.'.split(' ');
      words.forEach((w, i) => setTimeout(() => emit({ chatId, type: 'delta', text: (i ? ' ' : '') + w }), 60 * i));
      setTimeout(() => emit({ chatId, type: 'usage', input: 2100, cacheRead: 152000, cacheWrite: 1200, output: 420, contextTokens: 165300, budget: 200000 }), 60 * words.length);
      setTimeout(() => emit({ chatId, type: 'done' }), 60 * words.length + 50);
    },
    attach: async ({ file }) => {
      if (/\.mp3$/i.test(file.name)) throw new Error("Opus 5.5 can't read audio (.mp3). It accepts images (PNG, JPG, GIF, WebP), PDFs and text and code files.");
      return { id: 'f' + Math.random(), name: file.name, kind: file.thumb ? 'image' : /\.pdf$/i.test(file.name) ? 'pdf' : 'text', size: file.size, tokens: 100, thumb: file.thumb || null, byPath: false };
    },
    detach: async () => true,
    stop: async () => {}, compact: async () => {},
    setModel: async ({ chatId, model }) => { const c = (chats[chatId] || {}).chat; if (c) c.model = model; return c; },
    setEffort: async ({ chatId, effort }) => { const c = (chats[chatId] || {}).chat; if (c) c.effort = effort; return c; },
    rename: async ({ chatId, title }) => { if (chats[chatId]) chats[chatId].chat.title = title; },
    remove: async () => {},
    branch: async () => ({ id: 'c3' }),
    permission: async () => {},
    routeSuggest: async () => ({ model: 'claude-sonnet-5-5', key: 'cli:claude-sonnet-5-5', label: 'Sonnet 5.5', reason: 'simple edit' }),
    onEvent: (fn) => { listener = fn; },
  };
})();
