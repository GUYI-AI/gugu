import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ResolvedAgentHome } from '../capabilities/config-root';
import { checkAgentHomeImportSpace, copyAgentHomeHistory, streamImportFile } from './agent-home-import';

const disk: typeof fs = process.versions.electron
  ? (createRequire(import.meta.url)('original-fs') as typeof import('node:fs')).promises : fs;

async function directory(root: string, path: string): Promise<void> {
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('History path escapes its home');
  let current = root;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    try { await disk.mkdir(current, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const stat = await disk.lstat(current);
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
export async function appendAgentHomeHistory(
  home: ResolvedAgentHome,
  paths: readonly string[],
  options: { signal: AbortSignal; validate: (root: string) => Promise<void>; extend?: boolean },
): Promise<{ added: string[]; preserved: string[]; extended: string[] }> {
  options.signal.throwIfAborted();
  const selected = [...new Set(paths)];
  for (const path of selected) {
    if (isAbsolute(path) || path.split(/[/\\]/).includes('..') || !home.historySession?.(path)) throw new Error('Invalid selected history');
  }
  await checkAgentHomeImportSpace([{ home, groups: new Set(), historyPaths: selected }]);
  await disk.mkdir(dirname(home.shadowHome), { recursive: true, mode: 0o700 });
  await directory(home.shadowHome, home.configRoot);
  const stage = await disk.mkdtemp(join(dirname(home.shadowHome), '.gugu-history-'));
  const stagingHome = { ...home, shadowHome: stage, configRoot: join(stage, 'history') };
  const added: { path: string; ino: number; dev: number }[] = [];
  const preserved: string[] = [];
  const extended: string[] = [];
  try {
    const issues = await copyAgentHomeHistory(stagingHome, selected, undefined, options.signal);
    if (issues.length) throw new Error('会话原文在复制时发生变化，请重新扫描后导入');
    for (const path of selected) {
      const source = join(home.userConfigRoot, path), target = join(stagingHome.configRoot, path);
      // Also catches files disappearing between planning and copying.
      const [before, after] = await Promise.all([streamImportFile(source), streamImportFile(target)]);
      if (before !== after) throw new Error('会话原文在复制时发生变化，请重新扫描后导入');
    }
    await options.validate(stagingHome.configRoot);
    const decision = new Map<string, 'add' | 'extend' | 'keep'>();
    for (const path of selected) {
      const session = home.historySession!(path)!;
      if (!session.primary) continue;
      const staged = join(stagingHome.configRoot, path), current = join(home.configRoot, path);
      const existing = await disk.lstat(current).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
      decision.set(session.id, !existing || (await streamImportFile(current)) === (await streamImportFile(staged)) ? 'add'
        : options.extend && session.appendOnly && existing.isFile() && await startsWith(staged, current) ? 'extend' : 'keep');
    }
    for (const path of selected) {
      options.signal.throwIfAborted();
      const session = home.historySession!(path)!;
      const source = join(stagingHome.configRoot, path), target = join(home.configRoot, path);
      if (!(await disk.lstat(source)).isFile()) throw new Error('Selected history is not a regular file');
      const action = decision.get(session.id) ?? 'add';
      if (action === 'keep') { preserved.push(path); continue; }
      await directory(home.shadowHome, dirname(target));
      if (action === 'extend') {
        // Checked again just before the rename: a harness that wrote to Gugu's copy meanwhile keeps its writes. The
        // session's other files are the same earlier state in Gugu's root, so they follow the primary.
        if (session.primary && !(await startsWith(source, target))) { preserved.push(path); continue; }
        await disk.rename(source, target);
        extended.push(path);
        continue;
      }
      try {
        // link is an atomic no-replace publication on the same filesystem.
        await disk.link(source, target);
        const stat = await disk.lstat(target);
        added.push({ path, ino: stat.ino, dev: stat.dev });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!(await disk.lstat(target)).isFile()) throw new Error('Invalid managed history file');
        preserved.push(path);
      }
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
