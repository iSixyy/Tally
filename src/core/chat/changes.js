'use strict';
// What Claude changed in files, line by line: the rows of a chat that name each file, with the
// lines it added and removed, and the diff they open.
//
// A change: { path, kind, from, added, removed, hunks, cut }
//   kind            'new', 'deleted' or 'moved' (from: where it was); none when it was edited
//   added, removed  how many lines; null when only the name is known
//   hunks           [{ a, b, lines }]: a and b number its first line before and after (0 when
//                   that is not known), and lines start with ' ', '-' or '+' as in a patch
//   cut             how many lines are left out of hunks
// A command that changes many files ends its list with { more }: how many are not in it.

const fs = require('fs');
const path = require('path');

const CONTEXT = 3; // lines around a change that stay the same
const MAX_LINES = 400; // of a file
const MAX_CHARS = 400; // of a line: a minified file has all of it in one
const MAX_STEPS = 1500; // lines that differ before the search for the shortest diff gives up
const MAX_READ = 4 * 1024 * 1024;

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const isEdit = (name) => EDIT_TOOLS.has(name);

// Lines without their ends, so a file that only changed from CRLF to LF has no changes.
function linesOf(text) {
  const all = String(text == null ? '' : text).replace(/^\uFEFF/, '').split('\n');
  if (all[all.length - 1] === '') all.pop();
  return all.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
}

// The lines that stay between two lists, as pairs of positions, last first (Myers, O(ND)).
// null when they are too different to look for them.
function kept(a, b) {
  const max = Math.min(a.length + b.length, MAX_STEPS);
  const reach = new Int32Array(2 * max + 3); // how far each diagonal got
  const mid = max + 1;
  const trail = [];
  for (let d = 0; d <= max; d++) {
    trail.push(reach.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[mid + k - 1] < reach[mid + k + 1]) ? reach[mid + k + 1] : reach[mid + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      reach[mid + k] = x;
      if (x >= a.length && x - k >= b.length) return walkBack(trail, a.length, b.length);
    }
  }
  return null;
}

function walkBack(trail, endX, endY) {
  const pairs = [];
  let x = endX;
  let y = endY;
  for (let d = trail.length - 1; d >= 0; d--) {
    const at = (k) => trail[d][k + d + 1];
    const k = x - y;
    const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(from);
    while (x > px && y > px - from) pairs.push([--x, --y]);
    if (d) { x = px; y = px - from; }
  }
  return pairs;
}

// Where two lists differ: [{ a0, a1, b0, b1 }], the lines a0 to a1 became the lines b0 to b1.
function differences(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  // Numbers compare faster than lines.
  const ids = new Map();
  const id = (l) => { if (!ids.has(l)) ids.set(l, ids.size); return ids.get(l); };
  const pairs = kept(a.slice(start, endA).map(id), b.slice(start, endB).map(id)) || [];
  const out = [];
  let i = start;
  let j = start;
  const until = (x, y) => { if (x > i || y > j) out.push({ a0: i, a1: x, b0: j, b1: y }); };
  for (const [x, y] of pairs.reverse()) { until(start + x, start + y); i = start + x + 1; j = start + y + 1; }
  until(endA, endB);
  return out;
}

const shorten = (l) => (l.length > MAX_CHARS + 1 ? l.slice(0, MAX_CHARS) + '…' : l);

// Hunks no longer than a file may be on the page, and how many lines that leaves out.
function fit(hunks) {
  const out = [];
  let left = MAX_LINES;
  let cut = 0;
  for (const h of hunks) {
    const lines = h.lines.slice(0, left);
    cut += h.lines.length - lines.length;
    left -= lines.length;
    if (lines.length) out.push({ a: h.a, b: h.b, lines: lines.map(shorten) });
  }
  return { hunks: out, ...(cut ? { cut } : {}) };
}

