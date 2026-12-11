import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('@gugu/session-core/exec', async original => ({
  ...await original<object>(), spawnOwnedChild: spawn,
}));

import { runPrivateCodexDeviceLogin } from './subscription';

it.each([
  { succeeds: true, stopped: true, error: null },
  { succeeds: true, stopped: false, error: 'Codex device sign-in process did not stop' },
  { succeeds: false, stopped: false, error: 'Codex device sign-in unavailable' },
])('uses a private login result only after the fake child stops ($succeeds, $stopped)', async ({ succeeds, stopped, error }) => {
  const loginId = '00000000-0000-4000-8000-000000000001';
  const child = Object.assign(new EventEmitter(), {
    pid: 1, stdout: new PassThrough(), stdin: new PassThrough(), stderr: new PassThrough(),
  });
  const write = (value: unknown) => child.stdout.write(JSON.stringify(value) + '\n');
  child.stdin.on('data', (chunk: Buffer) => {
    const { id, method } = JSON.parse(chunk.toString()) as { id?: number; method: string };
    if (method === 'initialize') write({ id, result: {} });
    if (method === 'account/login/start') {
      write({ method: 'account/login/completed', params: { loginId, success: succeeds } });
      write({ id, result: { type: 'chatgptDeviceCode', loginId } });
    }
    if (method === 'account/read') write({ id, result: { account: { type: 'chatgpt', email: 'fixture@example.invalid' } } });
  });
  const stop = vi.fn(async () => {
    if (!stopped) throw new Error('SYNTHETIC_STOP_DETAIL');
  });
  spawn.mockReturnValueOnce({ child, stop });
  const challenge = vi.fn(), consumed = vi.fn();
  try {
    const attempt = runPrivateCodexDeviceLogin({ cli: 'unused-fake', env: {} }, {
      signal: new AbortController().signal, challenge, consumed,
    });
    if (error) await expect(attempt).rejects.toThrow(error);
    else await expect(attempt).resolves.toEqual({ email: 'fixture@example.invalid' });
    expect(stop).toHaveBeenCalledExactlyOnceWith({ graceMs: 2_000 });
    expect(consumed).toHaveBeenCalledOnce();
    expect(challenge).not.toHaveBeenCalled();
  } finally {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  }
});
