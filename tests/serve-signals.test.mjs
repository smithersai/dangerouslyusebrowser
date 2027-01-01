// `dub serve` owns the browser it launched, so every signal that ends the session must stop it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const dub = fileURLToPath(new URL('../bin/dub.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/wire-browser.mjs', import.meta.url));

test('dub serve stops its browser and exits cleanly on SIGINT, SIGTERM and one or two SIGHUPs', async t => {
  const work = await mkdtemp(join(tmpdir(), 'dub-signal-'));
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups) cleanup();
    await rm(work, { recursive: true, force: true });
  });
  const browser = join(work, 'browser');
  const socket = join(work, 'dub.sock');
  await writeFile(browser, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' "$@"\n`, { mode: 0o755 });
  // A closing terminal can send SIGHUP twice: from the shell, then from the kernel when the shell exits.
  for (const [signal, repeated] of [['SIGINT'], ['SIGTERM'], ['SIGHUP'], ['SIGHUP', true]]) {
    const log = join(work, `${signal}${repeated ? '-repeated' : ''}.log`);
    const child = spawn(
      process.execPath,
      [dub, 'serve', '--format', 'json', '--port', '0', '--browser', browser, '--socket', socket, '--profile', join(work, 'profile')],
      { env: { PATH: process.env.PATH, HOME: work, DUB_FIXTURE_LOG: log, ...(repeated && { DUB_FIXTURE_SLOW: '1000' }) }, stdio: ['ignore', 'pipe', 'inherit'] }
    );
    const events = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
    cleanups.push(() => {
      child.kill('SIGKILL');
      const [start, ...rest] = events();
      if (start && !rest.includes('exit')) process.kill(Number(start.slice('start '.length)), 'SIGKILL');
    });
    // Longer than Dub waits before it kills a browser that will not stop.
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(20_000) });
    await Promise.race([once(child.stdout, 'data'), exited.then(([code]) => assert.fail(`dub serve exited early (${code})`))]);

    // Only Dub is signaled here, so the browser's SIGINT can only have come from Dub's own shutdown.
    child.kill(signal);
    if (repeated) {
      while (events().length < 2 && child.exitCode === null && child.signalCode === null) await sleep(20);
      child.kill(signal);
    }
    assert.deepEqual(await exited, [0, null], signal);
    assert.deepEqual(events().slice(1), ['signal SIGINT', 'exit'], signal);
    assert.equal(existsSync(socket), false, signal);
  }
});
