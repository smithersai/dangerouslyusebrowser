import assert from 'node:assert/strict';
import { extname } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { digest, readSite } from './site.mjs';

const origin = 'http://127.0.0.1';
const types = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4',
};

test('docs digest covers paths and bytes independent of enumeration order', () => {
  const files = new Map([['a', 'one'], ['b', 'two']]);
  assert.equal(digest(files), digest(new Map([...files].reverse())));
  assert.notEqual(digest(files), digest(new Map([['a', 'one'], ['b', 'changed']])));
  assert.notEqual(digest(files), digest(new Map([['a', 'one'], ['c', 'two']])));
  assert.throws(() => digest(new Map()), /Empty docs site/);
});

test('built docs render and navigate in offline Chromium', async t => {
  const files = readSite();
  const sha = digest(files);
  t.diagnostic('Docs assets SHA-256 ' + sha);
  if (process.env.EXPECTED_DOCS_SHA256) assert.equal(sha, process.env.EXPECTED_DOCS_SHA256);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', colorScheme: 'light' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Serve the exact in-memory snapshot. No requests reach a live host.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice(1) || 'index.html';
    const file = extname(path) ? path : path + '.html';
    if (url.origin !== origin || !files.has(file)) {
      errors.push('Unexpected request ' + url.pathname);
      return route.abort();
    }
    return route.fulfill({ body: files.get(file), contentType: types[extname(file)] });
  });

  await page.goto(origin + '/');
  assert.deepEqual(errors, []);
  assert.match(await page.title(), /Dub/);
  await page.locator('#theme-toggle').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  for (const [path, title] of [['/wiki', /Engineering Wiki/], ['/history', /Mythical History/], ['/audit', /Lighthouse Audit/]]) {
    await page.locator(`header a[href="${path}"]`).click();
    await page.waitForURL(origin + path);
    assert.match(await page.locator('h1').first().innerText(), title);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    if (path === '/wiki') {
      await page.locator('.wiki-nav-btn[data-page="native-bridge"]').click();
      assert.equal(await page.locator('#page-native-bridge').isVisible(), true);
    }
  }
  assert.deepEqual(errors, []);
  assert.match(files.get('llms.txt').toString(), /\/docs\/start-here\.md/);
  assert.match(files.get('docs/start-here.md').toString(), /^# Start here/m);
  assert.match(files.get('docs/lighthouse-audit.md').toString(), /^# Lighthouse Backpressure Audit/m);
  assert.ok(JSON.parse(files.get('audit-summary.json')).totalMetrics > 0);
});
