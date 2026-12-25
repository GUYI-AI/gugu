import type { FileChangesEvent } from '@shared/core/fs/fsEvents';
import { placeUnder, receivedCanonicalPath, type CanonicalPath } from '@gugu/session-shared/canonical-path';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';

/**
 * A page's `files.onChanged` on one file or one folder of a working copy on another machine — a session's or a project
 * folder's, named by its place. That machine's file changes reach this window on their own subscription: main asks here,
 * and hears back. The shared workspace watch owns reconnect and release.
 */
export type AppFileWatchRequest = { key: string; workspace: string; on: boolean } & ({ file: string } | { folder: string });
export type AppFileHeard = { key: string; change: ExtensionFileChangeBatch };
type WatchedWorkspace = { projectId: string; workspaceId: string; root: CanonicalPath };

type AppFileWatchDeps = {
  onRequest: (handler: (request: AppFileWatchRequest) => void) => () => void;
  reply: (heard: AppFileHeard) => void;
  /**
   * The working copy a place names, on its machine: a session's as this window has it (null: this window does not hold
   * it), a project folder's as its machine has it. Fails when that machine is out of reach.
   */
  locate: (workspace: string) => Promise<WatchedWorkspace | null>;
  /**
   * The link to the machine a place is on, now: open; away (offline, or handing over); or too old — the version check's
   * conclusion that its gugu lacks what was asked (`invokeOn`). A session's working copy, as this window holds it: open.
   */
  link: (workspace: string) => 'open' | 'away' | 'tooOld';
  /** Once the machine a place is on is reachable again; returns the stop. */
  whenBack: (workspace: string, again: () => void) => () => void;
  /** Each time the link to the machine a found working copy is on goes down; returns the stop. */
  whenLost: (workspace: WatchedWorkspace, lost: () => void) => () => void;
  /** `refused`: that machine would not watch it (the workspace a place was found as is no longer there). */
  watch: (workspace: WatchedWorkspace, path: string, kind: 'file' | 'folder', changed: (event: FileChangesEvent) => void, refused: (error: unknown) => void) => () => void;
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
  // Each key's stop: of its watch, of finding its working copy, or of waiting for its machine.
  const watches = new Map<string, () => void>();
  const stop = (key: string) => {
    watches.get(key)?.();
    watches.delete(key);
  };
  // `back`: read again once heard (what changed meanwhile). `foundAgain`: found anew after a refusal, which is not looked for twice.
  const start = (request: AppFileWatchRequest, back = false, foundAgain = false) => {
    const { key, workspace: place } = request;
    stop(key);
    let current = true;
    watches.set(key, () => { current = false; });
    deps.locate(place).then((workspace) => {
      if (!current) return;
      if (!workspace) {
        watches.delete(key);
        deps.warn('A file watch names a working copy this window does not hold', { workspace: place });
        return;
      }
      const { nameOf, target } = 'file' in request ? ofFile(workspace.root, request.file) : ofFolder(workspace.root, request.folder);
      if (!target) return void watches.delete(key);
      // Its machine going out of reach is said as a read again, which says so; the watch's own reconnect says it again once back.
      const offLost = deps.whenLost(workspace, () => deps.reply({ key, change: { kind: 'resync' } }));
      const release = deps.watch(workspace, target, 'file' in request ? 'file' : 'folder', ({ workspaceId, update }) => {
        if (workspaceId !== workspace.workspaceId) return;
        if (update.kind === 'resync') return deps.reply({ key, change: { kind: 'resync' } });
        const changes = update.changes.flatMap(({ kind, path }) => {
          const name = nameOf(path);
          return name === null ? [] : [{ kind, path: name }];
        });
        if (changes.length > 0) deps.reply({ key, change: { kind: 'changes', changes } });
      }, (error) => {
        // Out of reach meanwhile: the watch's own reconnect tries again. Refused by a machine that is there: what the place
        // was found as is gone (its folder left its project, its records were reset) — found again by its path, once; refused
        // again, the page reads again and meets why, and nothing asks again.
        if (deps.link(place) !== 'open' || !current) return;
        if (!foundAgain) return start(request, true, true);
        stop(key);
        deps.warn('A file watch was refused by its machine', { workspace: place, error: String(error) });
        deps.reply({ key, change: { kind: 'resync' } });
      });
      watches.set(key, () => { offLost(); release(); });
      if (back) deps.reply({ key, change: { kind: 'resync' } });
    }, (error: unknown) => {
      if (!current) return;
      // Too old to answer: the page says so already (its folder's `liveChanges`, from the same machine's device row) and
      // asks again once that machine is updated; nothing here waits for it. Out of reach: the page reads again, which says
      // so, and the folder is heard again once that machine is back (reading anew then, for what changed meanwhile).
      // Refused by a machine that is there: the read meets the same refusal (a folder's reads and its watch are resolved
      // by one step there) and says why; no reconnect is coming.
      const link = deps.link(place);
      deps.warn(link === 'tooOld' ? 'A file watch names a folder on a machine too old to watch it' : link === 'away' ? 'A file watch could not reach its machine' : 'A file watch was refused by its machine', { workspace: place, error: String(error) });
      if (link !== 'tooOld') deps.reply({ key, change: { kind: 'resync' } });
      if (link === 'away') watches.set(key, deps.whenBack(place, () => start(request, true)));
      else watches.delete(key);
    });
  };
  const stopRequests = deps.onRequest((request) => {
    if (request.on) return start(request);
    stop(request.key);
  });
  return () => {
    stopRequests();
    for (const stopOne of watches.values()) stopOne();
    watches.clear();
  };
}
