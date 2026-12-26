import { messageForUser } from '@/lib/userFacingError';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { AppsService } = await import('./apps-service');

function bundle(dir: string, page: string) {
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'reader', name: 'Reader', author: 'someone', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions: { capabilities: ['files:read'] }, contributes: { tabs: [{ name: 'main', title: 'Reader' }] },
  }));
  writeFileSync(path.join(dir, 'index.html'), page);
  writeFileSync(path.join(dir, 'lib', 'core.js'), 'export const one = 1\n');
}

let base: string;
let service: InstanceType<typeof AppsService>;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'gugu-same-bundle-'));
  service = new AppsService(path.join(base, 'apps'));
});
const installedDir = () => path.join(base, 'apps', 'reader');
const install = (dir: string, origin: 'attachment' | 'market') => service.installFromDirectory(dir, service.inspectDirectory(dir).manifestDigest, origin);

describe('installing over an App', () => {
  it('takes a package Gugu unpacked itself without copying it, over an App and as the first install', async () => {
    for (const page of ['<p>first</p>', '<p>second</p>']) {
      const dir = path.join(base, 'unpacked');
      bundle(dir, page);
      const file = statSync(path.join(dir, 'index.html')).ino;
      const { rootDir } = await service.installUnpacked(dir, service.inspectDirectory(dir).manifestDigest, 'market');
      expect(readFileSync(path.join(rootDir, 'index.html'), 'utf8')).toBe(page);
      expect(statSync(path.join(rootDir, 'index.html')).ino).toBe(file);
      expect(existsSync(dir)).toBe(false);
    }
  });

  it('leaves the App that is there, and the package where it is, when that is not what was agreed to', async () => {
    bundle(path.join(base, 'old'), '<p>old</p>');
    bundle(path.join(base, 'new'), '<p>new</p>');
    install(path.join(base, 'old'), 'market');
    await expect(service.installUnpacked(path.join(base, 'new'), 'another digest', 'market')).rejects.toThrow('changed after its permissions were shown');
    expect(existsSync(path.join(base, 'new', 'index.html'))).toBe(true);
    expect(readFileSync(path.join(service.get('reader').rootDir, 'index.html'), 'utf8')).toBe('<p>old</p>');
  });

  it('replaces the files when only the code differs', () => {
    bundle(path.join(base, 'old'), '<p>old</p>');
    bundle(path.join(base, 'new'), '<p>new</p>');
    install(path.join(base, 'old'), 'attachment');

    install(path.join(base, 'new'), 'market');

    expect(readFileSync(path.join(installedDir(), 'index.html'), 'utf8')).toBe('<p>new</p>');
    expect(service.origins().reader).toBe('market');
  });
});

it('keeps the first field error and the 280-character limit for an invalid installed manifest', () => {
  mkdirSync(installedDir(), { recursive: true });
  writeFileSync(path.join(installedDir(), 'manifest.json'), '{}');
  const notice = messageForUser(service.list().invalid[0]!.reason);
  expect(notice).toMatch(/^Invalid manifest: id: .+; name: /);
  expect(notice).toHaveLength(280);
});
