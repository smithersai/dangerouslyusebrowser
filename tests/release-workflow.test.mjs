import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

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

// Stands in for GitHub: `released` holds the assets of the existing release.
const fakeGh = `#!/bin/sh
case "$1 $2" in
  "release view") case "$*" in *--json*) ls released ;; esac ;;
  "release download") cp released/SHA256SUMS.txt released-sums.txt ;;
  "release upload") shift 3; for f in "$@"; do case "$f" in --*) ;; *) cp "$f" released/ ;; esac; done ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac
`;

function publishOver(t, releasedSums) {
  const dir = mkdtempSync(join(tmpdir(), 'dub-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sh = (script, env = process.env) => {
    const res = spawnSync('bash', ['-e', '-c', script], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  };
  sh('mkdir bin released');
  writeFileSync(join(dir, 'bin/gh'), fakeGh, { mode: 0o755 });
  writeFileSync(join(dir, 'dangerouslyusebrowser-1.2.3.tgz'), 'new package');
  writeFileSync(join(dir, 'SHA256SUMS.txt'), `${'c'.repeat(64)}  dangerouslyusebrowser-1.2.3.tgz\n`);
  if (releasedSums !== undefined) writeFileSync(join(dir, 'released/SHA256SUMS.txt'), releasedSums);
  sh(stepScript('Create or update GitHub Release', '1.2.3'), { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` });
  return readFileSync(join(dir, 'released/SHA256SUMS.txt'), 'utf8');
}

test('release: updating a release keeps the browser bundle checksums dub install reads', t => {
  const browser = `${'a'.repeat(64)}  dub-chromium-157.0.8082.0-linux-x64.tar.gz\n`;
  const sums = publishOver(t, `${'b'.repeat(64)}  dangerouslyusebrowser-1.2.3.tgz\n${browser}`);
  assert.equal(sums, `${'c'.repeat(64)}  dangerouslyusebrowser-1.2.3.tgz\n${browser}`);
});

test('release: updating a release that has no checksum file uploads the package checksum', t => {
  assert.equal(publishOver(t, undefined), `${'c'.repeat(64)}  dangerouslyusebrowser-1.2.3.tgz\n`);
});
