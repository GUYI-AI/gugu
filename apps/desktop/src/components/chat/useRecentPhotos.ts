import { replica, useReplica, valueOf } from '@/lib/replica'
import { askForRecentPhotosOnce, readRecentPhotos, recentPhotosAvailable, type RecentPhoto } from '@/mobile/phone-device/recentPhotos'

const recentList = replica({
  name: 'phone-attach-recent-photos',
  scope: 'device',
  keep: 0,
  read: (_owner, _composer: string) => readRecentPhotos(),
})

/** Read with the composer, before the tray opens: with no photos to show the tray is only its action row. */
export function useRecentPhotos(composer: string | null): readonly RecentPhoto[] {
  return valueOf(useReplica(recentList, composer && recentPhotosAvailable() ? [composer] : null)) ?? []
}

export async function openRecentPhotos(composer: string): Promise<void> {
  if (!recentPhotosAvailable()) return
  await askForRecentPhotosOnce()
  await recentList.refresh(composer)
}
