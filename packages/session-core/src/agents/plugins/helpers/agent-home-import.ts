import { sha256Hex as hash } from '@gugu/core/local/sha256Hex';
import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as toml from 'smol-toml';
import { parseEnv } from 'node:util';
import type { ResolvedAgentHome } from '../capabilities/config-root';
import type { AgentHomeGroupId, AgentHomeImportPath } from '../capabilities/session-bundle';
import type { PluginFs } from '../../runtime/fs';
import { filterUserHooks } from './hooks';
import {
  AgentHomeSensitiveLinkError,
  checkAgentHomeImportSpace,
  followAgentHomeImportPath,
  importedLinkTarget,
  resolveAgentHomeImportLink,
  streamImportFile
} from './agent-home-migration';
export * from './agent-home-migration';
export * from './agent-home-history';
import { directoryLinkType } from './directory-link';
import { disk, FILE_LIMIT, linkType, makeDirectory, missing, noLinks, object, parseDocument, snapshot, sorted, stable } from './agent-home-files';
import { pluginContains, pluginHash, pluginItemId, pluginItemName, readPlugins, switchedOn, switchState, writePlugin, writePluginRecords, type PluginPart, type PluginRoot } from './agent-home-plugins';
import { AGENT_HOME_NOT_IMPORTED } from '../../../workspace-server/agent-config/homes';

export const AGENT_HOME_MARKER = '.gugu-agent-home.json';

