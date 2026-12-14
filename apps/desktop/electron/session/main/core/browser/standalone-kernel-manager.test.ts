import { describe, expect, it, vi } from 'vitest';
import type { BrowserKernelKind, BrowserKernelProvider } from '@shared/browser-kernel';
import { StandaloneKernelManager } from './standalone-kernel-manager';
import type { StandaloneKernelAsset, StandaloneKernelInstallation, StandaloneKernelProgress } from './standalone-kernel-installer';

const installation = { version: '158.0.1.1', sha256: 'a'.repeat(64), installedBytes: 4096 } as StandaloneKernelInstallation;
const asset = { version: '158.0.1.1', revision: '1', bytes: 2048, sha256: 'a'.repeat(64) } satisfies StandaloneKernelAsset;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture(source: { provider: BrowserKernelProvider; asset: StandaloneKernelAsset | null } = { provider: 'ready', asset }) {
  let selection: BrowserKernelKind = 'builtin';
  let installed: StandaloneKernelInstallation | null = null;
  const completion = deferred<StandaloneKernelInstallation>();
  const install = vi.fn(async (_input: { asset: StandaloneKernelAsset; signal: AbortSignal; progress(value: StandaloneKernelProgress): void }) => {
    const value = await completion.promise;
    installed = value;
    return value;
  });
  const select = vi.fn(async (value: BrowserKernelKind) => { selection = value; });
  const remove = vi.fn(async (selectBuiltin: () => Promise<void>) => { await selectBuiltin(); installed = null; });
  const probe = vi.fn(async () => source);
  const manager = new StandaloneKernelManager({
    source: probe,
    selection: async () => selection,
    select, installation: async () => installed, install, remove,
    reportRepair: vi.fn(),
    failure: (error: unknown) => (String(error).includes('checksum') ? 'verify' as const : 'failed' as const),
  });
  return { manager, probe, install, select, completion, remove, selected: () => selection };
}

