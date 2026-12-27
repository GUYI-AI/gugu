/**
 * @@@one-plugin-one-item - a plugin is its files, its registry records and its enablement together: imported, compared,
 * kept and replaced as one, so it is never there in part. Its name is what the records know it by. What a name is made
 * of, and where the files of one sit, is each harness's declaration. So is whether a directory nothing records is a
 * plugin or a leftover.
 */
import { sha256Hex as hash } from '@gugu/core/local/sha256Hex';
import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import * as toml from 'smol-toml';
import type { ResolvedAgentHome } from '../capabilities/config-root';
import type { AgentHomePluginDirectories } from '../capabilities/session-bundle';
import { disk, linkType, makeDirectory, missing, object, parseDocument, replaceFile, snapshot, sorted, stable } from './agent-home-files';
import { streamImportFile } from './agent-home-migration';

/** A registry (`entries`) or the directories that together say what plugins there are. */
export type PluginDeclaration = {
  path: string;
  spec: {
    entries?: string; enablement?: true; nameField?: string; header?: readonly string[]; writeTimes?: readonly string[];
    directories?: AgentHomePluginDirectories;
  };
};
type TreeEntry = { path: string; hash: string; linkTarget?: string };
type Record_ = {
  kind: 'record'; key: string; path: string; value: unknown; header: Record<string, unknown>;
  document: Record<string, unknown>; bytes: Buffer; writeTimes?: readonly string[];
};
type Files = { kind: 'files'; key: string; at: readonly string[]; root: string; entries: TreeEntry[] };
export type PluginPart = Record_ | Files;

/** One configuration root being read: the person's, or Gugu's. */
export type PluginRoot = {
  root: string;
  /**
   * Where a declared path under this root is read from; throws ENOENT when nothing is there, and in the person's root
   * when a link leads nowhere.
   */
  real: (path: string) => Promise<string>;
  /** What a link found under it is to point to in the copy. */
  link: (path: string) => Promise<string>;
  /** Every path the import declares: one kept among the plugins' directories is not a plugin. */
  declared: ReadonlySet<string>;
  /** Directories the import brings, as `[in the person's root, in Gugu's]`: a record pointing into one is repointed. */
  moves: readonly (readonly [string, string])[];
};

const ITEM = '#{"plugin":';
export const pluginItemId = (name: string) => `#${stable({ plugin: name })}`;
export function pluginItemName(id: string): string | undefined {
  return id.startsWith(ITEM) ? (JSON.parse(id.slice(1)) as { plugin: string }).plugin : undefined;
}

const partKey = ({ path, spec }: PluginDeclaration) => spec.entries === undefined ? path : `${path}#${spec.entries}`;
/** A checkout's `.git` differs from one clone to the next (index, logs, pack names) over the same files: copied, not compared. */
const compared = (entries: readonly TreeEntry[]) => entries.filter(({ path }) => !path.split('/').includes('.git'));
/** A record without the fields its registry says only tell when it was written. */
function undated(value: unknown, times: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((entry) => undated(entry, times));
  if (!object(value) || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => times.includes(key) ? [] : [[key, undated(entry, times)]]));
}
const digest = (part: PluginPart) => hash(stable(part.kind === 'record'
  ? undated(sorted(part.value), part.writeTimes ?? []) : compared(part.entries)));
export const pluginHash = (parts: readonly PluginPart[]) =>
  hash(stable(parts.map((part) => [part.key, digest(part)]).sort(([a], [b]) => a!.localeCompare(b!))));
/** Everything in `held` is in `parts` as it is: writing `parts` over it only adds. */
export const pluginContains = (parts: readonly PluginPart[], held: readonly PluginPart[]) =>
  held.every((mine) => parts.some((part) => part.key === mine.key && digest(part) === digest(mine)));

/** A registered plugin can be between downloads. A folder with only empty directories has no payload either. */
function populated(part: PluginPart, prefix = ''): boolean {
  return part.kind === 'files' && compared(part.entries).some(({ path, hash, linkTarget }) =>
    hash !== 'directory' && (path.startsWith(prefix) || (linkTarget !== undefined && (!path || prefix.startsWith(path + '/')))));
}

/** Compare with the snapshot only. Registry paths never authorize a filesystem read. */
export function missingPluginFiles(
  parts: readonly PluginPart[], held: readonly PluginPart[], declarations: readonly PluginDeclaration[], published: string,
): boolean {
  if (held.some(current => populated(current) && !parts.some(part => part.key === current.key && populated(part)))) return true;
  const records = parts.flatMap(part => part.kind === 'record' ? [part.value] : []);
  for (const declaration of declarations) {
    const paths = declaration.spec.directories?.installedPaths?.(records);
    if (!paths?.length) continue;
    const files = parts.find(part => part.key === partKey(declaration));
    if (files?.kind !== 'files') return true;
    const root = join(published, declaration.path, ...files.at);
    for (const installed of paths) {
      const path = resolve(installed);
      if (path === root && populated(files)) continue;
      if (!path.startsWith(root + sep) || !populated(files, path.slice(root.length + 1).split(sep).join('/') + '/')) return true;
    }
  }
  return false;
}

