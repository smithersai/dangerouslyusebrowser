import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { verifyDocs } from '../scripts/verify-deployed-docs.mjs';

function asset(route) {
  const file = route === '/' ? '/index.html' : route.includes('.') ? route : `${route}.html`;
  return readFileSync(new URL(`../site${file}`, import.meta.url));
}

test('deployment checks match the local build on canonical URLs, once per asset', async () => {
  const routes = [];
  const { ok, report } = await verifyDocs(async (url, init) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://dangerouslyusebrowser.smithers.sh');
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
    routes.push(pathname);
    return new Response(asset(pathname));
  });
  assert.equal(ok, true, report);
  assert.match(report, /11\/11 matched/);
  assert.deepEqual(routes.sort(), [
    '/', '/audit', '/wiki', '/history', '/llms.txt', '/llms-full.txt', '/SKILL.md',
    '/audit-summary.json', '/docs/start-here.md', '/docs/lighthouse-audit.md', '/theme.js',
  ].sort());
});

test('stale HTTP 200s, redirects, outages and broken streams fail together without leaking payloads', async () => {
  const { ok, report } = await verifyDocs(async url => {
    const route = new URL(url).pathname;
    switch (route) {
      case '/': return new Response('sensitive body', { status: 503 });
      case '/audit': return Response.redirect('https://example.org/sensitive');
      case '/wiki': {
        const stale = asset(route);
        stale[0] ^= 1;
        return new Response(stale);
      }
      case '/history': throw new DOMException('sensitive', 'TimeoutError');
      case '/llms.txt': throw new TypeError('sensitive');
      case '/llms-full.txt': return new Response(null);
      case '/audit-summary.json': return new Response(Buffer.alloc(asset(route).length + 1));
      case '/docs/start-here.md':
        return new Response(new ReadableStream({ start(controller) { controller.error(new Error('sensitive')); } }));
      default: return new Response(asset(route));
    }
  });
  assert.equal(ok, false);
  assert.match(report, /3\/11 matched/);
  assert.match(report, /GET \/ .*HTTP 503 .*FAIL/);
  assert.match(report, /GET \/audit .*HTTP 302 .*FAIL/);
  assert.match(report, /GET \/wiki .*HTTP 200 .*FAIL SHA-256 mismatch, expected [a-f0-9]{64}, got [a-f0-9]{64}/);
  assert.match(report, /GET \/history .*FAIL timeout/);
  assert.match(report, /GET \/llms.txt .*FAIL request failed/);
  assert.match(report, /GET \/llms-full.txt .*FAIL empty response/);
  assert.match(report, /GET \/audit-summary.json .*FAIL response exceeds/);
  assert.match(report, /GET \/docs\/start-here.md .*FAIL response read failed/);
  assert.match(report, /GET \/theme.js .*HTTP 200 .*OK/);
  assert.doesNotMatch(report, /sensitive/);
});

test('release workflow reports build-only runs and scopes Cloudflare credentials to deployment', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const docs = workflow.slice(workflow.indexOf('  publish-docs:'), workflow.indexOf('  release-package:'));
  assert.match(docs, /DOCS_DEPLOY_ENABLED: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN != '' \}\}/);
  const steps = docs.split('      - name:');
  const skip = steps.find(step => step.includes("if: env.DOCS_DEPLOY_ENABLED != 'true'"));
  assert.match(skip, /::warning::/);
  assert.match(skip, /GITHUB_STEP_SUMMARY/);
  const enabled = steps.filter(step => step.includes("if: env.DOCS_DEPLOY_ENABLED == 'true'"));
  assert.equal(enabled.length, 2);
  assert.match(enabled[0], /CLOUDFLARE_API_TOKEN:[\s\S]+wrangler deploy/);
  assert.match(enabled[1], /run: node scripts\/verify-deployed-docs\.mjs/);
  assert.doesNotMatch(enabled[1], /CLOUDFLARE|continue-on-error/);
});

test('a multi-commit push checks the whole range and a failed comparison cannot look clean', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const plan = workflow.slice(workflow.indexOf('  plan:'), workflow.indexOf('  publish-docs:'));
  assert.match(plan, /fetch-depth: 0/);
  assert.match(plan, /BEFORE: \$\{\{ github\.event\.before \}\}/);
  const comparison = plan.slice(plan.indexOf('            # The last commit'), plan.indexOf('\n          fi'));
  assert.ok(comparison.includes('git diff --quiet'));
  const run = (before, result) => spawnSync('bash', ['-eu', '-c', `
    function mock_diff() {
      [[ "$1" = diff && "$2" = --quiet && "$3" = before-push && "$4" = after-push ]] || exit 64
      [[ " $* " = *" scripts/ "* && " $* " = *" docs/ "* ]] || exit 65
      return "$RESULT"
    }
    should_deploy_docs=false
    ${comparison.replace("git diff", "mock_diff diff")}
    echo "publish=$should_deploy_docs"
  `], { env: { BEFORE: before, GITHUB_SHA: 'after-push', RESULT: String(result) }, encoding: 'utf8' });
  assert.match(run('before-push', 0).stdout, /publish=false/);
  assert.match(run('before-push', 1).stdout, /publish=true/);
  assert.match(run('0'.repeat(40), 128).stdout, /publish=true/);
  const error = run('before-push', 128);
  assert.equal(error.status, 128);
  assert.match(error.stdout, /::error::/);
});
