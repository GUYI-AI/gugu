import { serverCommand } from '@gugu/core/cloud/serverCommand';
import { sha256Hex as hash } from '@gugu/core/local/sha256Hex';
import { randomUUID } from 'node:crypto';
import { constants, promises as fs, type Stats } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as toml from 'smol-toml';
import { parseEnv } from 'node:util';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type { ResolvedAgentHome } from '../capabilities/config-root';
import type { AgentHomeGroupId, AgentHomeImportPath } from '../capabilities/session-bundle';
import type { PluginFs } from '../../runtime/fs';
import { filterUserHooks } from './hooks';
import {
  AgentHomeSensitiveLinkError,
  checkAgentHomeImportSpace,
  importedLinkTarget,
  resolveAgentHomeImportLink,
  streamImportFile
} from './agent-home-migration';
export * from './agent-home-migration';
export * from './agent-home-history';
import { directoryLinkType } from './directory-link';
import { AGENT_HOME_NOT_IMPORTED } from '../../../workspace-server/agent-config/homes';

const disk: typeof fs = process.versions.electron
  ? (createRequire(import.meta.url)('original-fs') as typeof import('node:fs')).promises : fs;
export const AGENT_HOME_MARKER = '.gugu-agent-home.json';
const FILE_LIMIT = 50 * 1024 * 1024;

export class AgentHomeNotImported extends Error {
  readonly code = AGENT_HOME_NOT_IMPORTED;
  constructor(readonly providerId: string, options?: ErrorOptions) {
    super(`${providerId} has no imported configuration to compare yet. Import it first in Settings → Subscriptions, or on a server with ${serverCommand()} agent-home import ${providerId}.`, options);
    this.name = 'AgentHomeNotImported';
  }
}
export type AgentHomeImportStage = 'configuration' | 'history' | 'sign-in' | 'marker';

/** Gugu's copy of an item already differs from what would be imported: it is the person's, and is never replaced. */
class ManagedConfigurationDiffers extends Error {}

export class AgentHomeMigrationFailure extends Error {
  constructor(readonly stage: AgentHomeImportStage, cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Harness configuration migration failed', { cause });
    this.name = 'AgentHomeMigrationFailure';
  }
}

export type AgentHomeImportIssue = {
  path: string;
  reason:
    | 'symlink' | 'sensitive' | 'database' | 'tooLarge' | 'sourceChanged' | 'unreadable'
    | 'excluded' | 'historyLimit' | 'kept';
};
export type AgentHistoryImportSummary = { imported: number; skipped: number; sessionBytes: number; limitBytes: number };
export type AgentSignInSource = 'terminal' | 'gugu';
export type AgentHomeMarker = {
  historyImport?: AgentHistoryImportSummary;
  importedAt: string;
  sourceRoot: string;
  groups: AgentHomeGroupId[];
  files: Record<string, string>;
  migratedFrom?: 'shared';
  skipped?: true;
  terminalNeedsSignIn?: boolean;
  oldSessionsSkipped?: number;
  upgradeIssues?: AgentHomeImportIssue[];
  upgradeSignIn?: 'copied' | 'relogin' | 'reference';
  /** First run's answer: the terminal's own sign-in, or a separate one in Gugu. Absent: never asked there. */
  signInSource?: AgentSignInSource;
  legacyBaseline?: boolean;
};
type PathSpec = Exclude<AgentHomeImportPath, string>;
type Item = {
  id: string; path: string; target: string; group: AgentHomeGroupId; spec: PathSpec;
  hash: string; mode: number; count: number; mcpCount: number;
  linkTarget?: string;
  sourceFile?: string; sourceRoot?: string;
};
type SnapshotItem = Item & { bytes: Buffer; source?: Buffer };
export type AgentHomeDiffState =
  | 'unchanged' | 'userChanged' | 'guguChanged' | 'bothChanged' | 'userAdded' | 'userDeleted';
export type AgentHomeDiffEntry = { id: string; path: string; group: AgentHomeGroupId; state: AgentHomeDiffState; uncertain?: boolean; revision: string;
};

function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function normalize(spec: AgentHomeImportPath): PathSpec { return typeof spec === 'string' ? { path: spec } : spec; }
function localPath(path: string, sibling = false): string {
  const allowedSibling = sibling && /^\.\.\/[^/\\]+$/.test(path);
  if (!path || isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.includes('\\')
    || (path.split('/').includes('..') && !allowedSibling)) {
    throw new Error('Import declaration contains an unsafe relative path');
  }
  return path.replace(/\/$/, '');
}
function excluded(path: string, entries: readonly string[]): boolean {
  return entries.some((entry) => path === entry.replace(/\/$/, '') || path.startsWith(`${entry.replace(/\/$/, '')}/`));
}
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry === 'bigint') return { bigint: entry.toString() };
    return object(entry) ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry;
  });
}
function parseDocument(bytes: Buffer, path: string): Record<string, unknown> {
  if (path.endsWith('.toml')) return toml.parse(bytes.toString('utf8'));
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(bytes.toString('utf8'), errors, { allowTrailingComma: true });
  if (errors.length || !object(parsed)) throw new Error('Configuration is not a readable object');
  return parsed;
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!object(value) || value instanceof Date) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
}
function project(bytes: Buffer, spec: PathSpec, group?: AgentHomeGroupId): Buffer {
  if (!spec.keys && !spec.omitKeys && group !== 'hooks') return bytes;
  const parsed = parseDocument(bytes, spec.path);
  if (group === 'hooks' && object(parsed.hooks)) {
    parsed.hooks = Object.fromEntries(Object.entries(parsed.hooks).map(([event, entries]) =>
      [event, Array.isArray(entries) ? filterUserHooks(entries) : entries]));
  }
  const subset = Object.fromEntries(Object.entries(parsed).filter(([key]) =>
    (!spec.keys || spec.keys.includes(key)) && !spec.omitKeys?.includes(key)));
  return Buffer.from(spec.path.endsWith('.toml') ? toml.stringify(sorted(subset) as Record<string, unknown>) : stable(subset));
}
/** What two copies of a file are compared by: without the fields that only say when the CLI wrote it. */
function contentHash(bytes: Buffer, spec: PathSpec, group?: AgentHomeGroupId): string {
  const projected = project(bytes, spec, group), times = spec.writeTimes;
  if (!times) return hash(projected);
  const dated = stable(parseDocument(projected, spec.path));
  return hash(JSON.stringify(JSON.parse(dated, (key, value: unknown) => times.includes(key) ? undefined : value)));
}
/** A registry holds absolute paths: the ones into the person's root are to name the same place in Gugu's. */
function repointed(bytes: Buffer, path: string, from: readonly string[], to: string): Buffer {
  const moved = JSON.stringify(parseDocument(bytes, path), (_key, value: unknown) => {
    const root = typeof value === 'string' && from.find((entry) => value === entry || value.startsWith(entry + sep));
    return root ? to + (value as string).slice(root.length) : value;
  }, 2);
  return Buffer.from(`${moved}\n`);
}
function itemId(path: string, spec: PathSpec): string {
  return spec.keys || spec.omitKeys ? `${path}#${stable({ keys: spec.keys, omitKeys: spec.omitKeys })}` : path;
}

