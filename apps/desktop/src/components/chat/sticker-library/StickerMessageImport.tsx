import { useTranslation } from 'react-i18next'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { refreshFailure, retryOf, useReplica } from '@/lib/replica'
import { StickerShelfError } from '@/lib/stickers/customStickerImage'
import { stickerLibraryFault, type ChatStickerAnchor } from '@/lib/stickers/stickerLibraryModels'
import { messageStickerSnapshot, libraryOverview } from '@/lib/stickers/stickerLibraryReplicas'
import { recheckStickerSource } from '@/lib/stickers/stickerSourceRepository'
import { StickerImportPanel } from './StickerImportPanel'
import { secondaryText } from './stickerLibraryStyles'
import './stickerLibraryCatalog'

function MessageImageReview({ ownerId, anchor, attachment }: { ownerId: string; anchor: ChatStickerAnchor; attachment: ParsedAttachment }) {
  const { t } = useTranslation('stickerLibrary')
  const { fileName, mimeType, source } = attachment
  const overview = useReplica(libraryOverview, [ownerId])
  const overError = refreshFailure(overview)
  // A misconfigured build pointing at an older backend must not even open the source preview.
  const canReview = overview.state === 'value' && !overError
  const reviewed = useReplica(messageStickerSnapshot, canReview ? [ownerId, anchor, fileName, mimeType, source] : null)
  const sourceError = refreshFailure(reviewed)
  if (sourceError || overError) return <div className="grid gap-1">
    <p role="alert" className={secondaryText}>{sourceError
      ? t(sourceError instanceof StickerShelfError && sourceError.code === 'size' ? 'blockedSize' : 'cannotRead')
      : t(`faults.${stickerLibraryFault(overError)}`)}</p>
    {overError && <Button size="sm" variant="ghost" onClick={retryOf(overview)}>{t('retry')}</Button>}
  </div>
  if (reviewed.state !== 'value' || overview.state !== 'value') return <p role="status" className={secondaryText}>{t('sourceRead')}</p>
  const snapshot = reviewed.value
  return <StickerImportPanel userId={ownerId} initialFiles={[snapshot.file]} initialPreview={snapshot.preview} fixedSource
    collections={overview.value.collections} onComplete={() => undefined}
    beforeCommit={signal => recheckStickerSource(ownerId, anchor, attachment, snapshot.stamp, signal)} />
}

export default function StickerMessageImport({ userId, anchor, attachment, onClose }: {
  userId: string; anchor: ChatStickerAnchor; attachment: ParsedAttachment; onClose: () => void
}) {
  const { t } = useTranslation('stickerLibrary')
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop />
      <Dialog.Viewport>
        <Dialog.Surface className="max-h-[85dvh] max-w-lg overflow-y-auto p-4">
          <Dialog.Header closeLabel={t('close')} showCloseButton={false} className="p-0 pb-2" contentClassName="items-start flex-col">
            <Dialog.Title>{t('copyImage')}</Dialog.Title>
            <Dialog.Description>{t('scope')}</Dialog.Description>
          </Dialog.Header>
          <MessageImageReview ownerId={userId} anchor={anchor} attachment={attachment} />
          <Button className="mt-2 self-end" size="sm" variant="ghost" onClick={onClose}>{t('close')}</Button>
        </Dialog.Surface>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}
