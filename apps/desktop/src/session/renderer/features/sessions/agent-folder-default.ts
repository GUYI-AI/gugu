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

/**
 * The folders a new Agent is offered, on the desktop and the phone alike (owner 12-06: one component). In a group, the
 * group's mounts; outside one, the folder used last, then my computers' mounted folders (any chat's), `first`'s first,
 * oldest first, each once.
 */
export function agentFolderPlaces({ groupMounts, remembered, mounts, owned, first }: {
  /** The group's mounts; null outside a group. */
  groupMounts: readonly ComposerFolderPlace[] | null;
  remembered: Remembered;
  /** My mounted folders in any chat. */
  mounts: readonly (ComposerFolderPlace & { createdAt: string })[];
  /** A computer of mine an Agent can be created on. */
  owned: (deviceId: string) => boolean;
  /** The computer whose folders lead (this one, on the desktop). */
  first: string | null;
}): ComposerFolderPlace[] {
  if (groupMounts) return [...groupMounts];
  const mine = mounts.filter((mount) => owned(mount.deviceId))
    .sort((a, b) => Number(b.deviceId === first) - Number(a.deviceId === first) || a.createdAt.localeCompare(b.createdAt));
  return [
    ...(remembered?.path && owned(remembered.deviceId) ? [{ deviceId: remembered.deviceId, path: remembered.path }] : []),
    ...mine.map(({ deviceId, path }) => ({ deviceId, path })),
  ].filter((place, index, all) => all.findIndex((other) => sameFolder(other, place)) === index);
}

/**
 * The folder menu's order, on the desktop and the phone alike (design review 12-06): the places that can be used now, then
 * `between` (the phone's own row), then the ones that cannot, dimmed, at the bottom. Each part keeps its order.
 */
export function usableFirst<T>(places: readonly T[], usable: (place: T) => boolean, between: readonly T[] = []): T[] {
  return [...places.filter(usable), ...between, ...places.filter((place) => !usable(place))];
}
