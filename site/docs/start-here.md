# Start here

Dub (**DangerouslyUseBrowser**) is a real Chromium `157.0.8082.0` fork that exposes browser internals directly to coding agents through native C++20 N-API bindings and an [incur](https://github.com/wevm/incur) MCP server. It is not Playwright, not a stock-CDP wrapper, and not Electron.

```
BYO Agent (Claude Code / Codex / Antigravity)
   |
   +--> Smithers Cloud MCP (https://smithers.sh/api/mcp)
   |       Issues, TODOs, PRs, stacks, flows, shared cache (build.smithers.sh)
   |
   +--> Dub MCP Server (dub serve /mcp, single-use /auth/exchange token)
           |
           v
        incur CLI + QuickJS REPL + Jev + TS Plugins (src/)
           |
           v  C++20 N-API v8 over AF_UNIX (native/dub.cc + addon.cc)
        Forked Chromium 157.0.8082.0 (NetworkService, Per-Tab Clock, Actor, WebMCP)
```

## Why a real Chromium fork

Stock automation protocols sit outside the browser engine's privileged seams. Dub patches Chromium directly at the C++ browser, renderer, V8, Blink, and NetworkService boundaries so agents can:

- Rewrite, block, redirect, and decode-patch network traffic across tabs, dedicated/shared/service workers, CacheStorage, and HTTP cache (`DEMO-01`).
- Freeze, advance by 31 days, and frame-step a single tab's V8 + Blink clock while leaving sibling tabs in the same renderer on real wall time (`DEMO-02`).
- Attach to a persistent profile, dispatch native Chromium actor input (`isTrusted: true`), and call live WebMCP page tools (`DEMO-03`).
- Run persistent QuickJS TypeScript code-mode cells, typed Jev evaluators, reactive push-stream triggers, and hot-reloadable TypeScript plugins (`Milestone 4`).

## Repository map

| Path | Owning layer |
| --- | --- |
| `native/` | C++20 C ABI and N-API v8 bridge (`dub.h`, `dub.cc`, `addon.cc`) |
| `chromium/` | Pinned Chromium `157.0.8082.0` (`revision.json`), 21 overlay files, 5 unified patches |
| `src/` | TypeScript SDK, incur CLI/MCP commands, `TokenAuthority`, HTTP boundary, and `DubRuntime` |
| `tests/` | Unit, 500+ trial adversarial fuzz (`fuzz.test.mjs`), auth, plugin, and compiled-fork `tests/browser/` acceptance suites |
| `verify/` | Lean 4.35.0 proofs (`verify/lean/DubVerify/`), the Lean<->TypeScript differential oracle (`verify/oracle/`), and Z3 SMT-LIB2 proofs with source pins (`verify/smt/`) covering one-time auth, scope attenuation, the untrusted dispatch gate, Host/Origin confinement, native bridge bounds, and callback fault replies |
| `SAFETY.md` | CI-enforced safety audit of every memory, handle, process, filesystem, token and policy-gate operation in `native/` and `src/` |
| `bench/` | Warmup + latency percentile microbenchmarks (`run.ts`) for QuickJS dispatch, network handler routing, and MCP JSON-RPC framing |
| `.smithers/` | Smithers Cloud factory (`FACTORY.ts`, `WORKSPACE.ts`, `home.json`, flows, and this wiki) |
| `.agents/uphill/` | Lighthouse-style backpressure audit metrics and baselines |
| `site/` | Public docs, personalized factory UI, live audit report, wiki, and `llms.txt` |

## Role in the Smithers stack

Dub runs standalone via `dub` CLI / `incur` MCP and composes directly with **[Smithers](https://smithers.sh)** (`smithersai/smithers`) workflows. Its QuickJS code mode and Jev evaluators build on `@smthrs/harness`, `@smthrs/model`, and Effect v4, while `dub serve /mcp` exposes Chromium's native seams to agents alongside sibling runtime primitives [`zmux`](https://github.com/smithersai/zmux) and [`claude-p`](https://github.com/smithersai/claude-p).

## Evidence rule

Dub separates bridge-fixture tests from compiled-fork browser proofs. Transport fixtures validate N-API framing, deadlines, MCP schemas, auth, and QuickJS runtimes, never Chromium behavior. Compiled-fork browser behavior is verified by `DUB_BROWSER=/path/to/chrome npm run test:browser` and archived under `docs/evidence/2026-11-23/README.md`.

## Related pages

- [native-bridge](https://dangerouslyusebrowser.smithers.sh/docs/native-bridge.md)
- [chromium-seams](https://dangerouslyusebrowser.smithers.sh/docs/chromium-seams.md)
- [cloud-mcp-and-auth](https://dangerouslyusebrowser.smithers.sh/docs/cloud-mcp-and-auth.md)
- [factory-and-trust](https://dangerouslyusebrowser.smithers.sh/docs/factory-and-trust.md)