function repoint(value: unknown, moves: PluginRoot['moves']): unknown {
  if (typeof value === 'string') {
    const move = moves.find(([from]) => value === from || value.startsWith(from + sep));
    return move ? move[1] + value.slice(move[0].length) : value;
  }
  if (Array.isArray(value)) return value.map((entry) => repoint(entry, moves));
  if (!object(value) || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, repoint(entry, moves)]));
}

/** Names and records come from files anyone may have written: none of them leads out of the declared directory. */
const below = (parts: readonly string[] | null) =>
  parts?.length && parts.every((part) => part && part !== '.' && part !== '..' && !/[/\\]/.test(part)) ? parts : null;

/** The members of a registry by name: a map keyed by it or, with `field`, a list whose members carry it. */
function members(registry: unknown, field?: string): [string, unknown][] {
  if (field === undefined) return object(registry) ? Object.entries(registry) : [];
  return !Array.isArray(registry) ? [] : [...new Map(registry.flatMap((member): [string, unknown][] =>
    object(member) && typeof member[field] === 'string' ? [[member[field], member]] : []))];
}

/**
 * The switch a plugin's parts carry: its last enablement record, in declaration order (a later file overrides an
 * earlier one), says on or off (`false` or `enabled: false`). Undefined: no enablement record names it.
 */
export function switchState(declarations: readonly PluginDeclaration[], parts: readonly PluginPart[]): boolean | undefined {
  const keys = new Set(declarations.filter(({ spec }) => spec.enablement).map(partKey));
  const last = parts.filter((part) => part.kind === 'record' && keys.has(part.key)).at(-1) as Record_ | undefined;
  return last && last.value !== false && !(object(last.value) && last.value.enabled === false);
}
export function disabledPlugin(enablement: readonly PluginDeclaration[], parts: readonly PluginPart[]): PluginPart[] {
  const keys = new Set(enablement.map(partKey));
  return parts.map(part => part.kind === 'record' && keys.has(part.key)
    ? { ...part, value: object(part.value) ? { ...part.value, enabled: false } : false } : part);
}

/** Whether the harness would load a plugin that holds these parts. */
export const switchedOn = (declarations: readonly PluginDeclaration[], parts: readonly PluginPart[]) =>
  switchState(declarations, parts) === true;

async function statOrNull(path: string): Promise<Stats | null> {
  try { return await disk.lstat(path); }
  catch (error) { if (missing(error)) return null; throw error; }
}

async function readTree(
  source: PluginRoot, directory: string, rules: AgentHomePluginDirectories, signal?: AbortSignal,
): Promise<TreeEntry[]> {
  if ((await disk.lstat(directory)).isSymbolicLink()) return [{ path: '', hash: '', linkTarget: await source.link(directory) }];
  const entries: TreeEntry[] = [];
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const name of (await disk.readdir(current)).sort()) {
      signal?.throwIfAborted();
      if (rules.ignore.includes(name)) continue;
      const full = join(current, name), path = prefix + name, stat = await disk.lstat(full);
      if (stat.isSymbolicLink()) entries.push({ path, hash: '', linkTarget: await source.link(full) });
      else if (stat.isDirectory()) {
        if (rules.retired && await statOrNull(join(full, rules.retired))) continue;
        entries.push({ path, hash: 'directory' });
        await walk(full, `${path}/`);
      } else if (stat.isFile()) entries.push({ path, hash: await streamImportFile(full, undefined, undefined, directory, signal) });
      else throw new Error('Plugin holds something that is not a file, directory or link');
    }
  };
  await walk(directory, '');
  return entries;
}

async function present(source: PluginRoot, path: string): Promise<boolean> {
  try { await source.real(path); return true; }
  catch (error) { if (missing(error)) return false; throw error; }
}

export type PluginReading = {
  plugins: Map<string, PluginPart[]>;
  /** A registry that could not be read (`registry`), or one plugin's files (its name). */
  failures: { path: string; registry: boolean; error: unknown }[];
};

