import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { StickerThumbnailCache } from '@/lib/stickers/stickerThumbnailCache'
import { Plus } from '@/lib/icons'
import { Button } from '@/components/ui/Button'
import './stickerPicker.css'
type StickerTile = { id: string; name: string; thumbnail: Blob | string }
type Tiles<Item extends StickerTile> = { items: readonly Item[]; disabled: boolean; more: boolean; loading: boolean
  emptyResults?: string
  addLabel: string; sendLabel: (name: string) => string; add?: () => void; send: (item: Item) => void
  manage?: (item: Item, x: number, y: number) => void; loadMore?: () => void
  renaming?: string; renameLabel?: string; closeRename?: () => void; rename?: (item: Item, value: string) => void
}

/** Lifetime is the open, owner-scoped library, not a process cache. Only a visible thumbnail is decoded.
 * Sharing bitmap promises also deduplicates StrictMode replay and fast scroll-out/scroll-in. */
function Thumbnail({ id, file, cache }: { id: string; file: Blob; cache: StickerThumbnailCache }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const holder = cache.acquire(id, file)
    let live = true, timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => clearTimeout(timer)
    void holder.frames.then(frames => {
      if (!live) return
      const draw = (index: number) => {
        if (!live || !canvas.current || !frames.length) return
        const ctx = canvas.current.getContext('2d'), frame = frames[index]!
        if (!ctx) return
        const scale = Math.min(96 / frame.image.width, 96 / frame.image.height)
        const w = frame.image.width * scale, h = frame.image.height * scale
        ctx.clearRect(0, 0, 96, 96); ctx.drawImage(frame.image, (96 - w) / 2, (96 - h) / 2, w, h)
        if (frames.length > 1 && !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches)
          timer = setTimeout(() => draw((index + 1) % frames.length), frame.ms)
      }
      const visible = () => { stop(); if (!document.hidden) draw(0) }
      onVisibility = visible
      document.addEventListener('visibilitychange', visible)
      draw(0)
      setUnavailable(false)
    }).catch(() => { if (live) setUnavailable(true) })
    let onVisibility: (() => void) | undefined
    return () => {
      live = false; stop(); holder.release()
      if (onVisibility) document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [id, file, cache])
  // A refreshed Blob can decode before React commits the recovery. Keep its drawing target mounted.
  return <>
    <canvas ref={canvas} width={96} height={96} hidden={unavailable} aria-hidden className="aspect-square w-4/5 object-contain" />
    {unavailable && <span aria-hidden>□</span>}
  </>
}

function tileThumbnail({ id, thumbnail }: StickerTile, cache: StickerThumbnailCache) {
  if (typeof thumbnail !== 'string') return <Thumbnail id={id} file={thumbnail} cache={cache} />
  return thumbnail ? <img alt="" draggable={false} decoding="async" src={thumbnail} className="aspect-square w-4/5 object-contain" />
    : <span aria-hidden>□</span>
}

