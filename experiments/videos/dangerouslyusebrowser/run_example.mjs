// Runs the example shown in the product and engineering videos and writes a receipt.
//
//   DUB_TREE=/path/to/built/checkout node run_example.mjs <empty-work-dir> <receipt.json>
//
// Real: the dub CLI, HTTP listener, token authority, MCP server, typed commands and N-API addon.
// Stand-in: a small AF_UNIX protocol fixture answers in place of the Chromium fork, so this
// proves what reaches the browser socket, not what a page does with it.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const [workDir, receiptPath] = process.argv.slice(2);
if (!process.env.DUB_TREE || !workDir || !receiptPath) throw new Error('See the usage line at the top of this file');
const tree = resolve(process.env.DUB_TREE);
const from = createRequire(join(tree, 'package.json'));
const load = path => import(pathToFileURL(path).href);
const { Browser, NativeBridge, createCommands, listen } = await load(join(tree, 'dist/index.js'));
const { Client } = await load(from.resolve('@modelcontextprotocol/sdk/client/index.js'));
const { StreamableHTTPClientTransport } = await load(from.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js'));

const frames = [];
const fixture = createServer(connection => {
  let data = Buffer.alloc(0);
  connection.on('error', () => {});
  connection.on('data', chunk => {
    data = Buffer.concat([data, chunk]);
    if (data.length < 4 || data.length < 4 + data.readUInt32BE(0)) return;
    const body = data.subarray(4);
    const request = JSON.parse(body.toString('utf8'));
    frames.push({ prefixHex: data.subarray(0, 4).toString('hex'), bodyBytes: body.length, request });
    const reply = Buffer.from(JSON.stringify({ protocol: 1, id: request.id, result: { fixture: true, method: request.method } }));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(reply.length);
    connection.end(Buffer.concat([head, reply]));
  });
});
const socket = join(resolve(workDir), 'fixture.sock');
fixture.listen(socket);
await once(fixture, 'listening');

const browser = new Browser(new NativeBridge(socket));
const ownerToken = randomBytes(24).toString('hex');
const server = await listen(createCommands(browser).fetch, { port: 0, token: ownerToken });

// 1. The owner mints with the shipped CLI; 2. the agent redeems with the shipped CLI.
const dub = async (args, env) => {
  const { stdout } = await promisify(execFile)(process.execPath, [join(tree, 'bin/dub.mjs'), ...args, '--url', server.url, '--format', 'json'], {
    env: { PATH: process.env.PATH, HOME: resolve(workDir), ...env },
  });
  return JSON.parse(stdout);
};
const minted = await dub(['auth', 'mint', '--principal', 'agent:reviewer', '--role', 'agent'], { DUB_TOKEN: ownerToken });
assert.equal(minted.trust, 'untrusted');
const session = await dub(['auth', 'exchange'], { DUB_ONE_TIME_TOKEN: minted.oneTimeToken });
assert.equal(session.principal.trust, 'untrusted');

// 3. An allowed tool crosses MCP and N-API and arrives at the browser socket.
const authorization = `Bearer ${session.sessionToken}`;
const client = new Client({ name: 'video-example', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { authorization } } }));
const toolCount = (await client.listTools()).tools.length;
const advance = await client.callTool({ name: 'clock_advance', arguments: { tab: 7, by: '31d' } });
assert.notEqual(advance.isError, true);
const wire = frames.at(-1);
assert.deepEqual(wire.request.params, { tab: 7, milliseconds: 2678400000 });
assert.equal(Number.parseInt(wire.prefixHex, 16), wire.bodyBytes);

// 4. A host-reaching tool is refused before it reaches the socket.
const framesBefore = frames.length;
const blocked = await fetch(`${server.url}/mcp`, {
  method: 'POST',
  headers: { authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'profile_attach', arguments: {} } }),
});
const blockedBody = await blocked.json();
const framesReachingSocket = frames.length - framesBefore;
assert.equal(blocked.status, 403);
assert.equal(framesReachingSocket, 0);

// 5. The one-time token cannot be used again.
const replay = await fetch(`${server.url}/auth/exchange`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ token: minted.oneTimeToken }),
});
const replayBody = await replay.json();
assert.equal(replay.status, 409);
const audit = server.authority.auditLog().map(event => event.action ?? event.type ?? event.event);

// Latency of the same command at two depths. The fixture replies at once: no browser time is included.
const sample = async (count, call) => {
  for (let i = 0; i < 30; i++) await call();
  const times = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    await call();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const at = q => Number(times[Math.floor(q * (count - 1))].toFixed(3));
  return { samples: count, medianMs: at(0.5), p95Ms: at(0.95) };
};
const nativeOnly = await sample(300, () => browser.advance(7, 2678400000));
const fullMcp = await sample(300, () => client.callTool({ name: 'clock_advance', arguments: { tab: 7, by: '31d' } }));

const { id: _id, ...request } = wire.request;
const receipt = {
  ranAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  browser: 'protocol fixture (no Chromium fork)',
  mint: { role: minted.role, trust: minted.trust, scopes: minted.scopes, tokenPrefix: minted.oneTimeToken.slice(0, 8) },
  exchange: { trust: session.principal.trust, scopes: session.principal.scopes, tokenPrefix: session.sessionToken.slice(0, 8) },
  toolCount,
  wire: { prefixHex: wire.prefixHex, bodyBytes: wire.bodyBytes, request },
  blocked: { status: blocked.status, code: blockedBody.error.code, message: blockedBody.error.message, framesReachingSocket },
  replay: { status: replay.status, code: replayBody.error.code },
  audit,
  latency: { nativeOnly, fullMcp },
};
writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
console.log(JSON.stringify(receipt, null, 2));
await client.close();
await server.close();
fixture.close();
