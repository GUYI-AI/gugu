import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearStandaloneChrome155Data } from './standalone-chrome155-data-removal';
import { CHROME155_LAYOUT, readChrome155ProfileKeys } from './standalone-chrome155-profile-data';

const roots: string[] = [];
const partition = 'persist:gugu-browser-profile-storage-fixture';
const closed = 'https://closed.test';
const partitioned = 'https://closed.test/^0https://elsewhere.test';
const cachePath = createHash('sha1').update('https_cache.test_0').digest('hex');

async function level(directory: string, keys: string[]) {
  await mkdir(path.dirname(directory), { recursive: true });
  const { ClassicLevel } = await import('classic-level');
  const db = new ClassicLevel(directory);
  try {
    await db.open();
    for (const key of keys) await db.put(key, 'synthetic');
  } finally { await db.close(); }
}

async function fixture() {
  const scratch = await mkdtemp(path.join(tmpdir(), 'gugu-chrome155-test-'));
  roots.push(scratch);
  const profile = path.join(scratch, 'profile');
  const root = path.join(profile, 'Default');
  const quota = path.join(root, 'WebStorage');
  await mkdir(quota, { recursive: true });
  const database = new DatabaseSync(path.join(quota, 'QuotaManager'));
  try {
    database.exec('CREATE TABLE buckets(id INTEGER PRIMARY KEY, storage_key TEXT NOT NULL)');
    database.prepare('INSERT INTO buckets VALUES (?, ?)').run(1, 'https://quota.test/');
    database.prepare('INSERT INTO buckets VALUES (?, ?)').run(2, partitioned);
  } finally { database.close(); }
  const local = path.join(root, 'Local Storage', 'leveldb');
  await level(local, ['META:' + closed, 'META:' + partitioned, 'METAACCESS:https://ignored.test']);
  const workers = path.join(root, 'Service Worker');
  const cache = path.join(workers, 'CacheStorage', cachePath);
  await mkdir(cache, { recursive: true });
  const cached = Buffer.from('https://cache.test/');
  await writeFile(path.join(cache, 'index.txt'), Buffer.concat([Buffer.from([26, cached.length]), cached]));
  await level(path.join(workers, 'Database'), ['INITDATA_UNIQUE_ORIGIN:https://worker.test/']);
  await mkdir(path.join(root, 'IndexedDB', 'https_legacy.test_0.indexeddb.leveldb'), { recursive: true });
  await mkdir(path.join(quota, '2', 'IndexedDB'), { recursive: true });
  return { scratch, profile, root, local, workers };
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('the verified Chrome 155 profile layout', () => {
  it('does not load the native module when the adapter is imported', () => {
    const loader = createRequire(import.meta.url);
    expect(Object.keys(loader.cache).filter(file => file.includes('classic-level') && file.endsWith('.node'))).toEqual([]);
  });


  it('unions persisted metadata, including closed Local Storage-only and a full partition key', async () => {
    const f = await fixture();
    const before = await readFile(path.join(f.local, 'CURRENT'));
    expect(await readChrome155ProfileKeys(f.profile, CHROME155_LAYOUT, f.scratch)).toEqual([
      'https://cache.test/', 'https://closed.test/', partitioned, 'https://legacy.test/', 'https://quota.test/', 'https://worker.test/',
    ]);
    expect(await readFile(path.join(f.local, 'CURRENT'))).toEqual(before);
    expect(await readdir(f.scratch)).toEqual(['profile']);
  });

  it('refuses unknown versions and unreadable cache indexes instead of omitting origins', async () => {
    const f = await fixture();
    await expect(readChrome155ProfileKeys(f.profile, '158.0.8127.36', f.scratch)).rejects.toThrow('not recognised');
    await writeFile(path.join(f.workers, 'CacheStorage', cachePath, 'index.txt'), Buffer.from([26, 50]));
    await expect(readChrome155ProfileKeys(f.profile, CHROME155_LAYOUT, f.scratch)).rejects.toThrow('not recognised');
  });

  it('refuses a Background Fetch bucket rather than applying a partial site clear', async () => {
    const f = await fixture();
    await mkdir(path.join(f.root, 'WebStorage', '2', 'BackgroundFetch'));
    const { pool, command } = testPool(f.profile);
    await expect(clearStandaloneChrome155Data(pool, partition, 'siteData', CHROME155_LAYOUT)).rejects.toThrow('Background Fetch');
    expect(command).not.toHaveBeenCalled();
  });

  it('refuses recorded Background Fetch before sending any clearing commands', async () => {
    const f = await fixture();
    await level(path.join(f.workers, 'Database'), ['REG_HAS_USER_DATA:bgfetch_registration_fixture']);
    const { pool, command } = testPool(f.profile);
    await expect(clearStandaloneChrome155Data(pool, partition, 'all', CHROME155_LAYOUT)).rejects.toThrow('Background Fetch');
    expect(command).not.toHaveBeenCalled();
  });
});

function testPool(profile: string) {
  const command = vi.fn(async (_method: string, _params?: Record<string, unknown>) => {});
  const resetProfile = vi.fn<Parameters<typeof clearStandaloneChrome155Data>[0]['resetProfile']>(
    async (_partition, clean) => clean(work => work(command)),
  );
  return { command, pool: { directoryFor: () => profile, resetProfile } };
}

describe('Chrome data categories', () => {
  it.each([
    { kind: 'cookies', protocol: ['Network.clearBrowserCookies'] },
    { kind: 'cache', protocol: ['Network.clearBrowserCache'] },
    { kind: 'siteData', protocol: ['Storage.clearDataForStorageKey'] },
    { kind: 'all', protocol: ['Storage.clearDataForStorageKey', 'Network.clearBrowserCookies', 'Network.clearBrowserCache'] },
  ] as const)('only sends $kind commands within the confirmed-exit reset operation', async ({ kind, protocol }) => {
    const f = await fixture();
    const { pool, command } = testPool(f.profile);
    await clearStandaloneChrome155Data(pool, partition, kind, CHROME155_LAYOUT);
    expect(pool.resetProfile).toHaveBeenCalledOnce();
    expect([...new Set(command.mock.calls.map(([method]) => method))]).toEqual(protocol);
    if (kind === 'siteData' || kind === 'all') {
      expect(command).toHaveBeenCalledWith('Storage.clearDataForStorageKey', {
        storageKey: partitioned, storageTypes: 'file_systems,indexeddb,local_storage,service_workers,cache_storage',
      });
    }
  });
});
