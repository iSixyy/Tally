'use strict';
// How many people have Tally open right now. Every open Tally keeps one connection to a small
// counter (its code is in server/online), which tells all of them how many there are.
//
// The counter only counts connections. Tally sends it "ping" once a minute and nothing else: never
// add a version, an id, a language or anything about the user here.

// The address of the counter, "wss://<host>/v1", the same for every user. Empty = the feature is hidden.
const SERVER = '';

const PING_MS = 60 * 1000; // the counter drops whoever is silent for 150 seconds
const ANSWER_MS = 15 * 1000;
const RETRY_MS = 5 * 1000;
const MAX_RETRY_MS = 5 * 60 * 1000;
const KEEP_MS = 60 * 1000;
const MAX_COUNT = 1000000;

function validUrl(url) {
  try { return /^wss?:$/.test(new URL(url).protocol); } catch { return false; }
}

// The number in a message, or null if it has none that can be true ("pong", for example).
function readCount(data) {
  try {
    const { online } = JSON.parse(data);
    return Number.isInteger(online) && online >= 1 && online <= MAX_COUNT ? online : null;
  } catch { return null; }
}

class Online {
  // onChange(count) gets each new number, null when it is not known. Socket and the times are for tests.
  constructor({ onChange, url = SERVER, Socket = globalThis.WebSocket, pingMs = PING_MS, retryMs = RETRY_MS }) {
    this.onChange = onChange;
    this.url = url;
    this.Socket = Socket;
    this.pingMs = pingMs;
    this.retryMs = retryMs;
    this.wait = retryMs; // before the next try
    this.on = false;
    this.socket = null;
    this.timers = {}; // one of each: ping, answer, retry, hide
    this.count = null;
  }

  get available() { return validUrl(this.url); }

  setEnabled(on) {
    if (!on) { this.stop(); return; }
    if (this.on || !this.available) return;
    this.on = true;
    this.connect();
  }

  stop() {
    this.on = false;
    this.cancel(...Object.keys(this.timers));
    this.letGo();
    this.set(null);
  }

  connect() {
    const socket = new this.Socket(this.url);
    this.socket = socket;
    this.expectAnswer(); // the counter speaks first
    socket.onopen = () => this.after('ping', this.pingMs, () => this.ping());
    socket.onmessage = (e) => this.heard(e.data);
    // A failed connection gives "error", "close" or both: it depends on the version of Node.
    socket.onerror = socket.onclose = () => this.lost();
  }

  ping() {
    this.socket.send('ping');
    this.expectAnswer();
    this.after('ping', this.pingMs, () => this.ping());
  }

  // After the computer sleeps, a dead connection still looks open: only the silence tells.
  expectAnswer() { this.after('answer', ANSWER_MS, () => this.lost()); }

  heard(data) {
    this.cancel('answer');
    // Only once a ping is answered, a minute in: a counter in trouble may give the number and hang up.
    if (data === 'pong') this.wait = this.retryMs;
    const count = readCount(data);
    if (count == null) return;
    this.cancel('hide');
    this.set(count);
  }

  lost() {
    this.letGo();
    // The number stays for a while, so that a short cut does not make it blink.
    if (this.count != null) this.after('hide', KEEP_MS, () => this.set(null));
    // Not everybody at once when the counter restarts.
    this.after('retry', this.wait * (0.5 + Math.random()), () => this.connect());
    this.wait = Math.min(this.wait * 2, MAX_RETRY_MS);
  }

  // Closing can take minutes on a dead connection, so nobody waits for it or listens to it any more.
  letGo() {
    const { socket } = this;
    if (!socket) return;
    this.socket = null;
    this.cancel('ping', 'answer');
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
  }

  set(count) {
    if (count === this.count) return;
    this.count = count;
    this.onChange(count);
  }

  // One that is already running stays as it is: the first cut and the first silence are what counts.
  after(name, ms, fn) {
    if (this.timers[name]) return;
    this.timers[name] = setTimeout(() => { delete this.timers[name]; fn(); }, ms);
    this.timers[name].unref();
  }

  cancel(...names) {
    for (const name of names) { clearTimeout(this.timers[name]); delete this.timers[name]; }
  }
}

module.exports = { SERVER, Online, validUrl, readCount };
