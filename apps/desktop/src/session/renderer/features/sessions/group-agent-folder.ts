import { useSyncExternalStore } from 'react';
import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from '@/lib/ownSettings';
import { onAccountChange, replicaAccount } from '@/lib/replica';
import { rpcOn } from '@renderer/lib/ipc';
import { projectLinkDeps } from '@renderer/features/projects/project-link-deps';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';

const SETTINGS_KEY = 'group_agent_folders';

export type GroupFolderChoice = { deviceId: string; projectId: string; workspaceId: string };
type GroupFolderPreference = GroupFolderChoice | { deviceId: string; projectId?: never; workspaceId?: never } | null;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function useGroupFolderMemory(chatId: string) {
  const userId = useSyncExternalStore(onAccountChange, () => replicaAccount().id);
  const memory = useOwnUserSetting(userId, (settings): GroupFolderPreference | undefined => {
    const value = asRecord(settings[SETTINGS_KEY])[chatId];
    if (value === null) return null;
    const { deviceId, projectId, workspaceId } = asRecord(value);
    if (typeof deviceId !== 'string') return undefined;
    if (typeof projectId === 'string' && typeof workspaceId === 'string') return { deviceId, projectId, workspaceId };
    return projectId === undefined && workspaceId === undefined ? { deviceId } : undefined;
  });
  return { userId, memory };
}

export function rememberGroupFolder(userId: string, chatId: string, choice: GroupFolderPreference) {
  return updateOwnSettingsKey(userId, 'user', SETTINGS_KEY, (current) => ({
    ...asRecord(current), [chatId]: choice,
  }));
}

export function retryGroupFolderMemory() {
  return ownSettings.refresh('user');
}

/** A directory already used elsewhere keeps its project and workspace. Only a new project may be bound to this group. */
export async function openGroupFolder(chatId: string, machine: string | null, path: string) {
  const host = rpcOn(machine);
  const inspection = await host.projects.inspectProjectPath({ type: 'local', path });
  if (inspection.error) throw new Error(inspection.error.message);
  if (!inspection.isDirectory) throw new Error(path);
  const opened = inspection.existingProject
    ? { projectId: inspection.existingProject.id, created: false }
    : await projectLinkDeps('', () => 0).createProjectOn(machine, path);
  if (!opened) throw new Error(path);
  const result = await host.projects.listProjectFolders(opened.projectId);
  if (!result.success) throw new Error(result.error.message);
  const folder = opened.created
    ? result.data.find(({ kind }) => kind === 'root')
    : result.data.find((item) => item.path === path);
  if (!folder) throw new Error(path);
  if (opened.created) {
    const binding = await host.projects.bindProjectToGroup(opened.projectId, chatId, null);
    if (!binding.success) throw new Error(binding.error.message);
    if (machine) void remoteHostsStore.syncProjects(machine);
  }
  return folder;
}