// Two versions of a text as { added, removed, hunks, cut }. numbered: false when the texts are
// a piece of a file, so where it starts is not known.
function diff(before, after, { numbered = true } = {}) {
  const a = linesOf(before);
  const b = linesOf(after);
  const hunks = [];
  let added = 0;
  let removed = 0;
  let h = null;
  let end = 0; // the first line of a that is not in a hunk yet
  const more = (from, to, sign, list) => { for (let i = from; i < to; i++) h.lines.push(sign + list[i]); };
  const close = () => { if (h) more(end, Math.min(a.length, end + CONTEXT), ' ', a); };
  for (const d of differences(a, b)) {
    added += d.b1 - d.b0;
    removed += d.a1 - d.a0;
    if (h && d.a0 - end <= 2 * CONTEXT) more(end, d.a0, ' ', a);
    else {
      close();
      const lead = Math.min(CONTEXT, d.a0);
      h = { a: numbered ? d.a0 - lead + 1 : 0, b: numbered ? d.b0 - lead + 1 : 0, lines: [] };
      hunks.push(h);
      more(d.a0 - lead, d.a0, ' ', a);
    }
    more(d.a0, d.a1, '-', a);
    more(d.b0, d.b1, '+', b);
    end = d.a1;
  }
  close();
  return { added, removed, ...fit(hunks) };
}

// The hunks Claude Code gives with an edit.
function fromPatch(patch) {
  const hunks = (Array.isArray(patch) ? patch : []).filter((h) => h && Array.isArray(h.lines))
    // "\ No newline at end of file" is not a line of the file.
    .map((h) => ({ a: Number(h.oldStart) || 0, b: Number(h.newStart) || 0, lines: h.lines.map(String).filter((l) => /^[-+ ]/.test(l)).map((l) => l.replace(/\r$/, '')) }));
  const count = (sign) => hunks.reduce((n, h) => n + h.lines.filter((l) => l[0] === sign).length, 0);
  return { added: count('+'), removed: count('-'), ...fit(hunks) };
}

// Several changes of one piece of a file each, as one change.
function together(list) {
  const hunks = list.flatMap((c) => c.hunks);
  const sum = (key) => list.reduce((n, c) => n + (c[key] || 0), 0);
  const f = fit(hunks);
  const cut = sum('cut') + (f.cut || 0);
  return { added: sum('added'), removed: sum('removed'), hunks: f.hunks, ...(cut ? { cut } : {}) };
}

// What an edit asked for, when only that is known.
function fromInput(name, input) {
  if (name === 'Write') return diff('', input.content);
  if (name === 'NotebookEdit') return diff('', input.new_source, { numbered: false });
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  return together(edits.filter(Boolean).map((e) => diff(e.old_string, e.new_string, { numbered: false })));
}

const onlyName = { added: null, removed: null, hunks: [] };

// What a command did to files, from Claude Code (bashEditDiff). It has the lines of the first
// ones and the names of the rest, and says when its lines may not be of this command only.
function fromCommand(b) {
  const files = Array.isArray(b.files) ? b.files.filter((f) => f && f.filePath) : [];
  const names = Array.isArray(b.changedFiles) ? b.changedFiles : [];
  const counts = Array.isArray(b.changedLines) ? b.changedLines : [];
  const has = (list, file) => Array.isArray(list) && list.includes(file);
  const known = new Map(files.map((f) => [f.filePath, f]));
  return [...new Set([...known.keys(), ...names])].map((file) => {
    const f = known.get(file) || {};
    const kind = f.created || has(b.createdFiles, file) ? 'new' : f.deleted || has(b.deletedFiles, file) ? 'deleted' : null;
    const n = counts[names.indexOf(file)];
    const c = f.hunks && !b.screened ? fromPatch(f.hunks) : { ...onlyName };
    if (n && !b.screened) {
      const given = c.added + c.removed;
      Object.assign(c, { added: Number(n.added) || 0, removed: Number(n.removed) || 0 });
      const missing = c.added + c.removed - given; // it can leave lines out too
      if (missing > 0) c.cut = (c.cut || 0) + missing;
    }
    return { path: file, ...(kind ? { kind } : {}), ...c };
  });
}

