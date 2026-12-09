import { useBackLayer } from '../ui/sheetStack'
import { useUiPopupZIndex } from '@gugu/session-ui/react/primitives'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import { STICKER_MAX_QUERY, stickerLibraryFault, trimmedStickerLabel, type StickerLibraryCursor, type StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { listStickerPage, markStickerPicked, removeSticker, updateSticker } from '@/lib/stickers/stickerLibraryRepository'
import { StickerWindow } from './sticker-library/StickerWindow'
import { StickerImportPanel } from './sticker-library/StickerImportPanel'
import { useStickerLibraryAction } from './sticker-library/useStickerLibraryAction'
import './sticker-library/stickerLibraryCatalog'

type Props = { userId: string; query: string; onPickSticker: (id: string, signal: AbortSignal) => Promise<boolean>; onSent: () => void }
type Management = 'import' | StickerLibraryItem
type Feed = { items: StickerLibraryItem[]; cursor: StickerLibraryCursor | null; loading: boolean; error?: string }
const empty: Feed = { items: [], cursor: null, loading: true }

function StickerManagement({ owner, target, close }: { owner: string; target: Management; close: () => void }) {
  const { t } = useTranslation('stickerLibrary')
  const layerStyle = { zIndex: useUiPopupZIndex('var(--z-modal)') }
  const item = target !== 'import' ? target : undefined
  const [name, setName] = useState(item?.name ?? '')
  const [confirming, setConfirming] = useState(false)
  const action = useStickerLibraryAction()
  useBackLayer(() => { if (!action.busy) close() }, true)
  const change = (op: 'rename' | 'remove' | 'first') => void action.run(async signal => {
    if (!item) return
    const result = op === 'first' ? await markStickerPicked(owner, item.id).then(() => 'ok' as const)
      : op === 'remove' ? await removeSticker(owner, item, signal) : await updateSticker(owner, item, { ...item, name: trimmedStickerLabel(name) }, signal)
    signal.throwIfAborted()
    if (result === 'ok') close()
    else action.setNotice({ result })
  })
  return <Dialog.Root open onOpenChange={open => { if (!open && !action.busy) close() }}><Dialog.Portal><Dialog.Backdrop forceRender style={layerStyle} className="fixed inset-0 bg-[var(--bg-overlay-soft)]" />
    <Dialog.Viewport style={layerStyle} className="pointer-events-none fixed inset-0 flex items-center justify-center p-4"><Dialog.Surface className="max-h-[85dvh] max-w-lg overflow-y-auto p-5">
      <Dialog.Header closeLabel={t('close')}><Dialog.Title>{t(item ? 'manage' : 'import')}</Dialog.Title></Dialog.Header>
      {item ? <form className="grid gap-3" onSubmit={e => { e.preventDefault(); change('rename') }}>
        <label>{t('name')}<input value={name} maxLength={64} onChange={e => setName(e.target.value)}
          className="w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-transparent p-2" /></label>
        <div className="flex gap-2"><Button type="submit" disabled={action.busy || !trimmedStickerLabel(name)}>{t('save')}</Button>
          <Button type="button" variant="secondary" disabled={action.busy} onClick={() => change('first')}>{t('moveFirst')}</Button>
          <Button type="button" variant="ghost" disabled={action.busy} onClick={() => confirming ? change('remove') : setConfirming(true)}>{t(confirming ? 'remove' : 'deleteSticker')}</Button></div>
        {confirming && <p role="alert">{t('confirmSticker', { name: item.name })}</p>}
        {action.notice && <p role="alert">{t('fault' in action.notice ? 'faults.' + action.notice.fault : 'mutations.' + action.notice.result)}</p>}
      </form> : <StickerImportPanel userId={owner} collections={[]} onComplete={() => {}} />}
    </Dialog.Surface></Dialog.Viewport></Dialog.Portal></Dialog.Root>
}

export function CustomStickerShelf(props: Props) {
  const term = useDebounce(props.query.trim().slice(0, STICKER_MAX_QUERY), 150)
  const [revision, setRevision] = useState(0)
  return <ShelfFeed key={JSON.stringify([props.userId, term, revision])} {...props} query={term} stale={props.query.trim() !== term}
    refresh={() => setRevision(n => n + 1)} />
}

function ShelfFeed({ userId, query, onPickSticker, onSent, refresh, stale }: Props & { refresh: () => void; stale: boolean }) {
  const { t } = useTranslation('stickerLibrary')
  const [feed, setFeed] = useState<Feed>(empty)
  const [target, setTarget] = useState<Management>()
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
        return { items: [...next, ...page.items.filter(x => !seen.has(x.id))], loading: false, cursor: page.next }
      })
    } catch (error) { if (!signal.aborted) setFeed(v => ({ ...v, error: stickerLibraryFault(error), loading: false })) }
    finally { if (active.current === controller) active.current = undefined }
  }, [query, userId])
  useEffect(() => { void load(null); return () => { active.current?.abort(); active.current = undefined } }, [load])
  const more = useCallback(() => { if (feed.cursor && !feed.error) void load(feed.cursor) }, [feed.cursor, feed.error, load])
  const send = (item: StickerLibraryItem) => void action.run(async signal => {
    signal.throwIfAborted()
    if (!await onPickSticker(item.id, signal)) return
    // Delivery and preference are independent. A preference failure must never resend.
    void markStickerPicked(userId, item.id).catch(() => {})
    if (!signal.aborted) onSent()
  })
  return <>
    {feed.error ? <p role="alert">{t('faults.' + feed.error)} <Button variant="ghost" size="sm" onClick={() => void load(feed.cursor)}>{t('retry')}</Button></p> : null}
    {action.notice && 'fault' in action.notice && <p role="alert">{t('faults.' + action.notice.fault)}</p>}
    <StickerWindow items={feed.items} more={!!feed.cursor && !feed.error} loading={feed.loading} loadMore={more}
      addLabel={t('import')} sendLabel={name => t('sendNow', { name })} add={query ? undefined : () => setTarget('import')}
      send={send} manage={setTarget} disabled={action.busy || stale} />
    {!feed.items.length && !feed.loading && !feed.error && <p role="status">{t(query ? 'emptyResults' : 'empty')}</p>}
    {target && <StickerManagement owner={userId} target={target} close={() => { setTarget(undefined); refresh() }} />}
  </>
}
