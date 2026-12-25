'use strict';
/* exported ImageViewer */
// Full-size preview for the pictures and videos of a chat. The current one floats in a glass
// frame over a soft backdrop made of its own colours; the ones before and after wait at the
// sides as small cards. It grows out of the thumbnail that was clicked and goes back into it.
// Only transform and opacity are animated. The backdrop is a tiny blurred copy, drawn once
// for each item and stretched, so nothing is ever blurred while it moves.
const ImageViewer = (() => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  // Zoom that keeps the point under the pointer still. x and y are measured from the centre.
  function zoomAt(v, factor, x, y) {
    const z = clamp(v.z * factor, 1, 8);
    if (z === 1) return { z: 1, x: 0, y: 0 };
    const k = z / v.z;
    return { z, x: x - (x - v.x) * k, y: y - (y - v.y) * k };
  }
  // Seconds as m:ss. Some recordings do not know their own length: those show nothing.
  function clock(s) {
    if (!Number.isFinite(s) || s < 0) return '';
    const t = Math.floor(s);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }

  let st = null;
  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const icon = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
  const PLAY = '<svg class="pic-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8L18.4 12z"/></svg>';
  const isVideo = (it) => it.kind === 'video';

  function slide(it, i) {
    const w = it.width || 1280;
    const h = it.height || 800;
    const media = isVideo(it)
      ? `<video playsinline preload="metadata"></video>${PLAY}<div class="iv-seek" hidden><i></i><span></span></div><p class="iv-fail" hidden>This video cannot be played here. Open it from its folder.</p>`
      : `<img alt="${esc(it.name || '')}" draggable="false" decoding="async"/>`;
    return `<div class="iv-slide" data-i="${i}" style="--ar:${(w / h).toFixed(4)};--nw:${w}px"><div class="iv-card"><div class="iv-media">${media}</div><span class="iv-go">${icon('<path d="M9 6l6 6-6 6"/>')}</span></div></div>`;
  }

  // items: [{ src, kind, name, path, width, height, el, media }]; el is the thumbnail and
  // media its loaded <img> or <video>. onReveal(item) shows the file in its folder.
  function open(items, index, { onReveal, onToast } = {}) {
    if (!items.length) return;
    if (st) close(true);
    const root = document.createElement('div');
    root.className = 'iv';
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Preview');
    root.innerHTML = `<div class="iv-bg" data-iv="close"><canvas width="64" height="40"></canvas><canvas width="64" height="40"></canvas></div>
      <div class="iv-stage">${items.map(slide).join('')}</div>
      <div class="iv-bar"><span class="iv-name"></span><span class="iv-count"></span>
        <button type="button" data-iv="copy" title="Copy picture (Ctrl+C)">${icon('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>')}</button>
        <button type="button" data-iv="reveal" title="Show in folder">${icon('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>')}</button>
        <button type="button" data-iv="close" title="Close (Esc)">${icon('<path d="M7 7l10 10M17 7L7 17"/>')}</button></div>
      ${items.length > 2 ? `<div class="iv-strip">${items.map((it, i) => `<button type="button" data-iv="go" data-i="${i}" title="${esc(it.name || '')}">${isVideo(it) ? PLAY : `<img src="${esc(it.src)}" alt="" decoding="async"/>`}</button>`).join('')}</div>` : ''}`;
    root.classList.toggle('has-strip', items.length > 2);
    document.body.appendChild(root);
    st = { root, items, at: index, view: { z: 1, x: 0, y: 0 }, onReveal, onToast, back: document.activeElement, drag: null, layer: 0 };
    const page = document.querySelector('.shell');
    if (page) page.inert = true;
    root.addEventListener('click', onClick);
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('dblclick', (e) => { if (e.target.closest('.is-now .iv-media')) zoom(st.view.z > 1 ? 0 : 2.5, e); });
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    document.addEventListener('keydown', onKey, true);
    show(index);
    root.focus();
    requestAnimationFrame(() => { if (!st || st.root !== root) return; root.classList.add('is-in'); fly(false); });
  }

  const nowSlide = () => st.root.querySelector('.iv-slide.is-now');
  const nowCard = () => nowSlide().firstElementChild;

  // Grows out of the thumbnail, or shrinks back into it.
  function fly(out) {
    const it = st.items[st.at];
    const card = nowCard();
    const from = it.el && it.el.isConnected ? it.el.getBoundingClientRect() : null;
    const to = card.getBoundingClientRect();
    // A thumbnail that is scrolled away is not a place to fly to.
    if (calm() || !from || !from.width || !to.width || from.bottom < 0 || from.top > window.innerHeight) return;
    const small = { transform: `translate(${from.left + from.width / 2 - to.left - to.width / 2}px, ${from.top + from.height / 2 - to.top - to.height / 2}px) scale(${Math.max(from.width / to.width, from.height / to.height)})`, opacity: out ? 0 : 0.3 };
    const full = { transform: 'none', opacity: 1 };
    card.animate(out ? [full, small] : [small, full], { duration: out ? 210 : 340, easing: 'cubic-bezier(.2,.8,.2,1)', fill: out ? 'forwards' : 'none' });
  }

  // Paints the hidden backdrop layer with the current item and fades it in over the other.
  function tint(source) {
    const layers = st.root.querySelectorAll('.iv-bg canvas');
    const next = layers[1 - st.layer];
    const c = next.getContext('2d');
    c.clearRect(0, 0, 64, 40);
    c.filter = 'blur(7px) saturate(1.5)';
    try { c.drawImage(source, -10, -8, 84, 56); } catch { return; } // past the edges, so the blur has no dark border
    layers[st.layer].classList.remove('is-on');
    next.classList.add('is-on');
    st.layer = 1 - st.layer;
  }

  function wire(video, el) {
    const seek = el.querySelector('.iv-seek');
    const state = () => el.classList.toggle('is-playing', !video.paused && !video.ended);
    for (const e of ['play', 'pause', 'ended']) video.addEventListener(e, state);
    video.addEventListener('timeupdate', () => {
      if (!Number.isFinite(video.duration)) return;
      seek.firstElementChild.style.transform = `scaleX(${video.currentTime / video.duration || 0})`;
      seek.lastElementChild.textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
    });
    video.addEventListener('durationchange', () => { seek.hidden = !Number.isFinite(video.duration); });
    video.addEventListener('error', () => { el.classList.add('is-broken'); el.querySelector('.iv-fail').hidden = false; });
  }

  function show(i) {
    const n = st.items.length;
    st.at = clamp(i, 0, n - 1);
    st.view = { z: 1, x: 0, y: 0 };
    st.root.classList.remove('is-zoomed');
    st.root.querySelectorAll('.iv-slide').forEach((el, k) => {
      const d = k - st.at;
      el.style.setProperty('--d', clamp(d, -2, 2));
      el.classList.toggle('is-now', d === 0);
      el.classList.toggle('is-before', d < 0);
      el.classList.toggle('is-far', Math.abs(d) > 1);
      const m = el.querySelector('img, video');
      const video = isVideo(st.items[k]);
      if (d && video) m.pause();
      if (Math.abs(d) <= 2 && !m.getAttribute('src')) {
        if (video) wire(m, el);
        m.src = st.items[k].src;
      }
      el.firstElementChild.style.transform = '';
    });
    const it = st.items[st.at];
    if (it.media) tint(it.media);
    st.root.querySelector('.iv-name').textContent = it.name || (isVideo(it) ? 'Video' : 'Picture');
    st.root.querySelector('.iv-count').textContent = n > 1 ? `${st.at + 1} of ${n}` : '';
    st.root.querySelector('[data-iv="reveal"]').hidden = !it.path;
    st.root.querySelector('[data-iv="copy"]').hidden = isVideo(it);
    st.root.querySelectorAll('.iv-strip button').forEach((b, k) => {
      b.classList.toggle('is-now', k === st.at);
      if (k === st.at) b.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', inline: 'center', block: 'nearest' });
    });
  }

  function togglePlay() {
    const v = nowSlide().querySelector('video');
    if (!v || v.error) return;
    if (v.paused) v.play().catch(() => {}); else v.pause();
  }

  function applyView(smooth) {
    const card = nowCard();
    card.style.transition = smooth ? '' : 'none';
    card.style.transform = st.view.z === 1 ? '' : `translate(${st.view.x}px, ${st.view.y}px) scale(${st.view.z})`;
    st.root.classList.toggle('is-zoomed', st.view.z > 1);
  }
  function zoom(factor, e) {
    if (isVideo(st.items[st.at])) return;
    const r = st.root.querySelector('.iv-stage').getBoundingClientRect();
    st.view = factor ? zoomAt(st.view, factor, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) : { z: 1, x: 0, y: 0 };
    applyView(true);
  }

  function onWheel(e) {
    e.preventDefault();
    if (!st) return;
    if (e.target.closest('.iv-strip')) { st.root.querySelector('.iv-strip').scrollLeft += e.deltaY + e.deltaX; return; }
    zoom(Math.exp(-e.deltaY * 0.0022), e);
  }
  function onDown(e) {
    if (!st || st.view.z === 1 || !e.target.closest('.iv-slide.is-now')) return;
    st.drag = { x: e.clientX - st.view.x, y: e.clientY - st.view.y };
    st.root.setPointerCapture(e.pointerId);
  }
  function onMove(e) {
    if (!st || !st.drag) return;
    st.view.x = e.clientX - st.drag.x;
    st.view.y = e.clientY - st.drag.y;
    applyView(false);
  }
  function onUp() { if (st) st.drag = null; }

  async function copy() {
    if (isVideo(st.items[st.at])) return;
    const img = nowSlide().querySelector('img');
    const say = st.onToast || (() => {});
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || img.width;
      c.height = img.naturalHeight || img.height;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => { c.toBlob(r, 'image/png'); });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      say('Picture copied');
    } catch { say('Could not copy the picture.'); }
  }

  function onClick(e) {
    if (!st) return;
    const seek = e.target.closest('.is-now .iv-seek');
    if (seek) {
      const r = seek.getBoundingClientRect();
      const v = nowSlide().querySelector('video');
      v.currentTime = clamp((e.clientX - r.left) / r.width, 0, 1) * v.duration;
      return;
    }
    const b = e.target.closest('[data-iv]');
    if (!b) {
      const card = e.target.closest('.iv-card');
      if (!card) { if (e.target.closest('.iv-stage') && st.view.z === 1) close(); return; }
      const i = Number(card.parentElement.dataset.i);
      if (i === st.at) togglePlay(); else show(i);
      return;
    }
    switch (b.dataset.iv) {
      case 'close': close(); break;
      case 'go': show(Number(b.dataset.i)); break;
      case 'copy': copy(); break;
      case 'reveal': if (st.onReveal) st.onReveal(st.items[st.at]); break;
    }
  }

  function onKey(e) {
    if (!st) return;
    const onButton = e.target.closest && e.target.closest('.iv button');
    const act = { Escape: () => close(), ArrowLeft: () => show(st.at - 1), ArrowRight: () => show(st.at + 1), Home: () => show(0), End: () => show(st.items.length - 1), ' ': onButton ? null : togglePlay }[e.key];
    if (act) act();
    else if (e.key.toLowerCase() === 'c' && (e.ctrlKey || e.metaKey)) copy();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function close(now) {
    if (!st) return;
    const s = st;
    document.removeEventListener('keydown', onKey, true);
    s.root.querySelectorAll('video').forEach((v) => v.pause());
    if (!now && s.view.z === 1) fly(true);
    s.root.classList.remove('is-in');
    s.root.classList.add('is-out');
    st = null;
    const page = document.querySelector('.shell');
    if (page) page.inert = false;
    if (now || calm()) s.root.remove(); else setTimeout(() => s.root.remove(), 210);
    if (s.back && s.back.isConnected) s.back.focus({ preventScroll: true });
  }

  return { open, close, zoomAt, clock, PLAY };
})();
if (typeof window !== 'undefined') window.ImageViewer = ImageViewer;
