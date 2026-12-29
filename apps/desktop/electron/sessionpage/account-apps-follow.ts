import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { supabase } from '../supabase'

/**
 * Keeps this computer's Apps as its account has them: a pass each time the `apps` settings row changes, and at every
 * (re)join of the topic, which also is the pass at start and after time offline.
 */
export function followAccountApps({ ownerId, changed }: { ownerId: string; changed: () => Promise<void> }): Promise<() => Promise<void>> {
  const log = createLogger('account-apps')
  return subscribeDesktopOwnerBroadcast({
    supabase, warn: message => log.warn({}, message), topic: `gugu:user:${ownerId}:events`, event: 'setting_changed', said: 'Account Apps',
    onChanged: heard => {
      const scope = (heard?.payload as { setting?: { scope?: unknown } } | undefined)?.setting?.scope
      if (heard && scope !== 'apps') return
      return changed()
    },
  })
}
