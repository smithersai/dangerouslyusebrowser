// Runs the real `dub serve` inside a real zmux pane and drives both the way an agent does: `zmux mcp`
// over stdio and Dub's /mcp over HTTP. Opt-in, because it needs zmux binaries. See docs/zmux.md.
import assert from 'node:assert/strict';
import { execFile as execFileCb, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const execFile = promisify(execFileCb);
const { ZMUX_BIN_DIR, ZMUX_OLD_DAEMON } = process.env;
const DUB = fileURLToPath(new URL('../../bin/dub.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../fixtures/wire-browser.mjs', import.meta.url));
// Wider than any line Dub prints, so the rendered screen holds each line in one row.
const WIDE = 1000;

const quote = text => `'${String(text).replaceAll("'", `'\\''`)}'`;

async function eventually(check, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return await check(); }
    catch (error) { if (Date.now() > deadline) throw error; }
    await delay(50);
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** One zmuxd on a private socket. The work directory stays behind so a failed run can be read. */
async function seam(t, daemonPath) {
  assert.ok(ZMUX_BIN_DIR, 'ZMUX_BIN_DIR must name the directory holding zmux and zmuxd');
  const work = await mkdtemp(join(tmpdir(), 'dub-zmux-'));
  const env = { PATH: process.env.PATH, HOME: work };
  const zmuxSocket = join(work, 'z.sock');
  const browser = join(work, 'browser');
  await writeFile(browser, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(FIXTURE)} "$@"\n`, { mode: 0o755 });

  const daemon = spawn(daemonPath ?? join(ZMUX_BIN_DIR, 'zmuxd'), ['--socket', zmuxSocket, '--idle-seconds', '0'], { env, stdio: 'ignore' });
  const logs = [];
  t.after(async () => {
    daemon.kill('SIGTERM');
    if (daemon.exitCode === null && daemon.signalCode === null) await new Promise(done => daemon.once('exit', done));
    for (const pid of logs.map(log => log.pid()).filter(pid => pid && alive(pid))) process.kill(pid, 'SIGKILL');
  });
  const cli = (...args) => execFile(join(ZMUX_BIN_DIR, 'zmux'), ['--socket', zmuxSocket, '--no-spawn', ...args], { env });
  await eventually(() => cli('ls'));

  return {
    work,
    cli,
    /** Opens an MCP connection to zmux and returns a caller that rejects on a tool error. */
    async agent() {
      const client = new Client({ name: 'dub-interop', version: '1.0.0' });
      await client.connect(new StdioClientTransport({
        command: join(ZMUX_BIN_DIR, 'zmux'), args: ['--socket', zmuxSocket, '--no-spawn', 'mcp'], env,
      }));
      t.after(() => client.close());
      const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
        return JSON.parse(result.content[0].text);
      };
      return { call, close: () => client.close() };
    },
    browserLog(name) {
      const path = join(work, `${name}.log`);
      const lines = () => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []);
      const log = { path, events: () => lines().slice(1), pid: () => Number(lines()[0]?.replace('start ', '')) };
      logs.push(log);
      return log;
    },
    /** `exec` makes Dub the pane leader, so the pane's exit status is Dub's own. */
    serve({ args = [], env: extra = {}, log } = {}) {
      const assignments = Object.entries({ ...extra, ...(log ? { DUB_FIXTURE_LOG: log.path } : {}) }).map(([k, v]) => `${k}=${quote(v)}`);
      const argv = [
        process.execPath, DUB, 'serve', '--format', 'json', '--port', '0', '--browser', browser, '--socket', join(work, 'dub.sock'),
        '--profile', join(work, 'profile'), '--print-one-time-token', '--sandbox-id', 'zmux', '--token-role', 'agent', ...args,
      ];
      return [...assignments, 'exec', ...argv.map(quote)].join(' ');
    },
    browser,
  };
}

