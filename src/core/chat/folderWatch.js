'use strict';
// What commands change in files. Claude Code says which lines an edit changed, but not what a
// command did, so Tally looks at the folders a chat works in before and after each command and
// compares them. It only looks while Claude works, and all of it stays in memory.

const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('./files');
const { diff, fromInput, onlyName, isEdit, isRemote, textOf, looksBinary } = require('./changes');

const MAX_FILES = 6000; // a folder with more is not compared
const MAX_FILE = 512 * 1024;
const MAX_KEPT = 48 * 1024 * 1024; // of contents, for all the folders of a chat
const MAX_PLACES = 4; // folders besides the one of the chat
const AT_ONCE = 32;
const SLACK_MS = 250; // between the clock and the times of files
const TICK_MS = 20; // how far behind the clock that dates files can be
const SLOW_MS = 4000; // a disk that takes this long is left alone
const KEEP_MS = 3 * 60 * 1000; // contents stay this long after an answer
const RESTLESS = 3; // times a file may change by itself before nobody is told about it
const WITH_LINES = 12; // files of one command that come with their lines
const LISTED = 40;

// Tools that change no file. What an edit does is known without looking.
const QUIET = /^(Read|Grep|Glob|LS|NotebookRead|WebFetch|WebSearch|Todo(Read|Write)|Task(Create|Get|List|Update|Output|Stop)|BashOutput|Kill(Shell|Bash)|ToolSearch|Skill|AskUserQuestion|(Enter|Exit)PlanMode|(ListMcp|ReadMcp)\w+)$/;
// Written by programs, not by whoever programs.
const NOISE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|\.DS_Store|Thumbs\.db)$|\.(log|tmp|pid|swp|tsbuildinfo|(db|sqlite3?)-(wal|shm|journal))$/i;
// git replaces files with other versions of them: that is not work done on them.
const MOVES_TREE = /\bgit\b(\s+-[cC]\s+\S+|\s+--?[\w-]+(=\S+)?)*\s+((checkout|switch)(?!\s+(-[bBcC]|--orphan)\b)|pull|merge|rebase|reset|stash|restore|cherry-pick|revert|am|clone|worktree|submodule)\b|\bgh\s+(pr\s+checkout|repo\s+clone)\b/;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\b/g;

const key = (p) => path.resolve(p).toLowerCase();
const statOf = (p) => fs.promises.stat(p).catch(() => null);
const timeOf = (st) => Math.max(st.mtimeMs, st.ctimeMs);

async function each(list, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}

// Never a whole drive, the folder of the user or one that holds it, nor a network path.
function allowed(dir) {
  const d = key(dir);
  const home = key(os.homedir());
  return !isRemote(dir) && path.parse(d).root !== d && d !== home && !home.startsWith(d + path.sep);
}

// One folder, as it was the last time Tally looked.
class Place {
  constructor(dir, room) {
    this.dir = dir;
    this.room = room; // { used }: contents kept by all the folders of the chat
    this.files = null; // path inside -> { size, mtimeMs, ctimeMs, birthtimeMs, data, alone }
    this.early = []; // files a command had changed already when the folder was first read
    this.off = false;
  }

  inside(file) {
    const rel = path.relative(this.dir, file).replace(/\\/g, '/');
    return rel && !rel.startsWith('../') && rel !== '..' && !path.isAbsolute(rel) ? rel : null;
  }

  forget() {
    for (const f of (this.files || new Map()).values()) this.drop(f);
    this.files = null;
    this.early = [];
  }

  drop(entry) {
    if (entry && entry.data) this.room.used -= entry.data.length;
  }

  // The contents of a file, kept when there is room. A file that is only in the cloud (it takes
  // no space here) is not read: that would download it.
  async load(rel, st, always) {
    if (st.size > MAX_FILE || (st.blocks === 0 && st.size > 4096 && process.platform === 'win32')) return undefined;
    const fits = this.room.used + st.size <= MAX_KEPT;
    if (!always && (!fits || Date.now() > this.deadline)) return undefined;
    if (fits) this.room.used += st.size;
    const data = await fs.promises.readFile(path.join(this.dir, rel)).catch(() => undefined);
    if (fits) this.room.used += (data ? data.length : 0) - st.size;
    return { data, kept: fits };
  }

