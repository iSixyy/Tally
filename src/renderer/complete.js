'use strict';
/* global $, E, ICONS, Pick */
/* exported Complete */
// What "/" and "@" open above the text box of a chat. "/": the commands and skills of Claude
// Code, the prompts of the Library and Tally's own actions. "@": files of the project. Kept
// apart from chat.js, which says what there is and carries it out.
const Complete = (() => {
  const MAX_ROWS = 80;
  const SLOW_MS = 250; // a list that takes longer says that it is on its way
  const ORDER = ['project', 'user', 'library', 'tally', 'plugin', 'claude'];
  const tags = () => ({ project: tr('Project'), user: tr('Yours'), library: tr('Library'), tally: 'Tally', plugin: tr('Plugin'), claude: 'Claude Code' });

  // ---------- pure helpers (unit-tested) ----------
  // What is being written at the caret, { kind: '/' or '@', typed, start, end }, or null.
  // start and end mark what the chosen row takes the place of.
  function at(text, caret) {
    const before = text.slice(0, caret);
    const after = text.slice(caret);
    // Claude Code only takes a command at the start of a message.
    const slash = /^\/([^\s/]*)$/.exec(before);
    if (slash) {
      const rest = /^\S*/.exec(after)[0];
      return rest.includes('/') ? null : { kind: '/', typed: slash[1], start: 0, end: caret + rest.length };
    }
    const file = /(?:^|\s)@(?:"([^"\n]*)|([^\s"]*))$/.exec(before);
    if (!file) return null;
    const quoted = file[1] != null;
    const typed = quoted ? file[1] : file[2];
    const rest = (quoted ? /^[^"\n]*"/ : /^[^\s"]*/).exec(after);
    return { kind: '@', typed, start: caret - typed.length - (quoted ? 2 : 1), end: caret + (rest ? rest[0].length : 0) };
  }

  // How a file is cited. A folder stays open, to go on inside it.
  function cite(path) {
    const end = path.endsWith('/') ? '' : ' ';
    return /\s/.test(path) ? `@"${path}${end && '" '}` : `@${path}${end}`;
  }

  // The rows for "/": where they come from decides the order until something is typed.
  function commands(items, typed) {
    const sorted = items.map((x, i) => [x, i]).sort(([a, i], [b, j]) => ORDER.indexOf(a.from) - ORDER.indexOf(b.from) || i - j).map(([x]) => x);
    // "/careful-code" finds the prompt "Careful code review" too: a space would end the name.
    return Pick.rank(sorted, typed.replace(/-/g, ' '), { name: (x) => x.name.replace(/-/g, ' '), more: (x) => x.description });
  }

  // What a command takes, while it is being written: "/review 12" -> "/review [pr number]".
  function hint(text, items) {
    const m = /^\/(\S+)[^\S\n][^\n]*$/.exec(text);
    const c = m && items.find((x) => x.name === m[1] && x.body == null);
    return c && c.hint ? `/${c.name} ${c.hint}` : '';
  }

  // The files the tools of a chat worked on, newest first, as paths inside its folder.
  function recentFiles(messages, folder, max = 8) {
    const slashes = (p) => String(p || '').replace(/\\/g, '/');
    const root = slashes(folder).replace(/\/+$/, '') + '/';
    const out = [];
    for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
      for (const t of [...(messages[i].tools || [])].reverse()) {
        const p = slashes(t.input && (t.input.file_path || t.input.notebook_path));
        const inside = p.slice(root.length);
        if (inside && p.toLowerCase().startsWith(root.toLowerCase()) && !out.includes(inside)) out.push(inside);
      }
    }
    return out.slice(0, max);
  }

  function row(r) {
    if (r.path == null) return `<b>${r.body == null ? '/' : ''}${E(r.name)}</b><span>${E(r.description)}</span><em>${E(tags()[r.from] || '')}</em>`;
    const cut = r.path.lastIndexOf('/', r.path.length - 2) + 1;
    return `${r.path.endsWith('/') ? ICONS.folder : ICONS.file}<b>${E(r.path.slice(cut))}</b><span>${E(r.path.slice(0, cut))}</span>`;
  }

  // ---------- on the page ----------
  // o: { commands() -> Promise of { name, description, hint, from, body?, run? },
  //      files(typed) -> Promise of paths, folder() -> its name, changed() }
  function create(o) {
    let spot = null; // what is being written, while there is something to offer
    let shut = null; // closed with Esc, until something else is written
    let list = null; // Pick.list, while it is on screen
    let offer = Promise.resolve([]); // what "/" has, asked for once each time it opens
    let known = [];
    let turn = 0; // an answer that comes after the next letter is not used

    const input = () => $('#chatInput');
    const same = (a, b) => !!a && !!b && a.kind === b.kind && a.start === b.start;

    function close() {
      spot = null;
      turn++;
      if (list) list.remove();
      list = null;
    }

    function show(items, note) {
      if (!list) {
        $('#chatComposer').insertAdjacentHTML('beforeend', `<div class="cp-complete px-menu px-scroll" id="chatComplete" aria-label="${tr('Suggestions')}"></div>`);
        list = Pick.list({ box: $('#chatComplete'), input: input(), row, choose });
      }
      list.draw(items, note);
    }

    async function update() {
      const t = input();
      const now = t && document.activeElement === t && t.selectionStart === t.selectionEnd ? at(t.value, t.selectionStart) : null;
      if (!same(now, shut)) shut = null;
      if (!now || shut) {
        close();
        const takes = t && document.activeElement === t ? hint(t.value, known) : '';
        if (takes) show([], takes);
        return;
      }
      if (!same(now, spot)) {
        close();
        if (now.kind === '/') offer = o.commands().then((all) => { known = all; return all; }, () => []);
      }
      spot = now;
      const mine = ++turn;
      const slow = setTimeout(() => { if (mine === turn && !list) show([], now.kind === '/' ? tr('Looking for commands…') : tr('Looking for files…')); }, SLOW_MS);
      const section = now.kind === '/' ? tr('Commands and prompts') : tr('Files in {folder}', { folder: o.folder() });
      const found = now.kind === '/' ? commands(await offer, now.typed) : (await o.files(now.typed).catch(() => [])).map((path) => ({ path }));
      clearTimeout(slow);
      if (mine !== turn) return;
      if (found.length) show(found.slice(0, MAX_ROWS).map((x) => ({ ...x, section }))); else if (list) { list.remove(); list = null; }
    }

    // Writes as if it were typed, so Ctrl+Z takes it back.
    function write(where, text) {
      const t = input();
      const spare = text.endsWith(' ') && t.value[where.end] === ' ' ? 1 : 0; // never two spaces
      t.focus();
      t.setSelectionRange(where.start, where.end + spare);
      if (!document.execCommand(text ? 'insertText' : 'delete', false, text)) {
        t.setRangeText(text, t.selectionStart, t.selectionEnd, 'end');
        t.dispatchEvent(new Event('input', { bubbles: true }));
      }
      t.scrollTop = t.scrollHeight;
    }

    function choose(r) {
      const t = input();
      const where = at(t.value, t.selectionStart) || spot;
      close();
      write(where, r.run ? '' : r.path != null ? cite(r.path) : r.body != null ? r.body : `/${r.name} `);
      if (r.run) r.run();
      o.changed();
    }

    // Keys of the text box while the list is open. True when the key was for the list.
    function key(e) {
      const r = list && list.current();
      if (!r || e.target !== input() || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return false;
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) { list.step(step); return true; }
      if (e.key === 'Escape') { shut = spot; close(); return true; }
      if (e.shiftKey || (e.key !== 'Enter' && e.key !== 'Tab')) return false;
      // The whole name is already written: Enter sends the message.
      if (e.key === 'Enter' && !r.run && r.body == null && (r.path || r.name) === spot.typed) { close(); return false; }
      choose(r);
      return true;
    }

    // The caret can also leave a name without anything being typed.
    document.addEventListener('selectionchange', () => { const t = input(); if (spot && document.activeElement === t && !same(at(t.value, t.selectionStart), spot)) close(); });
    document.addEventListener('focusout', (e) => { if (e.target === input()) close(); });

    return { update, key, close, known: (name) => known.find((x) => x.name === name) || null };
  }

  return { create, at, cite, commands, hint, recentFiles };
})();
