import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { drill, openDub } from '../demos/outage-drill/run.mjs';
import { startShop } from '../demos/outage-drill/shop.mjs';

// These run the drill against its protocol stand-in. They prove the plugin and the host side of
// Dub, not Chromium: `DUB_BROWSER=... node demos/outage-drill/run.mjs` is the real-browser check.
const execFile = promisify(execFileCb);
const demo = fileURLToPath(new URL('../demos/outage-drill/', import.meta.url));
const order = { order_id: 'FH-20418', amount_minor: 4990, currency: 'EUR' };

async function openCheckout(t) {
  const shop = await startShop();
  t.after(() => shop.close());
  const dub = await openDub();
  t.after(() => dub.close());
  const { id: tab } = await dub.call('tabs_open', { url: `${shop.url}/checkout`, waitUntil: 'load' });
  return { shop, tab, ...dub };
}

test('outage drill demo prints exactly the output its README documents', async () => {
  const documented = readFileSync(`${demo}README.md`, 'utf8').match(/```text\n([\s\S]*?)```/)[1];
  const { stdout } = await execFile(process.execPath, [`${demo}run.mjs`], { env: { ...process.env, DUB_BROWSER: '' } });
  assert.equal(stdout.replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:PORT'), documented);
});

test('outage drill scores abandoned charges, blackouts, keys shared by two orders, and unknown scenarios', async t => {
  const { shop, tab, call } = await openCheckout(t);
  await call('plugin_load', { file: `${demo}outage-drill.plugin.ts` });

  const idle = await call('tools_call', { tab, name: 'outage.report' });
  assert.equal(idle.verdict, 'fail');
  assert.match(idle.problems[0], /No charge request matched/);

  const abandoned = await drill({ call, tab, scenario: 'lost-response', order, client: { maxAttempts: 1 } });
  assert.deepEqual(abandoned.page, { paid: false, attempts: 1, error: 'HTTP 504' });
  assert.match(abandoned.report.problems[0], /was charged but the page last saw HTTP 504/);

  const blackout = await drill({ call, tab, scenario: 'blackout', order, client: { maxAttempts: 2 } });
  assert.equal(blackout.report.verdict, 'pass');
  assert.deepEqual(blackout.report.orders, [{ order: 'FH-20418', answers: [503, 503], keys: 1, charges: 0 }]);

  await call('tools_call', { tab, name: 'outage.start', input: '{"scenario":"lost-response"}' });
  const send = id => `fetch('/api/payments/charges', { method: 'POST', headers: { 'Idempotency-Key': 'cart-7' },
    body: '${JSON.stringify({ ...order, order_id: id })}' }).then(r => r.status, e => e.message)`;
  assert.equal(await call('evaluate', { tab, expression: send('FH-1') }), 504);
  assert.equal(await call('evaluate', { tab, expression: send('FH-2') }), 'Failed to fetch');
  const shared = await call('tools_call', { tab, name: 'outage.report' });
  assert.ok(shared.problems.some(problem => problem.includes('FH-2 reused the Idempotency-Key of FH-1')), JSON.stringify(shared));

  await assert.rejects(
    call('tools_call', { tab, name: 'outage.start', input: '{"scenario":"brownout"}' }),
    /Unknown scenario "brownout"\. Use one of: lost-response, blackout/
  );
  assert.equal(shop.charges.length, 0);
});

test('a net.handle callback that throws forwards the charge by default and blocks it with failOpen: false', async t => {
  const { shop, tab, call, runtime } = await openCheckout(t);
  const chargesReachingShop = async options => {
    const before = shop.charges.length;
    await runtime.plugins.load({
      name: 'broken-mock',
      setup: async dub => { await dub.net.handle('*/api/payments/charges', () => { throw new Error('bug in the mock'); }, options); },
    });
    await call('evaluate', { tab, expression: `placeOrder(${JSON.stringify(order)})` });
    return shop.charges.length - before;
  };
  assert.equal(await chargesReachingShop({}), 1);
  assert.equal(await chargesReachingShop({ failOpen: false }), 0);
});
