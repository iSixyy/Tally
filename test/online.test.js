'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const { SERVER, Online, validUrl, readCount } = require('../src/core/online');

const URL_V1 = 'wss://counter.example/v1';

// An Online with connections and a clock that the test moves by hand. The random spread is fixed in
// the middle, so the waits are exactly 5 s, 10 s, 20 s…
function setup(t, { random = 0.5, ...options } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => random);
  const sockets = [];
  class Socket {
    constructor(address) { this.url = address; this.sent = []; this.closed = false; sockets.push(this); }
    send(text) { this.sent.push(text); }
    close() { this.closed = true; }
    // What comes from the other side reaches whoever is listening at that moment, as in the real one.
    tell(event, e = {}) { if (this['on' + event]) this['on' + event](e); }
    say(data) { this.tell('message', { data }); }
  }
  const told = [];
  const online = new Online({ url: URL_V1, Socket, onChange: (n) => told.push(n), ...options });
  return {
    online, sockets, told,
    last: () => sockets.at(-1),
    open: () => sockets.filter((s) => !s.closed).length,
    // In small steps: a timer that starts inside another one counts from there.
    pass: (seconds) => { for (let i = 0; i < seconds * 10; i++) t.mock.timers.tick(100); },
    connect: (n) => { sockets.at(-1).tell('open'); sockets.at(-1).say(`{"online":${n}}`); },
    cut: () => sockets.at(-1).tell('close', { code: 1006 }),
  };
}

