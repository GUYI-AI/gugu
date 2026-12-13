import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parseOpencodeHook } from './hooks';
import { OPENCODE_FIRST_PROMPT_ENV, OPENCODE_RESUMED_SESSION_ENV, OPENCODE_STATUS_PLUGIN_CONTENT, OPENCODE_STATUS_PLUGIN_FILES } from './status-plugin-file';

type Session = { parentID?: string };
type Plugin = {
  server(input: unknown): Promise<{ event(input: { event: unknown }): Promise<void> }>;
  setup(ctx: unknown): Promise<() => void>;
};

/** Runs the file OpenCode gets and returns what the host reads from its posts, in order. */
function load(env: Record<string, string> = {}, send?: typeof fetch) {
  const hooks: unknown[] = [];
  const context = {
    AbortController,
    AbortSignal,
    console,
    process: { env: { GUGU_HOOK_PORT: '1', GUGU_HOOK_TOKEN: 'token', GUGU_PTY_ID: 'pty', ...env } },
    fetch: send ?? (async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      hooks.push(parseOpencodeHook(init.headers['X-Gugu-Event-Type']!, JSON.parse(init.body) as Record<string, unknown>));
    }),
    plugin: undefined as Plugin | undefined,
  };
  runInNewContext(OPENCODE_STATUS_PLUGIN_CONTENT.replace('export default', 'plugin ='), context);
  return { hooks, plugin: context.plugin! };
}

const sessions: Record<string, Session> = { ses_root: {}, ses_child: { parentID: 'ses_root' } };

async function runV1(events: { type: string; properties: Record<string, unknown> }[], env?: Record<string, string>) {
  const { hooks, plugin } = load(env);
  const { event } = await plugin.server({
    client: { session: { get: async ({ path }: { path: { id: string } }) => ({ data: sessions[path.id] }) } },
  });
  for (const item of events) await event({ event: item });
  return hooks;
}

