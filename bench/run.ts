#!/usr/bin/env node
/**
 * Reproducible benchmark suite for Dub (`smithersai/dangerouslyusebrowser`) with a
 * zero-tolerance parity gate.
 *
 * Each benchmark measures one hot path in two variants that are sampled in interleaved rounds
 * (warm, cold, warm, cold, ... across all benchmarks) so drift in machine load hits every
 * variant equally:
 *   - warm: long-lived state is reused (persistent QuickJS realm, live session, kept socket)
 *   - cold: the state is rebuilt for every sample (fresh realm, fresh authority, new connection)
 *
 * Every sample is also checked against an independent expected answer. A single disagreement,
 * or a benchmark that checked nothing, fails the run with exit status 1: a fast wrong answer is
 * not a result.
 *
 * Reported per variant: samples, min, median, p95, p99, IQR (p75 - p25) and ops/sec.
 *
 * Usage:
 *   npm run bench
 *   npm run bench -- --smoke
 *   npm run bench -- --json bench-results.json
 */
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import {
  AgentBridge,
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

type Variant = 'warm' | 'cold';

interface Benchmark {
  name: string;
  /** Runs one operation and returns true when its result equals the expected answer. */
  run: (variant: Variant, i: number) => Promise<boolean> | boolean;
  /** Operations folded into one timed sample (for sub-microsecond paths). */
  batch?: number;
}

interface Row {
  name: string;
  variant: Variant;
  samples: number;
  checked: number;
  mismatches: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  p99Ms: number;
  iqrMs: number;
  opsPerSec: number;
}

/** Linear-interpolated percentile of an ascending array. */
function percentile(sorted: readonly number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const rank = (pct / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

function frame(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([len, body]);
}

/** Fixture browser socket. Records every `callback.respond` decision so replies can be checked. */
async function startFixtureSocket() {
  const dir = await mkdtemp(join(tmpdir(), 'dub-bench-'));
  const sock = join(dir, 'browser.sock');
  const decisions = new Map<string, unknown>();
  const server = createNetServer(conn => {
    conn.on('error', () => {});
    let buf = Buffer.alloc(0);
    conn.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const size = buf.readUInt32BE(0);
        if (buf.length < 4 + size) break;
        const msg = JSON.parse(buf.subarray(4, 4 + size).toString('utf8')) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };
        buf = buf.subarray(4 + size);
        const reply = (result: unknown) => conn.write(frame({ protocol: 1, id: msg.id, result }));
        if (msg.method === 'events.subscribe') {
          reply({ subscribed: true, streamId: 'bench-stream' });
          return;
        }
        if (msg.method === 'net.set') reply({ id: String(msg.params?.id ?? 'rule-1'), version: 1, rule: msg.params });
        else if (msg.method === 'callback.respond') {
          decisions.set(String(msg.params?.callbackId), msg.params?.decision);
          reply({ ok: true, callbackId: msg.params?.callbackId });
        } else if (msg.method === 'bench.echo') reply(msg.params);
        else reply({ ok: true });
        conn.end();
      }
    });
  });
  server.listen(sock);
  await once(server, 'listening');
  return {
    sock,
    decisions,
    async close() {
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

// Independent statement of the untrusted gate, used only to check the production answer.
const FORBIDDEN_TOOLS = ['profile_attach', 'plugin_load', 'plugin_unload', 'plugin_reload', 'quit', 'agent_configure', 'net_rewrite', 'downloads_config'];
const HOST_PATH_ARGUMENT: Record<string, string> = { code_eval: 'file', exec: 'file', scripts_add: 'file', screenshot: 'out', trace_export: 'out' };
type GateCase = { present: boolean; trust: string; path: string; calls: Array<{ method: string; name: string; argumentKeys: string[] }> };
function referenceGate(c: GateCase): 'pass' | 'route' | 'tool' {
  if (!c.present || c.trust === 'trusted') return 'pass';
  if (!/^\/*mcp\/*$/.test(c.path)) return 'route';
  for (const call of c.calls) {
    if (call.method !== 'tools/call') continue;
    if (FORBIDDEN_TOOLS.includes(call.name)) return 'tool';
    const key = HOST_PATH_ARGUMENT[call.name];
    if (key !== undefined && call.argumentKeys.includes(key)) return 'tool';
  }
  return 'pass';
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gateCorpus(size: number): GateCase[] {
  const rng = mulberry32(0xbe7c4);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
  const tools = [...FORBIDDEN_TOOLS, ...Object.keys(HOST_PATH_ARGUMENT), 'tabs_list', 'status', 'net_mock', 'code_flows'];
  return Array.from({ length: size }, () => ({
    present: rng() < 0.9,
    trust: pick(['trusted', 'untrusted', 'untrusted', 'admin', '']),
    path: pick(['/mcp', '/mcp/', '//mcp', '/plugin/load', '/quit', '/', '/mcp/x']),
    calls: Array.from({ length: Math.floor(rng() * 5) }, () => ({
      method: pick(['tools/call', 'tools/call', 'tools/list', 'initialize']),
      name: pick(tools),
      argumentKeys: Array.from({ length: Math.floor(rng() * 3) }, () => pick(['file', 'out', 'code', 'tab'])),
    })),
  }));
}

async function main() {
  const argv = process.argv.slice(2);
  const smoke = argv.includes('--smoke');
  const jsonAt = argv.indexOf('--json');
  const jsonPath = jsonAt >= 0 ? argv[jsonAt + 1] : undefined;
  const rounds = smoke ? 4 : 12;
  const perRound = smoke ? 6 : 25;
  const warmup = smoke ? 3 : 10;

  const fixture = await startFixtureSocket();
  const browser = new Browser(new NativeBridge(fixture.sock, 5000));
  const jev = new JevClient();
  const agent = new AgentBridge();
  const codeRuntime = new SmithersCodeRuntime(browser, jev, agent);
  const triggers = new TriggerEngine(browser, codeRuntime, jev, agent);
  const addon = createRequire(import.meta.url)('../build/Release/dub.node') as {
    request(path: string, json: string, timeout: number): Promise<string>;
  };

  codeRuntime.registerFlow({
    name: 'bench.echo',
    description: 'Deterministic echo flow for QuickJS dispatch benchmarking',
    handler: async input => ({ echoed: input.n ?? 0 }),
  });
  await triggers.registerDirectCallback({
    kind: 'net.request',
    match: 'https://api.acme.test/*',
    stage: 'both',
    failOpen: false,
    handler: async payload => {
      if (payload.fault === true) throw new Error('bench fault');
      return payload.stage === 'response' ? { action: 'modify', headers: { 'x-dub-bench': '1' } } : { action: 'continue' };
    },
  });

  const token = 'dub-bench-token-0123456789abcdef';
  const authority = new TokenAuthority({ staticToken: token });
  const cli = createCommands(browser, { methods: ['browser.info', 'tabs.list'] });
  const http = await listen(cli.fetch, { host: '127.0.0.1', port: 0, authority });
  const untrusted = authority.redeemOneTimeToken(
    authority.mintOneTimeToken({ principal: 'bench-contributor', role: 'contributor', ttlMs: 900_000 }).oneTimeToken
  );
  const warmBearer = `Bearer ${untrusted.sessionToken}`;
  const corpus = gateCorpus(512);
  const privileged = new Set(['mcp:admin', 'auth:mint', 'cache:write', 'plugin:manage', 'profile:attach']);
  const mcpHeaders = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  let callbackSeq = 0;

  const benchmarks: Benchmark[] = [
    {
      // Pure decision: production gate vs the independent reference above.
      name: 'policy_gate_decision',
      batch: 64,
      run(_variant, i) {
        const c = corpus[i % corpus.length]!;
        const got = policy.untrustedGateDecision(c.present, c.trust, c.path, c.calls);
        const kind = !got.blocked ? 'pass' : got.reason;
        return kind === referenceGate(c);
      },
    },
    {
      // Bearer verification: warm reuses one live session; cold mints, redeems and verifies a new one.
      name: 'auth_session_verify',
      run(variant, i) {
        if (variant === 'warm') {
          const principal = authority.verifyAuthorization(warmBearer);
          return principal?.principal === 'bench-contributor' && principal.trust === 'untrusted';
        }
        const fresh = new TokenAuthority();
        const minted = fresh.mintOneTimeToken({ principal: `cold-${i}`, role: 'agent', scopes: ['mcp:read', 'mcp:admin', 'cache:write'] });
        const redeemed = fresh.redeemOneTimeToken(minted.oneTimeToken);
        let replayed = false;
        try { fresh.redeemOneTimeToken(minted.oneTimeToken); } catch { replayed = true; }
        const principal = fresh.verifyAuthorization(`Bearer ${redeemed.sessionToken}`);
        return (
          replayed && principal?.principal === `cold-${i}` && principal.trust === 'untrusted' &&
          principal.scopes.length === 1 && principal.scopes[0] === 'mcp:read' && !principal.scopes.some(s => privileged.has(s))
        );
      },
    },
    {
      // Compiled N-API request/response framing: the echoed payload must come back byte-identical.
      name: 'native_frame_roundtrip',
      async run(variant, i) {
        const payload = { n: i, pad: 'x'.repeat(variant === 'cold' ? 64 * 1024 : 256) };
        const request = JSON.stringify({ protocol: 1, id: `b-${i}`, method: 'bench.echo', params: payload });
        const reply = JSON.parse(await addon.request(fixture.sock, request, 5000)) as { id: string; result: typeof payload };
        return reply.id === `b-${i}` && reply.result.n === i && reply.result.pad === payload.pad;
      },
    },
    {
      // QuickJS code-mode dispatch through ctx.call: warm reuses one realm; cold creates and disposes one.
      name: 'quickjs_realm_dispatch',
      async run(variant, i) {
        const realmId = variant === 'warm' ? 'bench-realm' : `bench-cold-${i}`;
        const res = await codeRuntime.evaluate(
          `const r = await ctx.call("bench.echo", { n: ${i} }); ctx.done({ n: r.echoed + 1 });`,
          { realmId, timeoutMs: 5000 }
        );
        if (variant === 'cold') await codeRuntime.resetRealm(realmId);
        return res.ok === true && (res.output as { n?: number } | undefined)?.n === i + 1;
      },
    },
    {
      // Network callback routing for a stage:'both', failOpen:false rule. Warm samples take the
      // handler path; cold samples take the fault path, which must reply `block`.
      name: 'network_handler_routing',
      async run(variant, i) {
        const callbackId = `cb-bench-${callbackSeq++}`;
        const response = i % 2 === 1;
        const fault = variant === 'cold';
        await triggers.handleStreamMessage({
          protocol: 1,
          type: 'callback',
          callbackId,
          kind: response ? 'net.response' : 'net.request',
          deadlineMs: 5000,
          data: { stage: response ? 'response' : 'request', url: `https://api.acme.test/v1/items/${i}`, method: 'GET', fault },
        });
        const decision = fixture.decisions.get(callbackId);
        fixture.decisions.delete(callbackId);
        const expected = fault ? { action: 'block' } : response ? { action: 'modify', headers: { 'x-dub-bench': '1' } } : { action: 'continue' };
        return JSON.stringify(decision) === JSON.stringify(expected);
      },
    },
    {
      // MCP over loopback HTTP with bearer auth. Warm lists tools as the trusted static bearer;
      // cold sends a batch hiding a forbidden call as an untrusted session and must get 403.
      name: 'mcp_http_gate',
      async run(variant, i) {
        if (variant === 'warm') {
          const res = await fetch(`${http.url}/mcp`, {
            method: 'POST',
            headers: { ...mcpHeaders, authorization: `Bearer ${token}` },
            body: JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/list', params: {} }),
          });
          const text = await res.text();
          return res.status === 200 && text.includes('"tabs_list"');
        }
        const res = await fetch(`${http.url}/mcp/`, {
          method: 'POST',
          headers: { ...mcpHeaders, authorization: warmBearer },
          body: JSON.stringify([
            { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
            { jsonrpc: '2.0', id: i + 2, method: 'tools/call', params: { name: 'plugin_load', arguments: { file: '/tmp/x.ts' } } },
          ]),
        });
        const body = (await res.json()) as { id?: number; error?: { code?: number } };
        return res.status === 403 && body.error?.code === -32003 && body.id === i + 2;
      },
    },
  ];

  const variants: Variant[] = ['warm', 'cold'];
  const samples = new Map<string, number[]>();
  const parity = new Map<string, { checked: number; mismatches: number }>();
  for (const b of benchmarks) {
    for (const v of variants) {
      samples.set(`${b.name}/${v}`, []);
      parity.set(`${b.name}/${v}`, { checked: 0, mismatches: 0 });
    }
  }

  async function sample(b: Benchmark, v: Variant, i: number, record: boolean): Promise<void> {
    const batch = b.batch ?? 1;
    const key = `${b.name}/${v}`;
    const counts = parity.get(key)!;
    const t0 = performance.now();
    let ok = true;
    for (let k = 0; k < batch; k++) ok = (await b.run(v, i * batch + k)) && ok;
    const elapsed = (performance.now() - t0) / batch;
    if (!record) {
      if (!ok) counts.mismatches++; // a wrong answer during warmup still fails the gate
      return;
    }
    samples.get(key)!.push(elapsed);
    counts.checked += batch;
    if (!ok) counts.mismatches++;
  }

  try {
    let index = 0;
    for (const b of benchmarks) for (const v of variants) for (let w = 0; w < warmup; w++) await sample(b, v, index++, false);
    // Interleave: every round visits every benchmark and both variants before repeating.
    for (let round = 0; round < rounds; round++) {
      for (const b of benchmarks) {
        for (const v of round % 2 === 0 ? variants : [...variants].reverse()) {
          for (let k = 0; k < perRound; k++) await sample(b, v, index++, true);
        }
      }
    }
  } finally {
    triggers.close();
    await codeRuntime.close();
    await http.close();
    await fixture.close();
  }

  const rows: Row[] = [];
  for (const b of benchmarks) {
    for (const v of variants) {
      const key = `${b.name}/${v}`;
      const sorted = [...samples.get(key)!].sort((a, c) => a - c);
      const counts = parity.get(key)!;
      const median = percentile(sorted, 50);
      rows.push({
        name: b.name,
        variant: v,
        samples: sorted.length,
        checked: counts.checked,
        mismatches: counts.mismatches,
        minMs: sorted[0] ?? 0,
        medianMs: median,
        p95Ms: percentile(sorted, 95),
        p99Ms: percentile(sorted, 99),
        iqrMs: percentile(sorted, 75) - percentile(sorted, 25),
        opsPerSec: median > 0 ? 1000 / median : 0,
      });
    }
  }

  const fmt = (ms: number) => (ms < 0.01 ? ms.toFixed(5) : ms.toFixed(3));
  const out = (line: string) => process.stdout.write(`${line}\n`);
  out(`dub benchmarks (mode=${smoke ? 'smoke' : 'full'}, rounds=${rounds}, samples/round=${perRound}, warmup=${warmup}, interleaved warm/cold)`);
  out(`node ${process.version} ${process.platform}-${process.arch}, ${cpus().length} cpus`);
  out('-'.repeat(118));
  out(`${'benchmark'.padEnd(26)} ${'variant'.padEnd(5)} ${'samples'.padStart(7)} ${'min ms'.padStart(9)} ${'median ms'.padStart(10)} ${'p95 ms'.padStart(9)} ${'p99 ms'.padStart(9)} ${'IQR ms'.padStart(9)} ${'ops/sec'.padStart(11)} ${'parity'.padStart(13)}`);
  out('-'.repeat(118));
  for (const r of rows) {
    out(
      `${r.name.padEnd(26)} ${r.variant.padEnd(5)} ${String(r.samples).padStart(7)} ${fmt(r.minMs).padStart(9)} ${fmt(r.medianMs).padStart(10)} ${fmt(r.p95Ms).padStart(9)} ${fmt(r.p99Ms).padStart(9)} ${fmt(r.iqrMs).padStart(9)} ${Math.round(r.opsPerSec).toString().padStart(11)} ${`${r.checked - r.mismatches}/${r.checked}`.padStart(13)}`
    );
  }
  const checked = rows.reduce((n, r) => n + r.checked, 0);
  const mismatches = rows.reduce((n, r) => n + r.mismatches, 0);
  const unchecked = rows.filter(r => r.checked === 0).map(r => `${r.name}/${r.variant}`);
  out('-'.repeat(118));
  out(`parity gate: ${checked} results checked, ${mismatches} mismatches, tolerance 0 -> ${mismatches === 0 && unchecked.length === 0 ? 'PASS' : 'FAIL'}`);
  if (unchecked.length > 0) out(`parity gate: no results were checked for ${unchecked.join(', ')}`);

  if (jsonPath) {
    await writeFile(jsonPath, `${JSON.stringify({ mode: smoke ? 'smoke' : 'full', node: process.version, platform: `${process.platform}-${process.arch}`, cpus: cpus().length, rounds, perRound, warmup, checked, mismatches, rows }, null, 2)}\n`);
  }
  if (mismatches > 0 || unchecked.length > 0) process.exitCode = 1;
}

await main();
