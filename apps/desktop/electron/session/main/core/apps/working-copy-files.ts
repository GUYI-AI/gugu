import { requireAgentFileTreeAccess } from '@gugu/core/local/state/agentFileBoundary';
import { promises as fsp } from 'node:fs';
import * as path from 'node:path';
import { REMOTE_WORKSPACE_CHUNK_BYTES, WORKSPACE_CONFLICT_CODE } from '@gugu/session-core/session-record/contract';
import { AppFileError } from '@shared/extensions/app-files-core';
import { placeKey, workspaceSession, type AppFileEntry, type WorkspacePlace } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import type { IGitWorktree } from '@gugu/session-core/git';
import type { RuntimeManager } from '@main/core/runtime/types';
import { log } from '@main/lib/logger';
import type { FileTreeProjector } from '@main/core/files/file-tree/projector';
import { createWorkspaceUploads, inWorkspace, streamFileRange, WorkspaceTransferError, type WorkspaceWriteChunk } from '@main/core/files/workspace-transfer';
import { MACHINE_FILE_STREAM } from '@main/core/files/machine-file-streams';
import { workingCopyEntry, workingCopyFolder } from './local-files';
import { canonicalPath, inWorkingCopy, placeUnder, type CanonicalPath } from '@gugu/session-core/files';

/**
 * A working copy's files as an App reads them, on the machine it is on — the file panel's own chain: the file tree
 * (`FileTreeProjector`, one directory at a time), the chunked read (`readWorkspaceChunk`) and the files runtime's change
 * feed. Nothing here walks a folder or reads a file whole: it only turns those into `gugu.files` answers (entries named
 * by their path there).
 *
 * The folder comes from the session's or project's own record, and nothing here mounts it: mounting a workspace runs the
 * project's setup and run scripts (`createWorkspaceFactory`), which a page reading a folder must never set off.
 */

/** A subscription to the working copy's tree: a page keeps one while it is open, so the folders it listed stay loaded. */
interface View { place: WorkspacePlace; root: CanonicalPath; projector: FileTreeProjector; subscriptionId: string; projectId: string; workspaceId: string | null; git: IGitWorktree | undefined; close: () => Promise<void> }

async function openGit(manager: Pick<RuntimeManager, 'acquire'>, root: string): Promise<{ value: IGitWorktree; release: () => Promise<void> } | null> {
  const lease = await manager.acquire();
  try {
    const worktree = await lease.value.git.openWorktree(root);
    return { value: worktree.value, release: async () => { await worktree.release(); await lease.release(); } };
  } catch (error) {
    // A folder that is no repository has no git to say anything: the list is the same without it.
    log.info('[working-copy] no git for this folder', { root, error: String(error) });
    await lease.release();
    return null;
  }
}

async function openView(place: WorkspacePlace): Promise<View> {
  // Imported when used: a page let go of (`releaseWorkingCopies`) must not load the workspace stack to do it.
  const { localRootOf } = await import('./app-workspace-location');
  const { workspaceRoot: root, projectId, workspaceId } = await localRootOf(place);
  await requireAgentFileTreeAccess(root);
  const [{ acquireWorkspaceRuntime }, { runtimeManager }, { FileTreeProjector: Projector }] = await Promise.all([
    import('@main/core/workspaces/workspace-runtime'),
    import('@main/core/runtime/runtime-manager'),
    import('@main/core/files/file-tree/projector'),
  ]);
  const unreadable = () => new AppFileError('not-found', 'This folder cannot be read on its computer');
  const runtime = await acquireWorkspaceRuntime({ manager: runtimeManager }, root).catch(() => { throw unreadable(); });
  const projector = new Projector(runtime.fileTree, () => undefined);
  // The tree opens without git (a folder need not be a repository); what git says of its files, where it is one, is read beside it.
  const git = await openGit(runtimeManager, root);
  const close = async () => { projector.dispose(); await git?.release(); await runtime.release(); };
  const opened = await projector.openProjection();
  if (!opened.success) { await close(); throw unreadable(); }
  return { place, root, projector, subscriptionId: opened.data.subscriptionId, projectId, workspaceId, git: git?.value, close };
}

const views = new Map<string, Promise<View>>();

/**
 * A folder as a call names it (`''` the top) → its canonical path there (null: the top). Never outside, by name or through
 * a link (`@@@working-copy-containment`).
 */
