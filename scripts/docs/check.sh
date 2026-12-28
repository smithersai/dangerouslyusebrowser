#!/usr/bin/env bash
# Run at the repository root with the docs-only dependencies installed.
set -euo pipefail
digest="$(node scripts/docs/site.mjs)"
[[ "$digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid docs digest" >&2; exit 1; }
EXPECTED_DOCS_SHA256="$digest" node --test scripts/docs/smoke.test.mjs
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "digest=$digest" >> "$GITHUB_OUTPUT"
fi
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf 'Offline docs smoke passed on `%s` with asset SHA-256 `%s`.\n' "$GITHUB_SHA" "$digest" >> "$GITHUB_STEP_SUMMARY"
fi
