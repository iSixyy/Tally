'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageScript } = require('./helpers');

const Fmt = pageScript('format.js', 'Fmt');

test('accounts without a sign-in and windows that already reset are left out of the summary', () => {
  const at = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
  const account = (label, session, weekly, extra = {}) => ({ label, status: 'ok', usage: { session: { percent: session, resetsAt: at(1) }, weekly: { percent: weekly, resetsAt: at(50) } }, ...extra });
  const work = account('Work', 40, 60);
  const home = account('Home', 10, 70);
  const old = account('Old', 0, 2, { status: 'signed_out' });
  const reset = account('Reset', 100, 80);
  reset.usage.session.resetsAt = at(-1);
  const list = [old, work, home, reset, { label: 'New', status: 'loading', usage: null }];
  assert.equal(Fmt.busiestSession(list).label, 'Work');
  assert.equal(Fmt.mostHeadroom(list).a, work);
  assert.equal(Fmt.mostHeadroom(list).p, 60);
  assert.equal(Fmt.busiestSession([old]), null);
  assert.equal(Fmt.mostHeadroom([old]), null);
});

test('rounding never shows 1000K, and a reset that is due reads as a sentence', () => {
  assert.equal(Fmt.tokens(999400), '999K');
  assert.equal(Fmt.tokens(999700), '1.0M');
  assert.equal(Fmt.tokens(999.7e6), '1.00B');
  assert.equal(Fmt.pct(9.97), '10');
  assert.equal(Fmt.pct(5.84), '5.8');
  assert.equal(Fmt.countdown(new Date(Date.now() - 1000).toISOString()), 'a moment');
});