export function StickerWindow<Item extends StickerTile>({ items, disabled, more, loading, emptyResults, addLabel, sendLabel, add, send, manage, loadMore, renaming, renameLabel, closeRename, rename }: Tiles<Item>) {
  const port = useRef<HTMLDivElement>(null), grid = useRef<HTMLDivElement>(null)
  const [cache] = useState(() => new StickerThumbnailCache())
  const [view, setView] = useState({ y: 0, height: 0, pitch: 0, gap: 0, columns: 1 })
  const [focused, setFocused] = useState(0)
  const nextFocus = useRef<number | undefined>(undefined)
  const { columns } = view
  const count = items.length + Number(!!add), rows = Math.ceil(count / columns)
  const top = view.pitch ? Math.max(0, Math.min(rows, Math.floor(view.y / view.pitch))) : 0
  const end = view.pitch ? Math.min(rows, Math.ceil((view.y + view.height) / view.pitch)) : 0
  useLayoutEffect(() => {
    const el = port.current!, gridElement = grid.current!
    const measure = (width: number, height: number) => {
      // CSS owns the responsive tracks for both the real and the loading grid.
      const style = getComputedStyle(gridElement)
      const columns = style.gridTemplateColumns.split(' ').length
      const gap = Number.parseFloat(style.columnGap)
      setView({ y: el.scrollTop, height, columns, gap, pitch: (width + gap) / columns })
    }
    measure(el.clientWidth, el.clientHeight)
    const resize = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width, entry.contentRect.height)
    })
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useEffect(() => () => cache.dispose(), [cache])
  useEffect(() => { if (view.pitch && !loading && more && end + 1 >= rows) loadMore?.() }, [end, rows, loading, more, loadMore, view.pitch])
  useLayoutEffect(() => {
    if (nextFocus.current === undefined) return
    const b = port.current?.querySelector<HTMLButtonElement>('[data-tile="' + nextFocus.current + '"]')
    if (b) { nextFocus.current = undefined; b.focus({ preventScroll: true }) }
  }, [view, focused])
  const keydown = (e: KeyboardEvent) => {
    const tile = (e.target as HTMLElement).closest<HTMLElement>('[data-tile]')
    if (!tile || e.altKey || e.ctrlKey || e.metaKey) return
    const i = Number(tile.dataset.tile)
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const item = items[i - Number(!!add)]
      if (item && manage && !disabled) {
        e.preventDefault()
        const at = tile.getBoundingClientRect()
        manage(item, at.left, at.bottom)
      }
      return
    }
    const next = ({ ArrowDown: i + columns, ArrowUp: i - columns, ArrowRight: i + 1, ArrowLeft: i - 1,
      Home: 0, End: count - 1 } as Record<string, number>)[e.key]
    if (next == null || !port.current) return
    e.preventDefault()
    const index = Math.max(0, Math.min(count - 1, next))
    const y = Math.floor(index / columns) * view.pitch, el = port.current
    if (y < el.scrollTop) el.scrollTop = y
    else if (y + view.pitch - view.gap > el.scrollTop + view.height) el.scrollTop = y + view.pitch - view.gap - view.height
    nextFocus.current = index; setFocused(index); setView(v => ({ ...v, y: el.scrollTop }))
  }
  const active = focused >= top * columns && focused < end * columns ? focused : top * columns
  // Only the measured scroll geometry varies at runtime. Tokens/CSS own the row surface.
  const geometry = {
    '--gugu-sticker-extent': `${Math.max(0, rows * view.pitch - view.gap)}px`,
    '--gugu-sticker-window-y': `${top * view.pitch}px`,
  } as CSSProperties
  return <div ref={port} data-sticker-window="" role="toolbar" aria-label={addLabel} onKeyDown={keydown} style={geometry}
    onScroll={e => { const y = e.currentTarget.scrollTop; setView(v => ({ ...v, y })) }}
    className="gg-sticker-grid-viewport">
    {emptyResults && <p role="status" className="px-1 py-2 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{emptyResults}</p>}
    <div className="gg-sticker-grid-extent relative">
      <div ref={grid} className="gg-sticker-grid gg-sticker-grid-window absolute inset-x-0">
        {Array.from({ length: Math.max(0, Math.min(end * columns, count) - top * columns) }, (_, n) => {
          const index = top * columns + n, item = items[index - Number(!!add)]
          if (item && renaming === item.id) return <form key={item.id} data-library-card=""
            className="gg-sticker-grid-tile flex flex-col items-center justify-center rounded-[var(--radius-control)]" onSubmit={e => {
              e.preventDefault()
              const value = String(new FormData(e.currentTarget).get('name') ?? '').trim()
              if (value && !disabled) rename?.(item, value)
            }}>
            {tileThumbnail(item, cache)}
            <input autoFocus name="name" aria-label={renameLabel} defaultValue={item.name} maxLength={64} required
              onFocus={e => e.currentTarget.select()} onKeyDown={e => {
                if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closeRename?.() }
              }}
              className="w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-1 text-center text-xs" />
          </form>
          return <Button variant="ghost" type="button" key={item?.id ?? 'add'} data-tile={index} data-library-card="" data-sticker-add={item ? undefined : true}
            disabled={disabled} tabIndex={index === active ? 0 : -1} onFocus={() => setFocused(index)}
            title={item?.name ?? addLabel} aria-label={item ? sendLabel(item.name) : addLabel}
            onClick={() => item ? send(item) : add?.()}
            onContextMenu={item && manage ? e => { e.preventDefault(); e.stopPropagation(); if (!disabled) manage(item, e.clientX, e.clientY) } : undefined}
            className={`gg-sticker-grid-tile min-h-0 min-w-0 px-0 max-[719px]:min-h-0${item ? '' : ' border-dashed border-[var(--border)]'}`}>
            {item ? tileThumbnail(item, cache) : <Plus aria-hidden />}
          </Button>
        })}
      </div>
    </div>
  </div>
}
