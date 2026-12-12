import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { readChromiumLevelKeys } from './standalone-chrome155-leveldb';

export const CHROME155_LAYOUT = '155.0.8059.12';
const LOCAL_PREFIX = 'META:';
const WORKER_PREFIX = 'INITDATA_UNIQUE_ORIGIN:';
const BACKGROUND_PREFIX = 'REG_HAS_USER_DATA:bgfetch_';

const invalidLayout = () => new Error('The installed Chrome storage layout is not recognised');
const unsupportedBackgroundFetch = () => new Error('Chrome Background Fetch data cannot be cleared safely');

async function existing(location: string, kind: 'file' | 'directory'): Promise<boolean> {
  const info = await lstat(location).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return false;
  if (kind === 'file' ? !info.isFile() : !info.isDirectory()) throw invalidLayout();
  return true;
}

function webOrigin(value: string): string {
  const parsed = URL.parse(value);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) ||
      (value !== parsed.origin && value !== parsed.origin + '/')) throw invalidLayout();
  return parsed.origin;
}

/** Blink uses a bare origin for first-party Local Storage; the CDP form has a trailing slash. */
function serializedKey(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\u0000-\u0020\u007f]/u.test(raw)) throw invalidLayout();
  const caret = raw.indexOf('^');
  if (caret === -1) return webOrigin(raw) + '/';
  const prefix = webOrigin(raw.slice(0, caret)) + '/';
  if (!raw.startsWith(prefix)) throw invalidLayout();
  const suffix = raw.slice(caret);
  if (suffix.startsWith('^0')) {
    const top = suffix.slice(2);
    if (webOrigin(top) !== top) throw invalidLayout();
  } else if (!/^\^3[01]$|^\^1\d+\^2\d+$/.test(suffix)) throw invalidLayout();
  return prefix + suffix;
}

function legacyIndexedDbKey(name: string): string {
  const id = /^(https?)_(.+)_(0|[1-9]\d*)\.indexeddb\.(?:leveldb|blob)$/.exec(name);
  if (!id) throw invalidLayout();
  const [, protocol, host, port] = id;
  const address = host!.startsWith('[') ? host!.replaceAll('_', ':') : host;
  return webOrigin(protocol + '://' + address + (port === '0' ? '' : ':' + port)) + '/';
}

class CacheIndex {
  private offset = 0;
  constructor(private readonly bytes: Buffer) {}

  private varint(): number {
    let value = 0;
    for (let shift = 0; shift <= 49; shift += 7) {
      const byte = this.bytes[this.offset++];
      if (byte === undefined) throw invalidLayout();
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) {
        if (!Number.isSafeInteger(value)) throw invalidLayout();
        return value;
      }
    }
    throw invalidLayout();
  }

  private skip(count: number): Buffer {
    if (this.offset + count > this.bytes.length) throw invalidLayout();
    const value = this.bytes.subarray(this.offset, this.offset + count);
    this.offset += count;
    return value;
  }

  storageKey(): string {
    let key: string | undefined;
    while (this.offset < this.bytes.length) {
      const tag = this.varint();
      switch (tag % 8) {
        case 0: this.varint(); break;
        case 1: this.skip(8); break;
        case 2: {
          const value = this.skip(this.varint());
          // CacheStorageIndex.storage_key is protobuf field 3; the directory name is a hash.
          if (tag === 26) {
            if (key !== undefined) throw invalidLayout();
            key = serializedKey(new TextDecoder('utf-8', { fatal: true }).decode(value));
          }
          break;
        }
        case 5: this.skip(4); break;
        default: throw invalidLayout();
      }
    }
    if (!key) throw invalidLayout();
    return key;
  }
}

function verifyLegacyCacheName(name: string, key: string): void {
  // Chromium uses SHA-1 only as a directory identifier, not as a security check.
  // Decode the key from protobuf first, then confirm this is a Cache API bucket rather than an opaque owner.
  const url = URL.parse(key);
  if (!url || key !== url.origin + '/') throw invalidLayout();
  const host = url.hostname.startsWith('[') ? url.hostname.replaceAll(':', '_') : url.hostname;
  const identifier = url.protocol.slice(0, -1) + '_' + host + '_' + (url.port || '0');
  if (createHash('sha1').update(identifier).digest('hex') !== name) throw invalidLayout();
}

async function cacheKeys(root: string): Promise<string[]> {
  if (!await existing(root, 'directory')) return [];
  const keys = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) throw invalidLayout();
    const directory = path.join(root, entry.name);
    const index = path.join(directory, 'index.txt');
    if (await existing(index, 'file')) {
      const key = new CacheIndex(await readFile(index)).storageKey();
      verifyLegacyCacheName(entry.name, key);
      keys.push(key);
    } else if ((await readdir(directory)).length) throw invalidLayout();
  }
  return keys;
}

