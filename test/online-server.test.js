'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const load = () => import('../server/online/worker.mjs');
const [OPEN, CLOSING, CLOSED] = [1, 2, 3];
const SECOND = 1000;
const MINUTE = 60 * SECOND;

// Takes the place of a global until the test ends.
function fake(t, name, value) {
  const real = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => { if (real) Object.defineProperty(globalThis, name, real); else delete globalThis[name]; });
}

// The room's end of a connection, and what the Tally at the other end received.
class Socket {
  readyState = OPEN;
  received = [];
  get told() { return this.received.filter((m) => m !== 'pong').map((m) => JSON.parse(m).online); }
  send(text) {
    if (this.broken || this.readyState !== OPEN) throw new TypeError('This socket cannot send');
    this.received.push(text);
  }
  close(code) {
    if (this.readyState === OPEN) this.closedWith = code;
    this.readyState = this.readyState === OPEN ? CLOSING : CLOSED;
  }
  serializeAttachment(value) { this.kept = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.kept ?? null); }
}

// The part of Cloudflare the room lives in, with a clock the test moves. Every event gets a new
// Room, as after a sleep: whatever it does not leave with the sockets is lost.
async function cloud(t) {
  const { Room } = await load();
  let now = Date.UTC(2026, 11, 1);
  let alarm = null;
  let answers = null;
  let sockets = [];
  const pings = new Map();
  t.mock.method(Date, 'now', () => now);
  fake(t, 'WebSocketPair', class { 0 = { theirs: true }; 1 = new Socket(); });
  fake(t, 'WebSocketRequestResponsePair', class { constructor(request, response) { Object.assign(this, { request, response }); } });
  fake(t, 'Response', class { constructor(body, init) { Object.assign(this, init); } }); // Node's own refuses a 101
  const room = () => new Room({
    acceptWebSocket: (ws) => { sockets.push(ws); },
    getWebSockets: () => [...sockets],
    setWebSocketAutoResponse: (pair) => { answers = pair; },
    getWebSocketAutoResponseTimestamp: (ws) => pings.get(ws) ?? null,
    storage: { getAlarm: async () => alarm, setAlarm: async (at) => { alarm = at; } },
  }, {});
  return {
    alarmIn: () => alarm && alarm - now,
    async join() {
      const response = await room().fetch();
      assert.equal(response.status, 101);
      assert.ok(response.webSocket.theirs, 'the client gets its own end');
      return sockets.at(-1);
    },
    // The runtime takes a socket off the list only after the room has heard about it.
    async leave(ws, how = 'webSocketClose') {
      ws.readyState = CLOSING;
      await room()[how](ws);
      sockets = sockets.filter((s) => s !== ws);
    },
    // The runtime answers the agreed text by itself, and the room only sees the rest.
    async say(ws, text) {
      if (text !== answers.request) { await room().webSocketMessage(ws, text); return; }
      pings.set(ws, new Date(now));
      ws.received.push(answers.response);
    },
    async pass(ms) {
      const end = now + ms;
      while (alarm !== null && alarm <= end) {
        now = alarm;
        alarm = null;
        await room().alarm();
      }
      now = end;
    },
  };
}

