#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const origin = 'https://dangerouslyusebrowser.smithers.sh';
const assets = {
  '/': 'index.html',
  '/audit': 'audit.html',
  '/wiki': 'wiki.html',
  '/history': 'history.html',
  '/llms.txt': 'llms.txt',
  '/llms-full.txt': 'llms-full.txt',
  '/SKILL.md': 'SKILL.md',
  '/audit-summary.json': 'audit-summary.json',
  '/docs/start-here.md': 'docs/start-here.md',
  '/docs/lighthouse-audit.md': 'docs/lighthouse-audit.md',
  '/theme.js': 'theme.js',
};

async function checkAsset(route, file, request) {
  let expected;
  try {
    expected = readFileSync(new URL(`../site/${file}`, import.meta.url));
  } catch {
    return { error: `cannot read site/${file}` };
  }
  if (!expected.length) return { error: `empty site/${file}` };

  // Compare decoded bytes. Never echo redirect locations, error bodies or transport messages.
  const signal = AbortSignal.timeout(10_000);
  let status;
  try {
    const response = await request(origin + route, { signal, redirect: 'manual' });
    status = response.status;
    if (status !== 200 || !response.body) {
      await response.body?.cancel();
      return { status, error: status === 200 ? 'empty response' : 'expected HTTP 200' };
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > expected.length) return { status, error: `response exceeds ${expected.length} bytes` };
      hash.update(chunk);
    }
    const actual = hash.digest('hex');
    const wanted = createHash('sha256').update(expected).digest('hex');
    if (actual !== wanted) return { status, error: `SHA-256 mismatch, expected ${wanted}, got ${actual}` };
    return { status, bytes };
  } catch (error) {
    const timeout = signal.aborted || error?.name === 'TimeoutError';
    return { status, error: timeout ? 'timeout (10s)' : status ? 'response read failed' : 'request failed' };
  }
}

export async function verifyDocs(request) {
  const lines = [];
  let passed = 0;
  for (const [route, file] of Object.entries(assets)) {
    const start = performance.now();
    const { status, error, bytes } = await checkAsset(route, file, request);
    const elapsed = Math.round(performance.now() - start);
    const result = error ? `FAIL ${error}` : `OK ${bytes} bytes`;
    lines.push(`- GET ${route} | HTTP ${status ?? '-'} | ${elapsed} ms | ${result}`);
    if (!error) passed++;
  }
  const heading = `### Deployed docs at ${origin} (${passed}/${lines.length} matched)`;
  return { ok: passed === lines.length, report: [heading, '', ...lines, ''].join('\n') };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { ok, report } = await verifyDocs(fetch);
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (!ok) process.exitCode = 1;
}
