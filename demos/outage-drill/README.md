# Payment outage drill

Does your checkout charge a customer twice when the payment provider drops an answer? This demo answers that with a Dub plugin. The plugin takes the provider's place in the browser: it "takes the money", loses the response, rate limits the retry, then recovers. Afterwards it reports how often each order was charged and what to change.

No provider account, key or sandbox is involved. While the plugin is loaded, no charge request leaves the browser.

## Run it

You need Node 22 or later and a Dub checkout. No browser is required.

```sh
npm ci
npm run build
node demos/outage-drill/run.mjs
```

It takes about four seconds and prints:

```text
Dub outage drill in the protocol stand-in (set DUB_BROWSER to use the compiled fork)

1. Release 41: a new Idempotency-Key for every attempt
  page      paid after 3 attempts
  provider  answered 504, 429, 201 | keys 3 | charges 2
  verdict   FAIL
  fix       FH-20418 was charged 2 times: 9980 EUR minor units instead of 4990. Its 3 attempts carried 3 Idempotency-Key values. Create one key per order and send it on every attempt.

2. Release 42: one key per order
  page      paid after 3 attempts
  provider  answered 504, 429, 201 | keys 1 | charges 1
  verdict   PASS

3. An order the drill cannot score is blocked, not forwarded
  page      not paid (Failed to fetch) after 1 attempt
  verdict   FAIL
  fix       Blocked before it reached your backend. POST http://127.0.0.1:PORT/api/payments/charges: amount_minor must be a positive integer, got "49.90". Fix the request, then run outage.start again.

Charges that reached the shop during the drill: 0
Charges that reached the shop after plugin_unload: 1
```

`PORT` is a free port chosen for each run. The demo stops its servers and removes its temporary files when it exits.

Run 1 is the failure: the page says "paid", and the customer has paid twice. The `fix` line names the change. Run 2 is the same outage after that change. Run 3 sends an amount the plugin cannot score, and shows that the request is blocked instead of reaching the shop.

## Use it on your checkout

1. Copy [`outage-drill.plugin.ts`](outage-drill.plugin.ts). Point `CHARGE_ROUTE` at your charge route, and change `readCharge` if your field names differ.
2. Start Dub with the plugin:

   ```sh
   DUB_BROWSER=/path/to/dub-chromium/chrome dub serve --port 7777 --plugin ./outage-drill.plugin.ts
   ```

   Leave `--watch` off. A reload removes the plugin before it loads the new version, so a charge sent in between, or after an edit that does not load, reaches your backend.

3. From your MCP client, call these tools in order:

   | Tool | Arguments |
   | --- | --- |
   | `tabs_open` | `{"url": "http://localhost:3000/checkout", "waitUntil": "load"}` |
   | `tools_call` | `{"tab": 1, "name": "outage.start", "input": "{\"scenario\":\"lost-response\"}"}` |
   | `tools_call` | `{"tab": 1, "name": "actor.click", "input": "{\"target\":\"Pay\"}"}` |
   | `page_wait` | `{"tab": 1, "text": "Order confirmed", "timeoutMs": 20000}` |
   | `tools_call` | `{"tab": 1, "name": "outage.report"}` |
   | `plugin_unload` | `{"name": "outage-drill"}` |

   Use the tab id that `tabs_open` returns, and the button and confirmation text of your page. Read the report only after the checkout has finished, because it scores the attempts made so far. `plugin_unload` sends charges to your backend again.

`lost-response` and `blackout` are the built-in scenarios. Add your own to `SCENARIOS`: each entry is the list of answers one order receives.

## When it fails

| You see | Do this |
| --- | --- |
| `was charged 2 times` | Create one `Idempotency-Key` per order and send it on every attempt |
| `was charged but the page last saw HTTP 504` | Keep retrying with the same key until the provider confirms |
| `Blocked before it reached your backend` | Fix the request as the message says, then run `outage.start` again |
| `No charge request matched` | Place an order first, or point `CHARGE_ROUTE` at your route |
| `Cannot find package 'dangerouslyusebrowser'` when the plugin loads | Use `import type` in a `.ts` plugin. Dub loads it from a temporary directory, so runtime imports do not resolve |
| `outage.report` is unknown from a second `dub` command | Call it over MCP. Plugin tools exist only inside the `dub serve` process that loaded the plugin |

## Two rules worth copying

- **Set `failOpen: false` on any mock that stands between the page and a real charge.** The default is `true`: if your handler throws or times out, Dub forwards the request to your backend. [`tests/outage-drill.test.mjs`](../../tests/outage-drill.test.mjs) shows both outcomes.
- **Record a handler's error yourself.** Dub does not add an exception from `dub.net.handle` to `plugin_logs`, so the plugin keeps the reason for its report.

## What has been verified

By default the demo runs against [`stand-in.mjs`](stand-in.mjs), which speaks Dub's socket protocol but is not a browser. That run exercises the plugin, the MCP server, the native addon and the callback routing. It says nothing about Chromium's own behavior. It also covers only a charge route on the page's own origin.

`DUB_BROWSER=/path/to/dub-chromium/chrome node demos/outage-drill/run.mjs` runs the same drill in the compiled fork. That run has not been recorded yet.
