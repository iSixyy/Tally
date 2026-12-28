'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pageScript } = require('./helpers');

const Fmt = pageScript('format.js', 'Fmt');

test('the age on screen ignores accounts that cannot be checked', () => {
  const at = (status, fetchedAt) => ({ status, usage: { fetchedAt } });
  assert.equal(Fmt.oldestData([at('ok', 500), at('error', 400), at('signed_out', 1), at('expired', 2), { status: 'loading' }]), 400);
  assert.equal(Fmt.oldestData([at('signed_out', 1)]), 0);
});

test('hides the name in an email and keeps the @ and the domain', () => {
  assert.equal(Fmt.maskEmail('someone@gmail.com'), '••••••@gmail.com');
  assert.equal(Fmt.maskEmail('first.last+tag@mail.example.co'), '••••••@mail.example.co');
  assert.equal(Fmt.maskEmail('a@gmail.com'), '••••••@gmail.com', 'the dots do not give away the length');
});

test('hides emails inside other text and leaves the rest alone', () => {
  assert.equal(Fmt.maskEmail("someone@gmail.com's Organization"), "••••••@gmail.com's Organization");
  assert.equal(Fmt.maskEmail('Acme Inc'), 'Acme Inc');
  assert.equal(Fmt.maskEmail('D:\\Users\\me\\.claude'), 'D:\\Users\\me\\.claude');
  assert.equal(Fmt.maskEmail(null), '');
});

test('what is left ignores windows that already reset', () => {
  const at = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
  assert.equal(Fmt.headroom({ session: { percent: 30, resetsAt: at(1) }, weekly: { percent: 60, resetsAt: at(50) } }), 40);
  assert.equal(Fmt.headroom({ session: { percent: 90, resetsAt: at(-1) }, weekly: { percent: 60, resetsAt: at(50) } }), 40);
  assert.equal(Fmt.headroom({ session: { percent: 3, resetsAt: at(-200) }, weekly: { percent: 1, resetsAt: at(-50) } }), null);
  assert.equal(Fmt.headroom({ session: { percent: 0, resetsAt: null }, weekly: null }), 100);
  assert.equal(Fmt.headroom(null), null);
});

test('accounts to continue with: most left first, the ones that need a sign-in last', () => {
  const acc = (id, status, percent) => ({ id, status, usage: percent == null ? null : { session: { percent, resetsAt: null } } });
  const list = [acc('out', 'signed_out', 3), acc('expired', 'expired', 1), acc('busy', 'ok', 80), acc('new', 'loading'), acc('free', 'ok', 10)];
  assert.equal(Fmt.byHeadroom(list).map((a) => a.id).join(), 'free,busy,new,expired,out');
});

const chat = (id, copyOf, extra) => ({ id, copyOf: copyOf || null, ...extra });
const layout = (list) => Fmt.groupCopies(list).map((g) => [g.head.id, ...g.copies.map((c) => '-' + c.id), ...g.earlier.map((c) => '~' + c.id)].join(' ')).join(', ');

test('copies of a chat are listed under it, at the place of the newest one', () => {
  const list = [chat('copy2', 'copy1'), chat('x'), chat('copy1', 'orig'), chat('lost', 'gone'), chat('orig'), chat('loopA', 'loopB'), chat('loopB', 'loopA')];
  assert.equal(layout(list), 'orig -copy2 -copy1, x, lost, loopA, loopB');
});

test('once the account is not in Tally, the copy takes the place of its original', () => {
  const gone = { ownerGone: true };
  assert.equal(layout([chat('copy', 'orig'), chat('orig', null, gone)]), 'copy ~orig');
  assert.equal(layout([chat('c3', 'c2'), chat('c2', 'orig', gone), chat('other', 'orig'), chat('orig', null, gone)]), 'c3 -other ~c2 ~orig');
  assert.equal(layout([chat('alone', null, gone)]), 'alone', 'never continued: stays');
  assert.equal(layout([chat('copy', 'orig', gone), chat('orig')]), 'orig -copy', 'a copy that was not continued stays');
  assert.equal(layout([chat('copy', 'orig'), chat('orig', null, { ownerGone: true, open: {} })]), 'orig -copy', 'an open chat stays');
});

test('sizes are rounded to the next unit', () => {
  assert.equal(Fmt.bytes(999.7e6), '1.0 GB');
  assert.equal(Fmt.bytes(999.7e3), '1 MB');
  assert.equal(Fmt.bytes(850e3), '850 KB');
});

test('a control that was drawn again is found by its id, or by its data without the tooltip', () => {
  const selector = (localName, attributes) => Fmt.selectorOf({ localName, id: attributes.id || '', attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })) });
  assert.equal(selector('button', { id: 'btnAdd', 'data-act': 'add' }), '[id="btnAdd"]');
  assert.equal(selector('button', { class: 'btn', 'data-act': 'terminal', 'data-id': 'a1', 'data-tip': '42%' }), 'button[data-act="terminal"][data-id="a1"]');
  assert.equal(selector('button', { 'data-path': 'C:\\Work "x"' }), 'button[data-path="C:\\\\Work \\"x\\""]');
  assert.equal(selector('button', { class: 'btn', 'data-tip': '42%' }), '');
});
