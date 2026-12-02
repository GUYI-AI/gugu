import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { CanonicalPath } from '@gugu/session-core/files';
import { AppFileError } from '@shared/extensions/app-files-core';
import { workspaceTarget, type WorkspacePlace } from '@shared/extensions/app-runtime-protocol';
import type { ExtensionFileChangeBatch } from '@shared/extensions/bridge-protocol';
import { appFileHeardElsewhereChannel, appFileWatchElsewhereChannel } from '@shared/events/appEvents';
import { events } from '@main/lib/events';

/**
 * The folder on this computer a call names: a session's working copy, found the one way main finds a session's
 * (`agentSessionContext`, as an App tool call's `_meta` does); a project's root folder, the one its sessions run in
 * (`listProjectFolders`). A session not on this computer or with no such folder here, a project not on this computer,
 * is `not-found`; whether anything has opened it since this computer started does not matter. The same files, gates and
 * watch either way: a folder is a folder.
 */
/** A working copy's folder on this computer, as its record has it: canonical (`@@@canonical-path`), and there. */
export async function localRootOf(place: WorkspacePlace): Promise<{ workspaceRoot: CanonicalPath; projectId: string; workspaceId: string | null }> {
  const there = async (root: CanonicalPath) => {
    await fs.stat(root).catch(() => { throw new AppFileError('not-found', `${root} is no longer on this computer`); });
    return root;
  };
  const target = workspaceTarget(place);
  if ('folder' in target) {
    const { otherMachines } = await import('@main/core/sessions/session-family');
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
    events.on(appFileHeardElsewhereChannel, ({ key, change }) => watchesElsewhere.get(key)?.(change));
  }
  const key = randomUUID();
  watchesElsewhere.set(key, hear);
  events.emit(appFileWatchElsewhereChannel, { key, sessionId, ...what, on: true });
  return () => {
    watchesElsewhere.delete(key);
    events.emit(appFileWatchElsewhereChannel, { key, sessionId, ...what, on: false });
  };
}