export class AgentHomeNotImported extends Error {
  readonly code = AGENT_HOME_NOT_IMPORTED;
  constructor(readonly providerId: string, options?: ErrorOptions) {
    super(`${providerId} has no imported configuration to compare yet. Import it first in Settings → Subscriptions, or on a server with gugu-server agent-home import ${providerId}.`, options);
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
  /** The groups there were to tick when the record was written; a group missing here arrived later. */
  offered?: AgentHomeGroupId[];
  files: Record<string, string>;
  /** Each plugin's switch when Gugu last agreed with the terminal about it; see `switchOffGroup`. */
  switches?: Record<string, boolean>;
  /** Made while the switches were part of the settings: what follows from it is what followed then. */
  beforePlugins?: true;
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
  /** A plugin item: `path` is its name. */
  parts?: PluginPart[];
};
type SnapshotItem = Item & { bytes: Buffer; source?: Buffer };
export type AgentHomeDiffState =
  | 'unchanged' | 'userChanged' | 'guguChanged' | 'bothChanged' | 'userAdded' | 'userDeleted';
export type AgentHomeDiffEntry = { id: string; path: string; group: AgentHomeGroupId; state: AgentHomeDiffState; uncertain?: boolean; revision: string;
  /** Taking it only switches the plugin off in Gugu. */
  switchOff?: true;
};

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
/** `bytes` without what the harness wrote there by itself; a table that only held that goes too. */
function withoutSelfWritten(bytes: Buffer, spec: PathSpec): Buffer {
  const parsed = parseDocument(bytes, spec.path);
  const at = (path: string) => path.split('.').reduce<unknown>((value, key) => object(value) ? value[key] : undefined, parsed);
  // Conditions are read before anything goes: the key one depends on may be the harness's own too.
  const own = (spec.selfWritten ?? []).flatMap((entry) => typeof entry === 'string' ? [entry]
    : at(entry.key) === entry.equals && at(entry.with) !== undefined ? [entry.key] : []);
  const remove = (table: Record<string, unknown>, [key, ...rest]: string[]): boolean => {
    const inner = table[key!];
    if (!rest.length) return key! in table && delete table[key!];
    if (!object(inner) || !remove(inner, rest)) return false;
    if (!Object.keys(inner).length) delete table[key!];
    return true;
  };
  for (const key of own) remove(parsed, key.split('.'));
  return Buffer.from(spec.path.endsWith('.toml') ? toml.stringify(parsed) : stable(parsed));
}
/** What an item is compared by, on either side: its content without what the harness wrote there by itself. */
const contentHash = (bytes: Buffer, spec: PathSpec, group?: AgentHomeGroupId) =>
  hash(project(spec.selfWritten ? withoutSelfWritten(bytes, spec) : bytes, spec, group));
const isPlugin = ({ spec }: { spec: PathSpec }) => spec.entries !== undefined || spec.directories !== undefined;
/** The path an item id names; a plugin's is its name. */
const itemPath = (id: string) => pluginItemName(id) ?? id.split('#')[0]!;
function itemId(path: string, spec: PathSpec): string {
  return spec.keys || spec.omitKeys ? `${path}#${stable({ keys: spec.keys, omitKeys: spec.omitKeys })}` : path;
}

async function realSource(path: string): Promise<string> {
  try { return await disk.realpath(path); }
  catch (error) { if (missing(error)) return path; throw error; }
}

const pluginDeclarations = (home: ResolvedAgentHome) => importDeclarations(home).filter(isPlugin);
const declaredPaths = (home: ResolvedAgentHome) => new Set(importDeclarations(home).map(({ path }) => path));

/** Records that point into the person's plugin directories are to point at the same ones in Gugu's root. */
async function pluginMoves(home: ResolvedAgentHome): Promise<PluginRoot['moves']> {
  const roots = [...new Set([home.userConfigRoot, await realSource(home.userConfigRoot)])];
  const published = home.publishedRoot ?? home.configRoot;
  const moves = await Promise.all(pluginDeclarations(home).filter(({ spec }) => spec.directories).map(async ({ path }) => {
    // A record may name a linked plugins directory by where it really is. A link to nowhere is reported when read.
    const real = await disk.realpath(join(home.userConfigRoot, path)).catch((error: unknown) => {
      if (missing(error) || (error as NodeJS.ErrnoException).code === 'ELOOP') return undefined;
      throw error;
    });
    const from = new Set([...roots.map((root) => join(root, path)), ...(real ? [real] : [])]);
    return [...from].map((entry) => [entry, join(published, path)] as const);
  }));
  return moves.flat();
}

async function personPlugins(home: ResolvedAgentHome, root: string, included: readonly string[]): Promise<PluginRoot> {
  return { root, moves: await pluginMoves(home), link: (path) => importedLinkTarget(home, path, included, root),
    real: (path) => followAgentHomeImportPath(home, path, root), declared: declaredPaths(home) };
}

/** Gugu's copy is compared as written: a record still pointing into the person's directories is not yet brought over. */
function managedPlugins(home: ResolvedAgentHome): PluginRoot {
  return { root: home.configRoot, moves: [], link: (path) => disk.readlink(path), declared: declaredPaths(home),
    real: async (path) => { await noLinks(home.configRoot, dirname(path)); await disk.lstat(path); return path; } };
}

/** What Gugu holds of one plugin. */
async function managedPlugin(home: ResolvedAgentHome, name: string): Promise<PluginPart[]> {
  const { plugins, failures } = await readPlugins(managedPlugins(home), pluginDeclarations(home), { name });
  if (failures.length) throw failures[0]!.error;
  return plugins.get(name) ?? [];
}

export function initializeManagedAgentHome(home: ResolvedAgentHome): Promise<void> {
  return makeDirectory(home, home.configRoot);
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
  const selection = importDeclarations(home, options.groups);
  const declarations = selection.filter((entry) => !isPlugin(entry)), named = selection.filter(isPlugin);
  const root = options.root ?? await realSource(home.userConfigRoot);
  const paths = [...new Set(declarations.map(entry => entry.path))].sort();
  const parent = paths.some(path => path.startsWith('../')) ? await realSource(dirname(home.userConfigRoot)) : root;
  for (const path of paths) await visit(path, path.startsWith('../') ? parent : root, 0);
  // After the files: a plugin's records go into settings files the walk above may have just written.
  if (named.length) await importPlugins();
  return { items, directories, issues, newestMtime, mcpSecrets: [...mcpSecrets], mcpNames: [...mcpNames], projectMcpCount };

  async function visit(path: string, boundary: string, depth: number): Promise<void> {
    options.signal?.throwIfAborted();
    if (seen.has(path)) return;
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
    const selected = declarations.filter((entry) => matchesPath(path, entry.path));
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

  async function importPlugins(): Promise<void> {
    const source = await personPlugins(home, root, selection.map(entry => entry.path));
    const { plugins, failures } = await readPlugins(source, named, { signal: options.signal });
    for (const { path, registry, error } of failures) {
      const strict = registry && named.some((entry) => entry.path === path && options.strict?.({ group: entry.group, id: path }));
      recordSourceReadFailure(path, error, strict, options, issues);
    }
    for (const [name, parts] of [...plugins].sort(([a], [b]) => a.localeCompare(b))) {
      const item: Item = { id: pluginItemId(name), path: name, target: name, group: named[0]!.group, spec: { path: name },
        mode: 0o700, hash: pluginHash(parts), count: 1, mcpCount: 0, parts };
      items.push(item);
      await options.consume?.([{ ...item, bytes: Buffer.alloc(0) }]);
    }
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
      const projected = project(content, spec, group);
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
      const item: Item = { ...itemMetadata(path, inputStat, entry), hash: contentHash(content, spec, group), count, mcpCount };
      items.push(item);
      snapshots.push({ ...item, bytes: projected, source: content });
    }
  }
}

// One at a time per record: reading an older one brings it, and Gugu's root, up to date.
const markerReads = new Map<string, Promise<AgentHomeMarker | null>>();
export function readAgentHomeMarker(home: ResolvedAgentHome, filename = AGENT_HOME_MARKER): Promise<AgentHomeMarker | null> {
  const key = join(home.shadowHome, filename);
  const read = (markerReads.get(key) ?? Promise.resolve(null)).catch(() => null).then(() => readMarker(home, filename));
  markerReads.set(key, read);
  return read;
}

async function readMarker(home: ResolvedAgentHome, filename: string): Promise<AgentHomeMarker | null> {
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
        offered: home.importGroups.map((group) => group.id), files: {}, legacyBaseline: true
      };
      await writeMarker(home, legacy);
      return legacy;
    }
    if (!object(value) || typeof value.importedAt !== 'string' || !object(value.files) || !Array.isArray(value.groups)) {
      throw new Error('Managed configuration import record is invalid');
    }
    const marker = value as AgentHomeMarker;
    if (filename === AGENT_HOME_MARKER && await rebaseRecord(home, marker)) await writeMarker(home, marker);
    return marker;
  } catch (error) { if (missing(error)) return null; throw error; }
}
/**
 * @@@redeclared-record - the record names items as they were declared when it was written (`config.toml` whole, later
 * split into keys; keys later moved into plugin records). Where a file is declared differently now, today's items take
 * their baseline from the side that still holds what was recorded: the terminal's, so what changed in Gugu stays, or
 * else Gugu's, so what changed only in the terminal follows. With neither they start without one, so a difference is
 * asked, never guessed. A group the file feeds now counts as imported where the record took something of it: what
 * its declaration left out was never imported, and counting it would have sync follow a group nobody ticked. A group
 * that arrived after the record says itself which earlier ticks brought its content (`broughtBy`), whether or not
 * there was any then.
 */
