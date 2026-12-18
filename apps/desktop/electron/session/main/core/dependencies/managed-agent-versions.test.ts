import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cleanupManagedAgentVersions, cleanupOldManagedAgentVersions, launchMayRemoveUnregistered, readManagedAgentVersions, versionsInUse } from './managed-agent-versions';
import { bundledMisePath, managedLauncher } from './mise-installer';
import { managedAgentPrefix, managedMiseBinDir } from './managed-agent-home';

const mocks = vi.hoisted(() => ({ run: vi.fn(), processes: vi.fn(), info: vi.fn(), warn: vi.fn(), publication: { held: false, entered: 0 }, tmux: vi.fn() }));
vi.mock('@main/core/pty/tmux-session-name', () => ({ listTmuxSessionNames: mocks.tmux }));
vi.mock('@main/core/execution-context/local-execution-context', () => ({ LocalExecutionContext: class {} }));
vi.mock('@main/lib/logger', () => ({ log: { info: mocks.info, warn: mocks.warn } }));
vi.mock('@main/core/pty/pty-env', () => ({ buildAgentEnv: () => ({ ...process.env }) }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.env.GUGU_HOME } }));
vi.mock('../../../../foundation/mise-process', async (original) => ({ ...(await original<typeof import('../../../../foundation/mise-process')>()), runMiseProcess: mocks.run }));
vi.mock('./managed-launcher-publication', async (original) => {
  const actual = await original<typeof import('./managed-launcher-publication')>();
  return {
    ...actual,
    withManagedLauncherPublication: <T>(work: (assertOwned: () => void) => Promise<T>) => actual.withManagedLauncherPublication(async assertOwned => {
      mocks.publication.held = true; mocks.publication.entered++;
      try { return await work(assertOwned); } finally { mocks.publication.held = false; }
    }),
  };
});
vi.mock('../../../../foundation/enginePidReap', async (original) => ({ ...(await original<typeof import('../../../../foundation/enginePidReap')>()), listLiveProcesses: mocks.processes }));

const target = { kind: 'mise' as const, package: '@vendor/agent', binary: 'agent', backend: { kind: 'platform-archive' as const, executables: {} } };
const installs = () => path.join(managedAgentPrefix(), 'mise', 'data', 'installs', 'http-gugu-agent');
const dir = (version: string) => path.join(installs(), version);
const launcher = () => path.join(managedMiseBinDir(), process.platform === 'win32' ? 'agent.cmd' : 'agent');
let home: string;
let entries: Array<{ version: string; install_path: string; installed: boolean }>;
let uninstallFails: string[];

// Published by this release: every version directory has its session registry.
async function installed(...versions: string[]) {
  for (const version of versions) {
    await mkdir(path.join(dir(version), 'bin'), { recursive: true });
    await mkdir(path.join(dir(version), '.gugu-sessions'), { recursive: true });
    entries.push({ version, install_path: dir(version), installed: true });
  }
}
async function current(version: string) {
  await writeFile(launcher(), managedLauncher(path.join(dir(version), 'bin', 'agent')));
}
// Published by an earlier release: no registry.
async function installedBefore(...versions: string[]) {
  for (const version of versions) {
    await mkdir(path.join(dir(version), 'bin'), { recursive: true });
    entries.push({ version, install_path: dir(version), installed: true });
  }
}
const register = (version: string, pid: number) => writeFile(path.join(dir(version), '.gugu-sessions', String(pid)), '');
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;
const uninstalled = () => mocks.run.mock.calls.filter(call => call[1][0] === 'uninstall').map(call => call[1][1]);

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'gugu managed versions '));
  vi.stubEnv('GUGU_HOME', home);
  await mkdir(path.dirname(bundledMisePath()), { recursive: true });
  await writeFile(bundledMisePath(), 'bundled engine');
  await mkdir(path.join(managedAgentPrefix(), 'mise', 'operations', 'agent'), { recursive: true });
  await mkdir(managedMiseBinDir(), { recursive: true });
  entries = [];
  uninstallFails = [];
  mocks.info.mockClear(); mocks.warn.mockClear();
  mocks.publication.held = false; mocks.publication.entered = 0; mocks.tmux.mockReset();
  mocks.processes.mockReset().mockResolvedValue([{ pid: 1, ppid: 0, command: '/sbin/init' }]);
  mocks.run.mockReset().mockImplementation(async (_command: string, args: string[]) => {
    if (args[0] === 'ls') return JSON.stringify(entries);
    if (args[0] === 'uninstall') {
      if (!mocks.publication.held) throw new Error('uninstall outside the publication lock');
      const version = args[1]!.slice('http:gugu-agent@'.length);
      if (uninstallFails.includes(version)) throw new Error('Access is denied');
      await rm(dir(version), { recursive: true, force: true });
      entries = entries.filter(entry => entry.version !== version);
      return '';
    }
    throw new Error('Unexpected mise operation: ' + args.join(' '));
  });
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

