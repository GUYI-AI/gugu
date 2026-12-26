import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { setOwnerTimeZoneContext } from '@shared/core/automations/timezone';
import { WORKSPACE_OWNER_TIME_ZONE_META_KEY } from '@shared/extensions/app-runtime-protocol';
import { awaitFact } from '../../../../../../../tests/support/awaitFact';
import * as programSurfaces from './app-program-surface';
import { liveWindowActivity } from './live-window-activity';
import {
  callerMeta,
  appProgramRegistry,
  appProgramStatus,
  onAppProgramNotification,
  onAppProgramUse,
  retireAppPrograms,
  revokeAppPrograms,
  setAppProgramStopGraceForTesting,
  stopAllAppPrograms,
  toolVisibleTo,
  type AppProgram,
} from './app-programs';

const service = vi.hoisted(() => ({ installed: true, enabled: true, agentTools: true, workspaceOrigin: undefined as string | undefined }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { error: () => {}, warn: () => {}, info: () => {} } }));
// The backend this build connects to (vite define in a build; production when absent, as in unit tests).
const serverChannel = vi.hoisted(() => ({ value: 'stable' as 'stable' | 'beta' }));
vi.mock('../../../../foundation/server-channel', () => ({ desktopServerChannel: () => serverChannel.value }));
/** The agent's session as main knows it: its working copy and the model gugu runs it on (`agentSessionContext`). */
const agentSession = vi.hoisted(() => ({ sessionId: 'task-f', projectId: 'p', workspaceRoot: '/work/f', model: 'gpt-6.1-sol' }));
const inUse = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./app-surface-window', () => ({ otherWindowsInUse: inUse }));
vi.mock('./app-agent-context', () => ({ agentSessionContext: async (id: string) => (id === 'task-f' ? agentSession : null) }));
vi.mock('./apps-root', () => ({
  appsService: () => ({
    get: (id: string) => {
      if (!service.installed) throw new Error(`App not installed: ${id}`);
    },
    isEnabled: () => service.enabled,
    offReason: (id: string) => `Extension ${id} is turned off`,
    settings: () => ({}),
    origins: () => ({ workspace: service.workspaceOrigin }),
    hasCapability: (_id: string, capability: string) => capability === 'agents:tools' && service.agentTools,
  }),
}));

/**
 * #6615 gugu runs extension programs itself, one per program at the installed version, shared by every session. These start
 * a real (dependency-free) MCP program and read back what gugu and the program see.
 */

