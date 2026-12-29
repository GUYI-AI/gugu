import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { ArrowUp, Pencil, Trash } from '@/lib/icons'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import { useReplica } from '@/lib/replica'
import { useReplicaPages } from '@/lib/replicaPages'
import { STICKER_IMPORT_ACCEPT } from '@/lib/stickers/customStickerImage'
import { STICKER_MAX_QUERY, stickerLibraryFault, trimmedStickerLabel, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { notify } from '@/lib/notices'
import { markStickerPicked, updateSticker } from '@/lib/stickers/stickerLibraryRepository'
import { applyStickerChange, refreshStickerLibrary, stickerCursorKey, stickerLibraryPage } from '@/lib/stickers/stickerLibraryReplica'
import { StickerWindow } from './sticker-library/StickerWindow'
import { StickerShelfLoading } from './sticker-library/StickerShelfLoading'
import { AwaitingNetwork } from '../connection/LinkDown'
import { deleteStickerWithUndo, enqueuePickedStickers } from './sticker-library/stickerShelfMutations'
import { useStickerLibraryAction } from './sticker-library/useStickerLibraryAction'
import './sticker-library/stickerLibraryCatalog'
import { ReadFailed } from '@/components/ui/ReadFailed'

type Props = { userId: string; query: string; pasteActive?: boolean; onPickSticker: (id: string, signal: AbortSignal) => Promise<boolean>; onSent: () => void }
type TileMenu = { item: StickerLibraryItem; x: number; y: number }

export function CustomStickerShelf(props: Props) {
  const term = useDebounce(props.query.trim().slice(0, STICKER_MAX_QUERY), 150)
  const picker = useRef<HTMLInputElement>(null)
  const { t } = useTranslation('stickerLibrary')
  const save = useCallback((files: readonly File[]) => {
    const owner = props.userId
    void enqueuePickedStickers(owner, files, () => refreshStickerLibrary(owner)).catch(error =>
      notify({ title: t('faults.' + stickerLibraryFault(error)), tier: 'warning' }))
  }, [props.userId, t])
  useEffect(() => {
    if (props.pasteActive === false) return
    const input = picker.current
    const panel = input?.closest<HTMLElement>('[role="tabpanel"]') ?? input?.parentElement
    const scope = input?.closest<HTMLElement>('[role="dialog"]') ?? panel
    if (!panel || !scope) return
    const paste = (event: ClipboardEvent) => {
      // This listener receives only events from the picker. Its focus can live in a detached window's document.
      if (!panel.getClientRects().length || !scope.contains(scope.ownerDocument.activeElement)) return
      const files = Array.from(event.clipboardData?.files ?? [])
      // Native file copies may lack a MIME type. A text-only or non-image paste belongs to the focused field.
      if (!files.some(file => file.type.startsWith('image/') || /\.(?:png|jpe?g|webp|gif)$/i.test(file.name))) return
      event.preventDefault(); event.stopPropagation()
      save(files)
    }
    scope.addEventListener('paste', paste)
    return () => scope.removeEventListener('paste', paste)
  }, [props.pasteActive, save])
  return <>
    <input ref={picker} type="file" accept={STICKER_IMPORT_ACCEPT} multiple hidden data-testid="sticker-file-picker" onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''
      if (files.length) save(files)
    }} />
    <ShelfFeed key={JSON.stringify([props.userId, term])} {...props} query={term} stale={props.query.trim() !== term} add={() => picker.current?.click()} />
  </>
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

function ShelfFeed({ userId, query, onPickSticker, onSent, stale, add }: Props & { stale: boolean; add: () => void }) {
  const { t } = useTranslation(['stickerLibrary', 'messaging'])
  const [menu, setMenu] = useState<TileMenu>()
  const [renaming, setRenaming] = useState<string>()
  const action = useStickerLibraryAction()
  const { gallery, initialLoading, failed, items } = useStickerGallery(userId, query)
  const refresh = () => refreshStickerLibrary(userId)
  // The offline sentence of a change speaks of what was not saved. Nothing was being changed here.
  const readFault = (fault: ReturnType<typeof stickerLibraryFault>) => t(fault === 'offline' ? 'readFailed' : `faults.${fault}`)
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
    {failed && failed.state !== 'unknown' && <ReadFailed kind="block" className="gg-sticker-failed" message={readFault(stickerLibraryFault(failed.error))} onRetry={failed.retry} />}
    {action.notice && <p role="alert">{t('fault' in action.notice ? 'faults.' + action.notice.fault : 'mutations.' + action.notice.result)}</p>}
    {initialLoading && !failed ? <AwaitingNetwork><StickerShelfLoading label={t('messaging:composerExpressions.loading')} /></AwaitingNetwork>
      : <StickerWindow items={items} more={!!gallery.more && !failed} loading={gallery.loadingMore}
      loadMore={gallery.more ?? undefined} emptyResults={query && !items.length && !failed ? t('emptyResults') : undefined}
      addLabel={t('addSticker')} sendLabel={name => t('sendNow', { name })} add={query ? undefined : add}
      send={send} manage={(item, x, y) => setMenu({ item, x, y })} disabled={action.busy || stale}
      renaming={renaming} renameLabel={t('rename')} closeRename={() => setRenaming(undefined)} rename={(item, name) => change(item, 'rename', name)} />}
    {menu && <Menu x={menu.x} y={menu.y} ariaLabel={t('menu')} onClose={() => setMenu(undefined)}>
      <MenuItem icon={<Pencil size={15} />} onClick={() => { setRenaming(menu.item.id); setMenu(undefined) }}>{t('rename')}</MenuItem>
      <MenuItem icon={<ArrowUp size={15} />} onClick={() => { change(menu.item, 'first'); setMenu(undefined) }}>{t('moveFirst')}</MenuItem>
      <MenuItem danger icon={<Trash size={15} />} onClick={() => { change(menu.item, 'delete'); setMenu(undefined) }}>{t('delete')}</MenuItem>
    </Menu>}
  </>
}
