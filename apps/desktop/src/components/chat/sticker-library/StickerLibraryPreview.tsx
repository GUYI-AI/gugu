import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { refreshFailure, useReplica, valueOf } from '@/lib/replica'
import { stickerLibraryFault, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { libraryImage } from '@/lib/stickers/stickerLibraryReplicas'
import { StickerImage } from './StickerImage'
import { focusStickerField } from './stickerLibraryFocus'
import { secondaryText } from './stickerLibraryStyles'

export function StickerLibraryPreview({ userId, item, busy, onBack, onStage }: {
  userId: string; item: StickerLibraryItem; busy: boolean; onBack: () => void; onStage: () => void
}) {
  const { t } = useTranslation('stickerLibrary')
  const reading = useReplica(libraryImage, [userId, item.id])
  const file = valueOf(reading)
  const error = refreshFailure(reading)

  return <section className="grid min-w-0 gap-2" aria-label={t('preview', { name: item.name })} aria-busy={reading.state === 'unknown'}>
    <div className="flex min-w-0 items-center gap-2">
      <Button size="sm" variant="ghost" onClick={onBack}>{t('back')}</Button>
      <h3 ref={focusStickerField} tabIndex={-1} className="min-w-0 truncate text-sm font-medium" title={item.name}>{item.name}</h3>
    </div>
    {error
      ? <p role="alert" className={secondaryText}>{t(`faults.${stickerLibraryFault(error)}`)}</p>
      : <div className="grid min-h-28 place-items-center rounded-[var(--radius-control)] bg-[var(--muted)] p-2">
        <StickerImage source={file ?? item.thumbnail} className="max-h-44 max-w-full object-contain" />
      </div>}
    {item.tags.length > 0 && <p className={secondaryText}>{item.tags.join(' · ')}</p>}
    <p className={secondaryText}>{t('stagesDraft')}</p>
    <div className="flex justify-end">
      <Button size="sm" variant="primary" onClick={onStage} disabled={busy || !file || !!error}>{t('addImage')}</Button>
    </div>
  </section>
}
