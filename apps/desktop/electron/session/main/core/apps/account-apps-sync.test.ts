import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import { HERE_ALL } from '@shared/extensions/host-actions';
import type { AccountAppsMachine } from './account-apps-sync';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { AppsService } = await import('./apps-service');
const { accountAppsNotHere, syncAccountApps, wantOn } = await import('./account-apps-sync');

/** Two computers of one person, each with its own Apps folder, sharing the account's rows. */

const KEY = 'user-1/notes';
let base: string;
let rows: Record<string, unknown>;
let offline: Set<string>;
let computers: Record<string, AccountAppsMachine>;
let warnings: string[];

function bundle(version: string): string {
  const dir = path.join(base, 'source', version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'notes', name: 'Notes', author: 'someone', version, apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions: { capabilities: ['files:read', 'files:write'], network: ['example.com'] },
    settings: [{ key: 'folder', title: 'Folder', type: 'string', default: 'notes' }],
    contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
  }));
  writeFileSync(path.join(dir, 'index.html'), `<p>${version}</p>`);
  return dir;
}

function install(name: string, version: string): void {
  const { service } = computers[name]!;
  const dir = bundle(version);
  service.installFromDirectory(dir, service.inspectDirectory(dir).manifestDigest, 'folder', { id: 'user-1' });
}

function computer(name: string): AccountAppsMachine {
  const service = new AppsService(path.join(base, name, 'apps'));
  return {
    service,
    account: async () => ({
      userId: 'user-1',
      read: async () => structuredClone(rows),
      write: async (edit) => { rows = structuredClone(edit(structuredClone(rows))); },
    }),
    deviceId: async () => name,
    install: async (appId, code) => {
      if (!code.device || offline.has(code.device)) throw new Error('that computer is offline');
      const dir = path.join(base, 'sent', appId);
      rmSync(dir, { recursive: true, force: true });
      cpSync(computers[code.device]!.service.get(appId).rootDir, dir, { recursive: true });
      service.installFromDirectory(dir, code.digest, code.origin, code.publisher);
    },
    uninstall: async (appId) => service.uninstall(appId),
    setEnabled: async (appId, enabled) => service.setEnabled(appId, enabled),
    setPermissionGranted: async (appId, permission, granted) => service.setPermissionGranted(appId, permission, granted),
    setSettings: async (appId, settings) => { service.setSettings(appId, settings); },
    changed: () => {},
    warn: (message, detail) => warnings.push(`${message}: ${String(detail.error)}`),
  };
}

async function sync(...names: string[]): Promise<void> {
  for (const name of names) await syncAccountApps(computers[name]!);
}
const state = (name: string) => computers[name]!.service.accountState('notes');
const has = (name: string) => computers[name]!.service.isInstalled('notes');
/** The person needs it on `name`: asked from the desk, as a pick there would. */
const want = (name: string) => wantOn(computers.desk!, KEY, name);
/** `desk`'s App, needed on `server` too: both have it and agree. */
async function share(): Promise<void> {
  await sync('desk');
  await want('server');
  await sync('server', 'desk');
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'gugu-account-apps-'));
  rows = {};
  offline = new Set();
  warnings = [];
  computers = { desk: computer('desk'), server: computer('server') };
});

