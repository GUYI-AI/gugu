import { chmod, cp, lstat, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough, Writable } from 'node:stream';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StandaloneBrowserPool, type StandaloneHostCommand } from './standalone-browser-pool';
import { PipeConnection } from './server-session-browser';
import { clearStandaloneChrome155Data } from './standalone-chrome155-data-removal';
import { CHROME155_LAYOUT, readChrome155ProfileKeys } from './standalone-chrome155-profile-data';

const fsControl = vi.hoisted(() => ({
  copy: undefined as ((source: string, destination: string) => Promise<void>) | undefined,
  remove: undefined as ((directory: string) => Promise<void>) | undefined,
}));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs,
    async copyFile(source: string, destination: string) {
      await fs.copyFile(source, destination);
      await fsControl.copy?.(source, destination);
    },
    async rm(directory: string, options?: Parameters<typeof fs.rm>[1]) {
      await fsControl.remove?.(directory);
      await fs.rm(directory, options);
    },
  };
});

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
  fsControl.copy = undefined;
  fsControl.remove = undefined;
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
  const command = vi.fn(async (_method: string, _params?: Record<string, unknown>, _signal?: AbortSignal) => {});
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
      }, expect.any(AbortSignal));
    }
  });
});

it.each([
  { mode: 'truncated', kind: 'all' }, { mode: 'bad checksum', kind: 'all' },
  { mode: 'truncated', kind: 'cache' }, { mode: 'bad checksum', kind: 'cookies' },
] as const)('rejects a $mode WAL before clearing $kind', async ({ mode, kind }) => {
  const f = await fixture();
  const name = (await readdir(f.local)).find(file => /^\d+\.log$/.test(file))!;
  const file = path.join(f.local, name);
  const bytes = await readFile(file);
  const offset = bytes.indexOf('META:' + closed);
  expect(offset).toBeGreaterThan(0);
  expect(await readChrome155ProfileKeys(f.profile, CHROME155_LAYOUT, f.scratch)).toContain(closed + '/');
  if (mode === 'truncated') await writeFile(file, bytes.subarray(0, offset + 4));
  else {
    bytes[offset + 8] = bytes[offset + 8]! ^ 1;
    await writeFile(file, bytes);
  }
  const { pool, command } = testPool(f.profile);
  await expect(clearStandaloneChrome155Data(pool, partition, kind, CHROME155_LAYOUT)).rejects.toThrow();
  expect(command).not.toHaveBeenCalled();
});

