import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { bundleNameFor, DEFAULT_RELEASE_TAG } from '../src/download.ts';
import { browserChecksums } from '../scripts/release-browser.mjs';

const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

/** The shell script of a named workflow step, with the release version filled in. */
function stepScript(name, version) {
  const lines = workflow.split('\n');
  const start = lines.findIndex(line => line.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, `step not found: ${name}`);
  const run = lines.findIndex((line, i) => i > start && line.trim() === 'run: |');
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n').replaceAll('${{ needs.plan.outputs.version }}', version);
}

const version = DEFAULT_RELEASE_TAG.slice(1);
const archive = `dangerouslyusebrowser-${version}.tgz`;
const browser = `${bundleNameFor('linux', 'x64')}.tar.gz`;
const sha = 'a'.repeat(64);
const browserAsset = { name: browser, digest: `sha256:${sha}` };
const manifest = { name: 'SHA256SUMS.txt' };
const assets = [browserAsset, manifest];
const oldSums = `${'b'.repeat(64)} *${archive}\n${sha}  ${browser}\n`;
const packageSum = `${'c'.repeat(64)}  ${archive}\n`;

// Exercise the actual shell and Node scripts with a simulated public GitHub API.
function fixture(t, { release = { assets }, sums = oldSums, status = 200 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dub-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bin'));
  symlinkSync(new URL('../scripts', import.meta.url), join(dir, 'scripts'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, archive), 'new package');
  writeFileSync(join(dir, 'SHA256SUMS.txt'), packageSum);
  writeFileSync(join(dir, 'bin/gh'), `#!/bin/sh
set -eu
test "$*" = "release upload ${DEFAULT_RELEASE_TAG} ${archive} SHA256SUMS.txt --clobber"
cat SHA256SUMS.txt
`, { mode: 0o755 });
  const mock = join(dir, 'github.mjs');
  writeFileSync(mock, `globalThis.fetch = async url => url.endsWith('/SHA256SUMS.txt')
    ? new Response(${JSON.stringify(sums)})
    : Response.json(${JSON.stringify(release)}, { status: ${status} });`);
  const env = { PATH: `${dir}/bin:${process.env.PATH}`, NODE_OPTIONS: `--import=${pathToFileURL(mock)}` };
  return script => spawnSync('bash', ['-e', '-c', script], { cwd: dir, env, encoding: 'utf8' });
}

const upload = stepScript('Update GitHub Release', version);

test('release: preserve the verified browser checksum and replace only the current package checksum', t => {
  const run = fixture(t);
  const result = run(upload);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${packageSum}${sha}  ${browser}\n`);
  assert.equal(run('node scripts/release-browser.mjs --plan').stdout, 'true\n');
});

for (const [name, release] of [
  ['only the npm package', { assets: [manifest, { name: archive }] }],
  ['missing manifest', { assets: [browserAsset] }],
  ['unpublished draft', { assets, draft: true }],
]) {
  test(`release: hold publication for ${name} and refuse an upload`, t => {
    const run = fixture(t, { release });
    const plan = run('node scripts/release-browser.mjs --plan');
    assert.equal(plan.status, 0, plan.stderr);
    assert.equal(plan.stdout, 'false\n');
    const result = run(upload);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Holding/);
    assert.equal(result.stdout, '');
  });
}

for (const [name, options, message] of [
  ['asset lookup failed', { status: 503 }, /Release lookup failed/],
  ['missing browser checksum', { sums: packageSum }, /Missing or incorrect checksum/],
  ['mismatched digest', { sums: `${'d'.repeat(64)}  ${browser}\n` }, /Missing or incorrect checksum/],
]) {
  test(`release: stop before upload on ${name}`, t => {
    const result = fixture(t, options)(upload);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
  });
}

test('release: fail closed when a manifest cannot be downloaded or the installer targets another tag', async () => {
  await assert.rejects(browserChecksums(DEFAULT_RELEASE_TAG, async url =>
    url.endsWith('SHA256SUMS.txt') ? new Response('', { status: 502 }) : Response.json({ assets })
  ), /Checksum lookup failed/);
  await assert.rejects(browserChecksums('v0.0.0-stale'), /DEFAULT_RELEASE_TAG/);
});

test('release: gate npm on the browser check and rehearse a clean install', () => {
  assert.match(workflow, /should_publish="\$\(node scripts\/release-browser.mjs --plan\)"/);
  assert.match(stepScript('Pack and rehearse clean tarball install', version), /DUB_CACHE_DIR="\$tmp\/browser" .*dub install/);
  const script = stepScript('Publish the rehearsed archive with npm trusted publishing', version);
  assert.match(script, /node scripts\/release-browser.mjs [\s\S]+npm publish/);
});
