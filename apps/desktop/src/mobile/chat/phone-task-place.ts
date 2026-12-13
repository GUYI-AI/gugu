import type { CreateMachine } from '../../components/session-watch/create-target'

export type FolderPlace = { deviceId: string; path: string }
/** What a new task starts in: a folder on one of my computers, or (outside a group) this phone, which has no folder. */
export type Place = { folder: FolderPlace } | { phone: CreateMachine }

export const placeKey = (place: Place) => 'phone' in place ? `phone\u0000${place.phone.device.device_id}` : `${place.folder.deviceId}\u0000${place.folder.path}`

export const isPhone = (place: Place): place is { phone: CreateMachine } => 'phone' in place
