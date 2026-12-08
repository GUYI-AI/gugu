import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { acquireFilePreview } from '@/lib/files/imagePreview'
import { MAX_STICKERS, STICKER_IMPORT_ACCEPT, StickerShelfError } from '@/lib/stickers/customStickerImage'
import { cachedShelfStickers, importShelfSticker, listShelfStickers, readShelfSticker, removeShelfSticker, type ShelfSticker } from '@/lib/stickers/customStickerShelf'
import '@/i18n/registerMessagingCatalog'

interface Props { userId: string; onPickFile: (file: File) => unknown }
type ShelfError = StickerShelfError['code'] | 'savedRefresh' | 'removedRefresh'

function ShelfStatus({ ready, busy, hasSnapshot, empty, error, onRetry }: {
  ready: boolean; busy: boolean; hasSnapshot: boolean; empty: boolean; error: ShelfError | undefined; onRetry: () => void
}) {
  const { t } = useTranslation('messaging')
  return <>
    {!ready && hasSnapshot && <p className="text-xs text-[var(--text-secondary)]">{t('stickerShelf.lastSynced')}</p>}
    {error && <p role="alert" className="text-xs text-[var(--danger)]">{t(`stickerShelf.errors.${error}`)}</p>}
    {error && <Button size="sm" variant="ghost" disabled={busy} onClick={onRetry}>{t('stickerShelf.retry')}</Button>}
    {!ready && !error && <div role="status">{t('stickerShelf.loading')}</div>}
    {ready && empty && <p className="text-sm text-[var(--text-secondary)]">{t('stickerShelf.empty')}</p>}
  </>
}

function Thumbnail({ source }: { source: Blob }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const img = ref.current
    if (!img) return
    const preview = acquireFilePreview(source)
    img.src = preview.url
    return () => { img.removeAttribute('src'); preview.release() }
  }, [source])
  return <img ref={ref} alt="" draggable={false} className="size-12 object-contain" />
}

export function CustomStickerShelf(props: Props) {
  return props.userId.trim() ? <AccountShelf key={props.userId} {...props} /> : null
}

function AccountShelf({ userId, onPickFile }: Props) {
  const { t } = useTranslation('messaging')
  const input = useRef<HTMLInputElement>(null)
  const alive = useRef(false), locked = useRef(false)
  const [items, setItems] = useState<ShelfSticker[] | undefined>(() => cachedShelfStickers(userId))
  const [error, setError] = useState<ShelfError>()
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [managing, setManaging] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<ShelfSticker>()

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    let active = true
    void listShelfStickers(userId).then(rows => { if (active) { setItems(rows); setReady(true) } }, err => {
      if (!active) return
      const reason = err instanceof StickerShelfError ? err.code : 'sync'
      if (reason === 'account') setItems(undefined)
      setError(reason)
    })
    return () => { active = false }
  }, [userId])

  const refresh = async (confirmed?: 'savedRefresh' | 'removedRefresh') => {
    if (!alive.current) return
    setReady(false)
    let rows: ShelfSticker[]
    try { rows = await listShelfStickers(userId) } catch (err) {
      if (!confirmed || (err instanceof StickerShelfError && err.code === 'account')) throw err
      if (alive.current) setError(confirmed)
      return
    }
    if (alive.current) {
      setItems(rows)
      setReady(true)
      if (!rows.length) setManaging(false)
    }
  }

  const run = async (action: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError(undefined)
    try { await action() }
    catch (err) {
      if (alive.current) {
        const reason = err instanceof StickerShelfError ? err.code : 'sync'
        if (reason === 'account') { setReady(false); setItems(undefined); setManaging(false); setPendingRemoval(undefined) }
        if (reason === 'sync' || reason === 'missing' || reason === 'saveUnknown' || reason === 'deleteUnknown') setReady(false)
        setError(reason)
      }
    } finally {
      locked.current = false
      if (alive.current) setBusy(false)
    }
  }

  const pick = (item: ShelfSticker) => {
    if (managing) { setPendingRemoval(item); return }
    void run(async () => {
      const file = await readShelfSticker(userId, item.id)
      if (alive.current) await onPickFile(file)
    })
  }

  const actionsDisabled = !ready || busy
  return <section className="flex min-w-0 flex-col gap-2 px-1" aria-label={t('stickerShelf.title')} aria-busy={busy || (!ready && !error)}>
    <p className="text-xs text-[var(--text-secondary)]">{t('stickerShelf.scope')}</p>
    <div className="flex flex-wrap items-center gap-1">
      <input hidden disabled={actionsDisabled} ref={input} type="file" accept={STICKER_IMPORT_ACCEPT} aria-label={t('stickerShelf.import')}
        onChange={e => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (ready && file) void run(async () => { await importShelfSticker(userId, file); await refresh('savedRefresh') })
        }} />
      <Button size="sm" disabled={actionsDisabled || !items || items.length >= MAX_STICKERS} onClick={() => input.current?.click()}>{t('stickerShelf.import')}</Button>
      {items && items.length > 0 && <Button size="sm" variant="ghost" aria-pressed={managing} disabled={actionsDisabled}
        onClick={() => { setManaging(!managing); setPendingRemoval(undefined) }}>{t(managing ? 'stickerShelf.done' : 'stickerShelf.manage')}</Button>}
      {ready && !error && <Button size="sm" variant="ghost" disabled={busy}
        onClick={() => { setPendingRemoval(undefined); void run(refresh) }}>{t('stickerShelf.refresh')}</Button>}
      <span className="ml-auto text-xs text-[var(--text-secondary)]">{items ? `${items.length}/${MAX_STICKERS}` : ''}</span>
    </div>
    <p className="text-xs text-[var(--text-secondary)]">{t('stickerShelf.formats')}</p>
    <ShelfStatus ready={ready} busy={busy} hasSnapshot={!!items} empty={items?.length === 0} error={error} onRetry={() => void run(refresh)} />
    {pendingRemoval && <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('stickerShelf.manage')}>
      <span className="min-w-0 break-all text-xs">{t('stickerShelf.confirm', { name: pendingRemoval.name })}</span>
      <Button size="sm" variant="danger" disabled={actionsDisabled} onClick={() => void run(async () => {
        await removeShelfSticker(userId, pendingRemoval.id)
        if (alive.current) setPendingRemoval(undefined)
        await refresh('removedRefresh')
      })}>{t('stickerShelf.remove')}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPendingRemoval(undefined)}>{t('stickerShelf.cancel')}</Button>
    </div>}
    {!!items?.length && <div className="grid max-h-56 grid-cols-4 gap-1 overflow-y-auto">
      {items.map(item => <Button key={item.id} variant="ghost" disabled={actionsDisabled}
        aria-label={t(managing ? 'stickerShelf.removeItem' : 'stickerShelf.stage', { name: item.name })}
        className="min-w-0 flex-col px-1 py-1" onClick={() => pick(item)}>
        <Thumbnail source={item.thumbnail} /><span className="block w-full truncate text-xs">{item.name}</span>
      </Button>)}
    </div>}
  </section>
}
