import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listen } from '../dist/http.js';
import { serveSession } from '../dist/serve.js';

test('a second plugin failure closes the listener, runtime and session exactly once', async t => {
  const closes = [];
  const plugins = [];
  const failure = new Error('second plugin failed');
  const runtime = {
    agent: { setMcpEndpoint() {} },
    plugins: {
      async loadFromFile(path) {
        plugins.push(path);
        if (path === 'second') throw failure;
        return { name: path };
      },
    },
    async close() { closes.push('runtime'); },
  };
  const session = { async close() { closes.push('session'); } };
  const signals = () => ['SIGINT', 'SIGTERM'].map(signal => process.listenerCount(signal));
  const before = signals();
  const handler = async () => new Response('fixture');
  const server = await listen(handler, { port: 0 });
  t.after(async () => {
    if (!closes.includes('server')) await server.close();
  });
  const open = async () => ({
    ...server,
    async close() {
      closes.push('server');
      await server.close();
    },
  });

  await assert.rejects(
    serveSession(session, { plugin: 'first, second', watch: false }, () => runtime, open),
    error => error === failure,
  );
  assert.deepEqual(plugins, ['first', 'second']);
  assert.deepEqual(closes, ['server', 'runtime', 'session']);
  assert.deepEqual(signals(), before);
  const rebound = await listen(handler, { port: Number(new URL(server.url).port) });
  await rebound.close();
});

test('runtime construction failure still releases the session', async () => {
  let closes = 0;
  const session = { async close() { closes++; } };
  const fail = () => { throw new Error('cannot initialize runtime'); };
  await assert.rejects(serveSession(session, { watch: false }, fail, assert.fail), /cannot initialize runtime/);
  assert.equal(closes, 1);
});

test('a running session shares one cleanup across both shutdown signals', async () => {
  const closes = [];
  const session = {
    browser: { native: { socket: 'test' } },
    info: {},
    async close() { closes.push('session'); },
  };
  const runtime = {
    agent: { setMcpEndpoint() {}, describe() { return {}; } },
    jev: {},
    async close() { closes.push('runtime'); },
  };
  const server = { url: 'http://127.0.0.1', async close() { closes.push('server'); } };
  const before = process.listeners('SIGINT');
  const result = await serveSession(session, { watch: false }, () => runtime, async () => server);
  const stop = process.listeners('SIGINT').find(fn => !before.includes(fn));
  assert.ok(stop);
  assert.equal(result.endpoint, 'http://127.0.0.1/mcp');
  assert.ok(process.listeners('SIGTERM').includes(stop));
  assert.deepEqual(closes, []);
  await Promise.all([stop(), stop()]);
  assert.deepEqual(closes, ['server', 'runtime', 'session']);
  assert.ok(!process.listeners('SIGTERM').includes(stop));
  assert.deepEqual(process.listeners('SIGINT'), before);
});
