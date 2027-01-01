# Dub (DangerouslyUseBrowser)

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Give coding agents access to Chromium internals through MCP.</strong></p>

<p align="center">
  <a href="#use-dub-from-a-coding-agent">Use Dub from a coding agent</a> ·
  <a href="#verified-capabilities">Verified capabilities</a> ·
  <a href="docs/first-build.md">First build</a>
</p>

## Overview

Dub is a fork of Chromium `157.0.8082.0`. Agents can inspect network activity and control tabs through an [incur](https://github.com/wevm/incur) MCP server. Dub connects the server to browser internals through native C++20 N-API bindings and supports QuickJS plugins and single-use sandbox authentication. Built publicly on [Smithers Cloud](https://smithers.sh/smithersai/dangerouslyusebrowser).

```
Agent -> One-Time Auth -> dub serve /mcp -> QuickJS + incur -> C++20 N-API -> Forked Chromium 157
```

**Public Factory & Docs:**
- **Smithers Cloud Factory:** [smithers.sh/smithersai/dangerouslyusebrowser](https://smithers.sh/smithersai/dangerouslyusebrowser) (personalized views for Maintainers, Contributors, and Viewers)
- **Docs & Factory Site:** [dangerouslyusebrowser.smithers.sh](https://dangerouslyusebrowser.smithers.sh)
- **Lighthouse Backpressure Audit:** [dangerouslyusebrowser.smithers.sh/audit](https://dangerouslyusebrowser.smithers.sh/audit)
- **Engineering Wiki & `llms.txt`:** [wiki](https://dangerouslyusebrowser.smithers.sh/wiki) · [llms.txt](https://dangerouslyusebrowser.smithers.sh/llms.txt)
- **Mythical History:** [history](https://dangerouslyusebrowser.smithers.sh/history)
- **Smithers Cloud MCP:** `https://smithers.sh/api/mcp` (configured in [`.mcp.json`](.mcp.json))

**Status:** Compiled and verified end-to-end on **Linux x86-64** against pinned Chromium `157.0.8082.0` (`0e331aaf43bf`) in the [2026-11-23 launch evidence bundle](docs/evidence/2026-11-23/README.md): all 4 real-browser acceptance suites (headless and visible Xvfb), all 3 launch demos, and standalone packaged-bundle verification. The host-side suite (78 bridge, unit, fuzz, auth, plugin and factory tests) and every gate in [Verification, testing, safety audit and benchmarks](#verification-testing-safety-audit-and-benchmarks) pass as of 2026-12-06. The real-browser suite has not been re-run since the 2026-12-06 auth, gate and N-API changes; run it with `DUB_BROWSER` set before a release.

> **Platform note:** The compiled Chromium fork is currently built and verified for **Linux x86-64**. Building the Node N-API addon on macOS compiles the bridge and SDK only.
> The [v0.1.0-alpha.1 release assets](https://github.com/smithersai/dangerouslyusebrowser/releases/tag/v0.1.0-alpha.1) include the npm package and its checksum manifest. Browser installation requires a separate Chromium platform archive, which is absent from this release.

## Use Dub from a coding agent

Dub ships an agent skill and an MCP server. Use either one alone or both together.

| You want | Run | The agent gets |
| --- | --- | --- |
| The skill | `npx skills add smithersai/dangerouslyusebrowser` | [`skills/dub/SKILL.md`](skills/dub/SKILL.md): when to reach for Dub, how to start and authenticate it, all 76 MCP tools by group, and the rules for a browser that can hold your logged-in profile |
| The skill, no install | Point the agent at <https://dangerouslyusebrowser.smithers.sh/SKILL.md> | The same file, served by the docs site |
| The MCP server | `dub serve --port 7777`, then register `http://127.0.0.1:7777/mcp` | 76 tools: tabs, page, actor and WebMCP, network, clock, profile, cookies, storage, dialogs, downloads, clipboard, init scripts, traces, code mode, triggers and plugins |

**Purely as a skill.** `npx skills add smithersai/dangerouslyusebrowser` installs the skill into Claude Code, Codex, Cursor, opencode or Antigravity. The skill tells the agent how to build Dub, start the server and register it, so nothing else is needed up front.

**Purely as an MCP server.** Start the fork, then register the endpoint `serve` prints:

```sh
DUB_BROWSER=/path/to/dub-chromium/chrome dub serve --port 7777
claude mcp add --transport http dub http://127.0.0.1:7777/mcp   # Claude Code
codex mcp add dub --url http://127.0.0.1:7777/mcp               # Codex
```

Cursor (`.cursor/mcp.json`), Antigravity (`mcp_config.json`) and other JSON clients:

```json
{ "mcpServers": { "dub": { "type": "http", "url": "http://127.0.0.1:7777/mcp" } } }
```

The server binds loopback and needs no token there. For a sandbox or a second agent, start it with `--print-one-time-token`, exchange the token once at `POST /auth/exchange`, and send the returned `dub_ses_` token as `Authorization: Bearer`. See [Print a one-time auth token](#print-a-one-time-auth-token-for-a-sandbox-or-agent).

The [skill tests](tests/skill.test.mjs) compare the tool counts above with a running Dub MCP server. The [auth tests](tests/auth.test.mjs) exchange a one-time token and reject its reuse.

Dub is not on npm yet and the alpha release has no browser archive, so both paths need a checkout and a Linux x86-64 Chromium build today (see the platform note above). There is no hosted Dub MCP endpoint: the server drives a browser on the machine that runs it.

## Verified capabilities

1. **Rewrite the network (`DEMO-01`).** Live mock, block, redirect, and decoded-body patching across tabs, dedicated/shared/service workers, CacheStorage, and HTTP cache, plus bounded `net log --follow`.
2. **Control time (`DEMO-02`).** Per-tab isolated V8 + Blink clock (`Date`, `performance.now()`, timers, `requestAnimationFrame`, CSS animations) that leaves other tabs sharing a renderer on real time, supports 31-day jumps with bounded interval caps, exact frame stepping, and monotonic resume.
3. **Act as you (`DEMO-03`).** Persistent profile ownership (`profile attach`), Chromium's native actor tools (`actor.click`, `actor.type`, `actor.select`, `actor.scroll`, `actor.upload_file`, dispatching `isTrusted: true`), and live WebMCP page-tool discovery/invocation (`tools list` / `tools call`).
4. **QuickJS code mode, Jev, triggers, and TypeScript plugins (`Milestone 4`).** Live AF_UNIX push streams (`subscribe`), persistent QuickJS REPL realms (`@smthrs/harness`), typed Jev evaluators (`@smthrs/model`), BYO agent adapters, and hot-reloadable TypeScript plugins.
5. **Cloud MCP & One-Time Sandbox Auth.** Loopback default (`127.0.0.1`), Host/Origin pinning, single-use SHA-256 bootstrap tokens (`dub serve --print-one-time-token`, `POST /auth/exchange`), replay rejection, untrusted scope attenuation, and an untrusted-principal gate that blocks host-reaching tools on every route.

## How Dub fits in the Smithers stack

Dub runs standalone as a CLI, Node N-API SDK, or `incur` MCP server, and serves as the native browser-automation primitive in the [Smithers ecosystem](https://smithers.sh):

| Package | Role | Connection to Dub |
| --- | --- | --- |
| **[Smithers](https://smithers.sh)** ([`smithersai/smithers`](https://github.com/smithersai/smithers)) | Durable TypeScript and [VibeLang](https://vibelang.sh) workflow engine and coding factory | Dub builds directly on `@smthrs/harness` (QuickJS REPL realms), `@smthrs/model` (Jev evaluators), and Effect v4 (`effect`), and exposes its Chromium seams to Smithers workflows over `dub serve /mcp` with single-use sandbox auth (`POST /auth/exchange`). |
| **[`incur`](https://github.com/wevm/incur)** | Typed CLI, skill, and MCP framework | Powers `dub` CLI commands and the stdio/HTTP MCP server with an untrusted-principal gate (MCP endpoint only; host-reaching tools and host-path arguments rejected, single or batched). |
| **[`zmux`](https://github.com/smithersai/zmux)** & **[`claude-p`](https://github.com/smithersai/claude-p)** | Terminal PTY multiplexer and headless Claude Code driver | Companion agent-runtime primitives alongside Dub (native PTY sessions + native Chromium control). See [host `dub serve` in zmux](docs/zmux.md). |
| **[`smithers-webui`](https://github.com/smithersai/webui)** | Ephemeral React + MDX browser presentation skill and CLI | Presents structured agent outputs in a browser window, complementing Dub's deep Chromium automation seams. |

## Develop, Test & Smithers Cloud CI

Node 22+ and a C++20 compiler with Node headers:

```sh
npm ci
npm run build:native
npm run typecheck
npm run build
npm test                                   # host-side tests
npm run test:fuzz                          # seeded adversarial and model-based fuzz suites
npm run bench                              # benchmarks with zero-tolerance parity gate (-- --smoke for CI)
lake --dir verify/lean build               # Lean 4.35.0 proofs + oracle executable
python3 scripts/check-lean-hygiene.py --axioms
npm run fuzz:oracle                        # Lean<->TypeScript differential oracle
python3 verify/smt/run_smt_suite.py        # Z3 proofs, source pins, constants audit
python3 scripts/check-safety-audit.py      # SAFETY.md zero-drift audit
npm run ci                                 # Incremental smthrs ci //... backed by build.smithers.sh object store
uphill --compact                           # Lighthouse-style backpressure audit
node scripts/build-site.mjs
```

### Verification, testing, safety audit and benchmarks

Every number below is from one run on 2026-12-06 in a 4-vCPU Linux x86-64 container (Node 26.5.0, Lean 4.35.0, Z3 4.8.12, GCC 12.2.0).

| Pillar | What it checks | Result | Reproduce |
| --- | --- | --- | --- |
| Lean 4 proofs ([`verify/lean/DubVerify/`](verify/lean/DubVerify/)) | One-time-token single use, scope attenuation, mint validation, session lifetime, Host/Origin confinement, the untrusted dispatch gate, native frame and timeout bounds, threadsafe-function release, callback fault replies | 92 theorems in 6 modules, 0 `sorry`, 37 axiom-audited theorems use standard axioms only | `lake --dir verify/lean build && python3 scripts/check-lean-hygiene.py --axioms` |
| Lean<->TypeScript differential oracle ([`verify/oracle/differential.mjs`](verify/oracle/differential.mjs)) | The compiled Lean model and the shipped `src/policy.ts` give the same answer for 16 decision functions | 100,000 decisions per seed on 2 seeds, 0 mismatches | `npm run fuzz:oracle -- --iterations 100000` |
| SMT-LIB2 proofs ([`verify/smt/`](verify/smt/)) | Bit-precise bounds in the C++ bridge, token and session arithmetic, gate and boundary decision tables | 28 theorems proved, 17 hypothesis sets satisfiable, 68 source spans pinned; a mutated source, pin or proof file fails the check | `python3 verify/smt/run_smt_suite.py` |
| Safety audit ([`SAFETY.md`](SAFETY.md)) | Every memory, handle, thread, process, filesystem, dynamic-code, token and policy-gate operation in `native/` and `src/` has an argument and a machine-checked tier | 92 scopes, 265 operations, 6 C ABI exports, 0 drift | `python3 scripts/check-safety-audit.py --stats` |
| Adversarial fuzzing ([`tests/fuzz-adversarial.test.mjs`](tests/fuzz-adversarial.test.mjs), [`tests/fuzz.test.mjs`](tests/fuzz.test.mjs)) | Real HTTP server, `TokenAuthority`, compiled N-API addon and `TriggerEngine` against independent reference models | 16 suites pass; the 6 model-based suites run 3,390 seeded trials with 0 disagreements | `npm run test:fuzz` |
| Host-side tests ([`tests/`](tests/)) | Bridge, MCP, auth, plugins, triggers, launch, CLI, security regressions | See current run | `npm test` |
| Benchmarks ([`bench/run.ts`](bench/run.ts)) | 6 hot paths, warm and cold variants sampled in interleaved rounds; every result checked against an expected answer | 41,400 results checked, 0 mismatches | `npm run bench` |

Benchmark medians from that run (300 samples per row; min, p95, p99 and IQR are in the command output):

| Benchmark | Warm median | Cold median |
| --- | ---: | ---: |
| `policy_gate_decision` | 0.00016 ms | 0.00016 ms |
| `auth_session_verify` | 0.00254 ms | 0.037 ms |
| `native_frame_roundtrip` | 0.110 ms | 0.394 ms |
| `quickjs_realm_dispatch` | 1.894 ms | 5.357 ms |
| `network_handler_routing` | 0.119 ms | 0.138 ms |
| `mcp_http_gate` | 5.639 ms | 1.978 ms |

The proofs cover the pure decision functions in [`src/policy.ts`](src/policy.ts) and [`native/dub_limits.h`](native/dub_limits.h). They do not model Node, V8, libuv, incur, QuickJS or Chromium; see the limits in [`SAFETY.md`](SAFETY.md).

### Trust model & shared object store

Non-maintainers and external contributors are encouraged to run tests, Uphill audits, and flows freely. Untrusted runs receive read-only cache access (`SMITHERS_CACHE_READ_TOKEN`) against `https://build.smithers.sh` and never write to the shared object store or bypass protected-path maintainer gates. Merging from Smithers Cloud to GitHub `main` automatically runs trusted CI, updates the shared cache, publishes docs/wiki/history/audit reports, and releases new versions. See [CONTRIBUTING.md](CONTRIBUTING.md).

### Print a one-time auth token for a sandbox or agent

```sh
dub serve --port 7777 --print-one-time-token --sandbox-id ci-42
# Or mint additional tokens from a running server or Smithers gateway:
DUB_TOKEN=... node scripts/mint-sandbox-auth.mjs --principal agent:reviewer --role agent
```

### Build & package the Chromium fork (Linux x86-64)

```sh
node scripts/chromium.mjs fetch --src ~/chromium/src
node scripts/chromium.mjs apply --src ~/chromium/src
node scripts/chromium.mjs build --src ~/chromium/src
node scripts/chromium.mjs package --src ~/chromium/src --dest dist-release
```

### Run against the compiled fork

```sh
DUB_BROWSER=/path/to/dub-chromium/chrome dub serve --port 7777
DUB_BROWSER=/path/to/dub-chromium/chrome npm run test:browser
DUB_BROWSER=/path/to/dub-chromium/chrome node demos/run-demos.mjs
```

### Write a plugin

[`demos/outage-drill/`](demos/outage-drill/README.md) is a typed plugin that rehearses a payment-provider outage and reports whether your checkout charges a customer twice. It runs without the compiled fork:

```sh
node demos/outage-drill/run.mjs
```

See the [Engineering Wiki](.smithers/wiki/README.md), [Mythical History](.smithers/wiki/mythical-history.md), [2026-11-23 evidence bundle](docs/evidence/2026-11-23/README.md), [visual build plan](docs/plan.html), [implementation contract](docs/spec.md), [native seam census](docs/seams.md), [decisions](docs/decisions.md), [build plan](docs/build.md), [first-build integration](docs/first-build.md), and [acceptance gates](docs/acceptance.md).
