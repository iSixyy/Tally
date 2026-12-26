'use strict';
// Chat message renderer: safe Markdown, highlighted code blocks, tool and permission cards.
// Every function returns an HTML string built from ESCAPED text: nothing the model or a tool
// writes can become markup, a link that navigates, an image or a script.
//
// data-cr actions in the output:
//   copy    handled here (one delegated listener): copies a code block or a message
//   toggle  handled here: expands / collapses tool output, long code and kept summaries
//   branch, retry, allow, deny   left to the chat page (data-id / data-req carry the ids)
const ChatRender = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_INPUT = 400000; // characters rendered as Markdown; the rest is shown as plain text

  const ICON = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    branch: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-6 3-11 7"/></svg>',
    retry: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
    chevron: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
    read: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/></svg>',
    bash: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
    web: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg>',
    mcp: '<svg viewBox="0 0 24 24"><path d="M8 4v6M16 4v6M6 10h12v3a6 6 0 0 1-12 0zM12 19v2"/></svg>',
    tool: '<svg viewBox="0 0 24 24"><path d="M14 6a4 4 0 0 0 5 5l-9 9a2 2 0 0 1-3-3l9-9a4 4 0 0 0-2-2z"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
    compact: '<svg viewBox="0 0 24 24"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
    mark: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4"/></svg>',
  };

  const tokens = (n) => {
    n = Number(n) || 0;
    const fix = (v, d) => v.toFixed(d).replace(/\.0$/, '');
    if (n >= 999.5e3) return fix(n / 1e6, n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return fix(n / 1e3, n >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(n));
  };

  const time = (at) => {
    const t = typeof at === 'number' ? at : Date.parse(at || '');
    if (!t) return '';
    return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  };

  // ---------------------------------------------------------------- syntax highlighting
  // A tiny tokenizer: ordered rules, each a sticky regex and a class. Raw code is split into
  // tokens, and every token is escaped on its own, so highlighting can never inject markup.
  const KW = {
    js: 'await|async|break|case|catch|class|const|continue|default|delete|do|else|export|extends|finally|for|from|function|if|import|in|instanceof|let|new|of|return|static|super|switch|this|throw|try|typeof|var|void|while|yield|interface|type|enum|implements|private|public|protected|readonly|as',
    py: 'and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield',
    sh: 'if|then|else|elif|fi|for|while|do|done|case|esac|function|in|return|export|local|echo|cd|set|unset|param|foreach|switch|try|catch|throw',
  };
  const LITERALS = 'true|false|null|undefined|None|True|False|NaN|Infinity|\\$true|\\$false|\\$null';
  const rule = (cls, re) => ({ cls, re: new RegExp(re.source, 'y' + (re.flags.includes('i') ? 'i' : '')) });
  const NUM = /\b(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/i;
  const STR = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/;

  const LANGS = {
    js: [rule('c', /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/), rule('s', STR), rule('k', new RegExp(`\\b(?:${KW.js})\\b`)), rule('l', new RegExp(`\\b(?:${LITERALS})\\b`)), rule('n', NUM), rule('f', /\b[A-Za-z_$][\w$]*(?=\s*\()/)],
    json: [rule('p', /"(?:[^"\\\n]|\\.)*"(?=\s*:)/), rule('s', /"(?:[^"\\\n]|\\.)*"/), rule('l', /\b(?:true|false|null)\b/), rule('n', NUM)],
    py: [rule('c', /#[^\n]*/), rule('s', /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/), rule('k', new RegExp(`\\b(?:${KW.py})\\b`)), rule('l', new RegExp(`\\b(?:${LITERALS})\\b`)), rule('n', NUM), rule('f', /\b[A-Za-z_]\w*(?=\s*\()/)],
    sh: [rule('c', /#[^\n]*/), rule('s', /"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/), rule('v', /\$\{?[\w:]+\}?/), rule('k', new RegExp(`\\b(?:${KW.sh})\\b`, 'i')), rule('l', new RegExp(`(?:${LITERALS})\\b`, 'i')), rule('o', /(?:^|\s)--?[A-Za-z][\w-]*/), rule('n', NUM)],
    css: [rule('c', /\/\*[\s\S]*?(?:\*\/|$)/), rule('s', STR), rule('p', /[a-z-]+(?=\s*:[^;{]*[;}])/), rule('k', /@[a-z-]+|![a-z]+/), rule('n', /#[\da-f]{3,8}\b|-?\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms|deg)?\b/i), rule('f', /[.#][A-Za-z_][\w-]*/)],
    html: [rule('c', /<!--[\s\S]*?(?:-->|$)/), rule('k', /<\/?[A-Za-z][\w-]*|\/?>/), rule('p', /\b[a-z-]+(?==)/), rule('s', /"[^"\n]*"|'[^'\n]*'/)],
  };
  const ALIAS = {
    javascript: 'js', jsx: 'js', ts: 'js', tsx: 'js', typescript: 'js', mjs: 'js', cjs: 'js', node: 'js',
    jsonc: 'json', json5: 'json', python: 'py', python3: 'py', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
    powershell: 'sh', ps1: 'sh', ps: 'sh', pwsh: 'sh', cmd: 'sh', bat: 'sh', scss: 'css', less: 'css',
    xml: 'html', svg: 'html', vue: 'html', patch: 'diff',
  };
  const langOf = (l) => { const k = String(l || '').toLowerCase().trim(); return ALIAS[k] || k; };

  function highlightLine(line) {
    if (/^(\+\+\+|---)\s/.test(line)) return `<span class="cr-t-m">${esc(line)}</span>`;
    if (line.startsWith('@@')) return `<span class="cr-t-k">${esc(line)}</span>`;
    if (line.startsWith('+')) return `<span class="cr-t-add">${esc(line)}</span>`;
    if (line.startsWith('-')) return `<span class="cr-t-del">${esc(line)}</span>`;
    return esc(line);
  }

  // Returns escaped, highlighted HTML for the code (no line wrappers).
  function highlight(code, lang) {
    const l = langOf(lang);
    if (l === 'diff') return code.split('\n').map(highlightLine).join('\n');
    const rules = LANGS[l];
    if (!rules || code.length > 200000) return esc(code);
    let out = '';
    let plain = '';
    let i = 0;
    while (i < code.length) {
      let hit = null;
      for (const r of rules) {
        r.re.lastIndex = i;
        const m = r.re.exec(code);
        if (m && m[0].length) { hit = { cls: r.cls, text: m[0] }; break; }
      }
      if (hit) {
        if (plain) { out += esc(plain); plain = ''; }
        out += `<span class="cr-t-${hit.cls}">${esc(hit.text)}</span>`;
        i += hit.text.length;
      } else {
        plain += code[i];
        i++;
      }
    }
    return out + esc(plain);
  }

  // Wraps each line in a span so CSS can number lines. Spans opened by a multi-line token
  // (block comments, template strings) are closed and reopened at the line break.
  function lines(html) {
    const parts = html.split('\n');
    const open = [];
    return parts.map((p) => {
      const prefix = open.map((c) => `<span class="${c}">`).join('');
      const re = /<span class="([^"]+)">|<\/span>/g;
      let m;
      while ((m = re.exec(p))) { if (m[1]) open.push(m[1]); else open.pop(); }
      const suffix = '</span>'.repeat(open.length);
      return `<span class="cr-ln">${prefix}${p}${suffix}</span>`;
    }).join('');
  }

  const LONG_CODE = 28;

  function codeBlock(code, lang, { lineNumbers = true } = {}) {
    const text = String(code || '').replace(/\n$/, '');
    const n = text.split('\n').length;
    const label = String(lang || '').trim() || 'text';
    const long = n > LONG_CODE;
    return `<div class="cr-code${long ? ' cr-code--long' : ''}${lineNumbers ? ' cr-code--nums' : ''}" data-lang="${esc(langOf(label))}">
<div class="cr-code-head"><span class="cr-code-lang">${esc(label)}</span><span class="cr-code-meta">${n} line${n === 1 ? '' : 's'}</span>
<button type="button" class="cr-icon-btn" data-cr="copy" title="Copy code">${ICON.copy}<span>Copy</span></button></div>
<pre class="cr-pre"><code>${lines(highlight(text, label))}</code></pre>${long ? `<button type="button" class="cr-code-more" data-cr="toggle">Show all ${n} lines</button>` : ''}</div>`;
  }

  // ---------------------------------------------------------------- markdown
  // Files the page can show: pictures and videos.
  const IMAGE_FILE = /^[^\s<>|?*][^<>|?*\n]{0,400}\.(png|jpe?g|gif|webp|svg|bmp|avif|mp4|webm|mov)$/i;

  // A place for a picture, filled in by the chat page: by id (sent or returned by a tool) or
  // by the path of a file. Values in `escaped` mode were escaped before.
  function thumb({ id, path, name }, escaped) {
    const q = escaped ? (x) => x : esc;
    return `<button type="button" class="cr-thumb" data-cr="image"${id ? ` data-img="${esc(id)}"` : ` data-img-path="${q(path)}"`} title="${q(name || path || 'Open picture')}"></button>`;
  }
  const gallery = (images) => (images && images.length ? `<div class="cr-gallery">${images.map((i) => thumb(i)).join('')}</div>` : '');

  // Inline formatting runs on escaped text, so the only markup is the one added here.
  function inline(raw) {
    const codes = [];
    // Inline code is parked behind a private-use placeholder so later rules don't touch it.
    const park = (html) => { codes.push(html); return `${codes.length - 1}`; };
    let s = esc(String(raw).replace(//g, '')).replace(/`([^`\n]+)`/g, (_, c) => park(`<code class="cr-ic"${IMAGE_FILE.test(c) ? ` data-img-path="${c}"` : ''}>${c}</code>`));
    // A picture on this computer: the page loads it. Addresses on the web stay as text.
    s = s.replace(/!\[([^\]\n]{0,300})\]\(([^)\n]{1,800})\)/g, (all, alt, file) => (/^(https?:|data:)/i.test(file.trim()) ? all.slice(1) : park(thumb({ path: file.trim(), name: alt }, true))));
    // Links and autolinks become styled text with the address visible; nothing navigates.
    s = s.replace(/\[([^\]\n]{1,300})\]\(([^()\s]{0,800}(?:\([^()\s]{0,200}\)[^()\s]{0,200})*)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, t, u) => `<span class="cr-link">${t}</span> <span class="cr-url">${u}</span>`);
    s = s.replace(/(^|[\s(])((?:https?:\/\/|www\.)[^\s<]{2,800})/g, (_, pre, u) => `${pre}<span class="cr-url">${u}</span>`);
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    return s.replace(/(\d+)/g, (_, i) => codes[Number(i)]);
  }

  const isFence = (l) => /^\s{0,3}(```|~~~)/.test(l);
  const isHr = (l) => /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l);
  const listItem = (l) => /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(l);
  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

  function renderList(items) {
    // items: [{ indent, ordered, text }] -> nested lists by indentation
    let html = '';
    const stack = [];
    for (const it of items) {
      while (stack.length && it.indent < stack[stack.length - 1].indent) html += `</li></${stack.pop().tag}>`;
      const top = stack[stack.length - 1];
      if (!top || it.indent > top.indent) {
        const tag = it.ordered ? 'ol' : 'ul';
        stack.push({ indent: it.indent, tag });
        html += `<${tag} class="cr-list"${it.ordered && it.num > 1 ? ` start="${it.num}"` : ''}>`;
      } else {
        html += '</li>';
      }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
      html += task
        ? `<li class="cr-task${task[1] !== ' ' ? ' done' : ''}"><span class="cr-check" aria-hidden="true"></span>${inline(task[2])}`
        : `<li>${inline(it.text)}`;
    }
    while (stack.length) html += `</li></${stack.pop().tag}>`;
    return html;
  }

  function blocks(src, depth) {
    const ls = src.replace(/\r\n?/g, '\n').split('\n');
    let html = '';
    let para = [];
    const flush = () => { if (para.length) { html += `<p>${para.map(inline).join('<br/>')}</p>`; para = []; } };
    for (let i = 0; i < ls.length; i++) {
      const line = ls[i];
      if (isFence(line)) {
        flush();
        const fence = line.trim().slice(0, 3);
        const lang = line.trim().slice(3).trim().split(/\s+/)[0];
        const body = [];
        i++;
        while (i < ls.length && !ls[i].trim().startsWith(fence)) body.push(ls[i++]);
        html += codeBlock(body.join('\n'), lang); // an unclosed fence runs to the end
        continue;
      }
      if (!line.trim()) { flush(); continue; }
      const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) { flush(); const lvl = Math.min(6, h[1].length + 1); html += `<h${lvl} class="cr-h">${inline(h[2])}</h${lvl}>`; continue; }
      if (isHr(line)) { flush(); html += '<hr class="cr-hr"/>'; continue; }
      if (/^\s{0,3}>/.test(line) && depth < 4) {
        flush();
        const q = [];
        while (i < ls.length && /^\s{0,3}>/.test(ls[i])) q.push(ls[i++].replace(/^\s{0,3}>\s?/, ''));
        i--;
        html += `<blockquote class="cr-quote">${blocks(q.join('\n'), depth + 1)}</blockquote>`;
        continue;
      }
      if (line.includes('|') && i + 1 < ls.length && isTableSep(ls[i + 1])) {
        flush();
        const head = cells(line);
        const align = cells(ls[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
        i += 2;
        const rows = [];
        while (i < ls.length && ls[i].includes('|') && ls[i].trim()) rows.push(cells(ls[i++]));
        i--;
        const td = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`;
        html += `<div class="cr-table-wrap"><table class="cr-table"><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, k) => td('td', r[k] || '', k)).join('')}</tr>`).join('')}</tbody></table></div>`;
        continue;
      }
      const li = listItem(line);
      if (li) {
        flush();
        const items = [];
        while (i < ls.length) {
          const m = listItem(ls[i]);
          if (m) { items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), num: parseInt(m[2], 10), text: m[3] }); i++; continue; }
          if (ls[i].trim() && /^\s{2,}/.test(ls[i]) && items.length) { items[items.length - 1].text += ' ' + ls[i].trim(); i++; continue; }
          break;
        }
        i--;
        html += renderList(items);
        continue;
      }
      para.push(line);
    }
    flush();
    return html;
  }

  // A message is drawn again each time one of its tools moves on; its text rarely changed.
  let lastText = null;
  let lastHtml = '';
  function markdown(text) {
    const src = String(text == null ? '' : text);
    if (src !== lastText) { lastHtml = toHtml(src); lastText = src; }
    return lastHtml;
  }
  function toHtml(src) {
    if (!src.trim()) return '';
    if (src.length <= MAX_INPUT) return `<div class="cr-md">${blocks(src, 0)}</div>`;
    return `<div class="cr-md">${blocks(src.slice(0, MAX_INPUT), 0)}<pre class="cr-pre cr-rest">${esc(src.slice(MAX_INPUT))}</pre></div>`;
  }

  // ---------------------------------------------------------------- streaming
  // Re-rendering the whole reply every frame gets slow on long answers, so completed blocks
  // (everything before the last blank line outside a code fence) are rendered once and cached.
  function stableCut(text) {
    let open = false;
    let cut = 0;
    let pos = 0;
    for (const line of text.split('\n')) {
      if (isFence(line)) open = !open;
      pos += line.length + 1;
      if (!open && !line.trim()) cut = pos;
    }
    return Math.min(cut, text.length);
  }
  // The row of a reply that is being written. streamInto() fills its .cr-md.
  function streaming() {
    return `<div class="cr-msg cr-msg--assistant cr-msg--streaming"><div class="cr-avatar" aria-hidden="true">${ICON.mark}</div>
<div class="cr-main"><div class="cr-body"><div class="cr-md"><div class="cr-tail"></div></div></div></div></div>`;
  }

  // Shows `text` in that element, which must only grow between calls. Finished blocks are
  // added once and never touched again; only the last, unfinished one is redrawn.
  function streamInto(md, text) {
    if (!md._done || !text.startsWith(md._done)) { md._done = ''; md.innerHTML = '<div class="cr-tail"></div>'; }
    const tail = md.lastElementChild;
    const rest = text.slice(md._done.length);
    const cut = stableCut(rest);
    if (cut) {
      const ready = rest.slice(0, cut);
      if (ready.trim()) tail.insertAdjacentHTML('beforebegin', blocks(ready, 0));
      md._done += ready;
    }
    tail.innerHTML = blocks(rest.slice(cut), 0);
  }

  // The reply is complete: its last block joins the others, ready for patch().
  function endStream(md) {
    const tail = md.querySelector(':scope > .cr-tail');
    if (tail) tail.replaceWith(...tail.childNodes);
  }

  // ---------------------------------------------------------------- patching
  // Changes `el` into `html` touching only the nodes that differ, so a message that grows
  // keeps its open cards, loaded pictures, text selection and scroll positions.
  function morph(from, to) {
    if (from.isEqualNode(to)) return;
    if (from.nodeName !== to.nodeName) { from.replaceWith(to); return; }
    if (from.nodeType !== 1) { from.nodeValue = to.nodeValue; return; }
    if (from.classList.contains('cr-thumb')) {
      if (from.dataset.img !== to.dataset.img || from.dataset.imgPath !== to.dataset.imgPath) from.replaceWith(to);
      return;
    }
    for (const c of ['cr-open', 'cr-copied']) if (from.classList.contains(c)) to.classList.add(c);
    if (from.dataset.on && from.dataset.imgPath === to.dataset.imgPath) to.dataset.on = from.dataset.on;
    for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
    for (const a of to.attributes) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
    if (from.classList.contains('cr-code-more') && from.parentElement.classList.contains('cr-open')) return;
    morphChildren(from, to);
  }
  function morphChildren(from, to) {
    // What the page added itself (a gallery for files named in the text) is not in the html.
    const old = [...from.childNodes].filter((n) => !n._own);
    const own = [...from.childNodes].find((n) => n._own) || null;
    const fresh = [...to.childNodes];
    fresh.forEach((n, i) => { if (old[i]) morph(old[i], n); else from.insertBefore(n, own); });
    old.slice(fresh.length).forEach((n) => n.remove());
  }
  function patch(el, html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    morphChildren(el, t.content);
  }

  // ---------------------------------------------------------------- messages
  // The model that really wrote the message: "claude-sonnet-5-5" -> "Sonnet 5.5".
  function modelName(id) {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(String(id));
    return m ? m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2] + (m[3] ? '.' + m[3] : '') : String(id);
  }
  function usageLine(u) {
    if (!u) return '';
    const input = u.contextTokens || (Number(u.input) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0);
    const reread = Number(u.cacheRead) || 0;
    return `<span class="cr-usage" title="Re-read from cache: ${tokens(reread)}">${tokens(input)} in · ${tokens(u.output)} out</span>`;
  }

  // Files sent with a message: a preview for images, a named chip for the rest.
  const SAFE_THUMB = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  function attachments(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return `<div class="cr-files">${list.map((f) => (f.kind === 'image' && SAFE_THUMB.test(f.thumb || '')
      ? `<img class="cr-file-img" src="${f.thumb}" alt="${esc(f.name)}" title="${esc(f.name)}"/>`
      : `<span class="cr-file" title="${esc(f.name)}">${ICON.file}<b>${esc(f.name)}</b><em>${esc({ image: 'Image', pdf: 'PDF' }[f.kind] || 'Text')}</em></span>`)).join('')}</div>`;
  }

  function message(m, opts = {}) {
    if (!m) return '';
    if (m.role === 'tool') return (m.tools || []).map((t) => tool(t, opts)).join('');
    if (m.role === 'summary') return summary(m);
    if (m.role === 'error') return error(m);
    const user = m.role === 'user';
    const id = esc(m.id || '');
    const at = time(m.at);
    const actions = opts.actions === false ? '' : `<div class="cr-actions">
<button type="button" class="cr-icon-btn" data-cr="copy" title="Copy message">${ICON.copy}</button>
${user && opts.canEdit ? `<button type="button" class="cr-icon-btn" data-cr="edit" data-id="${id}" title="Edit and send again from here">${ICON.edit}</button>` : ''}
${!user && m.id ? `<button type="button" class="cr-icon-btn" data-cr="branch" data-id="${id}" title="Branch from here">${ICON.branch}</button>` : ''}</div>`;
    const tools = !user && m.tools && m.tools.length ? `<div class="cr-tools">${m.tools.map((t) => tool(t, opts)).join('')}</div>` : '';
    if (user) {
      return `<div class="cr-msg cr-msg--user" data-id="${id}"><div class="cr-main">${gallery(m.images)}${attachments(m.attachments)}${m.text || !((m.images || []).length + (m.attachments || []).length) ? `<div class="cr-bubble"><div class="cr-body">${markdown(m.text) || '&nbsp;'}</div></div>` : ''}
<div class="cr-foot">${at ? `<span class="cr-time">${esc(at)}</span>` : ''}${actions}</div></div></div>`;
    }
    return `<div class="cr-msg cr-msg--assistant" data-id="${id}"><div class="cr-avatar" aria-hidden="true">${ICON.mark}</div>
<div class="cr-main"><div class="cr-body">${markdown(m.text)}</div>${tools}
<div class="cr-foot">${m.model ? `<span class="cr-model" title="${esc(m.model)}">${esc(modelName(m.model))}</span>` : ''}${usageLine(m.usage)}${at ? `<span class="cr-time">${esc(at)}</span>` : ''}${actions}</div></div></div>`;
  }

  // ---------------------------------------------------------------- tools
  const KIND = [
    [/^read$|notebookread|^view/i, 'read', 'Read'],
    [/^(edit|multiedit|write|notebookedit|str_replace|create)/i, 'edit', null],
    [/^(bash|powershell|shell|exec|run)/i, 'bash', 'Run'],
    [/^(grep|glob|search|find|ls|list)/i, 'search', null],
    [/^(webfetch|websearch|fetch|browse)/i, 'web', null],
    [/^mcp__/i, 'mcp', null],
  ];
  function toolKind(name) {
    for (const [re, kind] of KIND) if (re.test(String(name || ''))) return kind;
    return 'tool';
  }
  const shorten = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  function keyArg(name, input) {
    const i = input && typeof input === 'object' ? input : {};
    const v = i.command || i.file_path || i.path || i.notebook_path || i.pattern || i.url || i.query || i.description;
    if (v) return shorten(v, 160);
    const first = Object.values(i).find((x) => typeof x === 'string');
    return first ? shorten(first, 160) : '';
  }
  const prettyName = (name) => {
    const n = String(name || 'tool');
    if (n.startsWith('mcp__')) { const p = n.split('__'); return `${p[1] || 'mcp'} · ${p.slice(2).join('__') || 'tool'}`; }
    return n;
  };

  function diffView(input) {
    const edits = Array.isArray(input.edits) ? input.edits : [input];
    const rows = [];
    for (const e of edits.slice(0, 20)) {
      if (typeof e.old_string !== 'string' && typeof e.new_string !== 'string') continue;
      for (const l of String(e.old_string || '').split('\n').slice(0, 60)) rows.push(`<span class="cr-ln cr-t-del">- ${esc(l)}</span>`);
      for (const l of String(e.new_string || '').split('\n').slice(0, 60)) rows.push(`<span class="cr-ln cr-t-add">+ ${esc(l)}</span>`);
    }
    if (!rows.length && typeof input.content === 'string') {
      for (const l of input.content.split('\n').slice(0, 80)) rows.push(`<span class="cr-ln cr-t-add">+ ${esc(l)}</span>`);
    }
    return rows.length ? `<pre class="cr-pre cr-diff"><code>${rows.join('')}</code></pre>` : '';
  }

  function tool(t, opts = {}) {
    if (!t) return '';
    const kind = toolKind(t.name);
    const status = t.error ? 'error' : (t.status || (t.output == null ? 'running' : 'done'));
    const arg = keyArg(t.name, t.input);
    const input = t.input && typeof t.input === 'object' ? t.input : {};
    const diff = kind === 'edit' ? diffView(input) : '';
    const out = t.output == null ? '' : String(t.output);
    const outLines = out ? out.replace(/\n$/, '').split('\n') : [];
    const shown = outLines.slice(0, 400);
    const body = (diff || out)
      ? `<div class="cr-tool-body">${diff}${out ? `<pre class="cr-pre cr-out"><code>${shown.map((l) => `<span class="cr-ln">${esc(l)}</span>`).join('')}</code></pre>${outLines.length > shown.length ? `<div class="cr-more-note">${outLines.length - shown.length} more lines not shown</div>` : ''}` : ''}</div>`
      : '';
    // A picture file that was just written shows under its card.
    const made = kind === 'edit' && status === 'done' && IMAGE_FILE.test(input.file_path || '') ? input.file_path : '';
    const open = opts.open || status === 'error' ? ' cr-open' : '';
    return `<div class="cr-tool cr-tool--${kind} cr-tool--${status}${open}">
<button type="button" class="cr-tool-head" data-cr="toggle"${body ? '' : ' disabled'}><span class="cr-tool-icon">${ICON[kind]}</span>
<span class="cr-tool-name">${esc(prettyName(t.name))}</span>${arg ? `<span class="cr-tool-arg">${esc(arg)}</span>` : '<span class="cr-tool-arg"></span>'}
${t.truncated ? '<span class="cr-badge">trimmed</span>' : ''}<span class="cr-status cr-status--${status}">${status === 'running' ? '<i class="cr-spin"></i>Running' : status === 'error' ? 'Failed' : 'Done'}</span>
${body ? `<span class="cr-chev">${ICON.chevron}</span>` : ''}</button>${body}</div>${gallery(t.images)}${made ? `<div class="cr-gallery">${thumb({ path: made })}</div>` : ''}`;
  }

  // ---------------------------------------------------------------- permission
  function permission(p) {
    if (!p) return '';
    const input = p.input && typeof p.input === 'object' ? p.input : {};
    const what = input.command || input.file_path || input.path || input.url || '';
    const preview = what
      ? `<pre class="cr-pre cr-perm-preview"><code>${esc(shorten(what, 2000))}</code></pre>`
      : (Object.keys(input).length ? `<pre class="cr-pre cr-perm-preview"><code>${esc(shorten(JSON.stringify(input, null, 2), 2000))}</code></pre>` : '');
    const req = esc(p.requestId || '');
    const decided = ['allow', 'deny', 'cancelled'].includes(p.decision);
    if (p.tool === 'ExitPlanMode' && input.plan) return plan(p, input.plan, req, decided);
    const verb = toolKind(p.tool) === 'bash' ? 'run a command' : toolKind(p.tool) === 'edit' ? 'change a file' : toolKind(p.tool) === 'read' ? 'read a file' : `use ${esc(prettyName(p.tool))}`;
    // A plan is approved each time; every other tool can be allowed for the rest of this chat.
    const canAlways = p.tool !== 'ExitPlanMode';
    return `<div class="cr-perm${decided ? ' cr-perm--' + p.decision : ''}"><div class="cr-perm-head"><span class="cr-perm-icon">${ICON.shield}</span>
<div><b>Claude wants to ${verb}</b><span class="cr-perm-tool">${esc(prettyName(p.tool))}</span></div></div>${preview}
<div class="cr-perm-actions">${decided
    ? `<span class="cr-badge cr-badge--${p.decision}">${p.always ? 'Allowed for this chat' : { allow: 'Allowed', deny: 'Denied', cancelled: 'Not answered' }[p.decision]}</span>`
    : `<button type="button" class="lg-btn cr-btn cr-btn--primary" data-cr="allow" data-req="${req}">Allow</button>${canAlways ? `<button type="button" class="lg-btn lg-btn--ghost cr-btn" data-cr="allowchat" data-req="${req}" title="Runs ${esc(prettyName(p.tool))} without asking for the rest of this chat only. Take it back from the mode menu.">Allow in this chat</button>` : ''}<button type="button" class="lg-btn lg-btn--ghost cr-btn" data-cr="deny" data-req="${req}">Deny</button>`}</div></div>`;
  }

  // The plan Claude wrote in plan mode, waiting for a yes.
  function plan(p, text, req, decided) {
    return `<div class="cr-perm cr-plan${decided ? ' cr-perm--' + p.decision : ''}"><div class="cr-perm-head"><span class="cr-perm-icon">${ICON.shield}</span>
<div><b>Claude's plan</b><span class="cr-perm-tool">Nothing changes until you approve it</span></div></div><div class="cr-plan-body">${markdown(text)}</div>
<div class="cr-perm-actions">${decided
    ? `<span class="cr-badge cr-badge--${p.decision}">${{ allow: 'Approved', deny: 'Keep planning', cancelled: 'Not answered' }[p.decision]}</span>`
    : `<button type="button" class="lg-btn cr-btn cr-btn--primary" data-cr="allow" data-req="${req}">Approve and start</button><button type="button" class="lg-btn lg-btn--ghost cr-btn" data-cr="deny" data-req="${req}">Keep planning</button>`}</div></div>`;
  }

  // ---------------------------------------------------------------- summary & error
  function summary(m) {
    const text = m.text || 'Context compacted';
    const from = m.from != null ? tokens(m.from) : null;
    const to = m.to != null ? tokens(m.to) : null;
    const label = from && to ? `Context compacted · ${from} → ${to}` : text.replace(/:\s*/, ' · ');
    const kept = m.summary ? `<div class="cr-summary-body">${markdown(m.summary)}</div>` : '';
    // A summary the next message has not used yet: the user can check it and correct it.
    const review = m.editable ? `<div class="cr-summary-review"><span>Claude continues from this summary. Check it, and fix anything it got wrong before you send the next message.</span><button type="button" class="lg-btn cr-btn" data-cr="editsummary" data-id="${esc(m.id || '')}">Review summary</button></div>` : '';
    return `<div class="cr-summary"><div class="cr-summary-line"><span class="cr-rule"></span>
<button type="button" class="cr-summary-pill" data-cr="toggle"${kept ? '' : ' disabled'}>${ICON.compact}<span>${esc(label)}</span>${kept ? `<span class="cr-chev">${ICON.chevron}</span>` : ''}</button>
<span class="cr-rule"></span></div>${kept}${review}</div>`;
  }

  function error(m) {
    return `<div class="cr-error" data-id="${esc(m.id || '')}"><span class="cr-error-icon">${ICON.alert}</span>
<div class="cr-error-text">${esc(m.text || 'Something went wrong.')}</div>
<button type="button" class="lg-btn lg-btn--ghost cr-btn" data-cr="retry"${m.id ? ` data-id="${esc(m.id)}"` : ''}>${ICON.retry}Retry</button></div>`;
  }

  // ---------------------------------------------------------------- copy + toggle (delegated)
  function copyText(btn) {
    const code = btn.closest('.cr-code');
    if (code) { const el = code.querySelector('code'); return el ? el.textContent : ''; }
    const msg = btn.closest('.cr-msg');
    if (msg) { const body = msg.querySelector('.cr-body'); return body ? body.innerText || body.textContent : ''; }
    return '';
  }
  function onClick(e) {
    const btn = e.target && e.target.closest && e.target.closest('[data-cr]');
    if (!btn) return;
    const act = btn.getAttribute('data-cr');
    if (act === 'copy') {
      const text = copyText(btn);
      if (!text) return;
      const done = (ok) => {
        btn.classList.add(ok ? 'cr-copied' : 'cr-copy-failed');
        const label = btn.querySelector('span');
        const before = label ? label.textContent : null;
        if (label) label.textContent = ok ? 'Copied' : 'Press Ctrl+C';
        setTimeout(() => { btn.classList.remove('cr-copied', 'cr-copy-failed'); if (label && before != null) label.textContent = before; }, 1400);
      };
      try { navigator.clipboard.writeText(text).then(() => done(true), () => done(false)); } catch { done(false); }
    } else if (act === 'toggle') {
      const box = btn.closest('.cr-tool, .cr-code, .cr-summary');
      if (!box) return;
      box.classList.toggle('cr-open');
      if (box.classList.contains('cr-code')) btn.textContent = box.classList.contains('cr-open') ? 'Show less' : `Show all ${box.querySelectorAll('.cr-ln').length} lines`;
    }
  }
  if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', onClick);

  return { markdown, codeBlock, highlight, message, tool, permission, summary, error, streaming, streamInto, endStream, patch, usageLine, toolKind, HANDLED_ACTIONS: ['copy', 'toggle'] };
})();
// A top-level const is not a property of window, where the chat page looks for it.
if (typeof window !== 'undefined') window.ChatRender = ChatRender;
