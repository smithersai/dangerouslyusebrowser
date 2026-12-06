// Regression tests for the compiled N-API stream handle (native/addon.cc).
// Each scenario runs in a child process because the original defect froze the event loop.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const addonPath = process.env.DUB_ADDON
  ? resolve(process.env.DUB_ADDON)
  : fileURLToPath(new URL('../build/Release/dub.node', import.meta.url));

function frame(text) {
  const body = Buffer.from(text);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

/** Server that acks the subscribe request, then pushes `burst` event frames in one write. */
async function burstServer(t, burst, { endAfterBurst = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dub-stream-'));
  const path = join(dir, 's');
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', () => {
      const frames = [frame(JSON.stringify({ protocol: 1, id: 'ack', result: { streamId: 's' } }))];
      for (let i = 0; i < burst; i++) frames.push(frame(JSON.stringify({ protocol: 1, type: 'event', event: 'tick', data: { i } })));
      if (endAfterBurst) socket.end(Buffer.concat(frames));
      else socket.write(Buffer.concat(frames));
    });
  });
  server.listen(path);
  await once(server, 'listening');
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise(done => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });
  return path;
}

function runChild(script, args, { timeoutMs = 15000, execArgv = [] } = {}) {
  return new Promise(done => {
    const child = spawn(process.execPath, [...execArgv, '--input-type=module', '-e', script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr });
    });
  });
}

const PRELUDE = `
import { createRequire } from 'node:module';
const [addonPath, socketPath] = process.argv.slice(-2);
const addon = createRequire(import.meta.url)(addonPath);
`;

test('closing a stream from inside its own message callback returns while the bounded queue is full', async t => {
  const path = await burstServer(t, 200);
  const script = `${PRELUDE}
// The stream's threadsafe function is unref'd, so hold the loop open until the close ran.
const keepalive = setInterval(() => {}, 1000);
let seen = 0;
let handle;
const closed = new Promise(done => {
  addon.subscribe(socketPath, '{}', 5000, kind => {
    if (kind !== 'message' || ++seen !== 3) return;
    // Give the reader thread time to queue the next frame and park on the full queue,
    // then close synchronously from inside the callback.
    const until = Date.now() + 30;
    while (Date.now() < until);
    handle.close();
    done();
  }).then(h => { handle = h; });
});
await closed;
handle.close();
clearInterval(keepalive);
console.log('closed after ' + seen);
`;
  const result = await runChild(script, [addonPath, path]);
  assert.equal(result.signal, null, `stream close froze the event loop (killed by watchdog): ${result.stderr}`);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /closed after \d+/);
});

test('every frame and then exactly one close notification arrive when the peer ends after a burst', async t => {
  const path = await burstServer(t, 300, { endAfterBurst: true });
  const script = `${PRELUDE}
const keepalive = setInterval(() => {}, 1000);
const kinds = await new Promise(done => {
  const seen = [];
  addon.subscribe(socketPath, '{}', 5000, kind => {
    seen.push(kind);
    // A slow consumer keeps the bounded queue full while the reader hits end-of-stream.
    if (seen.length % 50 === 0) { const until = Date.now() + 5; while (Date.now() < until); }
    if (kind !== 'message') setTimeout(() => done(seen), 50);
  });
});
clearInterval(keepalive);
console.log(JSON.stringify({ messages: kinds.filter(k => k === 'message').length, closes: kinds.filter(k => k === 'close').length, last: kinds.at(-1) }));
`;
  const result = await runChild(script, [addonPath, path]);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { messages: 300, closes: 1, last: 'close' });
});

test('a process exits cleanly while a stream is still open and its queue is full', async t => {
  const path = await burstServer(t, 200);
  const script = `${PRELUDE}
await addon.subscribe(socketPath, '{}', 5000, () => {});
console.log('exiting');
`;
  const result = await runChild(script, [addonPath, path]);
  assert.equal(result.signal, null, `teardown hung: ${result.stderr}`);
  assert.equal(result.code, 0, result.stderr);
});

test('a retained close() stays valid after the stream object is garbage collected', async t => {
  const path = await burstServer(t, 4);
  const script = `${PRELUDE}
let close;
{
  const handle = await addon.subscribe(socketPath, '{}', 5000, () => {});
  close = handle.close;
}
for (let i = 0; i < 8; i++) { globalThis.gc(); await new Promise(done => setTimeout(done, 5)); }
close();
close();
console.log('ok');
`;
  const result = await runChild(script, [addonPath, path], { execArgv: ['--expose-gc'] });
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /ok/);
});

test('repeated open/close cycles under load release every stream handle', async t => {
  const path = await burstServer(t, 50);
  const script = `${PRELUDE}
for (let round = 0; round < 40; round++) {
  const handles = await Promise.all(Array.from({ length: 5 }, () => addon.subscribe(socketPath, '{}', 5000, () => {})));
  if (round % 2) await new Promise(done => setTimeout(done, 1));
  for (const h of handles) h.close();
}
console.log('cycles ok');
`;
  const result = await runChild(script, [addonPath, path], { timeoutMs: 30000 });
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /cycles ok/);
});

test('subscribe rejects fractional, non-finite and out-of-range timeouts exactly like request', () => {
  const addon = createRequire(import.meta.url)(addonPath);
  for (const timeout of [1.5, 0, -1, 300001, Number.NaN, Number.POSITIVE_INFINITY, 0.999, 2 ** 32 + 1]) {
    assert.throws(() => addon.subscribe('/tmp/none', '{}', timeout, () => {}), RangeError, `subscribe ${timeout}`);
    assert.throws(() => addon.request('/tmp/none', '{}', timeout), RangeError, `request ${timeout}`);
  }
});
