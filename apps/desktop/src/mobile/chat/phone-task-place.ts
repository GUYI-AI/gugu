import { parentOf } from '@/lib/remoteFolderPath'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import type { CreateMachine } from '../../components/session-watch/create-target'

export type FolderPlace = { deviceId: string; path: string }
/** What a new task starts in: a folder on one of my computers, or (outside a group) this phone, which has no folder. */
export type Place = { folder: FolderPlace } | { phone: CreateMachine }

export const placeKey = (place: Place) => 'phone' in place ? `phone\u0000${place.phone.device.device_id}` : `${place.folder.deviceId}\u0000${place.folder.path}`

export const isPhone = (place: Place): place is { phone: CreateMachine } => 'phone' in place

export const folderName = (path: string) => basenameFromAnyPath(path) || path

/** Only add the parent when the same computer offers another folder with the same name. */
export function folderCollisionParent({ deviceId, path }: FolderPlace, places: readonly Place[]): string | undefined {
  const name = folderName(path)
  const parents = places.flatMap(other => !isPhone(other) && other.folder.deviceId === deviceId
    && other.folder.path !== path && folderName(other.folder.path) === name ? [parentOf(other.folder.path)] : [])
  if (!parents.length) return undefined
  const parent = parentOf(path)
  const abbreviated = shortHome(parent)
  const aliases = parents.filter(other => shortHome(other) === abbreviated)
  return aliases.length ? distinctParentSuffix(parent, aliases) : abbreviated
}

/** If ~ erased a distinction, include the parent segment just before the shared suffix. */
function distinctParentSuffix(parent: string, aliases: readonly string[]): string {
  const parts = [...parent.matchAll(/[^/\\]+/g)]
  const tail = Math.max(...aliases.map(alias => sharedParentTail(parts, alias)))
  const offset = parts.at(-tail - 1)?.index
  return offset === undefined || offset === 0 ? parent : `…${parent.slice(offset - 1)}`
}

function sharedParentTail(parts: readonly RegExpMatchArray[], alias: string): number {
  const other = alias.match(/[^/\\]+/g) ?? []
  let count = 0
  while (count < Math.min(parts.length, other.length) && parts.at(-count - 1)![0] === other.at(-count - 1)) count++
  return count
}
