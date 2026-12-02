import { useSyncExternalStore } from 'react';
import { AGENT_CREATE_DEFAULTS_KEY } from '@gugu/core/shared/ui/agentCreateDefaultsModels';
import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from '@/lib/ownSettings';
import { onAccountChange, replicaAccount } from '@/lib/replica';
import { rpcOn } from '@renderer/lib/ipc';
import { openFolderProject } from './open-folder-project';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';

const SETTINGS_KEY = 'group_agent_folders';

export type GroupFolderChoice = { deviceId: string; projectId: string; workspaceId: string };
type GroupCreationFolder = GroupFolderChoice & { path: string };
const creationFolders = new Map<string, GroupCreationFolder>();
const creationKey = (chatId: string) => `${replicaAccount().id}:${chatId}`;
export function selectGroupCreationFolder(chatId: string, folder: GroupCreationFolder) { creationFolders.set(creationKey(chatId), folder); }
export function takeGroupCreationFolder(chatId: string) { const key = creationKey(chatId); const folder = creationFolders.get(key); creationFolders.delete(key); return folder; }
type GroupFolderPreference = GroupFolderChoice | { deviceId: string; projectId?: never; workspaceId?: never } | null;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The computer and folder last used to create an agent in this group, read from the user's settings row. */
export function groupFolderPreference(settings: Record<string, unknown>, chatId: string): GroupFolderPreference | undefined {
  const value = asRecord(settings[SETTINGS_KEY])[chatId];
  if (value === null) return null;
  // @@@legacy-run-machine - a project group's computer used to be remembered under agent_create.machine_by_project
  // (key = the group's chatId); it stands in until this group's own choice is first saved.
  if (value === undefined) {
    const legacy = asRecord(asRecord(settings[AGENT_CREATE_DEFAULTS_KEY]).machine_by_project)[chatId];
    return typeof legacy === 'string' && legacy ? { deviceId: legacy } : undefined;
  }
  const { deviceId, projectId, workspaceId } = asRecord(value);
  if (typeof deviceId !== 'string') return undefined;
  if (typeof projectId === 'string' && typeof workspaceId === 'string') return { deviceId, projectId, workspaceId };
  return projectId === undefined && workspaceId === undefined ? { deviceId } : undefined;
}

export function useGroupFolderMemory(chatId: string) {
  const userId = useSyncExternalStore(onAccountChange, () => replicaAccount().id);
  const memory = useOwnUserSetting(userId, (settings) => groupFolderPreference(settings, chatId));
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

/** Existing directories keep their workspace, but must pass the same group binding check as new projects. */
export async function openGroupFolder(chatId: string, machine: string | null, path: string) {
  const { projectId, folder } = await openFolderProject(machine, path);
  // The null checkpoint refuses a project already bound to another group; never silently use or move it.
  const binding = await rpcOn(machine).projects.bindProjectToGroup(projectId, chatId, null);
  if (!binding.success) throw new Error(binding.error.message);
  if (machine) void remoteHostsStore.syncProjects(machine);
  return folder;
}
