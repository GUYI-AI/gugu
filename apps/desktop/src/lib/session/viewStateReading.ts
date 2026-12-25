import { localHostLinkOpen, onLocalHostLinkChange } from '@/session/renderer/lib/electron-api'
import { viewStateCache } from '@/session/renderer/lib/stores/view-state-cache'
import { rendererLogger } from '../log'
import { createSelectStore } from '../selectStore'

/**
 * A read of this computer's own host that what is drawn depends on: one the link failed (never opened, or dropped before
 * the answer) is asked again once the link is open, however long that takes. Rejects only with the host's own refusal,
 * which can only come over an open link.
 */
export async function askLocalHost<T>(read: () => Promise<T>): Promise<T> {
  for (;;) {
    let opened!: () => void
    const opens = new Promise<void>((resolve) => { opened = resolve })
    const off = onLocalHostLinkChange((open) => { if (open) opened() })
    try {
      return await read()
    } catch (error) {
      const lost = (error as { code?: unknown } | null)?.code === 'unreachable'
      if (localHostLinkOpen() && !lost) throw error
      if (!localHostLinkOpen()) await opens
    } finally {
      off()
    }
  }
}

/** The account whose view state cannot be read here now; null while none, or while it is being read. */
export const viewStateFailed = createSelectStore<string | null>(null)

/** Reads the view state of the account now shown, until it is here; it fails when the database could not be read. Returns how to stop. */
export function readAccountViewState(account: string): () => void {
  if (viewStateCache.holds(account)) return () => {}
  let stopped = false
  viewStateFailed.set(null)
  askLocalHost(() => stopped ? Promise.resolve() : viewStateCache.load(account)).catch((error: unknown) => {
    if (stopped) return
    rendererLogger('view-state').error({ error: String(error) }, 'the account\'s view state could not be read')
    viewStateFailed.set(account)
  })
  return () => { stopped = true }
}
