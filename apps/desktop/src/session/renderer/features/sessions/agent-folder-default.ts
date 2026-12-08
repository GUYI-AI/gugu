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

/** The caller supplies only mounts for this creation context. Memory ranks an eligible mount, never adds one. */
export function agentFolderPlaces(mounts: readonly (ComposerFolderPlace & { createdAt: string })[], options: {
  remembered: Remembered;
  owned: (deviceId: string) => boolean;
  first: string | null;
}): ComposerFolderPlace[] {
  const { remembered, owned, first } = options;
  return mounts.filter(mount => owned(mount.deviceId))
    .sort((a, b) => Number(sameFolder(b, remembered)) - Number(sameFolder(a, remembered)) ||
      Number(b.deviceId === first) - Number(a.deviceId === first) || a.createdAt.localeCompare(b.createdAt))
    .filter((place, index, all) => all.findIndex(other => sameFolder(other, place)) === index)
    .map(({ deviceId, path }) => ({ deviceId, path }));
}

/**
 * The folder menu's order, on the desktop and the phone alike (design review 12-06): the places that can be used now, then
 * `between` (the phone's own row), then the ones that cannot, dimmed, at the bottom. Each part keeps its order.
 */
export function usableFirst<T>(places: readonly T[], usable: (place: T) => boolean, between: readonly T[] = []): T[] {
  return [...places.filter(usable), ...between, ...places.filter((place) => !usable(place))];
}
