import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parseOpencodeHook } from './hooks';
import { OPENCODE_FIRST_PROMPT_ENV, OPENCODE_RESUMED_SESSION_ENV, OPENCODE_STATUS_PLUGIN_CONTENT, OPENCODE_STATUS_PLUGIN_FILES } from './status-plugin-file';

type Session = { parentID?: string };
type Plugin = { setup(ctx: unknown): Promise<() => void> };
type Init = { headers: Record<string, string>; body?: string; signal?: AbortSignal };

/** Runs the file OpenCode gets and returns what the host reads from its posts, in order. */
function load(env: Record<string, string> = {}, send?: typeof fetch) {
  const hooks: unknown[] = [];
  const context = {
    AbortController,
    AbortSignal,
    console,
    setTimeout,
    process: { env: { GUGU_HOOK_PORT: '1', GUGU_HOOK_TOKEN: 'token', GUGU_PTY_ID: 'pty', ...env } },
    fetch: send ?? (async (url: string, init: Init) => {
      // Nothing to hand over: the input poll stays open until the plugin stops.
      if (url.includes('/input')) {
        return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      }
      hooks.push(parseOpencodeHook(init.headers['X-Gugu-Event-Type']!, JSON.parse(init.body!) as Record<string, unknown>));
    }),
    plugin: undefined as Plugin | undefined,
  };
  runInNewContext(OPENCODE_STATUS_PLUGIN_CONTENT.replace('export default', 'plugin ='), context);
  return { hooks, plugin: context.plugin! };
}

const sessions: Record<string, Session> = { ses_root: {}, ses_child: { parentID: 'ses_root' } };

