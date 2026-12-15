import type { FileChangesEvent } from '@shared/core/fs/fsEvents';
import { placeUnder, receivedCanonicalPath, type CanonicalPath } from '@gugu/session-shared/canonical-path';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';

/**
 * A page's `files.onChanged` on one file or one folder of a session on another machine. That machine's file changes reach
 * this window as they reach the file panel (`workspaceEvents`, `fileChangesChannel`), and only this window: main asks here,
 * and hears back. The shared workspace watch owns reconnect and release.
 */
export type AppFileWatchRequest = { key: string; sessionId: string; on: boolean } & ({ file: string } | { folder: string });
export type AppFileHeard = { key: string; change: ExtensionFileChangeBatch };
type WatchedWorkspace = { projectId: string; workspaceId: string; root: CanonicalPath };

type AppFileWatchDeps = {
  onRequest: (handler: (request: AppFileWatchRequest) => void) => () => void;
  reply: (heard: AppFileHeard) => void;
  /** The session's working copy as this window has it; null: this window does not hold it. */
  locate: (sessionId: string) => WatchedWorkspace | null;
  onFileChanges: (handler: (event: FileChangesEvent) => void) => () => void;
  watch: (workspace: WatchedWorkspace, path: string, kind: 'file' | 'folder') => () => void;
  warn: (message: string, data: Record<string, unknown>) => void;
};

const isAbsolute = (file: string) => file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(file);
/**
 * What a watch of one file hears, by the name it asked with, and the folder to watch for it (none: outside the working copy).
 * Paths are that machine's canonical ones (`@@@canonical-path`): its records, its change feed and the file a page names all
 * come from it in the one spelling, so they are compared as they are.
 */
function ofFile(root: CanonicalPath, file: string) {
  const absolute = receivedCanonicalPath(isAbsolute(file) ? file : `${root}/${file}`);
  const inside = placeUnder(root, absolute) !== null;
  return {
    nameOf: (path: string) => (path === absolute ? file : null),
    target: inside ? absolute : null,
  };
}

/** What a watch of one folder hears: what changes below it, by its path in the working copy, as one on this machine does. */
function ofFolder(root: CanonicalPath, folder: string) {
  const base = receivedCanonicalPath(folder ? `${root}/${folder}` : root);
  return {
    nameOf: (path: string) => {
      const below = placeUnder(base, receivedCanonicalPath(path));
      if (!below) return null;
      const name = placeUnder(root, receivedCanonicalPath(path))!;
      return /(^|\/)(\.git|node_modules)\//.test(name) ? null : name;
    },
    target: base,
  };
}

export function answerAppFileWatches(deps: AppFileWatchDeps): () => void {
  const watches = new Map<string, () => void>();
  const start = (request: AppFileWatchRequest) => {
    const { key, sessionId } = request;
    const workspace = deps.locate(sessionId);
    if (!workspace) {
      deps.warn('A file watch names a session this window does not hold', { sessionId });
      return;
    }
    const { nameOf, target } = 'file' in request ? ofFile(workspace.root, request.file) : ofFolder(workspace.root, request.folder);
    const unsubscribe = deps.onFileChanges(({ workspaceId, update }) => {
      if (workspaceId !== workspace.workspaceId) return;
      if (update.kind === 'resync') return deps.reply({ key, change: { kind: 'resync' } });
      const changes = update.changes.flatMap(({ kind, path }) => {
        const name = nameOf(path);
        return name === null ? [] : [{ kind, path: name }];
      });
      if (changes.length > 0) deps.reply({ key, change: { kind: 'changes', changes } });
    });
    const release = target ? deps.watch(workspace, target, 'file' in request ? 'file' : 'folder') : undefined;
    watches.get(key)?.();
    watches.set(key, () => { unsubscribe(); release?.(); });
  };
  const stopRequests = deps.onRequest((request) => {
    if (request.on) return start(request);
    watches.get(request.key)?.();
    watches.delete(request.key);
  });
  return () => {
    stopRequests();
    for (const stop of watches.values()) stop();
    watches.clear();
  };
}
