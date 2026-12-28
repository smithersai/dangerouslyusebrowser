/**
 * Stand-in for the browser end of Dub's socket, so the drill runs without a compiled fork.
 *
 * It speaks Dub's framed protocol for the calls the drill makes, runs the page's one script in a
 * node:vm context, and applies `callback` network rules to that page's fetch(). It is not a browser:
 * no rendering, workers, cache or CORS. A pass here proves the plugin and the host side of Dub,
 * not Chromium. Set DUB_BROWSER to run the same drill in the real fork.
 */
import { once } from 'node:events';
import { createServer } from 'node:net';
import vm from 'node:vm';

function encodeFrame(message) {
  const body = Buffer.from(JSON.stringify({ protocol: 1, ...message }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

/** Resolves with the body of the one frame a client sends per connection. */
function readFrame(connection) {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    connection.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      const end = data.length < 4 ? Infinity : 4 + data.readUInt32BE(0);
      if (data.length >= end) resolve(data.subarray(4, end).toString('utf8'));
    });
    connection.on('close', () => reject(new Error('connection closed before a whole frame arrived')));
  });
}

/** Same matching as Dub's interceptor: `*` is a wildcard, a pattern without one is a substring. */
function matches(rule, request) {
  if (rule.methods?.length && !rule.methods.includes(request.method)) return false;
  if (!rule.match.includes('*')) return request.url.includes(rule.match);
  const pattern = rule.match.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${pattern}$`).test(request.url);
}

export async function startStandIn(socket) {
  const rules = new Map();
  const tabs = new Map();
  const pending = new Map();
  let subscriber;
  let callbacks = 0;

  /** Ask Dub what to do with a request. A missing answer follows the rule's failOpen flag, as in the fork. */
  async function decide(rule, request) {
    const callbackId = `cb-${++callbacks}`;
    const body = await request.clone().text();
    const decision = new Promise(resolve => pending.set(callbackId, resolve));
    const timer = setTimeout(() => pending.get(callbackId)?.({ action: rule.failOpen === false ? 'block' : 'continue' }), rule.timeoutMs);
    subscriber.write(encodeFrame({
      type: 'callback',
      callbackId,
      kind: 'net.request',
      deadlineMs: rule.timeoutMs,
      data: {
        stage: 'request', ruleId: rule.id, url: request.url, method: request.method, status: 0,
        requestHeaders: Object.fromEntries(request.headers), responseHeaders: {}, body, bodyTruncated: false,
      },
    }));
    try {
      return await decision;
    } finally {
      clearTimeout(timer);
      pending.delete(callbackId);
    }
  }

  async function pageFetch(request) {
    const rule = [...rules.values()].find(candidate => matches(candidate, request));
    const decision = rule ? await decide(rule, request) : { action: 'continue' };
    if (decision.action === 'continue') return fetch(request);
    if (decision.action === 'mock') return new Response(decision.body, { status: decision.status, headers: decision.headers });
    if (decision.action === 'block') throw new TypeError('Failed to fetch');
    throw new Error(`The stand-in does not implement the "${decision.action}" decision`);
  }

  async function openPage(url) {
    const html = await (await fetch(url)).text();
    const page = vm.createContext({ crypto, setTimeout, fetch: (input, init) => pageFetch(new Request(new URL(input, url), init)) });
    page.window = page;
    for (const [, src] of html.matchAll(/<script src="([^"]+)">/g)) {
      vm.runInContext(await (await fetch(new URL(src, url))).text(), page, { filename: src });
    }
    return { page, info: { id: tabs.size + 1, url, title: /<title>(.*?)<\/title>/.exec(html)?.[1] ?? '', active: true, loading: false } };
  }

  const methods = {
    'browser.info': () => ({
      product: 'Dub', protocol: 1, chromium: 'none', revision: 'stand-in', profile: 'none',
      methods: [...Object.keys(methods), 'events.subscribe'],
    }),
    'tabs.list': () => ({ tabs: [...tabs.values()].map(tab => tab.info) }),
    'tabs.open': async ({ url }) => {
      const tab = await openPage(url);
      tabs.set(tab.info.id, tab);
      return tab.info;
    },
    'page.evaluate': ({ tab, expression }) => vm.runInContext(expression, tabs.get(tab).page),
    'tools.call': ({ name }) => { throw new Error(`No tool named "${name}"`); },
    'net.set': rule => {
      if (rule.action !== 'callback' || rule.stage !== 'request' || rule.regex) {
        throw new Error('The stand-in implements only request-stage callback rules with a wildcard match');
      }
      rules.set(rule.id, rule);
      return { id: rule.id, version: rules.size, rule };
    },
    'net.remove': ({ id }) => ({ id, removed: rules.delete(id) }),
    'callback.respond': ({ callbackId, decision }) => {
      pending.get(callbackId)?.(decision);
      return { ok: true, callbackId };
    },
  };

  const server = createServer(async connection => {
    connection.on('error', () => {});
    let id = '';
    try {
      const request = JSON.parse(await readFrame(connection));
      id = request.id;
      if (request.method === 'events.subscribe') {
        subscriber = connection;
        connection.write(encodeFrame({ id, result: { subscribed: true, streamId: 'stand-in' } }));
        return;
      }
      if (!Object.hasOwn(methods, request.method)) throw new Error(`The stand-in does not implement ${request.method}`);
      connection.end(encodeFrame({ id, result: (await methods[request.method](request.params)) ?? null }));
    } catch (error) {
      connection.end(encodeFrame({ id, error: { code: 'STAND_IN', message: error.message } }));
    }
  });
  server.listen(socket);
  await once(server, 'listening');
  return {
    async close() {
      subscriber?.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