const FIXTURE = String.raw`
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [mode = '', log = ''] = process.argv.slice(2);
// config: what its one tool says is read once, at start — as a program reads the settings its page wrote.
const config = mode === 'config' ? readFileSync(log, 'utf8') : '';
if (mode === 'fail-at-start') {
  console.error('the client this program drives is not installed');
  process.exit(4);
}
if (mode === 'grandchild') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  appendFileSync(log, child.pid + '\n');
  setInterval(() => {}, 1000); // ignores stdin closing: only a tree kill ends it
}
let buffer = '';
let calls = 0;
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
    const message = JSON.parse(buffer.slice(0, nl));
    buffer = buffer.slice(nl + 1);
    if (message.id === undefined) continue;
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    if (message.method === 'initialize') {
      if (mode === 'silent') continue; // running, never answering
      reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' },
        ...(mode === 'instructions' ? { instructions: '  No search service has a key:\n fill one in on the settings page. Then every tool is here. ' + 'x'.repeat(300) } : {}) });
    } else if (message.method === 'tools/list') {
      const tools = [{ name: 'whoami', inputSchema: { type: 'object' }, ...(config ? { description: config } : {}) }];
      if (mode === 'visibility') {
        tools.push({ name: 'page_only', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['app'] } } });
        tools.push({ name: 'agent_only', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['model'] } } });
      }
      reply({ tools });
    } else if (message.method === 'tools/call') {
      calls += 1;
      const held = mode === 'held' && calls > 1;
      if (mode === 'visibility' || held) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/fixture/called', params: { tool: message.params.name } }) + '\n');
      }
      if (mode === 'crash-on-call') {
        console.error('Error: fixture fell over');
        process.exit(3);
      }
      if (mode === 'write-data') writeFileSync(join(process.env.GUGU_EXTENSION_DATA_DIR, 'todos.json'), '[]');
      if (mode === 'tool-error' && calls === 1) { reply({ isError: true, content: [{ type: 'text', text: 'bootstrapTimedOut' }] }); continue; }
      const answer = () => reply({ content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, meta: message.params._meta ?? null, args: message.params.arguments ?? null,
        ...(mode === 'settings' ? { settings: JSON.parse(process.env.GUGU_APP_SETTINGS) } : {}) }) }] });
      // held: the second call is answered only once the case creates the gate file (the log argument).
      const whenReleased = () => (existsSync(log) ? answer() : setTimeout(whenReleased, 10));
      if (held) whenReleased();
      else answer();
    }
  }
});
process.stdin.on('end', () => { if (mode !== 'grandchild') process.exit(0); });
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-6615-programs-'));
const script = path.join(dir, 'server.mjs');
fs.writeFileSync(script, FIXTURE);

function program(appId: string, digest: string, mode = '', log = ''): AppProgram {
  const dataDir = path.join(dir, 'data', appId);
  return {
    extensionId: appId, server: appId, digest, command: process.execPath, args: [script, mode, log],
    env: { GUGU_EXTENSION_DATA_DIR: dataDir }, cwd: dir, dataDir,
  };
}

async function whoami(target: AppProgram, agentId: string): Promise<{ pid: number; meta: Record<string, unknown> | null; settings?: Record<string, unknown> }> {
  const result = await appProgramRegistry.call(
    target,
    { name: 'whoami', arguments: {}, _meta: { 'gugu/agent': agentId } },
    { signal: new AbortController().signal }
  );
  return JSON.parse((result.content[0] as { text: string }).text);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The process is gone. No deadline: a process that never exits is named by awaitFact's heartbeat, not a timer. */
const exited = (step: string, ...pids: number[]) =>
  awaitFact(step, () => (pids.some(alive) ? undefined : true));

afterEach(async () => {
  await stopAllAppPrograms();
});

describe('extension programs run by gugu (#6615)', () => {
  it('stamps the current owner timezone only for the shipped Files list and overwrites a forged stamp', async () => {
    const workspace = program('workspace', 'zone');
    const thirdParty = program('other-files', 'zone');
    const call = async (target: AppProgram, name: string) => {
      const result = await appProgramRegistry.call(target, { name, _meta: { [WORKSPACE_OWNER_TIME_ZONE_META_KEY]: 'forged' } },
        { signal: new AbortController().signal });
      return JSON.parse((result.content[0] as { text: string }).text).meta;
    };
    service.workspaceOrigin = 'preinstalled';
    const ownerZone = (time_zone: string) => setOwnerTimeZoneContext({ time_zone, status: 'device', source_device_id: 'test',
      source_last_seen_at: null, read_at: '2026-03-08T07:00:00Z' });
    try {
      ownerZone('America/New_York');
      expect(await call(workspace, 'list')).toMatchObject({ [WORKSPACE_OWNER_TIME_ZONE_META_KEY]: 'America/New_York' });
      ownerZone('Asia/Kathmandu');
      expect(await call(workspace, 'list')).toMatchObject({ [WORKSPACE_OWNER_TIME_ZONE_META_KEY]: 'Asia/Kathmandu' });
      expect(await call(workspace, 'whoami')).not.toHaveProperty(WORKSPACE_OWNER_TIME_ZONE_META_KEY);
      expect(await call(thirdParty, 'list')).not.toHaveProperty(WORKSPACE_OWNER_TIME_ZONE_META_KEY);
      service.workspaceOrigin = 'market';
      expect(await call(workspace, 'list')).not.toHaveProperty(WORKSPACE_OWNER_TIME_ZONE_META_KEY);
    } finally {
      service.workspaceOrigin = undefined;
      setOwnerTimeZoneContext(null);
    }
  });
  it('advances source activity only for an admitted Agent call, not tool discovery or person calls', async () => {
    const target = program('browser-use', 'live-window-activity');
    await appProgramRegistry.tools(target);
    expect(liveWindowActivity('task-f', target.extensionId)).toBeUndefined();
    await appProgramRegistry.call(target, { name: 'whoami' }, { signal: new AbortController().signal, agent: 'user:a', sessionId: 'task-f' });
    const activity = liveWindowActivity('task-f', target.extensionId)!;
    expect(activity).toBeGreaterThan(0);
    await appProgramRegistry.call(target, { name: 'whoami' }, { signal: new AbortController().signal, sessionId: 'task-f' });
    expect(liveWindowActivity('task-f', target.extensionId)).toBe(activity);
  });
  it('says other windows are in use before each Computer Use call, an agent\'s or its page\'s, and for no other App', async () => {
    const signal = new AbortController().signal, computer = program('computer-use', 'in-use');
    await appProgramRegistry.tools(computer);
    await appProgramRegistry.call(program('browser-use', 'in-use'), { name: 'whoami' }, { signal, agent: 'user:a', sessionId: 'task-f' });
    expect(inUse).not.toHaveBeenCalled();
    await appProgramRegistry.call(computer, { name: 'whoami' }, { signal, agent: 'user:a', sessionId: 'task-f' });
    await appProgramRegistry.call(computer, { name: 'whoami' }, { signal, sessionId: 'task-f' });
    expect(inUse).toHaveBeenCalledTimes(2);
  });
  it('listing an App program\'s tools and calling one are each a use of that App (the market read, auto-update-apps.ts)', async () => {
    const target = program('browser-use', 'live-window-activity');
    const used: string[] = [];
    onTestFinished(onAppProgramUse((appId) => used.push(appId)));
    await appProgramRegistry.tools(target);
    await appProgramRegistry.call(target, { name: 'whoami' }, { signal: new AbortController().signal, agent: 'user:a', sessionId: 'task-u' });
    expect(used).toEqual(['browser-use', 'browser-use']);
  });

  it('cancelling during cold startup still stops the unused program after its idle interval', async () => {
    const realConnect = Client.prototype.connect;
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const connect = vi.spyOn(Client.prototype, 'connect').mockImplementation(async function (this: Client, ...args) {
      await realConnect.apply(this, args);
      entered.resolve();
      await resume.promise;
    });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const target = program('cancel-cold-start', 'v1');
    const parent = new AbortController();
    const outcome = appProgramRegistry.call(target, { name: 'whoami' }, { signal: parent.signal })
      .then(() => 'completed', () => 'interrupted');
    try {
      await entered.promise;
      parent.abort();
      resume.resolve();
      expect(await outcome).toBe('interrupted');
      const idle = timers.mock.calls.find(([, delay]) => delay === 5 * 60_000);
      expect(idle, 'the unused live program must have an idle cleanup scheduled').toBeDefined();
      expect(appProgramStatus(target.extensionId).running).toBe(1);
      (idle![0] as () => void)();
      await expect.poll(() => appProgramStatus(target.extensionId).running).toBe(0);
    } finally {
      resume.resolve();
      connect.mockRestore();
      timers.mockRestore();
      await outcome;
    }
  });

  it.each([
    ['revocation', revokeAppPrograms, false], ['retirement/upgrade', retireAppPrograms, false],
    ['retirement after the last running call', retireAppPrograms, true],
  ] as const)('%s awaits surface cleanup before stopping the transport', async (_name, terminate, busy) => {
    const cleanup = Promise.withResolvers<void>();
    const closeSurface = vi.fn(() => cleanup.promise);
    const attached = vi.spyOn(programSurfaces, 'attachProgramSurface').mockReturnValue({
      pageId: -1, hand: () => async () => {}, openFiles: () => 0, close: closeSurface,
    });
    const realClose = Client.prototype.close;
    const resume = Promise.withResolvers<void>();
    const close = vi.spyOn(Client.prototype, 'close').mockImplementation(async function (this: Client) {
      await resume.promise;
      await realClose.call(this);
    });
    const release = path.join(fs.mkdtempSync(path.join(dir, 'retire-')), 'release');
    const target = { ...program('authority-close', 'v1', busy ? 'held' : '', release), onGuguNode: true as const };
    try {
      await whoami(target, 'user:a');
      let inFlight: Promise<unknown> | undefined;
      if (busy) {
        const holding = new Promise<void>(resolve => {
          const off = onAppProgramNotification(id => { if (id === target.extensionId) { off(); resolve(); } });
        });
        inFlight = whoami(target, 'user:b'); await holding;
      }
      const stopped = terminate(target.extensionId);
      if (busy) {
        expect(closeSurface).not.toHaveBeenCalled();
        fs.writeFileSync(release, ''); await inFlight;
      }
      expect(closeSurface).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      cleanup.resolve();
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      resume.resolve();
      await stopped;
    } finally {
      cleanup.resolve();
      resume.resolve();
      await stopAllAppPrograms();
      close.mockRestore();
      attached.mockRestore();
    }
  });

  it('does not forward notifications arriving while a revoked program is stopping', async () => {
    const realClose = Client.prototype.close;
    const resume = Promise.withResolvers<void>();
    let notify: Client['fallbackNotificationHandler'];
    const close = vi.spyOn(Client.prototype, 'close').mockImplementation(async function (this: Client) {
      notify = this.fallbackNotificationHandler;
      await resume.promise;
      await realClose.call(this);
    });
    const heard: unknown[] = [];
    const off = onAppProgramNotification((id, _server, notification) => {
      if (id === 'late-notification') heard.push(notification);
    });
    try {
      await whoami(program('late-notification', 'v1'), 'user:a');
      const stopped = revokeAppPrograms('late-notification');
      expect(notify).toBeDefined();
      await notify!({ method: 'notifications/fixture/late' });
      expect(heard).toEqual([]);
      resume.resolve();
      await stopped;
    } finally {
      resume.resolve();
      await stopAllAppPrograms();
      off();
      close.mockRestore();
    }
  });

  it.each(['person', 'agent'] as const)('revokes an in-flight %s page call without stopping another App', async (caller) => {
    const release = path.join(dir, `page-${caller}-release`);
    const own = program(`page-${caller}`, 'v1', 'held', release);
    const first = await whoami(own, 'user:a');
    const otherRelease = path.join(dir, `other-${caller}-release`);
    const other = program(`other-${caller}`, 'v1', 'held', otherRelease);
    const unaffected = await whoami(other, 'user:b');
    let otherOutcome = 'pending';
    const otherCall = whoami(other, 'user:c').then(value => { otherOutcome = 'completed'; return value; }, () => { otherOutcome = 'interrupted'; return undefined; });
    appProgramRegistry.setSource(() => [own]);
    let started!: () => void;
    const holding = new Promise<void>((resolve) => { started = resolve; });
    const off = onAppProgramNotification((id) => { if (id === own.extensionId) started(); });
    const inFlight = appProgramRegistry.callFromPage(own.extensionId, { name: 'whoami', from: caller === 'person'
      ? { sessionId: 'task-f' } : { agent: 'user:11111111-1111-4111-8111-111111111111', agentSession: 'task-f' } });
    const ended = inFlight.then(() => 'completed', () => 'interrupted');
    try {
      await holding;
      await revokeAppPrograms(own.extensionId);
      expect(await ended).toBe('interrupted');
      await exited('revoked page program exits', first.pid);
      expect(otherOutcome).toBe('pending');
      fs.writeFileSync(otherRelease, '');
      expect((await otherCall)?.pid).toBe(unaffected.pid);
    } finally {
      off();
      fs.writeFileSync(release, '');
      fs.writeFileSync(otherRelease, '');
      await ended;
      await otherCall;
      appProgramRegistry.setSource(() => []);
    }
  });

  it('a revoked startup cannot return to the pool or delete the replacement startup', async () => {
    const realConnect = Client.prototype.connect;
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let connections = 0;
    const connect = vi.spyOn(Client.prototype, 'connect').mockImplementation(async function (this: Client, ...args) {
      await realConnect.apply(this, args);
      const index = connections++;
      if (index < 2) {
        entered[index].resolve();
        await gates[index].promise;
      }
    });
    const target = program('early-revoke', 'v1');
    const old = whoami(target, 'user:a').then(() => 'completed', () => 'interrupted');
    try {
      await entered[0].promise;
      await revokeAppPrograms(target.extensionId);
      const replacement = whoami(target, 'user:b');
      await entered[1].promise;
      gates[0].resolve();
      expect(await old).toBe('interrupted');
      await new Promise((resolve) => setImmediate(resolve));
      // The old finally has run; this call must share the replacement still initializing.
      const shared = whoami(target, 'user:c');
      gates[1].resolve();
      const [b, c] = await Promise.all([replacement, shared]);
      expect(c.pid).toBe(b.pid);
      expect(connections).toBe(2);
      expect(appProgramStatus(target.extensionId).running).toBe(1);
    } finally {
      for (const gate of gates) gate.resolve();
      connect.mockRestore();
      await old;
    }
  });

  it('cancelling one call preserves another task sharing the same program', async () => {
    const release = path.join(dir, 'one-call-release');
    const target = program('one-call', 'v1', 'held', release);
    const first = await whoami(target, 'user:a');
    let started!: () => void;
    const holding = new Promise<void>((resolve) => { started = resolve; });
    const off = onAppProgramNotification((id) => { if (id === target.extensionId) started(); });
    const controller = new AbortController();
    const cancelled = appProgramRegistry.call(target, { name: 'whoami' }, { signal: controller.signal })
      .then(() => 'completed', () => 'interrupted');
    try {
      await holding;
      const other = whoami(target, 'user:b');
      controller.abort(new Error('stop this task'));
      expect(await cancelled).toBe('interrupted');
      expect(alive(first.pid)).toBe(true);
      fs.writeFileSync(release, '');
      expect((await other).pid).toBe(first.pid);
    } finally {
      off();
      fs.writeFileSync(release, '');
      await cancelled;
    }
  });

  it('shows a real MCP tool failure even while the native client process is running, and clears it after a successful call', async () => {
    const target = program('desktop-client', 'v1', 'tool-error');
    const call = () => appProgramRegistry.call(target, { name: 'whoami' }, { signal: new AbortController().signal });
    expect((await call()).isError).toBe(true);
    expect(appProgramStatus('desktop-client')).toMatchObject({ running: 1, lastFailure: { kind: 'tool', stderrTail: 'bootstrapTimedOut' } });
    expect((await call()).isError).not.toBe(true);
    expect(appProgramStatus('desktop-client').lastFailure).toBeNull();
  });
  it('real MCP calls read the new settings in a new process after configuration is saved', async () => {
    const before = { ...program('settings-reader', 'config-1', 'settings'), env: { GUGU_APP_SETTINGS: '{"account":"personal"}' } };
    const first = await whoami(before, 'user:a');
    expect(first.settings).toEqual({ account: 'personal' });
    void retireAppPrograms('settings-reader');
    const after = { ...before, digest: 'config-2', env: { GUGU_APP_SETTINGS: '{"account":"work"}' } };
    const second = await whoami(after, 'user:a');
    expect(second.settings).toEqual({ account: 'work' });
    expect(second.pid).not.toBe(first.pid);
    await exited('old configuration process exits', first.pid);
  });
  it('two sessions share one process and each call carries its own caller', async () => {
    const notes = program('agent-notes', 'v1');
    expect((await appProgramRegistry.tools(notes)).map((tool) => tool.name)).toEqual(['whoami']);
    const a = await whoami(notes, 'user:a');
    const b = await whoami(notes, 'user:b');
    expect(b.pid).toBe(a.pid);
    expect([a.meta?.['gugu/agent'], b.meta?.['gugu/agent']]).toEqual(['user:a', 'user:b']);
    // Each call its own id, minted here: what the program's verbs in that call carry back (program-call.ts).
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect([a.meta?.['gugu/call'], b.meta?.['gugu/call']]).toEqual([expect.stringMatching(UUID), expect.stringMatching(UUID)]);
    expect(b.meta?.['gugu/call']).not.toBe(a.meta?.['gugu/call']);
    expect(appProgramStatus('agent-notes')).toEqual({ running: 1, lastFailure: null });
    // An upgrade is installed: the old version leaves the pool and the next call, from any session, runs the new one.
    void retireAppPrograms('agent-notes');
    expect((await whoami(program('agent-notes', 'v2'), 'conv-a')).pid).not.toBe(a.pid);
    expect(appProgramStatus('agent-notes').running).toBe(1);
    await exited('the retired version exits', a.pid);
  });

  it('installing an upgrade retires the running version: idle at once, busy once its call is answered', async () => {
    const idle = await whoami(program('idle', 'v1'), 'conv-a');
    const release = path.join(dir, 'busy-release');
    const busy = program('busy', 'v1', 'held', release);
    const first = await whoami(busy, 'conv-a');
    // The program says so the moment it has the second call; it answers only once `release` exists.
    const holding = new Promise<void>((resolve) => {
      const off = onAppProgramNotification((appId) => {
        if (appId !== 'busy') return;
        off();
        resolve();
      });
    });
    const inFlight = whoami(busy, 'conv-b');
    await holding;
    void retireAppPrograms('idle');
    void retireAppPrograms('busy');
    await exited('the idle program exits at once', idle.pid);
    expect(alive(first.pid)).toBe(true);
    fs.writeFileSync(release, '');
    expect((await inFlight).pid).toBe(first.pid);
    await exited('the busy program exits once its call is answered', first.pid);
    expect([appProgramStatus('idle').running, appProgramStatus('busy').running]).toEqual([0, 0]);
  });

  it('an uninstall waits on its programs: retiring settles once each has exited, a busy one after its call (10-06)', async () => {
    const idle = await whoami(program('gone-idle', 'v1'), 'conv-a');
    await retireAppPrograms('gone-idle');
    expect(alive(idle.pid)).toBe(false);

    const release = path.join(dir, 'gone-busy-release');
    const busy = program('gone-busy', 'v1', 'held', release);
    const first = await whoami(busy, 'conv-a');
    const holding = new Promise<void>((resolve) => {
      const off = onAppProgramNotification((appId) => {
        if (appId !== 'gone-busy') return;
        off();
        resolve();
      });
    });
    const inFlight = whoami(busy, 'conv-b');
    await holding;
    const retired = retireAppPrograms('gone-busy');
    fs.writeFileSync(release, '');
    expect((await inFlight).pid).toBe(first.pid);
    await retired;
    expect(alive(first.pid)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('a command found on PATH starts: the program has the host PATH (10-06)', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-path-bin-'));
    // Found by its bare name, as `npx` is; the fixture itself is the program.
    const probe = `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(script).href)})\n`;
    fs.writeFileSync(path.join(bin, 'gugu-path-probe'), probe, { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${before ?? ''}`;
    try {
      const onPath = { ...program('on-path', 'v1'), command: 'gugu-path-probe', args: [] };
      expect((await whoami(onPath, 'conv-a')).pid).toBeGreaterThan(0);
    } finally {
      process.env.PATH = before;
    }
  });

  it('stopping takes the whole tree, even a program that ignores stdin closing', async () => {
    // What is proven is that the tree goes after the grace, not the grace's 2 s.
    setAppProgramStopGraceForTesting(50);
    onTestFinished(() => setAppProgramStopGraceForTesting(undefined));
    const log = path.join(dir, 'grandchild.log');
    const { pid } = await whoami(program('tree', 'v1', 'grandchild', log), 'conv-a');
    const grandchild = Number(fs.readFileSync(log, 'utf8').trim());
    expect([alive(pid), alive(grandchild)]).toEqual([true, true]);
    await stopAllAppPrograms();
    await exited('the program and its grandchild are gone', pid, grandchild);
    expect(appProgramStatus('tree')).toEqual({ running: 0, lastFailure: null });
  });

  it('a signal exit kills the whole tree synchronously', async () => {
    const log = path.join(dir, 'grandchild-sync.log');
    const { pid } = await whoami(program('tree-sync', 'v1', 'grandchild', log), 'conv-a');
    const grandchild = Number(fs.readFileSync(log, 'utf8').trim());
    appProgramRegistry.killAllSync();
    await exited('the program and its grandchild are gone', pid, grandchild);
  });

  it('a program that cannot start, or falls over, is seen with its own words until one works', async () => {
    const missing = { ...program('broken', 'v1'), command: path.join(dir, 'no-such-program') };
    await expect(whoami(missing, 'conv-a')).rejects.toThrow(/did not start/);
    expect(appProgramStatus('broken').lastFailure).toMatchObject({ notStarted: true, server: 'broken' });

    await expect(whoami(program('broken', 'v2', 'crash-on-call'), 'conv-a')).rejects.toThrow();
    // The crash is recorded when the process closes — its stderr is read to the end by then.
    const crash = await awaitFact('the crash is recorded', () => {
      const failure = appProgramStatus('broken').lastFailure;
      return failure && !failure.notStarted ? failure : undefined;
    });
    expect(crash).toMatchObject({ notStarted: false, code: 3, said: 'Error: fixture fell over' });

    await whoami(program('broken', 'v3'), 'conv-a');
    expect(appProgramStatus('broken').lastFailure).toBeNull();
  });

  // 10-19 mac1: a program that failed said why, and the catalog said only "Request timed out"; one that never answers is another case.
  it('a program that exits before answering fails in its own words; one running without an answer timed out', async () => {
    await expect(whoami(program('says-why', 'v1', 'fail-at-start'), 'conv-a'))
      .rejects.toThrow(/program says-why did not start: the client this program drives is not installed \(MCP error -32000: Connection closed\)$/);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let settled: Error | undefined;
      void whoami(program('silent', 'v1', 'silent'), 'conv-a').catch((error: Error) => (settled = error));
      while (!settled) {
        await new Promise((resolve) => setImmediate(resolve)); // the program's real I/O
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(settled.message).toMatch(/program silent did not start: timed out: it was running but did not answer within 60 s$/);
    } finally {
      vi.useRealTimers();
    }
  });

  // 10-19: a program that gives agents nothing says why in initialize's instructions; only its first sentence is kept.
  it('keeps the first sentence of what a program says about itself at its start, and nothing for one that says nothing', async () => {
    const says = program('says', 'v1', 'instructions');
    await appProgramRegistry.tools(says);
    expect(appProgramRegistry.instructions(says)).toBe('No search service has a key: fill one in on the settings page.');
    const quiet = program('quiet', 'v1');
    await appProgramRegistry.tools(quiet);
    expect(appProgramRegistry.instructions(quiet)).toBeUndefined();
  });

  // Dogfood (125, omnisearch 10-06): the program stopped idle and started on the settings its page had changed; agents
  // still got the list of the process before it, kept for the version until a ToolListChanged that never came.
  // 10-19: 全能搜索 stopped idle; its page saved a key; agents saw no tools until gugu restarted — the list was its old one.
  // Edited in place (an agent's editor, the App's page through gugu, the program itself): the folder's own mtime does not move.
  it('a program stopped idle whose settings in its data folder then changed: the next listing asks again, starting it', async () => {
    const searcher = program('idle-searcher', 'v1', 'config');
    fs.mkdirSync(path.join(searcher.dataDir, 'conf'), { recursive: true });
    const settings = path.join(searcher.dataDir, 'conf', 'settings.txt');
    fs.writeFileSync(settings, 'searches with: none');
    searcher.args = [script, 'config', settings];
    expect((await appProgramRegistry.tools(searcher)).map((tool) => tool.description)).toEqual(['searches with: none']);
    await stopAllAppPrograms();
    const folderBefore = fs.statSync(path.dirname(settings)).mtimeMs;
    fs.writeFileSync(settings, 'searches with: firecrawl');
    const later = new Date(Date.now() + 2_000);
    fs.utimesSync(settings, later, later);
    expect(fs.statSync(path.dirname(settings)).mtimeMs).toBe(folderBefore);
    expect((await appProgramRegistry.tools(searcher)).map((tool) => tool.description)).toEqual(['searches with: firecrawl']);
    // Unchanged since: the kept list, no program started for it.
    await stopAllAppPrograms();
    fs.writeFileSync(settings, 'searches with: something else');
    fs.utimesSync(settings, later, later);
    expect((await appProgramRegistry.tools(searcher)).map((tool) => tool.description)).toEqual(['searches with: firecrawl']);
  });

  it('retiring an App (its settings changed in gugu, an upgrade) forgets its tool lists too', async () => {
    const settings = path.join(dir, 'settings-retire.txt');
    fs.writeFileSync(settings, 'searches with: none');
    const searcher = program('retired-searcher', 'v1', 'config', settings);
    await appProgramRegistry.tools(searcher);
    await stopAllAppPrograms();
    fs.writeFileSync(settings, 'searches with: exa');
    await retireAppPrograms('retired-searcher');
    expect((await appProgramRegistry.tools(searcher)).map((tool) => tool.description)).toEqual(['searches with: exa']);
  });

  it("a program started anew says its own tool list, not the one before it", async () => {
    const settings = path.join(dir, 'settings.txt');
    fs.writeFileSync(settings, 'searches with: none');
    const searcher = program('searcher', 'v1', 'config', settings);
    expect((await appProgramRegistry.tools(searcher)).map((tool) => tool.description)).toEqual(['searches with: none']);
    await stopAllAppPrograms();
    fs.writeFileSync(settings, 'searches with: tavily');
    await whoami(searcher, 'conv-a');
    expect((await appProgramRegistry.tools(searcher)).map((tool) => tool.description)).toEqual(['searches with: tavily']);
  });

  it('whether agents may use it is read now: uninstalled, switched off and revoked each say why', () => {
    const refusals: (string | null)[] = [];
    refusals.push(appProgramRegistry.agentToolsRefusal('agent-notes'));
    service.agentTools = false;
    refusals.push(appProgramRegistry.agentToolsRefusal('agent-notes'));
    service.enabled = false;
    refusals.push(appProgramRegistry.agentToolsRefusal('agent-notes'));
    service.installed = false;
    refusals.push(appProgramRegistry.agentToolsRefusal('agent-notes'));
    expect(refusals).toEqual([
      null,
      'Extension agent-notes may no longer give agents tools',
      'Extension agent-notes is turned off',
      'App not installed: agent-notes',
    ]);
    Object.assign(service, { installed: true, enabled: true, agentTools: true });
  });
});

