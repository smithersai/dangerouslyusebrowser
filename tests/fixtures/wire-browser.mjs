// Stand-in for the compiled Chromium fork, which has no published binary. It speaks the framed
// protocol of chromium/overlay/chrome/browser/dub/dub_server.cc on --dub-socket and keeps tabs in
// memory. It proves the native bridge and process lifecycle only, never browser behavior.
//
// DUB_FIXTURE_LOG       append one line per lifecycle event
// DUB_FIXTURE_PROTOCOL  protocol number to answer with (default 1), to simulate a newer fork
// DUB_FIXTURE_HANGUP    "ignore" leaves the browser running on SIGHUP, like a hung shutdown
// DUB_FIXTURE_SLOW      milliseconds between a signal and the exit, like a browser saving its profile
import { appendFileSync, lstatSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';

const flag = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const socketPath = flag('dub-socket');
const profile = `${flag('user-data-dir')}/${flag('profile-directory')}`;
const protocol = Number(process.env.DUB_FIXTURE_PROTOCOL ?? 1);
const log = line => process.env.DUB_FIXTURE_LOG && appendFileSync(process.env.DUB_FIXTURE_LOG, `${line}\n`);

const tabs = [{ id: 1, url: 'about:blank', title: '', active: true, loading: false }];
const methods = {
  'browser.info': () => ({
    product: 'Dub', protocol, chromium: '157.0.8082.0', revision: 'wire-fixture', profile,
    instanceId: 'wire-fixture', methods: Object.keys(methods),
  }),
  'tabs.list': () => ({ tabs }),
  'tabs.open': ({ url }) => {
    for (const tab of tabs) tab.active = false;
    const tab = { id: tabs.length + 1, url, title: `Fixture ${tabs.length + 1}`, active: true, loading: false };
    tabs.push(tab);
    return tab;
  },
};

function answer(request) {
  const method = Object.hasOwn(methods, request.method) ? methods[request.method] : undefined;
  const envelope = { protocol, id: request.id };
  if (method) return { ...envelope, result: method(request.params) };
  return { ...envelope, error: { code: 'METHOD_NOT_FOUND', message: `Native method is not implemented: ${request.method}` } };
}

const server = createServer(connection => {
  let pending = Buffer.alloc(0);
  connection.on('error', () => {});
  connection.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
      const end = 4 + pending.readUInt32BE(0);
      const body = Buffer.from(JSON.stringify(answer(JSON.parse(pending.subarray(4, end).toString('utf8')))));
      pending = pending.subarray(end);
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      connection.write(Buffer.concat([header, body]));
    }
  });
});

let bound;
server.listen(socketPath, () => {
  bound = lstatSync(socketPath);
  log(`start ${process.pid}`);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    log(`signal ${signal}`);
    if (signal === 'SIGHUP' && process.env.DUB_FIXTURE_HANGUP === 'ignore') return;
    const current = lstatSync(socketPath, { throwIfNoEntry: false });
    if (current && current.dev === bound?.dev && current.ino === bound?.ino) unlinkSync(socketPath);
    setTimeout(() => {
      log('exit');
      process.exit(0);
    }, Number(process.env.DUB_FIXTURE_SLOW ?? 0));
  });
}
