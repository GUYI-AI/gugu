import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanupManagedAgentVersions, cleanupOldManagedAgentVersions, readManagedAgentVersions, versionsInUse } from './managed-agent-versions';
import { bundledMisePath, managedLauncher } from './mise-installer';
import { managedAgentPrefix, managedMiseBinDir } from './managed-agent-home';

const mocks = vi.hoisted(() => ({ run: vi.fn(), processes: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: { info: mocks.info, warn: mocks.warn } }));
vi.mock('@main/core/pty/pty-env', () => ({ buildAgentEnv: () => ({ ...process.env }) }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.env.GUGU_HOME } }));
vi.mock('../../../../foundation/mise-process', async (original) => ({ ...(await original<typeof import('../../../../foundation/mise-process')>()), runMiseProcess: mocks.run }));
vi.mock('../../../../foundation/enginePidReap', async (original) => ({ ...(await original<typeof import('../../../../foundation/enginePidReap')>()), listLiveProcesses: mocks.processes }));

const target = { kind: 'mise' as const, package: '@vendor/agent', binary: 'agent', backend: { kind: 'platform-archive' as const, executables: {} } };
const installs = () => path.join(managedAgentPrefix(), 'mise', 'data', 'installs', 'http-gugu-agent');
const dir = (version: string) => path.join(installs(), version);
const launcher = () => path.join(managedMiseBinDir(), process.platform === 'win32' ? 'agent.cmd' : 'agent');
let home: string;
let entries: Array<{ version: string; install_path: string; installed: boolean }>;
let uninstallFails: string[];

async function installed(...versions: string[]) {
  for (const version of versions) {
    await mkdir(path.join(dir(version), 'bin'), { recursive: true });
    entries.push({ version, install_path: dir(version), installed: true });
  }
}
async function current(version: string) {
  await writeFile(launcher(), managedLauncher(path.join(dir(version), 'bin', 'agent')));
}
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
  mocks.processes.mockReset().mockResolvedValue([{ pid: 1, ppid: 0, command: '/sbin/init' }]);
  mocks.run.mockReset().mockImplementation(async (_command: string, args: string[]) => {
    if (args[0] === 'ls') return JSON.stringify(entries);
    if (args[0] === 'uninstall') {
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
});
