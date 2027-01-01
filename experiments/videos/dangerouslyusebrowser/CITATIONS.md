# Sources

Repository paths are at `f3be388c8f8e11d3b14a957edf873ab7624c88ed` of `smithersai/dangerouslyusebrowser`. Everything was read on 25 December 2026.

## State

| Claim | Source |
| --- | --- |
| Chromium 157.0.8082.0, 76 MCP tools, workflows | `README.md`, `chromium/revision.json` |
| 30 September, 23 November and 30 November events | `.smithers/wiki/mythical-history.md` |
| 6 December proofs, fuzzing and audit; 78 tests | `README.md`, "Verification, testing, safety audit and benchmarks" |
| 18 December main | Commit date of `f3be388` (17:39 -08:00) |
| 13 host tests, 4 of 4 browser suites, 390 MiB bundle | `docs/evidence/2026-11-23/README.md` |
| 83 host tests | `npm test` run for this bundle, 83 passed, 0 failed, Node 22.24.0, Linux x86-64 |
| Browser suites not re-run; no npm package; no browser archive | `README.md`, "Status" and "Platform note" |
| npm 404, competitor versions, dates and release counts | `https://registry.npmjs.org/<package>`, saved in `data/registry.json` |
| Puppeteer uses the DevTools Protocol | Its npm description, saved in `data/registry.json` |

A stable release is a published version without a prerelease suffix. Release counts show pace, not usage.

Unavailable: GitHub stars, forks, issues, pull request details and release downloads. The GitHub API and web pages refused access from the environment used. The project site was also unreachable, so its content was read from the repository.

## Product

`run_example.mjs` and its output, `data/example-receipt.json`. Token rules: `src/auth.ts`, `src/cli.ts`, `src/policy.ts`. The freeze-first rule: `DubPageClock::Advance` in `dub_page_clock.cc`.

## Engineering

| Step | Source |
| --- | --- |
| Access checks and gate | `src/http.ts`, `src/policy.ts` |
| Typed command, duration | `src/commands.ts`, `src/browser.ts` |
| Request ID, addon, framing, deadline | `src/native.ts`, `native/addon.cc`, `native/dub.cc`, `native/dub_limits.h` |
| Socket reader, dispatch, barrier | `chromium/overlay/chrome/browser/dub/dub_server.cc`, `dub_dispatch.cc` |
| Mojo call | `chromium/overlay/chrome/common/dub_frame.mojom`, `chromium/overlay/chrome/renderer/dub/dub_render_frame_observer.cc` |
| Timer loop and 10,000 limit | `chromium/overlay/third_party/blink/renderer/core/page/dub_page_clock.cc` and `.h` |
| V8 hook | `chromium/patches/0004-milestone-3-per-tab-clock.patch` |
| Daily check, 20-day timeout, day-30 expiry | `tests/browser/milestone-3-clock.test.mjs` |
| No retry after a timeout | `docs/decisions.md` |
| Tab 1 moved 31 days, Tab 2 moved 2.2 s | `demos/video/captures/capture-manifest.json` (18:53:25.100Z to 18:53:27.296Z, 24 November) |
| Latency | `data/example-receipt.json`, one run of 300 calls each |

Diagrams and charts are original. Code excerpts are short quotations from the project, which is MIT licensed.