describe('an outdated version of a gugu App (its program is a `host` gugu no longer has)', () => {
  const outdated: AppProgram = { extensionId: 'browser-use', server: 'browser-use', digest: 'v0.3', outdated: true,
    command: 'Gugu Browser Use', args: [], env: {}, cwd: os.tmpdir(), dataDir: path.join(os.tmpdir(), 'gugu-outdated-app') };
  const needsUpdate = 'The installed version of the App browser-use is outdated and no longer runs on this version of Gugu. '
    + 'The person must update it from the App market before it can be used.';
  beforeEach(() => appProgramRegistry.setSource(() => [outdated]));
  afterEach(() => appProgramRegistry.setSource(() => []));

  it('shows a recorded failure that says it needs an update, before anything called it', () => {
    expect(appProgramStatus('browser-use')).toEqual({ running: 0, lastFailure: {
      kind: 'outdated', server: 'browser-use', at: expect.any(String), said: needsUpdate, notStarted: true, code: null,
      command: 'Gugu Browser Use', stderrTail: needsUpdate } });
    // Control: another App's status is untouched.
    expect(appProgramStatus('agent-notes').lastFailure).toBeNull();
  });

  it('tells an agent listing or calling its tools, and a page calling it, that the person must update it', async () => {
    await expect(appProgramRegistry.tools(outdated)).rejects.toThrow(needsUpdate);
    await expect(appProgramRegistry.call(outdated, { name: 'browser_navigate', arguments: {} }, { signal: new AbortController().signal }))
      .rejects.toThrow(needsUpdate);
    await expect(appProgramRegistry.callFromPage('browser-use', { name: 'browser_navigate', from: { sessionId: 'task-1' } }))
      .rejects.toThrow(needsUpdate);
    expect(appProgramStatus('browser-use').running).toBe(0);
  });

  it('an App switched off is refused as switched off, not as outdated', async () => {
    service.enabled = false;
    try {
      await expect(appProgramRegistry.tools(outdated)).rejects.toThrow('Extension browser-use is turned off');
    } finally {
      service.enabled = true;
    }
  });
});

