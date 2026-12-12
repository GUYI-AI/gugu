import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StandaloneKernelService } from './standalone-kernel-service';
import { publishInstallation, readInstallation } from './standalone-kernel-files';

const settings = vi.hoisted(() => ({ kernel: 'standalone', update: vi.fn(async (_key: string, value: { kernel: string }) => { settings.kernel = value.kernel; }) }));
const provider = vi.hoisted(() => ({ digest: 'one', info: vi.fn() }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: {} }));
vi.mock('@main/lib/logger', () => ({ log: { warn } }));
vi.mock('../settings/settings-service', () => ({
  appSettingsService: { get: async () => ({ kernel: settings.kernel }), update: settings.update },
}));
vi.mock('./standalone-kernel-installer', () => ({
  browserUseInstaller: () => ({ program: '/same/installer.mjs', provider: 'ready', digest: provider.digest }),
  readStandaloneKernelAsset: provider.info,
}));

let root: string;
let service: StandaloneKernelService;
const partition = 'persist:gugu-browser-profile-shared';
const asset = { version: '155', sha256: 'a'.repeat(64), revision: '1247', bytes: 100 };
const record = () => path.join(root, 'installation.json');
async function install() {
  const directory = path.join(root, 'chromium-1247');
  const executablePath = path.join(directory, 'chrome');
  const item = { ...asset, installedBytes: 123, directory, executablePath };
  await mkdir(directory);
  await writeFile(executablePath, 'chrome', { mode: 0o755 });
  await writeFile(path.join(directory, 'INSTALLATION_COMPLETE'), JSON.stringify({
    browserVersion: item.version, sha256: item.sha256, revision: item.revision,
  }));
  await publishInstallation(root, item);
  return item;
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kernel-service-'));
  settings.kernel = 'standalone';
  settings.update.mockClear();
  warn.mockClear();
  provider.digest = 'one';
  provider.info.mockReset().mockResolvedValue(asset);
  service = new StandaloneKernelService(root);
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

describe('device browser installation', () => {
  it('refreshes the cached pin on an in-place App upgrade without restarting', async () => {
    await Promise.all([service.status(), service.status()]);
    expect(provider.info).toHaveBeenCalledOnce();
    provider.digest = 'two';
    provider.info.mockResolvedValue({ ...asset, version: '156', sha256: 'b'.repeat(64) });
    expect((await service.status()).asset?.version).toBe('156');
    expect(provider.info).toHaveBeenCalledTimes(2);
    await expect(service.action({ type: 'download-and-switch', pin: asset.sha256 })).rejects.toThrow('changed');
  });

  it('publishes only a validated executable and never replaces a good record on failure', async () => {
    const item = await install();
    const previous = await readFile(record(), 'utf8');
    await expect(publishInstallation(root, { ...item, executablePath: record() })).rejects.toThrow();
    expect(await readFile(record(), 'utf8')).toBe(previous);
    expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/\.tmp$/));
    expect((await readInstallation(root))?.version).toBe('155');
    await rm(item.executablePath);
    expect(await service.status()).toMatchObject({ installation: null, needsRepair: true });
  });

  it('refuses an empty marker on both publication and reuse, as Browser Use does', async () => {
    const item = await install();
    await writeFile(path.join(item.directory, 'INSTALLATION_COMPLETE'), '');
    await expect(publishInstallation(root, item)).rejects.toThrow();
    expect(await service.status()).toMatchObject({ installation: null, needsRepair: true });
    await expect(service.action({ type: 'use-installed', version: item.version })).rejects.toThrow();
    expect(settings.update).not.toHaveBeenCalled();
    expect(await service.action('remove')).toMatchObject({ installation: null, needsRepair: false });
  });

  it('logs a read failure once across polls and again after recovery', async () => {
    const item = await install();
    const good = await readFile(record(), 'utf8');
    await writeFile(record(), '{"version":');
    await Promise.all([service.status(), service.status()]);
    expect((await service.status()).needsRepair).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('Standalone browser installation needs repair', {
      error: expect.stringContaining('SyntaxError'),
    });
    await writeFile(record(), good);
    expect((await service.status()).needsRepair).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    await rm(item.executablePath);
    expect((await service.status()).needsRepair).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith('Standalone browser installation needs repair', {
      error: expect.stringContaining('ENOENT'),
    });
  });

  it('makes a truncated record removable instead of losing the settings row', async () => {
    await install();
    await writeFile(record(), '{"version":');
    expect(await service.status()).toMatchObject({ installation: null, needsRepair: true });
    expect(await service.action('remove')).toMatchObject({ installation: null, selected: 'builtin' });
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps switch and remove functional when the installed App cannot answer info', async () => {
    await install();
    provider.info.mockRejectedValue(new Error('timeout'));
    expect(await service.status()).toMatchObject({ provider: 'unavailable', installation: { version: '155' } });
    expect((await service.action('builtin')).selected).toBe('builtin');
    expect((await service.action('remove')).installation).toBeNull();
  });

  it('blocks removal for a hidden reservation and through the last process exit', async () => {
    const item = await install();
    let exited!: () => void;
    const waiting = new Promise<void>(resolve => { exited = resolve; });
    const dispose = vi.fn(() => waiting);
    const pool = service.createPool({
      profilesRoot: root, create: () => ({
        pageFor: async () => ({}), existingPage: async () => null,
        closeSession: async () => undefined, dispose,
      }),
    });
    pool.reserveTab('a', partition);
    await expect(service.action('remove')).rejects.toThrow('still in use');
    await pool.pageFor({ browserId: 'a', partition, signal: new AbortController().signal });
    const closing = pool.closeTab('a');
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    await expect(service.action('remove')).rejects.toThrow('still in use');
    expect(settings.update).not.toHaveBeenCalled();
    expect(await readFile(item.executablePath, 'utf8')).toBe('chrome');
    exited();
    await closing;
    await service.action('remove');
    expect(await readdir(root)).toEqual([]);
    await pool.dispose();
  });

  it('refuses active and incomplete installer locks, then fences new tabs throughout removal', async () => {
    await install();
    const pool = service.createPool({ profilesRoot: root, create: () => { throw new Error('not reached'); } });
    const lock = path.join(root, '.lock');
    for (const owner of [String(process.pid), '']) {
      await writeFile(lock, owner);
      await expect(service.action('remove')).rejects.toThrow('busy');
      expect(await readFile(lock, 'utf8')).toBe(owner);
      expect(settings.update).not.toHaveBeenCalled();
    }
    await writeFile(lock, '999999999');
    settings.update.mockImplementationOnce(async () => {
      expect(await readFile(lock, 'utf8')).toBe(String(process.pid));
      expect(() => pool.reserveTab('a', partition)).toThrow('being removed');
    });
    await service.action('remove');
    expect(await readdir(root)).toEqual([]);
    pool.reserveTab('a', partition);
    await pool.dispose();
  });
});
