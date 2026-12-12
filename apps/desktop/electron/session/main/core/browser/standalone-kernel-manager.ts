import type { BrowserKernelError, BrowserKernelKind, BrowserKernelProvider, BrowserKernelStatus } from '@shared/browser-kernel';
import type { StandaloneKernelAsset, StandaloneKernelInstallation, StandaloneKernelProgress } from './standalone-kernel-installer';

type Dependencies = {
  /** The Browser Use installer, and what it would download here (null: no build for this computer). */
  source(): Promise<{ provider: BrowserKernelProvider; asset: StandaloneKernelAsset | null }>;
  selection(): Promise<BrowserKernelKind>;
  select(value: BrowserKernelKind): Promise<void>;
  installation(): Promise<StandaloneKernelInstallation | null>;
  install(input: { asset: StandaloneKernelAsset; signal: AbortSignal; progress(value: StandaloneKernelProgress): void }): Promise<StandaloneKernelInstallation>;
  remove(): Promise<void>;
  /** Which failure the person is told about; the full error is the caller's to log. */
  failure(error: unknown): BrowserKernelError;
};
type Operation = { cancellation: AbortController; previous: BrowserKernelKind; progress: StandaloneKernelProgress; done: Promise<void> };

/** User consent starts an installation; completion, cancellation and selection changes share one write order. */
export class StandaloneKernelManager {
  private active: Operation | null = null;
  private writes: Promise<unknown> = Promise.resolve();
  private error: BrowserKernelError | null = null;

  constructor(private readonly dependencies: Dependencies) {}

  async status(): Promise<BrowserKernelStatus> {
    const [selected, installation, { provider, asset }] = await Promise.all([
      this.dependencies.selection(), this.dependencies.installation(), this.dependencies.source(),
    ]);
    const active = this.active;
    return {
      provider,
      supported: asset !== null,
      selected: active && !active.cancellation.signal.aborted ? 'standalone' : selected,
      phase: active ? active.cancellation.signal.aborted ? 'cancelling' : active.progress.stage : 'idle',
      asset: asset ? { version: asset.version, downloadBytes: asset.bytes } : null,
      installation: installation ? { version: installation.version, installedBytes: installation.installedBytes } : null,
      receivedBytes: active?.progress.receivedBytes ?? 0,
      totalBytes: active?.progress.totalBytes ?? asset?.bytes ?? 0,
      error: this.error,
    };
  }

  async useBuiltin(): Promise<void> {
    this.active?.cancellation.abort(new Error('Standalone browser download cancelled'));
    await this.write(() => this.dependencies.select('builtin'));
  }

  /** Called after explicit consent, or directly when the inspected version is already installed. */
  async downloadAndSwitch(): Promise<void> {
    await this.write(async () => {
      if (this.active) return;
      this.error = null;
      if (await this.dependencies.installation()) {
        await this.dependencies.select('standalone');
        return;
      }
      const { provider, asset } = await this.dependencies.source();
      if (provider !== 'ready') throw new Error('Install and turn on the Browser Use App to download the standalone browser');
      if (!asset) throw new Error('The standalone browser is not available on this computer');
      const operation: Operation = {
        cancellation: new AbortController(),
        previous: await this.dependencies.selection(),
        progress: { stage: 'downloading', receivedBytes: 0, totalBytes: asset.bytes },
        done: Promise.resolve(),
      };
      this.active = operation;
      operation.done = Promise.resolve().then(async () => {
        await this.dependencies.install({ asset, signal: operation.cancellation.signal, progress: value => {
          if (this.active === operation && !operation.cancellation.signal.aborted) operation.progress = value;
        } });
        await this.write(async () => {
          if (this.active === operation && !operation.cancellation.signal.aborted) await this.dependencies.select('standalone');
        });
      }).catch(error => {
        if (!operation.cancellation.signal.aborted) this.error = this.dependencies.failure(error);
      }).finally(() => { if (this.active === operation) this.active = null; });
    });
  }

  async cancel(): Promise<void> {
    const operation = this.active;
    operation?.cancellation.abort(new Error('Standalone browser download cancelled'));
    if (operation) await this.write(() => this.dependencies.select(operation.previous));
    await operation?.done;
  }

  async remove(): Promise<void> {
    await this.write(async () => {
      if (this.active) throw new Error('The standalone browser is still being installed');
      // Preferences change before removal; profiles and existing built-in tabs are never removed here.
      await this.dependencies.select('builtin');
      await this.dependencies.remove();
      this.error = null;
    });
  }

  private write<T>(action: () => Promise<T>): Promise<T> {
    const next = this.writes.catch(() => undefined).then(action);
    this.writes = next;
    return next;
  }
}
