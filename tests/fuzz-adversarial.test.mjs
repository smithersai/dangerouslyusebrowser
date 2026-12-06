// Adversarial, model-based fuzzing of Dub's auth, HTTP, dispatch-gate and native-stream seams.
// Every suite is seeded and deterministic. Each compares the real implementation (HTTP server,
// TokenAuthority, compiled N-API addon, TriggerEngine) against an independent reference model
// written in this file, and requires zero disagreements.
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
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
  createCommands,
  listen,
  policy,
} from '../dist/index.js';

const addon = createRequire(import.meta.url)('../build/Release/dub.node');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const helpers = rng => ({
  int: (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1)),
  pick: list => list[Math.floor(rng() * list.length)],
  chance: p => rng() < p,
});

const MASTER = 'dub-adversarial-master-0123456789';
const METHODS = ['browser.info', 'browser.quit', 'tabs.list', 'net.set', 'downloads.config', 'scripts.add', 'page.screenshot', 'page.snapshot', 'net.log', 'profile.info'];

// Independent statement of the gate rules. Deliberately not derived from src/policy.ts.
const FORBIDDEN = new Set(['profile_attach', 'plugin_load', 'plugin_unload', 'plugin_reload', 'quit', 'agent_configure', 'net_rewrite', 'downloads_config']);
const HOST_PATH_ARGS = { code_eval: 'file', exec: 'file', scripts_add: 'file', screenshot: 'out', trace_export: 'out' };
function referenceForbidden(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.method !== 'tools/call') return false;
  const params = message.params;
  if (params === null || typeof params !== 'object') return false;
  if (typeof params.name !== 'string') return false;
  if (FORBIDDEN.has(params.name)) return true;
  const key = Object.hasOwn(HOST_PATH_ARGS, params.name) ? HOST_PATH_ARGS[params.name] : undefined;
  const args = params.arguments;
  return key !== undefined && args !== null && typeof args === 'object' && Object.keys(args).includes(key);
}
function referenceGate(trusted, pathname, rawBody) {
  if (trusted) return false;
  if (!/^\/*mcp\/*$/.test(pathname)) return true;
  let parsed;
  try { parsed = JSON.parse(rawBody); } catch { return false; }
  return (Array.isArray(parsed) ? parsed : [parsed]).some(referenceForbidden);
}

test('fuzz: untrusted dispatch gate agrees with an independent reference model over 600 adversarial HTTP requests', async t => {
  const rng = mulberry32(0x6a7e0001);
  const { int, pick, chance } = helpers(rng);
  const authority = new TokenAuthority({ staticToken: MASTER });
  const cli = createCommands(new Browser(new NativeBridge('/tmp/nonexistent-dub-adv.sock', 200)), { methods: METHODS });
  const server = await listen(cli.fetch, { host: '127.0.0.1', port: 0, authority });
  t.after(() => server.close());
  const session = (role, trust) => authority.redeemOneTimeToken(authority.mintOneTimeToken({ principal: `adv-${role}`, role, trust, ttlMs: 60_000 }).oneTimeToken).sessionToken;
  const bearers = [
    { token: session('contributor'), trusted: false },
    { token: session('agent'), trusted: false },
    { token: session('viewer', 'untrusted'), trusted: false },
    { token: session('sandbox'), trusted: true },
    { token: MASTER, trusted: true },
  ];
  const paths = ['/mcp', '/mcp/', '/mcp//', '//mcp', '/./mcp', '/mcp/x', '/MCP', '/plugin/load', '/plugin/unload', '/quit', '/agent/configure', '/code/eval', '/exec', '/openapi.json', '/', '/tabs/list', '/mcp?x=1', '/mcp/?y=/quit', '/%6dcp'];
  const tools = [...FORBIDDEN, ...Object.keys(HOST_PATH_ARGS), 'tabs_list', 'status', 'Quit', 'quit ', 'plugin_loads', 'code_flows'];
  const argKeys = ['file', 'out', 'code', 'tab', 'File', 'OUT', 'source', 'path'];
  const randomMessage = () => {
    const shape = int(0, 9);
    if (shape === 0) return pick([null, 7, 'tools/call', [], true]);
    if (shape === 1) return { jsonrpc: '2.0', id: int(1, 99), method: 'tools/list', params: {} };
    if (shape === 2) return { jsonrpc: '2.0', id: int(1, 99), method: pick(['Tools/Call', 'tools/call ', 'tools.call']), params: { name: pick(tools) } };
    if (shape === 3) return { jsonrpc: '2.0', id: int(1, 99), method: 'tools/call', params: pick([null, 'quit', ['quit'], { name: 7 }, { name: ['quit'] }, {}]) };
    const args = {};
    for (let i = int(0, 3); i > 0; i--) args[pick(argKeys)] = pick(['/etc/passwd', '', null, 1, { nested: 'file' }]);
    return { jsonrpc: '2.0', id: chance(0.9) ? int(1, 99) : undefined, method: 'tools/call', params: { name: pick(tools), arguments: chance(0.9) ? args : pick([null, 'file', ['file']]) } };
  };

  let blocked = 0;
  let passed = 0;
  const trials = 600;
  for (let i = 0; i < trials; i++) {
    const bearer = pick(bearers);
    const path = pick(paths);
    const bodyKind = int(0, 9);
    const body =
      bodyKind === 0 ? pick(['', '{', 'not json', '[{]', '\u0000']) :
      bodyKind <= 3 ? JSON.stringify(Array.from({ length: int(0, 5) }, randomMessage)) :
      JSON.stringify(randomMessage());
    const res = await fetch(`${server.url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body,
    });
    const text = await res.text();
    const gateBlocked = res.status === 403 && text.includes('-32003');
    const expected = referenceGate(bearer.trusted, new URL(path, server.url).pathname, body);
    assert.equal(gateBlocked, expected, `trial ${i}: ${bearer.trusted ? 'trusted' : 'untrusted'} POST ${path} body=${body.slice(0, 200)} -> ${res.status} ${text.slice(0, 120)}`);
    if (gateBlocked) {
      blocked++;
      assert.equal(res.headers.get('x-dub-trust'), 'untrusted');
    } else passed++;
  }
  assert.equal(blocked + passed, trials);
  assert.ok(blocked >= 150 && passed >= 150, `fuzz must exercise both outcomes (blocked=${blocked}, passed=${passed})`);
});

test('fuzz: TokenAuthority matches a reference state machine over 1500 random operations with a virtual clock', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const rng = mulberry32(0x6a7e0002);
  const { int, pick, chance } = helpers(rng);
  const authority = new TokenAuthority({ staticToken: MASTER });
  const ROLES = ['maintainer', 'contributor', 'sandbox', 'agent', 'viewer'];
  const SCOPES = ['mcp:read', 'mcp:write', 'mcp:admin', 'auth:mint', 'cache:read', 'cache:write', 'plugin:manage', 'profile:attach'];
  const PRIVILEGED = new Set(['mcp:admin', 'auth:mint', 'cache:write', 'plugin:manage', 'profile:attach']);
  const DEFAULT_TRUSTED = new Set(['maintainer', 'sandbox']);

  // Reference model: plain records keyed by the raw token strings.
  const otts = []; // { token, expiresAt, used, trust, scopes, sessionTtl }
  const sessions = []; // { bearer, id, expiresAt, revoked, trust, scopes }
  let now = Date.now();
  const counts = { mint: 0, mintRejected: 0, redeemOk: 0, redeemRejected: 0, verify: 0, revoke: 0 };

  const trials = 1500;
  for (let i = 0; i < trials; i++) {
    const op = int(0, 9);
    if (op === 0) {
      now += chance(0.85) ? pick([1, 50, 250, 499, 500, 501, 999, 1000, 1001]) : pick([60_000, 900_000, 3_600_000]);
      t.mock.timers.setTime(now);
    } else if (op <= 3) {
      const role = chance(0.9) ? pick(ROLES) : pick(['root', '', 'Sandbox']);
      const trust = chance(0.5) ? undefined : chance(0.85) ? pick(['trusted', 'untrusted']) : pick(['admin', 'TRUSTED']);
      const ttlMs = chance(0.85) ? pick([1000, 1500, 60_000, 900_000]) : pick([999, 0, 900_001, Number.NaN, Number.POSITIVE_INFINITY]);
      const sessionTtlMs = chance(0.9) ? pick([1000, 5000, 3_600_000, 86_400_000]) : pick([999, 86_400_001, Number.NaN]);
      const scopes = chance(0.3) ? undefined : Array.from({ length: int(0, 6) }, () => (chance(0.95) ? pick(SCOPES) : 'mcp:root'));
      const principal = chance(0.95) ? `p-${i}` : pick(['', '   ', 'x'.repeat(129)]);

      const resolved = trust ?? (DEFAULT_TRUSTED.has(role) ? 'trusted' : 'untrusted');
      const valid =
        principal.trim().length >= 1 && principal.trim().length <= 128 &&
        ROLES.includes(role) &&
        (trust === undefined || trust === 'trusted' || trust === 'untrusted') &&
        !(resolved === 'trusted' && (role === 'viewer' || role === 'contributor')) &&
        Number.isFinite(ttlMs) && ttlMs >= 1000 && ttlMs <= 900_000 &&
        Number.isFinite(sessionTtlMs) && sessionTtlMs >= 1000 && sessionTtlMs <= 86_400_000 &&
        (scopes === undefined || scopes.every(s => SCOPES.includes(s)));

      let minted;
      try { minted = authority.mintOneTimeToken({ principal, role, trust, ttlMs, sessionTtlMs, scopes }); }
      catch (error) { assert.ok(error instanceof AuthError && error.code === 'AUTH_INVALID_OPTIONS', String(error)); }
      assert.equal(minted !== undefined, valid, `trial ${i}: mint validity for ${JSON.stringify({ principal: principal.slice(0, 8), role, trust, ttlMs, sessionTtlMs, scopes })}`);
      if (!minted) { counts.mintRejected++; continue; }
      counts.mint++;
      const requested = scopes ?? (resolved === 'trusted' ? ['mcp:read', 'mcp:write', 'cache:read', 'cache:write', 'plugin:manage'] : ['mcp:read', 'cache:read']);
      let expectedScopes = [...new Set(requested.filter(s => resolved === 'trusted' || !PRIVILEGED.has(s)))];
      if (expectedScopes.length === 0) expectedScopes = ['mcp:read'];
      assert.equal(minted.trust, resolved);
      assert.deepEqual(minted.scopes, expectedScopes);
      if (resolved === 'untrusted') assert.ok(minted.scopes.every(s => !PRIVILEGED.has(s)), 'untrusted token holds a privileged scope');
      otts.push({ token: minted.oneTimeToken, expiresAt: now + ttlMs, used: false, trust: resolved, scopes: expectedScopes, sessionTtl: sessionTtlMs });
    } else if (op <= 6) {
      // Favor recent tokens so fresh redemptions, replays and expiries all occur.
      const known = otts.length > 0 && chance(0.85) ? (chance(0.75) ? otts[otts.length - 1 - int(0, Math.min(3, otts.length - 1))] : pick(otts)) : undefined;
      const mutate = known && chance(0.15);
      const token = !known ? pick(['', 'dub_ott_', 'dub_ott_' + 'A'.repeat(43), 'dub_ses_x', 'Bearer x']) : mutate ? `${known.token.slice(0, -1)}${known.token.endsWith('A') ? 'B' : 'A'}` : known.token;
      let expected;
      if (!known || mutate) expected = 'OTT_INVALID';
      else if (now > known.expiresAt + 60_000 && known.pruned) expected = 'OTT_INVALID';
      else if (known.used) expected = 'OTT_ALREADY_USED';
      else if (now > known.expiresAt) expected = 'OTT_EXPIRED';
      else expected = 'ok';

      let redeemed;
      let code = 'ok';
      try { redeemed = authority.redeemOneTimeToken(token); }
      catch (error) { assert.ok(error instanceof AuthError, String(error)); code = error.code; }
      // A record past expiry + 60 s may have been pruned by an intervening mint; both answers reject.
      if (known && !mutate && now > known.expiresAt + 60_000) {
        assert.ok(code !== 'ok', `trial ${i}: a token past its prune horizon redeemed`);
        known.used = true;
        counts.redeemRejected++;
        continue;
      }
      assert.equal(code, expected, `trial ${i}: redeem`);
      if (known && !mutate && (expected === 'ok' || expected === 'OTT_EXPIRED')) known.used = true;
      if (!redeemed) { counts.redeemRejected++; continue; }
      counts.redeemOk++;
      assert.equal(redeemed.principal.trust, known.trust);
      assert.deepEqual(redeemed.principal.scopes, known.scopes);
      sessions.push({ bearer: `Bearer ${redeemed.sessionToken}`, id: redeemed.principal.tokenId, expiresAt: now + known.sessionTtl, revoked: false, trust: known.trust });
    } else if (op <= 8) {
      counts.verify++;
      const known = sessions.length > 0 && chance(0.8) ? pick(sessions) : undefined;
      const header = known ? known.bearer : pick([undefined, '', 'Bearer ', `Bearer ${MASTER}x`, MASTER, `bearer ${MASTER}`, 'Bearer dub_ses_' + 'A'.repeat(43), `Bearer ${MASTER}`]);
      const principal = authority.verifyAuthorization(header);
      if (known) {
        const live = !known.revoked && now <= known.expiresAt;
        assert.equal(principal !== null, live, `trial ${i}: session liveness`);
        if (principal) assert.equal(principal.trust, known.trust);
      } else {
        assert.equal(principal !== null, header === `Bearer ${MASTER}`, `trial ${i}: static bearer ${JSON.stringify(header)}`);
      }
    } else if (sessions.length > 0) {
      counts.revoke++;
      const known = pick(sessions);
      const live = !known.revoked && now <= known.expiresAt;
      const result = authority.revokeSession(known.id);
      // A session already pruned for age reports false; a live one must report true.
      if (live) assert.equal(result, true, `trial ${i}: revoke live session`);
      if (known.revoked) assert.equal(result, false, `trial ${i}: double revoke`);
      known.revoked = true;
      assert.equal(authority.verifyAuthorization(known.bearer), null);
    }
    assert.ok(authority.auditLog().length <= 128, 'audit ring exceeded its bound');
  }
  assert.ok(counts.mint >= 150 && counts.mintRejected >= 50 && counts.redeemOk >= 60 && counts.redeemRejected >= 60 && counts.verify >= 100 && counts.revoke >= 30, JSON.stringify(counts));
});

function frame(body) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

test('fuzz: compiled N-API stream delivers exactly the valid prefix of 240 adversarial frame sequences', async t => {
  const rng = mulberry32(0x6a7e0003);
  const { int, pick, chance } = helpers(rng);
  const dir = await mkdtemp(join(tmpdir(), 'dub-adv-stream-'));
  const path = join(dir, 's');
  let script = [];
  const sockets = new Set();
  const server = createNetServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.once('data', () => {
      const chunks = script;
      let i = 0;
      const pump = () => {
        if (socket.destroyed) return;
        if (i >= chunks.length) { socket.end(); return; }
        socket.write(chunks[i++], () => (i % 7 === 0 ? setImmediate(pump) : pump()));
      };
      pump();
    });
  });
  server.listen(path);
  await once(server, 'listening');
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise(done => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });

  const outcomes = { close: 0, error: 0 };
  const trials = 240;
  let frames = 0;
  for (let trial = 0; trial < trials; trial++) {
    const wire = [frame(Buffer.from('{"protocol":1,"id":"ack","result":{}}'))];
    const expected = [];
    let terminal = 'close';
    const count = int(0, 24);
    for (let i = 0; i < count && terminal === 'close'; i++) {
      const kind = int(0, 19);
      if (kind === 0) { wire.push(Buffer.from([0, 0, 0, 0])); terminal = 'error'; }
      else if (kind === 1) { const h = Buffer.alloc(4); h.writeUInt32BE(pick([16 * 1024 * 1024 + 1, 0x7fffffff, 0xffffffff, 0x80000000])); wire.push(h, Buffer.from('junk')); terminal = 'error'; }
      else if (kind === 2) { const body = Buffer.alloc(int(2, 40), 0x61); const f = frame(body); wire.push(f.subarray(0, int(1, f.length - 1))); terminal = 'error'; }
      else {
        const size = chance(0.05) ? int(60_000, 200_000) : int(1, 300);
        const body = Buffer.alloc(size);
        for (let b = 0; b < size; b++) body[b] = chance(0.9) ? int(0x20, 0x7e) : pick([0xc3, 0xa9, 0x0a, 0x22, 0x5c]);
        // The addon hands frames to JS as UTF-8 text, so compare against the decoded form.
        expected.push(body.toString('utf8'));
        wire.push(frame(body));
      }
    }
    // Re-chunk the wire bytes at random boundaries so headers and bodies arrive split.
    const all = Buffer.concat(wire);
    script = [];
    for (let off = 0; off < all.length;) {
      const step = chance(0.3) ? int(1, 3) : int(1, 4096);
      script.push(all.subarray(off, off + step));
      off += step;
    }

    const seen = [];
    const done = new Promise(resolve => {
      addon.subscribe(path, '{}', 5000, (kind, payload) => {
        seen.push([kind, payload]);
        if (kind !== 'message') resolve();
      }).catch(resolve);
    });
    const keepalive = setInterval(() => {}, 1000);
    await done;
    clearInterval(keepalive);

    const messages = seen.filter(([kind]) => kind === 'message').map(([, payload]) => payload);
    assert.deepEqual(messages, expected, `trial ${trial}: delivered frames differ from the valid prefix`);
    assert.equal(seen.length, expected.length + 1, `trial ${trial}: expected exactly one terminal notification`);
    assert.equal(seen.at(-1)[0], terminal, `trial ${trial}: terminal notification (${seen.at(-1)[1]})`);
    outcomes[terminal]++;
    frames += expected.length;
  }
  assert.equal(outcomes.close + outcomes.error, trials);
  assert.ok(outcomes.close >= 40 && outcomes.error >= 40, JSON.stringify(outcomes));
  assert.ok(frames >= 1000, `expected at least 1000 delivered frames, got ${frames}`);
});

function rawRequest(port, headers, path = '/health') {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers, setHost: false }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

test('fuzz: Host and Origin confinement agrees with a reference model over 500 adversarial header pairs', async t => {
  const rng = mulberry32(0x6a7e0004);
  const { int, pick, chance } = helpers(rng);
  const cli = createCommands(new Browser(new NativeBridge('/tmp/nonexistent-dub-adv2.sock', 200)), { methods: ['browser.info'] });
  const server = await listen(cli.fetch, { host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const port = Number(new URL(server.url).port);
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const printable = n => Array.from({ length: n }, () => String.fromCharCode(int(0x21, 0x7e))).join('');
  const hosts = () => pick([
    `127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `LocalHost:${port}`, `[::1]:${port}`,
    `127.0.0.1:${port + 1}`, '127.0.0.1', 'localhost', `evil.example:${port}`, `127.0.0.1.evil.example:${port}`,
    `localhost:${port}.evil.example`, ` localhost:${port}`, `localhost:${port}@evil.example`, `0.0.0.0:${port}`, printable(int(1, 12)),
  ]);
  const origins = () => pick([
    undefined, undefined, `http://127.0.0.1:${port}`, `https://localhost:${port}`, `HTTP://LOCALHOST:${port}`, `http://[::1]:${port}`,
    `http://127.0.0.1:${port}/path?q=1`, `http://user@localhost:${port}`, 'null', 'file:///etc/passwd', 'javascript:alert(1)',
    `ws://127.0.0.1:${port}`, `http://evil.example:${port}`, `http://127.0.0.1:${port + 1}`, `http://localhost:${port}.evil.example`,
    `//127.0.0.1:${port}`, `127.0.0.1:${port}`, 'http://', printable(int(1, 16)), `data:text/html,http://127.0.0.1:${port}`,
  ]);
  const referenceAllowed = (host, origin) => {
    if (!allowed.has(host.toLowerCase())) return false;
    if (origin === undefined) return true;
    let url;
    try { url = new URL(origin); } catch { return false; }
    return (url.protocol === 'http:' || url.protocol === 'https:') && allowed.has(url.host.toLowerCase());
  };

  let rejected = 0;
  let accepted = 0;
  const trials = 500;
  for (let i = 0; i < trials; i++) {
    const host = hosts();
    const origin = origins();
    const headers = { host, ...(origin === undefined ? {} : { origin }) };
    let status;
    try { status = await rawRequest(port, headers); }
    catch { continue; } // header rejected by the HTTP client or parser before reaching Dub
    // HTTP strips optional whitespace around a header value before Dub sees it.
    const expected = referenceAllowed(host.trim(), origin);
    assert.equal(status !== 403, expected, `trial ${i}: host=${JSON.stringify(host)} origin=${JSON.stringify(origin)} -> ${status}`);
    if (status === 403) rejected++;
    else { accepted++; assert.equal(status, 200); }
  }
  assert.ok(rejected >= 150 && accepted >= 50, `fuzz must exercise both outcomes (rejected=${rejected}, accepted=${accepted})`);
});

test('fuzz: the mint route never returns 500 and agrees with policy.mintDecision over 400 random JSON bodies', async t => {
  const rng = mulberry32(0x6a7e0005);
  const { int, pick, chance } = helpers(rng);
  const authority = new TokenAuthority({ staticToken: MASTER });
  const cli = createCommands(new Browser(new NativeBridge('/tmp/nonexistent-dub-adv3.sock', 200)), { methods: ['browser.info'] });
  const server = await listen(cli.fetch, { host: '127.0.0.1', port: 0, authority });
  t.after(() => server.close());
  const PRIVILEGED = new Set(['mcp:admin', 'auth:mint', 'cache:write', 'plugin:manage', 'profile:attach']);
  const junk = () => pick([null, 0, 1, -1, 1.5, true, false, '', 'x', [], {}, [1], { a: 1 }, 'trusted', 'maintainer', 1e308, '__proto__']);

  let created = 0;
  let rejected = 0;
  const trials = 400;
  for (let i = 0; i < trials; i++) {
    let raw;
    let body;
    if (chance(0.12)) {
      raw = pick(['', '{', 'null', '[]', '"s"', '7', '{"principal":', '\u0000', '{"__proto__":{"role":"maintainer"}}x']);
    } else {
      body = {};
      if (chance(0.92)) body.principal = chance(0.9) ? `fuzz-${i}` : junk();
      if (chance(0.7)) body.role = chance(0.85) ? pick(policy.ROLES) : junk();
      if (chance(0.5)) body.trust = chance(0.8) ? pick(['trusted', 'untrusted']) : junk();
      if (chance(0.5)) body.scopes = chance(0.8) ? Array.from({ length: int(0, 5) }, () => (chance(0.93) ? pick(policy.ALL_SCOPES) : junk())) : junk();
      if (chance(0.4)) body.ttlMs = chance(0.8) ? pick([1000, 60_000, 900_000]) : pick([999, 900_001, -1, 1.5e9, 'x', null]);
      if (chance(0.4)) body.sessionTtlMs = chance(0.8) ? pick([1000, 86_400_000]) : pick([0, 86_400_001, 'x']);
      if (chance(0.1)) body.__proto__ = { role: 'maintainer' };
      raw = JSON.stringify(body);
    }
    const res = await fetch(`${server.url}/auth/one-time-tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' },
      body: raw,
    });
    const text = await res.text();
    assert.ok(res.status === 201 || res.status === 400, `trial ${i}: body ${raw.slice(0, 160)} gave ${res.status} ${text.slice(0, 160)}`);
    if (res.status === 400) { rejected++; continue; }
    created++;
    const minted = JSON.parse(text);
    assert.ok(minted.trust === 'trusted' || minted.trust === 'untrusted');
    assert.ok(policy.ROLES.includes(minted.role));
    assert.ok(minted.scopes.length >= 1 && minted.scopes.every(s => policy.ALL_SCOPES.includes(s)));
    if (minted.trust === 'untrusted') assert.ok(minted.scopes.every(s => !PRIVILEGED.has(s)), `trial ${i}: untrusted token with privileged scope`);
    if (minted.role === 'viewer' || minted.role === 'contributor') assert.equal(minted.trust, 'untrusted');
    // The server's verdict must be the one policy.mintDecision gives for the same parsed body.
    const parsed = JSON.parse(raw);
    const predicted = policy.mintDecision(
      typeof parsed.principal === 'string' ? parsed.principal.trim().length : 0,
      parsed.role === undefined ? 'sandbox' : String(parsed.role),
      parsed.trust === undefined ? undefined : String(parsed.trust),
      typeof parsed.ttlMs === 'number' ? parsed.ttlMs : 120_000,
      typeof parsed.sessionTtlMs === 'number' ? parsed.sessionTtlMs : 3_600_000,
      parsed.scopes === undefined || (Array.isArray(parsed.scopes) && parsed.scopes.every(s => policy.ALL_SCOPES.includes(s)))
    );
    assert.equal(predicted, 'ok', `trial ${i}: server minted a token policy.mintDecision rejects: ${raw}`);
  }
  assert.equal(created + rejected, trials);
  assert.ok(created >= 60 && rejected >= 120, `fuzz must exercise both outcomes (created=${created}, rejected=${rejected})`);
});

test('fuzz: callback fault replies match the fail-closed table over 150 random kinds, stages and failOpen settings', async t => {
  const rng = mulberry32(0x6a7e0006);
  const { pick, chance } = helpers(rng);
  const dir = await mkdtemp(join(tmpdir(), 'dub-adv-cb-'));
  const sock = join(dir, 's');
  const responses = [];
  const conns = new Set();
  const reply = obj => {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    return frame(body);
  };
  const server = createNetServer(conn => {
    conns.add(conn);
    conn.on('close', () => conns.delete(conn));
    conn.on('error', () => {});
    let buf = Buffer.alloc(0);
    conn.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
      const msg = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString('utf8'));
      if (msg.method === 'events.subscribe') { conn.write(reply({ protocol: 1, id: msg.id, result: { streamId: 's' } })); return; }
      if (msg.method === 'callback.respond') responses.push(msg.params);
      conn.end(reply({ protocol: 1, id: msg.id, result: msg.method === 'net.set' ? { id: 'rule-1', version: 1, rule: msg.params } : { ok: true } }));
    });
  });
  server.listen(sock);
  await once(server, 'listening');
  t.after(async () => {
    for (const c of conns) c.destroy();
    await new Promise(done => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });

  const trials = 150;
  const seenReplies = new Set();
  for (let i = 0; i < trials; i++) {
    const browser = new Browser(new NativeBridge(sock, 3000));
    const jev = new JevClient();
    const agent = new AgentBridge();
    const code = new SmithersCodeRuntime(browser, jev, agent);
    const triggers = new TriggerEngine(browser, code, jev, agent);
    const kind = pick(['net.request', 'net.response', 'dialog', 'page.exposed']);
    const failOpen = pick([true, false, undefined]);
    const stage = kind.startsWith('net.') ? pick(['request', 'response', 'both', undefined]) : undefined;
    const throws = chance(0.8);
    const handled = { action: 'modify', headers: { 'x-ok': '1' } };
    await triggers.registerDirectCallback({
      kind, failOpen, stage, match: kind === 'page.exposed' ? 'fn' : 'https://a.test/*',
      handler: async () => { if (throws) throw new Error(`boom-${i}`); return handled; },
    });
    // A stage:'both' rule also receives the other network stage.
    const messageKind = stage === 'both' ? pick(['net.request', 'net.response']) : kind;
    const before = responses.length;
    await triggers.handleStreamMessage({ protocol: 1, type: 'callback', callbackId: `cb-${i}`, kind: messageKind, deadlineMs: 1000, data: { name: 'fn', url: 'https://a.test/x' } });
    triggers.close();
    await code.close();

    assert.equal(responses.length, before + 1, `trial ${i}: exactly one reply for ${kind}/${messageKind}`);
    const decision = responses.at(-1).decision;
    let expected;
    if (!throws) expected = handled;
    else if (messageKind === 'dialog') expected = { accept: false };
    else if (messageKind === 'page.exposed') expected = { error: `boom-${i}` };
    else expected = { action: failOpen === false ? 'block' : 'continue' };
    assert.deepEqual(decision, expected, `trial ${i}: ${kind} stage=${stage} failOpen=${failOpen} message=${messageKind}`);
    seenReplies.add(JSON.stringify(Object.keys(decision)) + (decision.action ?? ''));
  }
  assert.ok(seenReplies.size >= 5, `fuzz must reach every reply shape, saw ${[...seenReplies].join(' ')}`);
});