/** Reads Dub's startup record from the screen. It is one JSON document, so a partial read cannot parse. */
const startup = (zmux, target) =>
  eventually(async () => JSON.parse((await zmux.call('zmux_read_screen', { target, scrollback: 1000 })).text));

async function exchange(record, token = record.oneTimeAuth.token) {
  const response = await fetch(record.exchangeEndpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
  });
  return { status: response.status, body: await response.json() };
}

async function connectDub(t, record, sessionToken) {
  const client = new Client({ name: 'dub-interop', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(record.endpoint), {
    requestInit: { headers: { authorization: `Bearer ${sessionToken}` } },
  }));
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  return { client, call };
}

/** The whole happy path. Returns only what must not change from run to run. */
async function session(t) {
  const host = await seam(t);
  const log = host.browserLog('browser');
  let zmux = await host.agent();
  const { paneId } = await zmux.call('zmux_create_session', { command: host.serve({ log }), rows: 60, cols: WIDE });
  const record = await startup(zmux, paneId);
  assert.equal(record.socket, join(host.work, 'dub.sock'));

  const redeemed = await exchange(record);
  assert.equal(redeemed.status, 200);
  const dub = await connectDub(t, record, redeemed.body.sessionToken);
  const tools = (await dub.client.listTools()).tools.map(tool => tool.name).sort();
  const opened = await dub.call('tabs_open', { url: 'https://example.test/' });

  // The agent's terminal client goes away. zmux keeps the pane, so Dub and its tabs must survive.
  await zmux.close();
  zmux = await host.agent();
  const [pane] = await zmux.call('zmux_list_sessions');
  assert.equal(pane.paneId, paneId);
  assert.equal(pane.state, 'running');
  const { tabs } = await dub.call('tabs_list');

  await zmux.call('zmux_signal', { target: paneId, signal: 'INT' });
  const { reason, exitCode, signal } = await zmux.call('zmux_wait', { target: paneId, exit: true, timeoutMs: 15000 });
  assert.equal(existsSync(record.socket), false, 'the control socket must be gone after a clean stop');
  const { product, protocol, methods } = record.browser;
  const { principal, role, trust, scopes } = redeemed.body.principal;
  return {
    browser: { product, protocol, methods }, principal: { principal, role, trust, scopes },
    tools, opened, tabs, exit: { reason, exitCode, signal }, browserLog: log.events(),
  };
}

test('an agent hosts dub serve in a zmux pane and drives both over MCP, the same way twice', async t => {
  const first = await session(t);
  assert.deepEqual(first.exit, { reason: 'exit', exitCode: 0, signal: null });
  assert.deepEqual(first.browserLog, ['signal SIGINT', 'exit']);
  assert.deepEqual(first.principal, { principal: 'sandbox:zmux', role: 'agent', trust: 'untrusted', scopes: ['mcp:read', 'cache:read'] });
  assert.ok(first.tools.includes('tabs_open') && !first.tools.includes('page_snapshot'), 'tools follow the browser handshake');
  assert.deepEqual(first.tabs.map(tab => tab.url), ['about:blank', 'https://example.test/']);
  assert.deepEqual(await session(t), first);
  t.diagnostic(`transcript sha256 ${createHash('sha256').update(JSON.stringify(first)).digest('hex')}`);
});

test('a soft-wrapped screen and a damaged or reused token are rejected', async t => {
  const host = await seam(t);
  const zmux = await host.agent();
  // No cols: zmux's default 80 columns split Dub's longer lines, and `text` joins rows with "\n".
  const { paneId } = await zmux.call('zmux_create_session', { command: host.serve({ log: host.browserLog('browser') }) });
  const record = await eventually(async () => JSON.parse((await host.cli('capture', paneId, '--lines', '1000')).stdout));
  const screen = await zmux.call('zmux_read_screen', { target: paneId, scrollback: 1000 });
  assert.equal(screen.cols, 80);
  assert.throws(() => JSON.parse(screen.text), SyntaxError);

  const damaged = await exchange(record, record.oneTimeAuth.token.slice(0, 40));
  assert.deepEqual([damaged.status, damaged.body.error.code], [401, 'OTT_INVALID']);
  assert.equal((await exchange(record)).status, 200, 'a damaged token must not burn the real one');
  const replayed = await exchange(record);
  assert.deepEqual([replayed.status, replayed.body.error.code], [409, 'OTT_ALREADY_USED']);
});

