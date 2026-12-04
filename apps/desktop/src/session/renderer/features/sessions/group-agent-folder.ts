import { useSyncExternalStore } from 'react';
import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from '@/lib/ownSettings';
import { onAccountChange, replicaAccount } from '@/lib/replica';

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

export function useGroupFolderMemory(chatId: string) {
  const userId = useSyncExternalStore(onAccountChange, () => replicaAccount().id);
  const memory = useOwnUserSetting(userId, (settings): GroupFolderPreference | undefined => {
    const value = asRecord(settings[SETTINGS_KEY])[chatId];
    if (value === null) return null;
    const { deviceId, path } = asRecord(value);
    if (typeof deviceId !== 'string') return undefined;
    if (typeof path === 'string') return { deviceId, path };
    return path === undefined ? { deviceId } : undefined;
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
