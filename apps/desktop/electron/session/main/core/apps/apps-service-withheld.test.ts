import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { AppsService } = await import('./apps-service');

/** The account's answer about which Apps may be used, beside the person's own switch. */

const refusal = { label: 'Not available', message: 'This account may not use Reader.' };
const refused = new Set<string>();
/** Set while the account's answer is not known: every App gugu does not ship. */
let all: typeof refusal | null;
let base: string;
let service: InstanceType<typeof AppsService>;

function bundle(): string {
  const dir = path.join(base, 'bundle');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'reader', name: 'Reader', author: 'someone', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions: { capabilities: ['files:read'] }, contributes: { tabs: [{ name: 'main', title: 'Reader' }] },
  }));
  writeFileSync(path.join(dir, 'index.html'), '<p>reader</p>');
  return dir;
}
const install = (origin: 'market' | 'preinstalled') => {
  const dir = bundle();
  return service.installFromDirectory(dir, service.inspectDirectory(dir).manifestDigest, origin);
};

beforeEach(() => {
  refused.clear();
  all = null;
  base = mkdtempSync(path.join(tmpdir(), 'gugu-withheld-'));
  service = new AppsService(path.join(base, 'apps'), () => ({ all, apps: Object.fromEntries([...refused].map((id) => [id, refusal])) }));
});

describe('an App the account may not use', () => {
  it('is off whatever its switch says, says why, and comes back as it was', () => {
    install('market');
    refused.add('reader');

    expect(service.isEnabled('reader')).toBe(false);
    expect(service.disabledIds()).toEqual([]);
    expect(service.withheld('reader')).toEqual(refusal);
    expect(service.offReason('reader')).toBe(refusal.message);

    refused.clear();
    expect(service.isEnabled('reader')).toBe(true);
  });

  it('is not installed', () => {
    refused.add('reader');

    expect(() => install('market')).toThrow(refusal.message);
    expect(service.list().extensions).toEqual([]);
  });

  it('is every App but the shipped ones while the account\'s answer is not known', () => {
    install('market');
    all = refusal;

    expect(service.withheld('reader')).toEqual(refusal);
    expect(service.withheld('constructor')).toEqual(refusal);
  });

  it('is never one that ships with the product', () => {
    refused.add('reader');
    all = refusal;
    install('preinstalled');

    expect(service.isEnabled('reader')).toBe(true);
    expect(service.withheld('reader')).toBeNull();
  });
});
