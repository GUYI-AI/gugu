import { localHostLinkOpen, onLocalHostLinkChange } from '@/session/renderer/lib/electron-api'
import { viewStateCache } from '@/session/renderer/lib/stores/view-state-cache'
import { accountProcessHome } from '../devices/accountProcessHome'
import { rendererLogger } from '../log'
import { createSelectStore } from '../selectStore'
import { ACCOUNT_SWITCH_LIMIT_MS } from '../../../shared/account-switch'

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

/**
 * Why an account's view state is not here: it cannot be read now, or the app is starting again on that account's data
 * (`switching`; `not-switched` once that has taken longer than it ever does). Null while it is being read.
 */
export const viewStateMissing = createSelectStore<{ account: string; why: 'failed' | 'switching' | 'not-switched' } | null>(null)

/**
 * Reads the view state of the account now shown, until it is here: where the account's process holds it
 * (account-process-host-bridge.ts) that waits for the process to come up. It fails when the database could not be read, and
 * while the process will not serve (`down`); one that serves after all is still read. A host with another account's data
 * open answers that, and is starting the app again. Returns how to stop.
 */
export function readAccountViewState(account: string): () => void {
  if (viewStateCache.holds(account)) return () => {}
  let stopped = false, refused = false
  let restart: 'switching' | 'not-switched' | null = null
  let limit: ReturnType<typeof setTimeout> | undefined
  const tell = () => {
    const home = accountProcessHome.home()
    const why = restart ?? (refused || (home?.accountId === account && home.down) ? 'failed' : null)
    viewStateMissing.set(why && { account, why })
  }
  const offHome = accountProcessHome.subscribe(tell)
  tell()
  askLocalHost(() => stopped ? Promise.resolve(true) : viewStateCache.load(account)).then((here) => {
    if (here || stopped) return
    restart = 'switching'
    limit = setTimeout(() => { restart = 'not-switched'; tell() }, ACCOUNT_SWITCH_LIMIT_MS)
    tell()
  }).catch((error: unknown) => {
    if (stopped) return
    rendererLogger('view-state').error({ error: String(error) }, 'the account\'s view state could not be read')
    refused = true
    tell()
  })
  return () => { stopped = true; clearTimeout(limit); offHome() }
}