async function runV2(events: { type: string; data: Record<string, unknown> }[], env?: Record<string, string>) {
  const { hooks, plugin } = load(env);
  await plugin.setup({
    session: { get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID] },
    event: { subscribe: async function* () { yield* events; } },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return hooks;
}

const root = { sessionID: 'ses_root' };
const edges = (hooks: unknown[]) => hooks.map((hook) => (hook as { type?: string }).type ?? (hook as { kind: string }).kind);

describe('OpenCode status plugin', () => {
  it('1.x: reports one start and one stop per turn, and no subagent turn', async () => {
    const hooks = await runV1([
      { type: 'session.status', properties: { ...root, status: { type: 'busy' } } },
      { type: 'session.status', properties: { ...root, status: { type: 'busy' } } },
      { type: 'session.status', properties: { sessionID: 'ses_child', status: { type: 'busy' } } },
      { type: 'session.idle', properties: { sessionID: 'ses_child' } },
      { type: 'session.idle', properties: root },
      { type: 'session.idle', properties: root },
    ]);
    expect(edges(hooks)).toEqual(['session', 'start', 'stop']);
  });

  it('2.x: reports one start and one stop per turn, and no subagent turn', async () => {
    const hooks = await runV2([
      { type: 'session.execution.started', data: root },
      { type: 'session.execution.started', data: { sessionID: 'ses_child' } },
      { type: 'session.execution.succeeded', data: { sessionID: 'ses_child' } },
      { type: 'session.execution.succeeded', data: root },
    ]);
    expect(edges(hooks)).toEqual(['session', 'start', 'stop']);
  });

  // `fetch` itself gives up only after five minutes.
  it('an event the host never answers does not hold up the ones after it', async () => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      received.push(request.headers['x-gugu-event-type'] as string);
      if (received.length > 1) response.end();
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const { plugin } = load({ GUGU_HOOK_PORT: String((server.address() as AddressInfo).port) }, fetch);
      const { event } = await plugin.server({ client: { session: { get: async () => ({ data: {} }) } } });
      void event({ event: { type: 'session.status', properties: { ...root, status: { type: 'busy' } } } });
      await event({ event: { type: 'session.idle', properties: root } });
      expect(received).toEqual(['session', 'start', 'stop']);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 10_000);

  it('an interrupted turn stops as cancelled on both', async () => {
    const v1 = await runV1([
      { type: 'session.status', properties: { ...root, status: { type: 'busy' } } },
      { type: 'session.error', properties: { ...root, error: { name: 'MessageAbortedError' } } },
      { type: 'session.idle', properties: root },
    ]);
    const v2 = await runV2([
      { type: 'session.execution.started', data: root },
      { type: 'session.execution.interrupted', data: root },
    ]);
    expect(v1).toEqual(v2);
    expect(v1.at(-1)).toMatchObject({ type: 'stop', outcome: 'cancelled' });
  });

  it('a wait opens and closes on both', async () => {
    const v1 = await runV1([
      { type: 'permission.asked', properties: { ...root, id: 'per_1', permission: 'bash' } },
      { type: 'permission.replied', properties: { ...root, requestID: 'per_1' } },
    ]);
    const v2 = await runV2([
      { type: 'permission.asked', data: { ...root, id: 'per_1', action: 'bash' } },
      { type: 'permission.replied', data: { ...root, requestID: 'per_1' } },
    ]);
    expect(v1).toEqual(v2);
    expect(v1).toHaveLength(2);
  });

  it('reports a title once, and not the placeholder OpenCode starts with', async () => {
    const updated = (title: string) => ({ type: 'session.updated', properties: { info: { id: 'ses_root', title } } });
    const hooks = await runV1([
      updated('New session - 2026-12-10T00:00:00.000Z'), updated('Fix the parser'), updated('Fix the parser'),
    ]);
    expect(hooks).toEqual([{ kind: 'ignore' }, { kind: 'title', title: 'Fix the parser' }]);
    await expect(runV2([{ type: 'session.renamed', data: { ...root, title: 'Fix the parser' } }]))
      .resolves.toEqual([{ kind: 'title', title: 'Fix the parser' }]);
  });

  it('names a resumed session before its first turn', async () => {
    const env = { [OPENCODE_RESUMED_SESSION_ENV]: 'ses_root' };
    const v1 = await runV1([], env);
    expect(edges(v1)).toEqual(['session']);
    await expect(runV2([], env)).resolves.toEqual(v1);
  });
});

describe('OpenCode 2.x first message', () => {
  async function start(env: Record<string, string>, create: () => Promise<{ id: string }>) {
    const calls: unknown[] = [];
    let listed = 0;
    const context = {
      setTimeout,
      process: { env },
      plugin: undefined as { setup(ctx: unknown): void } | undefined,
    };
    runInNewContext(OPENCODE_STATUS_PLUGIN_FILES['tui.js'].replace('export default', 'plugin ='), context);
    const ctx = {
      data: { location: { default: () => ({ directory: '/work' }) } },
      client: {
        // The config's plugins are not there yet on the first read.
        plugin: { list: async () => ({ data: (listed += 1) > 1 ? [{ id: 'gugu-status' }] : [] }) },
        session: {
          create: async () => { calls.push(['create', listed]); return create(); },
          prompt: async (input: unknown) => { calls.push(['prompt', input]); },
        },
      },
      ui: {
        router: { navigate: (route: unknown) => calls.push(['navigate', route]) },
        dialog: { alert: async (options: unknown) => { calls.push(['alert', options]); } },
      },
    };
    context.plugin!.setup(ctx);
    context.plugin!.setup(ctx);
    await new Promise((resolve) => setTimeout(resolve, 120));
    return calls;
  }

  it('is sent once, after the config is applied, and its session is shown', async () => {
    expect(await start({ [OPENCODE_FIRST_PROMPT_ENV]: 'hello' }, async () => ({ id: 'ses_new' }))).toEqual([
      ['create', 2],
      ['prompt', { sessionID: 'ses_new', text: 'hello' }],
      ['navigate', { type: 'session', sessionID: 'ses_new' }],
    ]);
  });

  it('is shown to the person when it could not be sent', async () => {
    const calls = await start({ [OPENCODE_FIRST_PROMPT_ENV]: 'hello' }, async () => { throw new Error('refused'); });
    expect(calls.at(-1)).toEqual(['alert', { title: 'First message not sent: refused', message: 'hello' }]);
  });

  it('does nothing without a first message', async () => {
    expect(await start({}, async () => ({ id: 'ses_new' }))).toEqual([]);
  });
});