async function realSource(path: string): Promise<string> {
  try { return await disk.realpath(path); }
  catch (error) { if (missing(error)) return path; throw error; }
}

/** Reject links below the canonical source or the private destination. */
async function noLinks(root: string, path: string): Promise<void> {
  const rel = relative(root, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Import path escapes its root');
  let current = root;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    if ((await disk.lstat(current)).isSymbolicLink()) throw Object.assign(new Error('Symlink is not imported'), { code: 'ELOOP' });
  }
}

/** Create below the private shadow home without traversing existing directory links. */
async function makeDirectory(home: ResolvedAgentHome, path: string): Promise<void> {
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

export function initializeManagedAgentHome(home: ResolvedAgentHome): Promise<void> {
  return makeDirectory(home, home.configRoot);
}

/** One handle and bounded reads; never reopen the source by path to copy it. */
async function snapshot(root: string, path: string, limit = FILE_LIMIT, signal?: AbortSignal): Promise<Buffer | null> {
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
function issue(path: string, error: unknown): AgentHomeImportIssue {
  if (error instanceof AgentHomeSensitiveLinkError) return { path, reason: 'sensitive' };
  const { code, syscall } = error as NodeJS.ErrnoException;
  // A link the OS refused to make (EPERM without the privilege, a network target) is a link skipped, not an unreadable file.
  if (syscall === 'symlink') return { path, reason: 'symlink' };
  return { path, reason: code === 'ELOOP' ? 'symlink' : code === 'EFBIG' ? 'tooLarge' : code === 'ESTALE' ? 'sourceChanged' : 'unreadable' };
}

function importDeclarations(home: ResolvedAgentHome, groups?: ReadonlySet<AgentHomeGroupId>) {
  return home.importGroups.filter((group) => !groups || groups.has(group.id)).flatMap((group) =>
    group.paths.map((path) => {
      const spec = normalize(path);
      return { group: group.id, spec, path: localPath(spec.path, true) };
    }));
}

function matchesPath(path: string, declared: string): boolean {
  return path === declared || path.startsWith(`${declared}/`);
}

type CollectOptions = {
  root?: string;
  strict?: (item: { group: AgentHomeGroupId; id: string }) => boolean;
  groups?: ReadonlySet<AgentHomeGroupId>;
  consume?: (items: SnapshotItem[]) => Promise<void>;
  signal?: AbortSignal;
};
type ImportDeclarations = ReturnType<typeof importDeclarations>;
async function collect(home: ResolvedAgentHome, options: CollectOptions = {}) {
  const items: Item[] = [], issues: AgentHomeImportIssue[] = [], directories: { path: string; mode: number }[] = [];
  const mcpSecrets = new Set<string>(), mcpNames = new Set<string>(), seen = new Set<string>();
  let newestMtime = 0, projectMcpCount = 0;
  const declarations = importDeclarations(home, options.groups);
  const root = options.root ?? await realSource(home.userConfigRoot);
  const paths = [...new Set(declarations.map(entry => entry.path))].sort();
  const parent = paths.some(path => path.startsWith('../')) ? await realSource(dirname(home.userConfigRoot)) : root;
  for (const path of paths) await visit(path, path.startsWith('../') ? parent : root, 0);
  return { items, directories, issues, newestMtime, mcpSecrets: [...mcpSecrets], mcpNames: [...mcpNames], projectMcpCount };

  /** Already walked, or declared inside a folder that came along as a link: what is inside came with it. */
  function covered(path: string, depth: number): boolean {
    return seen.has(path) || (depth === 0 && items.some((item) => path.startsWith(`${item.path}/`)));
  }

  async function visit(path: string, boundary: string, depth: number): Promise<void> {
    options.signal?.throwIfAborted();
    if (covered(path, depth)) return;
    seen.add(path);
    const full = resolve(boundary, path.startsWith('../') ? basename(path) : path);
    if (excluded(path, home.credentialPaths)) {
      issues.push({ path, reason: 'sensitive' }); return;
    }
    if (excluded(path, home.carryExclusions)) { issues.push({ path, reason: 'excluded' }); return; }
    let stat: Stats;
    try {
      await noLinks(boundary, full === boundary ? boundary : dirname(full));
      stat = await disk.lstat(full);
    } catch (error) {
      if (!missing(error)) issues.push(issue(path, error));
      if (depth > 0) issues.push({ path, reason: 'sourceChanged' });
      return;
    }
    // A file declared by itself is read as declared there, not as part of the directory around it.
    const within = declarations.filter((entry) => matchesPath(path, entry.path) && !entry.spec.skip?.test(path));
    if (!within.length) return;
    const exact = within.filter((entry) => entry.path === path), selected = exact.length ? exact : within;
    const projectLink = stat.isSymbolicLink() && selected.some(({ spec }) => spec.keys || spec.omitKeys);
    if (stat.isSymbolicLink() && !projectLink) return importLinkSnapshot(path, full, stat, selected);
    if (stat.isDirectory()) {
      directories.push({ path, mode: stat.mode & 0o777 });
      const children = await disk.readdir(full).catch((error: unknown) => {
        if (!missing(error)) {
          issues.push(issue(path, error));
        }
        return [];
      });
      for (const name of children.sort()) await visit(`${path}/${name}`, boundary, depth + 1);
      return;
    }
    if (!stat.isFile() && !projectLink) {
      issues.push({ path, reason: 'unreadable' });
      return;
    }
    return importFileSnapshots({ path, full, stat, selected, boundary, projectLink });
  }

  function itemMetadata(path: string, stat: Stats, { group, spec }: ImportDeclarations[number]) {
    return { id: itemId(path, spec), path, target: localPath(spec.target ?? path), group, spec, mode: stat.mode & 0o777 };
  }

  async function importLinkSnapshot(path: string, full: string, stat: Stats, selected: ImportDeclarations): Promise<void> {
    let linkSnapshots: SnapshotItem[];
    try {
      const linkTarget = await importedLinkTarget(home, full, declarations.map(entry => entry.path), root);
      linkSnapshots = selected.map(entry => ({
        ...itemMetadata(path, stat, entry), hash: hash('symlink:' + linkTarget), count: 1, mcpCount: 0, linkTarget, bytes: Buffer.alloc(0),
      }));
    } catch (error) {
      options.signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;
      issues.push(issue(path, error));
      return;
    }
    items.push(...linkSnapshots);
    if (linkSnapshots.length) newestMtime = Math.max(newestMtime, stat.mtimeMs);
    await options.consume?.(linkSnapshots);
  }

  type ImportFile = { path: string; full: string; stat: Stats; selected: ImportDeclarations; boundary: string; projectLink: boolean };

  async function importFileSnapshots(file: ImportFile): Promise<void> {
    const { path, full, stat, boundary, projectLink } = file;
    const snapshots: SnapshotItem[] = [];
    const { declared, wholeTree, strict } = selectImportFile(file, options);
    try {
      // Project linked documents into regular files so unselected fields cannot cross the import boundary.
      const input = projectLink ? (await resolveAgentHomeImportLink(home, full, root)).resolved : full;
      if (input === null) { issues.push({ path, reason: 'sourceChanged' }); return; }
      const inputStat = projectLink ? await disk.lstat(input) : stat;
      if (projectLink) {
        const reason = linkedSourceIssue(root, input, home, inputStat);
        if (reason) { issues.push({ path, reason }); return; }
      }
      if (inputStat.size > FILE_LIMIT) {
        if (!wholeTree) { issues.push({ path, reason: 'tooLarge' }); return; }
        const digest = await streamImportFile(full, undefined, undefined, boundary, options.signal);
        for (const entry of file.selected) {
          const item = { ...itemMetadata(path, stat, entry), hash: digest, count: 1, mcpCount: 0,
            sourceFile: full, sourceRoot: boundary, bytes: Buffer.alloc(0) };
          items.push(item);
          snapshots.push(item);
        }
      }
      const content = snapshots.length ? null : await snapshot(projectLink ? dirname(input) : boundary, input, FILE_LIMIT, options.signal);
      if (projectLink && await disk.realpath(full) !== input) { issues.push({ path, reason: 'sourceChanged' }); return; }
      if (!content && !snapshots.length) { issues.push({ path, reason: 'sourceChanged' }); return; }
      if (content) {
        observeMcpSnapshot(content, path, declared);
        appendProjectedSnapshots(snapshots, content, path, inputStat, file.selected);
      }
      if (snapshots.length) newestMtime = Math.max(newestMtime, inputStat.mtimeMs);
    } catch (error) {
      recordSourceReadFailure(path, error, strict, options, issues);
    }
    // Source failures are listed; destination writes and stale choices must fail the operation.
    // Keep at most one bounded source file in memory; large tree assets are streamed.
    if (snapshots.length) await options.consume?.(snapshots);
  }

  function selectImportFile({ path, selected, projectLink }: ImportFile, options: CollectOptions) {
    const declared = selected.some((entry) => entry.path === path);
    const wholeTree = !projectLink && selected.some(
      (entry) =>
        path.startsWith(entry.path.replace(/\/$/, '') + '/') &&
        !entry.spec.keys &&
        !entry.spec.omitKeys
    );
    const strict = selected.some((entry) => entry.path === path && options.strict?.({ group: entry.group, id: itemId(path, entry.spec) }));
    return { declared, wholeTree, strict };
  }

  function linkedSourceIssue(root: string, input: string, home: ResolvedAgentHome, inputStat: Stats): AgentHomeImportIssue['reason'] | undefined {
    const targetRel = relative(root, input).split(sep).join('/');
    if (excluded(targetRel, home.carryExclusions)) return 'excluded';
    if (!inputStat.isFile()) return 'unreadable';
    return undefined;
  }

  function recordSourceReadFailure(
    path: string, error: unknown, strict: boolean, options: CollectOptions, issues: AgentHomeImportIssue[],
  ): void {
    options.signal?.throwIfAborted();
    if (!missing(error)) {
      const rejected = issue(path, error);
      if (strict && rejected.reason === 'unreadable') throw new Error(`Cannot read declared configuration file ${path}; repair the file and retry the import`);
      issues.push(rejected);
    }
  }

  function observeMcpSnapshot(content: Buffer, path: string, declared: boolean): void {
    if (!/\.(?:json|toml)$/.test(path)) return;
    try {
      const doc = parseDocument(content, path);
      const servers = doc.mcpServers ?? doc.mcp_servers;
      if (object(servers)) for (const [name, server] of Object.entries(servers)) {
        mcpNames.add(name);
        if (object(server) && (object(server.env) || object(server.headers)
          || (Array.isArray(server.args) && server.args.some((arg: unknown) =>
            typeof arg === 'string' && /(?:--(?:api[-_]?key|token|secret|password)|(?:sk|key)-[a-z0-9]{12})/i.test(arg))))) mcpSecrets.add(name);
      }
      if (object(doc.projects)) for (const project of Object.values(doc.projects)) {
        if (object(project) && object(project.mcpServers)) projectMcpCount += Object.keys(project.mcpServers).length;
      }
    } catch (error) { if (declared) throw error; }
  }

  function appendProjectedSnapshots(
    snapshots: SnapshotItem[], content: Buffer, path: string, inputStat: Stats, selected: ImportDeclarations,
  ): void {
    for (const entry of selected) {
      const { group, spec } = entry;
      const source = spec.repoint ? repointed(content, path, [home.userConfigRoot, root], home.publishedRoot ?? home.configRoot) : content;
      const projected = project(source, spec, group);
      let count = (!spec.keys && !spec.omitKeys) || projected.toString('utf8') !== '{}' ? 1 : 0;
      let mcpCount = 0;
      if (/\.(?:json|toml)$/.test(path)) {
        try {
          const doc = parseDocument(projected, path), servers = doc.mcpServers ?? doc.mcp_servers;
          mcpCount = object(servers) ? Object.keys(servers).length : 0;
          if (group === 'mcp') count = mcpCount;
          if (group === 'hooks') count = Array.isArray(doc.hooks) ? doc.hooks.length : object(doc.hooks) ? Object.values(doc.hooks).reduce<number>((total, hooks) => total + (Array.isArray(hooks)
            ? hooks.reduce<number>((sum, entry: unknown) => sum + (object(entry) && Array.isArray(entry.hooks) ? entry.hooks.length : 1), 0) : 0), 0) : 0;
        } catch { /* Unprojected files may be arbitrary user content. */ }
      }
      const item: Item = { ...itemMetadata(path, inputStat, entry), hash: contentHash(source, spec, group), count, mcpCount };
      items.push(item);
      snapshots.push({ ...item, bytes: projected, source });
    }
  }
}

export async function readAgentHomeMarker(home: ResolvedAgentHome, filename = AGENT_HOME_MARKER): Promise<AgentHomeMarker | null> {
  try {
    const markerPath = join(home.shadowHome, filename);
    if (!(await disk.lstat(markerPath)).isFile()) throw new Error('Managed configuration import record is not a file');
    const bytes = await snapshot(home.shadowHome, markerPath);
    if (!bytes) return null;
    await makeDirectory(home, home.configRoot);
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (filename === AGENT_HOME_MARKER && object(value) && value.seed === 'copied' && !value.importedAt) {
      const legacy: AgentHomeMarker = {
        importedAt: new Date((await disk.stat(join(home.shadowHome, AGENT_HOME_MARKER))).mtimeMs).toISOString(),
        sourceRoot: home.userConfigRoot, groups: home.importGroups.map((group) => group.id),
        files: {}, legacyBaseline: true
      };
      await writeMarker(home, legacy);
      return legacy;
    }
    if (!object(value) || typeof value.importedAt !== 'string' || !object(value.files) || !Array.isArray(value.groups)) {
      throw new Error('Managed configuration import record is invalid');
    }
    const marker = value as AgentHomeMarker;
    if (filename === AGENT_HOME_MARKER && await splitWholeFileBaselines(home, marker)) await writeMarker(home, marker);
    return marker;
  } catch (error) { if (missing(error)) return null; throw error; }
}
/**
 * @@@whole-file-split - a file once imported whole (Codex `config.toml`) can later be declared as key projections (settings
 * without `mcp_servers`, and `mcp_servers` on its own). The whole-file baseline still vouches for every projection while the
 * source is byte-identical to it; otherwise the projections start without a baseline, so a difference is asked, never guessed.
 * Every group the file fed counts as imported, because the whole file was.
 */
async function splitWholeFileBaselines(home: ResolvedAgentHome, marker: AgentHomeMarker): Promise<boolean> {
  const declared = importDeclarations(home);
  const whole = new Set(declared.filter(({ spec }) => !spec.keys && !spec.omitKeys).map(({ path }) => path));
  const parts = declared.filter(({ path, spec }) => (spec.keys || spec.omitKeys) && !whole.has(path)
    && marker.files[path] !== undefined && marker.files[itemId(path, spec)] === undefined);
  if (!parts.length) return false;
  for (const path of new Set(parts.map((part) => part.path))) {
    let raw: Buffer | null = null;
    try { raw = await snapshot(home.userConfigRoot, resolve(home.userConfigRoot, path)); } catch { raw = null; }
    const unchanged = raw !== null && hash(raw) === marker.files[path];
    for (const { group, spec } of parts.filter((part) => part.path === path)) {
      if (unchanged) marker.files[itemId(path, spec)] = hash(project(raw!, spec, group));
      if (!marker.groups.includes(group)) marker.groups.push(group);
    }
    delete marker.files[path];
  }
  return true;
}

async function writeMarker(home: ResolvedAgentHome, marker: unknown, filename = AGENT_HOME_MARKER): Promise<void> {
  const destination = join(home.shadowHome, filename), temporary = `${destination}.${randomUUID()}`;
  await disk.writeFile(temporary, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try { await disk.rename(temporary, destination); }
  finally { await disk.rm(temporary, { force: true }); }
}

function linkType(source: string, target: string) {
  return disk.stat(source).then(stat => stat.isDirectory() ? directoryLinkType(target) : 'file' as const, () => 'file' as const);
}

async function writeItem(
  home: ResolvedAgentHome, items: SnapshotItem[], mode: 'import' | 'upgrade' | 'repair' | 'reimport',
  guard?: (current: Buffer | null, currentHash?: string) => void,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  const first = items[0]!;
  const target = join(home.configRoot, first.target);
  await makeDirectory(home, dirname(target));
  if (first.linkTarget !== undefined || first.sourceFile) {
    const before = await currentItemHash(home, first.target, first.spec);
    guard?.(null, before);
    if (before === first.hash) return;
    if (before && mode !== 'reimport')
      throw new ManagedConfigurationDiffers('Managed configuration already differs at ' + first.target);
    const temporary = target + '.' + randomUUID();
    try {
      if (first.linkTarget !== undefined)
        await disk.symlink(first.linkTarget, temporary, await linkType(resolve(home.userConfigRoot, first.path), first.linkTarget));
      else await streamImportFile(first.sourceFile!, temporary, first.hash, first.sourceRoot, signal);
      if ((await currentItemHash(home, first.target, first.spec)) !== before)
        throw new Error('Managed configuration changed; retry import');
      await disk.rename(temporary, target);
    } finally {
      await disk.rm(temporary, { force: true });
    }
    return;
  }
  const projected = items.some((item) => item.spec.keys || item.spec.omitKeys);
  const existing = await snapshot(home.configRoot, target);
  guard?.(existing);
  if (existing && mode !== 'reimport') {
    const conflict = items.find((item) => {
      if (contentHash(existing, item.spec, item.group) === item.hash) return false;
      const managed = project(existing, item.spec, item.group);
      if (mode === 'upgrade' && item.spec.isLegacyGeneratedTarget?.(existing.toString('utf8'))) return false;
      if (mode === 'repair' || !projected) return true;
      const incoming = parseDocument(item.bytes, item.spec.path);
      const current = parseDocument(managed, item.spec.path);
      return Object.keys(incoming).some((key) => Object.hasOwn(current, key) && stable(current[key]) !== stable(incoming[key]));
    });
    if (conflict) throw new ManagedConfigurationDiffers(`Managed configuration already differs at ${conflict.target}; review the differences in Settings → Subscriptions before importing`);
    if (items.every((item) => contentHash(existing, item.spec, item.group) === item.hash)) return;
  }
  let bytes = first.bytes;
  if (projected) {
    // A CLI may have written defaults while it was being discovered. Add selected values
    // without removing unrelated runtime settings on the first import.
    // An old generated overlay is replaced, as a whole file was.
    const legacy = !!existing && mode === 'upgrade' && items.some((item) => item.spec.isLegacyGeneratedTarget?.(existing.toString('utf8')));
    const current = existing && !legacy ? parseDocument(existing, target) : {};
    for (const item of items) {
      const subset = parseDocument(item.bytes, item.spec.path);
      if (mode === 'reimport') {
        if (item.spec.keys) for (const key of item.spec.keys) delete current[key];
        else for (const key of Object.keys(current)) if (!item.spec.omitKeys?.includes(key)) delete current[key];
      }
      if (object(subset)) Object.assign(current, subset);
    }
    // @@@verbatim - when Gugu's copy comes out equal to the terminal's whole file, keep that file's own bytes (comments, layout).
    const source = first.source && parseDocument(first.source, first.spec.path);
    bytes = source && stable(source) === stable(current) ? first.source!
      : Buffer.from(target.endsWith('.toml') ? toml.stringify(current) : `${JSON.stringify(current, null, 2)}\n`);
  }
  if (existing) await noLinks(home.configRoot, target).catch((error: unknown) => { if (!missing(error)) throw error; });
  const temporary = existing ? `${target}.${randomUUID()}` : target;
  await disk.writeFile(temporary, bytes, { mode: first.mode, flag: 'wx' });
  if (!existing) return;
  try {
    const current = await snapshot(home.configRoot, target);
    if (!current?.equals(existing)) throw new Error('Managed configuration changed; review the differences before importing');
    await disk.rename(temporary, target);
  }
  finally { await disk.rm(temporary, { force: true }); }
}
async function currentItemHash(
  home: ResolvedAgentHome,
  path: string,
  spec: PathSpec,
  group?: AgentHomeGroupId
): Promise<string | undefined> {
  const target = join(home.configRoot, path);
  await noLinks(home.configRoot, dirname(target)).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  const stat = await disk.lstat(target).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (!stat) return;
  if (stat.isSymbolicLink()) return hash('symlink:' + (await disk.readlink(target)));
  if (stat.size > FILE_LIMIT && !spec.keys && !spec.omitKeys) return streamImportFile(target, undefined, undefined, home.configRoot);
  const bytes = await snapshot(home.configRoot, target);
  return bytes ? contentHash(bytes, spec, group) : undefined;
}
function byTarget(items: SnapshotItem[]): SnapshotItem[][] {
  const grouped = new Map<string, SnapshotItem[]>();
  for (const item of items) grouped.set(item.target, [...(grouped.get(item.target) ?? []), item]);
  return [...grouped.values()];
}
function groupCount(items: Item[], group: AgentHomeGroupId): number {
  if (group === 'skills' || group === 'agents') {
    return new Set(items.map((item) => {
      const prefix = item.spec.path.replace(/\/$/, '');
      return item.path.startsWith(`${prefix}/`) ? `${prefix}/${item.path.slice(prefix.length + 1).split('/')[0]}` : item.path;
    })).size;
  }
  return items.reduce((count, item) => count + item.count, 0);
}

/** Metadata only: source file contents stay in this process. */
export type AgentHomeDirectorySnapshot = {
  files: { path: string; hash: string; mode: number; linkTarget?: string }[];
  directories: { path: string; mode: number }[];
  issues: AgentHomeImportIssue[];
};

const resourceRelativePath = (path: string) => path === '.' ? '' : path.replace(/^\.\//, '');

/** Snapshot a selected resource without a home marker. Pass an empty managed stage to copy it for publication. */
export async function snapshotAgentHomeDirectory(
  home: ResolvedAgentHome,
  source: string,
  options: { destination?: string; signal?: AbortSignal } = {},
): Promise<AgentHomeDirectorySnapshot> {
  options.signal?.throwIfAborted();
  const root = await disk.realpath(source);
  const resourceHome: ResolvedAgentHome = {
    ...home,
    userConfigRoot: root,
    configRoot: options.destination ?? home.configRoot,
    // Credential exclusions remain anchored to the original configuration, not a skill's asset names.
    credentialPaths: home.credentialPaths.map((path) => resolve(home.userConfigRoot, path)),
    carryExclusions: [],
    importGroups: [{ id: 'skills', paths: ['.'], evidence: 'Selected complete resource directory.' }],
  };
  if (options.destination) {
    await noLinks(home.shadowHome, options.destination);
    if ((await disk.readdir(options.destination)).length) throw new Error('Resource staging directory is not empty');
  }
  const collected = await collect(resourceHome, {
    root,
    signal: options.signal,
    consume: options.destination ? async (snapshots) => {
      for (const entries of byTarget(snapshots)) {
        options.signal?.throwIfAborted();
        await writeItem(resourceHome, entries, 'import', undefined, options.signal);
      }
    } : undefined,
  });
  const directories = collected.directories.map(({ path, mode }) => ({ path: resourceRelativePath(path), mode }));
  if (options.destination) {
    // Include empty directories and restore their modes only after all file writes have finished.
    for (const directory of directories) {
      options.signal?.throwIfAborted();
      await makeDirectory(resourceHome, join(options.destination, directory.path));
    }
    for (const item of collected.items) {
      options.signal?.throwIfAborted();
      const target = join(options.destination, item.target);
      if (item.linkTarget === undefined) await disk.chmod(target, item.mode);
      // macOS applies the process umask when creating links, and their mode is part of the
      // snapshot fingerprint. Change only this new private link, never its resource target.
      else if (process.platform === 'darwin') await disk.lchmod(target, item.mode);
    }
    for (const directory of [...directories].reverse()) {
      options.signal?.throwIfAborted();
      await disk.chmod(join(options.destination, directory.path), directory.mode);
    }
  }
  options.signal?.throwIfAborted();
  return {
    files: collected.items.map(({ path, hash, mode, linkTarget }) => ({
      path: resourceRelativePath(path), hash, mode, ...(linkTarget !== undefined ? { linkTarget } : {}),
    })),
    directories,
    issues: collected.issues,
  };
}

export async function scanAgentHome(home: ResolvedAgentHome) {
  const { items, issues, newestMtime, mcpSecrets, mcpNames, projectMcpCount } = await collect(home);
  const marker = await readAgentHomeMarker(home);
  // The import records hashes of its selected projections, not CLI runtime activity.
  // Ignore unticked groups and metadata changes (including sibling-file runtime keys).
  const imported = marker ? items.filter(item => marker.groups.includes(item.group)) : [];
  const source = new Map(imported.map(item => [item.id, item.hash]));
  const sourceUpdated = !!marker && !marker.skipped && (marker.legacyBaseline
    // Old copied homes have no hashes. Keep their signal, restricted to importable files.
    ? (await collect(home, { groups: new Set(marker.groups) })).newestMtime > Date.parse(marker.importedAt)
    : imported.some(item => marker.files[item.id] !== item.hash)
      || Object.keys(marker.files).some(id => !source.has(id) && !issues.some(issue => matchesPath(id.split('#')[0]!, issue.path))));
  return {
    providerId: home.providerId, userRoot: home.userConfigRoot, marker, newestMtime, sourceUpdated,
    groups: home.importGroups.map((group) => {
      const members = items.filter((item) => item.group === group.id);
      return { id: group.id, count: groupCount(members, group.id), mcpCount: members.reduce((count, item) => count + item.mcpCount, 0),
        imported: !!marker && !marker.skipped && marker.groups.includes(group.id) };
    }),
    issues,
    mcpSecrets, mcpNames, projectMcpCount
  };
}
type AgentHomeImportOptions = {
  groups: ReadonlySet<AgentHomeGroupId>; now?: Date; migratedFrom?: 'shared';
  skip?: boolean;
  signInSource?: AgentSignInSource;
  upgradeSummary?: (issues: readonly AgentHomeImportIssue[]) => Pick<AgentHomeMarker, 'upgradeIssues'>;
  afterCommit?: () => Promise<Pick<AgentHomeMarker, 'upgradeSignIn' | 'terminalNeedsSignIn' | 'signInSource'> | void>;
};

async function stageAgentHomeUpgrade<T>(home: ResolvedAgentHome, apply: (target: ResolvedAgentHome) => Promise<T>): Promise<T> {
  const parent = dirname(home.shadowHome);
  const backup = `${home.shadowHome}.gugu-upgrade-previous`;
  const stat = (path: string) => disk.lstat(path).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  let current = await stat(home.shadowHome);
  const previous = await stat(backup);
  if (previous) {
    if (current || !previous.isDirectory()) throw new Error('Managed configuration has an unresolved upgrade backup');
    await disk.rename(backup, home.shadowHome);
    current = previous;
  }
  if (current && !current.isDirectory()) throw new Error('Managed configuration root is not a directory');
  await disk.mkdir(parent, { recursive: true, mode: 0o700 });
  const temporary = await disk.mkdtemp(join(parent, '.gugu-upgrade-'));
  try {
    if (current) await disk.cp(home.shadowHome, temporary, {
      recursive: true, dereference: false, verbatimSymlinks: true
      });
    const result = await apply({ ...home, shadowHome: temporary, configRoot: join(temporary, relative(home.shadowHome, home.configRoot)),
      publishedRoot: home.configRoot });
    const latest = await stat(home.shadowHome);
    if (current?.ino !== latest?.ino || current?.dev !== latest?.dev) throw new Error('Managed configuration root changed during upgrade');
    if (current) await disk.rename(home.shadowHome, backup);
    try { await disk.rename(temporary, home.shadowHome); }
    catch (error) {
      if (current) await disk.rename(backup, home.shadowHome);
      throw error;
    }
    if (current) await disk.rm(backup, { recursive: true, force: true }).catch(() => undefined);
    return result;
  } finally {
    await disk.rm(temporary, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function importAgentHome(home: ResolvedAgentHome, options: AgentHomeImportOptions): Promise<{ marker: AgentHomeMarker; issues: AgentHomeImportIssue[] }> {
  let stage: AgentHomeImportStage = 'marker';
  try {
    const originalMarker = await readAgentHomeMarker(home);
    if (originalMarker && (!originalMarker.skipped || !options.groups.size)) return { marker: originalMarker, issues: [] };
    if (options.migratedFrom) await checkAgentHomeImportSpace([{ home, groups: options.groups }]);
    const apply = async (target: ResolvedAgentHome) => {
      const existing = target === home ? originalMarker : await readAgentHomeMarker(target);
      if (existing && (!existing.skipped || !options.groups.size)) return { marker: existing, issues: [] };
      stage = 'configuration';
      if (existing?.skipped) {
        const { entries } = await diffAgentHome(target);
        const conflict = entries.find((entry) => options.groups.has(entry.group) && entry.state === 'bothChanged');
        if (conflict) throw new Error(`Managed configuration already differs at ${conflict.path}; review the differences in Settings → Subscriptions before importing`);
      }
      await makeDirectory(target, target.configRoot);
      const root = options.groups.size ? await realSource(home.userConfigRoot) : home.userConfigRoot;
      const notWritten: AgentHomeImportIssue[] = [];
      const mode = existing?.skipped ? 'repair' : options.migratedFrom === 'shared' ? 'upgrade' : 'import';
      const { items, issues } = options.groups.size ? await collect(target, {
        root, groups: options.groups, strict: () => true,
        consume: async (snapshots) => {
          for (const entries of byTarget(snapshots)) {
            try { await writeItem(target, entries, mode); }
            catch (error) {
              // An OS-refused link, or an item already changed in Gugu (the harness runs in Gugu's root before any
              // import, so a setting changed there is the person's), is skipped while the other items finish importing.
              if (error instanceof ManagedConfigurationDiffers && mode !== 'repair') notWritten.push({ path: entries[0]!.path, reason: 'kept' });
              else if ((error as NodeJS.ErrnoException).syscall === 'symlink') notWritten.push({ path: entries[0]!.path, reason: 'symlink' });
              else throw error;
            }
          }
        },
      }) : { items: [] as Item[], issues: [] as AgentHomeImportIssue[] };
      // An item that was not written is not imported: the marker records only what landed.
      const notLinked = new Set(notWritten.map((entry) => entry.path));
      issues.push(...notWritten);
      const signInSource = options.signInSource ?? existing?.signInSource;
      const marker: AgentHomeMarker = {
        importedAt: (options.now ?? new Date()).toISOString(), sourceRoot: home.userConfigRoot, groups: [...options.groups],
        files: Object.fromEntries(items.filter(item => !notLinked.has(item.path)).map(item => [item.id, item.hash])),
        ...(options.skip ? { skipped: true } : {}),
        ...(signInSource ? { signInSource } : {}),
        ...(options.migratedFrom ? { migratedFrom: options.migratedFrom } : {}),
        ...options.upgradeSummary?.(issues),
      };
      stage = 'marker';
      await writeMarker(target, marker);
      return { marker, issues };
    };
    const result = options.migratedFrom ? await stageAgentHomeUpgrade(home, apply) : await apply(home);
    stage = 'sign-in';
    // Path-scoped credentials (for example Keychain) must use the final managed home.
    const upgrade = await options.afterCommit?.();
    if (!upgrade) return result;
    stage = 'marker';
    const marker = { ...result.marker, ...upgrade };
    await writeMarker(home, marker);
    return { ...result, marker };
  } catch (error) {
    if (options.migratedFrom) throw new AgentHomeMigrationFailure(stage, error);
    throw error;
  }
}


/**
 * Brings the person's own sign-in into Gugu's root as the harness declares it (`configRoot.signIn`), and says what came
 * of it: `reference` when everything the person signed in with is now usable in Gugu, `relogin` when one of their
 * credential stores (`credentialPaths`) was not brought, nothing when they have no sign-in to bring.
 * - `link`: a store of theirs is linked (a trailing `/`: a directory), never copied, so a token refresh on either side
 *   is seen by both. Only what exists in their root is linked; an empty directory the harness made in Gugu's root gives
 *   way, anything else there is Gugu's and is kept. Their root is never written.
 * - `keys`: named top-level keys of a JSON or dotenv file are copied when Gugu's file does not have them yet.
 */
export async function referenceSignIn(home: ResolvedAgentHome): Promise<'reference' | 'relogin' | undefined> {
  // covered: a store of theirs that Gugu's root now has what it needs from; brought: something actually came over.
  const linked = await linkSignIn(home), copied = await copySignInKeys(home);
  const covered = [...linked, ...copied.covered];
  const isCovered = (path: string) => covered.some((item) => path === item || path.startsWith(`${item}/`));
  for (const path of home.credentialPaths) {
    if (!isCovered(path) && await pathExists(join(home.userConfigRoot, localPath(path)))) return 'relogin';
  }
  return linked.length || copied.brought ? 'reference' : undefined;
}

function pathExists(path: string): Promise<boolean> {
  return disk.lstat(path).then(() => true, (error: unknown) => { if (missing(error)) return false; throw error; });
}

/** Whether the person's own root holds a sign-in `referenceSignIn` can bring. */
export async function hasReferableSignIn(home: ResolvedAgentHome): Promise<boolean> {
  for (const declared of home.signIn?.link ?? []) {
    const from = join(home.userConfigRoot, localPath(declared.replace(/\/$/, '')));
    if (!await pathExists(from)) continue;
    if (!declared.endsWith('/') || (await disk.readdir(from)).length > 0) return true;
  }
  for (const { path, keys } of home.signIn?.keys ?? []) {
    const source = await readSignInDocument(home.userConfigRoot, path);
    if (source && declaredKeys(source, keys).length) return true;
  }
  return false;
}

/** The keys of `source` with a value that a declaration names; `*_KEY` names every key ending in `_KEY`. */
function declaredKeys(source: Record<string, unknown>, keys: readonly string[]): string[] {
  return Object.keys(source).filter((key) => source[key] !== ''
    && keys.some((declared) => declared.startsWith('*') ? key.endsWith(declared.slice(1)) : key === declared));
}

async function linkSignIn(home: ResolvedAgentHome): Promise<string[]> {
  const linked: string[] = [];
  for (const declared of home.signIn?.link ?? []) {
    const directory = declared.endsWith('/'), path = declared.replace(/\/$/, '');
    const from = join(home.userConfigRoot, localPath(path)), to = join(home.configRoot, localPath(path));
    if (!await pathExists(from)) continue;
    const existing = await disk.lstat(to).catch((error: unknown) => { if (missing(error)) return null; throw error; });
    if (existing?.isSymbolicLink() && (await disk.readlink(to)) === from) { linked.push(path); continue; }
    if (existing && !(directory && existing.isDirectory() && (await disk.readdir(to)).length === 0)) continue;
    if (existing) await disk.rmdir(to);
    await disk.mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await disk.symlink(from, to, directory ? directoryLinkType(from) : 'file');
    linked.push(path);
  }
  return linked;
}

function readSignInDocument(root: string, path: string): Promise<Record<string, unknown> | null> {
  return disk.readFile(join(root, localPath(path))).then(
    (bytes) => basename(path).startsWith('.env') ? { ...parseEnv(bytes.toString('utf8')) } : parseDocument(bytes, path),
    (error: unknown) => { if (missing(error)) return null; throw error; });
}

async function copySignInKeys(home: ResolvedAgentHome): Promise<{ covered: string[]; brought: boolean }> {
  const covered: string[] = [];
  let brought = false;
  for (const { path, keys } of home.signIn?.keys ?? []) {
    const source = await readSignInDocument(home.userConfigRoot, path);
    if (!source) continue;
    const wanted = declaredKeys(source, keys);
    if (!wanted.length) { covered.push(path); continue; }
    const next = { ...await readSignInDocument(home.configRoot, path) };
    for (const key of wanted) if (!Object.hasOwn(next, key)) next[key] = source[key];
    const target = join(home.configRoot, localPath(path)), temporary = `${target}.gugu-${randomUUID()}`;
    await disk.mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await disk.writeFile(temporary, basename(path).startsWith('.env')
      ? Object.entries(next).map(([key, value]) => `${key}=${JSON.stringify(String(value))}\n`).join('')
      : `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    await disk.rename(temporary, target);
    brought = true;
    // A key Gugu's file already had with another value was kept: that sign-in is not the person's.
    if (wanted.every((key) => next[key] === source[key])) covered.push(path);
  }
  return { covered, brought };
}

/** Stream resumable transcripts separately from the configuration-file budget. */
export async function copyAgentHomeHistory(home: ResolvedAgentHome, paths: readonly string[], sourceRoot?: string, signal?: AbortSignal): Promise<AgentHomeImportIssue[]> {
  const root = sourceRoot ?? (await realSource(home.userConfigRoot));
  const issues: AgentHomeImportIssue[] = [];
  const visit = async (path: string): Promise<void> => {
    signal?.throwIfAborted();
    if (excluded(path, home.credentialPaths)) { issues.push({ path, reason: 'sensitive' }); return; }
    const source = join(root, localPath(path)), target = join(home.configRoot, localPath(path));
    let created = false;
    try {
      await noLinks(root, dirname(source));
      const before = await disk.lstat(source);
      if (before.isSymbolicLink()) {
        const link = await importedLinkTarget(home, source, paths, root);
        await makeDirectory(home, dirname(target));
        try {
          await disk.symlink(link, target, await linkType(source, link));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          if (!(await disk.lstat(target)).isSymbolicLink() || (await disk.readlink(target)) !== link)
            issues.push({ path, reason: 'sourceChanged' });
        }
        return;
      }
      if (before.isDirectory()) {
        for (const name of (await disk.readdir(source)).sort()) await visit(`${path}/${name}`);
        return;
      }
      if (!before.isFile()) {
        issues.push({ path, reason: 'unreadable' });
        return;
      }
      const input = await disk.open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const opened = await input.stat();
        if (opened.ino !== before.ino || opened.dev !== before.dev) throw Object.assign(new Error('Source changed'), { code: 'ESTALE' });
        await makeDirectory(home, dirname(target));
        let output;
        try { output = await disk.open(target, 'wx', before.mode & 0o777); created = true; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const sameSize = (await disk.stat(target)).size === before.size;
          if (!sameSize || (await streamImportFile(target)) !== (await streamImportFile(source)))
            issues.push({ path, reason: 'sourceChanged' });
          return;
        }
        let read = 0;
        try {
          const buffer = Buffer.alloc(64 * 1024);
          for (;;) {
            signal?.throwIfAborted();
            const result = await input.read(buffer, 0, buffer.length, null);
            if (!result.bytesRead) break;
            if (read + result.bytesRead > before.size) throw Object.assign(new Error('Source changed'), { code: 'ESTALE' });
            for (let written = 0; written < result.bytesRead;) {
              written += (await output.write(buffer, written, result.bytesRead - written, null)).bytesWritten;
            }
            read += result.bytesRead;
          }
        } finally { await output.close(); }
        const after = await input.stat();
        await noLinks(root, source);
        const current = await disk.lstat(source);
        if (read !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs
          || current.ino !== before.ino || current.mtimeMs !== before.mtimeMs) throw Object.assign(new Error('Source changed'), { code: 'ESTALE' });
      } finally { await input.close(); }
    } catch (error) {
      if (created) await disk.rm(target, { force: true });
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;
      if (!missing(error)) issues.push(issue(path, error));
    }
  };
  for (const path of paths) await visit(localPath(path));
  return issues;
}
export async function diffAgentHome(home: ResolvedAgentHome, signal?: AbortSignal): Promise<{ entries: AgentHomeDiffEntry[]; issues: AgentHomeImportIssue[] }> {
  signal?.throwIfAborted();
  const marker = await readAgentHomeMarker(home);
  if (!marker) throw new AgentHomeNotImported(home.providerId);
  const { items, issues } = await collect(home, { signal }), source = new Map(items.map((item) => [item.id, item]));
  const entries: AgentHomeDiffEntry[] = [];
  const declarations = importDeclarations(home);
  for (const id of new Set([...Object.keys(marker.files), ...source.keys()])) {
    signal?.throwIfAborted();
    const item = source.get(id), path = item?.path ?? id.split('#')[0]!;
    const declaration = item ?? declarations.find((entry) => matchesPath(path, entry.path) && itemId(path, entry.spec) === id);
    // Older markers can reference files which are outside the current import allowlist.
    if (!declaration) continue;
    const { group, spec } = declaration;
    const target = localPath(item?.target ?? spec.target ?? path);
    let managedHash: string | undefined;
    try {
      managedHash = await currentItemHash(home, target, spec, group);
    } catch (error) { issues.push(issue(path, error)); continue; }
    const base = marker.files[id];
    // A rejected source is unreadable, never proof of a deletion.
    if (!item && issues.some((entry) => path === entry.path || path.startsWith(`${entry.path}/`))) continue;
    const uncertain = !base && marker.legacyBaseline === true;
    // A record made before write times were left out holds the whole file's hash: still that, Gugu's copy is as imported.
    const imported = spec.writeTimes && base === await currentItemHash(home, target, { ...spec, writeTimes: undefined }, group) ? managedHash : base;
    const state = diffEntryState(item?.hash, imported, managedHash, uncertain);
    entries.push({ id, path, group, state, ...(uncertain ? { uncertain: true } : {}),
      revision: hash(stable({ base, user: item?.hash, managed: managedHash })) });
  }
  return { entries, issues };
}
function diffEntryState(user: string | undefined, base: string | undefined, managed: string | undefined, uncertain: boolean): AgentHomeDiffState {
  if (user === undefined) return 'userDeleted';
  if (managed === user) return 'unchanged';
  if (!base) return managed || uncertain ? 'bothChanged' : 'userAdded';
  if (user === base) return 'guguChanged';
  return managed === base ? 'userChanged' : 'bothChanged';
}
export async function reimportAgentHome(home: ResolvedAgentHome, decisions: ReadonlySet<string>, expected?: ReadonlyMap<string, string>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const marker = await readAgentHomeMarker(home);
  if (!marker) throw new AgentHomeNotImported(home.providerId);
  const diff = await diffAgentHome(home, signal);
  if (expected && diff.entries.some((entry) => decisions.has(entry.id) && expected.get(entry.id) !== entry.revision)) {
    throw new Error('Configuration changed; review the differences again before importing');
  }
  const allowed = new Set(diff.entries.filter((entry) => decisions.has(entry.id)
    && ['userChanged', 'userAdded', 'bothChanged'].includes(entry.state)).map((entry) => entry.id));
  const revisions = expected ?? new Map(diff.entries.map((entry) => [entry.id, entry.revision]));
  const committed: Pick<Item, 'id' | 'hash' | 'group'>[] = [];
  const commitMarker = async (selected: readonly Pick<Item, 'id' | 'hash' | 'group'>[]) => {
    for (const item of selected) marker.files[item.id] = item.hash;
    marker.groups = [...new Set([...marker.groups, ...selected.map((item) => item.group)])];
    if (selected.length) delete marker.skipped;
    await writeMarker(home, marker);
  };
  let collected: Awaited<ReturnType<typeof collect>>;
  try {
    collected = await collect(home, {
      signal,
      strict: ({ id }) => allowed.has(id),
      consume: async (snapshots) => {
        for (const entries of byTarget(snapshots.filter((item) => allowed.has(item.id)))) {
          await writeItem(home, entries, 'reimport', (current, currentHash) => {
            for (const item of entries) {
              const managed = currentHash ?? (current ? contentHash(current, item.spec, item.group) : undefined);
              const revision = hash(stable({ base: marker.files[item.id], user: item.hash, managed }));
              if (revisions.get(item.id) !== revision) throw new Error('Configuration changed; review the differences again before importing');
            }
          }, signal);
          committed.push(...entries.map(({ id, hash, group }) => ({ id, hash, group })));
        }
      }
    });
  } catch (error) {
    // A completed write survives cancellation. Commit its marker so the retry does not treat it as a new conflict.
    // A retry uses the marker for files that finished publishing before cancellation.
    if (signal?.aborted && committed.length) await commitMarker(committed);
    throw error;
  }
  const { items, issues } = collected;
  const selected = items.filter((item) => allowed.has(item.id));
  if (selected.length !== allowed.size) throw new Error('Configuration changed; review the differences again before importing');
  await commitMarker(selected);
  return { issues: [...diff.issues, ...issues], imported: selected.length };
}

/** Migration-only edit, guarded by the same safe read and an optimistic content check. */
export async function updateAgentHomeSource(
  home: ResolvedAgentHome, path: string,
  update: (fs: Pick<PluginFs, 'read' | 'write'>, path: string) => Promise<void>
): Promise<AgentHomeImportIssue | undefined> {
  const root = await realSource(home.userConfigRoot);
  const target = join(root, localPath(path));
  let before: Buffer | null;
  try { before = await snapshot(root, target); }
  catch (error) { return issue(path, error); }
  if (!before) return;
  const original = before.toString('utf8');
  let next = original;
  try {
    await update({ read: async () => original, write: async (_path, content) => { next = content; } }, path);
  } catch (error) { return issue(path, error); }
  if (next === original) return;
  const temporary = `${target}.gugu-${randomUUID()}`;
  await disk.writeFile(temporary, next, { mode: (await disk.lstat(target)).mode & 0o777, flag: 'wx' });
  try {
    const current = await snapshot(root, target);
    if (!current || hash(current) !== hash(before)) throw new Error('Source changed; retry migration');
    await disk.rename(temporary, target);
  } finally { await disk.rm(temporary, { force: true }); }
}

/** Separate atomic record for native history relocation; no import-marker fields are inferred. */
export async function readAgentHomeRecord(home: ResolvedAgentHome, filename: string): Promise<unknown> {
  if (basename(filename) !== filename) throw new Error('Invalid managed home record name');
  const bytes = await snapshot(home.shadowHome, join(home.shadowHome, filename));
  return bytes ? JSON.parse(bytes.toString('utf8')) as unknown : null;
}
export async function writeAgentHomeRecord(home: ResolvedAgentHome, filename: string, record: unknown): Promise<void> {
  if (basename(filename) !== filename) throw new Error('Invalid managed home record name');
  await writeMarker(home, record, filename);
}
