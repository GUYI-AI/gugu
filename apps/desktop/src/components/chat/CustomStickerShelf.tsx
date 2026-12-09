import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { STICKER_IMPORT_ACCEPT } from '@/lib/stickers/customStickerImage'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import { STICKER_MAX_QUERY, stickerLibraryFault, trimmedStickerLabel, type StickerLibraryCursor, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { listStickerPage, markStickerPicked, updateSticker } from '@/lib/stickers/stickerLibraryRepository'
import { StickerWindow } from './sticker-library/StickerWindow'
import { deleteStickerWithUndo, savePickedSticker } from './sticker-library/stickerShelfMutations'
import { useStickerLibraryAction } from './sticker-library/useStickerLibraryAction'
import './sticker-library/stickerLibraryCatalog'

type Props = { userId: string; query: string; onPickSticker: (id: string, signal: AbortSignal) => Promise<boolean>; onSent: () => void }
type TileMenu = { item: StickerLibraryItem; x: number; y: number }
type Feed = { items: StickerLibraryItem[]; cursor: StickerLibraryCursor | null; loading: boolean; error?: string }
const empty: Feed = { items: [], cursor: null, loading: true }

export function CustomStickerShelf(props: Props) {
  const term = useDebounce(props.query.trim().slice(0, STICKER_MAX_QUERY), 150)
  return <ShelfFeed key={JSON.stringify([props.userId, term])} {...props} query={term} stale={props.query.trim() !== term} />
}

function ShelfFeed({ userId, query, onPickSticker, onSent, stale }: Props & { stale: boolean }) {
  const { t } = useTranslation('stickerLibrary')
  const [feed, setFeed] = useState<Feed>(empty)
  const [menu, setMenu] = useState<TileMenu>()
  const [renaming, setRenaming] = useState<string>()
  const picker = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | undefined>(undefined)
  const action = useStickerLibraryAction()
  const load = useCallback(async (cursor: StickerLibraryCursor | null) => {
    if (active.current) return
    const controller = new AbortController(), signal = controller.signal
    active.current = controller
    setFeed(v => ({ ...v, loading: true, error: undefined }))
    const filter = { view: 'all' as const, collectionId: null, query }
    try {
      const [page, recent] = await Promise.all([listStickerPage(userId, filter, cursor, signal),
        !cursor && !query ? listStickerPage(userId, { ...filter, view: 'recent' }, null, signal) : undefined])
      signal.throwIfAborted()
      setFeed(prev => {
        const next = cursor ? prev.items : recent?.items ?? []
        const seen = new Set(next.map(x => x.id))
        // A row's pixels do not change in place. Keep the derivative object through metadata/page refreshes.
        const thumbnails = cursor ? null : new Map(prev.items.map(item => [item.id, item.thumbnail]))
        const items = [...next, ...page.items.filter(x => !seen.has(x.id))]
        return { items: thumbnails ? items.map(item => ({ ...item, thumbnail: thumbnails.get(item.id) ?? item.thumbnail })) : items,
          loading: false, cursor: page.next }
      })
    } catch (error) { if (!signal.aborted) setFeed(v => ({ ...v, error: stickerLibraryFault(error), loading: false })) }
    finally { if (active.current === controller) active.current = undefined }
  }, [query, userId])
  useEffect(() => { void load(null); return () => { active.current?.abort(); active.current = undefined } }, [load])
  const refresh = () => { active.current?.abort(); active.current = undefined; void load(null) }
  const more = useCallback(() => { if (feed.cursor && !feed.error) void load(feed.cursor) }, [feed.cursor, feed.error, load])
  const send = (item: StickerLibraryItem) => void action.run(async signal => {
    signal.throwIfAborted()
    if (!await onPickSticker(item.id, signal)) return
    // Delivery and preference are independent. A preference failure must never resend.
    void markStickerPicked(userId, item.id).catch(() => {})
    if (!signal.aborted) onSent()
  })
  const change = (item: StickerLibraryItem, operation: 'rename' | 'delete' | 'first', name?: string) => void action.run(async signal => {
    const result = operation === 'first'
      ? await markStickerPicked(userId, item.id, signal).then(() => 'ok' as const)
      : operation === 'delete'
        ? await deleteStickerWithUndo(userId, item, signal, refresh)
        : await updateSticker(userId, item, { ...item, name: trimmedStickerLabel(name ?? '') }, signal)
    if (signal.aborted) return
    if (result === 'ok') {
      setRenaming(undefined)
      if (operation === 'rename') setFeed(feed => ({ ...feed, items: feed.items.map(row => row.id === item.id ? { ...row, name: trimmedStickerLabel(name ?? ''), revision: row.revision + 1 } : row) }))
      else if (operation === 'first' && !query) setFeed(feed => ({ ...feed, items: [item, ...feed.items.filter(row => row.id !== item.id)] }))
      else if (operation === 'delete') setFeed(feed => ({ ...feed, items: feed.items.filter(row => row.id !== item.id) }))
    } else action.setNotice({ result })
  })
  return <>
    <input ref={picker} type="file" accept={STICKER_IMPORT_ACCEPT} hidden data-testid="sticker-file-picker" onChange={event => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''
      if (file) void action.run(async signal => { if (await savePickedSticker(userId, file) && !signal.aborted) refresh() })
    }} />
    {feed.error && <p role="alert">{t('faults.' + feed.error)} <Button variant="ghost" size="sm" onClick={() => void load(feed.cursor)}>{t('retry')}</Button></p>}
    {action.notice && <p role="alert">{t('fault' in action.notice ? 'faults.' + action.notice.fault : 'mutations.' + action.notice.result)}</p>}
    <StickerWindow items={feed.items} more={!!feed.cursor && !feed.error} loading={feed.loading} loadMore={more}
      addLabel={t('addSticker')} sendLabel={name => t('sendNow', { name })} add={query ? undefined : () => picker.current?.click()}
      send={send} manage={(item, x, y) => setMenu({ item, x, y })} disabled={action.busy || stale}
      renaming={renaming} renameLabel={t('rename')} closeRename={() => setRenaming(undefined)} rename={(item, name) => change(item, 'rename', name)} />
    {!feed.items.length && !feed.loading && !feed.error && <p role="status">{t(query ? 'emptyResults' : 'empty')}</p>}
    {menu && <Menu x={menu.x} y={menu.y} minWidth={126} ariaLabel={t('menu')} onClose={() => setMenu(undefined)}>
      <MenuItem onClick={() => { setRenaming(menu.item.id); setMenu(undefined) }}>{t('rename')}</MenuItem>
      <MenuItem onClick={() => { change(menu.item, 'first'); setMenu(undefined) }}>{t('moveFirst')}</MenuItem>
      <MenuItem danger onClick={() => { change(menu.item, 'delete'); setMenu(undefined) }}>{t('delete')}</MenuItem>
    </Menu>}
  </>
}