async function rebaseRecord(home: ResolvedAgentHome, marker: AgentHomeMarker): Promise<boolean> {
  const declarations = importDeclarations(home), files = declarations.filter((entry) => !isPlugin(entry));
  const stale = Object.keys(marker.files).filter((id) => !pluginItemName(id)
    && !files.some(({ path, spec }) => matchesPath(itemPath(id), path) && itemId(itemPath(id), spec) === id));
  const arrived = home.importGroups.filter(({ id }) => !marker.offered?.includes(id));
  if (!stale.length && !arrived.length) return false;
  const root = await realSource(home.userConfigRoot);
  const terminal = await readPlugins(await personPlugins(home, root, declarations.map(({ path }) => path)), declarations.filter(isPlugin));
  // While a terminal registry cannot be read, what it fed cannot be told apart: the record waits, and nothing changes.
  if (terminal.failures.some(({ registry }) => registry)) return false;
  offerGroups(home, marker, arrived);
  // Plugin registries the earlier import recorded, and those Gugu still holds as they were: nothing in these is a change made in Gugu.
  const recorded = new Set<string>(), untouched = new Set<string>();
  // Plugin files that import brought one by one and that were edited or removed in Gugu since.
  const edited = new Set<string>();
  let plugins = false;
  for (const id of stale) {
    const path = itemPath(id), now = files.filter((entry) => entry.path === path);
    const registries = [...new Set(declarations.filter((entry) => entry.spec.entries !== undefined
      && matchesPath(entry.path, path)).map((entry) => entry.path))];
    const fed = [...now, ...declarations.filter((entry) => isPlugin(entry)
      && (matchesPath(path, entry.path) || matchesPath(entry.path, path)))]
      .filter((entry) => marker.groups.includes(entry.group) || (!isPlugin(entry) && recordTook(id, entry.spec)));
    let kept: Buffer | undefined;
    for (const registry of registries) recorded.add(registry);
    if (await unlinkRegistries(home, path, registries, marker.files[id]!)) {
      for (const registry of registries) untouched.add(registry);
    } else if (now.length || registries.length) {
      const { source, gugu } = await asRecorded(home, root, id, marker.files[id]!);
      if (gugu && registries.includes(path)) untouched.add(path);
      kept = source ?? gugu;
    } else await noteEditedPluginFile(home, path, marker.files[id]!, edited);
    for (const { group, spec } of fed) {
      if (isPlugin({ spec })) plugins = true;
      else if (kept) marker.files[itemId(path, spec)] ??= contentHash(kept, spec, group);
      if (!marker.groups.includes(group)) marker.groups.push(group);
    }
    delete marker.files[id];
  }
  if (plugins) await baselinePlugins(home, marker, terminal.plugins, { recorded, untouched, edited });
  await rememberBrought(home, marker, terminal.plugins, recorded, untouched);
  return true;
}

