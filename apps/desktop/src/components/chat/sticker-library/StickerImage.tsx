import { useEffect, useRef } from 'react'
import { acquireFilePreview } from '@/lib/files/imagePreview'

export function StickerImage({ source, className }: { source: Blob; className?: string }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const img = ref.current
    if (!img) return
    const preview = acquireFilePreview(source)
    img.src = preview.url
    return () => { img.removeAttribute('src'); preview.release() }
  }, [source])
  return <img ref={ref} alt="" draggable={false} loading="lazy" decoding="async" className={className} />
}
