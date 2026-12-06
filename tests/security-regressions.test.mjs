// Regression tests for defects found by the SAFETY.md audit. Each test names the finding it pins.
import assert from 'node:assert/strict';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import {
  AgentBridge,
  AuthError,
  Browser,
  JevClient,
  NativeBridge,
  SmithersCodeRuntime,
  TokenAuthority,
  TriggerEngine,
  UNTRUSTED_FORBIDDEN_ARGUMENTS,
  UNTRUSTED_FORBIDDEN_TOOLS,
  createCommands,
  listen,
  policy,
} from '../dist/index.js';

const MASTER = 'dub-regression-master-0123456789';
const ALL_METHODS = [
  'browser.info', 'browser.quit', 'tabs.list', 'net.set', 'downloads.config', 'scripts.add',
  'page.screenshot', 'page.snapshot', 'net.log', 'profile.info', 'page.evaluate',
];

async function untrustedServer(t) {
  const authority = new TokenAuthority({ staticToken: MASTER });
  const cli = createCommands(new Browser(new NativeBridge('/tmp/nonexistent-dub-regress.sock', 200)), { methods: ALL_METHODS });
  const server = await listen(cli.fetch, { host: '127.0.0.1', port: 0, authority });
  t.after(() => server.close());
  const minted = authority.mintOneTimeToken({ principal: 'fork-pr', role: 'contributor', ttlMs: 60_000 });
  const { sessionToken } = authority.redeemOneTimeToken(minted.oneTimeToken);
  const post = (path, body, token = sessionToken) =>
    fetch(`${server.url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(body),
    });
  return { server, authority, sessionToken, post };
}

const call = (name, args = {}) => ({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });

test('F-01: untrusted gate cannot be bypassed with alternate spellings of the MCP path', async t => {
  const { server, post } = await untrustedServer(t);
  for (const path of ['/mcp', '/mcp/', '/mcp//', '/./mcp', '/x/../mcp', '/mcp/?a=1', '/mcp?x=/y']) {
    const res = await post(path, call('plugin_load', { file: '/tmp/evil.ts' }));
    assert.equal(res.status, 403, `${path} must be gated, got ${res.status}`);
    assert.equal((await res.json()).error.code, -32003);
  }
  // The trailing-slash spelling still reaches the MCP handler for permitted calls.
  const ok = await post('/mcp/', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.equal(ok.status, 200);
  assert.equal(new URL(server.url).hostname, '127.0.0.1');
});

test('F-02: untrusted principals cannot reach REST command routes, trusted principals still can', async t => {
  const { server, post } = await untrustedServer(t);
  for (const path of ['/plugin/load', '/plugin/unload', '/quit', '/agent/configure', '/code/eval', '/exec', '/openapi.json', '/']) {
    const res = await post(path, { file: '/etc/hostname', code: '1' });
    assert.equal(res.status, 403, `untrusted ${path} must be denied, got ${res.status}`);
    assert.match((await res.json()).error.message, /only reach the \/mcp endpoint/);
  }
  const trusted = await fetch(`${server.url}/openapi.json`, { headers: { authorization: `Bearer ${MASTER}` } });
  assert.equal(trusted.status, 200);
  const trustedRest = await post('/plugin/load', {}, MASTER);
  assert.notEqual(trustedRest.status, 403);
});

test('F-03: untrusted principals cannot configure host processes, read host files, or choose host paths', async t => {
  const { post } = await untrustedServer(t);
  for (const tool of UNTRUSTED_FORBIDDEN_TOOLS) {
    const res = await post('/mcp', call(tool, {}));
    assert.equal(res.status, 403, `${tool} must be blocked`);
  }
  for (const tool of ['agent_configure', 'net_rewrite', 'downloads_config']) {
    assert.ok(UNTRUSTED_FORBIDDEN_TOOLS.has(tool), `${tool} is forbidden`);
  }
  for (const [tool, keys] of Object.entries(UNTRUSTED_FORBIDDEN_ARGUMENTS)) {
    for (const key of keys) {
      for (const value of ['/etc/passwd', '', null, 0]) {
        const res = await post('/mcp', call(tool, { [key]: value, tab: 1 }));
        assert.equal(res.status, 403, `${tool} with ${key}=${JSON.stringify(value)} must be blocked`);
      }
      const batch = await post('/mcp', [{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, call(tool, { [key]: 'x' })]);
      assert.equal(batch.status, 403, `${tool}.${key} must be blocked inside a batch`);
    }
  }
  // The same tools without a host-path argument are not blocked by the gate.
  const inline = await post('/mcp', call('code_eval', { code: 'ctx.done({ n: 1 })' }));
  assert.notEqual(inline.status, 403);
});

test('F-04: mint rejects unknown trust, role and scope values instead of treating them as trusted', async t => {
  const authority = new TokenAuthority();
  const bad = [
    { principal: 'a', role: 'sandbox', trust: 'admin' },
    { principal: 'a', role: 'sandbox', trust: 'TRUSTED' },
    { principal: 'a', role: 'root' },
    { principal: 'a', role: 'sandbox', scopes: ['mcp:root'] },
    { principal: 'a', role: 'sandbox', scopes: 'mcp:admin' },
    { principal: 'a', role: 'agent', scopes: ['mcp:read', 42] },
  ];
  for (const options of bad) {
    assert.throws(() => authority.mintOneTimeToken(options), e => e instanceof AuthError && e.code === 'AUTH_INVALID_OPTIONS', JSON.stringify(options));
  }
  const { server } = await untrustedServer(t);
  for (const body of [{ principal: 'x', trust: 'admin', scopes: ['mcp:admin'] }, { principal: 'x', role: 7 }, { principal: 'x', trust: true }]) {
    const res = await fetch(`${server.url}/auth/one-time-tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).error.code, 'AUTH_INVALID_OPTIONS');
  }
});

