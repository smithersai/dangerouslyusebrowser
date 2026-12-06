# Daily Gardening Prompt - `smithersai/dangerouslyusebrowser`

Run a thorough, maintainer-grade daily gardening pass on `smithersai/dangerouslyusebrowser` (Dub). Act as an owner of the repository: verify every claim against live code and tests, land small high-signal improvements cleanly on `main` via isolated `jj` workspaces (never touch default `@` or invoke `git` directly), and clearly flag blockers that need human judgment.

## 1. Dead Code, Stray Artifacts & Loose Ends
- Audit `src/`, `native/`, `scripts/`, `tests/`, `site/`, and `.smithers/` for dead scripts, broken package.json targets, QuickJS realm/temp-dir leaks, and error-masking regressions.
- Keep `dub.net.handle(..., { stage: 'both' })`, QuickJS raised error extraction (`outcome.name` / `outcome.message`), Jev `failOpen: false` enforcement, and `PluginManager.closeAll()` temp-dir cleanup covered by tests.

## 2. Unblocked Open Issues & Pull Requests
- Triage open PRs and issues; close resolved items with exact commit SHAs.
- Track open maintainer/infra issues (do not duplicate comments while blocked):
  - **#1** (macOS arm64 Dub Chromium 157 binary release + SHA256SUMS)
  - **#2** (Compiled-fork Linux x86-64 acceptance receipt for Milestone 4)
  - **#3** (Configure `SMITHERS_CACHE_READ_TOKEN`, `SMITHERS_CACHE_WRITE_TOKEN`, and `NPM_TOKEN` in GitHub repo secrets)

## 3. Strict Docs, Site, Knowledge & Factory Parity
- Keep `README.md`, `site/index.html`, `site/audit.html`, `site/audit-summary.json`, `site/docs/lighthouse-audit.md`, and `site/llms-full.txt` strictly aligned with actual test counts and Uphill scores.
- Verify `npm run factory:check`, `npm run home:check`, and `.smithers/factory.json` (`apiVersion: 1`, `contributes.triggers`) stay valid.

## 4. Tests, Fuzzing & Uphill (Target Composite >= 99)
- Run `npm run typecheck`, `npm run build`, `npm test`, `npm run ci` (`smthrs ci //...`, 20/20 targets), `npm run factory:check`, `npm run home:check`, and `npx --yes uphill@0.0.11 check` + `npx --yes uphill@0.0.11 --compact --require-targets` (0 missed targets).
- Add regression, auth, plugin/Smithers runtime, and fuzz tests whenever fixing bugs or tightening security boundaries.

## 5. Graduated Deterministic Smithers Cloud Crons
The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (registered in `.smithers/factory.json`):
- **`gardening`** (`40 8 * * *` America/Los_Angeles + manual): Daily gardening verification (prompt check, typecheck, build, tests, `factory:check`, `home:check`, `smthrs ci //...`, and Uphill target gate).
- **`uphill`** (`0 14 * * 1` America/Los_Angeles + manual): Weekly Uphill Lighthouse backpressure audit across all five Dub quality categories.

## 6. Report & Flag Blockers
End every gardening run with:
1. Exact pushed commit SHAs and verification summary (`smthrs ci //...`, tests, Uphill composite score).
2. PRs/issues triaged with evidence.
3. Infra/binary/secret blockers (#1, #2, #3) and `@smthrs/*` RC skew clearly flagged for Will.
