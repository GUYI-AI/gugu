import { watchPath } from './files/watch-path';
import type { FileChangeUpdate } from '@gugu/session-core/files';
import { isAbsolute } from 'node:path';
import { canonicalPath, placeUnder, type CanonicalPath } from '@gugu/session-core/files';
import type { IGitWorktree } from '@gugu/session-core/git';
import { parseRepositoryRef } from '@shared/repository-ref';
import { AppFileError } from '@shared/extensions/app-files-core';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import { log } from '../lib/logger';
import type { RuntimeManager } from './runtime/types';

const acquireRuntime = async () => (await import('./runtime/runtime-manager')).runtimeManager.acquire();

export async function editorDraft(root: CanonicalPath, projectId: string, workspace: string, path: string, text: unknown) {
  const { editorBufferService } = await import('./editor/editor-buffer-service');
  // The previous built-in editor also stored absolute paths, so reuse drafts saved under either form.
  const relative = (name: string) => isAbsolute(name) ? placeUnder(root, canonicalPath(name)) ?? name : name;
  const file = relative(path);
  const buffers = (await editorBufferService.listBuffers(projectId, workspace)).filter((buffer) => relative(buffer.filePath) === file);
  if (text === undefined) return buffers[0]?.content ?? null;
  await Promise.all(buffers.map((buffer) => editorBufferService.clearBuffer(projectId, workspace, buffer.filePath)));
  if (text !== null) await editorBufferService.saveBuffer(projectId, workspace, file, String(text));
}

async function openGit(manager: Pick<RuntimeManager, 'acquire'>, root: string): Promise<{ value: IGitWorktree; release: () => Promise<void> } | null> {
  const lease = await manager.acquire();
  try {
    const worktree = await lease.value.git.openWorktree(root);
    return { value: worktree.value, release: async () => { await worktree.release(); await lease.release(); } };
  } catch (error) {
    log.info('[working-copy] no git for this folder', { root, error: String(error) });
    await lease.release();
    return null;
  }
}

export async function openWorkingCopy(root: CanonicalPath) {
  const [{ acquireWorkspaceRuntime }, { runtimeManager }, { FileTreeProjector }] = await Promise.all([
    import('./workspaces/workspace-runtime'), import('./runtime/runtime-manager'), import('./files/file-tree/projector'),
  ]);
  const unreadable = () => new AppFileError('not-found', 'This folder cannot be read on its computer');
  const runtime = await acquireWorkspaceRuntime({ manager: runtimeManager }, root).catch(() => { throw unreadable(); });
  const projector = new FileTreeProjector(runtime.fileTree, () => undefined);
  const git = await openGit(runtimeManager, root);
  const close = async () => { projector.dispose(); await git?.release(); await runtime.release(); };
  const opened = await projector.openProjection();
  if (!opened.success) { await close(); throw unreadable(); }
  return { projector, subscriptionId: opened.data.subscriptionId, git: git?.value, close };
}

export async function repositoryOrigin(path: string) {
  const runtime = await acquireRuntime();
  try {
    const repository = await runtime.value.git.openRepository(path);
    try {
      const url = (await repository.value.getRemotes()).remotes.find((remote) => remote.name === 'origin')?.url;
      return parseRepositoryRef(url)?.repositoryUrl;
    } finally { await repository.release(); }
  } finally { await runtime.release(); }
}

export async function watchFile(root: CanonicalPath, target: string, notify: (update: FileChangeUpdate) => void, kind: 'file' | 'folder' | 'document' = 'document') {
  const lease = await acquireRuntime();
  try {
    // A new local App folder request promises readiness immediately. A held renderer topic can
    // instead outlive a missing folder and follow its name across workspace remounts.
    const stop = await watchPath(lease.value.files, root, target, kind, notify, kind === 'folder');
    return () => { stop(); void lease.release(); };
  } catch (error) {
    await lease.release();
    throw error;
  }
}

/** The App names one file or a subtree. Subscribe there even when the working copy itself is much larger. */
export async function watchFeed(root: CanonicalPath, target: string, file: string | undefined, hear: (change: ExtensionFileChangeBatch) => void) {
  return watchFile(root, target, update => {
    if (update.kind === 'resync') return hear(update);
    const changes = update.changes.flatMap(change => {
      const rel = placeUnder(root, change.path);
      return rel ? [{ kind: change.kind, path: file ?? rel }] : [];
    });
    if (changes.length) hear({ kind: 'changes', changes });
  }, file === undefined ? 'folder' : 'file').catch((error: unknown) => {
    throw new AppFileError('not-found', 'This folder cannot be watched: ' + String(error));
  });
}
