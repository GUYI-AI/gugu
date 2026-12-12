import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { AdapterExit } from '@gugu/session-core/acp';
import { createScope } from '@gugu/session-wire/util';
import { expect, it, vi } from 'vitest';
import { FakeAcpAgent, FakeAcpProcessHost } from '../acp-test-support';
import { ChildAcpProcessHost } from '../node/child-process-host';
import { createAcpAgentConnection } from './acp-agent-connection';

function connectionFixture(explainError?: (cause: { message?: string; data?: unknown }) => { key: string } | undefined) {
  const host = new FakeAcpProcessHost();
  const agent = new FakeAcpAgent();
  const scope = createScope({ label: 'acp-connection-test' });
  const reported = Promise.withResolvers<AdapterExit>();
  const onClosed = vi.fn((exit: AdapterExit) => reported.resolve(exit));
  const onStderrLine = vi.fn<(line: string) => void>();
  const start = () => createAcpAgentConnection({ host, behavior: { ...agent.behavior, buildSpawn: vi.fn(), ...(explainError ? { explainError } : {}) } }, {
    providerId: 'claude',
    connectionKey: 'acp-connection-test',
    scope,
    spawn: { command: 'fixture-adapter', args: [], cwd: '/fixture', env: {} },
    buildClient: vi.fn(),
    onClosed,
    onStderrLine,
  });
  return { start, host, agent, scope, reported, onClosed, onStderrLine };
}

