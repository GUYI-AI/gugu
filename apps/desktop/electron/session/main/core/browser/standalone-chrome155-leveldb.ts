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

function maskedChecksum(...parts: readonly (Buffer | number)[]): number {
  let crc = 0xffffffff;
  for (const part of parts) {
    if (typeof part === 'number') crc = (crc >>> 8) ^ crcTable[(crc ^ part) & 255]!;
    else for (const byte of part) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  }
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
    if (maskedChecksum(type, block.subarray(offset + 7, end)) !== block.readUInt32LE(offset)) throw unavailable();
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

// LevelDB 1.20 table footer: two varint64 handles, zero padding, fixed64 magic.
const TABLE_FOOTER = 48;
const TABLE_MAGIC = 0xdb4775248b80fb57n;
type BlockHandle = { offset: number; size: number };

class LevelBytes {
  private position = 0;

  constructor(private readonly bytes: Buffer) {}
  get offset() { return this.position; }
  get remaining() { return this.bytes.length - this.position; }

  take(size: number): Buffer {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.remaining) throw unavailable();
    const result = this.bytes.subarray(this.position, this.position + size);
    this.position += size;
    return result;
  }

  byte(): number { return this.take(1)[0]!; }

  varint(): number {
    let value = 0;
    for (let shift = 0; shift <= 49; shift += 7) {
      const byte = this.byte();
      value += (byte & 127) * (2 ** shift);
      if (!Number.isSafeInteger(value)) throw unavailable();
      if (byte < 128) return value;
    }
    throw unavailable();
  }

  uint(count: number): number { return this.take(count).readUIntLE(0, count); }
  blockHandle(): BlockHandle { return { offset: this.varint(), size: this.varint() }; }
}

function snappyLiteral(input: LevelBytes, tag: number): Buffer {
  const code = tag >>> 2;
  const length = code < 60 ? code + 1 : input.uint(code - 59) + 1;
  return input.take(length);
}

function snappyCopy(input: LevelBytes, tag: number): [distance: number, length: number] {
  const type = tag & 3;
  if (type === 1) return [(tag & 0xe0) * 8 + input.byte(), ((tag >>> 2) & 7) + 4];
  return [input.uint(type === 2 ? 2 : 4), (tag >>> 2) + 1];
}

// Only index and metaindex are decoded. Data payloads are checked in their stored (possibly compressed) form.
function decodeSnappyIndex(bytes: Buffer): Buffer {
  const input = new LevelBytes(bytes);
  const length = input.varint();
  // Refuse unreasonable metadata allocation even if a malformed index has a valid checksum.
  if (length > 64 * 1024 * 1024) throw unavailable();
  const result = Buffer.alloc(length);
  let offset = 0;
  while (input.remaining) {
    const tag = input.byte();
    if ((tag & 3) === 0) {
      const literal = snappyLiteral(input, tag);
      if (offset + literal.length > length) throw unavailable();
      offset += literal.copy(result, offset);
      continue;
    }
    const [distance, size] = snappyCopy(input, tag);
    if (!distance || distance > offset || offset + size > length) throw unavailable();
    for (let copied = 0; copied < size; copied++, offset++) result[offset] = result[offset - distance]!;
  }
  if (offset !== length) throw unavailable();
  return result;
}

function blockEnd(block: BlockHandle): number { return block.offset + block.size + 5; }

function verifiedTableBlock(file: Buffer, block: BlockHandle): { payload: Buffer; type: number } {
  const end = blockEnd(block);
  if (!Number.isSafeInteger(end) || end > file.length - TABLE_FOOTER) throw unavailable();
  const type = file[end - 5]!;
  const payload = file.subarray(block.offset, end - 5);
  if ((type !== 0 && type !== 1) || maskedChecksum(payload, type) !== file.readUInt32LE(end - 4)) throw unavailable();
  return { payload, type };
}

function restartOffsets(block: Buffer): { input: LevelBytes; offsets: number[] } {
  if (block.length < 8) throw unavailable();
  const count = block.readUInt32LE(block.length - 4);
  const end = block.length - (count + 1) * 4;
  if (!count || end < 0) throw unavailable();
  const offsets = Array.from({ length: count }, (_, i) => block.readUInt32LE(end + i * 4));
  if (offsets[0] !== 0 || offsets.some((offset, i) => i > 0 && (offset >= end || offset <= offsets[i - 1]!))) throw unavailable();
  return { input: new LevelBytes(block.subarray(0, end)), offsets };
}