async function run(events: { type: string; data: Record<string, unknown> }[], env?: Record<string, string>) {
  const { hooks, plugin } = load(env);
  const stop = await plugin.setup({
    session: { get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID] },
    event: { subscribe: async function* () { yield* events; } },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  stop();
  return hooks;
}

const root = { sessionID: 'ses_root' };
const edges = (hooks: unknown[]) => hooks.map((hook) => (hook as { type?: string }).type ?? (hook as { kind: string }).kind);

describe('OpenCode status plugin', () => {
  it('reports one start and one stop per turn, and no subagent turn', async () => {
    const hooks = await run([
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
      if (request.url !== '/hook') return;
      received.push(request.headers['x-gugu-event-type'] as string);
      if (received.length > 1) response.end();
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const { plugin } = load({ GUGU_HOOK_PORT: String((server.address() as AddressInfo).port) }, fetch);
      const stop = await plugin.setup({
        session: { get: async () => ({}) },
        event: { subscribe: async function* () {
          yield { type: 'session.execution.started', data: root };
          yield { type: 'session.execution.succeeded', data: root };
        } },
      });
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      stop();
      expect(received).toEqual(['session', 'start', 'stop']);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 10_000);

  it('an interrupted turn stops as cancelled', async () => {
    const hooks = await run([
      { type: 'session.execution.started', data: root },
      { type: 'session.execution.interrupted', data: root },
    ]);
    expect(hooks.at(-1)).toMatchObject({ type: 'stop', outcome: 'cancelled' });
  });

  it('a wait opens and closes', async () => {
    const hooks = await run([
      { type: 'permission.asked', data: { ...root, id: 'per_1', action: 'bash' } },
      { type: 'permission.replied', data: { ...root, requestID: 'per_1' } },
    ]);
    expect(hooks).toHaveLength(2);
  });

  it('reports a title', async () => {
    await expect(run([{ type: 'session.renamed', data: { ...root, title: 'Fix the parser' } }]))
      .resolves.toEqual([{ kind: 'title', title: 'Fix the parser' }]);
  });

  it('names a resumed session before its first turn', async () => {
    expect(edges(await run([], { [OPENCODE_RESUMED_SESSION_ENV]: 'ses_root' }))).toEqual(['session']);
  });
});

/** A host end of the native input: hands out `frames` to polls that name a session, records polls and acks. */
async function inputHost(frames: { key: string; id: string; text: string }[], options: { acksLost?: 'socket' | number } = {}) {
  const polls: (string | null)[] = [];
  const acks: unknown[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1');
    if (request.headers['x-gugu-token'] !== 'token' || request.headers['x-gugu-pty-id'] !== 'pty') {
      response.writeHead(403).end();
      return;
    }
    if (url.pathname === '/input') {
      const session = url.searchParams.get('session');
      polls.push(session);
      // A host whose acks never land offers the same frame to every next poll.
      const frame = session ? (options.acksLost ? frames[0] : frames.shift()) : undefined;
      if (frame) response.writeHead(200).end(JSON.stringify(frame));
      else setTimeout(() => { if (!response.writableEnded) response.writeHead(204).end(); }, 200);
      return;
    }
    if (options.acksLost === 'socket') { request.socket.destroy(); return; }
    if (options.acksLost) { response.writeHead(options.acksLost).end(); return; }
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      if (url.pathname === '/input-ack') acks.push(JSON.parse(body));
      response.end();
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    port: String((server.address() as AddressInfo).port),
    polls,
    acks,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

describe('OpenCode native input', () => {
  async function start(
    host: Awaited<ReturnType<typeof inputHost>>,
    prompt: (input: { sessionID: string; id: string; text: string; delivery: string }) => Promise<{ id: string }>,
    events: { type: string; data: Record<string, unknown> }[] = [],
    env: Record<string, string> = {},
  ) {
    const { plugin } = load({ GUGU_HOOK_PORT: host.port, ...env }, fetch);
    return plugin.setup({
      session: { get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID], prompt },
      // The turn starts a moment after the plugin's first poll is out.
      event: { subscribe: async function* () { await new Promise((resolve) => setTimeout(resolve, 50)); yield* events; await new Promise(() => {}); } },
    });
  }

  it('submits each frame to the session its terminal opened, steering, and acks what OpenCode returned', async () => {
    const host = await inputHost([{ key: 'k1', id: 'a1b2-c3', text: 'hello' }]);
    const prompts: unknown[] = [];
    try {
      const stop = await start(host, async (input) => { prompts.push(input); return { id: input.id }; }, [], { [OPENCODE_RESUMED_SESSION_ENV]: 'ses_root' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      stop();
      expect(prompts).toEqual([{ sessionID: 'ses_root', id: 'msg_gugu_a1b2-c3', text: 'hello', delivery: 'steer' }]);
      expect(host.acks).toEqual([{ key: 'k1', ok: true, nativeId: 'msg_gugu_a1b2-c3' }]);
    } finally {
      host.close();
    }
  });

  it('polls without a session until the first turn starts, then at once with it', async () => {
    const host = await inputHost([]);
    try {
      const stop = await start(host, async (input) => ({ id: input.id }), [{ type: 'session.execution.started', data: root }]);
      await new Promise((resolve) => setTimeout(resolve, 180));
      stop();
      // The session-less poll is ended by the turn start, before the host would answer it (200 ms).
      expect(host.polls).toEqual([null, 'ses_root']);
    } finally {
      host.close();
    }
  });

  it.each(['socket', 503] as const)('does not spin when its acks keep failing (%s): the next poll waits as after a failed poll', async (acksLost) => {
    const host = await inputHost([{ key: 'k1', id: 'm1', text: 'hello' }], { acksLost });
    const prompts: unknown[] = [];
    try {
      const stop = await start(host, async (input) => { prompts.push(input); return { id: input.id }; }, [], { [OPENCODE_RESUMED_SESSION_ENV]: 'ses_root' });
      await new Promise((resolve) => setTimeout(resolve, 400));
      stop();
      // Each re-offer is a prompt OpenCode runs again: one, not one per round trip.
      expect(prompts).toHaveLength(1);
    } finally {
      host.close();
    }
  });

  it('acks a refusal with what OpenCode said', async () => {
    const host = await inputHost([{ key: 'k1', id: 'm1', text: 'hello' }]);
    try {
      const stop = await start(host, async () => { throw new Error('Session not found'); }, [], { [OPENCODE_RESUMED_SESSION_ENV]: 'ses_root' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      stop();
      expect(host.acks).toEqual([{ key: 'k1', ok: false, error: 'Session not found' }]);
    } finally {
      host.close();
    }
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
