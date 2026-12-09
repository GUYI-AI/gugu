import { useEffect, useRef, useState } from 'react'
import { stickerLibraryFault, type StickerLibraryFault, type StickerMutationResult } from '@/lib/stickers/stickerLibraryModels'

export type LibraryNotice = { fault: StickerLibraryFault } | { result: StickerMutationResult }

export function useStickerLibraryAction() {
  const request = useRef<AbortController | null>(null)
  const [notice, setNotice] = useState<LibraryNotice>()
  const [busy, setBusy] = useState(false)

  useEffect(() => () => request.current?.abort(), [])

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setNotice(undefined)
    try { await action(controller.signal) }
    catch (error) { if (!controller.signal.aborted) setNotice({ fault: stickerLibraryFault(error) }) }
    finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return { busy, notice, setNotice, run }
}

export function mustRefresh(notice?: LibraryNotice) {
  if (!notice) return false
  if ('result' in notice) return notice.result === 'conflict' || notice.result === 'missing'
  return ['gone', 'revoked', 'requiresMigration', 'uncertain'].includes(notice.fault)
}
