import type { CSSProperties } from 'react'
import './stickerPicker.css'

// This geometry is shared by the lazy-chunk fallback and the resident virtual grid.
export const STICKER_COLUMNS = 4
export const STICKER_GRID_STYLE = { '--gg-sticker-columns': STICKER_COLUMNS } as CSSProperties

export function StickerShelfLoading({ label }: { label: string }) {
  return <div className="gg-sticker-grid-viewport" data-sticker-loading="" style={STICKER_GRID_STYLE}>
    <span className="sr-only" role="status">{label}</span>
    <div aria-hidden className="gg-sticker-grid">
      {Array.from({ length: STICKER_COLUMNS * 4 }, (_, index) => <div key={index}
        data-sticker-skeleton="" className="gg-sticker-grid-tile rounded-[var(--radius-control)] bg-[var(--muted)] motion-safe:animate-pulse" />)}
    </div>
  </div>
}
