# Host `dub serve` in zmux

[zmux](https://github.com/smithersai/zmux) keeps a terminal process running while the agent that started it disconnects. That suits `dub serve`, which must outlive any one agent turn. Neither project depends on the other. An agent registers both MCP servers and uses zmux to start, read and stop Dub.

1. **Start** with `zmux_create_session`. In the Dub checkout, run `exec node bin/dub.mjs serve --browser /path/to/dub-chromium/chrome --format json --print-one-time-token` and pass `cols: 1000`. `exec` makes Dub the pane leader, so the pane reports Dub's own exit status.
2. **Read** the startup record with `zmux_read_screen` until its `text` parses as JSON. Do not scrape lines. The screen breaks a long line at the pane width without marking it, so at the default 80 columns a path or token can lose its tail. JSON turns that into a parse error. For a pane that is already narrow, `zmux capture <pane>` returns the unwrapped output.
3. **Exchange** `oneTimeAuth.token` at `exchangeEndpoint`, then connect to `endpoint` with the session token. The one-time token stays in zmux scrollback, so exchange it at once.
4. **Stop** with `zmux_signal` `INT` or `zmux_send_key` `C-c`, then `zmux_wait` for exit. A clean stop exits 0. `zmux_terminate` also stops the browser, but it allows 300 ms before it kills the process group, which can cut off a profile flush.

A `zmuxd` started before an upgrade keeps serving its old version. zmux 0.4.0 has no `zmux_wait` or `zmux_signal`. The steps above still work there with `zmux_read_screen` polling, `C-c` and `zmux_list_sessions` for the exit code.

## Test

[`tests/interop/zmux.test.mjs`](../tests/interop/zmux.test.mjs) runs this flow against real zmux binaries. Its browser is the wire fixture, so it proves the bridge, auth, MCP and process lifecycle, not browser behavior. In a zmux checkout, `zig build` writes the binaries to `zig-out/bin`.

```sh
npm run build:native && npm run build
ZMUX_BIN_DIR=/path/to/zmux/zig-out/bin \
ZMUX_OLD_DAEMON=/path/to/zmux-v0.4.0/zig-out/bin/zmuxd \
node --test tests/interop/zmux.test.mjs
```

Without `ZMUX_OLD_DAEMON` the version-drift test is skipped.
