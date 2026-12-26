'use strict';
/* global $, E, ICONS, setHTML, toast, state */
// Files attached to the message being written: picking, dropping, pasting, previews and
// warnings. Kept apart from chat.js, which only asks for the files when it sends.
const Attach = (() => {
  const MAX_FILES = 20;
  // The long edge Claude reads on a standard model. Bigger pictures are scaled down there
  // anyway; on the high-resolution models this is what saves tokens (the cost grows with area).
  const MAX_EDGE = 1568;
  const MB = 1048576;
  const MAX_IMAGE = 3.5 * MB;
  const KIND_NAME = { image: 'images', pdf: 'PDFs', text: 'text files' };

  const sizeText = (n) => (n >= MB ? (n / MB).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  // Why an attached file cannot go to this model (it can change after attaching), or null.
  function problem(file, model) {
    if (!model || !file || file.loading) return null;
    if (model.accepts && !model.accepts[file.kind]) return `${model.label} can't read ${KIND_NAME[file.kind] || 'this file'}`;
    if (file.byPath && model.engine === 'api') return `Too long for ${model.label} on the API`;
    return null;
  }

  // The size an image is sent at: Claude does not see more detail than this.
  function fit(width, height, edge = MAX_EDGE) {
    const scale = Math.min(1, edge / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
  }

  // The second line of a chip.
  function detail(file, bad) {
    if (bad) return bad;
    if (file.loading) return 'Reading…';
    return file.byPath ? 'Long file: Claude reads it in parts' : sizeText(file.size);
  }

  const canvasBlob = (bmp, { width, height }, type, q) => new Promise((resolve) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const g = c.getContext('2d');
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, width, height); }
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, width, height);
    c.toBlob(resolve, type, q);
  });
  const dataUrl = (blob) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });

  // Reads a file for the engine. Big images are made smaller, and formats only the window can
  // open become PNG.
  async function prepare(file, filePath) {
    const out = { name: file.name || 'image.png', size: file.size, path: filePath || '' };
    if (/^image\//.test(file.type) && !/svg/.test(file.type)) {
      const native = /^image\/(png|jpeg|gif|webp)$/.test(file.type);
      const bmp = await createImageBitmap(file).catch(() => null);
      if (!bmp && native) throw new Error(`${out.name} can't be opened: the image is damaged.`);
      if (bmp) {
        const to = fit(bmp.width, bmp.height);
        let blob = file;
        if (to.scale < 1 || file.size > MAX_IMAGE || !native) {
          blob = await canvasBlob(bmp, to, file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.92);
          if (blob && blob.size > MAX_IMAGE) blob = await canvasBlob(bmp, to, 'image/jpeg', 0.88);
        }
        const small = await canvasBlob(bmp, fit(bmp.width, bmp.height, 320), 'image/jpeg', 0.8);
        bmp.close();
        if (!blob) throw new Error(`${out.name} could not be read.`);
        return { ...out, width: to.width, height: to.height, size: blob.size, data: await blob.arrayBuffer(), thumb: small ? await dataUrl(small) : null };
      }
    }
    // The start of a very big file is enough to know what it is.
    const part = file.size > 25 * MB ? file.slice(0, MB) : file;
    try { return { ...out, data: await part.arrayBuffer() }; } catch { throw new Error(`${out.name} could not be read. Folders can't be attached.`); }
  }

  const CLIP = '<svg viewBox="0 0 24 24"><path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.6"/></svg>';
  const FILE = '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  const CROSS = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';

  // o: { call(fn, ...args), pathOf(file), ready(), model(), target(), changed(), errText(e) }
  // Works inside #chatComposer: the tray goes on top of the text box and the paper clip at the
  // start of its bar. draw() puts them back when the composer was drawn again.
  function create(o) {
    let files = []; // { id, name, kind, size, tokens, thumb, byPath } or { name, loading }
    let notes = []; // why some files were not attached
    let n = 0;
    const picker = document.createElement('input');
    Object.assign(picker, { type: 'file', multiple: true, hidden: true, id: 'chatFile' });
    picker.addEventListener('change', () => { const list = [...picker.files]; picker.value = ''; add(list); });
    document.body.append(picker);

    // Chips are added, changed and removed one by one, so each one comes in only once.
    function patch(row, items) {
      const old = new Map([...row.children].map((el) => [el.dataset.key, el]));
      for (const { key, cls, title, html } of items) {
        let el = old.get(key);
        old.delete(key);
        if (!el) { el = document.createElement('div'); el.dataset.key = key; row.append(el); }
        if (el.className !== cls) el.className = cls;
        if (el.title !== title) el.title = title;
        setHTML(el, html);
      }
      for (const el of old.values()) el.remove();
    }

    function draw() {
      const box = document.querySelector('#chatComposer .cp-composer');
      if (!box) return;
      if (!$('#chatFiles')) box.insertAdjacentHTML('afterbegin', '<div class="cp-files" id="chatFiles"><div class="cp-notes" role="alert"></div><div class="cp-file-row"></div></div>');
      if (!$('#chatClip')) box.querySelector('.cp-composer-bar').insertAdjacentHTML('afterbegin', `<button class="cp-clip" id="chatClip" data-attach="pick" title="Attach files (you can also paste or drop them)" aria-label="Attach files">${CLIP}</button>`);
      $('#chatClip').disabled = !o.ready();
      const model = o.model();
      patch($('#chatFiles .cp-notes'), notes.map((x) => ({ key: x.key, cls: 'cp-filenote', title: '', html: `${ICONS.alert}<span>${E(x.text)}</span><button data-attach="dismiss" data-key="${x.key}" title="Dismiss" aria-label="Dismiss">${CROSS}</button>` })));
      patch($('#chatFiles .cp-file-row'), files.map((f) => {
        const bad = problem(f, model);
        return { key: f.key, cls: `cp-file${bad ? ' bad' : ''}${f.loading ? ' loading' : ''}`, title: bad || f.name,
          html: `${f.thumb ? `<img src="${E(f.thumb)}" alt=""/>` : `<i>${f.loading ? '<i class="cr-spin"></i>' : FILE}</i>`}<span><b>${E(f.name)}</b><em>${E(detail(f, bad))}</em></span>${f.loading ? '' : `<button data-attach="remove" data-key="${f.key}" title="Remove" aria-label="Remove ${E(f.name)}">${CROSS}</button>`}` };
      }));
    }

    function changed() { draw(); o.changed(); }
    const note = (text) => notes.push({ key: 'n' + ++n, text });

    async function add(list) {
      if (!list.length) return;
      if (!o.ready()) { toast('Pick an account and a model first.'); return; }
      notes = [];
      const target = o.target();
      const room = Math.max(0, MAX_FILES - files.length);
      if (list.length > room) note(`Up to ${MAX_FILES} files fit in one message; the rest were not attached.`);
      const slots = list.slice(0, room).map((file) => ({ file, chip: { key: 'f' + ++n, name: file.name || 'image.png', loading: true } }));
      files.push(...slots.map((s) => s.chip));
      changed();
      for (const { file, chip } of slots) {
        let meta = null;
        try { meta = await o.call('attach', { ...target, file: await prepare(file, o.pathOf(file)) }); } catch (e) {
          const why = o.errText(e);
          note(why.includes(chip.name) ? why : `${chip.name} was not attached. ${why}`);
        }
        const i = files.indexOf(chip);
        if (i >= 0) files.splice(i, 1, ...(meta ? [{ ...meta, key: chip.key }] : []));
        changed();
      }
      const t = $('#chatInput');
      if (t) t.focus();
    }

    function remove(key) {
      const f = files.find((x) => x.key === key);
      files = files.filter((x) => x !== f);
      if (f && f.id) o.call('detach', [f.id]).catch(() => { /* forgotten with the window */ });
      changed();
    }

    // ---------- picking, pasting and dropping ----------
    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-attach]');
      if (!b) return;
      if (b.dataset.attach === 'pick') picker.click();
      if (b.dataset.attach === 'remove') remove(b.dataset.key);
      if (b.dataset.attach === 'dismiss') { notes = notes.filter((x) => x.key !== b.dataset.key); draw(); }
    });
    const here = () => state.view === 'chat' && !!$('#chatRoot') && $('#modal').hidden;
    document.addEventListener('paste', (e) => {
      const list = [...((e.clipboardData && e.clipboardData.files) || [])];
      // Copied cells or formatted text also carry a picture of themselves: the text is meant.
      if (!here() || !list.length || e.clipboardData.getData('text/plain')) return;
      e.preventDefault();
      add(list);
    });
    const hasFiles = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'));
    function dropZone(on) {
      const p = $('#chatPane');
      if (!p) return;
      if (on && !p.querySelector('.cp-drop')) {
        p.insertAdjacentHTML('beforeend', `<div class="cp-drop" aria-hidden="true"><div>${CLIP}<b>Drop to attach</b><span>Images, PDFs, text and code</span></div></div>`);
        void p.offsetWidth; // so the first time fades in too
      }
      p.classList.toggle('dropping', on);
    }
    const onPane = (e) => here() && o.ready() && !!e.target.closest && !!e.target.closest('#chatPane');
    // Dropping a file anywhere never opens it in the window.
    document.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const ok = onPane(e);
      e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
      dropZone(ok);
    });
    document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dropZone(false); });
    document.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dropZone(false);
      if (onPane(e)) add([...e.dataTransfer.files]);
    });

    return {
      draw,
      add,
      count: () => files.length,
      tokens: () => files.reduce((s, f) => s + (f.tokens || 0), 0),
      // Why the message cannot be sent yet, or null.
      blocked() {
        if (files.some((f) => f.loading)) return 'Still reading the attached files…';
        const model = o.model();
        const bad = files.map((f) => problem(f, model)).find(Boolean);
        return bad ? bad + '. Remove it or pick another model.' : null;
      },
      // The files for a message; the tray is empty afterwards.
      take() { const list = files; files = []; notes = []; changed(); return list; },
      // Puts them back when the message could not be sent.
      giveBack(list) { files = [...list, ...files]; changed(); },
    };
  }

  return { create, problem, fit, detail, sizeText };
})();
if (typeof window !== 'undefined') window.Attach = Attach;
