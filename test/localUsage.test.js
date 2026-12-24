'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { LocalUsage } = require('../src/core/localUsage');
const { tmpDir, write, line } = require('./helpers');

const HOUR = 3600 * 1000;

test('scans transcripts, de-duplicates streamed lines and groups by model', async () => {
  const dir = tmpDir('local');
  const f = path.join(dir, 'projects', 'D--Work', 's1.jsonl');
  write(f,
    line({ id: 'a', input: 100, output: 10 })
    + line({ id: 'a', input: 100, output: 10 }) // same message streamed twice
    + line({ id: 'b', model: 'claude-sonnet-5-5', input: 50, output: 5, cacheRead: 1000 })
    + JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n');
  const L = new LocalUsage(dir);
  assert.equal(await L.scan(), true);
  const s = L.stats({});
  assert.equal(s.week.messages, 2);
  assert.equal(s.week.total, 110 + 1055);
  assert.equal(s.models.Opus.total, 110);
  assert.equal(s.models.Sonnet.cacheRead, 1000);
  assert.equal(s.days.length, 7);
  assert.equal(s.hours.length, 24);
  assert.equal(s.days[6].total, s.today.total);
});

test('reads appended lines incrementally and handles partial lines', async () => {
  const dir = tmpDir('incr');
  const f = path.join(dir, 'projects', 'p', 's.jsonl');
  write(f, line({ id: 'a' }));
  const L = new LocalUsage(dir);
  await L.scan();
  const half = line({ id: 'b' });
  fs.appendFileSync(f, half.slice(0, 40));
  await L.scan();
  assert.equal(L.records.size, 1, 'partial line must wait for the rest');
  fs.appendFileSync(f, half.slice(40));
  assert.equal(await L.scan(), true);
  assert.equal(L.records.size, 2);
  assert.equal(await L.scan(), false, 'no new data means no change');
});

test('respects session and week window starts and ignores old records', async () => {
  const dir = tmpDir('window');
  const now = Date.now();
  write(path.join(dir, 'projects', 'p', 's.jsonl'),
    line({ id: 'old', t: now - 10 * 24 * HOUR })
    + line({ id: 'w', t: now - 3 * 24 * HOUR })
    + line({ id: 's', t: now - HOUR }));
  const L = new LocalUsage(dir);
  await L.scan();
  const s = L.stats({ sessionStart: now - 2 * HOUR, weekStart: now - 5 * 24 * HOUR });
  assert.equal(s.session.messages, 1);
  assert.equal(s.week.messages, 2);
});

test('stats are cached until the records change', async () => {
  const dir = tmpDir('cache');
  const f = path.join(dir, 'projects', 'p', 's.jsonl');
  write(f, line({ id: 'a' }));
  const L = new LocalUsage(dir);
  await L.scan();
  const first = L.stats({});
  assert.equal(L.stats({}), first, 'same object while nothing changed');
  fs.appendFileSync(f, line({ id: 'b' }));
  await L.scan();
  const second = L.stats({});
  assert.notEqual(second, first);
  assert.equal(second.week.messages, 2);
});

test('one shared watcher serves every subscriber and reports whether data changed', async () => {
  const dir = tmpDir('feed');
  const f = path.join(dir, 'projects', 'p', 's.jsonl');
  write(f, line({ id: 'a' }));
  const L = new LocalUsage(dir);
  const seenA = [];
  const seenB = [];
  const offA = L.subscribe((ev) => seenA.push(ev.changed));
  const offB = L.subscribe((ev) => seenB.push(ev.changed));
  assert.ok(L.watcher || L.fallback, 'watching started');
  await L.refresh(false);
  await L.refresh(false);
  assert.deepEqual(seenA, [true, false]);
  assert.deepEqual(seenB, [true, false]);
  offA();
  assert.ok(L.fallback, 'still watching while someone listens');
  offB();
  assert.equal(L.watcher, null, 'stopped after the last subscriber left');
});
