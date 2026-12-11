import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from '@gugu/session-shared/logger';

const stopFailure = vi.hoisted(() => ({ enabled: false }));

// The real spawn and tree stop, except that stop() can be made to reject after it has really stopped the tree:
// the shape of a Windows root that taskkill /F terminated but the OS has not finished tearing down.
vi.mock('@gugu/session-core/exec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gugu/session-core/exec')>();
  return {
    ...actual,
    spawnOwnedChild: ((...args: Parameters<typeof actual.spawnOwnedChild>) => {
      const owned = actual.spawnOwnedChild(...args);
      return {
        ...owned,
        async stop(options?: { graceMs?: number; killMs?: number }) {
          await owned.stop(options);
          if (stopFailure.enabled) throw new Error('process tree 1234 still running 4000ms after taskkill');
        },
      };
    }) as typeof actual.spawnOwnedChild,
  };
});

const { runAcpAuthenticate } = await import('./acp-authenticate');

// An agent that answers initialize and authenticate, then keeps stdin open like a real ACP server.
const AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize' || msg.method === 'authenticate') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
  }
});
`;

function authenticate() {
  return runAcpAuthenticate({
    spawn: { command: process.execPath, args: ['-e', AGENT], env: { ...process.env } as Record<string, string>, cwd: process.cwd() },
    methodId: 'oauth-personal',
    signal: new AbortController().signal,
    timeoutMs: 10_000,
  });
}

describe('runAcpAuthenticate', () => {
  afterEach(() => {
    stopFailure.enabled = false;
    vi.restoreAllMocks();
  });

  it('keeps a succeeded sign-in when the process tree does not stop, and logs the tree failure', async () => {
    stopFailure.enabled = true;
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    await expect(authenticate()).resolves.toEqual({ kind: 'succeeded' });
    expect(error).toHaveBeenCalledWith(
      'ACP authenticate process tree did not stop (outcome kept)',
      expect.objectContaining({ error: expect.objectContaining({ message: expect.stringContaining('still running') }) })
    );
  });

  it('returns a Codex browser URL and waits for the matching login, without opening a browser', async () => {
    const url = 'https://auth.openai.com/oauth/authorize?fixture=review';
    const agent = `
const rl = require('node:readline').createInterface({ input: process.stdin });
let initialized = false;
const write = (...rows) => process.stdout.write(rows.map(row => JSON.stringify(row)).join('\\n') + '\\n');
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') write({ id: msg.id, result: {} });
  else if (msg.method === 'initialized') initialized = true;
  else if (msg.method === 'account/login/start' && initialized && msg.params.type === 'chatgpt') {
    write({ id: msg.id, result: { type: 'chatgpt', loginId: 'this-login', authUrl: ${JSON.stringify(url)} } },
      { method: 'account/login/completed', params: { loginId: 'older-login', success: false, error: 'unrelated' } },
      { method: 'account/login/completed', params: { loginId: 'this-login', success: true } });
  }
});
`;
    const onUrl = vi.fn();
    await expect(runAcpAuthenticate({
      spawn: { command: process.execPath, args: ['-e', agent], env: { ...process.env } as Record<string, string>, cwd: process.cwd() },
      methodId: 'codex-login', codexBrowser: true, signal: new AbortController().signal, timeoutMs: 10_000, onUrl,
    })).resolves.toEqual({ kind: 'succeeded' });
    expect(onUrl).toHaveBeenCalledExactlyOnceWith(url);
  });

  it('stops a Codex browser attempt when the dialog cancels before any callback', async () => {
    const agent = AGENT.replace(
      "msg.method === 'authenticate'",
      "msg.method === 'account/login/start'"
    ).replace('result: {}', "result: { loginId: 'pending', authUrl: 'https://auth.openai.com/oauth/authorize?fixture=review' }");
    const controller = new AbortController();
    await expect(runAcpAuthenticate({
      spawn: { command: process.execPath, args: ['-e', agent], env: { ...process.env } as Record<string, string>, cwd: process.cwd() },
      methodId: 'codex-login', codexBrowser: true, signal: controller.signal, timeoutMs: 10_000,
      onUrl: () => controller.abort(),
    })).resolves.toEqual({ kind: 'cancelled' });
  });

  it.each([
    ['spawn-failed', './missing-fixture-program', '', 1_000],
    ['exited-before-completion', process.execPath, 'process.exit(9)', 1_000],
    ['browser-timeout', process.execPath, 'setInterval(() => {}, 1000)', 30],
  ])('classifies %s without a vendor login', async (reason, command, script, timeoutMs) => {
    await expect(runAcpAuthenticate({
      spawn: { command, args: ['-e', script], env: {}, cwd: process.cwd() },
      methodId: 'fixture',
      signal: new AbortController().signal,
      timeoutMs,
    })).resolves.toMatchObject({ kind: 'failed', reason });
  });

  it('succeeds without logging when the tree stops', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    await expect(authenticate()).resolves.toEqual({ kind: 'succeeded' });
    expect(error).not.toHaveBeenCalled();
  });
});
