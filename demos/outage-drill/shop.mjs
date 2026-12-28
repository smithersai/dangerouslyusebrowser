/** A synthetic shop on loopback. `charges` records every request that reaches its real charge route. */
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const PAGE = '<!doctype html><meta charset="utf-8"><title>Fernhill Ceramics checkout</title><script src="/checkout.js"></script>';

export async function startShop() {
  const script = await readFile(new URL('./checkout.js', import.meta.url), 'utf8');
  const charges = [];
  const server = createServer(async (req, res) => {
    const route = `${req.method} ${req.url}`;
    if (route === 'POST /api/payments/charges') {
      let body = '';
      for await (const chunk of req) body += chunk;
      charges.push(body);
      res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ id: `ch_shop_${charges.length}` }));
    } else if (route === 'GET /checkout') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    } else if (route === 'GET /checkout.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(script);
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    charges,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
