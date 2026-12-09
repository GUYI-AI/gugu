import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { StickerThumbnailCache } from '@/lib/stickers/stickerThumbnailCache'
import { Plus } from '@/lib/icons'
import { Button } from '@/components/ui/Button'
import './stickerPicker.css'

const COLUMNS = 4, ROW = 96
type Tiles = { items: readonly StickerLibraryItem[]; disabled: boolean; more: boolean; loading: boolean
  addLabel: string; sendLabel: (name: string) => string; add?: () => void; send: (item: StickerLibraryItem) => void
  manage: (item: StickerLibraryItem, x: number, y: number) => void; loadMore?: () => void
  renaming?: string; renameLabel?: string; closeRename?: () => void; rename?: (item: StickerLibraryItem, value: string) => void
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
    }).catch(() => { if (live) setUnavailable(true) })
    let onVisibility: (() => void) | undefined
    return () => {
      live = false; stop(); holder.release()
      if (onVisibility) document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [id, file, cache])
  return unavailable ? <span aria-hidden>□</span> : <canvas ref={canvas} width={96} height={96} aria-hidden className="aspect-square w-4/5 object-contain" />
}

export function StickerWindow({ items, disabled, more, loading, addLabel, sendLabel, add, send, manage, loadMore, renaming, renameLabel, closeRename, rename }: Tiles) {
  const port = useRef<HTMLDivElement>(null)
  const [cache] = useState(() => new StickerThumbnailCache())
  const [view, setView] = useState({ y: 0, height: 0 })
  const [focused, setFocused] = useState(0)
  const nextFocus = useRef<number | undefined>(undefined)
  const count = items.length + Number(!!add), rows = Math.ceil(count / COLUMNS)
  const top = Math.max(0, Math.min(rows, Math.floor(view.y / ROW)))
  const end = Math.min(rows, Math.ceil((view.y + view.height) / ROW))
  useLayoutEffect(() => {
    const el = port.current!
    const resize = new ResizeObserver(entries => setView(v => ({ ...v, height: entries[0]!.contentRect.height })))
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useEffect(() => () => cache.dispose(), [cache])
  useEffect(() => { if (!loading && more && end + 1 >= rows) loadMore?.() }, [end, rows, loading, more, loadMore])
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
      if (item && !disabled) {
        e.preventDefault()
        const at = tile.getBoundingClientRect()
        manage(item, at.left, at.bottom)
      }
      return
    }
    const next = ({ ArrowDown: i + COLUMNS, ArrowUp: i - COLUMNS, ArrowRight: i + 1, ArrowLeft: i - 1,
      Home: 0, End: count - 1 } as Record<string, number>)[e.key]
    if (next == null || !port.current) return
    e.preventDefault()
    const index = Math.max(0, Math.min(count - 1, next))
    const y = Math.floor(index / COLUMNS) * ROW, el = port.current
    if (y < el.scrollTop) el.scrollTop = y
    else if (y + ROW > el.scrollTop + view.height) el.scrollTop = y + ROW - view.height
    nextFocus.current = index; setFocused(index); setView(v => ({ ...v, y: el.scrollTop }))
  }
  const active = focused >= top * COLUMNS && focused < end * COLUMNS ? focused : top * COLUMNS
  // Only the measured scroll geometry varies at runtime. Tokens/CSS own the row surface.
  const geometry = {
    '--gugu-sticker-row': `${ROW}px`,
    '--gugu-sticker-extent': `${rows * ROW}px`,
    '--gugu-sticker-window-y': `${top * ROW}px`,
  } as CSSProperties
  return <div ref={port} data-sticker-window="" role="toolbar" aria-label={addLabel} onKeyDown={keydown} style={geometry}
    onScroll={e => { const y = e.currentTarget.scrollTop; setView(v => ({ ...v, y })) }}
    className="h-[min(21rem,44dvh)] overflow-y-auto overscroll-contain">
    <div className="gg-sticker-grid-extent relative">
      <div className="gg-sticker-grid-window absolute inset-x-0 grid grid-cols-4">
        {Array.from({ length: Math.max(0, Math.min(end * COLUMNS, count) - top * COLUMNS) }, (_, n) => {
          const index = top * COLUMNS + n, item = items[index - Number(!!add)]
          if (item && renaming === item.id) return <form key={item.id} data-library-card=""
            className="gg-sticker-grid-tile flex flex-col items-center justify-center rounded-[var(--radius-control)]" onSubmit={e => {
              e.preventDefault()
              const value = String(new FormData(e.currentTarget).get('name') ?? '').trim()
              if (value && !disabled) rename?.(item, value)
            }}>
            <Thumbnail id={item.id} file={item.thumbnail} cache={cache} />
            <input autoFocus name="name" aria-label={renameLabel} defaultValue={item.name} maxLength={64} required
              onFocus={e => e.currentTarget.select()} onKeyDown={e => {
                if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closeRename?.() }
              }}
              className="w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-1 text-center text-xs" />
          </form>
          return <Button variant="ghost" type="button" key={item?.id ?? 'add'} data-tile={index} data-library-card=""
            disabled={disabled} tabIndex={index === active ? 0 : -1} onFocus={() => setFocused(index)}
            title={item?.name ?? addLabel} aria-label={item ? sendLabel(item.name) : addLabel}
            onClick={() => item ? send(item) : add?.()}
            onContextMenu={item ? e => { e.preventDefault(); e.stopPropagation(); if (!disabled) manage(item, e.clientX, e.clientY) } : undefined}
            className="gg-sticker-grid-tile min-h-0 min-w-0 px-0 max-[719px]:min-h-0">
            {item ? <Thumbnail id={item.id} file={item.thumbnail} cache={cache} /> : <Plus aria-hidden />}
          </Button>
        })}
      </div>
    </div>
  </div>
}
