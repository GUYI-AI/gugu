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

/**
 * Whether a new agent gets a folder, on the desktop's Create Agent page and the phone's create page alike — the starters
 * shown follow it, so it is `undefined` until it is known (owner: open without a flash; ❌ "no folder" first).
 * - `picked`: what the person picked decides (undefined: nothing picked).
 * - Else whether there is a `defaultPlace` (`defaultFolder`), once what decides it is read: the `mounts` (undefined: not read
 *   yet), this computer (`thisComputer`; undefined: not known yet, null: there is none, as on a phone) and, when a mount is on
 *   another computer, the `rosterRead` that says whether it is mine and takes work.
 * The folder memory is not an input: it ranks the mounts and never adds one (`agentFolderPlaces`), so whether there is a
 * default does not depend on it, only which one.
 */
export function agentHasFolder({ picked, defaultPlace, mounts, thisComputer, rosterRead }: {
  picked: boolean | undefined;
  defaultPlace: ComposerFolderPlace | undefined;
  mounts: readonly ComposerFolderPlace[] | undefined;
  thisComputer: string | null | undefined;
  rosterRead: boolean;
}): boolean | undefined {
  if (picked !== undefined) return picked;
  if (!mounts || thisComputer === undefined) return undefined;
  if (!rosterRead && mounts.some((mount) => mount.deviceId !== thisComputer)) return undefined;
  return Boolean(defaultPlace);
}
