import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ResolvedAgentHome } from '../capabilities/config-root';
import { checkAgentHomeImportSpace, copyAgentHomeHistory, streamImportFile } from './agent-home-import';

const disk: typeof fs = process.versions.electron
  ? (createRequire(import.meta.url)('original-fs') as typeof import('node:fs')).promises : fs;

async function directory(root: string, path: string, shared?: { link: string; target: string }): Promise<void> {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('History path escapes its home');
  let current = root;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    try { await disk.mkdir(current, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const stat = await disk.lstat(current);
    if (stat.isSymbolicLink() && current === shared?.link && await disk.realpath(current) === await disk.realpath(shared.target)) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid managed history directory');
  }
}

/** Whether every byte of `prefix` starts `file` (compared in chunks; never loads either whole). */
async function startsWith(file: string, prefix: string): Promise<boolean> {
  const [whole, head] = await Promise.all([disk.open(file, 'r'), disk.open(prefix, 'r')]);
  try {
    const length = (await head.stat()).size;
    if ((await whole.stat()).size < length) return false;
    const a = Buffer.alloc(1 << 20), b = Buffer.alloc(1 << 20);
    for (let at = 0; at < length;) {
      const size = Math.min(a.length, length - at);
      await Promise.all([whole.read(a, 0, size, at), head.read(b, 0, size, at)]);
      if (!a.subarray(0, size).equals(b.subarray(0, size))) return false;
      at += size;
    }
    return true;
  } finally { await Promise.all([whole.close(), head.close()]); }
}

/**
 * Adds history to an already live home (manual selection, and the carry of Gugu's own chats). Stage first, then publish
 * complete files without swapping the home under a running harness. A session is decided once, on its primary file,
 * and its other files follow: Gugu's root has none → all are added; Gugu's copy is the same → missing files are added;
 * an append-only transcript whose copy in Gugu's root is an earlier part of it (`extend`) → that transcript is replaced
 * by the longer one, by rename; anything else → the session is left as it is in both roots.
 */
type Decision = 'add' | 'extend' | 'keep';
/** One session, on its primary file: missing or identical → add; an earlier part of an append-only file → extend. */
async function decide(staged: string, current: string, extendable: boolean): Promise<Decision> {
  const existing = await disk.lstat(current).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (!existing || (await streamImportFile(current)) === (await streamImportFile(staged))) return 'add';
  return extendable && existing.isFile() && await startsWith(staged, current) ? 'extend' : 'keep';
}

function isSessionPath(home: ResolvedAgentHome, path: string): boolean {
  return !isAbsolute(path) && !path.split(/[/\\]/).includes('..') && !!home.historySession?.(path);
}

/** Copies the selection into the stage and proves every file is still what the person's root holds. */
async function stageUnchanged(home: ResolvedAgentHome, stagingHome: ResolvedAgentHome, selected: readonly string[], signal: AbortSignal) {
  const issues = await copyAgentHomeHistory(stagingHome, selected, undefined, signal);
  if (issues.length) throw new Error('会话原文在复制时发生变化，请重新扫描后导入');
  for (const path of selected) {
    // Also catches files disappearing between planning and copying.
    const [before, after] = await Promise.all([streamImportFile(join(home.userConfigRoot, path)), streamImportFile(join(stagingHome.configRoot, path))]);
    if (before !== after) throw new Error('会话原文在复制时发生变化，请重新扫描后导入');
  }
}

/** Publishes one staged file: a no-replace link, or (extend) a rename over Gugu's earlier copy. */
async function publish(source: string, target: string, extend: boolean, primary: boolean, mayExtend: () => Promise<boolean>): Promise<'preserved' | 'extended' | { ino: number; dev: number }> {
  if (extend) {
    // Checked again just before the rename: a harness that wrote to Gugu's copy meanwhile keeps its writes. The
    // session's other files are the same earlier state in Gugu's root, so they follow the primary.
    if (primary && !(await startsWith(source, target) && await mayExtend())) return 'preserved';
    await disk.rename(source, target);
    return 'extended';
  }
  try {
    // link is an atomic no-replace publication on the same filesystem.
    await disk.link(source, target);
    const stat = await disk.lstat(target);
    return { ino: stat.ino, dev: stat.dev };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!(await disk.lstat(target)).isFile()) throw new Error('Invalid managed history file');
    return 'preserved';
  }
}

export async function appendAgentHomeHistory(
  home: ResolvedAgentHome,
  paths: readonly string[],
  options: {
    signal: AbortSignal;
    /** A batch validator can restrict publication to the files of accepted sessions. */
    validate: (root: string) => Promise<void | ReadonlySet<string>>;
    extend?: boolean;
    /** Asked immediately before a session's transcript is replaced: false keeps Gugu's copy. */
    mayExtend?: (sessionId: string) => Promise<boolean>;
  },
): Promise<{ added: string[]; preserved: string[]; extended: string[] }> {
  options.signal.throwIfAborted();
  // Publishing into a root whose link could not be made would leave a real `projects` there for good.
  if (home.unusable) throw new Error(home.unusable);
  const shared = home.sharedProjects ? { link: join(home.configRoot, 'projects'), target: home.sharedProjects } : undefined;
  const selected = [...new Set(paths)];
  for (const path of selected) if (!isSessionPath(home, path)) throw new Error('Invalid selected history');
  await checkAgentHomeImportSpace([{ home, groups: new Set(), historyPaths: selected }]);
  await disk.mkdir(dirname(home.shadowHome), { recursive: true, mode: 0o700 });
  await directory(home.shadowHome, home.configRoot);
  const stage = await disk.mkdtemp(join(dirname(home.shadowHome), '.gugu-history-'));
  const stagingHome = { ...home, shadowHome: stage, configRoot: join(stage, 'history') };
  const added: { path: string; ino: number; dev: number }[] = [];
  const preserved: string[] = [];
  const extended: string[] = [];
  try {
    await stageUnchanged(home, stagingHome, selected, options.signal);
    const accepted = await options.validate(stagingHome.configRoot);
    const publishing = accepted ? selected.filter(path => accepted.has(path)) : selected;
    const decision = new Map<string, Decision>();
    for (const path of publishing) {
      const session = home.historySession!(path)!;
      if (session.primary) decision.set(session.id, await decide(join(stagingHome.configRoot, path), join(home.configRoot, path), !!(options.extend && session.appendOnly)));
    }
    for (const path of publishing) {
      options.signal.throwIfAborted();
      const session = home.historySession!(path)!;
      const source = join(stagingHome.configRoot, path), target = join(home.configRoot, path);
      if (!(await disk.lstat(source)).isFile()) throw new Error('Selected history is not a regular file');
      const action = decision.get(session.id) ?? 'add';
      if (action === 'keep') { preserved.push(path); continue; }
      await directory(home.shadowHome, dirname(target), shared);
      const published = await publish(source, target, action === 'extend', session.primary,
        async () => await options.mayExtend?.(session.id) ?? true);
      if (published === 'preserved') preserved.push(path);
      else if (published === 'extended') extended.push(path);
      else added.push({ path, ...published });
    }
    return { added: added.map(item => item.path), preserved, extended };
  } catch (error) {
    // Only remove files this publication created. Never remove another writer's replacement.
    for (const item of added.reverse()) {
      const target = join(home.configRoot, item.path);
      const stat = await disk.lstat(target).catch(() => null);
      if (stat?.ino === item.ino && stat.dev === item.dev) await disk.unlink(target);
    }
    throw error;
  } finally { await disk.rm(stage, { recursive: true, force: true }); }
}
