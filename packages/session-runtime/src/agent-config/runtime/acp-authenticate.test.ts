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

  it('succeeds without logging when the tree stops', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    await expect(authenticate()).resolves.toEqual({ kind: 'succeeded' });
    expect(error).not.toHaveBeenCalled();
  });
});
