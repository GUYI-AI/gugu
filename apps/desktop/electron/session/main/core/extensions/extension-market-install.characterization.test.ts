import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import { ExtensionsService } from './extensions-service';
import { installExtensionFromMarket, type MarketInstallDependencies } from './extension-market-install';
import type { MarketPrepared } from './market-catalog';

let root: string;
let service: ExtensionsService;
vi.mock('./extensions-root', () => ({ extensionsService: () => service }));
vi.mock('./app-given', () => ({ ownInstallIdentity: async () => null, installGrant: async () => null }));
vi.mock('./extension-bridge-relay', () => ({
  actInWindow: vi.fn(), requestExtensionInstallConsent: vi.fn(),
  announceInstalledChanged: vi.fn(async () => 'shown'),
}));

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'gugu-market-install-'));
  service = new ExtensionsService(path.join(root, 'installed'));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const ref = { extensionId: 'notes', version: '1.0.0' };
const official = 'shuxueshuxue/gugu-apps';
function materialized(repo: string): MarketPrepared {
  const sourceDir = path.join(root, 'market-package');
  mkdirSync(sourceDir);
  writeFileSync(path.join(sourceDir, 'manifest.json'), JSON.stringify({
    id: 'notes', name: 'Notes', version: ref.version, apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
    permissions: { capabilities: ['files:read'] },
  }));
  writeFileSync(path.join(sourceDir, 'index.html'), 'Notes');
  return {
    sourceDir, source: { repo, path: 'sources/notes', commit: 'a'.repeat(40) },
    releaseNotes: 'Current release', sha256: 'b'.repeat(64), bytes: 100,
  };
}
function fakeMarket(prepared: MarketPrepared) {
  return {
    entry: vi.fn(async () => null), held: vi.fn(async () => null), materialize: vi.fn(async () => prepared),
    hold: vi.fn(), discard: vi.fn(),
  } satisfies NonNullable<MarketInstallDependencies['market']>;
}

it('returns the consent summary and keeps the exact prepared package', async () => {
  const prepared = materialized(official);
  const market = fakeMarket(prepared);
  await expect(installExtensionFromMarket({ ref, consent: { kind: 'return' } }, { market }))
    .resolves.toMatchObject({
      installed: false, outcome: 'ask', asks: true, id: 'notes',
      ask: { market: { source: prepared.source, releaseNotes: prepared.releaseNotes } },
    });
  expect(service.list().extensions).toHaveLength(0);
  expect(market.hold).toHaveBeenCalledExactlyOnceWith(prepared);
  expect(market.discard).not.toHaveBeenCalled();
});

it('rejects a third-party package in first-run mode and discards it', async () => {
  const prepared = materialized('someone/their-apps');
  const market = fakeMarket(prepared);
  await expect(installExtensionFromMarket({ ref, consent: { kind: 'gugu' } }, { market }))
    .rejects.toThrow("notes is not gugu's own App");
  expect(service.list().extensions).toHaveLength(0);
  expect(market.hold).not.toHaveBeenCalled();
  expect(market.discard).toHaveBeenCalledExactlyOnceWith(prepared);
});

it('records the first-run market install before announcing and discards the prepared package', async () => {
  const prepared = materialized(official);
  const market = fakeMarket(prepared);
  const afterInstall = vi.fn(() => { expect(service.origins().notes).toBe('market'); });
  await expect(installExtensionFromMarket({ ref, consent: { kind: 'gugu' } }, { market, afterInstall }))
    .resolves.toMatchObject({ installed: true, outcome: 'confirmed', asked: false, announced: 'shown' });
  expect(afterInstall).toHaveBeenCalledTimes(1);
  expect(market.discard).toHaveBeenCalledExactlyOnceWith(prepared);
});
