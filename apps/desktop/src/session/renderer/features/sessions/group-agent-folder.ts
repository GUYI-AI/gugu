import { LAST_AGENT_MOUNT_SETTING } from '@gugu/core/cloud/groupMounts';
import { useSyncExternalStore } from 'react';
import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from '@/lib/ownSettings';
import { onAccountChange, replica, replicaAccount, useReplica, useReplicaFetching } from '@/lib/replica';

const SETTINGS_KEY = 'group_agent_folders';

/**
 * The folder last chosen when creating an agent here (key: the group's chat id, or the New Agent page's key), kept in the
 * person's own settings: a computer and a folder path on it, or a computer with no folder (its task workspace).
 * null = no folder and no computer remembered; undefined = nothing (or nothing readable) remembered.
 */
export type GroupFolderPreference = { deviceId: string; path?: string } | null;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function folderPreference(value: unknown): GroupFolderPreference | undefined {
  if (value === null) return null;
  const { deviceId, path } = asRecord(value);
  if (typeof deviceId !== 'string') return undefined;
  if (typeof path === 'string') return { deviceId, path };
  return path === undefined ? { deviceId } : undefined;
}

// The host records the seat. A new group composer reads that result even when the shared settings row is still fresh,
// showing the folder it read last (kept across restarts) while it does: ❌ a grey slot on every opening, offline for good.
const lastSuccessfulMount = replica({
  name: 'lastSuccessfulGroupAgentMount', scope: 'account',
  persist: { maxBytes: 4096, maxEntries: 100 },
  read: async (_user: string, chatId: string) => {
    const settings = await ownSettings.reread('user');
    return folderPreference(asRecord(settings[LAST_AGENT_MOUNT_SETTING])[chatId]) ?? null;
  },
});

export function useGroupFolderMemory(chatId: string, mounted = false) {
  const userId = useSyncExternalStore(onAccountChange, () => replicaAccount().id);
  const legacy = useOwnUserSetting(mounted ? null : userId, settings => folderPreference(asRecord(settings[SETTINGS_KEY])[chatId]));
  const args: [string] | null = mounted && userId ? [chatId] : null;
  const saved = useReplica(lastSuccessfulMount, args);
  const reading = useReplicaFetching(lastSuccessfulMount, args);
  // A reread keeps the folder already read on screen; only a first read (or a retry after a failed one) is unknown.
  return { userId, memory: !mounted ? legacy : reading && saved.state !== 'value' ? { state: 'unknown' as const } : saved };
}

export function rememberGroupFolder(userId: string, chatId: string, choice: GroupFolderPreference) {
  return updateOwnSettingsKey(userId, 'user', SETTINGS_KEY, (current) => ({
    ...asRecord(current), [chatId]: choice,
  }));
}

/** An agent was just created in this folder of the group: what the host records, shown before the next read says so. */
export function noteGroupAgentFolder(chatId: string, choice: GroupFolderPreference) {
  lastSuccessfulMount.at(chatId).set(choice);
}

export function retryGroupFolderMemory(chatId?: string) {
  return chatId ? lastSuccessfulMount.refresh(chatId) : ownSettings.refresh('user');
}