async function noteEditedPluginFile(home: ResolvedAgentHome, path: string, recorded: string, edited: Set<string>) {
  const ofPlugin = pluginDeclarations(home).some((entry) => entry.spec.directories && matchesPath(path, entry.path));
  if (ofPlugin && await currentItemHash(home, localPath(path), { path }) !== recorded) edited.add(path);
}

/** Whether one of `paths` is inside a directory that `records` say is this plugin's. */
function insidePlugin(home: ResolvedAgentHome, name: string, records: readonly PluginPart[], paths: ReadonlySet<string>): boolean {
  const values = records.flatMap((part) => part.kind === 'record' ? [part.value] : []);
  return pluginDeclarations(home).some(({ spec, path }) => {
    const at = spec.directories?.at(name, values);
    return !!at && [...paths].some((file) => matchesPath(file, `${path.replace(/\/$/, '')}/${at.join('/')}`));
  });
}

/** The groups that arrived after the record are offered to it now, and counted where its ticks brought their content. */
function offerGroups(home: ResolvedAgentHome, marker: AgentHomeMarker, arrived: ResolvedAgentHome['importGroups']): void {
  if (arrived.some(({ id }) => id === 'plugins')) marker.beforePlugins = true;
  for (const { id, broughtBy } of arrived) {
    if (broughtBy?.every((group) => marker.groups.includes(group)) && !marker.groups.includes(id)) marker.groups.push(id);
  }
  marker.offered = home.importGroups.map((group) => group.id);
}

/**
 * @@@switch-off - what the terminal switches off or uninstalls is switched off in Gugu too, whether or not the person
 * took Plugins: an import made while they were settings followed that. Such an import followed it only while Gugu's copy
 * was as it last agreed with the terminal (`changedInGugu`); once the person changed anything there, it is asked, as any
 * change on both sides is. Only shrinking is followed this way; what the terminal adds still follows the ticked groups.
 */
function switchOffGroup(
  home: ResolvedAgentHome, marker: AgentHomeMarker, name: string, state: AgentHomeDiffState,
): AgentHomeGroupId | undefined {
  if (marker.switches?.[name] !== true) return;
  // A counted plugin whose change already follows is replaced whole, switched off with it.
  if (marker.groups.includes('plugins')) return state === 'userChanged' ? undefined : 'plugins';
  return home.importGroups.find(({ id }) => id === 'plugins')?.broughtBy?.find((group) => marker.groups.includes(group));
}

const enablementDeclarations = (home: ResolvedAgentHome) => pluginDeclarations(home).filter(({ spec }) => spec.enablement);
const SETTINGS_GROUPS: ReadonlySet<AgentHomeGroupId> = new Set(['settings', 'hooks', 'mcp']);

/** Whether Gugu's file holds more than `base`, or than nothing, beyond what its harness wrote by itself. */
async function editedInGugu(
  home: ResolvedAgentHome, path: string, { spec, group }: { spec: PathSpec; group: AgentHomeGroupId }, base: string | undefined,
): Promise<boolean> {
  // A file that is not there holds what an empty one would.
  const nothing = contentHash(Buffer.from(spec.path.endsWith('.toml') ? '' : '{}'), spec, group);
  return (await currentItemHash(home, localPath(spec.target ?? path), spec, group) ?? nothing) !== (base ?? nothing);
}

/**
 * Whether Gugu's copy was changed there since it last agreed with the terminal: an imported file edited or removed, a
 * setting, hook or MCP server file added, or a plugin switched, installed or removed. What cannot be read counts.
 */
