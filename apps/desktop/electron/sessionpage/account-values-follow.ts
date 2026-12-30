import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { supabase } from '../supabase'

/**
 * Has what Apps watch of their account values (`gugu.account.watch`) read again: the App's `app:` row changed, or the
 * topic was (re)joined, which also covers the time offline.
 */
export function followAccountValues({ ownerId, changed }: { ownerId: string; changed: (scope?: string) => Promise<void> }): Promise<() => Promise<void>> {
  const log = createLogger('account-values')
  return subscribeDesktopOwnerBroadcast({
    supabase, warn: message => log.warn({}, message), topic: `gugu:user:${ownerId}:events`, event: 'setting_changed', said: 'App values',
    onChanged: heard => {
      if (!heard) return changed()
      const scope = (heard.payload as { setting?: { scope?: unknown } } | undefined)?.setting?.scope
      if (typeof scope === 'string' && scope.startsWith('app:')) return changed(scope)
    },
  })
}
