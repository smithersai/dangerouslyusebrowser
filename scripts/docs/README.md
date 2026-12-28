# Static documentation check

Use Node 26.15.1 from the repository root. The browser check reads the
existing `site/` directory. To refresh wiki pages and the text index from
the checkout first, run `node scripts/build-knowledge.mjs`.

```sh
npm ci --prefix scripts/docs --ignore-scripts
scripts/docs/node_modules/.bin/playwright-core install --only-shell chromium
bash scripts/docs/check.sh
```

On a fresh Linux runner, add `--with-deps` to the install command. Both
tests should pass. The check uses a temporary headless browser and serves
the built assets from memory. It does not run Dub or contact the public site.
If browser installation is missing, repeat the install with the same browser
cache path as the check.

The digest is SHA-256 of a UTF-8 JSON array of sorted pairs of asset path
and file SHA-256. Paths are relative to `site/` with forward slashes.
The reader supports the current literal exclusions in `site/.assetsignore`
and rejects unsupported patterns. A rename or byte change invalidates
the digest. Run `node scripts/docs/site.mjs` to inspect it.

A pull request checks the documentation preview. The release workflow
checks the fully regenerated site, records its digest and compares it again
immediately before deployment. Deployment and live HTTP checks remain
separate steps. An offline pass alone cannot confirm either one.
