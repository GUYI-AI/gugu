import { useTranslation } from 'react-i18next'
import { StickerWindow } from './StickerWindow'
import { loadPigeonSticker, pigeonPackItems } from './pigeonPack'
import { useStickerLibraryAction } from './useStickerLibraryAction'
import './stickerLibraryCatalog'

export function PigeonStickerShelf({ label, onPick, onSent }: {
  label: string
  onPick: (read: (signal: AbortSignal) => Promise<File>, signal: AbortSignal) => Promise<boolean>
  onSent: () => void
}) {
  const { t } = useTranslation(['messaging', 'stickerLibrary'])
  const { busy, notice, run } = useStickerLibraryAction()
  return <>
    {notice && <p role="alert">{t('composerExpressions.packSendFailed')}</p>}
    <StickerWindow items={pigeonPackItems} loading={false} more={false} addLabel={label}
      disabled={busy} sendLabel={name => t('stickerLibrary:sendNow', { name })}
      send={item => { void run(async signal => {
        if (await onPick(current => loadPigeonSticker(item, current), signal) && !signal.aborted) onSent()
      }) }} />
  </>
}
