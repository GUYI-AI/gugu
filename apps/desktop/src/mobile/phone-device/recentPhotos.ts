import { Capacitor } from '@capacitor/core'
import { nativePhoneData, readPhoneDataStatus } from './phoneDataActions'

const RECENT_PHOTO_LIMIT = 12
const ASKED_KEY = 'gugu.recentPhotos.asked'

export type RecentPhoto = { id: string; name: string; mime_type: string; version: string; width?: number; height?: number }

export function recentPhotosAvailable(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('GuguPhoneData')
}

/** The first time the attachment tray is opened, ask for the photos it shows. Once: after that the answer stands. */
export async function askForRecentPhotosOnce(): Promise<void> {
  if (localStorage.getItem(ASKED_KEY)) return
  const status = await readPhoneDataStatus()
  localStorage.setItem(ASKED_KEY, '1')
  if (status.supported && !status.images && !status.selected) await nativePhoneData.request({ group: 'photos' })
}

export async function readRecentPhotos(): Promise<RecentPhoto[]> {
  const status = await readPhoneDataStatus()
  if (!status.images && !status.selected) return []
  try {
    const { items } = await nativePhoneData.mediaList({ kind: 'image', limit: RECENT_PHOTO_LIMIT }) as { items: RecentPhoto[] }
    return items
  } catch (error) {
    if ((error as { code?: string }).code === 'os_permission') return []
    throw error
  }
}

export async function readRecentPhotoThumbnail(id: string, edge: number): Promise<string | null> {
  const { jpeg } = await nativePhoneData.recentPhotoThumbnail({ id, edge })
  return jpeg ? `data:image/jpeg;base64,${jpeg}` : null
}

export async function readRecentPhotoFile(photo: RecentPhoto, signal: AbortSignal): Promise<File> {
  const uri = `content://media/external/images/media/${encodeURIComponent(photo.id)}`
  const response = await fetch(Capacitor.convertFileSrc(uri), { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status} reading selected photo`)
  const blob = await response.blob()
  return new File([blob], photo.name, { type: photo.mime_type || blob.type })
}