function folderPath(root: CanonicalPath, folder: string | undefined): CanonicalPath | null {
  const rel = (folder ?? '').replace(/^\/+|\/+$/g, '');
  if (!rel) return null;
  const abs = canonicalPath(path.join(root, rel));
  if (!inWorkingCopy(root, abs)) throw new AppFileError('invalid', `${folder} is outside this working copy`);
  return abs;
}

/** What a chunked write is still gathering beside its file: not a file of the working copy yet. */
const UPLOADING_SUFFIX = '.gugu-tmp';

/** A canonical path's place under the working copy (`placeUnder`); null outside it. */
const relOf = (root: CanonicalPath, abs: CanonicalPath) => placeUnder(root, abs);

/** One folder as entries: subfolders as `folder` entries, a file's size and dates read now. */
async function entriesOf(view: View, dir: CanonicalPath): Promise<AppFileEntry[]> {
  const base = relOf(view.root, dir) ?? '';
  const status = await view.git?.getStatus().catch((error: unknown) => {
    log.warn('[working-copy] git status failed', { root: view.root, error: String(error) });
    return null;
  });
  if (status && status.kind !== 'ok') log.warn('[working-copy] git status said no', { root: view.root, kind: status.kind });
  const gitStatus = new Map(status?.kind === 'ok' ? [...status.staged, ...status.unstaged].map((change) => [path.resolve(view.root, change.path), change.status]) : []);
  // @@@list-from-disk - what is in the folder now, read from it: the tree hears a change a moment later (a write just made
  // here, a link that points nowhere), and a list read in that moment must not lose the file.
  const names = await fsp.readdir(dir);
  const entries = await Promise.all(names.map(async (name): Promise<AppFileEntry | null> => {
    const node = { path: path.join(dir, name) };
    const rel = base ? `${base}/${name}` : name;
    if (rel.endsWith(UPLOADING_SUFFIX)) return null;
    const parentId = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : null;
    const link = await fsp.lstat(node.path).then((found) => found.isSymbolicLink(), () => false);
    const facts = { parentId, absolutePath: node.path, ...(link ? { symlink: true as const } : {}), ...(view.workspaceId ? { projectId: view.projectId, workspaceId: view.workspaceId } : {}), ...(gitStatus.has(node.path) ? { gitStatus: gitStatus.get(node.path) } : {}) };
    const stat = await fsp.stat(node.path).catch(() => null);
    if (stat?.isDirectory()) return { ...workingCopyFolder(view.place, rel), ...facts };
    // A link that points nowhere still stands in the folder: to be seen, and deleted.
    if (!stat) return await fsp.lstat(node.path).then((link) => ({ ...workingCopyEntry(view.place, rel, link), ...facts }), () => null);
    return stat.isFile() ? { ...workingCopyEntry(view.place, rel, stat), ...facts } : null;
  }));
  return entries.filter((entry): entry is AppFileEntry => entry !== null);
}

/**
 * `files.list({ workspace, folder })`: what is directly in that folder (`''` the top), as the file panel has it. A page's
 * subscription is kept with it (`pageId`); a call for a page on another machine (`answerAppCall`) lets go as it answers.
 */
export async function listWorkingCopy(place: WorkspacePlace, folder: string | undefined, pageId: number | null): Promise<AppFileEntry[]> {
  const key = `${pageId}/${placeKey(place)}`;
  const kept = pageId === null ? null : views.get(key);
  const opening = kept ?? openView(place);
  if (pageId !== null && !kept) {
    views.set(key, opening);
    // Refused or failed: said to this caller below; the next one opens it again.
    opening.catch(() => views.delete(key));
  }
  const view = await opening;
  try {
    await requireAgentFileTreeAccess(view.root);
    // A link to a folder out of the working copy lists as a name; what is in that folder is not this working copy's.
    const listed = await view.projector.listDir(view.subscriptionId, folderPath(view.root, folder));
    if (!listed.success) throw new AppFileError('not-found', `No folder ${JSON.stringify(folder ?? '')} in this working copy`);
    return await entriesOf(view, folderPath(view.root, folder) ?? view.root).catch((error: NodeJS.ErrnoException) => {
      // Gone from disk since this page first opened it: what the tree would have said had it been asked first.
      if (error.code === 'ENOENT') throw new AppFileError('not-found', `No folder ${JSON.stringify(folder ?? '')} in this working copy`);
      throw error;
    });
  } finally {
    if (pageId === null) await view.close();
  }
}