  async update(rel, st, always) {
    const old = this.files.get(rel);
    const r = await this.load(rel, st, always) || {};
    this.drop(old);
    const { size, mtimeMs, ctimeMs, birthtimeMs } = st;
    this.files.set(rel, { size, mtimeMs, ctimeMs, birthtimeMs, data: r.kept ? r.data : undefined, alone: old ? old.alone : 0 });
    return { rel, was: old ? old.data : null, now: r.data, st, old };
  }

  // Reads the folder again. Gives the files that are not as they were:
  // { rel, was, now, st }, with null for "was not there" and undefined for "not known".
  async look(since = 0) {
    if (this.off) return [];
    const started = Date.now();
    this.deadline = started + SLOW_MS;
    const names = await files.read(this.dir, MAX_FILES + 1);
    if (names.length > MAX_FILES) { this.forget(); this.off = true; return []; }
    const first = !this.files;
    if (first) this.files = new Map();
    const changed = [];
    const there = new Set();
    await each(names, async (rel) => {
      if (NOISE.test(rel)) return;
      const st = await statOf(path.join(this.dir, rel));
      if (!st) return;
      there.add(rel);
      const old = this.files.get(rel);
      if (!old || old.size !== st.size || old.mtimeMs !== st.mtimeMs || old.ctimeMs !== st.ctimeMs) changed.push([rel, st]);
    });
    changed.sort((a, b) => a[1].size - b[1].size); // a few big files don't take the room of the rest
    const out = [];
    await each(changed, async ([rel, st]) => { out.push(await this.update(rel, st, !first)); });
    if (first) {
      this.early = since ? out.filter((c) => timeOf(c.st) >= since - TICK_MS) : [];
      return [];
    }
    for (const c of this.early) {
      const again = out.find((x) => x.rel === c.rel);
      const was = c.st.birthtimeMs >= since - SLACK_MS ? null : undefined;
      if (again) again.was = was; else out.push({ ...c, was });
    }
    this.early = [];
    for (const rel of [...this.files.keys()].filter((r) => !there.has(r))) {
      const old = this.files.get(rel);
      this.drop(old);
      this.files.delete(rel);
      // Not listed is not the same as gone: a new rule can hide it.
      if (!await statOf(path.join(this.dir, rel))) out.push({ rel, was: old.data, now: null, old });
    }
    if (Date.now() > this.deadline) { this.forget(); this.off = true; }
    return out;
  }

  // When a file that is not where it was got there, or was last there.
  async movedAt(rel, st) {
    let at = st ? timeOf(st) : 0;
    for (let d = path.dirname(rel); ; d = path.dirname(d)) {
      const up = await statOf(path.join(this.dir, d));
      if (up && (!st || d !== '.')) at = Math.max(at, timeOf(up));
      if (d === '.' || (!st && up)) return at;
    }
  }
}

