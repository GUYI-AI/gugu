import './stickerPicker.css'

export function StickerShelfLoading({ label }: { label: string }) {
  return <div className="gg-sticker-grid-viewport" data-sticker-loading="">
    <span className="sr-only" role="status">{label}</span>
    <div aria-hidden className="gg-sticker-grid">
      {Array.from({ length: 20 }, (_, index) => <div key={index}
        data-sticker-skeleton="" className="gg-sticker-grid-tile rounded-[var(--radius-control)] bg-[var(--muted)] motion-safe:animate-pulse" />)}
    </div>
  </div>
}
