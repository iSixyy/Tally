# People online

The server behind "12 people online" in Tally's title bar: one Cloudflare Worker and one Durable Object, both in `worker.mjs`.

## What it counts

Open connections, nothing else. Every open Tally keeps a WebSocket to `wss://<host>/v1`, and the server tells it `{"online":12}`: at once when it connects, and within about three seconds when the number changes.

Tally sends `ping` once a minute. A connection that has been silent for 150 seconds (a computer asleep, a cable pulled out) is closed and stops counting. Until then it still counts, so the number can be a little high. A script that behaves like Tally counts too: telling them apart would mean knowing who is who.

## What it does not keep

There are no accounts, no ids and no logs. While a connection is open, the server knows when it began and the last number it was told; when it closes, nothing is left.

The code gives the address it comes from only to Cloudflare's rate limiter, which refuses more than 30 new connections a minute from the same one (with IPv6, from the same /64 network). Cloudflare itself sees the traffic of everything it runs, under its own privacy policy. Web pages are refused, so no website can raise the number.

## Run it on your computer

wrangler leaves a `.wrangler` folder next to the files, so copy `worker.mjs` and `wrangler.jsonc` to a folder outside the repository first. No account is needed:

```bash
npx wrangler dev --port 8799
```

It listens on `ws://127.0.0.1:8799/v1`.

## Publish it

From that same folder:

```bash
npx wrangler login
npx wrangler deploy
```

It prints an address like `https://tally-online.<your subdomain>.workers.dev`. Tally looks for it, as `wss://<that host>/v1`, in `SERVER` in `src/core/online.js`.

## What it costs

Nothing on Cloudflare's free plan, which stops at its limits instead of charging. They are per account, shared with your other Workers, and start again every day at 00:00 UTC:

- 100,000 requests to the Worker: one per connection, including the refused ones.
- 100,000 requests to the Durable Object: one per connection, one per 20 pings and one per alarm (1,440 on a quiet day, 28,800 at most).
- 100,000 rows written: one each time an alarm is set.

That is room for about 3,000 Tallys open eight hours a day. Past a limit, Tally just stops showing the number until the next day.
