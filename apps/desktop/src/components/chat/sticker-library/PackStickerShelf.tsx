import { useTranslation } from 'react-i18next'
import { StickerWindow } from './StickerWindow'
import { useStickerLibraryAction } from './useStickerLibraryAction'
import './stickerLibraryCatalog'

/** A set the person does not keep, the pigeon pack or an organization's: sent as any sticker is, never copied into their own. */
export function PackStickerShelf<Item extends { id: string; name: string; thumbnail: string }>({ label, items, read, onPick, onSent }: {
  label: string
  items: readonly Item[]
  read: (item: Item, signal: AbortSignal) => Promise<File>
  onPick: (read: (signal: AbortSignal) => Promise<File>, signal: AbortSignal) => Promise<boolean>
  onSent: () => void
}) {
  const { t } = useTranslation(['messaging', 'stickerLibrary'])
  const { busy, notice, run } = useStickerLibraryAction()
  return <>
    {notice && <p role="alert">{t('composerExpressions.packSendFailed')}</p>}
    <StickerWindow items={items} loading={false} more={false} addLabel={label}
      disabled={busy} sendLabel={name => t('stickerLibrary:sendNow', { name })}
      send={item => { void run(async signal => {
        if (await onPick(current => read(item, current), signal) && !signal.aborted) onSent()
      }) }} />
  </>
}
