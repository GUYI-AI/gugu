import { useEffect } from 'react'
import { platform } from '../../platform'
import { useMarketShelf } from './marketShelf'

/** Installs what the extra shelf puts on this account's devices, and what the person was let have, one after another. */
export function ShelfInstalls() {
  const shelf = useMarketShelf()
  const queue = JSON.stringify(shelf?.preinstall ?? [])
  const read = shelf?.read, report = shelf?.onResult, installExpert = shelf?.installExpert
  useEffect(() => {
    if (!read || !report || !installExpert || queue === '[]') return
    let disposed = false
    const install = async (listing: string, kind: string, asked: boolean): Promise<string> => {
      // An agent is a program the person installs from its own page.
      if (kind === 'agent') return 'skipped'
      if (kind === 'expert') return installExpert(listing)
      if (platform.kind === 'electron') {
        const { rpc } = await import('../../session/renderer/lib/ipc')
        return rpc.extensions.installShelfApp({ listing, automatic: true, asked })
      }
      if (platform.kind !== 'capacitor' || kind !== 'app') return 'skipped'
      const { installPhoneShelf } = await import('./phoneApps')
      return installPhoneShelf(read, listing, true, asked)
    }
    void (async () => {
      for (const { id, kind, asked } of JSON.parse(queue) as { id: string; kind: string; asked: boolean }[]) {
        if (disposed) break
        try {
          const result = await install(id, kind, asked)
          if (!disposed) report(id, result)
        } catch {
          // A listing may disappear or lose access. Manual installation remains available after a failed download.
          if (!disposed) report(id, 'failed')
        }
      }
    })()
    return () => { disposed = true }
  }, [queue, read, report, installExpert])
  return null
}
