import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppBundleAction, AppPutAction } from '@gugu/session-core/session-record/contract';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';

/** Two computers of one person, each with its own Apps folder: `desk` puts its App on `server`. */

const here = vi.hoisted(() => ({ name: 'desk', services: {} as Record<string, unknown>, base: '', silent: '' }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => here.base } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
vi.mock('./apps-root', () => ({ appsService: () => here.services[here.name] }));
const fromMarket = vi.hoisted(() => vi.fn());
vi.mock('./app-after-install', () => ({ applyInstalledApp: vi.fn() }));
vi.mock('./app-bridge-relay', () => ({ actInWindow: vi.fn(), announceInstalledChanged: async () => 'shown', requestAppInstallConsent: vi.fn(() => { throw new Error('asked'); }) }));
vi.mock('./market-ranking', () => ({ recordMarketInstall: async () => {} }));
vi.mock('./app-market-install', () => ({ installAppFromMarket: fromMarket }));
vi.mock('./app-files', () => ({ ownAgentDevice: async (agent: string) => (agent === 'user:there' ? 'server' : null) }));

/** What runs `run` as computer `name`, and back. */
async function on<T>(name: string, run: () => Promise<T>): Promise<T> {
  const was = here.name;
  here.name = name;
  try { return await run(); } finally { here.name = was; }
}
vi.mock('../session-extension-services', () => ({
  remoteMachines: async () => () => ({
    isThisDevice: async (id: string) => id === here.name,
    appPut: (app: { extensionId: string; extensionName: string }, device: string, action: AppPutAction) => {
      const from = here.name;
      return on(device, async () => (await import('./app-on-computer')).answerAppPut({ kind: 'app', deviceId: from, deviceLabel: from, ...app }, action));
    },
    // The asked computer reads its Apps as the call starts, so the switch is over before anything else here runs.
    appBundle: async (app: { extensionId: string }, device: string, action: AppBundleAction) => {
      const { answerAppBundle } = await import('./app-on-computer');
      if (device === here.silent) throw new Error(`${device} did not answer`);
      const was = here.name;
      here.name = device;
      const part = answerAppBundle(app.extensionId, action);
      here.name = was;
      return part;
    },
  }),
}));

const { AppsService } = await import('./apps-service');
const { installOn, answerAppPut } = await import('./app-on-computer');
const { appKey } = await import('@shared/extensions/app-identity');

/** What computer `name` sends when it puts its copy on another, and that request arriving. */
function putFrom(name: string) {
  const apps = service(name);
  const { manifest, manifestDigest } = apps.get('notes');
  return answerAppPut({ kind: 'app', deviceId: name, deviceLabel: name, extensionId: 'notes', extensionName: manifest.name }, {
    action: 'app_put', origin: 'folder', version: manifest.version, digest: manifestDigest, key: appKey(apps.identityOf('notes')!), publisher: apps.publishers().notes,
  });
}

const service = (name: string) => here.services[name] as InstanceType<typeof AppsService>;

function install(name: string, version: string, publisher = 'user-1'): void {
  const dir = path.join(here.base, 'source', `${publisher}-${version}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'notes', name: 'Notes', author: 'someone', version, apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions: { capabilities: ['files:read', 'files:write'] },
    contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
  }));
  writeFileSync(path.join(dir, 'index.html'), `<p>${version}</p>`);
  service(name).installFromDirectory(dir, service(name).inspectDirectory(dir).manifestDigest, 'folder', { id: publisher, name: publisher });
}

beforeEach(() => {
  here.name = 'desk';
  here.silent = '';
  fromMarket.mockReset();
  here.base = mkdtempSync(path.join(tmpdir(), 'gugu-app-on-computer-'));
  here.services = Object.fromEntries(['desk', 'laptop', 'server'].map((name) => [name, new AppsService(path.join(here.base, name))]));
});

describe('gugu.installOn', () => {
  it('installs it on the agent\'s computer as an App agreed to there, without what was taken back here', async () => {
    install('desk', '1.0.0');
    service('desk').setPermissionGranted('notes', 'files:write', false);
    await expect(installOn('notes', { agent: 'user:there' })).resolves.toEqual({ installed: true });
    expect(service('server').get('notes').manifestDigest).toBe(service('desk').get('notes').manifestDigest);
    expect(service('server').identityOf('notes')).toEqual(service('desk').identityOf('notes'));
    expect(service('server').revokedPermissions('notes')).toEqual([]);
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: false });
  });

  it('keeps what was taken back there when it brings the App up', async () => {
    install('server', '1.0.0');
    service('server').setPermissionGranted('notes', 'files:write', false);
    install('desk', '1.1.0');
    await installOn('notes', { device: 'device:server' });
    expect(service('server').revokedPermissions('notes')).toEqual(['files:write']);
  });

  it('brings an older version there up, and leaves a newer one', async () => {
    install('server', '1.0.0');
    install('desk', '1.1.0');
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: true });
    expect(service('server').get('notes').manifest.version).toBe('1.1.0');
    install('server', '2.0.0');
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: false });
    expect(service('server').get('notes').manifest.version).toBe('2.0.0');
  });

  it('has a market App installed from the market there, the yes given to these bytes', async () => {
    const dir = path.join(here.base, 'source', 'market');
    install('desk', '1.0.0');
    cpSync(path.join(here.base, 'source', 'user-1-1.0.0'), dir, { recursive: true });
    const { manifestDigest } = service('desk').get('notes');
    service('desk').installFromDirectory(dir, manifestDigest, 'market');
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: true });
    expect(fromMarket).toHaveBeenCalledExactlyOnceWith({ ref: { extensionId: 'notes', version: '1.0.0' }, consent: { kind: 'given', digest: manifestDigest } });
  });

  it('judges a different version asked at the same time after the first, never answering it with the first', async () => {
    install('desk', '1.0.0');
    install('laptop', '1.1.0');
    const both = await on('server', () => Promise.all([putFrom('desk'), putFrom('laptop')]));
    expect(both).toEqual([{ installed: true }, { installed: true }]);
    expect(service('server').get('notes').manifest.version).toBe('1.1.0');
  });

  it('leaves the newer version when the older one is asked right behind it', async () => {
    install('desk', '1.0.0');
    install('laptop', '1.1.0');
    const both = await on('server', () => Promise.all([putFrom('laptop'), putFrom('desk')]));
    expect(both).toEqual([{ installed: true }, { installed: false }]);
    expect(service('server').get('notes').manifest.version).toBe('1.1.0');
  });

  it('installs once when the same request arrives twice at once', async () => {
    install('desk', '1.0.0');
    const installs = vi.spyOn(service('server'), 'installFromDirectory');
    const both = await on('server', () => Promise.all([putFrom('desk'), putFrom('desk')]));
    expect(both).toEqual([{ installed: true }, { installed: true }]);
    expect(installs).toHaveBeenCalledTimes(1);
  });

  it('pulls from the second computer asking for the same version when the first does not answer', async () => {
    install('desk', '1.0.0');
    install('laptop', '1.0.0');
    here.silent = 'desk';
    const both = await on('server', () => Promise.allSettled([putFrom('desk'), putFrom('laptop')]));
    expect(both).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ message: 'desk did not answer' }) },
      { status: 'fulfilled', value: { installed: true } },
    ]);
    expect(service('server').get('notes').manifest.version).toBe('1.0.0');
  });

  it('does not replace another publisher\'s App, and does nothing for this computer', async () => {
    install('server', '1.0.0', 'user-2');
    install('desk', '1.0.0');
    await expect(installOn('notes', { device: 'device:server' })).rejects.toThrow('another App called notes');
    await expect(installOn('notes', { device: 'device:desk' })).resolves.toEqual({ installed: false });
    await expect(installOn('notes', { agent: 'user:elsewhere' })).rejects.toMatchObject({ code: 'not-found' });
    await expect(installOn('notes', {})).rejects.toMatchObject({ code: 'invalid' });
  });
});
