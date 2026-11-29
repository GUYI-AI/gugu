import { observable, runInAction } from 'mobx';
import type { AgentDirectory } from '@/lib/agentDirectories';
import { basenameFromAnyPath } from '@shared/path-name';
import { mySidebarAgents } from '@renderer/features/sidebar/inner-sidebar-scope';
import { getProjectManagerStore, getProjectStore } from '@renderer/features/projects/stores/project-selectors';
import { isWorkspaceProject } from './session-home-project-constants';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { onMachineEvent, rpc } from '@renderer/lib/ipc';
import { replica, useReplica } from '@/lib/replica';
import { projectFoldersChangedChannel } from '@shared/core/projects/projectEvents';

/**
 * Where a new task starts: one machine's folder (`machine` null = this computer). A session runs in a local project on
 * that machine, so `projectId` is the one there at `path`; not known yet (an agent's folder whose sessions this side has
 * not listed) = undefined, and the place cannot be started in.
 */
export type TaskPlace = {
  readonly machine: string | null;
  readonly path: string;
  readonly projectId: string | undefined;
  /** My agents working there (the folders in use in a group). */
  readonly agentIds?: readonly string[];
};

export const placeKey = (place: Pick<TaskPlace, 'machine' | 'path'>) => `${place.machine ?? ''}\u0000${place.path}`;

/** The place each chat's next task starts in, chosen in the composer's folder picker. */
const chosenPlaces = observable.map<string, TaskPlace>({}, { deep: false });

export function choosePlace(chatId: string, place: TaskPlace): void {
  runInAction(() => chosenPlaces.set(chatId, place));
}

export function chosenPlace(chatId: string): TaskPlace | undefined {
  return chosenPlaces.get(chatId);
}

/** The place the next new-task page opens in, handed over from elsewhere (the sample project's folder); taken once. */
let newTaskPlace: TaskPlace | undefined;

export function requestNewTaskPlace(place: TaskPlace): void {
  newTaskPlace = place;
}

export function takeNewTaskPlace(): TaskPlace | undefined {
  const place = newTaskPlace;
  newTaskPlace = undefined;
  return place;
}

/** A directory's machine as this side routes it: this computer's device id reads as null. */
export function machineOfDevice(deviceId: string, localDeviceId: string | null): string | null {
  return deviceId === localDeviceId ? null : deviceId;
}

/**
 * The places my agents work in, in a chat (lib/agentDirectories), each with the local project its latest session runs in.
 * `latest` = the place of the agent active most recently (the picker's default there); none = the task runs in a task
 * workspace.
 */
export function chatPlaces(folders: readonly AgentDirectory[], localDeviceId: string | null): { places: TaskPlace[]; latest: TaskPlace | undefined } {
  const sessions = mySidebarAgents();
  let latest: { place: TaskPlace; time: number } | undefined;
  const places = folders.map((folder) => {
    const own = sessions
      .filter((entry) => entry.agentUserId !== undefined && folder.agentIds.includes(entry.agentUserId))
      .sort((a, b) => b.time - a.time)[0];
    const place = { machine: machineOfDevice(folder.deviceId, localDeviceId), path: folder.path, projectId: own?.projectId, agentIds: folder.agentIds };
    if (own && (!latest || own.time > latest.time)) latest = { place, time: own.time };
    return place;
  });
  // A folder none of my sessions here runs in yet cannot be started in: it is not the default either.
  return { places, latest: latest?.place ?? places.find((place) => place.projectId) };
}

/**
 * Folders my tasks ran in lately (newest first), grouped by machine in the order each machine first appears, without the
 * ones in `except`. A task workspace is no folder anyone chose, so it is not one.
 */
export function recentPlaces(except: ReadonlySet<string>): TaskPlace[] {
  const latest = new Map<string, { place: TaskPlace; time: number }>();
  for (const entry of mySidebarAgents()) {
    const project = getProjectStore(entry.projectId);
    const path = project?.data?.path;
    if (!project || !path || isWorkspaceProject(project)) continue;
    const place = { machine: machineRegistry.machineOf(entry.projectId) ?? null, path, projectId: entry.projectId };
    const key = placeKey(place);
    if (except.has(key)) continue;
    const seen = latest.get(key);
    if (!seen || entry.time > seen.time) latest.set(key, { place, time: entry.time });
  }
  const byTime = [...latest.values()].sort((a, b) => b.time - a.time).map(({ place }) => place);
  const machines = [...new Set(byTime.map((place) => place.machine))];
  return machines.flatMap((machine) => byTime.filter((place) => place.machine === machine));
}

/** Another folder picked on a machine: the local project there at that path (an existing one is reused). */
export async function placeAt(machine: string | null, path: string): Promise<TaskPlace> {
  const projectId = await getProjectManagerStore().createProject(
    { type: 'local', machine },
    { mode: 'pick', path, name: basenameFromAnyPath(path) || path, allowNonGit: true },
  );
  if (!projectId) throw new Error(`opening ${path} as a folder for tasks did not complete`);
  return { machine, path, projectId };
}

/** A local project's folders (its root, and the folders attached to it, worktrees among them), as its machine answers. */
const projectFolders = replica({
  name: 'projectFolders',
  scope: 'account',
  networkMode: 'always',
  read: async (_owner, projectId: string) => {
    const result = await rpc.projects.listProjectFolders(projectId);
    if (!result.success) throw new Error(result.error.message ?? `listing the folders of ${projectId} failed`, { cause: result.error });
    return result.data;
  },
  fresh: Infinity,
  watch: {
    group: (projectId) => machineRegistry.machineOf(projectId) ?? null,
    start: (_owner, projectId) => onMachineEvent(machineRegistry.machineOf(projectId) ?? null, projectFoldersChangedChannel, ({ projectId: changed }) => {
      void projectFolders.refresh(changed);
    }),
  },
});

/**
 * The folder of its project a place is (a worktree attached to a repo, say): the session starts there. Its root, or not
 * read yet = null, the project's own folder.
 */
export function usePlaceWorkspace(place: TaskPlace | undefined): string | null {
  const folders = useReplica(projectFolders, place?.projectId ? [place.projectId] : null);
  if (folders.state !== 'value') return null;
  const folder = folders.value.find((candidate) => candidate.path === place?.path);
  return folder && folder.kind !== 'root' ? folder.workspaceId : null;
}