describe('one person, two computers', () => {
  it('puts nothing on another computer until the person needs it there', async () => {
    install('desk', '1.0.0');
    await sync('desk', 'server', 'desk', 'server');
    expect(has('server')).toBe(false);
    expect((await accountAppsNotHere(computers.server!)).map(({ appId, record }) => [appId, record.code.name])).toEqual([['notes', 'Notes']]);

    await want('server');
    await sync('server');
    expect(state('server')).toEqual(state('desk'));
    expect(rows[KEY]).not.toHaveProperty('wanted');
    expect(await accountAppsNotHere(computers.server!)).toEqual([]);
  });

  it('does not offer again an App just taken off here, before the account heard of it', async () => {
    install('desk', '1.0.0');
    await sync('desk');
    computers.desk!.service.uninstall('notes');
    expect(await accountAppsNotHere(computers.desk!)).toEqual([]);
  });

  it('asks nothing of the account for an App it does not have', async () => {
    await want('server');
    expect(rows).toEqual({});
  });

  it('stops every computer waiting for an App once the person uninstalls it', async () => {
    install('desk', '1.0.0');
    await sync('desk');
    await want('server');

    computers.desk!.service.uninstall('notes');
    await sync('desk', 'server');
    expect(has('server')).toBe(false);
    expect(rows[KEY]).toEqual({ removed: true });

    install('desk', '1.0.0');
    await sync('desk', 'server');
    expect(has('server')).toBe(false);
  });

  it('does not put back an App taken off before the account heard this computer had it', async () => {
    install('desk', '1.0.0');
    await sync('desk');
    await want('server');
    // Installed by the person and taken off again with no pass in between.
    install('server', '1.0.0');
    computers.server!.service.uninstall('notes');

    await sync('server', 'desk', 'server');

    expect(has('server')).toBe(false);
    expect(has('desk')).toBe(false);
    expect(rows[KEY]).toEqual({ removed: true });
    expect(computers.server!.service.removedApps()).toEqual([]);
  });

  it('installs where it is needed with the same settings and permissions', async () => {
    install('desk', '1.0.0');
    const { service } = computers.desk!;
    service.setSettings('notes', { folder: 'work' });
    service.setPermissionGranted('notes', 'files:write', false);
    service.setGivenHere(service.identityOf('notes')!, [HERE_ALL]);

    await share();

    expect(warnings).toEqual([]);
    expect(state('server')).toEqual(state('desk'));
    expect(computers.server!.service.hasCapability('notes', 'files:write')).toBe(false);
  });

  it('carries each later change both ways', async () => {
    install('desk', '1.0.0');
    await share();

    computers.server!.service.setPermissionGranted('notes', 'example.com', false);
    computers.server!.service.setSettings('notes', { folder: 'travel' });
    await sync('server', 'desk');
    expect(computers.desk!.service.grantedHosts('notes')).toEqual([]);
    expect(computers.desk!.service.settings('notes')).toEqual({ folder: 'travel' });

    computers.desk!.service.setPermissionGranted('notes', 'example.com', true);
    computers.desk!.service.setEnabled('notes', false);
    await sync('desk', 'server');
    expect(computers.server!.service.grantedHosts('notes')).toEqual(['example.com']);
    expect(computers.server!.service.isEnabled('notes')).toBe(false);
  });

  it('keeps both withdrawals made on two computers before either heard of the other', async () => {
    install('desk', '1.0.0');
    await share();

    computers.desk!.service.setPermissionGranted('notes', 'files:write', false);
    computers.server!.service.setPermissionGranted('notes', 'example.com', false);
    await sync('desk', 'server', 'desk');

    for (const name of ['desk', 'server']) expect(state(name)!.revoked).toEqual(expect.arrayContaining(['files:write', 'example.com']));
  });

  it('removes it everywhere, keeps it removed, and brings it back where needed once installed again', async () => {
    install('desk', '1.0.0');
    await share();

    computers.server!.service.uninstall('notes');
    await sync('server', 'desk', 'server', 'desk');
    expect(has('desk')).toBe(false);
    expect(has('server')).toBe(false);
    expect(rows[KEY]).toEqual({ removed: true });

    install('desk', '1.0.0');
    await sync('desk', 'server');
    expect(has('server')).toBe(false);
    await share();
    expect(has('server')).toBe(true);
  });

  it('upgrades the other computer, and one that cannot fetch keeps trying without pushing its old version', async () => {
    install('desk', '1.0.0');
    await share();
    install('desk', '1.1.0');
    offline.add('desk');
    await sync('desk', 'server', 'server');

    expect(state('server')!.code.version).toBe('1.0.0');
    expect((rows[KEY] as { code: { version: string } }).code.version).toBe('1.1.0');

    offline.clear();
    await sync('server', 'desk');
    expect(state('server')!.code.version).toBe('1.1.0');
    expect(state('desk')!.code.version).toBe('1.1.0');
  });

  it('takes a removal over what gugu put in by itself, and not over what the person installed', async () => {
    install('desk', '1.0.0');
    await sync('desk');
    computers.desk!.service.uninstall('notes');
    await sync('desk');

    install('server', '1.0.0');
    computers.server!.service.markInstalledByDefault('notes', true);
    await sync('server');

    expect(has('server')).toBe(false);
    expect(rows[KEY]).toEqual({ removed: true });
  });

  it('does not take an App that cannot be read, or whose folder is gone, for one the person uninstalled', async () => {
    install('desk', '1.0.0');
    await share();
    const folder = computers.desk!.service.get('notes').rootDir;
    const manifest = path.join(folder, 'manifest.json');
    const text = readFileSync(manifest, 'utf8');

    writeFileSync(manifest, '{ broken');
    await sync('desk', 'server', 'desk');
    expect(has('server')).toBe(true);
    expect(rows[KEY]).not.toHaveProperty('removed');

    // Another computer removing it meanwhile leaves the unreadable one as it is, to be removed once it reads.
    writeFileSync(manifest, text);
    await sync('desk');
    writeFileSync(manifest, '{ broken');
    computers.server!.service.uninstall('notes');
    await sync('server', 'desk');
    expect(rows[KEY]).toEqual({ removed: true });
    writeFileSync(manifest, text);
    await sync('desk', 'server');
    expect(has('desk')).toBe(false);
    expect(rows[KEY]).toEqual({ removed: true });

    install('desk', '1.0.0');
    await share();
    rmSync(computers.desk!.service.get('notes').rootDir, { recursive: true });
    await sync('desk', 'server');
    expect(has('server')).toBe(true);
    expect(rows[KEY]).not.toHaveProperty('removed');
  });

  it('removes everywhere an App the person uninstalled while it could not be read', async () => {
    install('desk', '1.0.0');
    await share();
    writeFileSync(path.join(computers.desk!.service.get('notes').rootDir, 'manifest.json'), '{ broken');

    computers.desk!.service.uninstall('notes');
    await sync('desk', 'server');

    expect(has('server')).toBe(false);
    expect(rows[KEY]).toEqual({ removed: true });
  });

  it.each([['desk', 'server'], ['server', 'desk']])('keeps the newer version when neither computer took the other\'s (%s syncs first)', async (first, second) => {
    install('desk', '1.0.0');
    install('server', '1.1.0');

    await sync(first, second, first);

    expect(warnings).toEqual([]);
    for (const name of ['desk', 'server']) expect(state(name)!.code.version).toBe('1.1.0');
    expect((rows[KEY] as { code: { version: string } }).code.version).toBe('1.1.0');
  });

  it('keeps the newer version when both computers changed it since they last agreed', async () => {
    install('desk', '1.0.0');
    await share();
    install('desk', '1.2.0');
    install('server', '1.1.0');

    await sync('desk', 'server', 'desk');

    for (const name of ['desk', 'server']) expect(state(name)!.code.version).toBe('1.2.0');
  });

  it('leaves alone a record a newer gugu wrote', async () => {
    rows = { [KEY]: { shape: 'of a later version' } };
    install('desk', '1.0.0');
    await sync('desk');
    expect(rows[KEY]).toEqual({ shape: 'of a later version' });
    expect(has('desk')).toBe(true);
  });
});
