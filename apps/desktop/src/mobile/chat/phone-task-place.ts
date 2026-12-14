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
  if (places.some(other => !isPhone(other) && other.folder.deviceId === deviceId
    && other.folder.path !== path && folderName(other.folder.path) === name)) return shortHome(parentOf(path))
}
