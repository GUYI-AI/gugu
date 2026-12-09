import { useLayoutEffect, useRef } from 'react'
import type { StickerLibraryFilter } from '@/lib/stickers/stickerLibraryModels'

export function focusStickerField(node: HTMLElement | null) {
  node?.focus({ preventScroll: true })
}

export function useBrowseFocus(hidden: boolean, disabled: boolean, view: StickerLibraryFilter['view']) {
  const shell = useRef<HTMLElement>(null)
  const restore = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (hidden || disabled || !restore.current) return
    const target = shell.current?.querySelector<HTMLElement>(restore.current)
    restore.current = undefined
    // Avoid stealing focus if the person moved it while the request was pending.
    const active = document.activeElement
    if (active && active !== document.body && active !== target) return
    const fallback = shell.current?.querySelector<HTMLElement>('[data-library-card][tabindex="0"]') ??
      shell.current?.querySelector<HTMLElement>(`[data-library-view="${view}"]`)
    focusStickerField(target ?? fallback ?? null)
  }, [hidden, disabled, view])
  return { shell, restore }
}
