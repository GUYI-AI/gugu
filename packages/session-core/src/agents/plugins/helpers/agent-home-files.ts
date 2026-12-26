/** The bounded, link-refusing file reads and writes the agent-home import is built on. */
import { constants, promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import * as toml from 'smol-toml';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type { ResolvedAgentHome } from '../capabilities/config-root';
import { directoryLinkType } from './directory-link';

export const disk: typeof fs = process.versions.electron
  ? (createRequire(import.meta.url)('original-fs') as typeof import('node:fs')).promises : fs;
export const FILE_LIMIT = 50 * 1024 * 1024;

export function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry === 'bigint') return { bigint: entry.toString() };
    return object(entry) ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry;
  });
}
export function parseDocument(bytes: Buffer, path: string): Record<string, unknown> {
  if (path.endsWith('.toml')) return toml.parse(bytes.toString('utf8'));
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(bytes.toString('utf8'), errors, { allowTrailingComma: true });
  if (errors.length || !object(parsed)) throw new Error('Configuration is not a readable object');
  return parsed;
}
export function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!object(value) || value instanceof Date) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
}
/** Reject links below the canonical source or the private destination. */
export async function noLinks(root: string, path: string): Promise<void> {
  const rel = relative(root, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Import path escapes its root');
  let current = root;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    if ((await disk.lstat(current)).isSymbolicLink()) throw Object.assign(new Error('Symlink is not imported'), { code: 'ELOOP' });
  }
}

/** Create below the private shadow home without traversing existing directory links. */
export async function makeDirectory(home: ResolvedAgentHome, path: string): Promise<void> {
  const rel = relative(home.shadowHome, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Import path escapes its root');
  await disk.mkdir(dirname(home.shadowHome), { recursive: true, mode: 0o700 });
  let current = home.shadowHome;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    try { await disk.mkdir(current, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await noLinks(home.shadowHome, current);
    await disk.chmod(current, 0o700);
  }
}

/** One handle and bounded reads; never reopen the source by path to copy it. */
export async function snapshot(root: string, path: string, limit = FILE_LIMIT, signal?: AbortSignal): Promise<Buffer | null> {
  try {
    signal?.throwIfAborted();
    await noLinks(root, path);
    const before = await disk.lstat(path);
    if (!before.isFile()) return null;
    if (before.size > limit) throw Object.assign(new Error('Import file exceeds size limit'), { code: 'EFBIG' });
    const handle = await disk.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (opened.ino !== before.ino || opened.dev !== before.dev) throw Object.assign(new Error('Source changed'), { code: 'ESTALE' });
      const bytes = Buffer.alloc(before.size + 1);
      let read = 0;
      while (read < bytes.length) {
        signal?.throwIfAborted();
        const result = await handle.read(bytes, read, bytes.length - read, null);
        if (!result.bytesRead) break;
        read += result.bytesRead;
      }
      const after = await handle.stat();
      await noLinks(root, path);
      const current = await disk.lstat(path);
      if (read !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs
        || current.ino !== before.ino || current.dev !== before.dev || current.mtimeMs !== before.mtimeMs) {
        throw Object.assign(new Error('Source changed'), { code: 'ESTALE' });
      }
      return bytes.subarray(0, read);
    } finally { await handle.close(); }
  } catch (error) { signal?.throwIfAborted(); if (missing(error)) return null; throw error; }
}
export function linkType(source: string, target: string) {
  return disk.stat(source).then(stat => stat.isDirectory() ? directoryLinkType(target) : 'file' as const, () => 'file' as const);
}
/** The new content takes the file's place in one step, and only while the file still is what `existing` was read from. */
export async function replaceFile(home: ResolvedAgentHome, target: string, existing: Buffer | null, bytes: Buffer | string, mode: number): Promise<void> {
  const temporary = `${target}.${randomUUID()}`;
  let written = false;
  try {
    await disk.writeFile(temporary, bytes, { mode, flag: 'wx' });
    written = true;
    const current = await snapshot(home.configRoot, target);
    if (existing ? !current?.equals(existing) : current) throw new Error('Managed configuration changed; review the differences before importing');
    await disk.rename(temporary, target);
  } catch (error) {
    // A failed write can leave a partial file. An exclusive create that met an existing file owns nothing.
    if (written || (error as NodeJS.ErrnoException).code !== 'EEXIST') await disk.rm(temporary, { force: true });
    throw error;
  }
}