function tableReferences(file: Buffer, handle: BlockHandle): BlockHandle[] {
  const { payload, type } = verifiedTableBlock(file, handle);
  const { input, offsets } = restartOffsets(type === 1 ? decodeSnappyIndex(payload) : payload);
  const references: BlockHandle[] = [];
  let keySize = 0;
  let restart = 0;
  while (input.remaining) {
    const start = input.offset;
    const shared = input.varint();
    const added = input.varint();
    const length = input.varint();
    if (offsets[restart] === start) {
      if (shared) throw unavailable();
      restart++;
    }
    if (shared > keySize) throw unavailable();
    input.take(added);
    keySize = shared + added;
    const value = new LevelBytes(input.take(length));
    references.push(value.blockHandle());
    if (value.remaining) throw unavailable();
  }
  if (restart !== offsets.length && (references.length || offsets.length !== 1)) throw unavailable();
  return references;
}

async function verifyTable(file: string): Promise<void> {
  const bytes = await readFile(file);
  const end = bytes.length - TABLE_FOOTER;
  if (end < 0 || bytes.readBigUInt64LE(bytes.length - 8) !== TABLE_MAGIC) throw unavailable();
  const footer = new LevelBytes(bytes.subarray(end, bytes.length - 8));
  const metaindex = footer.blockHandle();
  const index = footer.blockHandle();
  if (footer.take(footer.remaining).some(byte => byte !== 0)) throw unavailable();
  const data = tableReferences(bytes, index);
  const meta = tableReferences(bytes, metaindex);
  for (const block of [...data, ...meta]) verifiedTableBlock(bytes, block);
  // TableBuilder emits data blocks, optional filter blocks, metaindex, index, then the footer.
  let offset = 0;
  for (const block of [...data, ...meta, metaindex, index]) {
    if (block.offset !== offset) throw unavailable();
    offset = blockEnd(block);
  }
  if (offset !== end) throw unavailable();
}

async function stamp(file: string): Promise<{ id: string; size: bigint }> {
  const stat = await lstat(file, { bigint: true });
  if (!stat.isFile()) throw unavailable();
  return { id: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'), size: stat.size };
}

type Fingerprint = { stamp: string; size: bigint; hash: string };

async function fingerprint(file: string): Promise<Fingerprint> {
  const before = await stamp(file);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  if (before.id !== (await stamp(file)).id) throw unavailable();
  return { stamp: before.id, size: before.size, hash: hash.digest('hex') };
}

type Inventory = Map<string, Fingerprint>;

function sameContent(expected: Fingerprint, actual: Fingerprint): boolean {
  return expected.size === actual.size && expected.hash === actual.hash;
}

async function captureSnapshot(source: string, snapshot: string, files: string[]): Promise<Inventory> {
  const inventory: Inventory = new Map();
  for (const name of files) inventory.set(name, await fingerprint(path.join(source, name)));
  for (const [name, expected] of inventory) {
    const from = path.join(source, name);
    const to = path.join(snapshot, name);
    await copyFile(from, to);
    if (!sameContent(expected, await fingerprint(to))) throw unavailable();
    await chmod(to, 0o400);
    if (name.endsWith('.log') || name.startsWith('MANIFEST-')) await verifyLog(to);
    else if (/\.(?:ldb|sst)$/.test(name)) await verifyTable(to);
  }
  return inventory;
}

async function verifySource(source: string, inventory: Inventory): Promise<void> {
  for (const [name, expected] of inventory) {
    const actual = await fingerprint(path.join(source, name));
    if (actual.stamp !== expected.stamp || !sameContent(expected, actual)) throw unavailable();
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
      const result = await readWorkingCopy(snapshot, inventory, prefixes, scratch);
      await verifySource(source, inventory);
      return result;
    } finally { await rm(snapshot, { recursive: true, force: true }); }
  } catch { throw unavailable(); }
}

async function readWorkingCopy(snapshot: string, inventory: Inventory, prefixes: readonly string[], scratch: string) {
  const working = await mkdtemp(path.join(scratch, 'working-'));
  try {
    for (const file of inventory.keys()) {
      const destination = path.join(working, file);
      await copyFile(path.join(snapshot, file), destination);
      await chmod(destination, 0o600);
    }
    const { ClassicLevel } = await readPublishedClassicLevel();
    if (JSON.stringify([...inventory.keys()]) !== JSON.stringify((await readdir(working)).sort())) throw unavailable();
    for (const [name, expected] of inventory) {
      if (!sameContent(expected, await fingerprint(path.join(working, name)))) throw unavailable();
    }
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
