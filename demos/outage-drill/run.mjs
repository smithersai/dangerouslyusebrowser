#!/usr/bin/env node
/**
 * Runs the payment outage drill end to end over MCP, the way an agent would.
 *
 *   node demos/outage-drill/run.mjs                             # protocol stand-in, no browser needed
 *   DUB_BROWSER=/path/to/chrome node demos/outage-drill/run.mjs # the compiled Dub fork
 */
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DubRuntime, createCommands, launch, listen } from 'dangerouslyusebrowser';
import { startShop } from './shop.mjs';
import { startStandIn } from './stand-in.mjs';

const PLUGIN = fileURLToPath(new URL('./outage-drill.plugin.ts', import.meta.url));

/** Starts Dub, its MCP server and one connected client. `close` undoes whatever was started. */
export async function openDub(browser) {
  const undo = [];
  const close = async () => { while (undo.length) await undo.pop()(); };
  try {
    const dir = await mkdtemp(join(tmpdir(), 'dub-drill-'));
    undo.push(() => rm(dir, { recursive: true, force: true }));
    const socket = join(dir, 'dub.sock');
    if (!browser) {
      const standIn = await startStandIn(socket);
      undo.push(() => standIn.close());
    }
    const session = await launch(browser
      ? { browser, socket, profile: join(dir, 'profile'), headless: process.env.DUB_HEADLESS !== '0' }
      : { socket, connect: true });
    undo.push(() => session.close());
    const runtime = new DubRuntime(session.browser);
    undo.push(() => runtime.close());
    const http = await listen(createCommands(session.browser, session.info, runtime).fetch, { port: 0, health: () => session.health() });
    undo.push(() => http.close());
    const client = new Client({ name: 'dub-outage-drill', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${http.url}/mcp`)));
    undo.push(() => client.close());

    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content.map(part => part.text ?? '').join('');
      if (result.isError) throw new Error(`${name} failed: ${text}`);
      return JSON.parse(text);
    };
    return { runtime, call, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** One drill: start the scenario, place the order in the page, read the report. */
export async function drill({ call, tab, scenario, order, client = {} }) {
  await call('tools_call', { tab, name: 'outage.start', input: JSON.stringify({ scenario }) });
  const page = await call('evaluate', { tab, expression: `placeOrder(${JSON.stringify(order)}, ${JSON.stringify(client)})` });
  const report = await call('tools_call', { tab, name: 'outage.report' });
  return { page, report };
}

function print(title, { page, report }) {
  console.log(`\n${title}`);
  console.log(`  page      ${page.paid ? 'paid' : `not paid (${page.error})`} after ${page.attempts} attempt${page.attempts === 1 ? '' : 's'}`);
  for (const order of report.orders) {
    console.log(`  provider  answered ${order.answers.join(', ')} | keys ${order.keys} | charges ${order.charges}`);
  }
  console.log(`  verdict   ${report.verdict.toUpperCase()}`);
  for (const problem of report.problems) console.log(`  fix       ${problem}`);
}

async function main() {
  const browser = process.env.DUB_BROWSER;
  const shop = await startShop();
  let dub;
  try {
    dub = await openDub(browser);
    const { call } = dub;
    console.log(`Dub outage drill in ${browser ? 'the compiled fork' : 'the protocol stand-in (set DUB_BROWSER to use the compiled fork)'}`);

    await call('plugin_load', { file: PLUGIN });
    const { id: tab } = await call('tabs_open', { url: `${shop.url}/checkout`, waitUntil: 'load' });
    const order = { order_id: 'FH-20418', amount_minor: 4990, currency: 'EUR', payment_method: 'pm_synthetic_card' };

    const before = await drill({ call, tab, scenario: 'lost-response', order, client: { keyPer: 'attempt' } });
    print('1. Release 41: a new Idempotency-Key for every attempt', before);
    assert.equal(before.page.paid, true);
    assert.equal(before.report.verdict, 'fail');

    const after = await drill({ call, tab, scenario: 'lost-response', order, client: { keyPer: 'order' } });
    print('2. Release 42: one key per order', after);
    assert.equal(after.page.paid, true);
    assert.equal(after.report.verdict, 'pass');

    const malformed = await drill({ call, tab, scenario: 'lost-response', order: { ...order, amount_minor: '49.90' } });
    print('3. An order the drill cannot score is blocked, not forwarded', malformed);
    assert.equal(malformed.report.verdict, 'fail');
    assert.equal(shop.charges.length, 0, 'a charge reached the shop while the plugin was loaded');
    console.log('\nCharges that reached the shop during the drill: 0');

    await call('plugin_unload', { name: 'outage-drill' });
    await call('evaluate', { tab, expression: `placeOrder(${JSON.stringify(order)})` });
    assert.equal(shop.charges.length, 1, 'traffic did not return to the shop after plugin_unload');
    console.log('Charges that reached the shop after plugin_unload: 1');
  } finally {
    await dub?.close();
    await shop.close();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
