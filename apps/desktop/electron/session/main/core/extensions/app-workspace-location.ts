import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { CanonicalPath } from '@gugu/session-core/files';
import { AppFileError } from '@shared/extensions/app-files-core';
import { workspaceTarget, type WorkspacePlace } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import { appFileHeardElsewhereChannel, appFileWatchElsewhereChannel } from '@shared/events/appEvents';
import { sessionExtensionServices as sessionServices } from '../session-extension-services';

/**
 * Resolve a canonical folder that exists on this computer. Sessions use the App tool's context lookup and projects
 * use their root folder. Both apply the same file gates and watches, even before anyone opens the folder.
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
    const { projectFolderOfWorkspace } = await import('@main/core/projects/operations/project-folders');
    const folder = await projectFolderOfWorkspace(target.folder.workspaceId);
    if (!folder) throw new AppFileError('not-found', 'This folder is no longer in a project on this computer');
    return { workspaceRoot: await there(folder.path), projectId: folder.projectId, workspaceId: folder.workspaceId };
  }
  if ('project' in target) {
    // `project:<id>` is the project's id everywhere (its project group's chat id, project-public-id.ts): this machine's
    // own row for it is found here, and a local row's id is refused with the id to use instead.
    const [{ machineLocalProjectOf }, { projectRootFolder }] = await Promise.all([
      import('@main/core/projects/project-public-id'),
      import('@main/core/projects/operations/project-folders'),
    ]);
    const local = await machineLocalProjectOf(target.project).catch((error: unknown) => {
      throw new AppFileError('not-found', error instanceof Error ? error.message : String(error));
    });
    const root = await projectRootFolder(local);
    if (!root) throw new AppFileError('not-found', `This device has no folder for project:${target.project}`);
    return { workspaceRoot: await there(root.path), projectId: local, workspaceId: root.workspaceId };
  }
  const { agentSessionContext } = await import('@main/core/extensions/extension-agent-context');
  const session = await agentSessionContext(target.session);
  if (!session?.workspaceRoot) throw new AppFileError('not-found', 'This task has no working folder on this computer');
  return { workspaceRoot: await there(session.workspaceRoot), projectId: session.projectId, workspaceId: session.workspaceId ?? null };
}

const watchesElsewhere = new Map<string, (change: ExtensionFileChangeBatch) => void>();
let hearingElsewhere = false;

/** A file or folder of a session on another machine: its changes reach the window only, so main asks the window to tell it. */
export function hearElsewhere(sessionId: string, what: { file: string } | { folder: string }, hear: (change: ExtensionFileChangeBatch) => void): () => void {
  if (!hearingElsewhere) {
    hearingElsewhere = true;
    sessionServices.events.on(appFileHeardElsewhereChannel, ({ key, change }) => watchesElsewhere.get(key)?.(change));
  }
  const key = randomUUID();
  watchesElsewhere.set(key, hear);
  sessionServices.events.emit(appFileWatchElsewhereChannel, { key, sessionId, ...what, on: true });
  return () => {
    watchesElsewhere.delete(key);
    sessionServices.events.emit(appFileWatchElsewhereChannel, { key, sessionId, ...what, on: false });
  };
}