describe("an extension's own pages call its programs (#6635)", () => {
  const page = program('page-ext', 'v1', 'visibility');
  beforeEach(() => appProgramRegistry.setSource(() => [page]));
  const fromPage = (name: string, args: Record<string, unknown> = {}) =>
    appProgramRegistry.callFromPage('page-ext', { name, arguments: args, from: { sessionId: 'task-1' } });

  it('MCP Apps visibility: absent means both, otherwise only the callers it names', () => {
    const tool = (visibility?: string[]) => ({ name: 't', inputSchema: { type: 'object' as const }, ...(visibility ? { _meta: { ui: { visibility } } } : {}) });
    expect([toolVisibleTo(tool(), 'model'), toolVisibleTo(tool(), 'app')]).toEqual([true, true]);
    expect([toolVisibleTo(tool(['app']), 'model'), toolVisibleTo(tool(['app']), 'app')]).toEqual([false, true]);
    expect([toolVisibleTo(tool(['model']), 'model'), toolVisibleTo(tool(['model']), 'app')]).toEqual([true, false]);
  });

  it("reaches the process its sessions use, with the host's _meta, never one the page wrote", async () => {
    const agent = await whoami(page, 'user:a');
    const result = await fromPage('whoami', { _meta: { 'gugu/agent': 'user:forged' } });
    const seen = JSON.parse((result.content[0] as { text: string }).text);
    expect(seen.pid).toBe(agent.pid);
    // The page's own: never an agent id, and no session of it either (an App names agents by user:<uuid>).
    expect(seen.meta).toEqual({ 'gugu/caller': 'app', 'gugu/sessionId': 'task-1', 'gugu/call': expect.any(String) });
    expect(seen.args).toEqual({ _meta: { 'gugu/agent': 'user:forged' } });
  });

  it('hands a person page call a task binding without assigning it agent membership', async () => {
    appProgramRegistry.setSource(() => [{ ...page, onGuguNode: true }]);
    const original = programSurfaces.attachProgramSurface;
    const handed = vi.fn();
    const attached = vi.spyOn(programSurfaces, 'attachProgramSurface').mockImplementation((...args) => {
      const surface = original(...args);
      const hand = surface.hand.bind(surface);
      surface.hand = (...input) => { handed(...input); return hand(...input); };
      return surface;
    });
    try {
      await fromPage('whoami');
      expect(handed).toHaveBeenCalledWith(expect.any(String), null, [], [], 'task-1', 'person', expect.any(AbortSignal));
    } finally { attached.mockRestore(); }
  });

  // owner 10-16: a page's program may run on another machine than the page; it is told its session's working copy where
  // it runs, as an agent's call is. Mutation: a page stamp without `gugu/workspaceRoot` fails here.
  it("tells the program the page's session and its working copy on this machine", async () => {
    const result = await appProgramRegistry.callFromPage('page-ext', { name: 'whoami', from: { sessionId: 'task-f' } });
    expect(JSON.parse((result.content[0] as { text: string }).text).meta).toEqual({
      'gugu/caller': 'app', 'gugu/sessionId': 'task-f', 'gugu/workspaceRoot': '/work/f', 'gugu/call': expect.any(String),
    });
  });

  // A Gugu model's menu name rides with its id (gugu/modelLabel); an engine's own model, with no name of its own, adds nothing.
  it('stamps the model menu name beside the model id when the session has one', async () => {
    const agent = 'user:0a000000-0000-4000-8000-0000000000f2';
    const named = await callerMeta({ agentId: 'task-g', agentUserId: agent }, async () => ({ sessionId: 'task-g', workspaceRoot: null, model: 'platform:glm-5.3-flash', modelLabel: 'GLM 5.3 Flash' }));
    // API 69: the agent's face at the backend's public face address, built from the configured backend (vitest.config.ts).
    expect(named).toEqual({ 'gugu/agent': agent, 'gugu/agentFace': 'http://supabase.test.local/functions/v1/face/0a000000-0000-4000-8000-0000000000f2.png', 'gugu/sessionId': 'task-g', 'gugu/model': 'platform:glm-5.3-flash', 'gugu/modelLabel': 'GLM 5.3 Flash' });
    const own = await callerMeta({ agentId: 'task-g', agentUserId: agent }, async () => ({ sessionId: 'task-g', workspaceRoot: null, model: 'gpt-6.1-sol', modelLabel: null }));
    expect(own).not.toHaveProperty('gugu/modelLabel');
  });

  // API 69: an App publishes the face address (the GitHub App's PR stamp), so only a client on the production backend gives
  // one; on staging or a local stack the agent goes without, and the App shows its name alone.
  it('gives the agent face only when the client is on the production backend', async () => {
    const agent = 'user:0a000000-0000-4000-8000-0000000000f2';
    const context = async () => ({ sessionId: 'task-g', workspaceRoot: null, model: null });
    expect(await callerMeta({ agentId: 'task-g', agentUserId: agent }, context))
      .toHaveProperty('gugu/agentFace', 'http://supabase.test.local/functions/v1/face/0a000000-0000-4000-8000-0000000000f2.png');
    serverChannel.value = 'beta';
    try {
      const staging = await callerMeta({ agentId: 'task-g', agentUserId: agent }, context);
      expect(staging).not.toHaveProperty('gugu/agentFace');
      expect(staging).toHaveProperty('gugu/agent', agent);
    } finally {
      serverChannel.value = 'stable';
    }
  });

  // Owner 10-14, review 83fad65916: a page an agent works calls as that agent — stamped exactly as the agent's own tool
  // call is (its agent, session, working copy, model: `callerMeta`, the gateway's), with `gugu/caller: app` and a call id of
  // its own; the host says who, the page never does. Mutation: a page stamp without `gugu/model` fails here.
  it('worked by an agent: stamped key by key as the agent\'s own call, from the app, with a call id of its own', async () => {
    const agent = 'user:0a000000-0000-4000-8000-0000000000f1';
    const own = await callerMeta({ agentId: 'task-f', agentUserId: agent }, async (id) => (id === 'task-f' ? agentSession : null));
    const viaAgent = await appProgramRegistry.call(page, { name: 'whoami', arguments: {}, _meta: own }, { signal: new AbortController().signal });
    const viaPage = await appProgramRegistry.callFromPage('page-ext', { name: 'whoami', from: { agent, agentSession: 'task-f' } });
    const stampOf = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text).meta as Record<string, unknown>;
    const { 'gugu/call': agentCall, ...agentStamp } = stampOf(viaAgent);
    const { 'gugu/call': pageCall, 'gugu/caller': from, ...pageStamp } = stampOf(viaPage);
    expect(agentStamp).toEqual({ 'gugu/agent': agent, 'gugu/agentFace': 'http://supabase.test.local/functions/v1/face/0a000000-0000-4000-8000-0000000000f1.png', 'gugu/sessionId': 'task-f', 'gugu/workspaceRoot': '/work/f', 'gugu/model': 'gpt-6.1-sol' });
    expect(pageStamp).toEqual(agentStamp);
    expect(from).toBe('app');
    expect([agentCall, pageCall]).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(pageCall).not.toBe(agentCall);
  });

  it("calls tools visible to app and refuses the agents' own, unknown tools, and a program it may not run", async () => {
    await expect(fromPage('page_only')).resolves.toMatchObject({ content: [{ type: 'text' }] });
    // 复核 #7300 要改 3: each refusal carries the code a page branches on — the one the other machine passes on too.
    await expect(fromPage('agent_only')).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('tool agent_only is for agents only') });
    await expect(fromPage('nope')).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('program page-ext has no tool nope') });
    await expect(appProgramRegistry.callFromPage('other', { name: 'whoami', from: {} })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('this App has no MCP program') });
    service.agentTools = false;
    await expect(fromPage('page_only')).rejects.toMatchObject({ code: 'denied', message: expect.stringContaining('Extension page-ext may no longer give agents tools') });
    service.agentTools = true;
  });

  it('hands every notification the program sends to listeners, with its extension and program', async () => {
    const heard: unknown[] = [];
    const off = onAppProgramNotification((appId, server, notification) => heard.push({ extensionId: appId, server, notification }));
    await fromPage('page_only');
    off();
    expect(heard).toEqual([{
      extensionId: 'page-ext',
      server: 'page-ext',
      notification: expect.objectContaining({ method: 'notifications/fixture/called', params: { tool: 'page_only' } }),
    }]);
  });
});

// W-21: a program's first write into GUGU_EXTENSION_DATA_DIR hit ENOENT: only a page's readData/writeData made the folder.
describe('a program finds its data folder (#6634 问题 14)', () => {
  it('the data folder exists before the program starts, so its first write lands', async () => {
    const target = program('first-write', 'v1', 'write-data');
    expect(fs.existsSync(target.dataDir)).toBe(false);
    await whoami(target, 'conv-a');
    expect(JSON.parse(fs.readFileSync(path.join(target.dataDir, 'todos.json'), 'utf8'))).toEqual([]);
  });
});
