#!/usr/bin/env node
/**
 * Reproducible microbenchmark suite for Dub (`smithersai/dangerouslyusebrowser`).
 *
 * Measures three hot paths with warmup and sorted latency percentiles (p50/p95/p99, ops/sec):
 *   1. QuickJS realm dispatch (`SmithersCodeRuntime.evaluate` + `ctx.call` flow bridge)
 *   2. Network handler routing (`TriggerEngine.handleStreamMessage` with `stage: 'both'` + `failOpen: false`)
 *   3. MCP JSON-RPC HTTP framing latency (`listen` + `createCommands` over loopback HTTP + bearer auth)
 *
 * Usage:
 *   npm run bench
 *   npm run bench -- --smoke
 */
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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
} from '../dist/index.js';

interface BenchStats {
  name: string;
  ops: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  opsPerSec: number;
}

function percentile(sorted: readonly number[], pct: number): number {
  const idx = Math.min(sorted.length - 1, Math.round((pct / 100) * (sorted.length - 1)));
  return sorted[idx] ?? 0;
}

async function runBench(
  name: string,
  warmup: number,
  iterations: number,
  fn: (i: number) => Promise<void>
): Promise<BenchStats> {
  for (let i = 0; i < warmup; i++) {
    await fn(i);
  }
  const samples: number[] = new Array(iterations);
  const totalStart = performance.now();
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn(i);
    samples[i] = performance.now() - t0;
  }
  const totalMs = performance.now() - totalStart;
  samples.sort((a, b) => a - b);
  const meanMs = totalMs / iterations;
  return {
    name,
    ops: iterations,
    meanMs,
    p50Ms: percentile(samples, 50),
    p95Ms: percentile(samples, 95),
    p99Ms: percentile(samples, 99),
    opsPerSec: totalMs > 0 ? (iterations / totalMs) * 1000 : 0,
  };
}

function frame(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([len, body]);
}

async function startFixtureSocket() {
  const dir = await mkdtemp(join(tmpdir(), 'dub-bench-'));
  const sock = join(dir, 'browser.sock');
  const rules = new Map<string, unknown>();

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
        if (msg.method === 'browser.info') {
          reply({
            product: 'Dub',
            protocol: 1,
            chromium: '157.0.8082.0',
            revision: 'bench',
            profile: '/tmp/dub-bench',
            methods: ['browser.info', 'tabs.list', 'net.set', 'callback.respond', 'events.subscribe'],
          });
        } else if (msg.method === 'net.set') {
          const id = String(msg.params?.id ?? `rule-${rules.size + 1}`);
          rules.set(id, msg.params);
          reply({ id, version: rules.size, rule: msg.params });
        } else if (msg.method === 'callback.respond') {
          reply({ ok: true, callbackId: msg.params?.callbackId });
        } else {
          reply({ ok: true });
        }
        conn.end();
      }
    });
  });

  server.listen(sock);
  await once(server, 'listening');
  return {
    sock,
    async close() {
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function main() {
  const smoke = process.argv.includes('--smoke');
  const fixture = await startFixtureSocket();
  const browser = new Browser(new NativeBridge(fixture.sock, 5000));
  const jev = new JevClient();
  const agent = new AgentBridge();
  const codeRuntime = new SmithersCodeRuntime(browser, jev, agent);
  const triggers = new TriggerEngine(browser, codeRuntime, jev, agent);

  codeRuntime.registerFlow({
    name: 'bench.echo',
    description: 'Fast deterministic echo flow for QuickJS dispatch benchmarking',
    handler: async input => ({ echoed: input.n ?? 0 }),
  });

  const ruleId = await triggers.registerDirectCallback({
    kind: 'net.request',
    match: 'https://api.acme.test/*',
    stage: 'both',
    failOpen: false,
    handler: async payload =>
      payload.stage === 'response'
        ? { action: 'modify', headers: { 'x-dub-bench': '1' } }
        : { action: 'continue' },
  });

  const token = 'dub-bench-token-0123456789abcdef';
  const authority = new TokenAuthority({ staticToken: token });
  const cli = createCommands(browser, { methods: ['browser.info', 'tabs.list'] });
  const http = await listen(cli.fetch, { host: '127.0.0.1', port: 0, authority });

  try {
    const qjsIters = smoke ? 12 : 60;
    const netIters = smoke ? 40 : 250;
    const mcpIters = smoke ? 25 : 150;

    const results: BenchStats[] = [];

    // 1. QuickJS realm dispatch (persistent realm + ctx.call flow invocation)
    results.push(
      await runBench('quickjs_realm_dispatch', smoke ? 3 : 10, qjsIters, async i => {
        const res = await codeRuntime.evaluate(
          `const r = await ctx.call("bench.echo", { n: ${i} }); ctx.done({ n: r.echoed + 1 });`,
          { realmId: 'bench-realm', timeoutMs: 5000 }
        );
        if (!res.ok) throw new Error(`QuickJS bench failed: ${res.error?.message}`);
      })
    );

    // 2. Network handler routing (stage: 'both' request + response dispatch)
    results.push(
      await runBench('network_handler_routing', smoke ? 5 : 25, netIters, async i => {
        const kind = i % 2 === 0 ? 'net.request' : 'net.response';
        await triggers.handleStreamMessage({
          type: 'callback',
          callbackId: `cb-bench-${i}`,
          kind,
          deadlineMs: 5000,
          data: {
            stage: kind === 'net.response' ? 'response' : 'request',
            ruleId: `dub-cb-${ruleId}`,
            url: `https://api.acme.test/v1/items/${i}`,
            method: 'GET',
            status: kind === 'net.response' ? 200 : 0,
            body: '{"ok":true}',
          },
        });
      })
    );

    // 3. MCP JSON-RPC HTTP framing latency over loopback + Bearer verification
    const mcpHeaders = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    results.push(
      await runBench('mcp_jsonrpc_framing', smoke ? 5 : 20, mcpIters, async i => {
        const res = await fetch(`${http.url}/mcp`, {
          method: 'POST',
          headers: mcpHeaders,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: i + 1,
            method: 'tools/list',
            params: {},
          }),
        });
        await res.text();
        if (res.status !== 200) throw new Error(`Unexpected MCP HTTP status ${res.status}`);
      })
    );

    process.stdout.write(`dub benchmarks (mode=${smoke ? 'smoke' : 'full'})\n`);
    process.stdout.write(`${'-'.repeat(92)}\n`);
    process.stdout.write(
      `${'benchmark'.padEnd(28)} ${'ops'.padStart(6)} ${'mean ms'.padStart(10)} ${'p50 ms'.padStart(10)} ${'p95 ms'.padStart(10)} ${'p99 ms'.padStart(10)} ${'ops/sec'.padStart(12)}\n`
    );
    process.stdout.write(`${'-'.repeat(92)}\n`);
    for (const r of results) {
      process.stdout.write(
        `${r.name.padEnd(28)} ${String(r.ops).padStart(6)} ${r.meanMs.toFixed(3).padStart(10)} ${r.p50Ms.toFixed(3).padStart(10)} ${r.p95Ms.toFixed(3).padStart(10)} ${r.p99Ms.toFixed(3).padStart(10)} ${Math.round(r.opsPerSec).toString().padStart(12)}\n`
      );
    }
  } finally {
    triggers.close();
    await codeRuntime.close();
    await http.close();
    await fixture.close();
  }
}

await main();
