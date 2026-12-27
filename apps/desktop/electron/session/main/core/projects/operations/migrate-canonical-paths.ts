import { writeProjectMigrationRecord as writeRecord } from './write-project-migration-record';
import { copyFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { and, eq, ne } from 'drizzle-orm';
import { canonicalPath, localPath, type CanonicalPath } from '@gugu/session-core/files';
import { db, type AppDb, type DrizzleTx } from '@main/db/client';
import { projects, workspaces } from '@main/db/schema';
import { KV } from '@main/db/kv';
import { log } from '@main/lib/logger';
import { newPlaceOf } from './moved-paths';
import { computeWorkspaceKey } from '@main/core/workspaces/workspace-key';
import type { OpenedOutput } from '@gugu/session-core/acp/client';

/**
 * @@@canonical-path migration: records written before a folder had one spelling — a server's task folder recorded through
 * the account link `accounts/<id>` (left by the 11-03 move to `account`), a project typed with a trailing slash — are
 * rewritten once into it, so nothing past them ever compares two spellings of one folder. An App's source the account has a
 * copy of now is the copy (moved-paths.ts). The link itself stays on disk:
 * paths outside these records (an old chat's file link, a tool's history) still open through it.
 *
 * Only aliases Gugu made are followed: any other link may have taken a folder's place since it was recorded, and the
 * record keeps naming the folder, not where that link leads (sandbox-plan.ts refuses such a folder).
 *
 * Recorded before it is changed (`file`): what each row was, for a rollback. Idempotent: a row already canonical is left.
 * A row whose canonical spelling another row already holds is left as it is and said (`conflicts`): two records of one
 * folder are a merge, never decided here.
 */
type CanonicalPathMigrationRecord = {
  version: 1;
  moved: { table: 'projects' | 'workspaces'; id: string; from: string; to: string; at: string }[];
};

function readRecord(file: string): CanonicalPathMigrationRecord {
  if (!existsSync(file)) return { version: 1, moved: [] };
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as CanonicalPathMigrationRecord;
  if (parsed?.version !== 1 || !Array.isArray(parsed.moved)) throw new Error(`${file}: not a canonical-path migration record`);
  return parsed;
}

/** A server's `accounts/<id>` is its link to `account` (server-boot.cjs): what was recorded through it is in `account`. */
function pastAccountLink(value: string): string {
  const home = process.env.GUGU_SERVER_HOME;
  if (!home) return value;
  for (const spelled of [path.resolve(home), canonicalPath(home)]) {
    const [links, id, ...inside] = path.relative(spelled, value).split(path.sep);
    if (links === 'accounts' && id) return path.join(canonicalPath(home), 'account', ...inside);
  }
  return value;
}

function currentPath(value: string): CanonicalPath | null {
  if (!path.isAbsolute(value)) return null;
  const spelled = pastAccountLink(path.resolve(localPath(value)));
  const moved = newPlaceOf(spelled), real = canonicalPath(moved);
  // Where Gugu moved nothing, the folder must be where its record says: a different real path is a link on the way.
  return moved !== spelled || real === spelled ? real : null;
}

type CanonicalPathMigration = {
  moved: CanonicalPathMigrationRecord['moved'];
  conflicts: { table: 'projects' | 'workspaces'; id: string; path: string }[];
};

type Move = CanonicalPathMigrationRecord['moved'][number] & { to: CanonicalPath };

/** The rows: projects and workspaces of this machine. */
function allMoves(): Move[] {
  const at = new Date().toISOString();
  const projectMoves = db.select({ id: projects.id, path: projects.path }).from(projects)
    .where(eq(projects.workspaceProvider, 'local')).all()
    .flatMap((row) => {
      const to = currentPath(row.path);
      return to && to !== row.path ? [{ table: 'projects' as const, id: row.id, from: row.path as string, to, at }] : [];
    });
  const workspaceMoves = db.select({ id: workspaces.id, path: workspaces.path, location: workspaces.location }).from(workspaces).all()
    .flatMap((row) => {
      if (!row.path || row.location === 'remote') return [];
      const to = currentPath(row.path);
      return to && to !== row.path ? [{ table: 'workspaces' as const, id: row.id, from: row.path as string, to, at }] : [];
    });
  return [...projectMoves, ...workspaceMoves];
}

/** A row of the table, other than `id`, holds the folder. */
const isTaken = (on: AppDb | DrizzleTx, { table, id, to }: Pick<Move, 'table' | 'id' | 'to'>): boolean => (table === 'projects'
  ? on.select({ id: projects.id }).from(projects).where(and(eq(projects.path, to), ne(projects.id, id))).get()
  : on.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.key, computeWorkspaceKey(to)), ne(workspaces.id, id))).get()) !== undefined;

/** What `migrateCanonicalPaths` will move: of two rows of one folder, the first. What goes by a folder's path follows
 * first (the two below): once the rows are moved, a start that was cut short there would not come back to it.
 * `unused`: no row names the new folder yet, so what is there by its path is an earlier start's copy, and the old one goes on. */
