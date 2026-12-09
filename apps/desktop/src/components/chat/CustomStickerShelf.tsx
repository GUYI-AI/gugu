import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { ArrowUp, Pencil, Trash } from '@/lib/icons'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import { useReplica } from '@/lib/replica'
import { useReplicaPages } from '@/lib/replicaPages'
import { STICKER_IMPORT_ACCEPT } from '@/lib/stickers/customStickerImage'
import { STICKER_MAX_QUERY, stickerLibraryFault, trimmedStickerLabel, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { markStickerPicked, updateSticker } from '@/lib/stickers/stickerLibraryRepository'
import { applyStickerChange, refreshStickerLibrary, stickerCursorKey, stickerLibraryPage } from '@/lib/stickers/stickerLibraryReplica'
import { StickerWindow } from './sticker-library/StickerWindow'
import { StickerShelfLoading } from './sticker-library/StickerShelfLoading'
import { deleteStickerWithUndo, savePickedSticker } from './sticker-library/stickerShelfMutations'
import { useStickerLibraryAction } from './sticker-library/useStickerLibraryAction'
import './sticker-library/stickerLibraryCatalog'

type Props = { userId: string; query: string; onPickSticker: (id: string, signal: AbortSignal) => Promise<boolean>; onSent: () => void }
type TileMenu = { item: StickerLibraryItem; x: number; y: number }

export function CustomStickerShelf(props: Props) {
  const term = useDebounce(props.query.trim().slice(0, STICKER_MAX_QUERY), 150)
  return <ShelfFeed key={JSON.stringify([props.userId, term])} {...props} query={term} stale={props.query.trim() !== term} />
}

function useStickerGallery(userId: string, query: string) {
  const gallery = useReplicaPages(stickerLibraryPage, [userId, 'all', query], page => stickerCursorKey(page.next))
  const recent = useReplica(stickerLibraryPage, query ? null : [userId, 'recent', '', null])
  const initialLoading = gallery.first.state === 'unknown' || (!query && recent.state === 'unknown')
  const failed = [gallery.first, gallery.moreFailed, recent].find(reading => reading && reading.state !== 'unknown' && reading.error)
  const ordered = new Map<string, StickerLibraryItem>()
  if (recent.state === 'value') for (const item of recent.value.items) ordered.set(item.id, item)
  for (const page of gallery.pages) for (const item of page.items) ordered.set(item.id, item)
  const items = [...ordered.values()]
  return { gallery, initialLoading, failed, items }
}

function ShelfFeed({ userId, query, onPickSticker, onSent, stale }: Props & { stale: boolean }) {
  const { t } = useTranslation(['stickerLibrary', 'messaging'])
  const [menu, setMenu] = useState<TileMenu>()
  const [renaming, setRenaming] = useState<string>()
  const picker = useRef<HTMLInputElement>(null)
  const action = useStickerLibraryAction()
  const { gallery, initialLoading, failed, items } = useStickerGallery(userId, query)
  const refresh = () => refreshStickerLibrary(userId)
  const send = (item: StickerLibraryItem) => void action.run(async signal => {
    signal.throwIfAborted()
    if (!await onPickSticker(item.id, signal)) return
    // Delivery and preference are independent. A preference failure must never resend.
    void markStickerPicked(userId, item.id).catch(() => {})
    if (!signal.aborted) onSent()
  })
  const change = (item: StickerLibraryItem, operation: 'rename' | 'delete' | 'first', name?: string) => void action.run(async signal => {
    const label = trimmedStickerLabel(name ?? '')
    const result = operation === 'first'
      ? await markStickerPicked(userId, item.id, signal).then(() => 'ok' as const)
      : operation === 'delete'
        ? await deleteStickerWithUndo(userId, item, signal, refresh)
        : await updateSticker(userId, item, { ...item, name: label }, signal)
    if (signal.aborted) return
    if (result === 'ok') {
      setRenaming(undefined)
      applyStickerChange(userId, item, operation, label)
    } else action.setNotice({ result })
  })
  return <>
    <input ref={picker} type="file" accept={STICKER_IMPORT_ACCEPT} hidden data-testid="sticker-file-picker" onChange={event => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''
      if (file) void action.run(async () => { if (await savePickedSticker(userId, file)) refresh() })
    }} />
    {failed && failed.state !== 'unknown' && <p role="alert">{t('faults.' + stickerLibraryFault(failed.error))}
      {failed.retry && <Button variant="ghost" size="sm" onClick={failed.retry}>{t('retry')}</Button>}</p>}
    {action.notice && <p role="alert">{t('fault' in action.notice ? 'faults.' + action.notice.fault : 'mutations.' + action.notice.result)}</p>}
    {initialLoading && !failed ? <StickerShelfLoading label={t('messaging:composerExpressions.loading')} />
      : <StickerWindow items={items} more={!!gallery.more && !failed} loading={gallery.loadingMore}
      loadMore={gallery.more ?? undefined} emptyResults={query && !items.length && !failed ? t('emptyResults') : undefined}
      addLabel={t('addSticker')} sendLabel={name => t('sendNow', { name })} add={query ? undefined : () => picker.current?.click()}
      send={send} manage={(item, x, y) => setMenu({ item, x, y })} disabled={action.busy || stale}
      renaming={renaming} renameLabel={t('rename')} closeRename={() => setRenaming(undefined)} rename={(item, name) => change(item, 'rename', name)} />}
    {!query && !items.length && !initialLoading && !failed && <span role="status" className="sr-only">{t('empty')}</span>}
    {menu && <Menu x={menu.x} y={menu.y} minWidth={126} ariaLabel={t('menu')} onClose={() => setMenu(undefined)}>
      <MenuItem icon={<Pencil size={15} />} onClick={() => { setRenaming(menu.item.id); setMenu(undefined) }}>{t('rename')}</MenuItem>
      <MenuItem icon={<ArrowUp size={15} />} onClick={() => { change(menu.item, 'first'); setMenu(undefined) }}>{t('moveFirst')}</MenuItem>
      <MenuItem danger icon={<Trash size={15} />} onClick={() => { change(menu.item, 'delete'); setMenu(undefined) }}>{t('delete')}</MenuItem>
    </Menu>}
  </>
}