async function changedInGugu(home: ResolvedAgentHome, marker: AgentHomeMarker): Promise<boolean> {
  const enablement = enablementDeclarations(home);
  if (!enablement.length) return false;
  const files = importDeclarations(home).filter((entry) => !isPlugin(entry));
  const ids = new Set([...Object.keys(marker.files).filter((id) => !pluginItemName(id)),
    ...files.filter(({ group }) => SETTINGS_GROUPS.has(group)).map(({ path, spec }) => itemId(path, spec))]);
  try {
    for (const id of ids) {
      const path = itemPath(id);
      const declaration = files.find((entry) => matchesPath(path, entry.path) && itemId(path, entry.spec) === id);
      if (declaration && await editedInGugu(home, path, declaration, marker.files[id])) return true;
    }
    const { plugins, failures } = await readPlugins(managedPlugins(home), enablement);
    const held = [...plugins].map(([name, parts]) => [name, switchState(enablement, parts)] as const);
    return !!failures.length || stable(sorted(Object.fromEntries(held))) !== stable(sorted(marker.switches ?? {}));
  } catch { return true; }
}

/** `theirs` as a switch-off of what Gugu holds: its own record switched off, so nothing else in it is replaced. */
async function onlySwitched(home: ResolvedAgentHome, name: string, theirs: PluginPart[]): Promise<PluginPart[]> {
  const declarations = enablementDeclarations(home);
  const held = (await readPlugins(managedPlugins(home), declarations, { name })).plugins.get(name) ?? [];
  return theirs.map((part) => {
    const own = held.find((entry) => entry.key === part.key);
    if (own?.kind !== 'record' || switchState(declarations, [part]) !== false) return own ?? part;
    return { ...own, value: object(own.value) ? { ...own.value, enabled: false } : false };
  });
}

async function switchOff(home: ResolvedAgentHome, marker: AgentHomeMarker, name: string): Promise<void> {
  const declarations = pluginDeclarations(home);
  const source = await personPlugins(home, await realSource(home.userConfigRoot), importDeclarations(home).map(({ path }) => path));
  const terminal = await readPlugins(source, declarations, { name });
  if (terminal.failures.length) throw terminal.failures[0]!.error;
  const theirs = terminal.plugins.get(name) ?? [];
  // Uninstalled and counted: every record of it goes, as its registries would have followed. Otherwise what loads it.
  // Files the terminal's CLI left behind are not an install.
  const whole = !theirs.some((part) => part.kind === 'record') && marker.groups.includes('plugins');
  await writePluginRecords(home, whole ? declarations : enablementDeclarations(home), name,
    whole ? theirs : await onlySwitched(home, name, theirs));
  rememberSwitches(home, marker, [{ path: name, parts: theirs }]);
  if (whole) delete marker.files[pluginItemId(name)];
}

/** Keeps each plugin's switch as just taken from the terminal. */
function rememberSwitches(home: ResolvedAgentHome, marker: AgentHomeMarker, items: readonly Pick<Item, 'path' | 'parts'>[]): void {
  const declarations = pluginDeclarations(home), switches = new Map(Object.entries(marker.switches ?? {}));
  for (const { path, parts } of items) {
    if (!parts) continue;
    const on = switchState(declarations, parts);
    if (on === undefined) switches.delete(path);
    else switches.set(path, on);
  }
  if (switches.size || marker.switches) marker.switches = Object.fromEntries(switches);
}

/** How the file `id` names was declared when it was recorded. */
const recordedDeclaration = (id: string): Partial<PathSpec> =>
  id === itemPath(id) ? {} : JSON.parse(id.slice(itemPath(id).length + 1)) as Partial<PathSpec>;
/** Whether the record `id` names took anything of what `spec` takes now. */
function recordTook(id: string, { keys }: PathSpec): boolean {
  const then = recordedDeclaration(id);
  if (!keys) return !then.keys;
  return keys.some((key) => (then.keys?.includes(key) ?? true) && !then.omitKeys?.includes(key));
}

/** The file `id` names, on each side that still holds what was recorded under it. */
async function asRecorded(home: ResolvedAgentHome, root: string, id: string, recorded: string) {
  const path = itemPath(id);
  const declared = recordedDeclaration(id);
  const own = importDeclarations(home).filter((entry) => entry.spec.selfWritten && matchesPath(path, entry.path));
  const matching = async (read: () => Promise<Buffer | null>) => {
    // A file that cannot be read is not known to be as recorded; comparing it reports why.
    try {
      const bytes = await read();
      // What the harness wrote there by itself since is no change: the file is compared, and kept, without it.
      return bytes ? [bytes, ...own.map(({ spec }) => withoutSelfWritten(bytes, spec))]
        .find((each) => hash(project(each, { ...declared, path })) === recorded) : undefined;
    } catch { return undefined; }
  };
  return {
    source: await matching(async () => {
      const at = await followAgentHomeImportPath(home, resolve(root, path), root);
      return snapshot(dirname(at), at);
    }),
    gugu: await matching(() => snapshot(home.configRoot, resolve(home.configRoot, path))),
  };
}

