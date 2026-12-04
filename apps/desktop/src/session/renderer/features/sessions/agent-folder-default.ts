import type { ComposerFolderPlace } from './composer-device-folder-pickers';

type Remembered = { deviceId: string; path?: string } | null | undefined;

export function sameFolder(a: Remembered, b: Remembered): boolean {
  return Boolean(a?.path && a.deviceId === b?.deviceId && a.path === b.path);
}

/** The mount list is already in creation order. Only a confirmed, available mount can win the default. */
export function defaultGroupMount(
  mounts: readonly ComposerFolderPlace[],
  remembered: Remembered,
  available: (mount: ComposerFolderPlace) => boolean,
): ComposerFolderPlace | undefined {
  const usable = mounts.filter(available);
  return usable.find((mount) => sameFolder(mount, remembered)) ?? usable[0];
}
