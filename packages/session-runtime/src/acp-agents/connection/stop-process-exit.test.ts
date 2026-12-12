import { tmpdir } from 'node:os';
import { createScope } from '@gugu/session-wire/util';
import { isOk } from '@gugu/session-shared';
import { expect, it, vi } from 'vitest';
import type { AcpProcessHandle } from '@gugu/session-core/acp/node';
import { FakeAcpAgent } from '../acp-test-support';
import { ChildAcpProcessHost } from '../node/child-process-host';
import { createAcpAgentConnection } from './acp-agent-connection';

it.runIf(process.platform !== 'win32')('a real owned process must exit before its stop promise resolves', async () => {
  const host = new ChildAcpProcessHost();
  const spawn = host.spawn.bind(host);
  let child: Awaited<ReturnType<typeof spawn>> | undefined;
  const terminated = Promise.withResolvers<void>();
  vi.spyOn(host, 'spawn').mockImplementation(async spec => {
    child = await spawn(spec);
    await new Promise<void>(resolve => child!.stdout.once('data', () => resolve()));
    child.stdout.on('data', () => terminated.resolve());
    return child;
  });
  const scope = createScope({ label: 'real-stop-exit' });
  const agent = new FakeAcpAgent();
  const result = await createAcpAgentConnection({ host, behavior: { ...agent.behavior, buildSpawn: vi.fn() } }, {
    providerId: 'claude', connectionKey: 'test-owned-process', scope,
    spawn: { command: process.execPath, args: ['-e', "process.on('SIGTERM',()=>{process.stdout.write('terminating');process.stdin.once('data',()=>process.exit(0))});process.stdout.write('ready');setInterval(()=>{},1000)"], cwd: tmpdir(), env: { ...process.env } as Record<string, string> },
    buildClient: vi.fn(), onClosed: vi.fn(),
  });
  try {
    expect(isOk(result)).toBe(true);
    if (!result.success || !child) throw new Error('owned process did not start');
    let exited = false;
    let returned = false;
    child.onExit(() => { exited = true; });
    const stopped = result.data.stopProcess().then(() => { returned = true; });
    await terminated.promise;
    expect(exited).toBe(false);
    expect(returned).toBe(false);
    child.stdin.write('finish\n');
    await stopped;
    expect(exited).toBe(true);
  } finally {
    child?.stdin.write('finish\n');
    await scope.dispose();
  }
});

/** Start a real owned process through the connection; `adapt` may wrap the handle the connection gets. */
async function startOwned(script: string, adapt: (handle: AcpProcessHandle) => AcpProcessHandle = handle => handle) {
  const host = new ChildAcpProcessHost();
  const spawn = host.spawn.bind(host);
  let child: AcpProcessHandle | undefined;
  vi.spyOn(host, 'spawn').mockImplementation(async spec => {
    const real = await spawn(spec);
    await new Promise<void>(resolve => real.stdout.once('data', () => resolve()));
    child = real;
    return adapt(real);
  });
  const scope = createScope({ label: 'stop-escalation' });
  const agent = new FakeAcpAgent();
  const result = await createAcpAgentConnection({ host, behavior: { ...agent.behavior, buildSpawn: vi.fn() } }, {
    providerId: 'claude', connectionKey: 'test-stop-escalation', scope,
    spawn: { command: process.execPath, args: ['-e', script], cwd: tmpdir(), env: { ...process.env } as Record<string, string> },
    buildClient: vi.fn(), onClosed: vi.fn(),
  });
  if (!result.success || !child) throw new Error('owned process did not start');
  return { connection: result.data, child, scope };
}

// gd#2348: a stop sent one signal and then waited 10 s for an exit; an adapter that did not go was reported as
// `stop_pending` on every later stop and lived on. A stop now ends the tree or fails saying why.
it.runIf(process.platform !== 'win32')('an adapter that ignores SIGTERM is killed after the grace instead of left running', async () => {
  const { connection, child, scope } = await startOwned("process.on('SIGTERM',()=>{});process.stdout.write('ready');setInterval(()=>{},1000)");
  const exit = new Promise<{ code: number | null; signal: string | null }>(resolve => child.onExit(resolve));
  try {
    await connection.stopProcess();
    await expect(exit).resolves.toEqual({ code: null, signal: 'SIGKILL' });
  } finally { await scope.dispose(); }
}, 15_000);

it.runIf(process.platform !== 'win32')('a tree stop that refuses is escalated on that owned process and never repeated after exit', async () => {
  const refusal = new Error('taskkill /T /F 4242 failed: timed out and was killed (SIGTERM); printed nothing');
  let refuse = true;
  const { connection, child, scope } = await startOwned("process.stdout.write('ready');setInterval(()=>{},1000)", real => Object.assign(Object.create(real), {
    stop: () => refuse ? (refuse = false, Promise.reject(refusal)) : real.stop(),
  }));
  const exit = new Promise<unknown>(resolve => child.onExit(resolve));
  try {
    await expect(connection.stopProcess()).resolves.toBeUndefined();
    await expect(connection.stopProcess()).resolves.toBeUndefined();
    await expect(exit).resolves.toMatchObject({ signal: 'SIGKILL' });
  } finally { await scope.dispose(); }
}, 15_000);