// The folders a tool is asked to work in: where a command goes ("cd") and the files it names.
function pathsIn(input, folder) {
  const found = [];
  const add = (text, goes) => {
    let p = String(text || '').trim();
    if (!p || found.length >= 12) return;
    if (process.platform === 'win32') p = p.replace(/^\/([a-zA-Z])(?=\/|$)/, (_, d) => `${d.toUpperCase()}:/`); // Git Bash
    p = p.replace(/^~(?=[\\/]|$)/, () => os.homedir());
    if ((!goes && !path.isAbsolute(p)) || isRemote(p)) return;
    const file = path.resolve(folder, p);
    if (path.parse(file).root !== file) found.push({ file, goes });
  };
  if (typeof input.command === 'string') {
    const text = input.command.slice(0, 20000).replace(HEREDOC, ' ');
    for (const m of text.matchAll(/(?:^|[;&|\n({]\s*)(?:cd|pushd|Set-Location|sl)\s+(?:-(?:Literal)?Path\s+|\/d\s+)?(?:"([^"\n$]+)"|'([^'\n]+)'|([^\s;&|)"'$]+))/gi)) add(m[1] || m[2] || m[3], true);
    for (const m of text.matchAll(/"((?:[a-zA-Z]:[\\/]|~?\/)[^"\n$*]*)"|'((?:[a-zA-Z]:[\\/]|~?\/)[^'\n*]*)'|(?:^|[\s=(])((?:[a-zA-Z]:[\\/]|~?\/)[^\s"'`;|&<>()*?$]+)/g)) add(m[1] || m[2] || m[3], false);
  } else add(input.file_path || input.notebook_path || input.path, false);
  return found;
}

// The project a path is in: the closest folder above it with a .git. Without one, only a
// folder that a command goes to counts.
async function projectOf({ file, goes }) {
  let dir = file;
  let st = await statOf(dir);
  const exists = !!st;
  while (!st) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
    st = await statOf(dir);
  }
  if (!st.isDirectory()) dir = path.dirname(dir);
  for (let d = dir; allowed(d); d = path.dirname(d)) if (await statOf(path.join(d, '.git'))) return d;
  return goes && exists && allowed(dir) ? dir : null;
}

class FolderWatch {
  // folder: the one of the chat. places: others it worked in before.
  // found(id, changes): a tool changed files. moved(places): it works in other folders now.
  // edits: shared by all chats, who edited a file last, so that one is not told about another's.
  constructor({ folder, places = [], found, moved = () => {}, edits = new Map() }) {
    this.folder = path.resolve(folder);
    this.found = found;
    this.moved = moved;
    this.edits = edits;
    this.room = { used: 0 };
    this.places = [this.folder, ...places].filter(allowed).map((d) => new Place(d, this.room));
    this.running = new Map(); // tool id -> { id, name, input, owner, at }
    this.tail = Promise.resolve();
  }

  // One thing at a time, in order.
  next(fn) {
    this.tail = this.tail.then(() => (this.closed ? null : fn())).catch(() => { /* a folder that went away */ });
    return this.tail;
  }

  // A message goes out. What changed since the last answer is not Claude's.
  turn() {
    clearTimeout(this.timer);
    return this.next(async () => { for (const p of this.places) await p.look(); });
  }

  // A tool is about to run. owner: the tool its changes are shown with (an Agent call, for the
  // tools of a subagent).
  begin({ id, name, input, owner }) {
    clearTimeout(this.timer);
    const run = { id, name, input: input || {}, owner: owner || id, at: Date.now() };
    this.running.set(id, run);
    if (/^(Todo|Task[A-Z])/.test(name)) return;
    this.next(async () => {
      await this.learn(run);
      // After a long wait the contents were let go of.
      if (!QUIET.test(name)) for (const p of this.places) if (!p.files) await p.look(run.at);
    });
  }

  // It waited for the user to allow it, and starts now.
  started(id) {
    const run = this.running.get(id);
    if (run) run.at = Date.now();
  }

  // The result of a tool is here. known: the changes Claude Code gave with it.
  end(id, { failed = false, known = null } = {}) {
    const run = this.running.get(id);
    if (!run) return;
    this.running.delete(id);
    const file = isEdit(run.name) && path.resolve(this.folder, String(run.input.file_path || run.input.notebook_path || ''));
    if (file && !failed) this.claim(file);
    if (file) this.next(() => this.edited(run, file, failed));
    else if (!QUIET.test(run.name)) this.next(() => this.compare(run, known || []));
    this.rest();
  }

  // The answer ended. stopped: what was running was stopped with it.
  idle({ stopped = false } = {}) {
    if (stopped) for (const id of [...this.running.keys()]) this.end(id);
    this.rest();
  }

  rest() {
    clearTimeout(this.timer);
    if (this.running.size || this.closed) return;
    this.timer = setTimeout(() => this.next(() => { for (const p of this.places) p.forget(); }), KEEP_MS);
    if (this.timer.unref) this.timer.unref();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.running.clear();
    for (const p of this.places) p.forget();
  }

  claim(file) {
    this.edits.delete(key(file));
    this.edits.set(key(file), { by: this, at: Date.now() });
    if (this.edits.size > 500) this.edits.delete(this.edits.keys().next().value);
  }

  // Follows Claude to other projects.
  async learn(run) {
    for (const p of pathsIn(run.input, this.folder)) {
      const dir = await projectOf(p);
      if (!dir) continue;
      const known = this.places.find((x) => key(x.dir) === key(dir));
      if (!known && this.covers(dir)) continue;
      const place = known || new Place(dir, this.room);
      const others = this.places.filter((x) => key(x.dir) !== key(this.folder) && x !== known);
      if (key(dir) !== key(this.folder)) others.push(place); // the one used last is the last to go
      if (others.length > MAX_PLACES) others.shift().forget();
      this.places = [...this.places.filter((x) => key(x.dir) === key(this.folder)), ...others];
      if (known) continue;
      this.moved(others.map((x) => x.dir));
      await place.look(run.at);
    }
  }

  // Whether a folder is inside of one that is being followed already.
  covers(dir) {
    return this.places.some((p) => {
      const rel = !p.off && p.files && p.inside(dir);
      return !!rel && [...p.files.keys()].some((f) => f.startsWith(rel + '/'));
    });
  }

  // An edit: its lines are known, so what is kept is brought up to date. Claude Code does not
  // give the lines of what a subagent edits; they come from here.
  async edited(run, file, failed) {
    const st = await statOf(file);
    let c = null;
    for (const p of this.places) {
      const rel = p.files && p.inside(file);
      if (rel && st) c = await p.update(rel, st, true);
    }
    if (failed || run.owner === run.id) return;
    const isNew = !!st && (run.name === 'Write' || !run.input.old_string) && st.birthtimeMs >= run.at - SLACK_MS;
    const seen = c && run.name !== 'NotebookEdit' && (c.old ? c.was : isNew);
    const change = seen ? toChange({ file, was: c.old ? c.was : null, now: c.now })
      : { path: file, ...(isNew ? { kind: 'new' } : {}), ...fromInput(run.name, run.input) };
    if (change) this.found(run.owner, [change]);
  }

  // A command ended: what is not as it was since it began, is its work.
  async compare(run, known) {
    const all = new Map();
    for (const p of [...this.places]) {
      for (const c of await p.look(run.at)) {
        const file = path.join(p.dir, c.rel);
        if (!all.has(key(file)) && await this.isOf(run, p, c, file)) all.set(key(file), { file, was: c.was, now: c.now });
      }
    }
    if (MOVES_TREE.test(String(run.input.command || '').replace(HEREDOC, ' '))) return;
    const given = new Set(known.filter((c) => c.path && c.added != null).map((c) => key(c.path)));
    const list = pairMoves([...all.values()].filter((c) => !given.has(key(c.file)))).sort((a, b) => a.file.localeCompare(b.file));
    const changes = list.slice(0, LISTED).map(toChange).filter(Boolean);
    let lines = 0;
    for (const c of changes) if (c.hunks.length && ++lines > WITH_LINES) { c.cut = (c.cut || 0) + c.hunks.reduce((n, h) => n + h.lines.length, 0); c.hunks = []; }
    if (list.length > LISTED) changes.push({ more: list.length - LISTED });
    if (changes.length) this.found(run.owner, changes);
  }

  // Whether a tool did this change: it happened while it ran, nobody else edited that file, and
  // it is not one that keeps changing by itself, like the data of a program that is running.
  async isOf(run, place, c, file) {
    const since = run.at - SLACK_MS;
    let at = c.st ? timeOf(c.st) : 0;
    if (at < since && !(c.st && c.old)) at = await place.movedAt(c.rel, c.st);
    const entry = place.files && place.files.get(c.rel);
    if (at < since) { if (entry) entry.alone++; return false; }
    if (entry && entry.alone >= RESTLESS) return false;
    const e = this.edits.get(key(file));
    return !(e && e.by !== this && e.at >= since);
  }
}

// A file that went away and one with the same contents that appeared are one file that moved.
function pairMoves(list) {
  const gone = list.filter((c) => c.now === null && c.was && c.was.length);
  for (const g of gone) {
    const to = list.find((c) => c.was === null && c.now && !c.from && c.now.equals(g.was));
    if (to) { to.from = g.file; g.paired = true; }
  }
  return list.filter((c) => !c.paired);
}

function toChange({ file, from, was, now }) {
  if (from) return { path: file, kind: 'moved', from, added: 0, removed: 0, hunks: [] };
  const kind = was === null ? 'new' : now === null ? 'deleted' : null;
  const base = { path: file, ...(kind ? { kind } : {}) };
  if (was === undefined || now === undefined || [was, now].some((d) => d && looksBinary(d))) return { ...base, ...onlyName };
  const c = diff(was ? textOf(was) : '', now ? textOf(now) : '');
  // Only the ends of its lines, or only its times.
  if (!kind && !c.added && !c.removed) return null;
  return { ...base, ...c };
}

module.exports = { FolderWatch, pathsIn, projectOf, allowed };