describe('standalone kernel consent and cancellation', () => {
  it('reports real download progress but does not persist the new engine until verification completes', async () => {
    const f = fixture();
    expect(f.install).not.toHaveBeenCalled();
    await f.manager.downloadAndSwitch(asset.sha256);
    const input = f.install.mock.calls[0]![0];
    input.progress({ stage: 'downloading', receivedBytes: 1024, totalBytes: 2048 });
    expect(await f.manager.status()).toMatchObject({ selected: 'standalone', phase: 'downloading', receivedBytes: 1024 });
    expect(f.selected()).toBe('builtin');
    await f.manager.downloadAndSwitch(asset.sha256);
    expect(f.install).toHaveBeenCalledOnce();
    f.completion.resolve(installation);
    await vi.waitFor(() => expect(f.selected()).toBe('standalone'));
    await vi.waitFor(async () => expect((await f.manager.status()).phase).toBe('idle'));
    expect(await f.manager.status()).toMatchObject({ installation: { version: '158.0.1.1', installedBytes: 4096 } });
  });

  it('cancels even if the installer resolves late and does not switch the preference', async () => {
    const f = fixture();
    await f.manager.downloadAndSwitch(asset.sha256);
    const cancelling = f.manager.cancel();
    expect(f.install.mock.calls[0]![0].signal.aborted).toBe(true);
    f.completion.resolve(installation);
    await cancelling;
    expect(f.selected()).toBe('builtin');
    expect(await f.manager.status()).toMatchObject({ phase: 'idle', selected: 'builtin', error: null });
  });

  it('a switch back to built-in wins over an installation already committing its preference', async () => {
    const f = fixture();
    const committing = deferred<void>();
    f.select.mockImplementation(async () => { await committing.promise; });
    await f.manager.downloadAndSwitch(asset.sha256);
    f.completion.resolve(installation);
    await vi.waitFor(() => expect(f.select).toHaveBeenCalledWith('standalone'));
    const switching = f.manager.useBuiltin();
    committing.resolve();
    await switching;
    expect(f.select).toHaveBeenLastCalledWith('builtin');
  });

  it('a failed archive leaves the previous preference and exposes the actual error', async () => {
    const f = fixture();
    await f.manager.downloadAndSwitch(asset.sha256);
    f.completion.reject(new Error('checksum mismatch'));
    await vi.waitFor(async () => expect((await f.manager.status()).error).toBe('verify'));
    expect(f.selected()).toBe('builtin');
    expect((await f.manager.status()).installation).toBeNull();
  });

  it('downloads only through a ready Computer Use installer, on a computer Chrome for Testing builds for', async () => {
    for (const [provider, message] of [['missing', 'Computer Use'], ['disabled', 'Computer Use'], ['outdated', 'Computer Use']] as const) {
      const f = fixture({ provider, asset: null });
      await expect(f.manager.downloadAndSwitch(asset.sha256)).rejects.toThrow(message);
      expect(await f.manager.status()).toMatchObject({ provider, supported: false, asset: null, selected: 'builtin' });
    }
    const unsupported = fixture({ provider: 'ready', asset: null });
    await expect(unsupported.manager.downloadAndSwitch(asset.sha256)).rejects.toThrow('not available on this computer');
    expect(unsupported.install).not.toHaveBeenCalled();
    const ready = fixture();
    expect(await ready.manager.status()).toMatchObject({ provider: 'ready', supported: true, asset: { version: '158.0.1.1', downloadBytes: 2048 }, totalBytes: 2048 });
    await ready.manager.downloadAndSwitch(asset.sha256);
    expect(ready.install.mock.calls[0]![0].asset).toBe(asset);
  });

  it('does not delete a browser while it is being installed', async () => {
    const f = fixture();
    await f.manager.downloadAndSwitch(asset.sha256);
    await expect(f.manager.remove()).rejects.toThrow('still being installed');
    expect(f.remove).not.toHaveBeenCalled();
    f.completion.resolve(installation);
    await vi.waitFor(async () => expect((await f.manager.status()).phase).toBe('idle'));
    await f.manager.remove();
    expect(f.select).toHaveBeenLastCalledWith('builtin');
    expect(f.remove).toHaveBeenCalledOnce();
  });

  it('cannot turn a stale version row or a changed pin into consent for a download', async () => {
    const f = fixture();
    await f.manager.downloadAndSwitch(asset.sha256);
    f.completion.resolve(installation);
    await vi.waitFor(async () => expect((await f.manager.status()).phase).toBe('idle'));
    await f.manager.useBuiltin();
    await expect(f.manager.useInstalled('another')).rejects.toThrow('changed');
    await f.manager.useInstalled(installation.version);
    expect(f.selected()).toBe('standalone');
    await f.manager.remove();
    await expect(f.manager.useInstalled(installation.version)).rejects.toThrow('changed');
    await expect(f.manager.downloadAndSwitch('new pin')).rejects.toThrow('changed');
    expect(f.install).toHaveBeenCalledOnce();
    expect(f.selected()).toBe('builtin');
  });

  it.each(['cancel', 'useBuiltin'] as const)('%s wins while info is unresolved', async action => {
    const f = fixture();
    const pending = deferred<{ provider: 'ready'; asset: StandaloneKernelAsset }>();
    f.probe.mockImplementationOnce(() => pending.promise);
    const starting = f.manager.downloadAndSwitch(asset.sha256);
    await vi.waitFor(() => expect(f.probe).toHaveBeenCalledOnce());
    const stop = f.manager[action]();
    pending.resolve({ provider: 'ready', asset });
    await Promise.all([starting, stop]);
    expect(f.install).not.toHaveBeenCalled();
    expect(f.selected()).toBe('builtin');
  });

  it('preserves an installed row, switch-back and removal when info fails', async () => {
    const f = fixture();
    await f.manager.downloadAndSwitch(asset.sha256);
    f.completion.resolve(installation);
    await vi.waitFor(() => expect(f.selected()).toBe('standalone'));
    f.probe.mockRejectedValue(new Error('timeout'));
    expect(await f.manager.status()).toMatchObject({ provider: 'unavailable', installation: { version: installation.version } });
    await f.manager.useBuiltin();
    await f.manager.remove();
    expect(await f.manager.status()).toMatchObject({ selected: 'builtin', installation: null });
  });
});
