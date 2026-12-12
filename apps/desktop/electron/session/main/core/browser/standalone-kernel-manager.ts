import type { BrowserKernelError, BrowserKernelKind, BrowserKernelProvider, BrowserKernelStatus } from '@shared/browser-kernel';
import type { StandaloneKernelAsset, StandaloneKernelInstallation, StandaloneKernelProgress } from './standalone-kernel-installer';

type Dependencies = {
  /** The Computer Use installer, and what it would download here (null: no build for this computer). */
  source(): Promise<{ provider: BrowserKernelProvider; asset: StandaloneKernelAsset | null }>;
  selection(): Promise<BrowserKernelKind>;
  select(value: BrowserKernelKind): Promise<void>;
  installation(): Promise<StandaloneKernelInstallation | null>;
  reportRepair(error: unknown): void;
  install(input: { asset: StandaloneKernelAsset; signal: AbortSignal; progress(value: StandaloneKernelProgress): void }): Promise<StandaloneKernelInstallation>;
  remove(selectBuiltin: () => Promise<void>): Promise<void>;
  /** Which failure the person is told about; the full error is the caller's to log. */
  failure(error: unknown): BrowserKernelError;
};
type Operation = { cancellation: AbortController; previous: BrowserKernelKind; progress: StandaloneKernelProgress; done: Promise<void> };

/** User consent starts an installation; completion, cancellation and selection changes share one write order. */
export class StandaloneKernelManager {
  private intent = 0;
  private active: Operation | null = null;
  private writes: Promise<unknown> = Promise.resolve();
  private error: BrowserKernelError | null = null;
  private repairReported = false;

  constructor(private readonly dependencies: Dependencies) {}

  private async installationStatus() {
    try {
      const installation = await this.dependencies.installation();
      this.repairReported = false;
      return { installation, needsRepair: false };
    } catch (error) {
      if (!this.repairReported) this.dependencies.reportRepair(error);
      this.repairReported = true;
      return { installation: null, needsRepair: true };
    }
  }

  async status(): Promise<BrowserKernelStatus> {
    const [selected, { installation, needsRepair }, { provider, asset }] = await Promise.all([
      this.dependencies.selection(),
      this.installationStatus(),
      this.dependencies.source().catch(() => ({ provider: 'unavailable' as const, asset: null })),
    ]);
    const active = this.active;
    return {
      provider,
      supported: asset !== null,
      selected: active && !active.cancellation.signal.aborted ? 'standalone' : selected,
      phase: active ? active.cancellation.signal.aborted ? 'cancelling' : active.progress.stage : 'idle',
      asset: asset ? { version: asset.version, downloadBytes: asset.bytes, pin: asset.sha256 } : null,
      installation: installation ? { version: installation.version, installedBytes: installation.installedBytes } : null,
      receivedBytes: active?.progress.receivedBytes ?? 0,
      totalBytes: active?.progress.totalBytes ?? asset?.bytes ?? 0,
      needsRepair,
      error: this.error ?? (needsRepair || provider === 'unavailable' ? 'failed' : null),
    };
  }

  async useBuiltin(): Promise<void> {
    ++this.intent;
    this.active?.cancellation.abort(new Error('Standalone browser download cancelled'));
    await this.write(() => this.dependencies.select('builtin'));
  }

  /** A stale installed row may never confer permission to download. */
  async useInstalled(version: string): Promise<void> {
    const intent = this.intent;
    await this.write(async () => {
      if (this.active || intent !== this.intent) return;
      const installed = await this.dependencies.installation();
      if (intent !== this.intent) return;
      if (!installed || installed.version !== version) throw new Error('The installed browser changed. Check the version again.');
      await this.dependencies.select('standalone');
      this.error = null;
    });
  }

  /** Only the archive named by the confirmation may start. Cancellation covers the queued probes too. */
  async downloadAndSwitch(pin: string): Promise<void> {
    const intent = this.intent;
    await this.write(async () => {
      if (this.active || intent !== this.intent) return;
      this.error = null;
      const { provider, asset } = await this.dependencies.source();
      if (intent !== this.intent) return;
      if (provider !== 'ready') throw new Error('Install and turn on the Computer Use App to download the standalone browser');
      if (!asset) throw new Error('The standalone browser is not available on this computer');
      if (!pin || asset.sha256 !== pin) throw new Error('The browser download changed. Review the new download first.');
      const installed = await this.dependencies.installation();
      if (intent !== this.intent) return;
      if (installed) {
        if (installed.sha256 !== pin) throw new Error('The installed browser changed. Check the version again.');
        await this.dependencies.select('standalone');
        return;
      }
      const previous = await this.dependencies.selection();
      if (intent !== this.intent) return;
      const operation: Operation = {
        cancellation: new AbortController(),
        previous,
        progress: { stage: 'downloading', receivedBytes: 0, totalBytes: asset.bytes },
        done: Promise.resolve(),
      };
      this.active = operation;
      operation.done = Promise.resolve().then(async () => {
        operation.cancellation.signal.throwIfAborted();
        await this.dependencies.install({ asset, signal: operation.cancellation.signal, progress: value => {
          if (this.active === operation && !operation.cancellation.signal.aborted) operation.progress = value;
        } });
        await this.write(async () => {
          if (this.active === operation && intent === this.intent && !operation.cancellation.signal.aborted) await this.dependencies.select('standalone');
        });
      }).catch(error => {
        if (!operation.cancellation.signal.aborted) this.error = this.dependencies.failure(error);
      }).finally(() => { if (this.active === operation) this.active = null; });
    });
  }

  async cancel(): Promise<void> {
    ++this.intent;
    const operation = this.active;
    operation?.cancellation.abort(new Error('Standalone browser download cancelled'));
    if (operation) await this.write(() => this.dependencies.select(operation.previous));
    await operation?.done;
  }

  async remove(): Promise<void> {
    await this.write(async () => {
      if (this.active) throw new Error('The standalone browser is still being installed');
      // Preferences change before removal; profiles and existing built-in tabs are never removed here.
      await this.dependencies.remove(() => this.dependencies.select('builtin'));
      this.error = null;
    });
  }

  private write<T>(action: () => Promise<T>): Promise<T> {
    const next = this.writes.catch(() => undefined).then(action);
    this.writes = next;
    return next;
  }
}
