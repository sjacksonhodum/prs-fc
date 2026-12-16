# Usage stats

A Cloudflare Worker that collects anonymous usage events from the configurator
and shows them on a small dashboard. Free tier is plenty.

## Setup

```sh
cd stats
npm install
npx wrangler login
npx wrangler d1 create prs-stats        # copy the database_id into wrangler.toml
npm run db:init
npx wrangler secret put STATS_KEY       # any long random string, used to view the dashboard
npm run deploy                          # prints https://prs-stats.<you>.workers.dev
```

Then point the configurator at it: on GitHub, **Settings → Secrets and variables →
Actions → Variables**, add `STATS_URL` = `https://prs-stats.<you>.workers.dev/e`,
and re-run the Pages workflow.

If you use a custom domain for the configurator, add it to `ALLOWED_ORIGINS` in
`wrangler.toml` and deploy again.

## Viewing

Open `https://prs-stats.<you>.workers.dev/?key=<STATS_KEY>`.
`/api/summary?key=…&days=30` returns the same data as JSON.

## What is collected

| Event | Data |
|---|---|
| session | browser and OS name, language, screen size class, Web Serial/WebUSB support, installed as app, referring site, country (from Cloudflare) |
| session_end | session length, number of tabs opened |
| tab | tab id |
| connect | USB or simulator, board, MCU, firmware version, SHA-256 hash of the board's unique ID |
| connect_fail / disconnect | reason |
| flash_start | target, method, firmware version: sent when the user confirms a flash |
| flash_cancel | target, method, duration: the device prompt was closed without picking one |
| flash | target, method, success, duration |
| log_open / log_export | source or format, size |
| ground_connect | link type |
| feature | first use per session of a command, save or the CLI |
| error | first 64 characters of uncaught errors |

Each browser gets a random ID. IP addresses are not stored. Events older than
two years are deleted daily. Users can turn stats off in **Settings**, and
browsers with Global Privacy Control start with it off.

## Staying on the free tier

Use the **Workers Free** plan and don't add a payment method: when a daily limit is hit,
requests fail until midnight UTC instead of being billed. The free limits are 100,000
Worker requests a day, plus 100,000 D1 rows written and 5 million read.

The configurator sends a batch at most every 30 s, and at most 200 events per page load.
A typical visit is 3–10 requests and 10–40 rows, so the free tier covers roughly
2,500–10,000 visits a day. Each dashboard load reads the stored events, so with a lot of
data, load it a few times a day rather than leaving it refreshing.

If it ever gets close: lower `KEEP_DAYS` in `src/index.js`, or add a nightly rollup
table so the dashboard reads daily totals instead of raw events.

## Board requests

The configurator's **Request a board** form can send requests here instead of GitHub
(`POST /board-request`). They're listed on the dashboard, grouped by board. A request holds
only what the user typed (board, MCU, Betaflight target, link, notes, "can test") plus the
country. After updating, run `npm run db:init` again to add the table.

## Tests

```sh
npm test    # Node 22+
```
