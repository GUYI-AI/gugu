import { useEffect, type RefObject } from 'react'

/**
 * Free a media element's player when its component unmounts.
 *
 * A removed element can outlive its component: anything still holding the last event's path holds it too (a delegated
 * event handler's `currentTarget` getter kept a product-tour film alive for a whole session). A `<video>` that once
 * played keeps its decoder and frame buffers — tens of MB — for as long as the element lives. Dropping the source
 * and reloading frees them whoever still holds the element.
 */
export function useReleaseMediaOnUnmount(ref: RefObject<HTMLMediaElement | null>): void {
  useEffect(() => {
    const media = ref.current
    if (!media) return
    return () => {
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
  }, [ref])
}