test('F-05: a principal whose trust is not exactly "trusted" is gated as untrusted', () => {
  const forbidden = [{ method: 'tools/call', name: 'quit', argumentKeys: [] }];
  for (const trust of ['untrusted', 'admin', 'TRUSTED', '', undefined, null, 1, {}]) {
    assert.equal(policy.effectiveTrust(trust), 'untrusted');
    assert.equal(policy.untrustedGateDecision(true, trust, '/mcp', forbidden).blocked, true, String(trust));
    assert.equal(policy.privilegedAuthRouteDecision(true, true, trust, true), 'forbidden');
  }
  assert.equal(policy.untrustedGateDecision(true, 'trusted', '/mcp', forbidden).blocked, false);
  assert.equal(policy.untrustedGateDecision(false, undefined, '/plugin/load', forbidden).blocked, false);
});

test('F-06: non-object JSON bodies on the mint route return 400, never 500', async t => {
  const { server } = await untrustedServer(t);
  for (const raw of ['null', '[]', '"s"', '7', 'true', '{']) {
    const res = await fetch(`${server.url}/auth/one-time-tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' },
      body: raw,
    });
    assert.equal(res.status, 400, `body ${raw} gave ${res.status}`);
  }
});

test('F-07: client-supplied x-dub-* identity headers never reach the command handler', async t => {
  const seen = [];
  const server = await listen(async req => {
    seen.push(Object.fromEntries(req.headers));
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  }, { host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const res = await fetch(`${server.url}/status`, {
    headers: { 'x-dub-trust': 'trusted', 'x-dub-role': 'maintainer', 'x-dub-scopes': 'mcp:admin', 'x-dub-principal': 'root', 'x-other': 'kept' },
  });
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  for (const key of Object.keys(seen[0])) assert.ok(!key.startsWith('x-dub-'), `spoofed ${key} was forwarded`);
  assert.equal(seen[0]['x-other'], 'kept');
});

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([len, body]);
}

async function callbackFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dub-regress-'));
  const sock = join(dir, 's');
  const responses = [];
  const conns = new Set();
  const server = createNetServer(conn => {
    conns.add(conn);
    conn.on('close', () => conns.delete(conn));
    conn.on('error', () => {});
    let buf = Buffer.alloc(0);
    conn.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
      const msg = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString('utf8'));
      const reply = result => conn.write(frame({ protocol: 1, id: msg.id, result }));
      if (msg.method === 'events.subscribe') { reply({ subscribed: true, streamId: 's1' }); return; }
      if (msg.method === 'callback.respond') responses.push(msg.params);
      if (msg.method === 'net.set') reply({ id: 'rule-1', version: 1, rule: msg.params });
      else reply({ ok: true });
      conn.end();
    });
  });
  server.listen(sock);
  await once(server, 'listening');
  const browser = new Browser(new NativeBridge(sock, 3000));
  const jev = new JevClient();
  const agent = new AgentBridge();
  const code = new SmithersCodeRuntime(browser, jev, agent);
  const triggers = new TriggerEngine(browser, code, jev, agent);
  t.after(async () => {
    triggers.close();
    await code.close();
    for (const c of conns) c.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  return { triggers, responses };
}

test('F-08: a faulting direct dialog callback denies the dialog instead of accepting it', async t => {
  const { triggers, responses } = await callbackFixture(t);
  for (const failOpen of [true, false, undefined]) {
    await triggers.registerDirectCallback({ kind: 'dialog', failOpen, handler: async () => { throw new Error('handler exploded'); } });
  }
  await triggers.handleStreamMessage({ protocol: 1, type: 'callback', callbackId: 'cb-dialog', kind: 'dialog', deadlineMs: 1000, data: { message: 'Leave site?' } });
  assert.equal(responses.length, 1);
  // Chromium reads `accept` with a default of true, so the reply must say accept:false explicitly.
  assert.deepEqual(responses[0], { callbackId: 'cb-dialog', decision: { accept: false } });
});

test('F-08: a faulting direct network callback blocks only when failOpen is false, and exposed functions surface the error', async t => {
  const { triggers, responses } = await callbackFixture(t);
  await triggers.registerDirectCallback({ kind: 'net.request', match: 'https://a.test/*', stage: 'both', failOpen: false, handler: async () => { throw new Error('x'); } });
  await triggers.handleStreamMessage({ protocol: 1, type: 'callback', callbackId: 'cb-net', kind: 'net.response', deadlineMs: 1000, data: { url: 'https://a.test/1' } });
  assert.deepEqual(responses.at(-1), { callbackId: 'cb-net', decision: { action: 'block' } });

  const second = await callbackFixture(t);
  await second.triggers.registerDirectCallback({ kind: 'page.exposed', match: 'fn', handler: async () => { throw new Error('exposed failed'); } });
  await second.triggers.handleStreamMessage({ protocol: 1, type: 'callback', callbackId: 'cb-exp', kind: 'page.exposed', deadlineMs: 1000, data: { name: 'fn', args: [] } });
  assert.deepEqual(second.responses.at(-1), { callbackId: 'cb-exp', decision: { error: 'exposed failed' } });
});

test('F-08: a faulting page.exposed trigger rejects the page call instead of resolving it silently', async t => {
  const { triggers, responses } = await callbackFixture(t);
  await triggers.register({ on: 'page.exposed', match: '*', mode: 'code', code: 'throw new Error("cell exploded");', timeoutMs: 5000 });
  await triggers.handleStreamMessage({ protocol: 1, type: 'callback', callbackId: 'cb-trig', kind: 'page.exposed', deadlineMs: 5000, data: { name: 'pay', args: [] } });
  const last = responses.at(-1);
  assert.equal(last.callbackId, 'cb-trig');
  assert.equal(typeof last.decision.error, 'string');
  assert.equal(last.decision.action, undefined);
});