async function quotaKeys(root: string, scratch: string): Promise<Map<string, string>> {
  const file = path.join(root, 'QuotaManager');
  if (!await existing(file, 'file')) throw invalidLayout();
  const snapshot = await mkdtemp(path.join(scratch, 'quota-'));
  try {
    const copy = path.join(snapshot, 'QuotaManager');
    for (const suffix of ['', '-wal', '-journal']) {
      if (await existing(file + suffix, 'file')) await copyFile(file + suffix, copy + suffix);
    }
    const { DatabaseSync } = await import('node:sqlite');
    const database = new DatabaseSync(copy, { readOnly: true });
    try {
      const keys = new Map<string, string>();
      const select = database.prepare('SELECT id, storage_key FROM buckets');
      select.setReadBigInts(true);
      for (const { id, storage_key } of select.all()) {
        if (typeof id !== 'bigint' || id < 1n) throw invalidLayout();
        keys.set(id.toString(), serializedKey(storage_key));
      }
      return keys;
    } finally { database.close(); }
  } catch { throw invalidLayout(); }
  finally { await rm(snapshot, { recursive: true, force: true }); }
}

async function quotaBucketEntries(store: string) {
  return await existing(store, 'directory') ? readdir(store, { withFileTypes: true }) : [];
}

async function verifyQuotaBuckets(store: string, quota: Map<string, string>): Promise<void> {
  // Partitioned/nondefault IndexedDB and Cache Storage live under the numeric bucket directory.
  // Resolve the exact key via QuotaManager; never infer it from a hashed cache directory.
  for (const entry of await quotaBucketEntries(store)) {
    if (entry.isFile()) continue;
    const key = quota.get(entry.name);
    if (!entry.isDirectory() || !key) throw invalidLayout();
    const bucket = path.join(store, entry.name);
    if (await existing(path.join(bucket, 'BackgroundFetch'), 'directory')) throw unsupportedBackgroundFetch();
    const cache = path.join(bucket, 'CacheStorage');
    if (await existing(cache, 'directory')) {
      const index = path.join(cache, 'index.txt');
      if (await existing(index, 'file')) {
        if (new CacheIndex(await readFile(index)).storageKey() !== key) throw invalidLayout();
      } else if ((await readdir(cache)).length) throw invalidLayout();
    }
  }
}

/** The only accepted layout is the checksum-pinned Computer Use Chrome 155, with its process already exited. */
export async function readChrome155ProfileKeys(profile: string, version: string, scratch: string): Promise<string[]> {
  if (version !== CHROME155_LAYOUT) throw invalidLayout();
  const root = path.join(profile, 'Default');
  if (!await existing(root, 'directory')) {
    if (await existing(profile, 'directory') && (await readdir(profile)).length) throw invalidLayout();
    return [];
  }
  const store = path.join(root, 'WebStorage');
  const localRoot = path.join(root, 'Local Storage');
  if (await existing(path.join(root, 'LocalStorage'), 'file') ||
      (await existing(localRoot, 'directory') && !await existing(path.join(localRoot, 'leveldb'), 'directory'))) throw invalidLayout();

  const quota = await quotaKeys(store, scratch);
  const local = await readChromiumLevelKeys(path.join(localRoot, 'leveldb'), [LOCAL_PREFIX], scratch);
  const workers = path.join(root, 'Service Worker');
  if (await existing(workers, 'directory')) {
    if (!await existing(path.join(workers, 'Database'), 'directory') &&
        (await readdir(workers)).some(name => name !== 'CacheStorage')) throw invalidLayout();
  }
  const worker = await readChromiumLevelKeys(path.join(workers, 'Database'), [WORKER_PREFIX, BACKGROUND_PREFIX], scratch);
  if (worker.get(BACKGROUND_PREFIX)?.length) throw unsupportedBackgroundFetch();

  const indexed = path.join(root, 'IndexedDB');
  const legacy = await existing(indexed, 'directory') ? (await readdir(indexed)).map(legacyIndexedDbKey) : [];
  const caches = await cacheKeys(path.join(workers, 'CacheStorage'));

  await verifyQuotaBuckets(store, quota);
  return [...new Set([
    ...quota.values(), ...legacy, ...caches,
    ...(local.get(LOCAL_PREFIX) ?? []).map(key => serializedKey(key.slice(LOCAL_PREFIX.length))),
    ...(worker.get(WORKER_PREFIX) ?? []).map(key => serializedKey(key.slice(WORKER_PREFIX.length))),
  ])].sort();
}
