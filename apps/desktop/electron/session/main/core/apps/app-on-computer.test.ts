import { cpSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppBundleAction, AppPutAction } from '@gugu/session-core/session-record/contract';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';

/** Two computers of one person, each with its own Apps folder: `desk` puts its App on `server`. */

const here = vi.hoisted(() => ({ name: 'desk', services: {} as Record<string, unknown>, base: '' }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => here.base } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
vi.mock('./apps-root', () => ({ appsService: () => here.services[here.name] }));
/** What the App could do on the computer it landed on at the moment it was activated there: open pages reconfigure then. */
const activated = vi.hoisted(() => [] as { capabilities: string[]; hosts: string[]; given: string[] | null }[]);
/** A disk that fails at one step of the swap: a rename to or from a path, or deleting a folder. */
const broken = vi.hoisted(() => ({ rename: null as null | ((from: string, to: string) => boolean), remove: null as null | ((target: string) => boolean) }));
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  const renameSync = (from: string, to: string) => {
    if (broken.rename?.(String(from), String(to))) throw new Error('rename failed');
    actual.renameSync(from, to);
  };
  return { ...actual, renameSync, default: { ...actual, renameSync } };
});
vi.mock('@main/core/utils/remove-tree', async (original) => {
  const actual = await original<typeof import('@main/core/utils/remove-tree')>();
  return { removeTreeSync: (target: string) => {
    if (broken.remove?.(target)) throw new Error('remove failed');
    actual.removeTreeSync(target);
  } };
});
vi.mock('./app-after-install', () => ({
  applyInstalledApp: vi.fn(async () => {
    const apps = here.services[here.name] as import('./apps-service').AppsService;
    activated.push({ capabilities: apps.grantedCapabilities('notes'), hosts: apps.grantedHosts('notes'), given: apps.givenHere(apps.identityOf('notes')!) });
  }),
}));
vi.mock('./market-catalog-root', () => ({ cloudAppMarket: () => ({ materialize: async () => ({ sourceDir: path.join(here.base, 'source', 'market') }), discard: () => {} }) }));
vi.mock('./release/market-release', () => ({ marketInstallRecord: () => ({ repo: 'someone/notes', path: '.', commit: 'abc' }) }));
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
    appBundle: (app: { extensionId: string }, device: string, action: AppBundleAction) =>
      on(device, async () => (await import('./app-on-computer')).answerAppBundle(app.extensionId, action)),
  }),
}));

const { AppsService } = await import('./apps-service');
const { installOn } = await import('./app-on-computer');

const service = (name: string) => here.services[name] as InstanceType<typeof AppsService>;

const PERMISSIONS = { capabilities: ['files:read', 'files:write'], network: ['a.example.com', 'b.example.com'] };

