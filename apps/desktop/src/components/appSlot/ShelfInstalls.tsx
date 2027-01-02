import { useEffect } from 'react'
import { platform } from '../../platform'
import type { edition } from '@gugu/edition/renderer'

export function ShelfInstalls({useShelf}: {useShelf: NonNullable<typeof edition.shell.useMarketShelf>}) {
  const shelf = useShelf()
  const queue = JSON.stringify(shelf?.preinstall ?? [])
  const read = shelf?.read, report = shelf?.onResult
  useEffect(() => {
    if (!read || !report || queue === '[]') return
    let disposed = false
    void (async () => {
      for (const listing of JSON.parse(queue) as string[]) {
        if (disposed) break
        try {
          if (platform.kind === 'electron') {
            const { rpc } = await import('../../session/renderer/lib/ipc')
            if (!disposed) report(listing, await rpc.extensions.installShelfApp({ listing, automatic: true }))
          } else if (platform.kind === 'capacitor') {
            const { installPhoneShelf } = await import('./phoneApps')
            if (!disposed) report(listing, await installPhoneShelf(read, listing, true))
          }
        } catch {
          // A listing may disappear or lose access. Manual installation remains available after a failed download.
          if (!disposed) report(listing, 'failed')
        }
      }
    })()
    return () => { disposed = true }
  }, [queue, read, report])
  return null
}