describe('automatic cleanup of old managed versions', () => {
  it('removes every old version and keeps the current one', async () => {
    await installed('0.172.0-official-' + 'a'.repeat(32), '0.175.1-official-' + 'b'.repeat(32), '0.177.4-official-' + 'c'.repeat(32));
    await current('0.177.4-official-' + 'c'.repeat(32));
    const result = await cleanupManagedAgentVersions(target);
    expect(uninstalled()).toEqual(['http:gugu-agent@0.172.0-official-' + 'a'.repeat(32), 'http:gugu-agent@0.175.1-official-' + 'b'.repeat(32)]);
    expect(result.failed).toEqual([]);
    expect(result.snapshot).toEqual({ currentVersion: '0.177.4-official-' + 'c'.repeat(32), versions: ['0.177.4-official-' + 'c'.repeat(32)], inUse: [] });
  });

  it('keeps an old version a live process runs from and reports it as in use', async () => {
    await installed('1.0.0', '1.1.0', '1.2.0');
    await current('1.2.0');
    mocks.processes.mockResolvedValue([{ pid: 40, ppid: 1, command: path.join(dir('1.1.0'), 'bin', 'agent') + ' app-server' }]);
    const result = await cleanupManagedAgentVersions(target);
    expect(uninstalled()).toEqual(['http:gugu-agent@1.0.0']);
    expect(result.removed).toEqual(['1.0.0']);
    expect(result.snapshot.inUse).toEqual(['1.1.0']);
    expect(result.snapshot.versions).toEqual(['1.1.0', '1.2.0']);
  });

  it('a directory boundary: a process in 1.0.0-patch does not keep 1.0.0', async () => {
    await installed('1.0.0', '1.0.0-patch', '2.0.0');
    await current('2.0.0');
    const processes = [{ pid: 40, ppid: 1, command: path.join(dir('1.0.0-patch'), 'bin', 'agent') }];
    expect(await versionsInUse(entries.slice(0, 2), processes)).toEqual(['1.0.0-patch']);
  });

  it('an unreadable process table removes nothing and is logged, not thrown', async () => {
    await installed('1.0.0', '1.1.0');
    await current('1.1.0');
    mocks.processes.mockRejectedValue(new Error('ps failed'));
    await expect(cleanupOldManagedAgentVersions(target, 'install')).resolves.toBeUndefined();
    expect(uninstalled()).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'), expect.objectContaining({ binary: 'agent', trigger: 'install', error: expect.stringContaining('ps failed') }));
  });

  it('a removal that fails is logged with its version and tried again next time', async () => {
    await installed('1.0.0', '1.1.0');
    await current('1.1.0');
    uninstallFails = ['1.0.0'];
    await cleanupOldManagedAgentVersions(target, 'launch');
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'), expect.objectContaining({ trigger: 'launch', failed: [{ version: '1.0.0', error: 'Access is denied' }] }));
    uninstallFails = [];
    await cleanupOldManagedAgentVersions(target, 'launch');
    expect(entries.map(entry => entry.version)).toEqual(['1.1.0']);
  });

  it('an agent Gugu never installed here is left alone without a warning', async () => {
    await rm(path.join(managedAgentPrefix(), 'mise', 'operations', 'agent'), { recursive: true });
    await cleanupOldManagedAgentVersions(target, 'launch');
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('the settings reading names only the old versions still in use', async () => {
    await installed('1.0.0', '1.1.0');
    await current('1.1.0');
    mocks.processes.mockResolvedValue([{ pid: 40, ppid: 1, command: path.join(dir('1.0.0'), 'bin', 'agent') }]);
    expect(await readManagedAgentVersions(target)).toEqual({ currentVersion: '1.1.0', versions: ['1.0.0', '1.1.0'], inUse: ['1.0.0'] });
    expect(uninstalled()).toEqual([]);
  });

  it('takes the shared publication lock once per removal, not across all of them', async () => {
    await installed('1.0.0', '1.1.0', '1.2.0', '2.0.0');
    await current('2.0.0');
    await cleanupManagedAgentVersions(target);
    expect(uninstalled()).toHaveLength(3);
    // One lock per removal, one for the "nothing left" decision, one for the final reading.
    expect(mocks.publication.entered).toBe(5);
  });

  it('decides each removal on a fresh reading: a version a session starts using meanwhile is kept', async () => {
    await installed('1.0.0', '1.1.0', '2.0.0');
    await current('2.0.0');
    const run = mocks.run.getMockImplementation()!;
    mocks.run.mockImplementation(async (command: string, args: string[]) => {
      const value = await run(command, args);
      if (args[0] === 'uninstall') mocks.processes.mockResolvedValue([{ pid: 41, ppid: 1, command: path.join(dir('1.1.0'), 'bin', 'agent') }]);
      return value;
    });
    const result = await cleanupManagedAgentVersions(target);
    expect(result.removed).toEqual(['1.0.0']);
    expect(result.snapshot.inUse).toEqual(['1.1.0']);
  });
});

describe.runIf(process.platform !== 'win32')('the session registry', () => {
  beforeEach(async () => { await installed('1.0.0', '1.1.0', '2.0.0'); await current('2.0.0'); });

  it('keeps a version a live registered session runs from even when its command line shows only a name (pi)', async () => {
    mocks.processes.mockResolvedValue([{ pid: process.pid, ppid: 1, command: 'pi' }]);
    await register('1.0.0', process.pid);
    const result = await cleanupManagedAgentVersions(target);
    expect(result.snapshot.inUse).toEqual(['1.0.0']);
    expect(result.removed).toEqual(['1.1.0']);
  });

  it("counts another user's live pid (EPERM) as alive", async () => {
    await register('1.1.0', 1);
    const result = await cleanupManagedAgentVersions(target);
    expect(result.snapshot.inUse).toEqual(['1.1.0']);
  });

  it('removes a version whose registered sessions have all ended', async () => {
    await register('1.0.0', deadPid());
    const result = await cleanupManagedAgentVersions(target);
    expect(result.removed).toEqual(['1.0.0', '1.1.0']);
  });

  it("drops the current version's ended registrations and keeps its live ones", async () => {
    const ended = deadPid();
    await register('2.0.0', ended); await register('2.0.0', process.pid);
    await cleanupManagedAgentVersions(target);
    expect((await readdir(path.join(dir('2.0.0'), '.gugu-sessions'))).sort()).toEqual([String(process.pid)]);
  });

  it('an unreadable registry removes nothing and is logged, not thrown', async () => {
    await rm(path.join(dir('1.0.0'), '.gugu-sessions'), { recursive: true });
    await writeFile(path.join(dir('1.0.0'), '.gugu-sessions'), 'not a directory');
    await cleanupOldManagedAgentVersions(target, 'launch', true);
    expect(uninstalled()).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'), expect.objectContaining({ error: expect.stringContaining('ENOTDIR') }));
    await expect(readManagedAgentVersions(target)).rejects.toThrow('ENOTDIR');
  });
});

describe.runIf(process.platform !== 'win32')('versions published before the registry (@@@unregistered-transition)', () => {
  beforeEach(async () => { await installedBefore('1.0.0'); await installed('1.1.0', '2.0.0'); await current('2.0.0'); });

  it('a current version without a registry is not given one by the cleanup', async () => {
    entries = []; await installedBefore('3.0.0'); await current('3.0.0');
    await cleanupManagedAgentVersions(target);
    await expect(readdir(path.join(dir('3.0.0'), '.gugu-sessions'))).rejects.toThrow('ENOENT');
  });

  it('are kept after an upgrade and named in the log', async () => {
    await cleanupOldManagedAgentVersions(target, 'install');
    expect(uninstalled()).toEqual(['http:gugu-agent@1.1.0']);
    expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining('cleaned up'), expect.objectContaining({ trigger: 'install', unregisteredKept: ['1.0.0'] }));
  });

  it('are removed at launch when no Gugu tmux session runs', async () => {
    mocks.tmux.mockResolvedValue(new Set());
    await cleanupOldManagedAgentVersions(target, 'launch', await launchMayRemoveUnregistered());
    expect(entries.map(entry => entry.version)).toEqual(['2.0.0']);
  });

  it('are kept at launch while a Gugu tmux session runs, with the reason logged', async () => {
    mocks.tmux.mockResolvedValue(new Set(['gugu-pty-abc']));
    await cleanupOldManagedAgentVersions(target, 'launch', await launchMayRemoveUnregistered());
    expect(entries.map(entry => entry.version)).toEqual(['1.0.0', '2.0.0']);
    expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining('tmux sessions are running'), { tmuxSessions: 1 });
  });

  it('are kept at launch when the tmux sessions cannot be read', async () => {
    mocks.tmux.mockRejectedValue(new Error('cannot list tmux sessions'));
    expect(await launchMayRemoveUnregistered()).toBe(false);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'), expect.objectContaining({ error: expect.stringContaining('cannot list') }));
  });
});