/** What one registry records, by the name it is keyed by. */
async function readRecords(
  source: PluginRoot, declaration: PluginDeclaration, options: { name?: string; signal?: AbortSignal },
): Promise<[string, Record_][]> {
  const { path, spec } = declaration;
  const at = await source.real(resolve(source.root, path));
  const bytes = await snapshot(dirname(at), at, undefined, options.signal);
  if (!bytes) return [];
  const document = parseDocument(bytes, path);
  const header = Object.fromEntries((spec.header ?? []).filter((key) => key in document).map((key) => [key, document[key]]));
  return members(spec.entries ? document[spec.entries] : document, spec.nameField)
    .filter(([name]) => options.name === undefined || name === options.name)
    .map(([name, value]) => [name, { kind: 'record', key: partKey(declaration), path, value: repoint(value, source.moves), header, document, bytes,
      writeTimes: spec.writeTimes }]);
}

/** A link that cannot be followed may lead to a plugin: it is read as one, which reports why. */
const mayBeDirectory = (link: string) => disk.stat(link).then((target) => target.isDirectory(), () => true);

/** The names a directory gives by itself, one per directory in it or link to one. */
async function readNames(source: PluginRoot, { path }: PluginDeclaration): Promise<string[]> {
  const at = await source.real(resolve(source.root, path)), names: string[] = [];
  for (const entry of await disk.readdir(at, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || source.declared.has(`${path}/${entry.name}`)) continue;
    if (entry.isDirectory() || entry.isSymbolicLink() && await mayBeDirectory(join(at, entry.name))) names.push(entry.name);
  }
  return names;
}

/** The plugins under a root; with `name`, what that root holds of that one, recorded or not. */
export async function readPlugins(
  source: PluginRoot, declarations: readonly PluginDeclaration[], options: { name?: string; signal?: AbortSignal } = {},
): Promise<PluginReading> {
  const plugins = new Map<string, PluginPart[]>(), failures: PluginReading['failures'] = [];
  const add = (name: string, part: PluginPart) => plugins.set(name, [...(plugins.get(name) ?? []), part]);
  const unread = (path: string, error: unknown) => {
    options.signal?.throwIfAborted();
    if (!missing(error)) failures.push({ path, registry: true, error });
  };
  for (const declaration of declarations.filter(({ spec }) => spec.entries !== undefined)) {
    try {
      for (const [name, record] of await readRecords(source, declaration, options)) add(name, record);
    } catch (error) { unread(declaration.path, error); }
  }
  const names = new Set(plugins.keys());
  for (const declaration of declarations.filter(({ spec }) => spec.directories?.listed)) {
    try {
      for (const name of await readNames(source, declaration)) names.add(name);
    } catch (error) { unread(declaration.path, error); }
  }
  // An unread registry leaves every plugin's records unknown: a plugin read without them would be one in part.
  if (failures.length) return { plugins: new Map(), failures };
  for (const name of options.name === undefined ? names : [options.name]) {
    const records = (plugins.get(name) ?? []).flatMap((part) => part.kind === 'record' ? [part.value] : []);
    for (const declaration of declarations) {
      const rules = declaration.spec.directories, at = rules && below(rules.at(name, records));
      if (!rules || !at) continue;
      const directory = join(source.root, declaration.path, ...at);
      try {
        if (!await present(source, directory)) continue;
        add(name, { kind: 'files', key: partKey(declaration), at, root: directory,
          entries: await readTree(source, directory, rules, options.signal) });
      } catch (error) {
        options.signal?.throwIfAborted();
        failures.push({ path: name, registry: false, error });
        plugins.delete(name);
        break;
      }
    }
  }
  return { plugins, failures };
}

async function copyTree(files: Files, destination: string, signal?: AbortSignal): Promise<void> {
  const link = async (from: string, target: string, to: string) => disk.symlink(target, to, await linkType(from, target));
  const whole = files.entries[0];
  if (whole?.path === '') return link(files.root, whole.linkTarget!, destination);
  await disk.mkdir(destination, { mode: 0o700 });
  for (const entry of files.entries) {
    signal?.throwIfAborted();
    const from = join(files.root, entry.path), to = join(destination, entry.path);
    if (entry.linkTarget !== undefined) await link(from, entry.linkTarget, to);
    else if (entry.hash === 'directory') await disk.mkdir(to, { mode: 0o700 });
    else await streamImportFile(from, to, entry.hash, files.root, signal);
  }
}

type PluginWrite = { stage: string; undo: (() => Promise<void>)[] };

async function move(write: PluginWrite, from: string, to: string) {
  await disk.rename(from, to);
  write.undo.push(() => disk.rename(to, from));
}

/** Keep the old tree until all the records for this plugin have been published. */
async function replaceDirectory(
  write: PluginWrite, home: ResolvedAgentHome, target: string, files: Files, signal?: AbortSignal,
) {
  const staged = join(write.stage, randomUUID());
  await makeDirectory(home, dirname(target));
  await copyTree(files, staged, signal);
  if (await statOrNull(target)) await move(write, target, staged + '.previous');
  await move(write, staged, target);
}

