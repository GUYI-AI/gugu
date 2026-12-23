import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { canonicalPath, type CanonicalPath } from '@gugu/session-core/files';
import { AppFileError } from '@shared/extensions/app-files-core';
import { workspaceTarget, type WorkspacePlace } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import { appFileHeardElsewhereChannel, appFileWatchElsewhereChannel } from '@shared/events/appEvents';
import * as sessionServices from '../session-extension-services';

type FolderIds = { projectId: string; workspaceId: string };
type AccountFolderResolver = (deviceId: string, path: string) => Promise<FolderIds>;
let accountFolder: AccountFolderResolver | null = null;

// Only a window with a separate account host delegates registration. File checks and watches stay here.
export function setWindowFolderResolver(resolve: AccountFolderResolver | null): void {
  accountFolder = resolve;
}

async function registerFolder(deviceId: string, root: CanonicalPath): Promise<FolderIds> {
  if (accountFolder) return accountFolder(deviceId, root);
  const { resolveFolderWorkspace } = await import('@main/core/session-timeline/folder-workspace');
  return resolveFolderWorkspace(root);
}

/**
 * The folder on this computer a call names, canonical (`@@@canonical-path`) and there: a session's working copy, found the
 * one way main finds a session's (`agentSessionContext`, as an App tool call's `_meta` does); a group's folder on this
 * computer, its path (registered in the session engine's path registry the way a new session in it is). A session not on
 * this computer or with no such folder here, a folder on another computer, is `not-found`. The same files, gates and watch
 * either way: a folder is a folder.
 */
export async function localRootOf(place: WorkspacePlace): Promise<{ workspaceRoot: CanonicalPath; projectId: string; workspaceId: string | null }> {
  const there = async (root: CanonicalPath) => {
    await fs.stat(root).catch(() => { throw new AppFileError('not-found', `${root} is no longer on this computer`); });
    return root;
  };
  const target = workspaceTarget(place);
  if ('folder' in target) {
    const otherMachines = await sessionServices.remoteMachines();
    if (!(await otherMachines().isThisDevice(target.folder.deviceId))) throw new AppFileError('not-found', 'This folder is on another computer');
    const root = await there(canonicalPath(target.folder.path));
    const { projectId, workspaceId } = await registerFolder(target.folder.deviceId, root).catch((error: unknown) => {
      throw new AppFileError('not-found', error instanceof Error ? error.message : String(error));
    });
    return { workspaceRoot: root, projectId, workspaceId };
  }
  const { agentSessionContext } = await import('@main/core/apps/app-agent-context');
  const session = await agentSessionContext(target.session);
  if (!session?.workspaceRoot) throw new AppFileError('not-found', 'This task has no working folder on this computer');
  return { workspaceRoot: await there(session.workspaceRoot), projectId: session.projectId, workspaceId: session.workspaceId ?? null };
}

const watchesElsewhere = new Map<string, (change: ExtensionFileChangeBatch) => void>();
let hearingElsewhere = false;

/**
 * A file or folder of a working copy on another machine — a session's or a project folder's, named by its place: its
 * changes reach the window only, over that machine's link, so main asks the window to tell it.
 */
export function hearElsewhere(workspace: string, what: { file: string } | { folder: string }, hear: (change: ExtensionFileChangeBatch) => void): () => void {
  if (!hearingElsewhere) {
    hearingElsewhere = true;
    sessionServices.events.on(appFileHeardElsewhereChannel, ({ key, change }) => watchesElsewhere.get(key)?.(change));
  }
  const key = randomUUID();
  watchesElsewhere.set(key, hear);
  sessionServices.events.emit(appFileWatchElsewhereChannel, { key, workspace, ...what, on: true });
  return () => {
    watchesElsewhere.delete(key);
    sessionServices.events.emit(appFileWatchElsewhereChannel, { key, workspace, ...what, on: false });
  };
}
