// How many people have Tally open right now. A Worker checks who knocks, and one Durable Object
// holds a WebSocket per open Tally: the number is how many of them are open.
//
// It must know nothing about anyone. Never add ids, addresses, versions or logs here: all it keeps
// of a connection is when it began and the last number it was told, and both go away with it.

const TELL_MS = 3000; // changes this close together are told as one
const SWEEP_MS = 60000; // how often it looks for connections that went silent
const SILENT_MS = 150000; // Tally pings once a minute, so this is two missed pings and some slack

const refuse = (status) => new Response(null, { status });

// With IPv6 everyone has a whole /64 of addresses, so what counts is its first four groups.
const network = (ip) => (ip?.includes(':') ? `${ip.split('::')[0].split(':').slice(0, 4).join(':')}::/64` : ip);

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/v1') return refuse(404);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return refuse(426);
    // Web pages always send Origin and Tally never does, so no website can raise the number.
    if (request.headers.has('Origin')) return refuse(403);
    const { success } = await env.LIMIT.limit({ key: network(request.headers.get('CF-Connecting-IP')) });
    if (!success) return refuse(429);
    // A request of its own, so that the room never sees the address of who connects.
    return env.ROOM.getByName('everyone').fetch('https://room', { headers: { Upgrade: 'websocket' } });
  },
};

// It sleeps between events and wakes up empty, so whatever it has to remember goes with each socket.
export class Room {
  constructor(ctx) {
    this.ctx = ctx;
    // The runtime answers the pings by itself, without waking this object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // The one that connects is told the number at once; the others, when the alarm goes off.
  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ at: Date.now(), told: null });
    this.tell(server, this.people().length);
    await this.soon();
    return new Response(null, { status: 101, webSocket: client });
  }

  // Pings never get here, so whoever sends something is not Tally.
  webSocketMessage(ws) {
    ws.close(1008, 'Only ping');
    return this.soon();
  }

  webSocketClose(ws) {
    ws.close(); // the runtime leaves this answer to us when a socket can hibernate
    return this.soon();
  }

  webSocketError() {
    return this.soon();
  }

  // Goes off soon after a change, and once a minute while anybody is here.
  async alarm() {
    const now = Date.now();
    for (const ws of this.people()) {
      // Its last ping or, before the first one, when it connected.
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(ws) ?? ws.deserializeAttachment().at;
      if (now - heard >= SILENT_MS) ws.close(1001, 'No ping');
    }
    const left = this.people();
    for (const ws of left) this.tell(ws, left.length);
    if (left.length) await this.ctx.storage.setAlarm(now + SWEEP_MS);
  }

  // A socket that is closing stays on the runtime's list for a while, but it no longer counts.
  people() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  tell(ws, online) {
    const { at, told } = ws.deserializeAttachment();
    if (told === online) return;
    try {
      ws.send(JSON.stringify({ online }));
      ws.serializeAttachment({ at, told: online });
    } catch { /* it broke: its close event is on the way, and the others still have to be told */ }
  }

  // An alarm that is due sooner stays, or a busy moment would push it back again and again.
  async soon() {
    const due = Date.now() + TELL_MS;
    const next = await this.ctx.storage.getAlarm();
    if (next === null || next > due) await this.ctx.storage.setAlarm(due);
  }
}
