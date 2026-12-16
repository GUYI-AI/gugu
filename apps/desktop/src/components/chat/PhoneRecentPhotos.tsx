import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneChatCheck, PhoneChatImage } from '@/lib/icons'
import { notify } from '@/lib/notices'
import { replica, useReplica, valueOf } from '@/lib/replica'
import { readRecentPhotoFile, readRecentPhotoThumbnail, type RecentPhoto } from '@/mobile/phone-device/recentPhotos'
import { useNearViewport } from './useNearViewport'
import { Button } from '../ui/Button'

const recentThumbnail = replica({
  name: 'phone-attach-thumbnail',
  scope: 'device',
  fresh: Infinity,
  keep: 0,
  read: (_owner, _panel: string, id: string, _version: string, edge: number) => readRecentPhotoThumbnail(id, edge),
})

function RecentPhotoButton({ photo, edge, selected, scope, onClick }: {
  photo: RecentPhoto
  edge: number
  selected: boolean
  scope: string
  onClick: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const visible = useNearViewport(button, true, '0px')
  // MediaStore can cap square previews at 160px. For a non-square source request enough
  // pixels along its long side to fill the square after object-fit: cover.
  const { width, height } = photo
  const aspect = width && height ? Math.max(width / height, height / width) : 1
  const pixels = Math.ceil(edge * window.devicePixelRatio * aspect)
  const thumbnail = valueOf(useReplica(recentThumbnail, visible ? [scope, photo.id, photo.version, pixels] : null))
  return <Button ref={button} variant="ghost" className="gg-phone-recent-photo" aria-label={photo.name}
    aria-pressed={selected} onClick={onClick}>
    {thumbnail ? <img src={thumbnail} alt="" /> : <PhoneChatImage aria-hidden />}
    {selected && <span className="gg-phone-recent-check" aria-hidden><PhoneChatCheck /></span>}
  </Button>
}

export function PhoneRecentPhotos({ photos, selected, onSelect, onRemove }: {
  photos: readonly RecentPhoto[]
  selected: ReadonlySet<string>
  onSelect: (photo: RecentPhoto, file: File) => void
  onRemove: (photo: RecentPhoto) => void
}) {
  const { t } = useTranslation('messaging')
  const scope = useId()
  const reads = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const inFlight = reads.current
    return () => {
      for (const controller of inFlight.values()) controller.abort()
      inFlight.clear()
    }
  }, [])

  const toggle = async (photo: RecentPhoto) => {
    if (selected.has(photo.id)) {
      onRemove(photo)
      return
    }
    const inFlight = reads.current
    const previous = inFlight.get(photo.id)
    if (previous) {
      previous.abort()
      inFlight.delete(photo.id)
      return
    }
    const controller = new AbortController()
    inFlight.set(photo.id, controller)
    try {
      const file = await readRecentPhotoFile(photo, controller.signal)
      if (!controller.signal.aborted) onSelect(photo, file)
    } catch {
      if (!controller.signal.aborted) notify({ key: 'phone-recent-photo-read-failed', title: t('composer.recentPhotoReadFailed'), tier: 'error' })
    } finally {
      if (inFlight.get(photo.id) === controller) inFlight.delete(photo.id)
    }
  }

  if (!photos.length) return null
  const edge = Math.min(64, Math.floor(160 / window.devicePixelRatio))
  return <section className="gg-phone-recent-photos" aria-label={t('composer.recentPhotos')}>
    <h3>{t('composer.recentPhotos')}</h3>
    <div className="gg-phone-recent-strip" ref={strip => strip?.style.setProperty('--phone-photo-edge', `${edge}px`)}>
      {photos.map(photo => <RecentPhotoButton key={photo.version} scope={scope} photo={photo} edge={edge}
        selected={selected.has(photo.id)} onClick={() => { void toggle(photo) }} />)}
    </div>
  </section>
}
