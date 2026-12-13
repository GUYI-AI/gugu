import { messageForUser } from '@/lib/userFacingError';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { AppsService } = await import('./apps-service');

/**
 * An App installed from its card in a chat, then from the market that card was packed from: the files are already
 * here, so the second install copies nothing and only records that it is the market's now.
 */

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

describe('installing the files that are already installed', () => {
  it('copies nothing and records the new origin', () => {
    bundle(path.join(base, 'from-card'), '<p>reader</p>');
    bundle(path.join(base, 'from-market'), '<p>reader</p>');
    install(path.join(base, 'from-card'), 'attachment');
    const before = statSync(installedDir()).ino;

    install(path.join(base, 'from-market'), 'market');

    expect(statSync(installedDir()).ino).toBe(before);
    expect(service.origins().reader).toBe('market');
  });

  it('still replaces the files when the code differs under the same manifest', () => {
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