/**
 * @@@linked-registry - an earlier import brought a linked plugins directory, or a linked registry, as the link itself.
 * Nothing is written through a link, so it becomes Gugu's own, holding the registries it showed; the plugins' files
 * follow with them.
 */
async function unlinkRegistries(home: ResolvedAgentHome, path: string, registries: readonly string[], recorded: string) {
  if (!registries.length) return false;
  const link = join(home.configRoot, path);
  const stat = await disk.lstat(link).catch((error: unknown) => { if (missing(error)) return null; throw error; });
  if (!stat?.isSymbolicLink() || hash(`symlink:${await disk.readlink(link)}`) !== recorded) return false;
  const shown = await Promise.all(registries.map(async (registry) => {
    const target = join(home.configRoot, registry);
    const bytes = await disk.readFile(target).catch((error: unknown) => { if (missing(error)) return null; throw error; });
    return { target, bytes };
  }));
  await disk.unlink(link);
  for (const { target, bytes } of shown) {
    if (!bytes) continue;
    await makeDirectory(home, dirname(target));
    await disk.writeFile(target, bytes, { mode: 0o600, flag: 'wx' });
  }
  return true;
}

/**
 * The switches an earlier import brought, by a registry it recorded: as Gugu holds them where that file is still as
 * imported, else as the terminal has them, so what was switched, added or removed in Gugu since then shows.
 */
async function rememberBrought(
  home: ResolvedAgentHome, marker: AgentHomeMarker, terminal: ReadonlyMap<string, PluginPart[]>,
  recorded: ReadonlySet<string>, untouched: ReadonlySet<string>,
) {
  const declarations = enablementDeclarations(home);
  const gugu = await readPlugins(managedPlugins(home), declarations);
  const switches = new Map(Object.entries(marker.switches ?? {}));
  for (const name of new Set([...gugu.plugins.keys(), ...terminal.keys()])) {
    const held = gugu.plugins.get(name) ?? [], theirs = terminal.get(name) ?? [];
    const records = [...held, ...theirs].flatMap((part) => part.kind === 'record'
      && switchState(declarations, [part]) !== undefined ? [part.path] : []);
    if (!records.length || !records.every((path) => recorded.has(path))) continue;
    const asImported = records.every((path) => untouched.has(path));
    // One only the terminal has, in a file as imported, was added there since and never brought.
    const on = asImported ? switchState(declarations, held) : switchState(declarations, theirs);
    if (on !== undefined) switches.set(name, on);
  }
  if (switches.size) marker.switches = Object.fromEntries(switches);
}

/**
 * @@@records-baseline - an earlier import brought a plugin's records and no files: the files beside them in Gugu are
 * copies its own harness made. So one whose records are as imported has those alone as its baseline, and the terminal's
 * follows, files and all. A record was changed in Gugu when it is in a file changed there, does not name the terminal's
 * directories as the import left it, and is not what the terminal records either: that plugin has no baseline, and is
 * asked. So is one Gugu does not hold although every file that import recorded it in has changed: it may have been
 * removed there. A plugin whose files that import did bring, and that were edited or removed in Gugu, has no baseline
 * either: the terminal's would replace the edit.
 */