// What a tool changed: from the details Claude Code keeps with its result (toolUseResult in a
// session file) or, without them, from what it was asked to do. null: nothing to tell.
function changesOf(tool, result, { failed = false } = {}) {
  const r = result && typeof result === 'object' ? result : {};
  if (r.bashEditDiff && !isEdit(tool.name)) {
    const list = fromCommand(r.bashEditDiff);
    return list.length ? list : null;
  }
  const input = tool.input || {};
  const file = r.filePath || r.notebook_path || input.file_path || input.notebook_path;
  if (failed || !isEdit(tool.name) || !file || r.error) return null;
  let c;
  let kind = null;
  if (Array.isArray(r.structuredPatch) && r.structuredPatch.length) c = fromPatch(r.structuredPatch);
  else if (r.type === 'create') { kind = 'new'; c = diff('', typeof r.content === 'string' ? r.content : input.content); }
  else if (r.type === 'update') return null; // written again with the same content
  else if (tool.name === 'NotebookEdit' && typeof r.new_source === 'string') {
    // Lines of the cell: a notebook is not read as the file it is saved in.
    c = r.edit_mode === 'delete' ? diff(r.old_source || r.new_source, '', { numbered: false }) : diff(r.old_source, r.new_source, { numbered: false });
  } else c = fromInput(tool.name, input);
  return [{ path: String(file), ...(kind ? { kind } : {}), ...c }];
}

// The changes a tool already has with the ones found later. A file edited twice is there twice.
function join(before, later) {
  const list = (before || []).filter((c) => c.path);
  for (const c of (later || []).filter((x) => x.path)) {
    const at = list.findIndex((x) => x.added == null && samePath(x.path, c.path));
    if (at >= 0) list[at] = c; else list.push(c); // lines are better than a name
  }
  const more = [...(before || []), ...(later || [])].reduce((n, c) => n + (c.more || 0), 0);
  return more ? [...list, { more }] : list;
}

const samePath = (a, b) => path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
// A path on the network: just looking at one can send a Windows sign-in to another computer.
const isRemote = (p) => /^[\\/]{2}/.test(String(p));

function textOf(buf) {
  return buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8'); // ">" in Windows PowerShell writes UTF-16
}

function looksBinary(buf) {
  return !(buf[0] === 0xff && buf[1] === 0xfe) && buf.subarray(0, 8192).includes(0);
}

// What an edit is going to do, for the question that asks for permission.
function preview(name, input, folder) {
  if (!isEdit(name) || !input || !(input.file_path || input.notebook_path)) return null;
  const file = path.resolve(folder || '.', String(input.file_path || input.notebook_path));
  if (name === 'NotebookEdit' || isRemote(file)) return [{ path: file, ...fromInput(name, input) }];
  let before = null;
  try {
    const size = fs.statSync(file).size;
    const buf = size <= MAX_READ ? fs.readFileSync(file) : null;
    if (!buf || looksBinary(buf)) return [{ path: file, ...fromInput(name, input) }];
    before = textOf(buf);
  } catch { /* it does not exist yet */ }
  if (before == null) return [{ path: file, kind: 'new', ...fromInput('Write', { content: name === 'Write' ? input.content : input.new_string }) }];
  if (name === 'Write') return [{ path: file, ...diff(before, input.content) }];
  let after = before.replace(/\r\n/g, '\n');
  for (const e of Array.isArray(input.edits) ? input.edits : [input]) {
    const old = String((e && e.old_string) || '').replace(/\r\n/g, '\n');
    // Claude Code can find a text that is only almost the same; where it is, is not known here.
    if (!old || !after.includes(old)) return [{ path: file, ...fromInput(name, input) }];
    const next = String(e.new_string || '').replace(/\r\n/g, '\n');
    after = e.replace_all ? after.split(old).join(next) : after.replace(old, () => next);
  }
  return [{ path: file, ...diff(before, after) }];
}

module.exports = { diff, changesOf, preview, join, fromInput, onlyName, isEdit, isRemote, samePath, textOf, looksBinary };
