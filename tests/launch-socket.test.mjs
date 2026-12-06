// Control-socket hygiene in launch(): the checks that stop another local user, or a stale or
// foreign socket, from hijacking the path Dub is about to hand to Chromium.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { chmod, lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { homedir } from 'node:os';
import { defaultSocket, launch } from '../dist/index.js';

async function workspace(t) {
  const work = await mkdtemp(join(tmpdir(), 'dub-sock-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const fakeChrome = join(work, 'fake-chrome');
  await writeFile(fakeChrome, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  return { work, fakeChrome };
}

test('launch refuses a socket directory that group or other users can access', async t => {
  const { work, fakeChrome } = await workspace(t);
  for (const mode of [0o755, 0o770, 0o701]) {
    const dir = join(work, `open-${mode.toString(8)}`);
    await mkdir(dir);
    await chmod(dir, mode);
    await assert.rejects(launch({ browser: fakeChrome, socket: join(dir, 's.sock') }), /owned by you with mode 0700/);
  }
});

test('launch removes a stale socket it owns, then spawns the resolved browser binary', async t => {
  const { work, fakeChrome } = await workspace(t);
  const dir = join(work, 'private');
  await mkdir(dir, { mode: 0o700 });
  // Bind, move the bound path aside, then stop listening: the moved file is a socket nobody serves.
  const bound = join(dir, 'bound.sock');
  const stale = join(dir, 'stale.sock');
  const server = createServer();
  server.listen(bound);
  await once(server, 'listening');
  await rename(bound, stale);
  await new Promise(done => server.close(done));
  assert.ok((await lstat(stale)).isSocket());

  // The fake browser exits at once, which proves launch got past the socket checks and spawned it.
  await assert.rejects(launch({ browser: fakeChrome, socket: stale }), /exited during startup \(3\)/);
  await assert.rejects(lstat(stale), /ENOENT/);
});

test('launch refuses a socket with a live listener that is not Dub', async t => {
  const { work, fakeChrome } = await workspace(t);
  const dir = join(work, 'private');
  await mkdir(dir, { mode: 0o700 });
  const path = join(dir, 'foreign.sock');
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', () => socket.destroy()); // accepts, then hangs up without a Dub reply
  });
  server.listen(path);
  await once(server, 'listening');
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise(done => server.close(done));
  });
  await assert.rejects(launch({ browser: fakeChrome, socket: path }), /live listener that did not identify as Dub/);
  assert.ok((await lstat(path)).isSocket(), 'a foreign live socket must not be removed');
});

test('defaultSocket honors DUB_SOCKET and otherwise stays inside the home directory', () => {
  const saved = process.env.DUB_SOCKET;
  try {
    process.env.DUB_SOCKET = '/tmp/explicit-dub.sock';
    assert.equal(defaultSocket(), '/tmp/explicit-dub.sock');
    delete process.env.DUB_SOCKET;
    assert.equal(defaultSocket(), join(homedir(), '.dub', 'browser.sock'));
  } finally {
    if (saved === undefined) delete process.env.DUB_SOCKET;
    else process.env.DUB_SOCKET = saved;
  }
});