export function canonicalPathMoves(): (Move & { unused: boolean })[] {
  const moves = allMoves();
  return moves.filter((move, at) => !isTaken(db, move) && moves.findIndex(({ table, to }) => table === move.table && to === move.to) === at)
    .map(move => ({ ...move, unused: !(['projects', 'workspaces'] as const).some(table => isTaken(db, { table, id: '', to: move.to })) }));
}

export function migrateCanonicalPaths(file: string): CanonicalPathMigration {
  const conflicts: CanonicalPathMigration['conflicts'] = [], moves = allMoves();
  if (moves.length === 0) return { moved: [], conflicts };
  // 先记、后改:记录写不下去就不改,回滚永远知道改过哪些行。
  const record = readRecord(file);
  record.moved.push(...moves);
  writeRecord(file, record);
  const moved: CanonicalPathMigrationRecord['moved'] = [];
  db.transaction((tx) => {
    for (const move of moves) {
      if (isTaken(tx, move)) { conflicts.push({ table: move.table, id: move.id, path: move.from }); continue; }
      if (move.table === 'projects') tx.update(projects).set({ path: move.to }).where(eq(projects.id, move.id)).run();
      else tx.update(workspaces).set({ path: move.to, key: computeWorkspaceKey(move.to) }).where(eq(workspaces.id, move.id)).run();
      moved.push(move);
    }
  });
  // Said at every start while it stands (the run is idempotent, so a conflict comes back each time), at warn: it is the
  // one outcome a person has to act on.
  if (conflicts.length > 0) {
    log.warn('canonical paths: rows left as they were, another row holds their folder', { count: conflicts.length, first: conflicts[0]!.path, conflicts });
  }
  return { moved, conflicts };
}

/** What each session has opened (`session-outputs`), in the folders' new spelling: its cards and reads match the files'. */
export async function migrateSessionOutputPaths(moved: readonly { from: string; to: string }[]): Promise<number> {
  if (moved.length === 0) return 0;
  const store = new KV<Record<string, OpenedOutput[]>>('session-outputs');
  const rewrite = (value: string) => {
    for (const { from, to } of moved) {
      if (value === from) return to;
      if (value.startsWith(from + path.sep)) return to + value.slice(from.length);
    }
    return value;
  };
  let changed = 0;
  for (const [sessionId, outputs] of Object.entries(await store.getAll())) {
    if (!Array.isArray(outputs)) continue;
    let touched = false;
    const next = outputs.map((output) => {
      if (output.kind !== 'file') return output;
      const to = rewrite(output.path);
      if (to === output.path) return output;
      touched = true;
      return { ...output, path: to };
    });
    if (touched) { await store.setOrThrow(sessionId, next); changed += 1; }
  }
  return changed;
}

/** Claude keeps a folder's sessions under `projects/<the folder, every other character as ->`: `--resume` looks there. */
export const claudeProjectKey = (folder: string) => folder.replace(/[^a-zA-Z0-9]/g, '-');

async function countEntries(dir: string): Promise<number> {
  return (await readdir(dir).catch(() => [])).length;
}

/** Each file whole or not at all, and on the disk before the rows say it is there. `renew`: one written to since it was
 * copied comes again. */
async function copyMissing(from: string, to: string, renew: boolean): Promise<number> {
  let copied = 0;
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copied += await copyMissing(source, target, renew);
    else if (entry.isFile()) {
      const now = await stat(source), there = await stat(target).catch(() => null);
      if (there && !(renew && now.mtimeMs > there.mtimeMs)) continue;
      const partial = `${target}.copying`;
      await rm(partial, { force: true });
      await copyFile(source, partial);
      // Windows flushes only what is open for writing.
      const file = await open(partial, process.platform === 'win32' ? 'r+' : 'r');
      try { await file.sync(); } finally { await file.close(); }
      await rename(partial, target);
      copied += 1;
    }
  }
  return copied;
}

/**
 * A folder's Claude history, under its new spelling too: a session started in it before can still be resumed there. Copied,
 * preserving the original, and what is there already once a row names the new folder. Reports each root's folder counts and copies.
 */
export async function copyClaudeHistoryForMovedFolders(roots: readonly string[], moved: readonly { from: string; to: string; unused?: boolean }[]): Promise<{ root: string; before: number; after: number; copied: number }[]> {
  const report: { root: string; before: number; after: number; copied: number }[] = [];
  for (const root of new Set(roots)) {
    const projectsDir = path.join(root, 'projects');
    if (!(await stat(projectsDir).catch(() => null))?.isDirectory()) continue;
    const before = await countEntries(projectsDir);
    let copied = 0;
    for (const { from, to, unused = false } of moved) {
      const source = path.join(projectsDir, claudeProjectKey(from));
      if (!(await stat(source).catch(() => null))?.isDirectory()) continue;
      copied += await copyMissing(source, path.join(projectsDir, claudeProjectKey(to)), unused);
    }
    report.push({ root, before, after: await countEntries(projectsDir), copied });
  }
  return report;
}