/** The version each page last read of each file: its save is checked against it, here, not by the page. */
export const readVersions = new Map<number, Map<string, string>>();

/** A page gone: its subscriptions to the tree and the versions it read go with it. */
export function releaseWorkingCopies(pageId: number): void {
  readVersions.delete(pageId);
  for (const [key, view] of views) {
    if (!key.startsWith(`${pageId}/`)) continue;
    views.delete(key);
    void view.then((open) => open.close(), () => undefined);
  }
}

/**
 * The file outside its working copy a person opened in a page, as a call carries it (`AppCallAction.handed`): stamped by
 * that page's host from its binding, never from the page's args. Reads only: no write takes it.
 */
export type HandedFile = { workspace: string; id: string } | null;

/**
 * @@@outside-file - the one gate, on the machine the file is on, for every page wherever it is (this desktop, another one,
 * the phone): a file outside the working copy is read only as the file a person opened in that page, as its host stamped
 * it. Nothing is kept here: the stamp is a same-account client's word, which is the trust boundary of every call between
 * an account's machines. Writes carry no stamp, so a file outside is never written through a page.
 */
async function outsideFile(place: WorkspacePlace, file: string, handed: HandedFile): Promise<string> {
  if (!handed || handed.workspace !== place.workspace || handed.id !== file) {
    throw new AppFileError('denied', 'Not permitted: a file outside the working copy is opened read-only, and only as the file a person opened in this page');
  }
  return await fsp.realpath(file).catch(() => { throw new AppFileError('not-found', `No file ${file} on this computer`); });
}

/**
 * Where the chunked transfer finds a file a call names: by its path in the working copy (named absolute or not), or, to read, the file
 * outside it a person opened (`outsideFile`), in its real folder. Both then go through the same reads and writes, on
 * the machine the file is on, with the working copy's bound and private storage shut.
 */
export async function fileRootOf(place: WorkspacePlace, file: string, handed: HandedFile): Promise<{ root: CanonicalPath; path: string }> {
  const { localRootOf } = await import('./app-workspace-location');
  // A working copy is handed over whole, so its whole tree is checked; a file named outside it only itself, by what reads it.
  if (!path.isAbsolute(file)) {
    const { workspaceRoot: root } = await localRootOf(place);
    await requireAgentFileTreeAccess(root);
    return { root, path: file };
  }
  const found = await localRootOf(place).catch(() => null);
  const named = canonicalPath(file);
  if (found !== null && placeUnder(found.workspaceRoot, named) !== null) {
    // Named in the working copy: it is its file, read only where it is; a link there that leads out is no way out, whoever
    // opened it (`@@@working-copy-containment`).
    const inside = inWorkingCopy(found.workspaceRoot, named);
    if (inside === null) throw new AppFileError('invalid', `path leads outside this workspace: ${file}`);
    await requireAgentFileTreeAccess(found.workspaceRoot);
    return { root: found.workspaceRoot, path: inside };
  }
  const real = await outsideFile(place, file, handed);
  return { root: canonicalPath(path.dirname(real)), path: path.basename(real) };
}

/** `f.read(offset, length)`: up to 512 KB of a working copy's file, as the file panel reads it. */
export async function readWorkingCopy(place: WorkspacePlace, file: string, offset: number, length: number, handed: HandedFile): Promise<{ size: number; etag: string; offset: number; data: string }> {
  const { readWorkspaceChunk, WorkspaceTransferError } = await import('@main/core/files/workspace-transfer');
  const found = await fileRootOf(place, file, handed);
  try {
    const chunk = await readWorkspaceChunk(found.root, { path: found.path, offset, length: Math.min(length, REMOTE_WORKSPACE_CHUNK_BYTES) });
    return { size: chunk.size, etag: chunk.etag, offset: chunk.offset, data: chunk.data };
  } catch (error) {
    if (error instanceof WorkspaceTransferError) throw new AppFileError(error.code === 'not_a_file' ? 'invalid' : 'not-found', error.message);
    throw error;
  }
}

/**
 * `files.stream` (`@@@machine-file-stream`): the bytes of one version of a working copy's file, from `offset`, to this
 * account's own desktop over its device link. A file is named the way its reader already names it, with the same gate
 * that reader's call has — only the way the bytes travel differs:
 *  · `ref` (+ `handed`): an App's ref, as `filesRead` takes it (`fileRootOf`, a handed outside file included);
 *  · `place` + `path`: a workspace's file, as `workspace.files.readChunk` takes it (inside that workspace).
 * The version is the one on disk, said before the bytes (`head`); a reader going on with a version it has names it (`etag`).
 */
