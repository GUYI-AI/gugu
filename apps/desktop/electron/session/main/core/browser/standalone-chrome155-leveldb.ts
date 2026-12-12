import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const TABLE_FILE = /^(?:CURRENT|MANIFEST-\d+|\d+\.(?:log|ldb|sst))$/;

const unavailable = () => new Error('Unable to read the verified Chrome LevelDB storage metadata');

async function readPublishedClassicLevel() {
  const packageRoot = path.dirname(require.resolve('classic-level'));
  const packageRequire = createRequire(path.join(packageRoot, 'package.json'));
  const bindingLoader = packageRequire('node-gyp-build') as { path(root: string): string };
  const prebuilds = await realpath(path.join(packageRoot, 'prebuilds'));
  const binary = await realpath(bindingLoader.path(packageRoot));
  const relative = path.relative(prebuilds, binary);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.endsWith('.node')) throw unavailable();
  return import('classic-level');
}

async function filesForSnapshot(source: string): Promise<string[] | null> {
  const info = await lstat(source).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isDirectory() || await realpath(source) !== await realpath(path.dirname(source)) + path.sep + path.basename(source)) {
    throw unavailable();
  }
  const entries = await readdir(source, { withFileTypes: true });
  const files = entries.filter(entry => TABLE_FILE.test(entry.name));
  if (files.some(entry => !entry.isFile()) || !files.some(entry => entry.name === 'CURRENT')) throw unavailable();
  const current = (await readFile(path.join(source, 'CURRENT'), 'utf8')).trim();
  if (!/^MANIFEST-\d+$/.test(current) || !files.some(entry => entry.name === current)) throw unavailable();
  return files.map(entry => entry.name).sort();
}

// LevelDB masks CRC32C of the record type byte followed by the payload.
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0x82f63b78 : 0);
  return crc >>> 0;
});

function recordChecksum(type: number, payload: Buffer): number {
  let crc = (0xffffffff >>> 8) ^ crcTable[(0xffffffff ^ type) & 255]!;
  for (const byte of payload) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  crc = ~crc;
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

function recordFragment(fragmented: boolean, type: number): boolean {
  if ((!fragmented && type === 1) || (fragmented && type === 4)) return false;
  if ((!fragmented && type === 2) || (fragmented && type === 3)) return true;
  throw unavailable();
}

function verifyRecordBlock(block: Buffer, fragmented: boolean): boolean {
  let offset = 0;
  while (block.length - offset >= 7) {
    const size = block.readUInt16LE(offset + 4);
    const type = block[offset + 6]!;
    const end = offset + 7 + size;
    if (end > block.length) throw unavailable();
    if (recordChecksum(type, block.subarray(offset + 7, end)) !== block.readUInt32LE(offset)) throw unavailable();
    fragmented = recordFragment(fragmented, type);
    offset = end;
  }
  const trailer = block.subarray(offset);
  if (trailer.length && (block.length !== 32_768 || trailer.some(byte => byte !== 0))) throw unavailable();
  return fragmented;
}

async function verifyLog(file: string): Promise<void> {
  const stream = createReadStream(file, { highWaterMark: 32_768 });
  let remainder: Buffer = Buffer.alloc(0);
  let fragmented = false;
  for await (const chunk of stream) {
    remainder = Buffer.concat([remainder, chunk]);
    if (remainder.length < 32_768) continue;
    fragmented = verifyRecordBlock(remainder.subarray(0, 32_768), fragmented);
    remainder = remainder.subarray(32_768);
  }
  if (verifyRecordBlock(remainder, fragmented)) throw unavailable();
}

async function stamp(file: string): Promise<string> {
  const stat = await lstat(file, { bigint: true });
  if (!stat.isFile()) throw unavailable();
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function fingerprint(file: string): Promise<{ stamp: string; hash: string }> {
  const before = await stamp(file);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  if (before !== await stamp(file)) throw unavailable();
  return { stamp: before, hash: hash.digest('hex') };
}

type Inventory = Map<string, { stamp: string; hash: string }>;

async function captureSnapshot(source: string, snapshot: string, files: string[]): Promise<Inventory> {
  const inventory: Inventory = new Map();
  for (const name of files) inventory.set(name, await fingerprint(path.join(source, name)));
  for (const [name, expected] of inventory) {
    const from = path.join(source, name);
    const to = path.join(snapshot, name);
    await copyFile(from, to);
    if ((await fingerprint(to)).hash !== expected.hash) throw unavailable();
    await chmod(to, 0o400);
    if (name.endsWith('.log') || name.startsWith('MANIFEST-')) await verifyLog(to);
  }
  return inventory;
}

async function verifySource(source: string, inventory: Inventory): Promise<void> {
  for (const [name, expected] of inventory) {
    const actual = await fingerprint(path.join(source, name));
    if (actual.stamp !== expected.stamp || actual.hash !== expected.hash) throw unavailable();
  }
  if (JSON.stringify([...inventory.keys()]) !== JSON.stringify(await filesForSnapshot(source))) throw unavailable();
}

function prefixRange(prefix: string): { gte: Buffer; lt: Buffer } {
  const gte = Buffer.from(prefix);
  const lt = Buffer.from(gte);
  lt[lt.length - 1] = lt[lt.length - 1]! + 1;
  return { gte, lt };
}

/** Close Chrome first. Validate a captured snapshot, then open only its disposable working copy. */
export async function readChromiumLevelKeys(source: string, prefixes: readonly string[], scratch: string): Promise<Map<string, string[]>> {
  try {
    const files = await filesForSnapshot(source);
    if (!files) return new Map();
    const snapshot = await mkdtemp(path.join(scratch, 'snapshot-'));
    try {
      const inventory = await captureSnapshot(source, snapshot, files);
      const result = await readWorkingCopy(snapshot, files, prefixes, scratch);
      await verifySource(source, inventory);
      return result;
    } finally { await rm(snapshot, { recursive: true, force: true }); }
  } catch { throw unavailable(); }
}

async function readWorkingCopy(snapshot: string, files: string[], prefixes: readonly string[], scratch: string) {
  const working = await mkdtemp(path.join(scratch, 'working-'));
  try {
    for (const file of files) {
      const destination = path.join(working, file);
      await copyFile(path.join(snapshot, file), destination);
      await chmod(destination, 0o600);
    }
    const { ClassicLevel } = await readPublishedClassicLevel();
    const database = new ClassicLevel<Buffer, Buffer>(working, {
      createIfMissing: false, keyEncoding: 'buffer', valueEncoding: 'buffer',
    });
    const result = new Map<string, string[]>();
    try {
      await database.open();
      for (const prefix of prefixes) {
        const keys: string[] = [];
        for await (const key of database.keys(prefixRange(prefix))) {
          keys.push(new TextDecoder('utf-8', { fatal: true }).decode(key));
        }
        result.set(prefix, keys);
      }
    } finally { await database.close(); }
    return result;
  } finally { await rm(working, { recursive: true, force: true }); }
}
