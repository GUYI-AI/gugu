import { app } from 'electron';
import { log } from '@main/lib/logger';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { appSettingsService } from '../settings/settings-service';
import type { BrowserKernelAction, BrowserKernelKind, BrowserKernelProvider, BrowserKernelStatus } from '@shared/browser-kernel';
import {
  browserUseInstaller, installStandaloneKernel, readStandaloneKernelAsset, StandaloneInstallerError,
  type StandaloneKernelAsset, type StandaloneKernelInstallation,
} from './standalone-kernel-installer';
import { StandaloneKernelManager } from './standalone-kernel-manager';
import { publishInstallation, readInstallation, removeInstallation } from './standalone-kernel-files';
import { StandaloneBrowserPool, type StandaloneBrowserDriver, type StandalonePoolPage, type StandaloneProfilePage } from './standalone-browser-pool';

/** Device-local installation. Creating the service never downloads or starts Chrome. */
export class StandaloneKernelService {
  private readonly pools = new Set<{ readonly inUse: boolean }>();
  private removing = false;
  private probe?: { digest: string; result: Promise<StandaloneKernelAsset | null> };

  constructor(private readonly root = path.join(app.getPath('userData'), 'BrowserKernels')) {}

  private readonly manager = new StandaloneKernelManager({
    source: () => this.source(),
    selection: () => this.selection(),
    select: async (kernel) => {
      const browser = await appSettingsService.get('browser');
      await appSettingsService.update('browser', { ...browser, kernel });
    },
    installation: () => this.installation(),
    reportRepair: error => log.warn('Standalone browser installation needs repair', { error: String(error) }),
    install: async ({ asset, signal, progress }) => {
      const { program, digest } = browserUseInstaller();
      if (!program) throw new Error('Install and turn on the Browser Use App to download the standalone browser');
      const probe = this.probe;
      if (!digest || digest !== probe?.digest || asset !== await probe.result) {
        throw new Error('The Browser Use installer changed. Review the new download first.');
      }
      await mkdir(this.root, { recursive: true });
      const installation = await installStandaloneKernel({ program, root: this.root, asset, signal, progress,
        beforeSpawn: () => {
          if (browserUseInstaller().digest !== digest) throw new Error('Browser Use changed before installation');
        },
      });
      await publishInstallation(this.root, installation);
      return installation;
    },
    remove: async selectBuiltin => {
      if ([...this.pools].some(pool => pool.inUse)) throw new Error('The standalone browser is still in use');
      this.removing = true;
      try { await removeInstallation(this.root, selectBuiltin); }
      finally { this.removing = false; }
    },
    failure: (error) => {
      log.warn('Standalone browser install failed', { error: String(error) });
      if (!(error instanceof StandaloneInstallerError)) return 'failed';
      return error.code === 'download-failed' ? 'download' : error.code === 'hash-mismatch' ? 'verify' : 'failed';
    },
  });

  /** Every pool using this device installation shares the removal barrier, including hidden reservations. */
  createPool<Page extends StandalonePoolPage, Screen extends StandaloneProfilePage>(options: {
    profilesRoot: string;
    create(input: { profile: string; version: string; executable: string }): StandaloneBrowserDriver<Page, Screen>;
  }): StandaloneBrowserPool<Page, Screen> {
    const assertAvailable = () => {
      if (this.removing) throw new Error('The standalone browser is being removed');
    };
    const pools = this.pools;
    const pool = new class extends StandaloneBrowserPool<Page, Screen> {
      override reserveTab(id: string, partition: string): void {
        assertAvailable();
        super.reserveTab(id, partition);
      }
      override async dispose(): Promise<void> {
        await super.dispose();
        pools.delete(this);
      }
    }({
      ...options,
      installation: async () => {
        assertAvailable();
        const item = await this.installation();
        return item && { version: item.version, executable: item.executablePath };
      },
    });
    pools.add(pool);
    return pool;
  }

  private async source(): Promise<{ provider: BrowserKernelProvider; asset: StandaloneKernelAsset | null }> {
    const { provider, program, digest } = browserUseInstaller();
    if (!program || !digest) {
      this.probe = undefined;
      return { provider, asset: null };
    }
    if (this.probe?.digest !== digest) {
      const result = readStandaloneKernelAsset(program);
      this.probe = { digest, result };
      void result.catch(error => {
        log.warn('Browser Use installer info unavailable', { error: String(error) });
        setTimeout(() => { if (this.probe?.result === result) this.probe = undefined; }, 10_000).unref();
      });
    }
    return { provider, asset: await this.probe.result };
  }

  async selection(): Promise<BrowserKernelKind> {
    return (await appSettingsService.get('browser')).kernel;
  }

  /** The verified install the installer reported, while its completion marker is still there. */
  async installation(): Promise<StandaloneKernelInstallation | null> {
    return readInstallation(this.root);
  }

  status(): Promise<BrowserKernelStatus> { return this.manager.status(); }

  async action(action: BrowserKernelAction): Promise<BrowserKernelStatus> {
    if (typeof action === 'object') {
      if (action.type === 'use-installed') await this.manager.useInstalled(action.version);
      else if (action.type === 'download-and-switch') await this.manager.downloadAndSwitch(action.pin);
      else throw new Error('Unknown browser kernel action');
    } else switch (action) {
      case 'builtin': await this.manager.useBuiltin(); break;
      case 'cancel': await this.manager.cancel(); break;
      case 'remove': await this.manager.remove(); break;
      default: throw new Error('Unknown browser kernel action');
    }
    return this.status();
  }
}

let service: StandaloneKernelService | undefined;
export function standaloneKernelService(): StandaloneKernelService {
  service ??= new StandaloneKernelService();
  return service;
}
