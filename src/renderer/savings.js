'use strict';
/* global tally, Fmt, tipHtml, tipAttr, setHTML */
// Savings panel of the Activity page: what re-reading would have cost without the prompt
// cache, and what Tally's compaction and branches avoided. Used by app.js (renderActivity).
const SavingsUI = (() => {
  const COLORS = { tally: '#FFD95A', cache: '#8FA79C' };

  function money(n) {
    const v = Math.abs(n);
    const s = v >= 1000 ? Math.round(v).toLocaleString('en-US') : v >= 100 ? v.toFixed(0) : v.toFixed(2);
    return (n < 0 && Number(s) ? '-$' : '$') + s;
  }

  // Adds up the chat histories (shared ones are given once) and Tally's own count.
  function compute(locals, own) {
    const byDate = new Map();
    const day = (date) => { if (!byDate.has(date)) byDate.set(date, { date, cost: 0, cache: 0, cacheRead: 0, tokens: 0, tally: 0 }); return byDate.get(date); };
    for (const l of locals) {
      for (const d of l.days) {
        const x = day(d.date);
        x.cost += d.cost || 0;
        x.cache += d.cacheSaved || 0;
        x.cacheRead += d.cacheRead || 0;
      }
    }
    for (const d of (own && own.days) || []) {
      if (byDate.size && !byDate.has(d.date)) continue; // the two lists can be a day apart at midnight
      const x = day(d.date);
      x.tokens += d.compact + d.branch;
      x.tally += d.usd - d.spentUsd; // what the summaries cost is taken off
    }
    const days = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    const t = days.reduce((s, d) => ({ cost: s.cost + d.cost, cache: s.cache + d.cache, cacheRead: s.cacheRead + d.cacheRead, tokens: s.tokens + d.tokens, tally: s.tally + d.tally }), { cost: 0, cache: 0, cacheRead: 0, tokens: 0, tally: 0 });
    const saved = t.cache + t.tally;
    const without = t.cost + saved;
    return { days, ...t, saved, without, share: without > 0 && saved > 0 ? saved / without : 0 };
  }

  function html(s, since) {
    const head = '<h3>Savings · last 7 days <span>at API prices</span></h3>';
    if (!s.cost && !s.saved) return head + '<div class="hint" style="margin:0">Savings appear here once there is activity.</div>';
    const max = Math.max(0.0001, ...s.days.map((d) => Math.max(0, d.cache) + Math.max(0, d.tally)));
    const cols = s.days.map((d, i) => {
      const today = i === s.days.length - 1;
      const total = Math.max(0, d.cache) + Math.max(0, d.tally);
      const seg = (v, c) => (v > 0 && total ? `<span style="flex:${v.toFixed(4)} 0 var(--px);background:${c}"></span>` : '');
      const title = new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }) + (today ? ' · Today' : '');
      const tip = tipHtml(title, [[COLORS.cache, 'Prompt cache', money(d.cache)], [COLORS.tally, 'Compaction and branches (estimate)', money(d.tally)], ['', 'Not re-read', Fmt.tokens(d.tokens) + ' tokens']],
        `Used <b>${money(d.cost)}</b> instead of <b>${money(d.cost + d.cache + d.tally)}</b>`);
      return `<div class="col ${today ? 'today' : ''}" ${tipAttr(tip)}><div class="cv num">${total >= 0.005 ? money(total) : ''}</div><div class="stack" style="--v:${((total / max) * 100).toFixed(1)}%${total ? '' : ';background:var(--line)'}">${seg(d.cache, COLORS.cache)}${seg(d.tally, COLORS.tally)}</div><div class="lbl">${Fmt.dayLabel(d.date)}</div></div>`;
    }).join('');
    const from = since ? new Date(since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
    return `${head}<div class="brain-tiles">
        <div><span>Total saved</span><b class="num">${money(s.saved)}</b><em>${s.saved > 0 ? `${Math.floor(s.share * 100)}% less: ${money(s.cost)} instead of ${money(s.without)}` : `nothing yet: ${money(s.cost)} used`}</em></div>
        <div><span>Prompt cache<i class="sv-tag">measured</i></span><b class="num">${money(s.cache)}</b><em>${Fmt.tokens(s.cacheRead)} tokens re-read at the cached price</em></div>
        <div><span>Compaction and branches<i class="sv-tag est">estimate</i></span><b class="num">${Fmt.tokens(s.tokens)}</b><em>${from ? `tokens not re-read · ${money(s.tally)} · counted since ${from}` : 'tokens · counted from the next chat Tally compacts or branches'}</em></div>
      </div>
      <div class="chart savings">${cols}</div>
      <div class="legend"><span><i style="background:${COLORS.cache}"></i>Prompt cache</span><span><i style="background:${COLORS.tally}"></i>Compaction and branches</span></div>
      <div class="hint" style="margin:12px 0 0">What the same work would have cost at Anthropic's API list prices without them. Your plan is not billed per token, so this is not money back: read it as extra room in your limits. <b>Prompt cache</b> is Claude Code's own cache, from the tokens in your chat history on this computer. <b>Compaction and branches</b> is what Tally avoided sending again in its own chats: a careful estimate, less what the summaries cost.</div>`;
  }

  // Ways to save tokens on purpose. Each says what Tally does for it; only the last has a switch.
  const METHODS = [
    { title: 'Plan before editing', text: 'Let Claude read and propose a plan before it changes anything. A wrong direction then costs a short reply, not a long edit.', tally: 'Mode menu → Plan: only reads and proposes a plan first.' },
    { title: 'Search with subagents', text: 'A subagent searches many files in its own context and returns only its answer, so the main chat stays small.', tally: 'Brief answers in Claude Code chats tell Claude to use subagents for broad searches.' },
    { title: 'Send pictures at the size the model reads', text: 'Pictures are resized to 1568 px on the long edge. On models with high-resolution images a bigger picture costs more tokens; on other models the resize mainly makes the upload smaller.', tally: 'Done for every picture you attach, and the token estimate uses the same size.' },
    { title: 'Ask for brief answers and diffs', text: 'Short answers, only the changed lines instead of whole files, and filtered command output.', tally: 'Answers → Brief. Add a Custom rule for exceptions, such as "brief, but full code for new files".' },
    { title: 'Filter tool output', text: 'Command output stays in the chat and is read again on every later message, so a test run that prints thousands of lines costs on each turn. Ask for the failing lines only.', tally: 'Included in Brief answers.' },
    { title: 'Write summaries and titles locally', text: 'Compaction summaries and chat titles do not need the big model. A local Ollama model can write them without using your Claude limits.', tally: null },
  ];

  function methodsHtml(cfg) {
    const local = !!cfg && cfg.summarizer === 'ollama';
    const rows = METHODS.map((m, i) => {
      const status = m.tally
        ? `<em>In Tally: ${E(m.tally)}</em>`
        : `<em>${local ? 'On: Ollama writes them. If Ollama does not answer, Claude does and the chat says so.' : 'Off: Claude writes them with Haiku. Turn this on to use a model on this computer.'}</em>
           <button class="btn" data-sv="local" style="margin:8px 0 0 10px">${local ? 'Use Claude' : 'Use Ollama'}</button>`;
      return `<li><span class="sv-n">${i + 1}</span><div><b>${E(m.title)}</b><p>${E(m.text)}</p>${status}</div></li>`;
    }).join('');
    return `<h3 style="margin-top:20px">Ways to save tokens</h3>
      <div class="hint" style="margin:0 0 8px">What you can do on purpose to spend fewer tokens, and what Tally already does for each.</div>
      <ol class="sv-methods">${rows}</ol>`;
  }

  // HTML escaping for the method text, which is plain text written here.
  function E(v) { return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  let own = null;
  let at = 0;
  let cfg = null;
  // Draws with what is known and asks again for Tally's own count, at most every 10 seconds.
  function draw(box, locals) {
    const put = () => { if (box.isConnected) setHTML(box, html(compute(locals, own), own && own.since) + methodsHtml(cfg)); };
    box.onclick = async (e) => {
      const b = e.target && e.target.closest && e.target.closest('[data-sv="local"]');
      if (!b || typeof tally === 'undefined' || !tally.chat) return;
      const next = await tally.chat.setSettings({ summarizer: cfg && cfg.summarizer === 'ollama' ? 'claude' : 'ollama' });
      if (next && next.summarizer) { cfg = next; put(); }
    };
    put();
    const chat = typeof tally !== 'undefined' && tally.chat;
    if (chat && !cfg) chat.settings().then((s) => { cfg = s; put(); }, () => { /* the switch shows as off */ });
    const api = chat && chat.savings;
    if (!api || Date.now() - at < 10000) return;
    at = Date.now();
    api().then((r) => { own = r; put(); }, () => { /* the cache part is still right */ });
  }

  return { compute, html, methodsHtml, METHODS, draw, money };
})();
if (typeof window !== 'undefined') window.SavingsUI = SavingsUI;