describe('versionsInUse on Windows paths', () => {
  const install = 'C:\\Users\\Ann\\.gugu\\agents\\mise\\data\\installs\\http-gugu-agent\\';
  const entry = (version: string, installPath = install + version) => ({ version, install_path: installPath, installed: true });
  const proc = (command: string) => [{ pid: 7, ppid: 1, command }];

  it('matches regardless of letter case', async () => {
    expect(await versionsInUse([entry('1.0.0')], proc('c:\\users\\ann\\.GUGU\\agents\\mise\\data\\installs\\http-gugu-agent\\1.0.0\\bin\\agent.exe app-server'), 'win32')).toEqual(['1.0.0']);
  });

  it('compares backslash directories with their boundary: 1.0.0-patch does not keep 1.0.0', async () => {
    expect(await versionsInUse([entry('1.0.0'), entry('1.0.0-patch')], proc(install + '1.0.0-patch\\bin\\agent.exe'), 'win32')).toEqual(['1.0.0-patch']);
    expect(await versionsInUse([entry('1.0.0')], proc('C:\\other\\1.0.0\\agent.exe'), 'win32')).toEqual([]);
  });

  it('normalizes .. in the recorded install path', async () => {
    expect(await versionsInUse([entry('1.0.0', install + 'x\\..\\1.0.0')], proc(install + '1.0.0\\agent.exe'), 'win32')).toEqual(['1.0.0']);
  });
});
