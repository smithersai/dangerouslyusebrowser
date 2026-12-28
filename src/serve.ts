import type { ListenHandle } from './http.js';
import type { Session } from './launch.js';
import type { DubRuntime } from './runtime.js';

function attachShutdownHandlers(close: () => Promise<void>): void {
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGHUP', stop);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  // A closed terminal or terminated multiplexer pane. By default Node would exit without stopping the browser.
  // The shell and the kernel can each send one, so a repeat must not end the shutdown early.
  process.on('SIGHUP', stop);
}

/** Startup owns each resource until the shutdown handlers take over. */
export async function serveSession(
  session: Session,
  opts: { plugin?: string; watch: boolean },
  createRuntime: () => DubRuntime,
  openServer: (runtime: DubRuntime) => Promise<ListenHandle>,
) {
  let runtime: DubRuntime | undefined;
  let server: ListenHandle | undefined;
  const close = async () => {
    // Stop accepting requests before tearing down the plugin runtime and session.
    for (const resource of [server, runtime, session]) {
      try { await resource?.close(); }
      catch (error) { console.error(error); process.exitCode = 1; }
    }
  };

  try {
    runtime = createRuntime();
    server = await openServer(runtime);
    runtime.agent.setMcpEndpoint(`${server.url}/mcp`);
    const loadedPlugins: string[] = [];
    if (opts.plugin) {
      for (const p of opts.plugin.split(',').map(s => s.trim()).filter(Boolean)) {
        const loaded = await runtime.plugins.loadFromFile(p, { watch: opts.watch });
        loadedPlugins.push(loaded.name);
      }
    }
    const result = {
      endpoint: `${server.url}/mcp`,
      exchangeEndpoint: `${server.url}/auth/exchange`,
      socket: session.browser.native.socket,
      browser: session.info,
      plugins: loadedPlugins,
      agent: runtime.agent.describe(),
      jev: { configured: runtime.jev.isConfigured, model: runtime.jev.modelId },
      ...(server.bootstrap
        ? {
            oneTimeAuth: {
              token: server.bootstrap.oneTimeToken,
              tokenId: server.bootstrap.tokenId,
              role: server.bootstrap.role,
              trust: server.bootstrap.trust,
              scopes: server.bootstrap.scopes,
              expiresAt: server.bootstrap.expiresAt,
              redeem: `POST ${server.url}/auth/exchange {"token":"<one-time-token>"}`,
            },
          }
        : {}),
    };
    attachShutdownHandlers(close);
    return result;
  } catch (error) {
    await close();
    throw error;
  }
}
