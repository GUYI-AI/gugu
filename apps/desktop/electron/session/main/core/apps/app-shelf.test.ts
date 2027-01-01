import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import { AppsService } from './apps-service';
import { copyForShelf, installShelfApp } from './app-shelf';

const fixture = vi.hoisted(() => ({ root: '', source: '', read: vi.fn(), service: null as unknown as AppsService }));
vi.mock('electron', () => ({ app: { getPath: () => fixture.root } }));
vi.mock('./apps-root', () => ({ appsService: () => fixture.service }));
vi.mock('./market-catalog-root', () => ({
  cloudAppMarket: () => ({
    materialize: async () => ({ sourceDir: fixture.source }),
    discard: () => rmSync(fixture.source, { recursive: true }),
  }),
}));
vi.mock('@gugu/edition/main', () => ({ edition: { readShelfPackage: fixture.read } }));
vi.mock('../session-extension-services', () => ({ currentAccountAccessToken: async () => 'fixture' }));
vi.mock('../activity/signals', () => ({ activitySignal: vi.fn() }));
vi.mock('./app-after-install', () => ({ applyInstalledApp: () => true }));
vi.mock('./app-given', () => ({ installGrant: () => null, recordInstallGrant: () => null }));
vi.mock('./market-ranking', () => ({ recordMarketInstall: vi.fn() }));
vi.mock('./app-bridge-relay', () => ({ announceInstalledChanged: async () => 'shown', actInWindow: vi.fn(), requestAppInstallConsent: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: console }));

beforeEach(() => {
  fixture.read.mockReset();
  fixture.root = mkdtempSync(path.join(tmpdir(), 'shelf-'));
  fixture.source = path.join(fixture.root, 'source');
  fixture.service = new AppsService(path.join(fixture.root, 'apps'));
  mkdirSync(fixture.source);
});
afterEach(() => rmSync(fixture.root, { recursive: true, force: true }));

async function copy(permissions?: { network: string[] }) {
  const manifest = { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', contributes: { tabs: [{ name: 'main', title: 'Demo' }] }, permissions };
  writeFileSync(path.join(fixture.source, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(path.join(fixture.source, 'index.html'), 'saved version');
  const archive = await copyForShelf({ app: manifest.id, version: manifest.version, installed: false });
  return { archive, app: manifest.id, version: manifest.version, preinstall: true, name: 'Publisher', team: randomUUID(),
    digest: createHash('sha256').update(Buffer.from(archive, 'base64')).digest('hex') };
}

it('installs the independent archive even after its source disappears and leaves an existing installation alone', async () => {
  const item = await copy();
  const listing = randomUUID();
  expect(existsSync(fixture.source)).toBe(false);
  fixture.read.mockResolvedValue(item);
  expect(await installShelfApp({ listing, automatic: true })).toBe('confirmed');
  expect(readFileSync(path.join(fixture.service.get('demo').rootDir, 'index.html'), 'utf8')).toBe('saved version');
  expect(fixture.service.origins().demo).toBe('attachment');
  expect(fixture.service.publishers().demo?.id).toBe('shelf-' + item.team);
  expect(await installShelfApp({ listing, automatic: true })).toBe('skipped');
});

it('leaves an app requiring permission for the person and checks access again before writing any files', async () => {
  const listing = randomUUID();
  const item = await copy({ network: ['fixture.invalid'] });
  fixture.read.mockResolvedValue(item);
  expect(await installShelfApp({ listing, automatic: true })).toBe('permission');
  fixture.read.mockResolvedValueOnce({ ...item, digest: '0'.repeat(64) });
  await expect(installShelfApp({ listing, automatic: false })).rejects.toThrow('changed');
  expect(fixture.service.list().extensions).toEqual([]);
});

it('refuses a listing revoked between inspection and installation', async () => {
  fixture.read.mockResolvedValueOnce(await copy()).mockRejectedValueOnce(new Error('revoked'));
  await expect(installShelfApp({ listing: randomUUID(), automatic: false })).rejects.toThrow('revoked');
  expect(fixture.service.list().extensions).toEqual([]);
});
