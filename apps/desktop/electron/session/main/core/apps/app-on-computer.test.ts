import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
vi.mock('./app-after-install', () => ({
  applyInstalledApp: vi.fn(async () => {
    const apps = here.services[here.name] as import('./apps-service').AppsService;
    activated.push({ capabilities: apps.grantedCapabilities('notes'), hosts: apps.grantedHosts('notes'), given: apps.givenHere(apps.identityOf('notes')!) });
  }),
}));
vi.mock('./market-catalog-root', () => ({ cloudAppMarket: vi.fn() }));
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

  it('does not replace another publisher\'s App, and does nothing for this computer', async () => {
    install('server', '1.0.0', 'user-2');
    install('desk', '1.0.0');
    await expect(installOn('notes', { device: 'device:server' })).rejects.toThrow('another App called notes');
    await expect(installOn('notes', { device: 'device:desk' })).resolves.toEqual({ installed: false });
    await expect(installOn('notes', { agent: 'user:elsewhere' })).rejects.toMatchObject({ code: 'not-found' });
    await expect(installOn('notes', {})).rejects.toMatchObject({ code: 'invalid' });
  });
});