it('waits for an actual adapter exit after transport loss during initialization', async () => {
  const { start, scope, agent, host, onClosed } = connectionFixture();
  agent.initialize.mockRejectedValueOnce(Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
  try {
    const starting = start();
    await agent.called('initialize');
    const handle = host.lastHandle;
    handle.stderr.emit('data', Buffer.from('adapter diagnostics'));
    handle.emitExit(23, 'SIGKILL');
    await expect(starting).resolves.toMatchObject({
      success: false,
      error: {
        type: 'initialize_failed',
        cause: { code: 'EPIPE', data: { exitCode: 23, signal: 'SIGKILL', stderrTail: 'adapter diagnostics' } },
      },
    });
    expect(handle.kill).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
  }
});

it('reports a local initialization error with the diagnostic tail and its own stop', async () => {
  const { start, scope, agent, host, onClosed } = connectionFixture();
  const reply = Promise.withResolvers<never>();
  agent.initialize.mockReturnValueOnce(reply.promise);
  try {
    const starting = start();
    await agent.called('initialize');
    const handle = host.lastHandle;
    handle.stderr.emit('data', Buffer.from('adapter stayed up'));
    reply.reject(new Error('protocol rejected'));
    await expect(starting).resolves.toMatchObject({
      success: false,
      error: {
        type: 'initialize_failed',
        cause: { message: 'protocol rejected', data: { stoppedByGugu: true, stderrTail: 'adapter stayed up' } },
      },
    });
    expect(handle.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(onClosed).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
  }
});

it.each([false, true])('reports the ready adapter exit only after child cleanup settles (cleanup fails: %s)', async (cleanupFails) => {
  const { start, host, scope, reported, onClosed, onStderrLine } = connectionFixture();
  const reaping = Promise.withResolvers<void>();
  const reaped = Promise.withResolvers<{ reaped: number; pids: number[] }>();
  try {
    await expect(start()).resolves.toMatchObject({ success: true });
    const handle = host.lastHandle;
    handle.reap.mockImplementation(() => {
      reaping.resolve();
      return reaped.promise;
    });
    const stderr = Buffer.from('引擎退出\n最后一段');
    handle.stderr.emit('data', stderr.subarray(0, 1));
    handle.stderr.emit('data', stderr.subarray(1));
    expect(onStderrLine).toHaveBeenCalledExactlyOnceWith('引擎退出');
    handle.emitExit(7, null);
    await reaping.promise;
    expect(onClosed).not.toHaveBeenCalled();
    if (cleanupFails) reaped.reject(new Error('cleanup could not complete'));
    else reaped.resolve({ reaped: 0, pids: [] });
    await expect(reported.promise).resolves.toEqual({ exitCode: 7, signal: null, stderrTail: '引擎退出\n最后一段' });
    expect(onClosed).toHaveBeenCalledTimes(1);
  } finally {
    reaped.resolve({ reaped: 0, pids: [] });
    await scope.dispose();
  }
});

it('carries what an exit before initialize means, as a catalog key, when the harness knows (OpenCode 1.x on a 2.x database)', async () => {
  const explain = vi.fn((cause: { data?: unknown }) => (/no session table/.test(String((cause.data as { stderrTail?: string } | undefined)?.stderrTail)) ? { key: 'chat.opencodeDatabaseFrom2x' } : undefined));
  const { start, scope, agent, host } = connectionFixture(explain);
  agent.initialize.mockRejectedValueOnce(Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
  try {
    const starting = start();
    await agent.called('initialize');
    const handle = host.lastHandle;
    handle.stderr.emit('data', Buffer.from('Error: Database is not empty and has no session table\n'));
    handle.emitExit(1, null);
    await expect(starting).resolves.toMatchObject({
      success: false,
      error: {
        type: 'initialize_failed',
        cause: { message: 'broken pipe', data: { exitCode: 1, stderrTail: 'Error: Database is not empty and has no session table', explanation: { key: 'chat.opencodeDatabaseFrom2x' } } },
      },
    });
    expect(explain).toHaveBeenCalledOnce();
  } finally {
    await scope.dispose();
  }
});

it.each(['folder', 'executable'] as const)('reports a real spawn failure for a missing %s without waiting for exit', async missing => {
  const host = new ChildAcpProcessHost();
  const agent = new FakeAcpAgent();
  const scope = createScope({ label: 'real-spawn-failure' });
  const dir = await mkdtemp(join(tmpdir(), 'gugu-acp-spawn-'));
  const absent = join(dir, 'absent');
  const command = missing === 'executable' ? absent : process.execPath;
  const cwd = missing === 'folder' ? absent : dir;
  const release = vi.fn();
  const onClosed = vi.fn();
  const start = host.spawn.bind(host);
  const closed = Promise.withResolvers<void>();
  const rawError = vi.fn();
  const rawExit = vi.fn();
  vi.spyOn(host, 'spawn').mockImplementation(async spec => {
    const handle = await start(spec);
    const child = (handle as typeof handle & { child: ChildProcess }).child;
    handle.onError(rawError);
    handle.onExit(rawExit);
    child.once('close', () => closed.resolve());
    return handle;
  });
  agent.initialize.mockReturnValue(new Promise(() => {}));
  try {
    const starting = createAcpAgentConnection({ host, behavior: { ...agent.behavior, buildSpawn: vi.fn() } }, {
      providerId: 'fixture', connectionKey: 'spawn-fixture', scope,
      spawn: { command, args: ['-e', ''], cwd, env: {}, release }, buildClient: vi.fn(), onClosed,
    });
    let finished = false;
    void starting.then(() => { finished = true; });
    await closed.promise;
    expect(rawError).toHaveBeenCalledWith(expect.objectContaining({ code: 'ENOENT' }));
    expect(rawExit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(finished).toBe(true), { timeout: 1000 });
    const result = await starting;
    expect(result).toMatchObject({ success: false, error: { type: 'initialize_failed', cause: { code: 'ENOENT' } } });
    if (result.success) throw new Error('fixture process unexpectedly spawned');
    const cause = result.error.cause!;
    expect(cause.message).toContain(absent);
    if (missing === 'folder') {
      expect(JSON.stringify(cause)).not.toContain(process.execPath);
      expect(cause.data).toMatchObject({ explanation: { key: 'sessionImport.error.projectNotFound', params: { name: absent } } });
    }
    expect(release).toHaveBeenCalledTimes(1);
    expect(onClosed).not.toHaveBeenCalled();
  } finally {
    await scope.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