function install(name: string, version: string, publisher = 'user-1', permissions: Partial<typeof PERMISSIONS> = PERMISSIONS): void {
  const dir = path.join(here.base, 'source', `${publisher}-${version}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'notes', name: 'Notes', author: 'someone', version, apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions,
    contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
  }));
  writeFileSync(path.join(dir, 'index.html'), `<p>${version}</p>`);
  service(name).installFromDirectory(dir, service(name).inspectDirectory(dir).manifestDigest, 'folder', { id: publisher, name: publisher });
}

beforeEach(() => {
  here.name = 'desk';
  activated.length = 0;
  broken.rename = broken.remove = null;
  here.base = mkdtempSync(path.join(tmpdir(), 'gugu-app-on-computer-'));
  here.services = { desk: new AppsService(path.join(here.base, 'desk')), server: new AppsService(path.join(here.base, 'server')) };
});

describe('gugu.installOn', () => {
  it('puts the App on the agent\'s computer, with what was taken back here taken back there', async () => {
    install('desk', '1.0.0');
    service('desk').setPermissionGranted('notes', 'files:write', false);
    await expect(installOn('notes', { agent: 'user:there' })).resolves.toEqual({ installed: true });
    expect(service('server').get('notes').manifestDigest).toBe(service('desk').get('notes').manifestDigest);
    expect(service('server').revokedPermissions('notes')).toEqual(['files:write']);
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: false });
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

  it('takes back before it activates there, so an open page never gets the newer version with more', async () => {
    install('server', '1.0.0');
    install('desk', '1.1.0');
    service('desk').setPermissionGranted('notes', 'files:write', false);
    service('desk').setPermissionGranted('notes', 'b.example.com', false);
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: true });
    expect(activated).toEqual([expect.objectContaining({ capabilities: ['files:read'], hosts: ['a.example.com'] })]);
  });

  it('carries what still applies when something taken back earlier is no longer declared', async () => {
    install('desk', '1.0.0');
    service('desk').setPermissionGranted('notes', 'files:write', false);
    service('desk').setPermissionGranted('notes', 'b.example.com', false);
    install('desk', '2.0.0', 'user-1', { capabilities: ['files:read'], network: PERMISSIONS.network });
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: true });
    expect(service('server').revokedPermissions('notes')).toEqual(['b.example.com']);
    expect(activated).toEqual([expect.objectContaining({ capabilities: ['files:read'], hosts: ['a.example.com'] })]);
  });

  it('keeps a first install there from every agent when it is not given to every agent here', async () => {
    install('desk', '1.0.0');
    service('desk').setGivenHere(service('desk').identityOf('notes')!, []);
    await installOn('notes', { device: 'device:server' });
    expect(activated).toEqual([expect.objectContaining({ given: [] })]);
  });

  describe('an install that stops partway', () => {
    const failing = (step: string) => vi.spyOn(service('server') as unknown as Record<string, () => void>, step).mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const onDisk = () => readdirSync(path.join(here.base, 'server')).filter((name) => name.startsWith('.previous-'));
    const put = () => installOn('notes', { device: 'device:server' });

    beforeEach(() => {
      install('desk', '1.1.0');
      service('desk').setPermissionGranted('notes', 'files:write', false);
      service('desk').setGivenHere(service('desk').identityOf('notes')!, []);
    });

    it.each(['replaceInstalledBundle', 'recordInstallGrants'])('upgrading, at %s: what was taken back stays taken back and is activated', async (step) => {
      install('server', '1.0.0');
      failing(step);
      await expect(put()).rejects.toThrow('disk full');
      expect(service('server').get('notes').manifest.version).toBe(step === 'replaceInstalledBundle' ? '1.0.0' : '1.1.0');
      expect(activated).toEqual([expect.objectContaining({ capabilities: ['files:read'] })]);
    });

    it.each(['setGivenHere', 'replaceInstalledBundle'])('first install, at %s: nothing lands, and the next call installs it', async (step) => {
      failing(step);
      await expect(put()).rejects.toThrow('disk full');
      expect(service('server').isInstalled('notes')).toBe(false);
      await expect(put()).resolves.toEqual({ installed: true });
      expect(activated).toEqual([{ capabilities: ['files:read'], hosts: PERMISSIONS.network, given: [] }]);
    });

    it('first install, after the files are in: it is not given to every agent, and the next call finds it there', async () => {
      failing('recordInstallGrants');
      await expect(put()).rejects.toThrow('disk full');
      expect(activated).toEqual([{ capabilities: ['files:read'], hosts: PERMISSIONS.network, given: [] }]);
      await expect(put()).resolves.toEqual({ installed: false });
    });

    it('deleting the replaced version fails: the upgrade stands', async () => {
      install('server', '1.0.0');
      broken.remove = (target) => target.includes('.trash-');
      await expect(put()).resolves.toEqual({ installed: true });
      expect(service('server').revokedPermissions('notes')).toEqual(['files:write']);
    });

    it('neither the new files nor the old ones can be moved in: the old version is kept', async () => {
      install('server', '1.0.0');
      broken.rename = (_from, to) => to === path.join(here.base, 'server', 'notes');
      await expect(put()).rejects.toThrow('rename failed');
      expect(onDisk()).toHaveLength(1);
      broken.rename = null;
      await expect(put()).resolves.toEqual({ installed: true });
      expect(onDisk()).toHaveLength(1);
    });
  });

  it('installs a market App once, from the market, keeping where it came from', async () => {
    const dir = path.join(here.base, 'source', 'market');
    install('desk', '1.0.0');
    cpSync(path.join(here.base, 'source', 'user-1-1.0.0'), dir, { recursive: true });
    service('desk').installFromDirectory(dir, service('desk').get('notes').manifestDigest, 'market');
    await expect(installOn('notes', { device: 'device:server' })).resolves.toEqual({ installed: true });
    expect(activated).toHaveLength(1);
    expect(service('server').marketSource('notes')).toMatchObject({ repo: 'someone/notes', commit: 'abc' });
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