it('does not issue a second clear when the first reply arrives after its deadline', async () => {
  const f = await fixture();
  const replies = new PassThrough();
  const commands: string[] = [];
  let replyId = 0;
  const pipe = new PipeConnection(new Writable({
    write(chunk, _encoding, acknowledge) {
      const message = JSON.parse(chunk.toString().slice(0, -1));
      commands.push(message.method);
      replyId = message.id;
      acknowledge();
    },
  }), replies);
  const launches: Array<{ dispose: ReturnType<typeof vi.fn>; closeSession: ReturnType<typeof vi.fn> }> = [];
  const pool = new StandaloneBrowserPool({
    profilesRoot: f.scratch,
    installation: async () => ({ executable: 'synthetic', version: CHROME155_LAYOUT }),
    create: () => {
      const dispose = vi.fn(async () => {});
      const closeSession = vi.fn(async () => {});
      launches.push({ dispose, closeSession });
      const hostCommand: StandaloneHostCommand = (method, params, signal) => pipe.send(method, params, undefined, signal && { signal });
      return {
        pageFor: async () => ({ hostCommand }), closeSession, dispose,
        existingPage: async () => ({ state: () => ({ url: 'https://kept.test/' }) }),
      };
    },
  });
  await cp(f.profile, pool.directoryFor(partition), { recursive: true });
  await pool.pageFor({ partition, browserId: 'existing', signal: new AbortController().signal });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const clearing = clearStandaloneChrome155Data(pool, partition, 'all', CHROME155_LAYOUT).then(() => 'ok', () => 'failed');
    await vi.waitFor(() => expect(commands).toHaveLength(1), { timeout: 2000 });
    const queued = pool.pageFor({ partition, browserId: 'queued', signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(120000);
    const status = await Promise.race([clearing, Promise.resolve('pending')]);
    replies.write(JSON.stringify({ id: replyId, result: {} }) + '\0');
    expect(status).toBe('failed');
    expect(await clearing).toBe('failed');
    await queued;
    expect(launches).toHaveLength(3);
    expect(launches[1]!.dispose).toHaveBeenCalledOnce();
    expect(launches[1]!.closeSession).not.toHaveBeenCalled();
    expect(await pool.existingPage('existing')).not.toBeNull();
    expect(await pool.existingPage('queued')).not.toBeNull();
    expect(commands).toEqual(['Storage.clearDataForStorageKey']);
  } finally {
    pipe.fail(new Error('test finished'));
    vi.useRealTimers();
    await pool.dispose();
  }
});


it('rejects a valid write to the source after capture without issuing any clear', async () => {
  const f = await fixture();
  const { ClassicLevel } = await import('classic-level');
  const writer = new ClassicLevel(f.local);
  await writer.open();
  let changed = false;
  fsControl.copy = async (source, destination) => {
    if (!source.startsWith(f.local + path.sep) || !destination.endsWith('.log') || changed) return;
    changed = true;
    await writer.put('META:https://concurrent.test', 'synthetic');
  };
  try {
    const { pool, command } = testPool(f.profile);
    await expect(clearStandaloneChrome155Data(pool, partition, 'all', CHROME155_LAYOUT)).rejects.toThrow();
    expect(changed).toBe(true);
    expect(command).not.toHaveBeenCalled();
  } finally { await writer.close(); }
});

it('never opens the read-only captured snapshot with the mutable native reader', async () => {
  const f = await fixture();
  const checked: string[] = [];
  fsControl.remove = async directory => {
    if (!path.basename(directory).startsWith('snapshot-')) return;
    const files = await readdir(directory);
    expect(files).not.toContain('LOCK');
    expect(files).not.toContain('LOG');
    for (const file of files) expect((await lstat(path.join(directory, file))).mode & 0o222).toBe(0);
    checked.push(directory);
  };
  expect(await readChrome155ProfileKeys(f.profile, CHROME155_LAYOUT, f.scratch)).toContain(closed + '/');
  expect(checked).toHaveLength(2);
  expect(await readdir(f.scratch)).toEqual(['profile']);
});


it.each(['truncated', 'corrupt'] as const)('rejects a %s final working copy before any clear', async mode => {
  const f = await fixture();
  const wal = path.join(f.local, (await readdir(f.local)).find(file => /^\d+\.log$/.test(file))!);
  const original = await readFile(wal);
  const offset = original.indexOf('META:' + closed);
  expect(offset).toBeGreaterThan(0);
  let changed = false;
  fsControl.copy = async (_from, to) => {
    if (changed || !path.basename(path.dirname(to)).startsWith('working-') || !to.endsWith('.log')) return;
    const bytes = await readFile(to);
    if (!bytes.equals(original)) return;
    changed = true;
    bytes[offset + 8] = bytes[offset + 8]! ^ 1;
    await chmod(to, 0o600);
    await writeFile(to, mode === 'truncated' ? bytes.subarray(0, offset + 4) : bytes);
  };
  const { pool, command } = testPool(f.profile);
  await expect(clearStandaloneChrome155Data(pool, partition, 'all', CHROME155_LAYOUT)).rejects.toThrow();
  expect(changed).toBe(true);
  expect(command).not.toHaveBeenCalled();
  expect(await readFile(wal)).toEqual(original);
});

async function compactedTable() {
  const f = await fixture();
  const { ClassicLevel } = await import('classic-level');
  const writer = new ClassicLevel(f.local, { compression: false });
  await writer.open();
  try {
    await writer.put('META:https://only-in-table.test', 'synthetic compacted value');
    await writer.compactRange('', 'zzzz');
  } finally { await writer.close(); }
  expect(await readChrome155ProfileKeys(f.profile, CHROME155_LAYOUT, f.scratch)).toContain('https://only-in-table.test/');
  const table = await Promise.all((await readdir(f.local)).filter(name => /\.(ldb|sst)$/.test(name)).map(async name => {
    const file = path.join(f.local, name);
    return { file, bytes: await readFile(file) };
  }));
  const file = table.find(({ bytes }) => bytes.includes('only-in-table.test'))!;
  expect(file).toBeDefined();
  return { f, ...file };
}

it('rejects a compacted table whose damaged storage key still parses', async () => {
  const { f, file, bytes } = await compactedTable();
  const offset = bytes.indexOf('only-in-table.test');
  bytes[offset + 3] = bytes[offset + 3]! ^ 1;
  await writeFile(file, bytes);
  const { pool, command } = testPool(f.profile);
  await expect(clearStandaloneChrome155Data(pool, partition, 'all', CHROME155_LAYOUT)).rejects.toThrow();
  expect(command).not.toHaveBeenCalled();
});


function testTableIndex(bytes: Buffer): { offset: number; size: number } {
  let cursor = bytes.length - 48;
  function varint() {
    let result = 0;
    for (let shift = 0; cursor < bytes.length - 8; shift += 7) {
      const byte = bytes[cursor++]!;
      result += (byte & 127) * (2 ** shift);
      if (byte < 128) return result;
    }
    throw new Error('The synthetic file has no table index');
  }
  varint();
  varint();
  return { offset: varint(), size: varint() };
}

it('enumerates keys across Snappy-compressed table blocks and rejects a broken index', async () => {
  const f = await fixture();
  const { ClassicLevel } = await import('classic-level');
  const writer = new ClassicLevel(f.local, { compression: true, blockSize: 256 });
  const sites = Array.from({ length: 128 }, (_, i) => `https://multi-block-${String(i).padStart(3, '0')}.test`);
  await writer.open();
  try {
    await writer.batch(sites.map(site => ({ type: 'put', key: 'META:' + site, value: 'A'.repeat(600) })));
    await writer.compactRange('', 'zzzz');
  } finally { await writer.close(); }
  const tables = await Promise.all((await readdir(f.local)).filter(name => /\.(ldb|sst)$/.test(name)).map(async name => {
    const file = path.join(f.local, name);
    return { file, bytes: await readFile(file) };
  }));
  const { file, bytes } = tables.sort((a, b) => b.bytes.length - a.bytes.length)[0]!;
  const index = testTableIndex(bytes);
  // The fixture really exercises a compressed index rather than just enabling the option.
  expect(bytes[index.offset + index.size]).toBe(1);
  const keys = await readChrome155ProfileKeys(f.profile, CHROME155_LAYOUT, f.scratch);
  for (const site of sites) expect(keys).toContain(site + '/');
  const checksum = index.offset + index.size + 4;
  bytes[checksum] = bytes[checksum]! ^ 1;
  await writeFile(file, bytes);
  const { pool, command } = testPool(f.profile);
  await expect(clearStandaloneChrome155Data(pool, partition, 'all', CHROME155_LAYOUT)).rejects.toThrow();
  expect(command).not.toHaveBeenCalled();
});
