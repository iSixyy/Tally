'use strict';
/* global E */
/* exported Pick */
// Lists to choose from by typing: "/" and "@" in the text box (complete.js) and the command
// palette (palette.js). Which items match, in what order, and the arrows that go through them.
const Pick = (() => {
  // ---------- pure helpers (unit-tested) ----------
  // Without case or accents: "revision" finds "Revisión".
  const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = (s) => ` ${fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;

  // How well a name answers what was typed: higher is better, 0 is no match. `more` is other
  // text it can be found by, such as its description.
  function score(name, typed, more = '') {
    const q = fold(typed).trim();
    if (!q) return 1;
    const n = fold(name);
    if (n === q) return 100;
    if (n.startsWith(q)) return 90;
    if (words(name).includes(words(q))) return 70; // the start of a word in it
    if (n.includes(q)) return 50;
    const parts = q.split(/\s+/);
    if (parts.every((p) => n.includes(p))) return 40;
    const all = `${n} ${fold(more)}`;
    return parts.every((p) => all.includes(p)) ? 20 : 0;
  }

  // The items that match, best first. Equals keep the order they had.
  function rank(items, typed, { name = (x) => x.name, more = () => '' } = {}) {
    return items
      .map((x, i) => ({ x, i, s: score(name(x), typed, more(x)) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((r) => r.x);
  }

  // ---------- the list on the page ----------
  // The focus stays in the text box. box: the element for the list, with an id; row(item): what
  // a row shows; choose(item): it was clicked. Items with a `section` get it as a heading.
  function list({ box, input, row, choose }) {
    let items = [];
    let at = 0;
    box.setAttribute('role', 'listbox');
    input.setAttribute('aria-controls', box.id);
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.stopPropagation(); // a click outside a menu closes it, and the choice may open one
      const el = e.target.closest('[data-pick]');
      if (el) choose(items[Number(el.dataset.pick)]);
    });

    function mark() {
      box.querySelectorAll('[data-pick]').forEach((el, i) => { el.classList.toggle('is-on', i === at); el.setAttribute('aria-selected', String(i === at)); });
      if (items.length) input.setAttribute('aria-activedescendant', `${box.id}-${at}`); else input.removeAttribute('aria-activedescendant');
      if (at) box.querySelector('.is-on').scrollIntoView({ block: 'nearest' }); else box.scrollTop = 0;
    }

    return {
      current: () => items[at] || null,
      moved: () => at > 0,
      draw(next, note = '') {
        items = next;
        at = 0;
        box.innerHTML = (note ? `<div class="pick-h" role="presentation">${E(note)}</div>` : '') + items.map((x, i) => `${x.section && x.section !== (items[i - 1] || {}).section ? `<div class="pick-h" role="presentation">${E(x.section)}</div>` : ''}
          <div class="pick" id="${box.id}-${i}" data-pick="${i}" role="option">${row(x)}</div>`).join('');
        mark();
      },
      step(n) { if (items.length) { at = (at + n + items.length) % items.length; mark(); } },
      remove() { box.remove(); input.removeAttribute('aria-controls'); input.removeAttribute('aria-activedescendant'); },
    };
  }

  return { fold, score, rank, list };
})();
