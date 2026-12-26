'use strict';
// Discord Rich Presence, over the local pipe the Discord app opens. No network calls and no
// token: Discord only needs to know which application it is showing.
//
// It shares whether Claude is working and with which model and effort. Never add chat titles, folders,
// account names or usage here: anyone who can see the profile can read it.
const net = require('net');
const os = require('os');
const path = require('path');

// The Application ID of "Tally" in https://discord.com/developers/applications. It is public
// (every Discord app ships its own), and the same for every user. Empty = the feature is hidden.
const APP_ID = '1586330779724685335';

const PIPES = 10; // discord-ipc-0 to 9: one per running Discord (stable, PTB, Canary)
const TICK_MS = 15000; // Discord accepts about five updates every 20 seconds
const CONNECT_MS = 2000;
const MAX_FRAME = 1024 * 1024;
const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

const validAppId = (id) => /^\d{17,20}$/.test(String(id || ''));

function pipePath(n, platform = process.platform, env = process.env) {
  if (platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${n}`;
  return path.join(env.XDG_RUNTIME_DIR || env.TMPDIR || os.tmpdir(), `discord-ipc-${n}`);
}

// A frame is the opcode and the length (little endian), then JSON.
function encode(op, data) {
  const body = Buffer.from(JSON.stringify(data));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0); head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

// Takes chunks as they arrive and returns the frames that are complete.
function decoder() {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const frames = [];
    while (buf.length >= 8) {
      const length = buf.readInt32LE(4);
      if (length < 0 || length > MAX_FRAME) throw new Error('Not a Discord frame');
      if (buf.length < 8 + length) break;
      frames.push({ op: buf.readInt32LE(0), data: JSON.parse(buf.toString('utf8', 8, 8 + length)) });
      buf = buf.subarray(8 + length);
    }
    return frames;
  };
}

// state: { working: model and effort | null, visible: is the window open }. null = show nothing.
function activityFor({ working, visible }) {
  if (!working && !visible) return null;
  return {
    details: 'Tally AI Account Manager',
    state: working ? `Working with ${working}` : 'Idle',
    assets: { large_image: 'logo', large_text: 'I hate losing my tokens' }, // "logo" is the Art Asset's name in the portal
    buttons: [ // two at most; hidden on your own profile
      { label: 'View on GitHub', url: 'https://github.com/iSixyy/tally' },
      { label: 'Support', url: 'https://discord.gg/w58phCWuZn' },
    ],
  };
}

class Presence {
  // getState() returns what activityFor takes. pipes and tickMs are for tests.
  constructor({ getState, appId = APP_ID, pipes, tickMs = TICK_MS }) {
    this.getState = getState;
    this.appId = appId;
    this.pipes = pipes || Array.from({ length: PIPES }, (_, n) => pipePath(n));
    this.tickMs = tickMs;
    this.timer = null;
    this.socket = null;
    this.connecting = false;
    this.nonce = 0;
    this.reset();
  }

  get available() { return validAppId(this.appId); }

  reset() { this.shown = 'null'; this.since = Date.now(); }

  setEnabled(on) {
    if (!on) { this.stop(); return; }
    if (this.timer || !this.available) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref();
    this.tick();
  }

  // Discord clears the activity by itself when the connection closes.
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.socket) this.socket.destroy();
    this.socket = null;
  }

  // Also how Tally notices that Discord was opened after it.
  async tick() {
    if (this.socket) { this.update(); return; }
    if (this.connecting) return;
    this.connecting = true;
    try {
      for (const pipe of this.pipes) {
        if (!this.timer || await this.connect(pipe)) break;
      }
    } finally { this.connecting = false; }
  }

  // Resolves to true once Discord answers READY on this pipe.
  connect(pipe) {
    return new Promise((resolve) => {
      const socket = net.connect(pipe);
      const read = decoder();
      const timeout = setTimeout(() => socket.destroy(), CONNECT_MS);
      socket.on('error', () => { /* Discord is not running; close follows */ });
      socket.on('connect', () => socket.write(encode(OP.HANDSHAKE, { v: 1, client_id: this.appId })));
      socket.on('close', () => {
        clearTimeout(timeout);
        if (this.socket === socket) this.socket = null;
        resolve(false);
      });
      socket.on('data', (chunk) => {
        let frames;
        try { frames = read(chunk); } catch { socket.destroy(); return; }
        for (const { op, data } of frames) {
          if (op === OP.PING) socket.write(encode(OP.PONG, data));
          else if (op === OP.CLOSE) socket.destroy();
          else if (op === OP.FRAME && data.evt === 'READY') {
            clearTimeout(timeout);
            if (!this.timer) { socket.destroy(); return; } // turned off meanwhile
            this.socket = socket;
            this.reset();
            this.update();
            resolve(true);
          }
        }
      });
    });
  }

  update() {
    const activity = activityFor(this.getState());
    const key = JSON.stringify(activity);
    if (key === this.shown) return;
    this.shown = key;
    this.since = Date.now();
    this.socket.write(encode(OP.FRAME, {
      cmd: 'SET_ACTIVITY',
      nonce: String(++this.nonce),
      args: { pid: process.pid, activity: activity && { ...activity, timestamps: { start: this.since } } },
    }));
  }
}

module.exports = { APP_ID, Presence, activityFor, validAppId, pipePath, encode, decoder };
