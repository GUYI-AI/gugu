import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import type { ExtensionVariant } from '@shared/extensions/variants';
import type { InstallDependencies } from './install-prepared';
import { ExtensionsService } from './extensions-service';
import { removeExtensionVariant } from './extension-variants';

let root: string;
let service: ExtensionsService;

vi.mock('./extensions-root', () => ({ extensionsService: () => service }));
vi.mock('./extension-bridge-relay', () => ({
  actInWindow: vi.fn(),
  announceInstalledChanged: vi.fn(async () => 'shown'),
  requestExtensionInstallConsent: vi.fn(() => { throw new Error('Unexpected local consent'); }),
}));
vi.mock('./app-given', () => ({ installGrant: async () => null, recordInstallGrant: async () => null }));

function manifest(name: string) {
  return {
    id: 'demo', name, version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'],
    entry: 'index.html', contributes: { tabs: [{ name: 'main', title: name }] },
  };
}

function bundle(folder: string, name: string) {
  const directory = path.join(root, folder);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest(name)));
  writeFileSync(path.join(directory, 'index.html'), name);
  return directory;
}

function variant(name: string, dir: string): ExtensionVariant {
  return { name, dir, base: '1.0.0', commit: 'a'.repeat(40), repo: null, path: '.', sha256: 'a'.repeat(64), bytes: 1 };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'gugu-variant-removal-'));
  service = new ExtensionsService(path.join(root, 'installed'));
  const upstream = bundle('upstream', 'Original');
  service.installFromDirectory(upstream, service.inspectDirectory(upstream).manifestDigest, 'market');
  service.retainUpstream('demo', variant('upstream', upstream));
  const fork = bundle('fork', 'Edited');
  service.installFromDirectory(fork, service.inspectDirectory(fork).manifestDigest, 'fork', { id: 'gugu' }, variant('edited', fork));
});

afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('removing an installed App fork', () => {
  it('returns the active-fork review and restores the original before removing with matching consent', async () => {
    const afterInstall = vi.fn<NonNullable<InstallDependencies['afterInstall']>>();
    const review = await removeExtensionVariant('demo', 'edited', { kind: 'return' });
    expect(review).toMatchObject({
      outcome: 'ask', asks: true, ask: { manifest: { name: 'Original' }, removeVariant: { name: 'edited', active: true } },
    });
    expect(service.variants('demo').active).toBe('edited');
    if (!('ask' in review) || !review.ask) throw new Error('Expected a consent request');
    const result = await removeExtensionVariant('demo', 'edited', { kind: 'given', digest: review.ask.manifestDigest }, { afterInstall });
    expect(result).toEqual({ removed: true, active: 'upstream', announced: 'shown' });
    expect(service.variants('demo').variants.map(entry => entry.name)).toEqual(['upstream']);
    expect(readFileSync(path.join(service.get('demo').rootDir, 'index.html'), 'utf8')).toBe('Original');
    expect(afterInstall).toHaveBeenCalledTimes(1);
  });

  it('leaves the active fork installed when its replacement changes during confirmation', async () => {
    const requestInstallConsent: NonNullable<InstallDependencies['requestInstallConsent']> = async () => {
      const directory = service.variantDirectory('demo', 'upstream');
      writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest('Changed upstream')));
      return { outcome: 'confirmed' };
    };
    await expect(removeExtensionVariant('demo', 'edited', undefined, { requestInstallConsent }))
      .rejects.toThrow('This fork changed while awaiting confirmation');
    expect(service.variants('demo').active).toBe('edited');
    expect(service.variants('demo').variants.map(entry => entry.name)).toEqual(['upstream', 'edited']);
  });
});