const recordsBaseline = (parts: readonly PluginPart[]) => `records:${pluginHash(parts.filter((part) => part.kind === 'record'))}`;
/** A baseline neither side can equal: the files a harness leaves behind a removed plugin must not stand for it. */
const REMOVED_IN_GUGU = 'removed-in-gugu';
async function baselinePlugins(
  home: ResolvedAgentHome, marker: AgentHomeMarker, terminal: ReadonlyMap<string, PluginPart[]>,
  { recorded, untouched, edited }: Record<'recorded' | 'untouched' | 'edited', ReadonlySet<string>>,
) {
  const records = pluginDeclarations(home).filter(({ spec }) => spec.entries !== undefined);
  const enablement = enablementDeclarations(home);
  const gugu = await readPlugins(managedPlugins(home), records);
  // What an unreadable registry of Gugu's holds is unknown, not removed: nothing is concluded from it.
  if (gugu.failures.length) return;
  // Repointed as a copy of the terminal's would be.
  const copied = await readPlugins({ ...managedPlugins(home), moves: await pluginMoves(home) }, records);
  for (const [name, held] of gugu.plugins) {
    const theirs = terminal.get(name) ?? [];
    // Repointing changes nothing in a record that does not name the terminal's directories.
    // Kimi keeps a plugin's switch in the record that also names its folder: repointing alone would hide one flipped here.
    const flipped = switchState(enablement, held) !== switchState(enablement, theirs);
    const changed = insidePlugin(home, name, copied.plugins.get(name)!, edited)
      || copied.plugins.get(name)!.some((part) => part.kind === 'record' && !untouched.has(part.path)
        && (pluginContains(held, [part]) && !pluginContains(theirs, [part])
          || flipped && switchState(enablement, [part]) !== undefined));
    if (!changed) marker.files[pluginItemId(name)] ??= recordsBaseline(held);
  }
  for (const [name, theirs] of terminal) {
    const imported = theirs.filter((part) => part.kind === 'record' && recorded.has(part.path));
    if (!gugu.plugins.has(name) && imported.length && imported.every((part) => part.kind === 'record' && !untouched.has(part.path))) {
      marker.files[pluginItemId(name)] ??= REMOVED_IN_GUGU;
    }
  }
}

