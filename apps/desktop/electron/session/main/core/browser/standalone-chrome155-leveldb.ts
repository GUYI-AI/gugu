import { copyFile, lstat, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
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
  return files.map(entry => entry.name);
}

function prefixRange(prefix: string): { gte: Buffer; lt: Buffer } {
  const gte = Buffer.from(prefix);
  const lt = Buffer.from(gte);
  lt[lt.length - 1] = lt[lt.length - 1]! + 1;
  return { gte, lt };
}

/** Close Chrome first. Only a throwaway snapshot is opened; values are never read. */
export async function readChromiumLevelKeys(source: string, prefixes: readonly string[], scratch: string): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  try {
    const files = await filesForSnapshot(source);
    if (!files) return result;
    const snapshot = await mkdtemp(path.join(scratch, 'level-'));
    try {
      await Promise.all(files.map(file => copyFile(path.join(source, file), path.join(snapshot, file))));
      const { ClassicLevel } = await readPublishedClassicLevel();
      const database = new ClassicLevel<Buffer, Buffer>(snapshot, {
        createIfMissing: false, keyEncoding: 'buffer', valueEncoding: 'buffer',
      });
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
    } finally { await rm(snapshot, { recursive: true, force: true }); }
    return result;
  } catch {
    throw unavailable();
  }
}
