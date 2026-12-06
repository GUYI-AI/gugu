import type { ComposerFolderPlace } from './composer-device-folder-pickers';

type Remembered = { deviceId: string; path?: string } | null | undefined;

export function sameFolder(a: Remembered, b: Remembered): boolean {
  return Boolean(a?.path && a.deviceId === b?.deviceId && a.path === b.path);
}

/** The folders are already in the order offered. Only an available one can win the default; the remembered one first. */
export function defaultFolder(
  mounts: readonly ComposerFolderPlace[],
  remembered: Remembered,
  available: (mount: ComposerFolderPlace) => boolean,
): ComposerFolderPlace | undefined {
  const usable = mounts.filter(available);
  return usable.find((mount) => sameFolder(mount, remembered)) ?? usable[0];
}