test('only a Tally that connects to /v1 gets in', async () => {
  const { default: worker } = await load();
  const asked = [];
  const rooms = [];
  const env = {
    LIMIT: { limit: async ({ key }) => { asked.push(key); return { success: key !== '203.0.113.9' }; } },
    ROOM: { getByName: (name) => ({ fetch: async (...sent) => { rooms.push([name, ...sent]); return { status: 101 }; } }) },
  };
  const status = async (url, headers) => (await worker.fetch(new Request(`https://online.test${url}`, { headers }), env)).status;
  const tally = { Upgrade: 'websocket', 'CF-Connecting-IP': '203.0.113.1' };
  assert.equal(await status('/', tally), 404);
  assert.equal(await status('/v1/', tally), 404);
  assert.equal(await status('/v1', { 'CF-Connecting-IP': '203.0.113.1' }), 426, 'not a WebSocket');
  assert.equal(await status('/v1', { ...tally, Origin: 'https://example.com' }), 403, 'a web page');
  assert.equal(await status('/v1', { ...tally, Origin: 'null' }), 403, 'a page without an address of its own');
  assert.deepEqual([asked, rooms], [[], []], 'what is refused so far costs nothing else');
  assert.equal(await status('/v1', { ...tally, 'CF-Connecting-IP': '203.0.113.9' }), 429);
  assert.deepEqual(rooms, []);
  assert.equal(await status('/v1', tally), 101);
  assert.deepEqual(asked, ['203.0.113.9', '203.0.113.1']);
  assert.deepEqual(rooms, [['everyone', 'https://room', { headers: { Upgrade: 'websocket' } }]], 'without the address');
  asked.length = 0;
  for (const ip of ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::9', '2001:db8:1:3::9', '::1']) await status('/v1', { ...tally, 'CF-Connecting-IP': ip });
  assert.deepEqual(asked, ['2001:db8:1:2::/64', '2001:db8:1:2::/64', '2001:db8:1:3::/64', '::/64'], 'the addresses of one IPv6 network are one');
});

test('who connects is told the number at once, and the others once, by the alarm', async (t) => {
  const { join, pass } = await cloud(t);
  const a = await join();
  const b = await join();
  const c = await join();
  assert.deepEqual([a.received, b.told, c.told], [['{"online":1}'], [2], [3]]);
  await pass(3 * SECOND);
  assert.deepEqual([a.told, b.told, c.told], [[1, 3], [2, 3], [3]], 'three changes, one message');
  await pass(2 * MINUTE);
  assert.deepEqual([a.told, b.told, c.told], [[1, 3], [2, 3], [3]], 'nothing changed, nothing sent');
});

test('a leave lowers the number, whether it says goodbye or breaks', async (t) => {
  const { join, leave, pass } = await cloud(t);
  const [a, b, c] = [await join(), await join(), await join()];
  await pass(3 * SECOND);
  await leave(b);
  assert.equal(b.readyState, CLOSED, 'its goodbye is answered');
  await pass(3 * SECOND);
  await leave(c, 'webSocketError');
  await pass(3 * SECOND);
  assert.deepEqual([a.told, b.told, c.told], [[1, 3, 2, 1], [2, 3], [3, 2]]);
});

test('who is on its way out no longer counts, and a change that undoes itself is not told', async (t) => {
  const { join, leave, pass } = await cloud(t);
  const [a, b] = [await join(), await join()];
  await pass(3 * SECOND);
  b.readyState = CLOSING; // still on the runtime's list
  const c = await join();
  assert.deepEqual(c.told, [2]);
  await leave(b);
  await pass(3 * SECOND);
  assert.deepEqual([a.told, c.told], [[1, 2], [2]]);
});

test('who goes silent is closed and stops counting, and who pings stays', async (t) => {
  const { join, say, pass } = await cloud(t);
  const [silent, late, alive] = [await join(), await join(), await join()];
  for (let minute = 1; minute <= 2; minute++) {
    await pass(MINUTE);
    await say(alive, 'ping');
  }
  await say(late, 'ping'); // and never again
  await pass(29 * SECOND);
  assert.equal(silent.readyState, OPEN, 'not yet: 149 seconds');
  await pass(MINUTE);
  await say(alive, 'ping');
  assert.equal(silent.closedWith, 1001);
  assert.equal(late.readyState, OPEN, 'its time runs from its last ping');
  assert.deepEqual(alive.told, [3, 2]);
  await pass(MINUTE);
  await say(alive, 'ping');
  await pass(MINUTE);
  assert.equal(late.closedWith, 1001);
  assert.deepEqual([alive.readyState, alive.told], [OPEN, [3, 2, 1]]);
});

test('there is a next alarm only while somebody is left', async (t) => {
  const { join, leave, pass, alarmIn } = await cloud(t);
  const a = await join();
  assert.equal(alarmIn(), 3 * SECOND);
  await pass(3 * SECOND);
  assert.equal(alarmIn(), MINUTE);
  await leave(a);
  await pass(3 * SECOND);
  assert.equal(alarmIn(), null);
  await join();
  assert.equal(alarmIn(), 3 * SECOND, 'and it starts again with the next one');
});

test('an alarm that is due sooner is not pushed back, and one that is due later comes forward', async (t) => {
  const { join, leave, pass, alarmIn } = await cloud(t);
  const a = await join();
  await pass(2 * SECOND);
  const b = await join();
  assert.equal(alarmIn(), SECOND);
  await leave(b);
  assert.equal(alarmIn(), SECOND);
  await pass(SECOND);
  assert.deepEqual(a.told, [1], 'they came and went before the alarm');
  assert.equal(alarmIn(), MINUTE);
  await pass(10 * SECOND);
  await join();
  assert.equal(alarmIn(), 3 * SECOND);
});

test('one broken socket does not stop the rest', async (t) => {
  const { join, pass, alarmIn } = await cloud(t);
  const [a, b, c] = [await join(), await join(), await join()];
  await pass(3 * SECOND);
  b.broken = true;
  await join();
  await pass(3 * SECOND);
  assert.deepEqual([a.told, b.told, c.told], [[1, 3, 4], [2, 3], [3, 4]]);
  assert.equal(alarmIn(), MINUTE, 'and the alarms go on');
  b.broken = false;
  await pass(MINUTE);
  assert.deepEqual(b.told, [2, 3, 4], 'what did not get through is sent again');
});

test('a ping gets a pong, and anything else is closed with 1008', async (t) => {
  const { join, say, pass } = await cloud(t);
  const [a, b] = [await join(), await join()];
  await say(a, 'ping');
  assert.equal(a.received.at(-1), 'pong');
  await say(b, 'hello');
  assert.equal(b.closedWith, 1008);
  await pass(3 * SECOND);
  assert.deepEqual([a.readyState, a.told], [OPEN, [1]], 'it was gone before the others were told');
});

test('nothing is kept of a connection but when it began and the last number it was told', async (t) => {
  const { join } = await cloud(t);
  const a = await join();
  assert.deepEqual(a.kept, { at: Date.now(), told: 1 });
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'online', 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(config.observability, { enabled: false }, 'no logs either');
});