test('a failed start and a browser with a newer wire protocol show up as the pane exit status', async t => {
  const host = await seam(t);
  const zmux = await host.agent();
  const failure = async command => {
    const { paneId } = await zmux.call('zmux_create_session', { command, cols: WIDE });
    const { exitCode, signal } = await zmux.call('zmux_wait', { target: paneId, exit: true, timeoutMs: 15000 });
    assert.deepEqual([exitCode, signal], [1, null]);
    return (await startup(zmux, paneId)).message;
  };
  assert.match(await failure(host.serve({ args: ['--browser', join(host.work, 'missing')] })), /ENOENT.*missing/);

  const log = host.browserLog('newer');
  const socket = join(host.work, 'newer.sock');
  await zmux.call('zmux_create_session', {
    command: `DUB_FIXTURE_PROTOCOL=2 DUB_FIXTURE_LOG=${quote(log.path)} exec ${quote(host.browser)} --dub-socket=${quote(socket)}`,
  });
  await eventually(() => assert.ok(log.pid()));
  const [issue] = JSON.parse(await failure(host.serve({ args: ['--connect', '--socket', socket] })));
  assert.deepEqual([issue.path, issue.values], [['protocol'], [1]]);
});

test('terminating the pane leaves no browser behind and frees the control socket', async t => {
  const host = await seam(t);
  const zmux = await host.agent();
  const log = host.browserLog('browser');
  // zmux_terminate hangs up the pane. A browser that does not act on SIGHUP needs Dub to stop it.
  const { paneId } = await zmux.call('zmux_create_session', { command: host.serve({ log, env: { DUB_FIXTURE_HANGUP: 'ignore' } }), cols: WIDE });
  await startup(zmux, paneId);
  await zmux.call('zmux_terminate', { target: paneId });
  await eventually(() => assert.equal(alive(log.pid()), false, 'the browser outlived its Dub session'), 5000);

  const next = await zmux.call('zmux_create_session', { command: host.serve({ log: host.browserLog('next') }), cols: WIDE });
  assert.equal((await startup(zmux, next.paneId)).browser?.product, 'Dub');
});

test('a zmux v0.4.0 daemon rejects newer tools, and the same Dub session still works', { skip: !ZMUX_OLD_DAEMON && 'ZMUX_OLD_DAEMON is not set' }, async t => {
  // zmuxd outlives CLI upgrades, so a new `zmux mcp` can meet an old daemon.
  const host = await seam(t, ZMUX_OLD_DAEMON);
  const zmux = await host.agent();
  const log = host.browserLog('browser');
  const { paneId } = await zmux.call('zmux_create_session', { command: host.serve({ log }), cols: WIDE });
  await assert.rejects(zmux.call('zmux_wait', { target: paneId, exit: true }), /MethodNotFound/);
  await assert.rejects(zmux.call('zmux_signal', { target: paneId, signal: 'INT' }), /MethodNotFound/);

  const record = await startup(zmux, paneId);
  const redeemed = await exchange(record);
  const dub = await connectDub(t, record, redeemed.body.sessionToken);
  assert.equal((await dub.call('status')).product, 'Dub');

  await zmux.call('zmux_send_key', { target: paneId, key: 'C-c' });
  await eventually(async () => {
    const [pane] = await zmux.call('zmux_list_sessions');
    assert.deepEqual([pane.state, pane.exitCode], ['terminated', 0]);
  });
  assert.deepEqual(log.events(), ['signal SIGINT', 'exit']);
});