export function createWorkingCopyStreamer(owner: () => Promise<string>, workspaceRoot: (projectId: string, workspaceId: string) => Promise<string>) {
  return async (payload: unknown, context: { userId: string; head(version: { size: number; etag: string }): void; write(offset: number, bytes: Uint8Array): Promise<void>; signal: AbortSignal }) => {
    const request = payload as { ref?: unknown; handed?: unknown; place?: unknown; path?: unknown; offset?: unknown; etag?: unknown; stream?: unknown } | null;
    const keys = request && ('place' in request ? ['place', 'path'] : ['ref', 'handed']);
    if (!request || Object.keys(request).some((key) => ![...keys!, 'offset', 'etag', 'stream'].includes(key)) || (request.etag !== undefined && typeof request.etag !== 'string') || typeof request.offset !== 'number') {
      throw new AppFileError('invalid', 'Invalid working copy stream request');
    }
    if ((await owner()) !== context.userId) throw new AppFileError('denied', 'A working copy streams to its own account only');
    let file: string;
    if ('place' in request) {
      const place = request.place as { projectId?: unknown; workspaceId?: unknown } | null;
      if (typeof place?.projectId !== 'string' || typeof place.workspaceId !== 'string' || typeof request.path !== 'string') {
        throw new AppFileError('invalid', 'Invalid working copy stream request');
      }
      file = await inWorkspace(await workspaceRoot(place.projectId, place.workspaceId), request.path, true);
    } else {
      const { fileRefOf, isWorkspace } = await import('@shared/extensions/app-runtime-protocol');
      const ref = fileRefOf(request.ref);
      if (!isWorkspace(ref)) throw new AppFileError('invalid', 'A chat\'s file is opened whole: files.open');
      const handed = request.handed && typeof request.handed === 'object' ? request.handed as HandedFile : null;
      const found = await fileRootOf(ref, 'id' in ref ? ref.id : ref.name, handed);
      file = await inWorkspace(found.root, found.path, true);
    }
    const info = await fsp.stat(file, { bigint: true });
    if (!info.isFile()) throw new AppFileError('invalid', `not a file: ${file}`);
    return streamFileRange(file, { etag: request.etag as string | undefined }, request.offset, context);
  };
}

/**
 * The streams a machine's device link serves for its working copies, keyed by stream type: `files.stream` to `owner`'s
 * own account. A `place`'s workspace is resolved here, on first use (its module opens the database).
 */
export function workingCopyStreams(owner: () => Promise<string>) {
  return {
    [MACHINE_FILE_STREAM]: createWorkingCopyStreamer(owner, async (projectId, workspaceId) => {
      const { resolveWorkspace } = await import('@main/core/projects/utils');
      const workspace = await resolveWorkspace(projectId, workspaceId);
      if (!workspace) throw new Error(`No workspace ${workspaceId} in project ${projectId}`);
      return workspace.path;
    }),
  };
}

/** A file's size is the disk's to limit: the parts go to disk as they come, whatever the file's length. */
const uploads = createWorkspaceUploads({ maxBytes: Number.MAX_SAFE_INTEGER });

/**
 * `files.upload` into a working copy, one part: at most 512 KB, so a call stays under what one call may carry across
 * machines. `expectedEtag: null` is a new file: one already at that path is said at the first part, before any bytes go.
 */