/** Puts `value` in a registry under `name`, in the shape `members` reads; undefined takes the member out. */
function setMember(document: Record<string, unknown>, { entries, nameField }: PluginDeclaration['spec'], name: string, value: unknown) {
  const held = entries ? document[entries] : document;
  // The schema gives a list its key.
  if (nameField !== undefined && entries) {
    if (value === undefined && !Array.isArray(held)) return;
    const others = (Array.isArray(held) ? held : []).filter((member) => !(object(member) && member[nameField] === name));
    const was = Array.isArray(held) ? held.findIndex((member) => object(member) && member[nameField] === name) : -1;
    if (value !== undefined) others.splice(was < 0 ? others.length : was, 0, value);
    document[entries] = others;
    return;
  }
  if (value === undefined) {
    if (object(held)) delete held[name];
    return;
  }
  const next = object(held) ? held : {};
  next[name] = value;
  if (entries) document[entries] = next;
}

async function writeRegistry(
  write: PluginWrite, home: ResolvedAgentHome, path: string, declarations: readonly PluginDeclaration[], name: string, parts: readonly PluginPart[],
) {
  const target = join(home.configRoot, path);
  await makeDirectory(home, dirname(target));
  const existing = await snapshot(home.configRoot, target);
  const document = existing ? parseDocument(existing, path) : {};
  const before = stable(document);
  let source: Record_ | undefined;
  for (const declaration of declarations) {
    const part = parts.find((entry) => entry.key === partKey(declaration));
    const record = part?.kind === 'record' ? part : undefined;
    setMember(document, declaration.spec, name, record?.value);
    if (!record) continue;
    source = record;
    for (const [field, value] of Object.entries(record.header)) document[field] ??= value;
  }
  if (stable(document) === before) return;
  // @@@verbatim - when Gugu's copy comes out equal to the terminal's whole file, keep that file's own bytes.
  const bytes = source && stable(source.document) === stable(document) ? source.bytes
    : path.endsWith('.toml') ? toml.stringify(document) : `${JSON.stringify(document, null, 2)}\n`;
  const published = Buffer.from(bytes);
  const backup = join(write.stage, randomUUID());
  if (existing) await disk.writeFile(backup, existing, { mode: 0o600, flag: 'wx' });
  await replaceFile(home, target, existing, published, 0o600);
  write.undo.push(async () => {
    const current = await snapshot(home.configRoot, target);
    if (!current?.equals(published)) throw new Error('Plugin registry changed during rollback');
    if (existing) await disk.rename(backup, target);
    else await disk.unlink(target);
  });
}

async function publishPlugin(
  write: PluginWrite, home: ResolvedAgentHome, declarations: readonly PluginDeclaration[], name: string,
  parts: readonly PluginPart[], held: readonly PluginPart[], signal?: AbortSignal,
) {
  const obsolete: string[] = [];
  for (const declaration of declarations.filter(({ spec }) => spec.directories)) {
    const mine = (part: PluginPart): part is Files => part.kind === 'files' && part.key === partKey(declaration);
    const files = parts.find(mine), current = held.find(mine);
    const moved = !!current && files?.at.join('/') !== current.at.join('/');
    if (files && current && !moved && digest(files) === digest(current)) continue;
    if (files) await replaceDirectory(write, home, join(home.configRoot, declaration.path, ...files.at), files, signal);
    if (moved) obsolete.push(current.root);
  }
  const registries = declarations.filter(({ spec }) => spec.entries !== undefined);
  for (const path of new Set(registries.map((declaration) => declaration.path))) {
    await writeRegistry(write, home, path, registries.filter((declaration) => declaration.path === path), name, parts);
  }
  // Retire a moved folder only after its registry points at the new one.
  for (const path of obsolete) {
    await makeDirectory(home, dirname(path));
    await move(write, path, join(write.stage, randomUUID()));
  }
}

/** Undo this plugin's changes in reverse order so a failed update can be retried from the same baseline. */
export async function writePlugin(
  home: ResolvedAgentHome, declarations: readonly PluginDeclaration[], name: string,
  parts: readonly PluginPart[], held: readonly PluginPart[], signal?: AbortSignal,
): Promise<void> {
  const stage = await disk.mkdtemp(join(home.shadowHome, '.gugu-import-'));
  const write: PluginWrite = { stage, undo: [] };
  try {
    await publishPlugin(write, home, declarations, name, parts, held, signal);
  } catch (error) {
    const failures: unknown[] = [];
    for (const undo of write.undo.reverse()) {
      try { await undo(); } catch (failure) { failures.push(failure); }
    }
    // On rollback failure the staged directory may hold the last good copy.
    if (failures.length) throw new AggregateError([error, ...failures], 'Plugin rollback failed. Backups retained at ' + stage);
    await disk.rm(stage, { recursive: true, force: true });
    throw error;
  }
  await disk.rm(stage, { recursive: true, force: true });
}
