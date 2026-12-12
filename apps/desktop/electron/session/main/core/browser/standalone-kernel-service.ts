import { app } from 'electron';
import { log } from '@main/lib/logger';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { appSettingsService } from '../settings/settings-service';
import type { BrowserKernelAction, BrowserKernelKind, BrowserKernelProvider, BrowserKernelStatus } from '@shared/browser-kernel';
import {
  browserUseInstaller, installStandaloneKernel, readStandaloneKernelAsset, StandaloneInstallerError,
  type StandaloneKernelAsset, type StandaloneKernelInstallation,
} from './standalone-kernel-installer';
import { StandaloneKernelManager } from './standalone-kernel-manager';

const RECORD = 'installation.json';

/** Device-local installation. Creating the service never downloads or starts Chrome. */
class StandaloneKernelService {
  private readonly root = path.join(app.getPath('userData'), 'BrowserKernels');
  /** `info` per installer program (one per installed Browser Use version): the status is read twice a second. */
  private readonly assets = new Map<string, Promise<StandaloneKernelAsset | null>>();
  private readonly manager = new StandaloneKernelManager({
    source: () => this.source(),
    selection: () => this.selection(),
    select: async (kernel) => {
      const browser = await appSettingsService.get('browser');
      await appSettingsService.update('browser', { ...browser, kernel });
    },
    installation: () => this.installation(),
    install: async ({ asset, signal, progress }) => {
      const { program } = browserUseInstaller();
      if (!program) throw new Error('Install and turn on the Browser Use App to download the standalone browser');
      await mkdir(this.root, { recursive: true });
      const installation = await installStandaloneKernel({ program, root: this.root, asset, signal, progress });
      await writeFile(path.join(this.root, RECORD), JSON.stringify(installation));
      return installation;
    },
    // The folder holds only installed browsers: profiles live elsewhere. Nothing runs Chrome from it yet.
    remove: () => rm(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
    failure: (error) => {
      log.warn('Standalone browser install failed', { error: String(error) });
      if (!(error instanceof StandaloneInstallerError)) return 'failed';
      return error.code === 'download-failed' ? 'download' : error.code === 'hash-mismatch' ? 'verify' : 'failed';
    },
  });

  private async source(): Promise<{ provider: BrowserKernelProvider; asset: StandaloneKernelAsset | null }> {
    const { provider, program } = browserUseInstaller();
    if (!program) return { provider, asset: null };
    let asset = this.assets.get(program);
    if (!asset) {
      asset = readStandaloneKernelAsset(program);
      this.assets.set(program, asset);
      asset.catch(() => this.assets.delete(program));
    }
    return { provider, asset: await asset };
  }

  async selection(): Promise<BrowserKernelKind> {
    return (await appSettingsService.get('browser')).kernel;
  }

  /** The verified install the installer reported, while its completion marker is still there. */
  async installation(): Promise<StandaloneKernelInstallation | null> {
    const record = await readFile(path.join(this.root, RECORD), 'utf8').catch(() => null);
    if (!record) return null;
    const installation = JSON.parse(record) as StandaloneKernelInstallation;
    const complete = await access(path.join(installation.directory, 'INSTALLATION_COMPLETE')).then(() => true, () => false);
    return complete ? installation : null;
  }

  status(): Promise<BrowserKernelStatus> { return this.manager.status(); }

  async action(action: BrowserKernelAction): Promise<BrowserKernelStatus> {
    switch (action) {
      case 'builtin': await this.manager.useBuiltin(); break;
      case 'download-and-switch': await this.manager.downloadAndSwitch(); break;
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