async function writeMarker(home: ResolvedAgentHome, marker: unknown, filename = AGENT_HOME_MARKER): Promise<void> {
  const destination = join(home.shadowHome, filename), temporary = `${destination}.${randomUUID()}`;
  await disk.writeFile(temporary, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try { await disk.rename(temporary, destination); }
  finally { await disk.rm(temporary, { force: true }); }
}

async function writeItem(
  home: ResolvedAgentHome, items: SnapshotItem[], mode: 'import' | 'upgrade' | 'repair' | 'reimport',
  guard?: (current: Buffer | null, currentHash?: string) => void,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  const first = items[0]!;
  if (first.parts) return writePluginItem(home, first, first.parts, mode, guard, signal);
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
async function writePluginItem(
  home: ResolvedAgentHome, item: Item, parts: PluginPart[], mode: 'import' | 'upgrade' | 'repair' | 'reimport',
  guard?: (current: Buffer | null, currentHash?: string) => void, signal?: AbortSignal,
): Promise<void> {
  const held = await managedPlugin(home, item.path);
  const before = held.length ? pluginHash(held) : undefined;
  guard?.(null, before);
  if (before === item.hash) return;
  if (before && mode !== 'reimport' && !pluginContains(parts, held))
    throw new ManagedConfigurationDiffers('Managed configuration already differs at ' + item.path);
  await writePlugin(home, managedPlugins(home), pluginDeclarations(home), item.path, parts, signal);
}
/** What Gugu holds of a plugin, and whether the terminal's has all of it: writing that over it only adds. */
async function managedPluginState(home: ResolvedAgentHome, name: string, parts: PluginPart[] | undefined) {
  const held = await managedPlugin(home, name);
  if (!held.length) return { managedHash: undefined, onlyAdds: false, records: undefined, held };
  return { managedHash: pluginHash(held), onlyAdds: !!parts && pluginContains(parts, held), records: recordsBaseline(held), held };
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
      || Object.keys(marker.files).some(id => !source.has(id) && !unread(home, id, issues)));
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
        offered: home.importGroups.map((group) => group.id),
        files: Object.fromEntries(items.filter(item => !notLinked.has(item.path)).map(item => [item.id, item.hash])),
        ...(options.skip ? { skipped: true } : {}),
        ...(signInSource ? { signInSource } : {}),
        ...(options.migratedFrom ? { migratedFrom: options.migratedFrom } : {}),
        ...options.upgradeSummary?.(issues),
      };
      rememberSwitches(target, marker, items.filter(item => !notLinked.has(item.path)));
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
  const changed = !!marker.beforePlugins && await changedInGugu(home, marker);
  for (const id of new Set([...Object.keys(marker.files), ...source.keys(), ...Object.keys(marker.switches ?? {}).map(pluginItemId)])) {
    signal?.throwIfAborted();
    const item = source.get(id), path = item?.path ?? itemPath(id), plugin = pluginItemName(id) !== undefined;
    const declaration = item ?? declarations.find((entry) => plugin ? isPlugin(entry)
      : matchesPath(path, entry.path) && itemId(path, entry.spec) === id);
    // Older markers can reference files which are outside the current import allowlist.
    if (!declaration) continue;
    const { group, spec } = declaration;
    let managed: ManagedState = { managedHash: undefined, onlyAdds: false, held: [] };
    try {
      if (plugin) managed = await managedPluginState(home, path, item?.parts);
      else managed.managedHash = await currentItemHash(home, localPath(item?.target ?? spec.target ?? path), spec, group);
    } catch (error) { issues.push(issue(path, error)); continue; }
    if (!item && unread(home, id, issues)) continue;
    const entry = diffEntry(home, marker, changed, { id, path, group, plugin, item, managed });
    if (entry) entries.push(entry);
  }
  return { entries, issues };
}
function diffEntry(
  home: ResolvedAgentHome, marker: AgentHomeMarker, changed: boolean,
  { id, path, group, plugin, item, managed }: {
    id: string; path: string; group: AgentHomeGroupId; plugin: boolean; item: Item | undefined; managed: ManagedState;
  },
): AgentHomeDiffEntry | undefined {
  const base = marker.files[id], uncertain = !base && marker.legacyBaseline === true;
  const declarations = pluginDeclarations(home);
  const turnedOff = plugin && switchedOn(declarations, managed.held) && !switchedOn(declarations, item?.parts ?? []);
  let state = entryState(item?.hash, base, managed, uncertain);
  const off = turnedOff && !changed ? switchOffGroup(home, marker, path, state) : undefined;
  if (turnedOff && changed && state === 'userChanged') state = 'bothChanged';
  // With none of these the plugin is only remembered as switched on: there is nothing to compare.
  if (!item && !base && !off) return;
  return { id, path, ...(off ? { group: off, state: 'userChanged', switchOff: true } : { group, state }),
    ...(uncertain ? { uncertain: true } : {}),
    // A switch-off stops being one once Gugu's copy changes, so a decision on it must not outlive that.
    revision: hash(stable({ base, user: item?.hash, managed: managed.managedHash, ...(off ? { switchOff: true } : {}) })) };
}
/** A rejected source is unreadable, never proof of a deletion; an unread source of names leaves every plugin unknown. */
function unread(home: ResolvedAgentHome, id: string, issues: readonly AgentHomeImportIssue[]): boolean {
  const naming = pluginItemName(id) === undefined ? [] : pluginDeclarations(home)
    .filter(({ spec }) => spec.entries !== undefined || spec.directories?.listed).map(({ path }) => path);
  return issues.some((issue) => matchesPath(itemPath(id), issue.path) || naming.includes(issue.path));
}
/** What Gugu holds of an item; `onlyAdds` and `records` are a plugin's. */
type ManagedState = { managedHash: string | undefined; onlyAdds: boolean; records?: string; held: PluginPart[] };
function entryState(user: string | undefined, base: string | undefined, managed: ManagedState, uncertain: boolean): AgentHomeDiffState {
  const { managedHash, onlyAdds, records } = managed;
  // A plugin Gugu holds a part of and no record of: completing it replaces nothing.
  if (!base && onlyAdds && managedHash !== user) return 'userAdded';
  // A records baseline stands for Gugu's copy while its records are those, whatever files are beside them.
  const asImported = base !== undefined && records === base && managedHash !== user;
  return diffEntryState(user, base, asImported ? base : managedHash, uncertain);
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
  const chosen = diff.entries.filter((entry) => decisions.has(entry.id)
    && ['userChanged', 'userAdded', 'bothChanged'].includes(entry.state));
  const allowed = new Set(chosen.filter((entry) => !entry.switchOff).map((entry) => entry.id));
  const off = chosen.filter((entry) => entry.switchOff);
  for (const entry of off) {
    signal?.throwIfAborted();
    await switchOff(home, marker, entry.path);
    await writeMarker(home, marker);
  }
  const revisions = expected ?? new Map(diff.entries.map((entry) => [entry.id, entry.revision]));
  type Committed = Pick<Item, 'id' | 'hash' | 'group' | 'path' | 'parts'>;
  const committed: Committed[] = [];
  const commitMarker = async (selected: readonly Committed[]) => {
    for (const item of selected) marker.files[item.id] = item.hash;
    rememberSwitches(home, marker, selected);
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
          committed.push(...entries.map(({ id, hash, group, path, parts }) => ({ id, hash, group, path, parts })));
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
  // A followed switch-off is agreed with the terminal too: what it does with the plugin next is compared with this.
  const followed = new Set(off.map((entry) => entry.id));
  await commitMarker([...selected, ...items.filter((item) => followed.has(item.id) && marker.files[item.id] !== undefined)]);
  return { issues: [...diff.issues, ...issues], imported: selected.length + off.length };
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
