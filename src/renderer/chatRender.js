'use strict';
/* global Pixel */
// Chat message renderer: safe Markdown, highlighted code blocks, tool and permission cards.
// Every function returns an HTML string built from ESCAPED text: nothing the model or a tool
// writes can become markup, a link that navigates, an image or a script.
//
// data-cr actions in the output:
//   copy    handled here (one delegated listener): copies a code block or a message
//   toggle  handled here: expands / collapses tool output, long code and kept summaries
//   branch, retry, allow, deny   left to the chat page (data-id / data-req carry the ids)
//   expand  left to the page: opens what is only drawn once it is open (data-k says which)
//   openfile, showfile, copypath   left to the page (data-path carries the file)
const ChatRender = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_INPUT = 400000; // characters rendered as Markdown; the rest is shown as plain text

  // Our own drawings (pixel.js), never anything from the text.
  const ICON = Object.fromEntries(Object.entries({
    copy: 'copy', branch: 'branch', retry: 'refresh', chevron: 'next', shield: 'shield', alert: 'alert', compact: 'compact', file: 'file', mark: 'prompt',
    read: 'file', edit: 'edit', bash: 'terminal', search: 'search', web: 'globe', mcp: 'plug', tool: 'hammer',
    new: 'plus', deleted: 'trash', moved: 'swap', external: 'external', folder: 'folder',
  }).map(([name, drawing]) => [name, Pixel.icon(drawing)]));

  const tokens = (n) => I18N.compact(Number(n) || 0).replace(/[.,]0(?=[A-Z])/, ''); // "32K", "32.5K"

  const time = (at) => {
    const t = typeof at === 'number' ? at : Date.parse(at || '');
    return t ? I18N.time(t) : '';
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
  // breaks: filled with the line breaks outside any token, as [place in the code, place in the HTML].
  // What comes before one of them reads the same whatever is written after it.
  function highlight(code, lang, breaks) {
    const l = langOf(lang);
    const rules = LANGS[l];
    if (l === 'diff' || !rules || code.length > 200000) {
      let html = '';
      code.split('\n').forEach((line, i, all) => {
        html += l === 'diff' ? highlightLine(line) : esc(line);
        if (i === all.length - 1) return;
        html += '\n';
        if (breaks) breaks.push([(breaks.length ? breaks[breaks.length - 1][0] : 0) + line.length + 1, html.length]);
      });
      return html;
    }
    const templates = rules.some((r) => r.re.source.includes('`'));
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
        // A template string without its end yet: it may take in every line from here.
        if (code[i - 1] === '`' && templates) breaks = null;
        if (breaks && code[i - 1] === '\n') { out += esc(plain); plain = ''; breaks.push([i, out.length]); }
      }
    }
    return out + esc(plain);
  }

  // The lines of highlighted code. Spans opened by a multi-line token (block comments, template
  // strings) are closed and reopened at the line break.
  function lineList(html) {
    const parts = html.split('\n');
    const open = [];
    return parts.map((p) => {
      const prefix = open.map((c) => `<span class="${c}">`).join('');
      const re = /<span class="([^"]+)">|<\/span>/g;
      let m;
      while ((m = re.exec(p))) { if (m[1]) open.push(m[1]); else open.pop(); }
      return `${prefix}${p}${'</span>'.repeat(open.length)}`;
    });
  }
  // Each line in a span, so CSS can number them.
  const lines = (html) => lineList(html).map((l) => `<span class="cr-ln">${l}</span>`).join('');

  const LONG_CODE = 28;

  function codeBlock(code, lang, { lineNumbers = true } = {}) {
    const text = String(code || '').replace(/\n$/, '');
    const label = String(lang || '').trim() || 'text';
    return codeBox(lines(highlight(text, label)), label, text.split('\n').length, lineNumbers);
  }
  function codeBox(inner, label, n, lineNumbers = true) {
    const long = n > LONG_CODE;
    return `<div class="cr-code${long ? ' cr-code--long' : ''}${lineNumbers ? ' cr-code--nums' : ''}" data-lang="${esc(langOf(label))}">
<div class="cr-code-head"><span class="cr-code-lang">${esc(label)}</span><span class="cr-code-meta">${trn(n, '{n} line', '{n} lines')}</span>
<button type="button" class="cr-icon-btn" data-cr="copy" title="${tr('Copy code')}">${ICON.copy}<span>${tr('Copy')}</span></button></div>
<pre class="cr-pre"><code>${inner}</code></pre>${long ? `<button type="button" class="cr-code-more" data-cr="toggle">${tr('Show all {n} lines', { n })}</button>` : ''}</div>`;
  }

  // ---------------------------------------------------------------- markdown
  // Files the page can show: pictures and videos.
  const IMAGE_FILE = /^[^\s<>|?*][^<>|?*\n]{0,400}\.(png|jpe?g|gif|webp|svg|bmp|avif|mp4|webm|mov)$/i;

  // A place for a picture, filled in by the chat page: by id (sent or returned by a tool) or
  // by the path of a file. Values in `escaped` mode were escaped before.
  function thumb({ id, path, name }, escaped) {
    const q = escaped ? (x) => x : esc;
    return `<button type="button" class="cr-thumb" data-cr="image"${id ? ` data-img="${esc(id)}"` : ` data-img-path="${q(path)}"`} title="${q(name || path || tr('Open picture'))}"></button>`;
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
  // Re-rendering the whole reply every frame gets slow on long answers, so completed blocks are
  // rendered once and cached: everything before the last blank line outside a code fence, and
  // around a fence that starts its line, which no list or paragraph can take in.
  function stableCut(text) {
    let open = null;
    let cut = 0;
    let pos = 0;
    const all = text.split('\n');
    all.forEach((line, i) => {
      const at = pos;
      pos += line.length + 1;
      const whole = i < all.length - 1; // the last line may still grow
      if (isFence(line)) {
        const alone = !/^\s|\|/.test(line);
        if (!open && alone && whole) cut = at;
        if (open && open.alone && alone && whole) cut = pos;
        open = open ? null : { alone };
      } else if (!open && whole && !line.trim()) cut = pos;
    });
    return cut;
  }
  // The row of a reply that is being written. streamInto() fills its .cr-md.
  function streaming() {
    return `<div class="cr-msg cr-msg--assistant cr-msg--streaming"><div class="cr-avatar" aria-hidden="true">${ICON.mark}</div>
<div class="cr-main"><div class="cr-body"><div class="cr-md"><div class="cr-tail"></div></div></div></div></div>`;
  }

  // Shows `text` in that element, which must only grow between calls. Finished blocks are
  // added once and never touched again; only the last, unfinished one is redrawn.
  function streamInto(md, text) {
    if (md._done == null || !text.startsWith(md._done)) { md._done = ''; md.innerHTML = '<div class="cr-tail"></div>'; }
    const tail = md.lastElementChild;
    const rest = text.slice(md._done.length);
    const cut = stableCut(rest);
    if (cut) {
      const ready = rest.slice(0, cut);
      if (ready.trim()) tail.insertAdjacentHTML('beforebegin', blocks(ready, 0));
      md._done += ready;
    }
    const live = rest.slice(cut);
    if (!streamCode(tail, live)) { tail._code = null; tail.innerHTML = blocks(live, 0); }
  }

  // Code goes on for hundreds of lines before it is a finished block. Its finished lines are
  // added once too, and only the last ones are redrawn.
  const openCode = /^(```|~~~)([^\n|]*)\n/;
  function streamCode(tail, live) {
    const head = openCode.exec(live);
    if (!head || live.includes('\r')) return false;
    const text = live.slice(head[0].length).replace(/\n$/, '');
    const all = text.split('\n');
    if (all.some((l) => l.trim().startsWith(head[1]))) return false; // it is closed
    const label = head[2].trim().split(/\s+/)[0] || 'text';
    const n = all.length;
    let s = tail._code;
    if (!s || s.head !== head[0] || s.long !== n > LONG_CODE || !text.startsWith(s.text)) {
      tail.innerHTML = codeBox('', label, n);
      s = tail._code = { head: head[0], long: n > LONG_CODE, n, at: 0, lines: 0, box: tail.firstElementChild, code: tail.querySelector('code') };
    }
    const breaks = [];
    const html = highlight(text.slice(s.at), label, breaks);
    // The last finished line waits for one more: a word can be coloured for what follows it.
    const [at, cut] = breaks[breaks.length - 2] || [0, 0];
    while (s.code.childElementCount > s.lines) s.code.lastElementChild.remove();
    const done = cut ? lines(html.slice(0, cut - 1)) : '';
    s.code.insertAdjacentHTML('beforeend', done + lines(html.slice(cut)));
    if (cut) s.lines += text.slice(s.at, s.at + at).split('\n').length - 1;
    s.at += at;
    s.text = text;
    if (n !== s.n) {
      s.n = n;
      s.box.querySelector('.cr-code-meta').textContent = trn(n, '{n} line', '{n} lines');
      const more = s.box.querySelector('.cr-code-more');
      if (more && !s.box.classList.contains('cr-open')) more.textContent = tr('Show all {n} lines', { n });
    }
    return true;
  }

  // The reply is complete: its last block joins the others, ready for patch().
  function endStream(md) {
    const tail = md.querySelector(':scope > .cr-tail');
    if (tail) tail.replaceWith(...tail.childNodes);
  }

  // ---------------------------------------------------------------- patching
  // Changes `el` into `html` touching only the nodes that differ, so a message that grows
  // keeps its open cards, loaded pictures, text selection and scroll positions.
  // Returns the node that is in the page now.
  function morph(from, to) {
    if (from.isEqualNode(to)) return from;
    if (from.nodeName !== to.nodeName) { from.replaceWith(to); return to; }
    if (from.nodeType !== 1) { from.nodeValue = to.nodeValue; return from; }
    if (from.classList.contains('cr-thumb')) {
      if (from.dataset.img === to.dataset.img && from.dataset.imgPath === to.dataset.imgPath) return from;
      from.replaceWith(to);
      return to;
    }
    // What the page opens (data-cr="expand") is open or not in the html already. The rest stays as
    // the user left it: a call that failed comes open, but only the first time.
    if (to.dataset.lazy == null) {
      for (const c of ['cr-open', 'cr-copied']) if (from.classList.contains(c)) to.classList.add(c);
      if (from.classList.contains('cr-tool--error') && !from.classList.contains('cr-open')) to.classList.remove('cr-open');
    }
    if (from.hidden && from.classList.contains('cr-gallery')) to.hidden = true; // the page shows it again with a new picture
    if (from.dataset.on && from.dataset.imgPath === to.dataset.imgPath) to.dataset.on = from.dataset.on;
    for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
    for (const a of to.attributes) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
    if (!(from.classList.contains('cr-code-more') && from.parentElement.classList.contains('cr-open'))) morphChildren(from, to);
    return from;
  }
  // Nodes with a data-k keep it wherever they go; the rest are matched in order.
  function morphChildren(from, to) {
    // What the page added itself (a gallery for files named in the text) is not in the html.
    const old = [...from.childNodes].filter((n) => !n._own);
    const keyOf = (n) => (n.dataset && n.dataset.k) || '';
    const plain = old.filter((n) => !keyOf(n));
    const pairs = [...to.childNodes].map((n) => [n, keyOf(n) ? old.find((x) => keyOf(x) === keyOf(n)) : plain.shift()]);
    const kept = new Set(pairs.map(([, was]) => was));
    for (const n of old) if (!kept.has(n)) n.remove();
    let last = null;
    for (const [n, was] of pairs) {
      const place = last ? last.nextSibling : from.firstChild;
      if (was && was !== place) from.insertBefore(was, place);
      last = was ? morph(was, n) : from.insertBefore(n, place);
    }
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
    return `<span class="cr-usage" title="${tr('Re-read from cache: {n}', { n: tokens(reread) })}">${tr('{input} in · {output} out', { input: tokens(input), output: tokens(u.output) })}</span>`;
  }

  // Files sent with a message: a preview for images, a named chip for the rest.
  const SAFE_THUMB = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  function attachments(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return `<div class="cr-files">${list.map((f) => (f.kind === 'image' && SAFE_THUMB.test(f.thumb || '')
      ? `<img class="cr-file-img" src="${f.thumb}" alt="${esc(f.name)}" title="${esc(f.name)}"/>`
      : `<span class="cr-file" title="${esc(f.name)}">${ICON.file}<b>${esc(f.name)}</b><em>${esc({ image: tr('Image'), pdf: 'PDF' }[f.kind] || tr('Text'))}</em></span>`)).join('')}</div>`;
  }

  // opts.tools: every call to show with it, when it speaks for the steps after it too, and
  // opts.last: the last of those messages, which is the one its footer is about.
  function message(m, opts = {}) {
    if (!m) return '';
    if (m.role === 'summary') return summary(m);
    if (m.role === 'error') return error(m);
    const user = m.role === 'user';
    const end = opts.last || m;
    const id = esc(end.id || '');
    const at = time(end.at);
    const says = !!String(m.text || '').trim();
    const actions = opts.actions === false ? '' : `<div class="cr-actions">
${says ? `<button type="button" class="cr-icon-btn" data-cr="copy" title="${tr('Copy message')}">${ICON.copy}</button>` : ''}
${user && opts.canEdit ? `<button type="button" class="cr-icon-btn" data-cr="edit" data-id="${id}" title="${tr('Edit and send again from here')}">${ICON.edit}</button>` : ''}
${!user && end.id && opts.canBranch !== false ? `<button type="button" class="cr-icon-btn" data-cr="branch" data-id="${id}" title="${tr('Branch from here')}">${ICON.branch}</button>` : ''}</div>`;
    const tools = user ? '' : work(opts.tools || m.tools || [], opts);
    if (user) {
      return `<div class="cr-msg cr-msg--user" data-id="${id}"><div class="cr-main">${gallery(m.images)}${attachments(m.attachments)}${m.text || !((m.images || []).length + (m.attachments || []).length) ? `<div class="cr-bubble"><div class="cr-body">${markdown(m.text) || '&nbsp;'}</div></div>` : ''}
<div class="cr-foot">${at ? `<span class="cr-time">${esc(at)}</span>` : ''}${actions}</div></div></div>`;
    }
    // Steps without a word of their own (chatRender.css).
    const steps = tools && !says ? ' cr-msg--steps' : '';
    return `<div class="cr-msg cr-msg--assistant${steps}" data-id="${id}"><div class="cr-avatar" aria-hidden="true">${ICON.mark}</div>
<div class="cr-main"><div class="cr-body">${markdown(m.text)}</div>${tools}
<div class="cr-foot">${end.model ? `<span class="cr-model" title="${esc(end.model)}">${esc(modelName(end.model))}</span>` : ''}${usageLine(end.usage)}${at ? `<span class="cr-time">${esc(at)}</span>` : ''}${actions}</div></div></div>`;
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
  // The one thing that tells a call from others like it. A file is named from the chat's folder.
  function keyArg(input, folder) {
    const i = input && typeof input === 'object' ? input : {};
    const file = i.file_path || i.notebook_path;
    if (file && !i.command) { const p = shortPath(file, folder); return shorten(p.dir + p.name, 160); }
    const v = i.command || i.pattern || i.path || i.url || i.query || i.description;
    if (v) return shorten(v, 160);
    const first = Object.values(i).find((x) => typeof x === 'string');
    return first ? shorten(first, 160) : '';
  }
  const prettyName = (name) => {
    const n = String(name || 'tool');
    if (n.startsWith('mcp__')) { const p = n.split('__'); return `${p[1] || 'mcp'} · ${p.slice(2).join('__') || 'tool'}`; }
    return n;
  };

  const STATUS = { get running() { return `${Pixel.counting()}${tr('Running##tool')}`; }, get error() { return tr('Failed##tool'); }, get stopped() { return tr('Stopped##subagent'); }, get background() { return tr('In the background##tool'); }, get done() { return tr('Done##tool'); } };
  const status = (is) => `<span class="cr-status cr-status--${is}">${STATUS[is]}</span>`;
  // idle: nothing is running in the chat any more, so a call without a result was stopped.
  const stateOf = (t, idle) => (t.error ? 'error' : t.status || (t.output != null ? 'done' : idle ? 'stopped' : 'running'));
  const chevron = `<span class="cr-chev">${ICON.chevron}</span>`;
  const note = (text) => `<div class="cr-more-note">${text}</div>`;

  // What a call was given, when its line has no room for it, and what it answered.
  function details(t) {
    const command = String((t.input && t.input.command) || '');
    const asked = /\n/.test(command.trim()) || command.length > 100 ? `<pre class="cr-pre cr-cmd"><code>${lines(highlight(command.trim(), 'sh'))}</code></pre>` : '';
    const out = t.output == null ? '' : String(t.output).replace(/\n$/, '');
    const all = out ? out.split('\n') : [];
    const shown = all.slice(0, 400);
    return asked + (out ? `<pre class="cr-pre cr-out"><code>${shown.map((l) => `<span class="cr-ln">${esc(l)}</span>`).join('')}</code></pre>` : '')
      + (all.length > shown.length ? note(trn(all.length - shown.length, '{n} more line not shown', '{n} more lines not shown')) : '');
  }

  // The line of one call: what it is, what it works on and how it went.
  function toolLine(t, is, folder, more = '') {
    return `<span class="cr-tool-icon">${ICON[toolKind(t.name)]}</span>
<span class="cr-tool-name">${esc(prettyName(t.name))}</span><span class="cr-tool-arg">${esc(keyArg(t.input, folder))}</span>
${t.truncated ? `<span class="cr-badge">${tr('trimmed')}</span>` : ''}${is ? status(is) : ''}${more}`;
  }

  // One call as a card that opens. brief: it only says how it went when that is worth reading.
  function tool(t, opts = {}) {
    if (!t) return '';
    const is = stateOf(t, opts.idle);
    const body = details(t);
    return `<div class="cr-tool cr-tool--${toolKind(t.name)} cr-tool--${is}${is === 'error' ? ' cr-open' : ''}"${t.id ? ` data-k="${esc(t.id)}"` : ''}>
<button type="button" class="cr-tool-head" data-cr="toggle"${body ? '' : ' disabled'}>${toolLine(t, opts.brief && is === 'done' ? '' : is, opts.folder, body ? chevron : '')}</button>${body ? `<div class="cr-tool-body">${body}</div>` : ''}</div>`;
  }

  // ---------------------------------------------------------------- what Claude did
  // Between two texts: a line for its commands, readings and searches, a card for each agent, and
  // a row for each file it changed, which opens the lines that changed.
  // opts: { folder: of the chat, isOpen(key), live: more may come, idle, editor: its name }
  const MANY_FILES = 20;
  const isAgent = (t) => /^(agent|task)$/i.test(t.name);
  const isEdit = (t) => toolKind(t.name) === 'edit';
  const isPicture = (file) => IMAGE_FILE.test(file || '');

  function work(tools, opts) {
    if (!tools.length) return '';
    const { files, more } = filesOf(tools, opts.idle);
    // An edit is its file. One that failed is only a step on the way.
    const quiet = tools.filter((t) => !isAgent(t) && !(isEdit(t) && (t.changes || (t.output == null && !opts.idle))));
    const few = files.length <= MANY_FILES || open('files', opts) ? files : files.slice(0, MANY_FILES - 5);
    const hidden = files.length - few.length;
    // Pictures that a tool gave back, and picture files that were just written.
    const made = tools.filter((t) => isEdit(t) && stateOf(t) === 'done' && isPicture((t.input || {}).file_path)).map((t) => ({ path: t.input.file_path }));
    return `<div class="cr-tools" data-block="${esc(tools[0].id || '')}">${steps(quiet, opts)}${tools.filter(isAgent).map((t) => tool(t, opts)).join('')}${few.map((f) => fileRow(f, opts)).join('')}${
      hidden ? `<button type="button" class="cr-more-files" data-k="files" data-cr="expand">${trn(hidden + more, '{n} more file', '{n} more files')}</button>`
        : more ? note(trn(more, 'And {n} more file that is not listed', 'And {n} more files that are not listed')) : ''}${gallery([...tools.flatMap((t) => t.images || []), ...made])}</div>`;
  }
  const open = (key, opts) => (opts.isOpen ? opts.isOpen(key) : undefined);

  // A box that is only filled once the user opens it, and stays filled so it can fold.
  // key: what the page remembers it by.
  function lazy(key, cls, title, head, body, opts) {
    const is = open(key, opts);
    return `<div class="cr-tool ${cls}${is ? ' cr-open' : ''}" data-k="${esc(key)}" data-lazy=""><button type="button" class="cr-tool-head" data-cr="expand" aria-expanded="${!!is}"${title ? ` title="${esc(title)}"` : ''}>${head}${chevron}</button>${
      is === undefined ? '' : `<div class="cr-tool-body">${body()}</div>`}</div>`;
  }

  const COUNTED = {
    bash: (n) => trn(n, '{n} command', '{n} commands'),
    read: (n) => trn(n, '{n} file read', '{n} files read'),
    search: (n) => trn(n, '{n} search', '{n} searches'),
    web: (n) => trn(n, '{n} web page', '{n} web pages'),
    edit: (n) => trn(n, '{n} edit', '{n} edits'),
    other: (n) => trn(n, '{n} tool', '{n} tools'),
  };
  // All the calls that changed nothing by themselves, in one line that never grows. While Claude
  // works it also says what is running.
  function steps(list, opts) {
    if (!list.length) return '';
    const states = list.map((t) => stateOf(t, opts.idle));
    const at = states.lastIndexOf('running');
    const now = at >= 0 ? list[at] : opts.live ? list[list.length - 1] : null;
    if (list.length === 1) {
      const is = states[0];
      const body = details(list[0]);
      const line = toolLine(list[0], is === 'done' ? '' : is, opts.folder);
      return body ? lazy('steps', `cr-steps is-one cr-tool--${is}`, '', line, () => body, opts)
        : `<div class="cr-tool cr-steps is-one cr-tool--${is}" data-k="steps" data-lazy=""><button type="button" class="cr-tool-head" disabled>${line}</button></div>`;
    }
    const kinds = list.map((t) => { const k = toolKind(t.name); return k in COUNTED ? k : 'other'; });
    const count = Object.keys(COUNTED).map((k) => [k, kinds.filter((x) => x === k).length]).filter(([, n]) => n);
    const failed = states.filter((x) => x === 'error').length;
    return lazy('steps', `cr-steps${at >= 0 ? ' cr-tool--running' : ''}`, '', `<span class="cr-tool-icon">${ICON.bash}</span>
<span class="cr-steps-n">${count.map(([k, n]) => COUNTED[k](n)).join(' · ')}${failed ? ` · <em>${trn(failed, '{n} failed', '{n} failed##many')}</em>` : ''}</span>
<span class="cr-tool-arg">${now ? esc(keyArg(now.input, opts.folder)) : ''}</span>${at >= 0 ? status('running') : ''}`, () => list.map((t) => tool(t, { ...opts, brief: true })).join(''), opts);
  }

  // ---------------------------------------------------------------- files and their lines
  const slashes = (p) => String(p).replace(/\\/g, '/');
  const fileKey = (p) => slashes(p).toLowerCase();

  // A path from the folder of the chat: "../" leads to what is next to it. Of a file that is
  // somewhere else, only the end.
  function shortPath(file, folder) {
    const to = slashes(file).split('/');
    const from = slashes(folder || '').replace(/\/+$/, '').split('/');
    let same = 0;
    while (same < from.length && same < to.length - 1 && from[same].toLowerCase() === to[same].toLowerCase()) same++;
    const up = from.length - same;
    const short = same > 1 && up < 3 ? '../'.repeat(up) + to.slice(same).join('/') : to.length > 4 ? `…/${to.slice(-3).join('/')}` : to.join('/');
    const cut = short.lastIndexOf('/') + 1;
    return { dir: short.slice(0, cut), name: short.slice(cut) };
  }

  // The files that some calls changed, each one once: { path, kind, from, added, removed, busy:
  // being written right now, parts: its changes in order }. more: how many were not listed.
  function filesOf(tools, idle) {
    const files = new Map();
    let more = 0;
    for (const t of tools) {
      const path = t.input && (t.input.file_path || t.input.notebook_path);
      for (const c of t.changes || (isEdit(t) && t.output == null && path && !idle ? [{ path, busy: true }] : [])) {
        if (c.more) { more += c.more; continue; }
        const moved = c.from && files.get(fileKey(c.from));
        if (moved) files.delete(fileKey(c.from));
        const f = moved || files.get(fileKey(c.path)) || { was: c.kind !== 'new', is: true, from: null, added: null, removed: null, parts: [] };
        files.set(fileKey(c.path), f);
        f.path = c.path;
        if (c.busy) { f.busy = true; continue; }
        f.is = c.kind !== 'deleted';
        f.from = f.from || c.from || null;
        for (const k of ['added', 'removed']) if (c[k] != null) f[k] = (f[k] || 0) + c[k];
        f.parts.push(c);
      }
    }
    // One that was made and thrown away on the way changed nothing.
    return { more, files: [...files.values()].filter((f) => f.was || f.is).map((f) => ({ ...f, kind: !f.was ? 'new' : !f.is ? 'deleted' : f.from ? 'moved' : '' })) };
  }

  const pathHtml = (file, folder) => { const p = shortPath(file, folder); return `<span class="cr-path"><span>${esc(p.dir)}</span><b>${esc(p.name)}</b></span>`; };
  const KINDS = { get new() { return tr('New##file'); }, get deleted() { return tr('Deleted##file'); }, get moved() { return tr('Moved##file'); } };
  const kindHtml = (kind) => (kind ? `<span class="cr-badge cr-badge--${kind}">${KINDS[kind]}</span>` : '');
  const countHtml = (f) => `<span class="cr-count">${f.added ? `<span class="cr-plus">+${I18N.number(f.added)}</span>` : ''}${f.removed ? `<span class="cr-minus">−${I18N.number(f.removed)}</span>` : ''}</span>`;

  function fileRow(f, opts) {
    const head = `<span class="cr-tool-icon">${ICON[f.kind || 'edit']}</span>${pathHtml(f.path, opts.folder)}${kindHtml(f.kind)}${countHtml(f)}${f.busy ? `<span class="cr-status cr-status--running">${Pixel.counting()}${tr('Editing##file')}</span>` : ''}`;
    return lazy('f:' + fileKey(f.path), `cr-change${f.kind ? ` is-${f.kind}` : ''}`, f.path, head, () => fileBody(f, opts), opts);
  }

  function fileBody(f, opts) {
    const path = ` data-path="${esc(f.path)}"`;
    const buttons = f.kind === 'deleted' ? '' : `${opts.editor ? `<button type="button" class="cr-icon-btn" data-cr="openfile"${path} data-line="${lineOf(f)}">${ICON.external}<span>${tr('Open in {editor}', { editor: esc(opts.editor) })}</span></button>` : ''}<button type="button" class="cr-icon-btn" data-cr="showfile"${path} title="${tr('Show in folder')}">${ICON.folder}</button>`;
    const bar = `<div class="cr-file-bar"><span class="cr-file-path">${esc(f.path)}</span>${buttons}<button type="button" class="cr-icon-btn" data-cr="copypath"${path} title="${tr('Copy path')}">${ICON.copy}</button></div>`;
    const from = f.from ? note(tr('It was {path}', { path: esc(f.from) })) : '';
    const code = diffHtml(f.parts, f.path);
    if (isPicture(f.path) && f.kind !== 'deleted') return `${bar}${from}<div class="cr-gallery">${thumb({ path: f.path })}</div>${code}`;
    const none = f.added == null ? tr('Its lines are not known.') : f.kind === 'new' ? tr('An empty file.') : f.from ? '' : tr('No line changed.');
    return bar + from + (code || (none && !f.busy ? note(none) : ''));
  }

  // Where the last change starts, to open the file there.
  function lineOf(f) {
    const h = ((f.parts.findLast((c) => c.hunks.length) || {}).hunks || [])[0];
    return h && h.b ? h.b + Math.max(0, h.lines.findIndex((l) => l[0] !== ' ')) : 0;
  }

  // The lines of some changes to a file, coloured as its code. Their numbers and signs are for
  // the eye only (chatRender.css), so what is copied is code.
  const MOST_LINES = 1500;
  function diffHtml(parts, file) {
    const lang = (/\.(\w+)$/.exec(file) || [])[1];
    let left = MOST_LINES;
    let missing = 0;
    const out = [];
    for (const c of parts) {
      missing += c.cut || 0;
      for (const h of c.hunks) {
        const shown = h.lines.slice(0, left);
        left -= shown.length;
        missing += h.lines.length - shown.length;
        if (shown.length) out.push(hunkHtml({ ...h, lines: shown }, lang));
      }
    }
    return (out.length ? `<pre class="cr-pre cr-diff"><code>${out.join('<span class="cr-gap"></span>')}</code></pre>` : '')
      + (missing ? note(trn(missing, '{n} more line not shown', '{n} more lines not shown')) : '');
  }
  function hunkHtml(h, lang) {
    // Each version of the text is coloured whole: a comment can start lines before.
    const version = (other) => lineList(highlight(h.lines.filter((l) => l[0] !== other).map((l) => l.slice(1)).join('\n'), lang));
    const before = version('+');
    const after = version('-');
    let i = 0;
    let j = 0;
    return h.lines.map((l) => {
      const gone = l[0] === '-';
      const html = gone ? before[i] : after[j];
      const n = gone ? h.a + i : h.b + j;
      if (l[0] !== '+') i++;
      if (!gone) j++;
      return `<span class="cr-ln${gone ? ' cr-del' : l[0] === '+' ? ' cr-add' : ''}" data-n="${h.b || h.a ? n : ''}">${html || ' '}</span>`;
    }).join('');
  }

  // ---------------------------------------------------------------- permission
  const ANSWERED = { get allow() { return tr('Allowed'); }, get deny() { return tr('Denied'); }, get cancelled() { return tr('Not answered'); } };

  function permission(p, opts = {}) {
    if (!p) return '';
    const input = p.input && typeof p.input === 'object' ? p.input : {};
    const req = esc(p.requestId || '');
    const decided = ['allow', 'deny', 'cancelled'].includes(p.decision);
    if (p.tool === 'ExitPlanMode' && input.plan) return plan(p, input.plan, req, decided);
    // Answered: one line is enough.
    if (decided) {
      return `<div class="cr-perm cr-perm--done"><span class="cr-perm-icon">${ICON.shield}</span><span class="cr-tool-name">${esc(prettyName(p.tool))}</span><span class="cr-tool-arg">${esc(keyArg(input, opts.folder))}</span>
<span class="cr-badge cr-badge--${p.decision}">${p.always ? tr('Allowed for this chat') : ANSWERED[p.decision]}</span></div>`;
    }
    // What would change, line by line, or what would run.
    const what = String(input.command || input.file_path || input.path || input.url || '');
    const [file] = p.changes ? filesOf([p]).files : [];
    const preview = file
      ? `<div class="cr-perm-file" title="${esc(file.path)}">${pathHtml(file.path, opts.folder)}${kindHtml(file.kind)}${countHtml(file)}</div>${diffHtml(file.parts, file.path)}`
      : what || Object.keys(input).length ? `<pre class="cr-pre cr-perm-preview"><code>${esc(shorten(what || JSON.stringify(input, null, 2), 2000))}</code></pre>` : '';
    const wants = { bash: tr('Claude wants to run a command'), edit: tr('Claude wants to change a file'), read: tr('Claude wants to read a file') }[toolKind(p.tool)]
      || tr('Claude wants to use {tool}', { tool: esc(prettyName(p.tool)) });
    // A plan is approved each time; every other tool can be allowed for the rest of this chat.
    const canAlways = p.tool !== 'ExitPlanMode';
    return `<div class="cr-perm${file ? ' cr-perm--file' : ''}"><div class="cr-perm-head"><span class="cr-perm-icon">${ICON.shield}</span>
<div><b>${wants}</b><span class="cr-perm-tool">${esc(prettyName(p.tool))}</span></div></div>${preview}
<div class="cr-perm-actions"><button type="button" class="px-btn px-btn--primary" data-cr="allow" data-req="${req}">${tr('Allow')}</button>${canAlways ? `<button type="button" class="px-btn px-btn--ghost" data-cr="allowchat" data-req="${req}" title="${tr('Runs {tool} without asking for the rest of this chat only. Take it back from the mode menu.', { tool: esc(prettyName(p.tool)) })}">${tr('Allow in this chat')}</button>` : ''}<button type="button" class="px-btn px-btn--ghost" data-cr="deny" data-req="${req}">${tr('Deny')}</button></div></div>`;
  }

  // The plan Claude wrote in plan mode, waiting for a yes.
  function plan(p, text, req, decided) {
    return `<div class="cr-perm cr-plan${decided ? ' cr-perm--' + p.decision : ''}"><div class="cr-perm-head"><span class="cr-perm-icon">${ICON.shield}</span>
<div><b>${tr("Claude's plan")}</b><span class="cr-perm-tool">${tr('Nothing changes until you approve it')}</span></div></div><div class="cr-plan-body">${markdown(text)}</div>
<div class="cr-perm-actions">${decided
    ? `<span class="cr-badge cr-badge--${p.decision}">${{ allow: tr('Approved'), deny: tr('Keep planning'), cancelled: tr('Not answered') }[p.decision]}</span>`
    : `<button type="button" class="px-btn px-btn--primary" data-cr="allow" data-req="${req}">${tr('Approve and start')}</button><button type="button" class="px-btn px-btn--ghost" data-cr="deny" data-req="${req}">${tr('Keep planning')}</button>`}</div></div>`;
  }

  // ---------------------------------------------------------------- summary & error
  function summary(m) {
    const text = m.text || tr('Context compacted');
    const from = m.from != null ? tokens(m.from) : null;
    const to = m.to != null ? tokens(m.to) : null;
    const label = from && to ? tr('Context compacted · {from} → {to}', { from, to }) : text.replace(/:\s*/, ' · ');
    const kept = m.summary ? `<div class="cr-summary-body">${markdown(m.summary)}</div>` : '';
    // A summary the next message has not used yet: the user can check it and correct it.
    const review = m.editable ? `<div class="cr-summary-review"><span>${tr('Claude continues from this summary. Check it, and fix anything it got wrong before you send the next message.')}</span><button type="button" class="px-btn" data-cr="editsummary" data-id="${esc(m.id || '')}">${tr('Review summary')}</button></div>` : '';
    return `<div class="cr-summary"><div class="cr-summary-line"><span class="cr-rule"></span>
<button type="button" class="cr-summary-pill" data-cr="toggle"${kept ? '' : ' disabled'}>${ICON.compact}<span>${esc(label)}</span>${kept ? `<span class="cr-chev">${ICON.chevron}</span>` : ''}</button>
<span class="cr-rule"></span></div>${kept}${review}</div>`;
  }

  function error(m) {
    return `<div class="cr-error" data-id="${esc(m.id || '')}"><span class="cr-error-icon">${ICON.alert}</span>
<div class="cr-error-text">${esc(m.text || tr('Something went wrong.'))}</div>
<button type="button" class="px-btn px-btn--ghost" data-cr="retry"${m.id ? ` data-id="${esc(m.id)}"` : ''}>${ICON.retry}${tr('Retry')}</button></div>`;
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
        if (label) label.textContent = ok ? tr('Copied') : tr('Press Ctrl+C');
        setTimeout(() => { btn.classList.remove('cr-copied', 'cr-copy-failed'); if (label && before != null) label.textContent = before; }, 1400);
      };
      try { navigator.clipboard.writeText(text).then(() => done(true), () => done(false)); } catch { done(false); }
    } else if (act === 'toggle') {
      const box = btn.closest('.cr-tool, .cr-code, .cr-summary');
      if (!box) return;
      box.classList.toggle('cr-open');
      if (box.classList.contains('cr-code')) btn.textContent = box.classList.contains('cr-open') ? tr('Show less') : tr('Show all {n} lines', { n: box.querySelectorAll('.cr-ln').length });
    }
  }
  if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', onClick);

  return { markdown, codeBlock, highlight, message, tool, permission, shortPath, filesOf, summary, error, streaming, streamInto, endStream, patch, usageLine, toolKind, HANDLED_ACTIONS: ['copy', 'toggle'] };
})();
// A top-level const is not a property of window, where the chat page looks for it.
if (typeof window !== 'undefined') window.ChatRender = ChatRender;
