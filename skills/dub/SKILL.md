---
name: dub
description: Drive Dub (DangerouslyUseBrowser), a Chromium 157 fork that exposes browser internals to agents over MCP. Use when a task needs more than page automation, such as rewriting or mocking network traffic for every tab and worker, freezing or advancing one tab's clock, trusted native input, page-registered WebMCP tools, cookie and storage state, HAR traces, or triggers that react to browser events. Covers starting dub serve, one-time token auth, the 76 MCP tools and the rules for a browser that can hold a person's logged-in profile.
---

# Dub

Dub is a patched Chromium, not a wrapper around a stock browser. `dub serve` launches the fork and serves its controls as MCP tools at `/mcp`. Use an ordinary browser tool when you only need to open a page and click. Use Dub when the task needs the engine itself: network rewriting below the page, a per-tab clock, input the page sees as trusted, or a persistent profile.

## What you need

- A Dub Chromium build. Today that means Linux x86-64, compiled from this repository with `node scripts/chromium.mjs fetch`, `apply`, `build` and `package`. The v0.1.0-alpha.1 release has no browser archive, so `dub install` has nothing to download yet.
- The `dub` CLI from a checkout. The package is not on npm.

```sh
git clone https://github.com/smithersai/dangerouslyusebrowser && cd dangerouslyusebrowser
npm ci && npm run build:native && npm run build
DUB_BROWSER=/path/to/dub-chromium/chrome node bin/dub.mjs serve --port 7777
```

`serve` prints the endpoint, `http://127.0.0.1:7777/mcp`. On macOS the bridge and SDK build and the host tests pass, but there is no browser to drive.

## Connect

```sh
claude mcp add --transport http dub http://127.0.0.1:7777/mcp
codex mcp add dub --url http://127.0.0.1:7777/mcp
```

```json
{ "mcpServers": { "dub": { "type": "http", "url": "http://127.0.0.1:7777/mcp" } } }
```

`dub serve` binds `127.0.0.1` and checks the Host and Origin of every request. It refuses to bind any other address without authentication.

## Authenticate a sandbox or a second agent

Start the server with a single-use token, or set `DUB_TOKEN` to require auth:

```sh
node bin/dub.mjs serve --port 7777 --print-one-time-token --sandbox-id ci-42
```

Exchange the printed `dub_ott_` token once for a session token, then send the session token as a Bearer header:

```sh
curl -s http://127.0.0.1:7777/auth/exchange -H 'content-type: application/json' -d '{"token":"dub_ott_..."}'
# {"sessionToken":"dub_ses_...","principal":{...}}
claude mcp add --transport http dub http://127.0.0.1:7777/mcp --header "Authorization: Bearer dub_ses_..."
```

A one-time token expires in 120 seconds by default and a second exchange fails with HTTP 409. Send tokens in the JSON body or a header, never in a URL or a command another user can list. `contributor`, `agent` and `viewer` tokens are untrusted: they cannot call `profile_attach`, `plugin_load`, `plugin_reload`, `plugin_unload`, `agent_configure`, `net_rewrite` or `downloads_config`, and cannot pass host file paths to `code_eval`, `exec`, `scripts_add`, `screenshot` or `trace_export`.

## A normal session

1. `status` shows the browser, the profile and which tools this build serves. A tool the build lacks is absent from the list, so read the list before planning.
2. `tabs_open` returns a stable tab id. Pass it as `tab` to every later call.
3. `page_snapshot` reads the page. `page_wait` waits for a selector, text or network idle. Prefer both to `screenshot`, which costs more and says less.
4. `tools_list` shows the actor tools and any WebMCP tools the page registered. `tools_call` runs one. Actor input is native, so the page sees `isTrusted: true`.
5. Check the result with `page_snapshot`, `page_console` or `net_log`. Do not assume an action worked.
6. `tabs_close` tabs you opened. Remove rules, init scripts, triggers and clock freezes you added.

## Tools

The [skill test](https://github.com/smithersai/dangerouslyusebrowser/blob/main/tests/skill.test.mjs) compares this table with the tools a full build serves.

| Group | Tools |
| --- | --- |
| Browser | `status` |
| Tabs and frames | `tabs_list` `tabs_open` `tabs_close` `tabs_activate` `tabs_navigate` `tabs_back` `tabs_forward` `tabs_reload` `frames_list` |
| Page | `page_snapshot` `page_console` `page_wait` `page_viewport` `page_emulate` `evaluate` `screenshot` |
| Actor and WebMCP | `tools_list` `tools_call` |
| Network | `net_rewrite` `net_mock` `net_block` `net_redirect` `net_patch` `net_modify` `net_list` `net_remove` `net_config` `net_inspect` `net_log` |
| Clock | `clock_freeze` `clock_advance` `clock_step` `clock_resume` |
| Profile and state | `profile_info` `profile_clear` `profile_attach` `cookies_list` `cookies_set` `cookies_delete` `storage_export` `storage_import` |
| Dialogs, downloads, clipboard | `dialog_policy` `dialog_list` `dialog_respond` `downloads_list` `downloads_config` `downloads_wait` `clipboard_read` `clipboard_write` |
| Init scripts and traces | `scripts_add` `scripts_remove` `scripts_list` `trace_export` |
| Code mode | `code_eval` `code_flows` `code_realms` `code_reset` `exec` |
| Decision model and agent | `jev_status` `jev_ask` `agent_status` `agent_configure` `agent_turn` |
| Triggers | `triggers_register` `triggers_list` `triggers_remove` `triggers_pending` `triggers_await` `triggers_resolve` `triggers_history` |
| Plugins | `plugin_load` `plugin_reload` `plugin_unload` `plugin_list` `plugin_logs` |

Network rules apply to every tab, worker, service worker and cache in the browser, not to one page. A clock change applies to one tab and leaves its siblings on real time. To make many calls in one turn, write a `code_eval` cell that calls flows with `ctx.call` instead of issuing them one by one. `code_flows` lists the flows.

## Rules

Dub can read HttpOnly cookies, export a profile's storage and act inside a person's logged-in sessions. Treat that access as the person's, not yours.

- Use the throwaway profile `dub serve` creates unless the person names a profile to attach. Never call `profile_attach` on your own initiative.
- Do not send cookies, storage exports, clipboard contents or traces anywhere except where the person asked. A HAR trace contains request headers and bodies.
- Do not submit payments, send messages, change account settings or accept terms in a person's session without their explicit instruction for that action.
- Do not use network rewriting or clock control to defeat a site's security checks, paywalls or rate limits. They are for testing software the person owns or is authorized to test.
- Keep the server on loopback. If another machine must reach it, require a token and pass `--allowed-host`.
- Never print a `dub_ott_` or `dub_ses_` token into a log, a commit or a chat message.

## More

- Architecture: <https://dangerouslyusebrowser.smithers.sh/docs/start-here.md>
- Auth and the MCP server: <https://dangerouslyusebrowser.smithers.sh/docs/cloud-mcp-and-auth.md>
- Actor tools, profiles and WebMCP: <https://dangerouslyusebrowser.smithers.sh/docs/actor-and-webmcp.md>
- Network rules and the per-tab clock: <https://dangerouslyusebrowser.smithers.sh/docs/network-and-clock.md>
- Code mode, triggers and plugins: <https://dangerouslyusebrowser.smithers.sh/docs/plugins-and-triggers.md>
- Every page: <https://dangerouslyusebrowser.smithers.sh/llms.txt>