test('without an address it is unavailable and never connects', (t) => {
  assert.ok(SERVER === '' || /^wss:\/\/[^/?#]+\/v1$/.test(SERVER), 'the address Tally ships is empty or encrypted, and carries nothing else');
  assert.ok(validUrl(URL_V1) && validUrl('ws://127.0.0.1:8080/v1'));
  for (const url of ['', null, 'counter.example', 'https://counter.example/v1', 'wss://']) assert.ok(!validUrl(url), String(url));
  const { online, sockets, pass } = setup(t, { url: '' });
  assert.equal(online.available, false);
  online.setEnabled(true);
  pass(600);
  assert.equal(sockets.length, 0);
  assert.equal(online.count, null);
});

test('only a whole number of people from 1 to a million is believed', () => {
  assert.equal(readCount('{"online":1}'), 1);
  assert.equal(readCount('{"online":1000000,"more":true}'), 1000000);
  const bad = ['pong', '', '{', 'null', '12', '[12]', '{}', ...['0', '-1', '1.5', '1000001', '1e99', '"12"', 'null', 'true', '[12]'].map((n) => `{"online":${n}}`)];
  for (const data of [...bad, undefined, null, new ArrayBuffer(2), new Blob(['{"online":12}'])]) assert.equal(readCount(data), null, String(data));
});

test('each new number is told once, and a bad message changes nothing', (t) => {
  const { online, told, last, connect } = setup(t);
  online.setEnabled(true);
  assert.equal(online.count, null);
  connect(12);
  for (const data of ['{"online":12}', '{"online":0}', 'pong', '<html>', '{"online":13}', '{"online":13}']) last().say(data);
  assert.deepEqual(told, [12, 13]);
  assert.equal(online.count, 13);
});

test('it sends "ping" every 60 seconds and nothing else', (t) => {
  const { online, sockets, last, pass, connect } = setup(t);
  online.setEnabled(true);
  connect(3);
  pass(59.9);
  assert.deepEqual(last().sent, []);
  for (let minute = 1; minute <= 5; minute++) {
    pass(minute === 1 ? 0.1 : 60);
    assert.equal(last().sent.length, minute);
    last().say('pong');
  }
  assert.deepEqual([...new Set(last().sent)], ['ping']);
  assert.equal(sockets.length, 1, 'the same connection all along');
  assert.equal(last().url, URL_V1, 'the address goes as it is');
});

test('a ping that nobody answers in 15 seconds ends the connection, without waiting for it to close', (t) => {
  const { online, sockets, told, open, pass, connect } = setup(t);
  online.setEnabled(true);
  connect(3);
  pass(60 + 14.9);
  assert.equal(open(), 1);
  pass(0.1);
  const [dead] = sockets;
  assert.ok(dead.closed);
  pass(5);
  assert.equal(sockets.length, 2, 'the next one, after the wait');
  connect(4);
  // What the old one says later is nobody's business.
  dead.say('{"online":99}');
  dead.tell('error');
  dead.tell('close');
  pass(30);
  assert.deepEqual([sockets.length, open(), online.count], [2, 1, 4]);
  assert.deepEqual(told, [3, 4]);
});

test('more pings do not give a dead connection more time', (t) => {
  const { online, open, pass, connect } = setup(t, { pingMs: 10000 });
  online.setEnabled(true);
  connect(3);
  pass(10 + 14.9);
  assert.equal(open(), 1);
  pass(0.1);
  assert.equal(open(), 0);
});

test('any message is an answer to the ping', (t) => {
  const { online, sockets, last, pass, connect } = setup(t);
  online.setEnabled(true);
  connect(3);
  pass(60);
  last().say('{"online":5}');
  pass(59.9);
  assert.equal(sockets.length, 1);
  assert.ok(!last().closed);
});

test('a connection that hangs before its first message ends in the same way', (t) => {
  const { online, sockets, open, pass } = setup(t);
  online.setEnabled(true);
  pass(14.9);
  assert.equal(open(), 1);
  pass(0.1);
  assert.equal(open(), 0);
  pass(5);
  assert.equal(sockets.length, 2);
});

test('each try waits twice as long as the one before, up to 5 minutes', (t) => {
  const { online, sockets, pass, cut } = setup(t);
  online.setEnabled(true);
  for (const wait of [5, 10, 20, 40, 80, 160, 300, 300]) {
    const before = sockets.length;
    cut();
    pass(wait - 0.1);
    assert.equal(sockets.length, before, `not before ${wait} s`);
    pass(0.1);
    assert.equal(sockets.length, before + 1, `${wait} s`);
  }
});

test('the waits are spread from half to one and a half times', (t) => {
  const waits = [0, 0.999999].map((random) => {
    const { online, sockets, pass, cut } = setup(t, { random });
    online.setEnabled(true);
    cut();
    let seconds = 0;
    while (sockets.length < 2 && seconds < 60) { pass(0.1); seconds += 0.1; }
    online.stop();
    t.mock.timers.reset();
    t.mock.restoreAll();
    return seconds.toFixed(1);
  });
  assert.deepEqual(waits, ['2.5', '7.5']);
});

test('only a connection that lasts starts the waits again from 5 seconds', (t) => {
  const { online, sockets, last, pass, connect, cut } = setup(t);
  online.setEnabled(true);
  cut(); pass(5);
  cut(); pass(10);
  assert.equal(sockets.length, 3);
  connect(7);
  cut(); pass(19.9);
  assert.equal(sockets.length, 3, 'it still waits 20 seconds');
  pass(0.1);
  assert.equal(sockets.length, 4);
  online.setEnabled(false);
  online.setEnabled(true);
  cut(); pass(39.9);
  assert.equal(sockets.length, 5, 'nor does turning it off and on');
  pass(0.1);
  assert.equal(sockets.length, 6);
  connect(7);
  pass(60);
  last().say('pong');
  cut(); pass(5);
  assert.equal(sockets.length, 7);
});

test('a failed connection counts once, whether it gives an error, a close or both', (t) => {
  const { online, sockets, last, pass } = setup(t);
  online.setEnabled(true);
  last().tell('error');
  pass(5);
  last().tell('error');
  sockets[1].tell('close');
  pass(9.9);
  assert.equal(sockets.length, 2);
  pass(0.1);
  assert.equal(sockets.length, 3);
});

test('a short cut does not show, and a long one hides the number after 60 seconds', (t) => {
  const { online, told, last, pass, connect, cut } = setup(t);
  online.setEnabled(true);
  connect(12);
  cut(); pass(5);
  cut(); pass(10);
  connect(12);
  assert.deepEqual(told, [12], 'it was back in time');
  pass(60);
  last().say('pong');
  assert.equal(online.count, 12, 'and nothing of those cuts is left');
  cut(); // tries at 5 s, 15 s and 35 s that connect to nothing
  for (const wait of [5, 10, 20]) { pass(wait); cut(); }
  pass(24.9);
  assert.equal(online.count, 12);
  pass(0.1);
  assert.equal(online.count, null, '60 seconds from the first cut, not from the last');
  assert.deepEqual(told, [12, null]);
  pass(15);
  connect(12);
  assert.deepEqual(told, [12, null, 12]);
});

test('turning it off closes the connection, stops every timer and forgets the number', (t) => {
  for (const off of [(o) => o.setEnabled(false), (o) => o.stop()]) {
    const { online, sockets, told, last, open, pass, connect, cut } = setup(t);
    online.setEnabled(true);
    connect(12);
    off(online);
    assert.deepEqual([open(), online.count, ...told], [0, null, 12, null]);
    last().say('{"online":5}');
    cut();
    pass(1000);
    assert.deepEqual([sockets.length, online.count, last().sent.length], [1, null, 0]);
    // Also while it waits for the next try.
    online.setEnabled(true);
    connect(12);
    cut();
    off(online);
    assert.equal(online.count, null);
    pass(1000);
    assert.equal(sockets.length, 2);
    assert.deepEqual(told, [12, null, 12, null]);
    t.mock.timers.reset();
    t.mock.restoreAll();
  }
});

test('turning it off and on quickly leaves one connection', (t) => {
  const { online, sockets, open, pass, connect } = setup(t);
  online.setEnabled(true);
  online.setEnabled(true);
  assert.equal(sockets.length, 1);
  online.setEnabled(false);
  online.setEnabled(true);
  connect(2);
  online.setEnabled(false);
  online.setEnabled(true);
  connect(3);
  sockets[0].tell('close');
  sockets[1].tell('close');
  pass(50);
  assert.deepEqual([sockets.length, open(), online.count], [3, 1, 3]);
});

// A WebSocket server in a few lines, for short texts. refuse: how many connections it turns away first.
async function counter(t, { refuse }) {
  const requests = [];
  const sockets = [];
  const texts = [];
  let left = 0;
  const frame = (op, data) => Buffer.concat([Buffer.from([0x80 | op, data.length]), Buffer.from(data)]);
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    requests.push(req);
    socket.on('error', () => {});
    if (requests.length <= refuse) { socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); return; }
    sockets.push(socket);
    const key = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    socket.write(frame(1, `{"online":${sockets.length * 10}}`));
    socket.on('close', () => { left++; });
    socket.on('data', (d) => {
      // What a client sends: what it is, its length, a key of four bytes, and the text under that key.
      for (let at = 0; at < d.length; at += 6 + (d[at + 1] & 127)) {
        const text = d.subarray(at + 6, at + 6 + (d[at + 1] & 127)).map((b, i) => b ^ d[at + 2 + (i % 4)]);
        if ((d[at] & 15) === 8) { socket.end(frame(8, text)); return; }
        texts.push(text.toString());
        socket.write(frame(1, 'pong'));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  return { url: `ws://127.0.0.1:${server.address().port}/v1`, requests, sockets, texts, left: () => left };
}

async function until(pred) {
  for (let i = 0; i < 300; i++) { if (pred()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('timed out');
}

test('with a real server: refused, counted, cut off, back, and gone', async (t) => {
  const c = await counter(t, { refuse: 2 });
  const told = [];
  const online = new Online({ url: c.url, pingMs: 15, retryMs: 10, onChange: (n) => told.push(n) });
  t.after(() => online.stop());
  online.setEnabled(true);
  await until(() => c.texts.length >= 3);
  assert.deepEqual(told, [10]);
  assert.equal(c.requests.length, 3, 'the answers to the pings keep the connection');
  c.sockets[0].destroy();
  await until(() => online.count === 20);
  assert.deepEqual(told, [10, 20], 'the cut did not show');
  online.setEnabled(false);
  await until(() => c.left() === 2);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(c.requests.length, 4, 'nobody comes back');
  assert.deepEqual(told, [10, 20, null]);
  assert.deepEqual([...new Set(c.texts)], ['ping']);
  for (const req of c.requests) {
    assert.equal(req.url, '/v1');
    assert.ok(!/tally|cookie|authorization/i.test(JSON.stringify(req.headers)), 'nothing about the app or the user');
    assert.equal(req.headers.origin, undefined, 'the counter turns away whoever has one: only web pages do');
  }
});