export async function writeWorkingCopyChunk(place: WorkspacePlace, chunk: WorkspaceWriteChunk & { abort?: boolean }): Promise<{ received: number; entry?: AppFileEntry; etag?: string }> {
  if (chunk.abort === true) {
    await uploads.abort(chunk.uploadId);
    return { received: 0 };
  }
  const found = await fileRootOf(place, chunk.path, null);
  const taken = () => new AppFileError('name-taken', `${chunk.path} already exists`);
  try {
    if (chunk.offset === 0) {
      // Its folders are made once the path is known to be inside, a link in the chain followed; one already there is said before any bytes go.
      const target = path.isAbsolute(found.path) ? null : canonicalPath(path.join(found.root, found.path));
      const inside = target && inWorkingCopy(found.root, target) ? target : null;
      if (!inside) throw new AppFileError('invalid', `${chunk.path} is outside this working copy`);
      const file = await inWorkspace(found.root, found.path);
      if (chunk.expectedEtag === null && await fsp.lstat(file).then(() => true, () => false)) throw taken();
      await fsp.mkdir(path.dirname(inside), { recursive: true });
    }
    const { received, committed } = await uploads.write(found.root, { ...chunk, path: found.path });
    if (!committed) return { received };
    const stat = await fsp.stat(path.resolve(found.root, found.path));
    return { received, entry: workingCopyEntry(place, path.isAbsolute(chunk.path) ? chunk.path : found.path.split(path.sep).join('/'), stat), etag: committed.etag };
  } catch (error) {
    if (!(error instanceof WorkspaceTransferError)) throw error;
    // Saved over the version it read, and the disk has moved on: said as a stale `files.replace` is. No version named: the name is taken.
    if (error.code === WORKSPACE_CONFLICT_CODE) throw chunk.expectedEtag === null ? taken() : new AppFileError('content-changed', `${chunk.path} changed on its computer since it was read: read it again`);
    throw new AppFileError(error.code === 'outside_workspace' || error.code === 'invalid_payload' ? 'invalid' : 'failed', error.message);
  }
}

/**
 * `files.onChanged({ workspace, folder? }, fn)`: what changed in the working copy — below `folder` when one is named —
 * by its path there, from the change feed the file panel and the search index hear. Where a whole tree is watched one
 * directory at a time (Linux, `@@@tree-by-directories`) the feed only carries directories someone watches, so the folder
 * named is watched here and what a page has listed is watched by its tree; deeper changes reach a page on Linux only
 * from there. A session's working copy on another machine is heard through the window that holds the session.
 */
export async function watchWorkingCopy(place: WorkspacePlace, folder: string | undefined, hear: (change: ExtensionFileChangeBatch) => void): Promise<() => void> {
  const session = workspaceSession(place);
  const { sessionMachine } = await import('./app-programs-elsewhere');
  const { localRootOf, hearElsewhere } = await import('./app-workspace-location');
  if (session && await sessionMachine(session).catch(() => null)) return hearElsewhere(session, { folder: folder ?? '' }, hear);
  const { workspaceRoot: root } = await localRootOf(place);
  await requireAgentFileTreeAccess(root);
  const named = folderPath(root, folder) ?? root;
  const below = relOf(root, named) ?? '';
  return watchFeed(root, named, (rel) => !below || rel === below || rel.startsWith(`${below}/`), (rel) => rel, hear);
}

/** One file, as a call names it, on the machine it is on: from the feed of the working copy it is in, or of its own folder. */
export async function watchWorkingCopyFile(place: WorkspacePlace, file: string, hear: (change: ExtensionFileChangeBatch) => void, handed: HandedFile): Promise<() => void> {
  const found = await fileRootOf(place, file, handed);
  return watchFeed(found.root, path.dirname(path.resolve(found.root, found.path)), (rel) => rel === found.path.split(path.sep).join('/'), () => file, hear);
}

/** What the file panel hears: the change feed under `root`, with `named` watched (`@@@tree-by-directories`). */
async function watchFeed(root: CanonicalPath, named: string, wanted: (rel: string) => boolean, nameOf: (rel: string) => string, hear: (change: ExtensionFileChangeBatch) => void): Promise<() => void> {
  const { runtimeManager } = await import('@main/core/runtime/runtime-manager');
  const cannotWatch = () => new AppFileError('not-found', 'This folder cannot be watched on its computer');
  const lease = await runtimeManager.acquire();
  const feed = lease.value.files.watchChanges(root, (update) => {
    if (update.kind === 'resync') return hear({ kind: 'resync' });
    const changes = update.changes.flatMap((change) => {
      const rel = relOf(root, change.path);
      return rel && wanted(rel) ? [{ kind: change.kind, path: nameOf(rel) }] : [];
    });
    if (changes.length > 0) hear({ kind: 'changes', changes });
  }, { ignore: ['**/{.git,node_modules}/**'] });
  if (!feed.success) {
    await lease.release();
    throw cannotWatch();
  }
  const directory = lease.value.files.watchDirectory(named);
  const stop = () => {
    if (directory.success) directory.data();
    feed.data.unsubscribe();
    void lease.release();
  };
  const ready = await feed.data.ready();
  if (!directory.success || !ready.success) {
    stop();
    throw cannotWatch();
  }
  return stop;
}
