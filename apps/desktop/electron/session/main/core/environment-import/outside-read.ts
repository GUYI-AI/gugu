import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { parse, stringify } from 'yaml';
import { redactSecrets } from '@gugu/session-shared/logger';
import { importError } from '@shared/core/session-import/import-error-code';

/**
 * What an outside app (Grok Bot, WorkBuddy) gives the import: skills as complete file trees, and connectors as names
 * with safe connection facts only. Readers open plain files and folders, never through a link, and never read a
 * connector's header or environment values: only their names, so the person knows what to fill in again.
 */
export type OutsideSkill = {
  /** Stable within the source: what makes two scans the same skill. */
  key: string;
  name: string;
  /** Relative path → content. Always holds SKILL.md with a name and a description. */
  files: Map<string, Buffer>;
  /** Where it came from: the export file or the skill's own folder. Recorded in the skill library. */
  from: string;
};
export type OutsideConnector = {
  /** Who used it in that app (a Bot's name, or the app itself). */
  owner: string;
  name: string;
  /** A remote address without any key, or a plain description; never a command line or its arguments. */
  where: string;
  /** Names of the headers or environment variables it was set up with; never their values. */
  fill: string[];
};
export type OutsideRead = {
  skills: OutsideSkill[];
  connectors: OutsideConnector[];
  /** `<import error code>:<file name>`: what could not be read, said in the UI instead of looking empty. */
  refused: string[];
};

export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const TREE_MAX_FILES = 500;
const TREE_MAX_BYTES = 16 * 1024 * 1024;
const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Missing is nothing there; no permission is said loudly, never read as "nothing there". */
export function missingOrThrow(error: unknown, path: string): null {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return null;
  if (code === 'EACCES' || code === 'EPERM') throw importError('import-permission-denied', basename(path));
  throw error;
}

export const lstatOrNull = (path: string) => fs.lstat(path).catch((error: unknown) => missingOrThrow(error, path));
export const listOrEmpty = async (path: string) => (await fs.readdir(path).catch((error: unknown) => missingOrThrow(error, path)) ?? []).sort();

/** A regular file (not a link, not a FIFO) of at most `max` bytes; null when it is missing or is not one. */
export async function readPlainFile(path: string, max: number): Promise<Buffer | null> {
  const before = await lstatOrNull(path);
  if (!before?.isFile() || before.size > max) return null;
  let handle;
  try { handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) { return missingOrThrow(error, path); }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== before.ino || opened.size > max) return null;
    return await handle.readFile();
  } finally { await handle.close(); }
}

/** Every plain file under `root`; links are left out. Null when it is too big to be a skill. */
async function readTree(root: string): Promise<Map<string, Buffer> | null> {
  const files = new Map<string, Buffer>();
  let bytes = 0;
  const walk = async (dir: string): Promise<boolean> => {
    for (const name of await listOrEmpty(dir)) {
      const path = join(dir, name);
      const stat = await lstatOrNull(path);
      if (stat?.isDirectory()) { if (!await walk(path)) return false; continue; }
      if (!stat?.isFile()) continue;
      bytes += stat.size;
      if (files.size >= TREE_MAX_FILES || bytes > TREE_MAX_BYTES) return false;
      const content = await readPlainFile(path, TREE_MAX_BYTES);
      if (content) files.set(relative(root, path).split('\\').join('/'), content);
    }
    return true;
  };
  return await walk(root) ? files : null;
}

/** SKILL.md as the skill library reads it: a frontmatter name and description, the body after it. */
export function skillFile(name: string, description: string, body: string): Buffer {
  return Buffer.from(`---\n${stringify({ name, description }).trimEnd()}\n---\n\n${body.trim()}\n`);
}

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).find(Boolean) ?? '';
}

/**
 * A skill folder as found: its files, with SKILL.md given a name and a description when it lacks them (the library
 * leaves a skill without a description out). Null when there is no SKILL.md or it is not a skill.
 */
export async function readSkillFolder(folder: string, refused: string[]): Promise<{ name: string; files: Map<string, Buffer> } | null> {
  const files = await readTree(folder);
  if (!files) { refused.push(`import-invalid-metadata:${basename(folder)}`); return null; }
  const manifest = files.get('SKILL.md');
  if (!manifest) return null;
  const text = manifest.toString('utf8');
  const match = FRONTMATTER.exec(text);
  let fields: Record<string, unknown> = {};
  try {
    const parsed: unknown = match ? parse(match[1]!) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fields = parsed as Record<string, unknown>;
  } catch { refused.push(`import-invalid-metadata:${basename(folder)}`); return null; }
  const body = match ? text.slice(match[0].length) : text;
  const name = typeof fields.name === 'string' && fields.name.trim() ? fields.name.trim() : basename(folder);
  const description = typeof fields.description === 'string' && fields.description.trim() ? fields.description.trim() : '';
  if (!body.trim()) return null;
  if (!description || typeof fields.name !== 'string') files.set('SKILL.md', skillFile(name, description || firstLine(body), body));
  return { name, files };
}

/** A path segment this long and mixed reads as a key: such an address cannot be carried without carrying the key. */
const KEY_LIKE_SEGMENT = /^(?=.*\d)(?=.*[a-zA-Z])[A-Za-z0-9_-]{24,}$/;

/** A remote https address without user, query or fragment; null when it cannot be carried without a key. */
export function serverAddress(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  url.username = ''; url.password = ''; url.search = ''; url.hash = '';
  const text = url.toString();
  return redactSecrets(text) !== text || url.pathname.split('/').some((part) => KEY_LIKE_SEGMENT.test(part)) ? null : text;
}

/** How a remote connector is described in the guide. */
export function remoteWhere(url: string): string {
  if (!url) return 'connected app';
  const address = serverAddress(url);
  return address ? `MCP server ${address}` : 'MCP server (address left out: it carried a key)';
}
